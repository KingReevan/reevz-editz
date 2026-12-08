//! Turns "keep these parts of this video" into one FFmpeg run.
//!
//! Each kept part starts and ends exactly on the frames chosen on the timeline, so the picture is
//! re-encoded (H.264 at high quality; YouTube re-encodes uploads anyway). The video is read once,
//! from just before the first kept frame to the last, each part is trimmed out of it, and the
//! parts are joined. Sound is cut to the sample, with tiny fades at each cut so it doesn't click.
//!
//! Video cuts sit half a frame before each chosen frame. A frame's timestamp then can't land a
//! hair either side of the cut through rounding, so exactly the frames shown on the timeline are
//! kept. Pure: no files are touched, so every case is easy to test.

use std::path::Path;

use serde::Deserialize;

use crate::{
    engine::{
        probe::{MediaInfo, MediaKind},
        render::{check_output, Step},
    },
    error::{AppError, AppResult},
};

/// Frame rate assumed when a video doesn't say what it has.
const DEFAULT_FPS: f64 = 30.0;
/// Fade at each cut, in seconds: too short to hear, long enough to stop a click.
const CUT_FADE: f64 = 0.012;
/// Extra seconds read past the last kept frame, so nothing at the end is cut short.
const READ_MARGIN: f64 = 1.0;
/// AAC at 192 kbps: plenty for YouTube, which re-encodes sound to about 128 kbps.
const AUDIO_BITRATE: &str = "192k";
const STEREO_48K: &str = "aformat=sample_rates=48000:channel_layouts=stereo";

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRequest {
    pub source_path: String,
    pub output_path: String,
    /// The parts of the video to keep, in timeline order.
    pub clips: Vec<Part>,
}

/// A stretch of the original video, in seconds. `end` is just after its last frame.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub struct Part {
    pub start: f64,
    pub end: f64,
}

impl Part {
    fn length(&self) -> f64 {
        self.end - self.start
    }
}

#[derive(Debug)]
pub struct Plan {
    pub steps: Vec<Step>,
    /// Length of the finished video, in seconds.
    pub duration: f64,
    /// Size of the finished video.
    pub width: u32,
    pub height: u32,
    /// Separate stretches of the original that are joined (clips that touch count as one).
    pub parts: Vec<Part>,
}

/// Where the finished file goes, and which AAC encoder to use.
pub struct Target<'a> {
    /// Where FFmpeg writes; the caller moves it into place when it succeeds.
    pub write_to: &'a Path,
    /// `aac_mf` or `aac`, from `ffmpeg::aac_encoder()`.
    pub aac_encoder: &'a str,
}

pub fn build(req: &ExportRequest, source: &MediaInfo, target: &Target) -> AppResult<Plan> {
    check_output(&req.output_path, &[&req.source_path])?;
    if source.kind != MediaKind::Video {
        return Err(AppError::user(format!("{} isn't a video.", source.name)));
    }
    let frame = 1.0 / frame_rate(source);
    let parts = kept_parts(&req.clips, source.duration, frame)?;
    let first = parts[0];
    let last = parts[parts.len() - 1];

    // Start reading just before the first kept frame; FFmpeg jumps there without decoding what
    // comes before. Times inside the filters count from this point.
    let half = frame / 2.0;
    let seek = (first.start - half).max(0.0);
    let mut args = strings(&["-y"]);
    if seek > 0.0 {
        args.extend(strings(&["-ss", &num(seek)]));
    }
    if last.end + READ_MARGIN < source.duration {
        args.extend(strings(&["-t", &num(last.end - seek + READ_MARGIN)]));
    }
    args.extend(strings(&["-i", &source.path]));

    let graph = filter_graph(&parts, seek, half, source.duration, source.has_audio);
    args.extend(strings(&["-filter_complex", &graph, "-map", "[vout]"]));
    if source.has_audio {
        args.extend(strings(&["-map", "[aout]"]));
    }
    args.extend(strings(&["-c:v", "libx264", "-preset", "veryfast", "-crf", "18"]));
    if source.has_audio {
        args.extend(strings(&["-c:a", target.aac_encoder, "-b:a", AUDIO_BITRATE, "-ar", "48000", "-ac", "2"]));
    }
    args.extend(strings(&["-movflags", "+faststart", "-f", "mp4"]));
    args.push(target.write_to.to_string_lossy().into_owned());

    let duration: f64 = parts.iter().map(Part::length).sum();
    Ok(Plan {
        steps: vec![Step { label: "Cutting the video", args, output_secs: duration, weight: 1.0 }],
        duration,
        width: even(source.width),
        height: even(source.height),
        parts,
    })
}

