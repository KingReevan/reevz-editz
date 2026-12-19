//! The pictures drawn along a video's clips on a timeline: one every few seconds, tiled into a
//! single JPEG.
//!
//! Only keyframes are decoded, which is quick even for 4K (about a third of a second for a
//! minute of video), so each picture is the keyframe at or before its time: close enough to
//! recognise a moment by. Picture `n` is for `n * interval`; cells are filled left to right,
//! then top to bottom.

use std::{path::Path, process::Stdio};

use tokio::io::AsyncReadExt;

use super::ffmpeg::{collect_stderr, command, summarize_stderr, tools};
use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Layout {
    /// Milliseconds of video between pictures.
    pub interval_ms: u32,
    pub count: u32,
    pub columns: u32,
    /// Height of each picture in pixels. Widths follow the video's shape.
    pub height: u32,
}

impl Layout {
    /// Keeps requests from the UI within what makes sense to draw.
    pub fn clamped(self) -> Self {
        let count = self.count.clamp(1, 1000);
        Self {
            interval_ms: self.interval_ms.max(40),
            count,
            columns: self.columns.clamp(1, count),
            height: self.height.clamp(16, 360) & !1,
        }
    }

    pub fn rows(&self) -> u32 {
        self.count.div_ceil(self.columns)
    }
}

/// FFmpeg's arguments for the filmstrip of `path`, written as one JPEG to stdout.
pub fn args(path: &Path, layout: Layout) -> Vec<String> {
    let Layout { interval_ms, columns, height, .. } = layout;
    let rows = layout.rows();
    // `tpad` repeats the last keyframe for ever, so cells after it are filled; `round=up` gives
    // each cell the newest keyframe at or before its time.
    let filters = format!(
        "scale=-2:{height}:flags=bilinear,tpad=stop_mode=clone:stop=-1,\
         fps=fps=1000/{interval_ms}:round=up,tile={columns}x{rows}"
    );
    let mut args: Vec<String> = ["-hide_banner", "-nostdin", "-loglevel", "error", "-skip_frame", "nokey", "-i"]
        .map(String::from)
        .to_vec();
    args.push(path.to_string_lossy().into_owned());
    args.extend(
        ["-map", "0:V:0", "-an", "-sn", "-dn", "-vf", &filters, "-frames:v", "1", "-q:v", "5"]
            .map(String::from),
    );
    args.extend(["-f", "image2pipe", "-c:v", "mjpeg", "pipe:1"].map(String::from));
    args
}

/// The filmstrip of `path` as JPEG bytes.
pub async fn filmstrip(path: &Path, layout: Layout) -> AppResult<Vec<u8>> {
    let tools = tools()?;
    let mut child = command(&tools.ffmpeg)
        .args(args(path, layout.clamped()))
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
        return Err(AppError::user(format!("Couldn't draw the video's pictures ({why}).")));
    }
    Ok(jpeg)
}

/// Exact frames for a timeline zoomed in close: the frames showing at `start`, `start + step`, …
/// (`count` of them, in seconds of the video), side by side in one JPEG.
///
/// Unlike the filmstrip, every frame of the stretch is decoded, so the timeline asks for these
/// only over short stretches.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Closeups {
    pub start: f64,
    pub step: f64,
    pub count: u32,
    /// Height of each picture in pixels. Widths follow the video's shape.
    pub height: u32,
}

impl Closeups {
    /// Keeps requests from the UI within what makes sense to draw.
    pub fn clamped(self) -> Self {
        let finite = |x: f64, or: f64| if x.is_finite() { x } else { or };
        Self {
            start: finite(self.start, 0.0).max(0.0),
            step: finite(self.step, 1.0).clamp(0.001, 60.0),
            count: self.count.clamp(1, 64),
            height: self.height.clamp(16, 360) & !1,
        }
    }
}

/// Decoding starts this long before the first moment, so the frame already showing then is kept.
const LEAD: f64 = 0.25;
/// Each moment counts as this much later, so a frame exactly on one isn't lost to rounding.
const NUDGE: f64 = 0.0005;

