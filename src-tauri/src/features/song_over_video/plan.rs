//! Turns "this video or image, this part of this song, these volumes" into FFmpeg steps.
//!
//! Pure: no files are touched, so every case is easy to test.
//!
//! - Video + song: one step. The picture is copied exactly as it is (no quality loss, takes
//!   seconds) and the sound is replaced by the chosen part of the song, optionally mixed with
//!   the video's own sound. The finished video is as long as the original.
//! - Image + song: two steps. First a 2-second clip of the image is encoded once; then that clip
//!   is looped, copied (not re-encoded), for the chosen part of the song. A 3-minute 4K video
//!   takes seconds this way instead of a minute. The image keeps its own size, scaled down to
//!   fit 4K if larger.

use std::path::Path;

use serde::Deserialize;

use crate::{
    engine::probe::{MediaInfo, MediaKind},
    error::{AppError, AppResult},
};

/// Frame rate of videos made from an image.
pub const IMAGE_FPS: u32 = 30;
/// Length of the clip an image video is looped from: also its keyframe interval.
const STILL_CLIP_FRAMES: u32 = IMAGE_FPS * 2;
/// Images larger than 4K (either way round) are scaled down to fit it.
pub const MAX_LONG_SIDE: u32 = 3840;
pub const MAX_SHORT_SIDE: u32 = 2160;
/// Shortest part of the song an image video can use, in seconds.
pub const MIN_PART: f64 = 1.0;
/// Tiny fades so the song doesn't click in or out.
const FADE_IN: f64 = 0.02;
const FADE_OUT: f64 = 0.03;
/// AAC at 192 kbps: plenty for YouTube, which re-encodes sound to about 128 kbps.
const AUDIO_BITRATE: &str = "192k";
const STEREO_48K: &str = "aformat=sample_rates=48000:channel_layouts=stereo";
/// Picture formats an MP4 can hold as they are, so they are copied instead of re-encoded.
const COPYABLE_VIDEO: &[&str] = &["h264", "hevc", "av1", "vp9", "mpeg4"];

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRequest {
    pub visual_path: String,
    pub song_path: String,
    pub output_path: String,
    /// Where in the song to start, in seconds.
    pub song_start: f64,
    /// Image only: how many seconds of the song to use. The video is this long.
    pub part_length: Option<f64>,
    /// 1.0 is the song as it is.
    pub song_volume: f64,
    pub keep_original_sound: bool,
    /// 1.0 is the video's own sound as it is.
    pub original_volume: f64,
}

/// One FFmpeg run.
#[derive(Debug)]
pub struct Step {
    /// Shown while it runs, such as "Adding the song".
    pub label: &'static str,
    pub args: Vec<String>,
    /// Seconds of output it writes, to turn FFmpeg's progress into a fraction.
    pub output_secs: f64,
    /// Its share of the whole job's progress bar.
    pub weight: f64,
}

#[derive(Debug)]
pub struct Plan {
    pub steps: Vec<Step>,
    /// Length of the finished video, in seconds.
    pub duration: f64,
    /// Size of the finished video.
    pub width: u32,
    pub height: u32,
    /// True when the picture is copied from the original video as it is.
    pub video_copied: bool,
}

/// Where the finished file and in-between files go, and which AAC encoder to use.
pub struct Target<'a> {
    /// Where the last step writes; the caller moves it into place when all succeed.
    pub write_to: &'a Path,
    /// An empty folder for in-between files; the caller deletes it afterwards.
    pub scratch: &'a Path,
    /// `aac_mf` or `aac`, from `ffmpeg::aac_encoder()`.
    pub aac_encoder: &'a str,
}

pub fn build(req: &ExportRequest, visual: &MediaInfo, song: &MediaInfo, target: &Target) -> AppResult<Plan> {
    check_output(req)?;
    if !song.has_audio || song.duration <= 0.05 {
        return Err(AppError::user(format!("{} has no sound to use.", song.name)));
    }
    let start = finite(req.song_start).clamp(0.0, song.duration - 0.05);
    match visual.kind {
        MediaKind::Video => Ok(video_plan(req, visual, song, start, target)),
        MediaKind::Image => Ok(image_plan(req, visual, song, start, target)),
        MediaKind::Audio => Err(AppError::user(format!(
            "{} is only sound. Choose a video or an image for the picture.",
            visual.name
        ))),
    }
}

