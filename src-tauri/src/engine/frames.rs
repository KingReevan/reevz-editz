//! One exact frame of a video (or a picture), as a JPEG: what the assistant looks at.
//!
//! Unlike the timeline's filmstrip (keyframes only, see `thumbnails.rs`), this decodes up to the
//! exact moment asked for, so a frame can be checked before cutting at it.

use std::{path::Path, process::Stdio};

use tokio::io::AsyncReadExt;

use super::ffmpeg::{collect_stderr, command, summarize_stderr, tools};
use crate::error::{AppError, AppResult};

/// Widest picture handed out, in pixels.
pub const MAX_WIDTH: u32 = 1920;

/// FFmpeg's arguments for the frame of `path` at `seconds`, at most `width` pixels wide.
pub fn args(path: &Path, seconds: f64, width: u32) -> Vec<String> {
    let width = width.clamp(16, MAX_WIDTH) & !1;
    let seconds = if seconds.is_finite() { seconds.max(0.0) } else { 0.0 };
    let mut args: Vec<String> = ["-hide_banner", "-nostdin", "-loglevel", "error"].map(String::from).to_vec();
    // Before `-i`, so FFmpeg jumps to the keyframe before the moment and decodes on from there.
    args.extend(["-ss".into(), format!("{seconds:.3}"), "-i".into(), path.to_string_lossy().into_owned()]);
    args.extend(["-map", "0:V:0", "-an", "-sn", "-dn", "-frames:v", "1", "-q:v", "4", "-vf"].map(String::from));
    // Never larger than the video is; even, as JPEG wants.
    args.push(format!("scale=w='min({width},iw)':h=-2:flags=bicubic"));
    args.extend(["-f", "image2pipe", "-c:v", "mjpeg", "pipe:1"].map(String::from));
    args
}

/// The frame of `path` at `seconds` as JPEG bytes.
pub async fn frame(path: &Path, seconds: f64, width: u32) -> AppResult<Vec<u8>> {
    let tools = tools()?;
    let mut child = command(&tools.ffmpeg)
        .args(args(path, seconds, width))
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let stderr = collect_stderr(&mut child);
    let mut jpeg = Vec::new();
    if let Some(mut out) = child.stdout.take() {
        out.read_to_end(&mut jpeg).await?;
    }
    let status = child.wait().await?;
    if !status.success() || jpeg.is_empty() {
        let why = summarize_stderr(&stderr.await.unwrap_or_default());
        let why = if jpeg.is_empty() && status.success() { "that moment is past the end".to_owned() } else { why };
        return Err(AppError::user(format!("Couldn't get the frame at {seconds:.2} s ({why}).")));
    }
    Ok(jpeg)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seeks_to_the_exact_moment() {
        let a = args(Path::new("C:/clips/a b.mp4"), 12.3456, 641);
        let after = |flag: &str| a.windows(2).find(|w| w[0] == flag).map(|w| w[1].clone()).unwrap();
        assert_eq!(after("-ss"), "12.346");
        assert_eq!(after("-i"), "C:/clips/a b.mp4");
        assert!(a.iter().position(|x| x == "-ss") < a.iter().position(|x| x == "-i"));
        assert_eq!(after("-frames:v"), "1");
        assert_eq!(after("-vf"), "scale=w='min(640,iw)':h=-2:flags=bicubic");
        assert_eq!(a.last().unwrap(), "pipe:1");
    }

    #[test]
    fn keeps_requests_sensible() {
        let a = args(Path::new("x.mp4"), -4.0, 99_999);
        assert!(a.contains(&"0.000".to_owned()));
        assert!(a.iter().any(|x| x.contains("min(1920,iw)")));
        let b = args(Path::new("x.mp4"), f64::NAN, 300);
        assert!(b.contains(&"0.000".to_owned()));
    }
}