/// FFmpeg's arguments for the close-ups of `path`, written as one JPEG to stdout.
pub fn closeup_args(path: &Path, closeups: Closeups) -> Vec<String> {
    let Closeups { start, step, count, height } = closeups.clamped();
    let lead = start.min(LEAD);
    // Times are moved so the first moment is at 0 (less the nudge); `fps` then gives each moment
    // the newest frame at or before it, and `tpad` fills any moments past the end.
    let filters = format!(
        "setpts=PTS-{shift:.6}/TB,tpad=stop_mode=clone:stop=-1,\
         fps=fps={rate:.9}:start_time=0:round=up,scale=-2:{height}:flags=bilinear,tile={count}x1",
        shift = lead + NUDGE,
        rate = 1.0 / step,
    );
    let mut args: Vec<String> = ["-hide_banner", "-nostdin", "-loglevel", "error"].map(String::from).to_vec();
    // Before `-i`: FFmpeg jumps to the keyframe before, decodes on and keeps frames from there.
    args.extend([
        "-ss".into(),
        format!("{:.6}", start - lead),
        "-t".into(),
        format!("{:.6}", lead + step * count as f64),
        "-i".into(),
        path.to_string_lossy().into_owned(),
    ]);
    args.extend(
        ["-map", "0:V:0", "-an", "-sn", "-dn", "-vf", &filters, "-frames:v", "1", "-q:v", "5"].map(String::from),
    );
    args.extend(["-f", "image2pipe", "-c:v", "mjpeg", "pipe:1"].map(String::from));
    args
}

/// The close-ups of `path` as JPEG bytes.
pub async fn closeups(path: &Path, closeups: Closeups) -> AppResult<Vec<u8>> {
    let tools = tools()?;
    let mut child = command(&tools.ffmpeg)
        .args(closeup_args(path, closeups))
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
        return Err(AppError::user(format!("Couldn't draw the video's frames ({why}).")));
    }
    Ok(jpeg)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn closeups_decode_every_frame_of_a_short_stretch() {
        let c = Closeups { start: 600.0, step: 2.0 / 30.0, count: 16, height: 72 };
        let a = closeup_args(Path::new("C:/clips/a b.mp4"), c);
        let after = |flag: &str| a.windows(2).find(|w| w[0] == flag).map(|w| w[1].clone()).unwrap();
        assert!(!a.contains(&"-skip_frame".to_owned()));
        assert_eq!(after("-ss"), "599.750000");
        assert_eq!(after("-t"), format!("{:.6}", 0.25 + 32.0 / 30.0));
        assert!(a.iter().position(|x| x == "-ss") < a.iter().position(|x| x == "-i"));
        assert_eq!(after("-i"), "C:/clips/a b.mp4");
        let vf = after("-vf");
        assert!(vf.starts_with("setpts=PTS-0.250500/TB,"), "{vf}");
        assert!(vf.contains("fps=fps=15.000000000:start_time=0:round=up"), "{vf}");
        assert!(vf.ends_with("scale=-2:72:flags=bilinear,tile=16x1"), "{vf}");
        assert_eq!(after("-frames:v"), "1");
        assert_eq!(a.last().unwrap(), "pipe:1");
    }

    #[test]
    fn closeups_at_the_start_decode_from_the_start() {
        let a = closeup_args(Path::new("x.mp4"), Closeups { start: 0.1, step: 1.0 / 30.0, count: 16, height: 72 });
        let after = |flag: &str| a.windows(2).find(|w| w[0] == flag).map(|w| w[1].clone()).unwrap();
        assert_eq!(after("-ss"), "0.000000");
        assert!(after("-vf").starts_with("setpts=PTS-0.100500/TB,"));
        let wild = Closeups { start: f64::NAN, step: 0.0, count: 500, height: 7 }.clamped();
        assert_eq!(wild, Closeups { start: 0.0, step: 0.001, count: 64, height: 16 });
    }

    #[test]
    fn asks_for_one_tiled_picture_of_keyframes() {
        let layout = Layout { interval_ms: 2500, count: 30, columns: 8, height: 90 };
        assert_eq!(layout.rows(), 4);
        let a = args(Path::new("C:/clips/a b.mp4"), layout);
        let after = |flag: &str| a.windows(2).find(|w| w[0] == flag).map(|w| w[1].clone()).unwrap();
        assert_eq!(after("-skip_frame"), "nokey");
        assert_eq!(after("-i"), "C:/clips/a b.mp4");
        assert_eq!(after("-frames:v"), "1");
        let vf = after("-vf");
        assert!(vf.starts_with("scale=-2:90"), "{vf}");
        assert!(vf.contains("fps=fps=1000/2500:round=up"), "{vf}");
        assert!(vf.ends_with("tile=8x4"), "{vf}");
        assert_eq!(a.last().unwrap(), "pipe:1");
    }

    #[test]
    fn requests_are_kept_sensible() {
        let l = Layout { interval_ms: 0, count: 0, columns: 50, height: 91 }.clamped();
        assert_eq!(l, Layout { interval_ms: 40, count: 1, columns: 1, height: 90 });
        assert_eq!(Layout { interval_ms: 1000, count: 5000, columns: 16, height: 9000 }.clamped().count, 1000);
    }
}