fn video_plan(req: &ExportRequest, visual: &MediaInfo, song: &MediaInfo, start: f64, target: &Target) -> Plan {
    let total = visual.duration;
    // The song plays from `start` until the video or the song ends; silence after that.
    let part = (song.duration - start).min(total).max(0.05);
    let original_volume = volume(req.original_volume);
    let mix_original = req.keep_original_sound && visual.has_audio && original_volume > 0.0;
    let codec = visual.video_codec.as_deref().unwrap_or_default();
    let copy = COPYABLE_VIDEO.contains(&codec);

    let mut graph = Vec::new();
    if !copy {
        graph.push("[0:v:0]scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1,format=yuv420p[vout]".to_owned());
    }
    let song_chain = song_chain(part, volume(req.song_volume));
    if mix_original {
        graph.push(format!("{song_chain}[song]"));
        graph.push(format!("[0:a:0]{STEREO_48K},volume={}[orig]", num(original_volume)));
        graph.push(format!(
            "[song][orig]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0,apad,atrim=end={}[aout]",
            num(total)
        ));
    } else {
        graph.push(format!("{song_chain},apad,atrim=end={}[aout]", num(total)));
    }

    let mut args = strings(&["-y", "-i", &visual.path]);
    args.extend(strings(&["-ss", &num(start), "-t", &num(part), "-i", &song.path]));
    args.extend(strings(&["-filter_complex", &graph.join(";")]));
    args.extend(strings(&["-map", if copy { "0:v:0" } else { "[vout]" }, "-map", "[aout]"]));
    if copy {
        args.extend(strings(&["-c:v", "copy"]));
        if codec == "hevc" {
            // Lets Apple devices play copied HEVC.
            args.extend(strings(&["-tag:v", "hvc1"]));
        }
    } else {
        args.extend(strings(&["-c:v", "libx264", "-preset", "medium", "-crf", "18"]));
    }
    args.extend(audio_args(target.aac_encoder));
    args.extend(strings(&["-movflags", "+faststart", "-f", "mp4"]));
    args.push(path_str(target.write_to));

    let (width, height) = if copy { (visual.width, visual.height) } else { (even(visual.width), even(visual.height)) };
    Plan {
        steps: vec![Step {
            label: if copy { "Adding the song" } else { "Making the video" },
            args,
            output_secs: total,
            weight: 1.0,
        }],
        duration: total,
        width,
        height,
        video_copied: copy,
    }
}

fn image_plan(req: &ExportRequest, visual: &MediaInfo, song: &MediaInfo, start: f64, target: &Target) -> Plan {
    let available = (song.duration - start).max(0.05);
    let part = req
        .part_length
        .map(finite)
        .unwrap_or(available)
        .clamp(MIN_PART.min(available), available);
    let (width, height) = fit_size(visual.width, visual.height);
    let clip = target.scratch.join("still.mp4");
    let fps = IMAGE_FPS.to_string();
    let frames = STILL_CLIP_FRAMES.to_string();

    // Step 1: a short clip of the image. The image is read once a second (not 30 times) and
    // repeated to 30 fps after scaling. The size is written as expressions of the decoded size,
    // so a photo FFmpeg turns upright still fits.
    let factor = format!("min(1,min({MAX_LONG_SIDE}/max(iw,ih),{MAX_SHORT_SIDE}/min(iw,ih)))");
    let picture = format!(
        "scale=w='max(2,2*trunc(iw*{factor}/2))':h='max(2,2*trunc(ih*{factor}/2))':flags=lanczos,setsar=1,format=yuv420p,fps={fps}"
    );
    let mut still = strings(&["-y", "-f", "image2", "-pattern_type", "none", "-loop", "1", "-framerate", "1"]);
    still.extend(strings(&["-i", &visual.path, "-vf", &picture, "-frames:v", &frames, "-an"]));
    still.extend(strings(&["-c:v", "libx264", "-preset", "veryfast", "-tune", "stillimage", "-crf", "18"]));
    // One closed group of pictures with no B-frames, so copies of it join seamlessly.
    still.extend(strings(&["-g", &frames, "-bf", "0", "-f", "mp4"]));
    still.push(path_str(&clip));

    // Step 2: that clip looped (copied, not re-encoded) under the chosen part of the song.
    let graph = format!("{},apad,atrim=end={}[aout]", song_chain(part, volume(req.song_volume)), num(part));
    let mut looped = strings(&["-y", "-stream_loop", "-1", "-i", &path_str(&clip)]);
    looped.extend(strings(&["-ss", &num(start), "-t", &num(part), "-i", &song.path]));
    looped.extend(strings(&["-filter_complex", &graph, "-map", "0:v:0", "-map", "[aout]", "-t", &num(part)]));
    looped.extend(strings(&["-c:v", "copy"]));
    looped.extend(audio_args(target.aac_encoder));
    looped.extend(strings(&["-movflags", "+faststart", "-f", "mp4"]));
    looped.push(path_str(target.write_to));

    Plan {
        steps: vec![
            Step {
                label: "Preparing the picture",
                args: still,
                output_secs: STILL_CLIP_FRAMES as f64 / IMAGE_FPS as f64,
                weight: 0.25,
            },
            Step { label: "Adding the song", args: looped, output_secs: part, weight: 0.75 },
        ],
        duration: part,
        width,
        height,
        video_copied: false,
    }
}

