//! Finds moments in a file without looking at every frame: pauses in the sound, cuts between
//! shots, black or frozen picture, and the loudest moments. The assistant uses these to know where
//! to look and where to cut.
//!
//! One FFmpeg pass runs FFmpeg's own detectors (`silencedetect`, `scdet`, `blackdetect`,
//! `freezedetect`, `ebur128`) on a small copy of the picture and on the sound, and reads what they
//! print. Times they print count from the start of the stretch asked for; the ones returned count
//! from the start of the file.

use std::process::Stdio;

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, BufReader};

use super::ffmpeg::{command, parse_out_time, summarize_stderr, tools};
use crate::{
    error::{AppError, AppResult},
    jobs::CancelToken,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    /// Quiet stretches in the sound.
    Pauses,
    /// Cuts from one shot to another.
    Cuts,
    Black,
    Frozen,
    /// The loudest moments.
    Loud,
}

impl Kind {
    fn needs_picture(self) -> bool {
        matches!(self, Kind::Cuts | Kind::Black | Kind::Frozen)
    }
}

/// What to look for, in which part of a file.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub path: String,
    /// Seconds into the file.
    pub from: f64,
    pub to: f64,
    pub kinds: Vec<Kind>,
    /// Sound quieter than this counts as a pause (dB, such as -35).
    pub pause_db: Option<f64>,
    /// Shortest pause found, in seconds.
    pub min_pause: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Span {
    pub start: f64,
    pub end: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Cut {
    pub at: f64,
    /// How different the shots are, 0–100.
    pub score: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Peak {
    /// The middle of the loudest second.
    pub at: f64,
    /// Its loudness, in LUFS.
    pub loudness: f64,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Moments {
    pub pauses: Vec<Span>,
    pub cuts: Vec<Cut>,
    pub black: Vec<Span>,
    pub frozen: Vec<Span>,
    pub loud: Vec<Peak>,
    /// The whole stretch's loudness (integrated, LUFS), when the sound was measured.
    pub loudness: Option<f64>,
}

/// FFmpeg's arguments for `request`.
pub fn args(request: &Request) -> AppResult<Vec<String>> {
    let has = |k: Kind| request.kinds.contains(&k);
    let picture = request.kinds.iter().any(|k| k.needs_picture());
    let sound = has(Kind::Pauses) || has(Kind::Loud);
    if !picture && !sound {
        return Err(AppError::user("Say what to look for."));
    }
    let mut args: Vec<String> =
        ["-hide_banner", "-nostdin", "-nostats", "-loglevel", "info", "-progress", "pipe:1", "-stats_period", "0.5"]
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

    let mut graph = Vec::new();
    if picture {
        // A small copy is plenty to tell shots apart, and quicker to look through.
        let mut chain = vec!["scale=w=320:h=-2:flags=fast_bilinear".to_owned()];
        if has(Kind::Black) {
            chain.push("blackdetect=d=0.25:pix_th=0.10".into());
        }
        if has(Kind::Frozen) {
            chain.push("freezedetect=n=-50dB:d=1".into());
        }
        if has(Kind::Cuts) {
            chain.push("scdet=threshold=10".into());
        }
        graph.push(format!("[0:V:0]{}[v]", chain.join(",")));
    }
    if sound {
        let mut chain = Vec::new();
        if has(Kind::Pauses) {
            let db = request.pause_db.unwrap_or(-35.0).clamp(-90.0, -5.0);
            let d = request.min_pause.unwrap_or(0.4).clamp(0.05, 30.0);
            chain.push(format!("silencedetect=n={db:.1}dB:d={d:.2}"));
        }
        if has(Kind::Loud) {
            chain.push("ebur128".into());
        }
        graph.push(format!("[0:a:0]{}[a]", chain.join(",")));
    }
    args.extend(["-filter_complex".into(), graph.join(";")]);
    if picture {
        args.extend(["-map".into(), "[v]".into()]);
    }
    if sound {
        args.extend(["-map".into(), "[a]".into()]);
    }
    args.extend(["-f", "null", "-"].map(String::from));
    Ok(args)
}

/// Reads the detectors' lines as FFmpeg prints them.
#[derive(Debug, Default)]
pub struct Reader {
    pauses: Vec<Span>,
    pause_open: Option<f64>,
    cuts: Vec<Cut>,
    black: Vec<Span>,
    frozen: Vec<Span>,
    freeze_open: Option<f64>,
    /// Momentary loudness, ten times a second: (seconds, LUFS).
    loudness: Vec<(f64, f64)>,
    integrated: Option<f64>,
    in_summary: bool,
}

/// The number right after `key` in `line`.
fn number_after(line: &str, key: &str) -> Option<f64> {
    let rest = line[line.find(key)? + key.len()..].trim_start();
    let end = rest.find(|c: char| !(c.is_ascii_digit() || matches!(c, '.' | '-' | '+' | 'e'))).unwrap_or(rest.len());
    rest[..end].parse().ok().filter(|x: &f64| x.is_finite())
}

impl Reader {
    pub fn line(&mut self, line: &str) {
        // "[Parsed_silencedetect_4 @ 0000…] silence_start: 1.99" → "silence_start: 1.99"
        let text = match line.find("] ") {
            Some(i) if line.starts_with('[') => &line[i + 2..],
            _ => line,
        };
        let text = text.trim();
        if text.starts_with("t:") && text.contains("TARGET:") {
            if let (Some(t), Some(m)) = (number_after(text, "t:"), number_after(text, "M:")) {
                self.loudness.push((t, m));
            }
        } else if text.starts_with("Summary:") {
            self.in_summary = true;
        } else if self.in_summary && text.starts_with("I:") {
            self.integrated = number_after(text, "I:");
            self.in_summary = false;
        } else if let Some(t) = text.strip_prefix("silence_start:").and_then(|_| number_after(text, "silence_start:")) {
            self.pause_open = Some(t);
        } else if text.starts_with("silence_end:") {
            if let (Some(start), Some(end)) = (self.pause_open.take(), number_after(text, "silence_end:")) {
                self.pauses.push(Span { start, end });
            }
        } else if text.starts_with("black_start:") {
            if let (Some(start), Some(end)) = (number_after(text, "black_start:"), number_after(text, "black_end:")) {
                self.black.push(Span { start, end });
            }
        } else if text.starts_with("lavfi.freezedetect.freeze_start:") {
            self.freeze_open = number_after(text, "freeze_start:");
        } else if text.starts_with("lavfi.freezedetect.freeze_end:") {
            if let (Some(start), Some(end)) = (self.freeze_open.take(), number_after(text, "freeze_end:")) {
                self.frozen.push(Span { start, end });
            }
        } else if text.starts_with("lavfi.scd.score:") {
            if let (Some(score), Some(at)) = (number_after(text, "lavfi.scd.score:"), number_after(text, "lavfi.scd.time:")) {
                self.cuts.push(Cut { at, score });
            }
        }
    }

    /// The moments found, counted from the start of the file: `offset` is where the stretch
    /// began, and `length` how long it was (to close a pause or freeze still going at its end).
    pub fn finish(mut self, offset: f64, length: f64) -> Moments {
        if let Some(start) = self.pause_open.take() {
            self.pauses.push(Span { start, end: length.max(start) });
        }
        if let Some(start) = self.freeze_open.take() {
            self.frozen.push(Span { start, end: length.max(start) });
        }
        let shift = |s: Span| Span { start: round(s.start + offset), end: round(s.end + offset) };
        Moments {
            pauses: self.pauses.into_iter().map(shift).collect(),
            cuts: self.cuts.into_iter().map(|c| Cut { at: round(c.at + offset), score: round(c.score) }).collect(),
            black: self.black.into_iter().map(shift).collect(),
            frozen: self.frozen.into_iter().map(shift).collect(),
            loud: loudest(&self.loudness, 8).into_iter().map(|p| Peak { at: round(p.at + offset), ..p }).collect(),
            loudness: self.integrated,
        }
    }
}

fn round(x: f64) -> f64 {
    (x * 1000.0).round() / 1000.0
}

/// The `count` loudest whole seconds, at least three seconds apart, loudest first. `samples` are
/// (seconds, momentary LUFS); silence and the meter's first moments read as very quiet.
fn loudest(samples: &[(f64, f64)], count: usize) -> Vec<Peak> {
    let mut seconds: Vec<(f64, f64, usize)> = Vec::new(); // (second, summed power, samples)
    for &(t, lufs) in samples {
        if lufs < -70.0 {
            continue;
        }
        let s = t.floor();
        let power = 10f64.powf(lufs / 10.0);
        match seconds.last_mut() {
            Some(last) if last.0 == s => {
                last.1 += power;
                last.2 += 1;
            }
            _ => seconds.push((s, power, 1)),
        }
    }
    let mut ranked: Vec<Peak> = seconds
        .into_iter()
        .filter(|&(_, _, n)| n >= 3)
        .map(|(s, power, n)| Peak { at: s + 0.5, loudness: (10.0 * (power / n as f64).log10() * 10.0).round() / 10.0 })
        .collect();
    ranked.sort_by(|a, b| b.loudness.total_cmp(&a.loudness));
    let mut picked: Vec<Peak> = Vec::new();
    for p in ranked {
        if picked.len() == count {
            break;
        }
        if picked.iter().all(|q| (q.at - p.at).abs() >= 3.0) {
            picked.push(p);
        }
    }
    picked
}

/// Runs the detectors on `request`, calling `on_progress` with 0.0–1.0.
pub async fn find(request: &Request, cancel: &CancelToken, mut on_progress: impl FnMut(f64)) -> AppResult<Moments> {
    let tools = tools()?;
    let length = (request.to - request.from).max(0.0);
    let mut child = command(&tools.ffmpeg)
        .args(args(request)?)
        .current_dir(std::env::temp_dir())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let stdout = child.stdout.take().expect("stdout is piped");
    let stderr = child.stderr.take().expect("stderr is piped");

    let progress = async {
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if let Some(secs) = parse_out_time(&line) {
                if length > 0.0 {
                    on_progress((secs / length).clamp(0.0, 1.0));
                }
            }
        }
    };
    let read = async {
        let mut reader = Reader::default();
        let mut tail: Vec<String> = Vec::new();
        let mut lines = BufReader::new(stderr).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            reader.line(&line);
            if !line.contains("TARGET:") {
                tail.push(line);
                if tail.len() > 8 {
                    tail.remove(0);
                }
            }
        }
        (reader, tail)
    };
    let work = async {
        let ((), (reader, tail)) = tokio::join!(progress, read);
        (child.wait().await, reader, tail)
    };
    let (status, reader, tail) = tokio::select! {
        done = work => done,
        _ = cancel.cancelled() => return Err(AppError::Cancelled),
    };
    if !status?.success() {
        return Err(AppError::Ffmpeg(summarize_stderr(&tail.join("\n"))));
    }
    Ok(reader.finish(request.from.max(0.0), length))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(kinds: Vec<Kind>) -> Request {
        Request { path: "C:/v/a.mp4".into(), from: 1.0, to: 9.0, kinds, pause_db: None, min_pause: None }
    }

    #[test]
    fn runs_only_the_detectors_asked_for() {
        let a = args(&request(vec![Kind::Pauses])).unwrap();
        let graph = a.windows(2).find(|w| w[0] == "-filter_complex").unwrap()[1].clone();
        assert_eq!(graph, "[0:a:0]silencedetect=n=-35.0dB:d=0.40[a]");
        assert!(!a.contains(&"[v]".to_owned()));
        assert_eq!(a.windows(2).find(|w| w[0] == "-ss").unwrap()[1], "1.000");
        assert_eq!(a.windows(2).find(|w| w[0] == "-t").unwrap()[1], "8.000");
        assert!(a.iter().position(|x| x == "-t") < a.iter().position(|x| x == "-i"), "-t limits the input");

        let b = args(&request(vec![Kind::Cuts, Kind::Black, Kind::Loud])).unwrap();
        let graph = b.windows(2).find(|w| w[0] == "-filter_complex").unwrap()[1].clone();
        assert!(graph.starts_with("[0:V:0]scale=w=320:h=-2"), "{graph}");
        assert!(graph.contains("blackdetect") && graph.contains("scdet") && !graph.contains("freezedetect"), "{graph}");
        assert!(graph.ends_with("[0:a:0]ebur128[a]"), "{graph}");
        assert!(args(&request(vec![])).is_err());
    }

    #[test]
    fn reads_what_the_detectors_print() {
        let lines = [
            "[Parsed_ebur128_5 @ 0000] t: 0.399979   TARGET:-23 LUFS    M: -21.8 S:-120.7     I: -21.8 LUFS       LRA:   0.0 LU",
            "[Parsed_silencedetect_4 @ 0000] silence_start: 1.999958",
            "[Parsed_scdet_3 @ 0000] lavfi.scd.score: 41.765, lavfi.scd.time: 3",
            "[Parsed_blackdetect_1 @ 0000] black_start:3 black_end:4 black_duration:1",
            "[Parsed_freezedetect_2 @ 0000] lavfi.freezedetect.freeze_start: 3",
            "[Parsed_freezedetect_2 @ 0000] lavfi.freezedetect.freeze_duration: 1",
            "[Parsed_freezedetect_2 @ 0000] lavfi.freezedetect.freeze_end: 4",
            "[Parsed_silencedetect_4 @ 0000] silence_end: 5.000021 | silence_duration: 3.000062",
            "[Parsed_freezedetect_2 @ 0000] lavfi.freezedetect.freeze_start: 7.5",
            "[Parsed_ebur128_5 @ 0000] Summary:",
            "",
            "  Integrated loudness:",
            "    I:          -3.9 LUFS",
        ];
        let mut r = Reader::default();
        for l in lines {
            r.line(l);
        }
        let m = r.finish(1.0, 8.0);
        assert_eq!(m.pauses, vec![Span { start: 3.0, end: 6.0 }]);
        assert_eq!(m.cuts, vec![Cut { at: 4.0, score: 41.765 }]);
        assert_eq!(m.black, vec![Span { start: 4.0, end: 5.0 }]);
        // A freeze still going at the end runs to the end of the stretch.
        assert_eq!(m.frozen, vec![Span { start: 4.0, end: 5.0 }, Span { start: 8.5, end: 9.0 }]);
        assert_eq!(m.loudness, Some(-3.9));
    }

    #[test]
    fn picks_loud_seconds_apart_from_each_other() {
        let mut samples = Vec::new();
        for i in 0..100 {
            let t = i as f64 / 10.0;
            let lufs = match t as u32 {
                2 => -10.0,
                3 => -12.0,
                7 => -14.0,
                5 => -120.7,
                _ => -30.0,
            };
            samples.push((t, lufs));
        }
        let peaks = loudest(&samples, 2);
        assert_eq!(peaks.iter().map(|p| p.at).collect::<Vec<_>>(), vec![2.5, 7.5]);
        assert_eq!(peaks[0].loudness, -10.0);
    }
}
