//! What is said in a file, word by word with times, so the assistant can cut on speech ("take out
//! the part where I start again").
//!
//! FFmpeg's `whisper` filter does the listening, with a whisper.cpp model file the person
//! downloads and picks in Settings. Asked for segments one character long, it writes one word
//! (or punctuation mark) per JSON line with its start and end in milliseconds.

use std::{path::Path, process::Stdio};

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, BufReader};

use super::{
    escape::filter_value,
    ffmpeg::{collect_stderr, command, parse_out_time, summarize_stderr, tools},
    scratch::ScratchDir,
};
use crate::{
    error::{AppError, AppResult},
    jobs::CancelToken,
};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub path: String,
    /// Seconds into the file.
    pub from: f64,
    pub to: f64,
    /// A whisper.cpp model file (`ggml-….bin`).
    pub model: String,
    /// A language code such as "en", or "auto".
    pub language: Option<String>,
    /// Use the graphics card. Starting it up takes several seconds, so it only pays off for long files.
    pub gpu: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Word {
    /// Seconds into the file.
    pub start: f64,
    pub end: f64,
    pub text: String,
}

/// One line of the filter's output.
#[derive(Debug, Deserialize)]
struct Token {
    start: f64,
    end: f64,
    text: String,
}

fn language(request: &Request) -> String {
    match request.language.as_deref().map(str::trim) {
        Some(code) if (2..=3).contains(&code.len()) && code.chars().all(|c| c.is_ascii_lowercase()) => code.to_owned(),
        _ => "auto".to_owned(),
    }
}

/// FFmpeg's arguments to transcribe `request`, writing the words to `out`.
pub fn args(request: &Request, out: &Path) -> Vec<String> {
    let mut args: Vec<String> =
        ["-hide_banner", "-nostdin", "-nostats", "-loglevel", "error", "-progress", "pipe:1", "-stats_period", "0.5"]
            .map(String::from)
            .to_vec();
    if request.from > 0.0 {
        args.extend(["-ss".into(), format!("{:.3}", request.from)]);
    }
    // Before -i, so the input itself ends there. As an output limit, FFmpeg shuts the filters
    // down without an end of stream, and filters that work at the end (whisper) give nothing.
    if request.to > request.from {
        args.extend(["-t".into(), format!("{:.3}", request.to - request.from.max(0.0))]);
    }
    args.extend(["-i".into(), request.path.clone()]);
    let filter = format!(
        "whisper=model={}:language={}:queue=30:max_len=1:format=json:use_gpu={}:destination={}",
        filter_value(&request.model),
        language(request),
        request.gpu,
        filter_value(&out.to_string_lossy().replace('\\', "/")),
    );
    args.extend(["-map".into(), "0:a:0".into(), "-af".into(), filter]);
    args.extend(["-f", "null", "-"].map(String::from));
    args
}

/// Joins the filter's tokens into words: punctuation and endings such as "'s" go onto the word
/// before them. Times become seconds into the file (`offset` is where the stretch began).
pub fn words(lines: &str, offset: f64) -> Vec<Word> {
    let mut out: Vec<Word> = Vec::new();
    for line in lines.lines() {
        let Ok(token) = serde_json::from_str::<Token>(line.trim()) else { continue };
        let text = token.text.trim();
        if text.is_empty() {
            continue;
        }
        let joins = text.starts_with('\'') || text.starts_with('’') || !text.chars().any(char::is_alphanumeric);
        match out.last_mut() {
            Some(last) if joins => last.text.push_str(text),
            _ => out.push(Word {
                start: round(offset + token.start / 1000.0),
                end: round(offset + token.end.max(token.start) / 1000.0),
                text: text.to_owned(),
            }),
        }
    }
    out
}

fn round(x: f64) -> f64 {
    (x * 1000.0).round() / 1000.0
}

/// Transcribes `request`, calling `on_progress` with 0.0–1.0 as the sound is read.
pub async fn transcribe(
    request: &Request,
    scratch_name: &str,
    cancel: &CancelToken,
    mut on_progress: impl FnMut(f64),
) -> AppResult<Vec<Word>> {
    if !Path::new(&request.model).is_file() {
        return Err(AppError::user(
            "The speech model file is missing. Pick one in Settings › AI assistant (a whisper.cpp model such as ggml-base.en.bin).",
        ));
    }
    let tools = tools()?;
    let scratch = ScratchDir::new(scratch_name)?;
    let out = scratch.path().join("words.json");
    let length = (request.to - request.from).max(0.0);
    let mut child = command(&tools.ffmpeg)
        .args(args(request, &out))
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let stderr = collect_stderr(&mut child);
    let stdout = child.stdout.take().expect("stdout is piped");
    let work = async {
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if let (Some(secs), true) = (parse_out_time(&line), length > 0.0) {
                on_progress((secs / length).clamp(0.0, 1.0));
            }
        }
        child.wait().await
    };
    let status = tokio::select! {
        status = work => status?,
        _ = cancel.cancelled() => return Err(AppError::Cancelled),
    };
    if !status.success() {
        return Err(AppError::Ffmpeg(summarize_stderr(&stderr.await.unwrap_or_default())));
    }
    let text = std::fs::read_to_string(&out).unwrap_or_default();
    Ok(words(&text, request.from.max(0.0)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request() -> Request {
        Request {
            path: "C:/v/talk.mp4".into(),
            from: 2.0,
            to: 12.0,
            model: "C:/Models/ggml-base.en.bin".into(),
            language: Some("en".into()),
            gpu: false,
        }
    }

    #[test]
    fn asks_for_one_word_per_line() {
        let a = args(&request(), Path::new(r"C:\Temp\x\words.json"));
        let af = a.windows(2).find(|w| w[0] == "-af").unwrap()[1].clone();
        assert_eq!(
            af,
            r"whisper=model=C\\:/Models/ggml-base.en.bin:language=en:queue=30:max_len=1:format=json:use_gpu=false:destination=C\\:/Temp/x/words.json"
        );
        assert_eq!(a.windows(2).find(|w| w[0] == "-t").unwrap()[1], "10.000");
        assert!(a.iter().position(|x| x == "-t") < a.iter().position(|x| x == "-i"), "-t limits the input");
        let odd = Request { language: Some("en; rm".into()), ..request() };
        assert!(args(&odd, Path::new("w.json")).iter().any(|x| x.contains("language=auto")));
    }

    #[test]
    fn joins_punctuation_onto_words() {
        // As FFmpeg 8.1's whisper filter writes them.
        let lines = r#"{"start":150,"end":320,"text":"Hello"}
{"start":1200,"end":1670,"text":"channel"}
{"start":1670,"end":2430,"text":"."}
{"start":4240,"end":4490,"text":"Um"}
{"start":4490,"end":4740,"text":","}
{"start":5000,"end":5200,"text":"it"}
{"start":5200,"end":5300,"text":"'s"}
not json
{"start":5300,"end":5300,"text":" "}"#;
        let w = words(lines, 2.0);
        let texts: Vec<_> = w.iter().map(|x| x.text.as_str()).collect();
        assert_eq!(texts, ["Hello", "channel.", "Um,", "it's"]);
        assert_eq!((w[1].start, w[1].end), (3.2, 3.67));
    }
}