fn audio_args(encoder: &str) -> Vec<String> {
    strings(&["-c:a", encoder, "-b:a", AUDIO_BITRATE, "-ar", "48000", "-ac", "2"])
}

/// The chosen part of the song (input 1), at the chosen volume, with tiny fades.
fn song_chain(part: f64, volume: f64) -> String {
    format!(
        "[1:a]{STEREO_48K},volume={},afade=t=in:st=0:d={FADE_IN},afade=t=out:st={}:d={FADE_OUT}",
        num(volume),
        num((part - FADE_OUT).max(0.0)),
    )
}

/// The size an image becomes: its own size, scaled down to fit 4K, with even sides.
pub fn fit_size(width: u32, height: u32) -> (u32, u32) {
    let (w, h) = (width.max(1) as f64, height.max(1) as f64);
    let factor = (MAX_LONG_SIDE as f64 / w.max(h)).min(MAX_SHORT_SIDE as f64 / w.min(h)).min(1.0);
    (even((w * factor) as u32), even((h * factor) as u32))
}

fn even(x: u32) -> u32 {
    (x & !1).max(2)
}

fn check_output(req: &ExportRequest) -> AppResult<()> {
    let same = |a: &str, b: &str| a.replace('\\', "/").eq_ignore_ascii_case(&b.replace('\\', "/"));
    if same(&req.output_path, &req.visual_path) || same(&req.output_path, &req.song_path) {
        return Err(AppError::user("Choose a different name so your original file isn't replaced."));
    }
    match Path::new(&req.output_path).parent() {
        Some(dir) if dir.as_os_str().is_empty() || dir.is_dir() => Ok(()),
        _ => Err(AppError::user("The folder to save in doesn't exist.")),
    }
}

fn volume(v: f64) -> f64 {
    finite(v).clamp(0.0, 2.0)
}

fn finite(v: f64) -> f64 {
    if v.is_finite() {
        v
    } else {
        0.0
    }
}

/// Seconds and volumes, to the millisecond.
fn num(x: f64) -> String {
    format!("{x:.3}")
}

fn strings(items: &[&str]) -> Vec<String> {
    items.iter().map(|s| (*s).to_owned()).collect()
}