/// The video's frame rate, or a usual one if it doesn't say.
fn frame_rate(source: &MediaInfo) -> f64 {
    source.fps.filter(|f| f.is_finite() && (1.0..=300.0).contains(f)).unwrap_or(DEFAULT_FPS)
}

/// The parts to keep: inside the video, at least half a frame long, and joined where they touch.
fn kept_parts(clips: &[Part], duration: f64, frame: f64) -> AppResult<Vec<Part>> {
    let tolerance = frame / 2.0;
    let mut parts: Vec<Part> = Vec::new();
    for clip in clips {
        let start = finite(clip.start).clamp(0.0, duration);
        let end = finite(clip.end).clamp(0.0, duration);
        if end - start < tolerance {
            continue;
        }
        match parts.last_mut() {
            // The timeline keeps clips in the order of the video. Reading one stretch twice
            // would hold every frame in between in memory, so this is refused rather than tried.
            Some(prev) if start < prev.end - tolerance => {
                return Err(AppError::user(
                    "The clips overlap or are out of order. Undo the last change and export again.",
                ))
            }
            Some(prev) if start - prev.end < tolerance => prev.end = end,
            _ => parts.push(Part { start, end }),
        }
    }
    if parts.is_empty() {
        return Err(AppError::user("There's nothing on the timeline to export."));
    }
    Ok(parts)
}

/// Trims each part out of the video (and its sound), then joins them in order.
fn filter_graph(parts: &[Part], seek: f64, half: f64, duration: f64, audio: bool) -> String {
    let n = parts.len();
    let mut graph = Vec::new();

    let video_in: Vec<String> = if n == 1 {
        vec!["[0:V:0]".to_owned()]
    } else {
        graph.push(format!("[0:V:0]split={n}{}", labels("s", n)));
        (0..n).map(|i| format!("[s{i}]")).collect()
    };
    for (i, part) in parts.iter().enumerate() {
        let trim = trim("trim", part.start - half - seek, part.end - half - seek);
        graph.push(format!("{}{trim},setpts=PTS-STARTPTS[v{i}]", video_in[i]));
    }

    if audio {
        let audio_in: Vec<String> = if n == 1 {
            vec!["[0:a:0]".to_owned()]
        } else {
            graph.push(format!("[0:a:0]asplit={n}{}", labels("t", n)));
            (0..n).map(|i| format!("[t{i}]")).collect()
        };
        for (i, part) in parts.iter().enumerate() {
            let trim = trim("atrim", part.start - seek, part.end - seek);
            let mut chain = format!("{}{trim},asetpts=PTS-STARTPTS,{STEREO_48K}", audio_in[i]);
            // Fade only where something was cut away: not at the very start or end of the video.
            let fade = CUT_FADE.min(part.length() / 3.0);
            if part.start > 0.0005 {
                chain.push_str(&format!(",afade=t=in:d={}", num(fade)));
            }
            if part.end < duration - 0.0005 {
                chain.push_str(&format!(",afade=t=out:st={}:d={}", num(part.length() - fade), num(fade)));
            }
            graph.push(format!("{chain}[a{i}]"));
        }
    }

    let inputs: String = (0..n).map(|i| if audio { format!("[v{i}][a{i}]") } else { format!("[v{i}]") }).collect();
    let outputs = if audio { "[vc][aout]" } else { "[vc]" };
    graph.push(format!("{inputs}concat=n={n}:v=1:a={}{outputs}", u8::from(audio)));
    // H.264 needs even sides.
    graph.push("[vc]scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p[vout]".to_owned());
    graph.join(";")
}

