//! Finding and running FFmpeg.
//!
//! FFmpeg does the heavy lifting: it copies video without re-encoding, mixes sound and encodes
//! AAC. It is looked for, in order: the folder in `REEVZ_FFMPEG_DIR`, next to the app (where a
//! bundled copy would go), on PATH, then in WinGet's links folder.

use std::{
    ffi::OsStr,
    path::{Path, PathBuf},
    process::Stdio,
    sync::Mutex,
};

use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, BufReader},
    process::{Child, Command},
};

use crate::{
    error::{AppError, AppResult},
    jobs::CancelToken,
};

#[derive(Debug, Clone)]
pub struct Tools {
    pub ffmpeg: PathBuf,
    pub ffprobe: PathBuf,
}

static TOOLS: Mutex<Option<Tools>> = Mutex::new(None);

/// The FFmpeg and FFprobe programs. Found once, then remembered.
pub fn tools() -> AppResult<Tools> {
    let mut cached = TOOLS.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(tools) = cached.as_ref() {
        return Ok(tools.clone());
    }
    let found = locate().ok_or(AppError::FfmpegMissing)?;
    *cached = Some(found.clone());
    Ok(found)
}

fn exe(name: &str) -> String {
    if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_owned()
    }
}

fn locate() -> Option<Tools> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(dir) = std::env::var_os("REEVZ_FFMPEG_DIR") {
        dirs.push(dir.into());
    }
    if let Some(dir) = std::env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf)) {
        dirs.push(dir.join("ffmpeg"));
        dirs.push(dir);
    }
    if let Some(path) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path));
    }
    // An app started before FFmpeg was installed with WinGet has an old PATH.
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        dirs.push(PathBuf::from(local).join("Microsoft").join("WinGet").join("Links"));
    }
    dirs.into_iter().find_map(|dir| {
        let ffmpeg = dir.join(exe("ffmpeg"));
        let ffprobe = dir.join(exe("ffprobe"));
        (ffmpeg.is_file() && ffprobe.is_file()).then_some(Tools { ffmpeg, ffprobe })
    })
}

/// A command for an FFmpeg program that never opens a console window and dies with its owner.
pub fn command(program: &Path) -> Command {
    let mut cmd = Command::new(program);
    cmd.stdin(Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// Reads all of a child's stderr in the background, so the child never blocks on a full pipe.
pub fn collect_stderr(child: &mut Child) -> tokio::task::JoinHandle<String> {
    let stderr = child.stderr.take();
    tokio::spawn(async move {
        let mut text = String::new();
        if let Some(mut stderr) = stderr {
            let _ = stderr.read_to_string(&mut text).await;
        }
        text
    })
}

/// The last few lines FFmpeg printed, which is where it says what went wrong.
pub fn summarize_stderr(text: &str) -> String {
    let lines: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    let tail = &lines[lines.len().saturating_sub(4)..];
    if tail.is_empty() {
        "no details were given".to_owned()
    } else {
        tail.join(" / ")
    }
}

/// The fastest AAC encoder that works on this computer. Windows' own (`aac_mf`) is several times
/// faster than FFmpeg's built-in one at the same bitrate, but is missing from some Windows
/// editions, so it is tried once on a moment of silence.
pub async fn aac_encoder() -> &'static str {
    static CHOICE: tokio::sync::OnceCell<&'static str> = tokio::sync::OnceCell::const_new();
    *CHOICE
        .get_or_init(|| async {
            let Ok(tools) = tools() else { return "aac" };
            let works = command(&tools.ffmpeg)
                .args(["-v", "error", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "0.1"])
                .args(["-c:a", "aac_mf", "-b:a", "192k", "-f", "null", "-"])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .await
                .is_ok_and(|s| s.success());
            if works {
                "aac_mf"
            } else {
                "aac"
            }
        })
        .await
}

/// `ffmpeg -version`, first line.
pub async fn version() -> AppResult<String> {
    let tools = tools()?;
    let out = command(&tools.ffmpeg).arg("-version").stderr(Stdio::null()).output().await?;
    let text = String::from_utf8_lossy(&out.stdout);
    Ok(text.lines().next().unwrap_or("ffmpeg").to_owned())
}

/// Runs FFmpeg with `args` until it finishes, calling `on_progress` with 0.0–1.0 as it writes
/// `total_secs` of output. Stops FFmpeg and returns `AppError::Cancelled` if `cancel` fires.
pub async fn run_with_progress<S: AsRef<OsStr>>(
    args: &[S],
    total_secs: f64,
    cancel: &CancelToken,
    mut on_progress: impl FnMut(f64),
) -> AppResult<()> {
    let tools = tools()?;
    let mut child = command(&tools.ffmpeg)
        .args(["-hide_banner", "-nostdin", "-loglevel", "error", "-nostats"])
        .args(["-progress", "pipe:1", "-stats_period", "0.25"])
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let stderr = collect_stderr(&mut child);
    let stdout = child.stdout.take().expect("stdout is piped");

    let work = async {
        read_progress(stdout, total_secs, &mut on_progress).await?;
        child.wait().await
    };
    let status = tokio::select! {
        status = work => Some(status?),
        _ = cancel.cancelled() => None,
    };
    let Some(status) = status else {
        let _ = child.kill().await;
        return Err(AppError::Cancelled);
    };
    if !status.success() {
        let text = stderr.await.unwrap_or_default();
        return Err(AppError::Ffmpeg(summarize_stderr(&text)));
    }
    Ok(())
}

/// FFmpeg's `-progress` output is `key=value` lines; `out_time_us` is how much it has written.
async fn read_progress(
    out: impl AsyncRead + Unpin,
    total_secs: f64,
    on_progress: &mut impl FnMut(f64),
) -> std::io::Result<()> {
    let mut lines = BufReader::new(out).lines();
    while let Some(line) = lines.next_line().await? {
        if let Some(secs) = parse_out_time(&line) {
            if total_secs > 0.0 {
                on_progress((secs / total_secs).clamp(0.0, 1.0));
            }
        }
    }
    Ok(())
}

pub fn parse_out_time(line: &str) -> Option<f64> {
    let micros: f64 = line.strip_prefix("out_time_us=")?.trim().parse().ok()?;
    (micros >= 0.0).then_some(micros / 1_000_000.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_progress_lines() {
        assert_eq!(parse_out_time("out_time_us=2500000"), Some(2.5));
        assert_eq!(parse_out_time("out_time_us=N/A"), None);
        assert_eq!(parse_out_time("out_time_us=-9223372036854775807"), None);
        assert_eq!(parse_out_time("frame=12"), None);
    }

    #[test]
    fn keeps_the_last_error_lines() {
        let text = "a\n\n b \nc\nd\ne\n";
        assert_eq!(summarize_stderr(text), "b / c / d / e");
        assert_eq!(summarize_stderr(""), "no details were given");
    }
}