fn path_str(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn media(kind: MediaKind, path: &str, duration: f64, w: u32, h: u32, codec: Option<&str>, audio: bool) -> MediaInfo {
        MediaInfo {
            path: path.into(),
            name: path.into(),
            kind,
            duration,
            width: w,
            height: h,
            rotation: 0,
            fps: None,
            video_codec: codec.map(Into::into),
            has_audio: audio,
            size_bytes: 1,
        }
    }

    fn request() -> ExportRequest {
        ExportRequest {
            visual_path: "clip.mp4".into(),
            song_path: "song.mp3".into(),
            output_path: "out.mp4".into(),
            song_start: 30.0,
            part_length: None,
            song_volume: 1.0,
            keep_original_sound: false,
            original_volume: 0.4,
        }
    }

    fn song(duration: f64) -> MediaInfo {
        media(MediaKind::Audio, "song.mp3", duration, 0, 0, None, true)
    }

    fn plan(req: &ExportRequest, visual: &MediaInfo, song: &MediaInfo) -> AppResult<Plan> {
        let target = Target { write_to: Path::new("out.mp4.part"), scratch: Path::new("scratch"), aac_encoder: "aac_mf" };
        build(req, visual, song, &target)
    }

    fn arg_after<'a>(step: &'a Step, flag: &str) -> Vec<&'a str> {
        step.args.windows(2).filter(|w| w[0] == flag).map(|w| w[1].as_str()).collect()
    }

    #[test]
    fn video_is_copied_and_song_part_matches_its_length() {
        let clip = media(MediaKind::Video, "clip.mp4", 20.0, 1080, 1920, Some("h264"), true);
        let p = plan(&request(), &clip, &song(200.0)).unwrap();
        assert!(p.video_copied);
        assert_eq!(p.duration, 20.0);
        assert_eq!(p.steps.len(), 1);
        let step = &p.steps[0];
        assert_eq!(arg_after(step, "-ss"), ["30.000"]);
        assert_eq!(arg_after(step, "-t"), ["20.000"]);
        assert_eq!(arg_after(step, "-c:v"), ["copy"]);
        assert_eq!(arg_after(step, "-map"), ["0:v:0", "[aout]"]);
        assert_eq!(arg_after(step, "-c:a"), ["aac_mf"]);
        let graph = arg_after(step, "-filter_complex")[0];
        assert!(graph.contains("atrim=end=20.000[aout]"), "{graph}");
        assert!(!graph.contains("[0:a:0]"), "original sound is not mixed: {graph}");
        assert_eq!(step.args.last().unwrap(), "out.mp4.part");
    }

    #[test]
    fn short_song_plays_once_then_silence() {
        let clip = media(MediaKind::Video, "clip.mp4", 60.0, 1920, 1080, Some("h264"), false);
        let p = plan(&request(), &clip, &song(45.0)).unwrap();
        // 15 s of song left after the start; the video stays 60 s long.
        assert_eq!(arg_after(&p.steps[0], "-t"), ["15.000"]);
        assert_eq!(p.duration, 60.0);
    }

    #[test]
    fn keeps_the_videos_own_sound_when_asked() {
        let clip = media(MediaKind::Video, "clip.mp4", 20.0, 1080, 1920, Some("hevc"), true);
        let mut req = request();
        req.keep_original_sound = true;
        let p = plan(&req, &clip, &song(200.0)).unwrap();
        let graph = arg_after(&p.steps[0], "-filter_complex")[0];
        assert!(graph.contains("[0:a:0]") && graph.contains("volume=0.400[orig]"), "{graph}");
        assert!(graph.contains("amix=inputs=2"), "{graph}");
        assert_eq!(arg_after(&p.steps[0], "-tag:v"), ["hvc1"]);
    }

    #[test]
    fn keep_sound_is_ignored_for_a_silent_video() {
        let clip = media(MediaKind::Video, "clip.mp4", 20.0, 1080, 1920, Some("h264"), false);
        let mut req = request();
        req.keep_original_sound = true;
        let p = plan(&req, &clip, &song(200.0)).unwrap();
        assert!(!arg_after(&p.steps[0], "-filter_complex")[0].contains("[0:a:0]"));
    }

    #[test]
    fn unusual_video_formats_are_re_encoded() {
        let clip = media(MediaKind::Video, "clip.webm", 10.0, 641, 361, Some("vp8"), true);
        let p = plan(&request(), &clip, &song(200.0)).unwrap();
        assert!(!p.video_copied);
        assert_eq!(arg_after(&p.steps[0], "-c:v"), ["libx264"]);
        assert_eq!(arg_after(&p.steps[0], "-map"), ["[vout]", "[aout]"]);
        assert_eq!((p.width, p.height), (640, 360));
    }

    #[test]
    fn image_is_encoded_once_then_looped_for_the_chosen_part() {
        let img = media(MediaKind::Image, "cover.png", 0.0, 1080, 1920, Some("png"), false);
        let mut req = request();
        req.part_length = Some(42.5);
        let p = plan(&req, &img, &song(200.0)).unwrap();
        assert_eq!(p.duration, 42.5);
        assert_eq!((p.width, p.height), (1080, 1920));
        let [still, looped] = &p.steps[..] else { panic!("two steps") };
        let clip = path_str(&Path::new("scratch").join("still.mp4"));
        assert_eq!(arg_after(still, "-frames:v"), ["60"]);
        assert_eq!(still.args.last().unwrap(), &clip);
        assert_eq!(arg_after(looped, "-stream_loop"), ["-1"]);
        assert_eq!(arg_after(looped, "-i"), [clip.as_str(), "song.mp3"]);
        assert_eq!(arg_after(looped, "-t"), ["42.500", "42.500"]);
        assert_eq!(arg_after(looped, "-c:v"), ["copy"]);
        assert_eq!(looped.args.last().unwrap(), "out.mp4.part");
        assert!((p.steps.iter().map(|s| s.weight).sum::<f64>() - 1.0).abs() < 1e-9);
    }

    #[test]
    fn image_part_is_kept_inside_the_song() {
        let img = media(MediaKind::Image, "cover.png", 0.0, 1080, 1920, Some("png"), false);
        let mut req = request();
        req.song_start = 190.0;
        req.part_length = Some(60.0);
        let p = plan(&req, &img, &song(200.0)).unwrap();
        assert_eq!(p.duration, 10.0);
    }

    #[test]
    fn big_images_fit_4k_with_even_sides() {
        assert_eq!(fit_size(1080, 1920), (1080, 1920));
        assert_eq!(fit_size(1081, 1921), (1080, 1920));
        assert_eq!(fit_size(8000, 6000), (2880, 2160));
        assert_eq!(fit_size(6000, 8000), (2160, 2880));
        assert_eq!(fit_size(7680, 4320), (3840, 2160));
    }

    #[test]
    fn refuses_to_overwrite_the_originals() {
        let clip = media(MediaKind::Video, "clip.mp4", 20.0, 1080, 1920, Some("h264"), true);
        let mut req = request();
        req.output_path = "CLIP.mp4".into();
        assert!(plan(&req, &clip, &song(200.0)).is_err());
    }

    #[test]
    fn a_song_cannot_be_the_picture() {
        let not_a_picture = song(100.0);
        assert!(plan(&request(), &not_a_picture, &song(200.0)).is_err());
    }
}