/// `trim=start=…:end=…`, leaving out a start at or before the beginning.
fn trim(filter: &str, start: f64, end: f64) -> String {
    if start > 0.0 {
        format!("{filter}=start={}:end={}", num(start), num(end))
    } else {
        format!("{filter}=end={}", num(end))
    }
}

/// `[s0][s1]…`
fn labels(prefix: &str, n: usize) -> String {
    (0..n).map(|i| format!("[{prefix}{i}]")).collect()
}

fn even(x: u32) -> u32 {
    (x & !1).max(2)
}

fn finite(v: f64) -> f64 {
    if v.is_finite() {
        v
    } else {
        0.0
    }
}

/// Seconds, to the microsecond.
fn num(x: f64) -> String {
    format!("{x:.6}")
}

fn strings(items: &[&str]) -> Vec<String> {
    items.iter().map(|s| (*s).to_owned()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn video(duration: f64, fps: Option<f64>, audio: bool) -> MediaInfo {
        MediaInfo {
            path: "clip.mp4".into(),
            name: "clip.mp4".into(),
            kind: MediaKind::Video,
            duration,
            width: 1920,
            height: 1080,
            rotation: 0,
            fps,
            video_codec: Some("h264".into()),
            has_audio: audio,
            size_bytes: 1,
        }
    }

    fn request(clips: &[(f64, f64)]) -> ExportRequest {
        ExportRequest {
            source_path: "clip.mp4".into(),
            output_path: "out.mp4".into(),
            clips: clips.iter().map(|&(start, end)| Part { start, end }).collect(),
        }
    }

    fn plan(clips: &[(f64, f64)], source: &MediaInfo) -> AppResult<Plan> {
        let target = Target { write_to: Path::new("out.mp4.part"), aac_encoder: "aac_mf" };
        build(&request(clips), source, &target)
    }

    fn arg_after<'a>(p: &'a Plan, flag: &str) -> Vec<&'a str> {
        p.steps[0].args.windows(2).filter(|w| w[0] == flag).map(|w| w[1].as_str()).collect()
    }

    fn graph(p: &Plan) -> &str {
        arg_after(p, "-filter_complex")[0]
    }

    #[test]
    fn one_part_jumps_to_it_and_cuts_on_its_frames() {
        // 30 fps: half a frame is 1/60 s.
        let p = plan(&[(2.0, 5.0)], &video(10.0, Some(30.0), true)).unwrap();
        assert_eq!(p.duration, 3.0);
        assert_eq!(arg_after(&p, "-ss"), ["1.983333"]);
        assert_eq!(arg_after(&p, "-t"), ["4.016667"]);
        let g = graph(&p);
        assert!(g.starts_with("[0:V:0]trim=end=3.000000,setpts=PTS-STARTPTS[v0]"), "{g}");
        assert!(g.contains("[0:a:0]atrim=start=0.016667:end=3.016667,asetpts=PTS-STARTPTS"), "{g}");
        assert!(g.contains("afade=t=in:d=0.012000"), "{g}");
        assert!(g.contains("afade=t=out:st=2.988000:d=0.012000[a0]"), "{g}");
        assert!(g.contains("[v0][a0]concat=n=1:v=1:a=1[vc][aout]"), "{g}");
        assert_eq!(arg_after(&p, "-map"), ["[vout]", "[aout]"]);
        assert_eq!(arg_after(&p, "-c:v"), ["libx264"]);
        assert_eq!(arg_after(&p, "-c:a"), ["aac_mf"]);
        assert_eq!(p.steps[0].args.last().unwrap(), "out.mp4.part");
        assert_eq!(p.steps[0].output_secs, 3.0);
    }

    #[test]
    fn cutting_out_the_middle_joins_two_parts() {
        let p = plan(&[(0.0, 3.0), (5.0, 10.0)], &video(10.0, Some(30.0), true)).unwrap();
        assert_eq!(p.parts.len(), 2);
        assert_eq!(p.duration, 8.0);
        // Starts at the beginning and runs to the end: no jump, no limit.
        assert!(arg_after(&p, "-ss").is_empty());
        assert!(arg_after(&p, "-t").is_empty());
        let g = graph(&p);
        assert!(g.contains("[0:V:0]split=2[s0][s1]"), "{g}");
        assert!(g.contains("[s0]trim=end=2.983333,setpts=PTS-STARTPTS[v0]"), "{g}");
        assert!(g.contains("[s1]trim=start=4.983333:end=9.983333,setpts=PTS-STARTPTS[v1]"), "{g}");
        assert!(g.contains("[0:a:0]asplit=2[t0][t1]"), "{g}");
        // Fades only at the cut: out at the end of the first part, in at the start of the second.
        assert!(g.contains("[t0]atrim=end=3.000000,asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo,afade=t=out:st=2.988000:d=0.012000[a0]"), "{g}");
        assert!(g.contains("[t1]atrim=start=5.000000:end=10.000000,asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo,afade=t=in:d=0.012000[a1]"), "{g}");
        assert!(g.contains("[v0][a0][v1][a1]concat=n=2:v=1:a=1[vc][aout]"), "{g}");
    }

    #[test]
    fn clips_that_touch_are_read_as_one_part() {
        // A cut that removed nothing: the sound must not dip there.
        let p = plan(&[(0.0, 2.0), (2.0, 4.0), (6.0, 8.0)], &video(10.0, Some(30.0), true)).unwrap();
        assert_eq!(p.parts, vec![Part { start: 0.0, end: 4.0 }, Part { start: 6.0, end: 8.0 }]);
        assert!(graph(&p).contains("concat=n=2"));
    }

    #[test]
    fn a_silent_video_stays_silent() {
        let p = plan(&[(1.0, 2.0), (3.0, 4.0)], &video(10.0, Some(25.0), false)).unwrap();
        let g = graph(&p);
        assert!(!g.contains("atrim") && !g.contains("[0:a:0]"), "{g}");
        assert!(g.contains("[v0][v1]concat=n=2:v=1:a=0[vc]"), "{g}");
        assert_eq!(arg_after(&p, "-map"), ["[vout]"]);
        assert!(arg_after(&p, "-c:a").is_empty());
    }

    #[test]
    fn unknown_frame_rate_uses_30() {
        let p = plan(&[(1.0, 2.0)], &video(10.0, None, true)).unwrap();
        assert_eq!(arg_after(&p, "-ss"), ["0.983333"]);
    }

    #[test]
    fn clips_are_kept_inside_the_video() {
        let p = plan(&[(-3.0, 1.0), (9.5, 40.0), (f64::NAN, f64::INFINITY)], &video(10.0, Some(30.0), true)).unwrap();
        assert_eq!(p.parts, vec![Part { start: 0.0, end: 1.0 }, Part { start: 9.5, end: 10.0 }]);
    }

    #[test]
    fn an_empty_timeline_is_refused() {
        assert!(plan(&[], &video(10.0, Some(30.0), true)).is_err());
        // Shorter than a frame.
        assert!(plan(&[(1.0, 1.01)], &video(10.0, Some(30.0), true)).is_err());
    }

    #[test]
    fn overlapping_or_reordered_clips_are_refused() {
        let source = video(10.0, Some(30.0), true);
        assert!(plan(&[(0.0, 5.0), (4.0, 6.0)], &source).is_err());
        assert!(plan(&[(5.0, 6.0), (1.0, 2.0)], &source).is_err());
    }

    #[test]
    fn refuses_to_overwrite_the_original() {
        let mut req = request(&[(0.0, 1.0)]);
        req.output_path = "CLIP.MP4".into();
        let target = Target { write_to: Path::new("x.part"), aac_encoder: "aac" };
        assert!(build(&req, &video(10.0, Some(30.0), true), &target).is_err());
    }

    #[test]
    fn only_videos_can_be_cut() {
        let mut song = video(100.0, None, true);
        song.kind = MediaKind::Audio;
        assert!(plan(&[(0.0, 10.0)], &song).is_err());
    }

    #[test]
    fn odd_sizes_become_even() {
        let mut source = video(10.0, Some(30.0), true);
        (source.width, source.height) = (641, 361);
        let p = plan(&[(0.0, 1.0)], &source).unwrap();
        assert_eq!((p.width, p.height), (640, 360));
    }
}
