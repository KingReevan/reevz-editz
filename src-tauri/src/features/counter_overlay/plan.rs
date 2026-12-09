//! Turns "this video, these counter pictures, shown from these times, here" into one FFmpeg step.
//!
//! Pure: the caller writes the files in `Plan::files`, then runs the step.
//!
//! The UI draws the counter once for each number, every picture the same size, so the export is
//! exactly what the preview showed. FFmpeg reads the pictures as a slideshow (a concat list, timed
//! to the microsecond) and lays it over the video, so a mark can never land on the wrong frame
//! and any number of marks works.
//!
//! Nothing else about the picture changes: every frame is kept with its own timestamp, at its
//! stored size and pixel shape. Only the counter is new. A phone video stored sideways comes out
//! upright at the size it was shown, as everywhere else in the app.

use std::path::{Path, PathBuf};

use serde::Deserialize;

use crate::{
    engine::{
        probe::{MediaInfo, MediaKind, StreamFormat},
        render::{check_output, Step},
    },
    error::{AppError, AppResult},
};

/// Sound an MP4 can hold as it is, so it's copied rather than re-encoded.
const COPYABLE_AUDIO: &[&str] = &["aac", "mp3", "alac", "ac3", "eac3", "opus"];
/// More pictures than anyone would count, but few enough to keep in memory.
const MAX_PICTURES: usize = 100_000;
const AUDIO_BITRATE: &str = "192k";

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRequest {
    pub video_path: String,
    pub output_path: String,
    /// The counter as PNG files in base64, one for each number shown, all the same size. The
    /// first shows from the start of the video.
    pub pictures: Vec<String>,
    /// For each picture after the first, the time of the first frame it shows on, in seconds.
    /// Ascending.
    pub changes: Vec<f64>,
    /// Where the pictures' top left corner goes, in pixels of the video as shown.
    pub x: i64,
    pub y: i64,
}

#[derive(Debug)]
pub struct Plan {
    pub steps: Vec<Step>,
    /// Files to write before running the steps.
    pub files: Vec<(PathBuf, Vec<u8>)>,
    /// Length of the finished video, in seconds.
    pub duration: f64,
    /// Size of the finished video as shown: always the original's.
    pub width: u32,
    pub height: u32,
    /// True when the sound is copied as it is.
    pub audio_copied: bool,
}

/// Where the finished file and in-between files go, and which AAC encoder to use.
pub struct Target<'a> {
    /// Where the step writes; the caller moves it into place when it succeeds.
    pub write_to: &'a Path,
    /// An empty folder for the pictures; the caller deletes it afterwards.
    pub scratch: &'a Path,
    /// `aac_mf` or `aac`, from `ffmpeg::aac_encoder()`.
    pub aac_encoder: &'a str,
}

pub fn build(req: &ExportRequest, video: &MediaInfo, format: &StreamFormat, target: &Target) -> AppResult<Plan> {
    check_output(&req.output_path, &[&req.video_path])?;
    if video.kind != MediaKind::Video {
        return Err(AppError::user(format!("{} isn't a video. Choose a video to put a counter on.", video.name)));
    }
    if video.width == 0 || video.height == 0 {
        return Err(AppError::user(format!("Can't tell the size of {}.", video.name)));
    }
    let pictures = decode_pictures(&req.pictures)?;
    let (pic_w, pic_h) = pictures[0].1;
    if req.changes.len() + 1 != pictures.len() {
        return Err(AppError::user("The counter's pictures and marks don't match. Export again."));
    }
    if req.changes.iter().any(|t| !t.is_finite() || *t < 0.0) || req.changes.windows(2).any(|w| w[1] <= w[0]) {
        return Err(AppError::user("Two counts are on the same frame. Delete one of them and export again."));
    }

    // A number starts half a frame before its frame, so rounding can't push it to the next one.
    let half_frame = 0.5 / video.fps.filter(|f| f.is_finite() && *f >= 1.0).unwrap_or(30.0);
    let starts: Vec<f64> = std::iter::once(0.0)
        .chain(req.changes.iter().map(|t| (t - half_frame).max(0.0)))
        .collect();
    // A number marked on the first frame hides the ones before it.
    let shown: Vec<usize> = (0..pictures.len())
        .filter(|&i| starts.get(i + 1).map_or(true, |next| *next > starts[i]))
        .collect();

    let mut files = Vec::with_capacity(shown.len() + 1);
    let mut list = String::from("ffconcat version 1.0\n");
    for (n, &i) in shown.iter().enumerate() {
        let name = format!("count{n:06}.png");
        // Each picture is read at a microsecond time base (the default is 1/25 s).
        list.push_str(&format!("file '{name}'\noption framerate 1000000\n"));
        if let Some(&next) = shown.get(n + 1) {
            list.push_str(&format!("duration {:.6}\n", starts[next] - starts[i]));
        }
        files.push((target.scratch.join(name), pictures[i].0.clone()));
    }
    let list_path = target.scratch.join("counter.ffconcat");
    files.push((list_path.clone(), list.into_bytes()));

    // FFmpeg draws on the frames as stored. They are narrower than shown when the pixels aren't
    // square (see `probe::shown_width`): squeeze the counter to match, so it looks as previewed.
    let stored = format.stored_width;
    let (frame_w, frame_h) = match (stored, video.rotation % 180 == 90) {
        (0, _) => (video.width, video.height),
        (_, false) => (stored, video.height),
        (_, true) => (video.width, stored),
    };
    let sx = f64::from(frame_w) / f64::from(video.width);
    let sy = f64::from(frame_h) / f64::from(video.height);
    let squeeze = (frame_w, frame_h) != (video.width, video.height);
    let (x, y) = if squeeze {
        ((req.x as f64 * sx).round() as i64, (req.y as f64 * sy).round() as i64)
    } else {
        (req.x, req.y)
    };

    // Same size, so 4:2:0 colour needs even sides; an odd-sized picture keeps full colour instead.
    let deep = format.deep_color();
    let odd = frame_w % 2 == 1 || frame_h % 2 == 1;
    let pix_fmt = match (deep, odd) {
        (false, false) => "yuv420p",
        (false, true) => "yuv444p",
        (true, false) => "yuv420p10le",
        (true, true) => "yuv444p10le",
    };

    let mut graph = String::new();
    let counter = if squeeze {
        let w = ((f64::from(pic_w) * sx).round() as u32).max(1);
        let h = ((f64::from(pic_h) * sy).round() as u32).max(1);
        graph.push_str(&format!("[1:v]scale={w}:{h}[counter];"));
        "[counter]"
    } else {
        "[1:v]"
    };
    graph.push_str(&format!(
        "[0:v:0]{counter}overlay=x={x}:y={y}:eof_action=repeat:format=auto,format={pix_fmt}[vout]"
    ));

    // Times stay the file's own, as the preview gives them (it doesn't move a video that starts
    // later than 0 back to 0, as FFmpeg otherwise would), so marks land on the frames they were made on.
    let mut args = strings(&["-y", "-copyts", "-i", &video.path]);
    args.extend(strings(&["-f", "concat", "-safe", "0", "-i", &path_str(&list_path)]));
    args.extend(strings(&["-filter_complex", &graph, "-map", "[vout]", "-map", "0:a:0?"]));
    if deep {
        // 10-bit colour (HDR phone video) stays 10-bit, as HEVC that Apple devices play too.
        args.extend(strings(&["-c:v", "libx265", "-preset", "fast", "-crf", "20", "-tag:v", "hvc1"]));
        args.extend(strings(&["-x265-params", "log-level=error"]));
    } else {
        args.extend(strings(&["-c:v", "libx264", "-preset", "fast", "-crf", "18"]));
    }
    // Every frame keeps its own time: the frame rate (steady or not) is the original's.
    args.extend(strings(&["-fps_mode", "passthrough"]));
    let audio_codec = format.audio_codec.as_deref().unwrap_or_default();
    let audio_copied = video.has_audio && COPYABLE_AUDIO.contains(&audio_codec);
    if audio_copied {
        args.extend(strings(&["-c:a", "copy"]));
    } else if video.has_audio {
        args.extend(strings(&["-c:a", target.aac_encoder, "-b:a", AUDIO_BITRATE, "-ar", "48000", "-ac", "2"]));
    }
    args.extend(strings(&["-map_metadata", "0", "-movflags", "+faststart", "-f", "mp4"]));
    args.push(path_str(target.write_to));

    Ok(Plan {
        steps: vec![Step { label: "Adding the counter", args, output_secs: video.duration, weight: 1.0 }],
        files,
        duration: video.duration,
        width: video.width,
        height: video.height,
        audio_copied,
    })
}

/// Each picture's PNG bytes and size, checking they are all PNGs of the same size.
fn decode_pictures(pictures: &[String]) -> AppResult<Vec<(Vec<u8>, (u32, u32))>> {
    if pictures.is_empty() || pictures.len() > MAX_PICTURES {
        return Err(AppError::user("There's no counter to add. Export again."));
    }
    let broken = || AppError::user("The counter's pictures are broken. Export again.");
    let decoded = pictures
        .iter()
        .map(|p| {
            let bytes = base64(p).ok_or_else(broken)?;
            let size = png_size(&bytes).ok_or_else(broken)?;
            Ok((bytes, size))
        })
        .collect::<AppResult<Vec<_>>>()?;
    if decoded.iter().any(|(_, size)| *size != decoded[0].1) {
        return Err(broken());
    }
    Ok(decoded)
}

/// Width and height from a PNG's header, if it is one.
fn png_size(bytes: &[u8]) -> Option<(u32, u32)> {
    const SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";
    if bytes.len() < 24 || &bytes[..8] != SIGNATURE || &bytes[12..16] != b"IHDR" {
        return None;
    }
    let w = u32::from_be_bytes(bytes[16..20].try_into().ok()?);
    let h = u32::from_be_bytes(bytes[20..24].try_into().ok()?);
    (w > 0 && h > 0).then_some((w, h))
}

/// Standard base64, with or without `=` padding.
fn base64(text: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(text.len() / 4 * 3);
    let (mut acc, mut bits) = (0u32, 0u32);
    for c in text.trim_end_matches('=').bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        };
        acc = (acc << 6) | u32::from(v);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    Some(out)
}

/// Base64, as the UI sends pictures. For tests.
#[cfg(test)]
pub(super) fn encode(bytes: &[u8]) -> String {
    const ABC: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let n = chunk.iter().enumerate().fold(0u32, |n, (i, b)| n | u32::from(*b) << (16 - 8 * i));
        for i in 0..=chunk.len() {
            out.push(ABC[(n >> (18 - 6 * i) & 63) as usize] as char);
        }
        out.push_str(&"=".repeat(3 - chunk.len()));
    }
    out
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

    /// A valid PNG header of this size (enough for `png_size`), in base64.
    fn png(w: u32, h: u32) -> String {
        let mut bytes = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR".to_vec();
        bytes.extend(w.to_be_bytes());
        bytes.extend(h.to_be_bytes());
        bytes.extend([8, 6, 0, 0, 0]);
        encode(&bytes)
    }

    fn video(width: u32, height: u32) -> MediaInfo {
        MediaInfo {
            path: "C:/clips/juggle.mp4".into(),
            name: "juggle.mp4".into(),
            kind: MediaKind::Video,
            duration: 10.0,
            width,
            height,
            rotation: 0,
            fps: Some(30.0),
            video_codec: Some("h264".into()),
            has_audio: true,
            size_bytes: 1,
        }
    }

    fn format(pix_fmt: &str, stored_width: u32, audio: &str) -> StreamFormat {
        StreamFormat { pix_fmt: Some(pix_fmt.into()), stored_width, audio_codec: Some(audio.into()) }
    }

    fn request(pictures: usize, changes: &[f64]) -> ExportRequest {
        ExportRequest {
            video_path: "C:/clips/juggle.mp4".into(),
            output_path: "out.mp4".into(),
            pictures: (0..pictures).map(|_| png(240, 96)).collect(),
            changes: changes.to_vec(),
            x: 1000,
            y: 40,
        }
    }

    fn build_with(req: &ExportRequest, video: &MediaInfo, format: &StreamFormat) -> AppResult<Plan> {
        let target = Target { write_to: Path::new("out.mp4.part"), scratch: Path::new("scratch"), aac_encoder: "aac" };
        build(req, video, format, &target)
    }

    fn arg_after<'a>(p: &'a Plan, flag: &str) -> Vec<&'a str> {
        let args = &p.steps[0].args;
        args.iter().enumerate().filter(|(_, a)| *a == flag).map(|(i, _)| args[i + 1].as_str()).collect()
    }

    fn list(p: &Plan) -> String {
        String::from_utf8(p.files.last().unwrap().1.clone()).unwrap()
    }

    #[test]
    fn each_number_starts_half_a_frame_before_its_mark() {
        let p = build_with(&request(3, &[1.0, 2.5]), &video(1280, 720), &format("yuv420p", 1280, "aac")).unwrap();
        assert_eq!(
            list(&p),
            "ffconcat version 1.0\n\
             file 'count000000.png'\noption framerate 1000000\nduration 0.983333\n\
             file 'count000001.png'\noption framerate 1000000\nduration 1.500000\n\
             file 'count000002.png'\noption framerate 1000000\n"
        );
        let names: Vec<_> = p.files.iter().map(|(path, _)| path.clone()).collect();
        assert_eq!(names[0], Path::new("scratch").join("count000000.png"));
        assert_eq!(names[3], Path::new("scratch").join("counter.ffconcat"));
        assert_eq!(&p.files[1].1[..8], b"\x89PNG\r\n\x1a\n");
    }

    #[test]
    fn the_picture_keeps_its_size_frames_and_sound() {
        let p = build_with(&request(2, &[4.0]), &video(1280, 720), &format("yuv420p", 1280, "aac")).unwrap();
        assert_eq!((p.width, p.height), (1280, 720));
        assert_eq!(
            arg_after(&p, "-filter_complex"),
            ["[0:v:0][1:v]overlay=x=1000:y=40:eof_action=repeat:format=auto,format=yuv420p[vout]"]
        );
        assert_eq!(arg_after(&p, "-c:v"), ["libx264"]);
        assert_eq!(arg_after(&p, "-fps_mode"), ["passthrough"]);
        assert_eq!(arg_after(&p, "-c:a"), ["copy"]);
        assert!(p.audio_copied);
        assert_eq!(arg_after(&p, "-map"), ["[vout]", "0:a:0?"]);
        assert!(p.steps[0].args.contains(&"-copyts".to_owned()), "marks are in the file's own times");
        assert_eq!(arg_after(&p, "-i")[1], Path::new("scratch").join("counter.ffconcat").to_string_lossy());
        assert_eq!(p.steps[0].args.last().unwrap(), "out.mp4.part");
        assert_eq!(p.steps[0].output_secs, 10.0);
        // Nothing scales or pads the video.
        let graph = arg_after(&p, "-filter_complex")[0];
        assert!(!graph.contains("[0:v:0]scale") && !graph.contains("pad"));
    }

    #[test]
    fn a_mark_on_the_first_frame_hides_the_number_before_it() {
        let p = build_with(&request(3, &[0.0, 1.0]), &video(1280, 720), &format("yuv420p", 1280, "aac")).unwrap();
        assert_eq!(p.files.len(), 3);
        assert_eq!(
            list(&p),
            "ffconcat version 1.0\n\
             file 'count000000.png'\noption framerate 1000000\nduration 0.983333\n\
             file 'count000001.png'\noption framerate 1000000\n"
        );
    }

    #[test]
    fn no_marks_shows_one_number_throughout() {
        let p = build_with(&request(1, &[]), &video(1280, 720), &format("yuv420p", 1280, "aac")).unwrap();
        assert_eq!(list(&p), "ffconcat version 1.0\nfile 'count000000.png'\noption framerate 1000000\n");
    }

    #[test]
    fn hdr_video_stays_ten_bit() {
        let p = build_with(&request(1, &[]), &video(3840, 2160), &format("yuv420p10le", 3840, "aac")).unwrap();
        assert_eq!(arg_after(&p, "-c:v"), ["libx265"]);
        assert_eq!(arg_after(&p, "-tag:v"), ["hvc1"]);
        assert!(arg_after(&p, "-filter_complex")[0].ends_with("format=yuv420p10le[vout]"));
    }

    #[test]
    fn odd_sizes_are_kept_with_full_colour() {
        let p = build_with(&request(1, &[]), &video(641, 361), &format("yuv444p", 641, "aac")).unwrap();
        assert_eq!((p.width, p.height), (641, 361));
        assert!(arg_after(&p, "-filter_complex")[0].ends_with("format=yuv444p[vout]"));
    }

    #[test]
    fn wide_pixels_squeeze_the_counter_to_match() {
        // Stored 1440 wide, shown 1920 wide.
        let p = build_with(&request(1, &[]), &video(1920, 1080), &format("yuv420p", 1440, "aac")).unwrap();
        assert_eq!((p.width, p.height), (1920, 1080));
        assert_eq!(
            arg_after(&p, "-filter_complex"),
            ["[1:v]scale=180:96[counter];[0:v:0][counter]overlay=x=750:y=40:eof_action=repeat:format=auto,format=yuv420p[vout]"]
        );
        // Turned on its side: the stored width is shown as the height.
        let mut v = video(1080, 1920);
        v.rotation = 90;
        let p = build_with(&request(1, &[]), &v, &format("yuv420p", 1920, "aac")).unwrap();
        assert!(arg_after(&p, "-filter_complex")[0].starts_with("[0:v:0][1:v]overlay"));
    }

    #[test]
    fn sound_mp4_cant_hold_is_re_encoded_and_none_is_fine() {
        let p = build_with(&request(1, &[]), &video(1280, 720), &format("yuv420p", 1280, "pcm_s16le")).unwrap();
        assert_eq!(arg_after(&p, "-c:a"), ["aac"]);
        assert!(!p.audio_copied);
        let mut silent = video(1280, 720);
        silent.has_audio = false;
        let p = build_with(&request(1, &[]), &silent, &StreamFormat::default()).unwrap();
        assert!(arg_after(&p, "-c:a").is_empty());
        assert!(!p.audio_copied);
    }

    #[test]
    fn refuses_what_it_cant_draw() {
        let v = video(1280, 720);
        let f = format("yuv420p", 1280, "aac");
        let fails = |req: ExportRequest| build_with(&req, &v, &f).unwrap_err().to_string();
        assert!(fails(request(0, &[])).contains("no counter"));
        assert!(fails(request(3, &[1.0])).contains("don't match"));
        assert!(fails(request(3, &[2.0, 2.0])).contains("same frame"));
        assert!(fails(request(3, &[2.0, 1.0])).contains("same frame"));
        assert!(fails(request(2, &[f64::NAN])).contains("same frame"));
        let mut mixed = request(2, &[1.0]);
        mixed.pictures[1] = png(241, 96);
        assert!(fails(mixed).contains("broken"));
        let mut junk = request(1, &[]);
        junk.pictures[0] = "not base64!".into();
        assert!(fails(junk).contains("broken"));
        let mut not_png = request(1, &[]);
        not_png.pictures[0] = encode(b"GIF89a, not a PNG at all");
        assert!(fails(not_png).contains("broken"));
        let mut over = request(1, &[]);
        over.output_path = "c:\\clips\\JUGGLE.mp4".into();
        assert!(fails(over).contains("original"));
        let mut image = video(1280, 720);
        image.kind = MediaKind::Image;
        assert!(build_with(&request(1, &[]), &image, &f).is_err());
    }

    #[test]
    fn base64_round_trips() {
        for text in ["", "a", "ab", "abc", "abcd", "Counter overlay!"] {
            assert_eq!(base64(&encode(text.as_bytes())).unwrap(), text.as_bytes());
            assert_eq!(base64(encode(text.as_bytes()).trim_end_matches('=')).unwrap(), text.as_bytes());
        }
        assert_eq!(png_size(&base64(&png(1920, 1080)).unwrap()), Some((1920, 1080)));
        assert_eq!(png_size(b"\x89PNG"), None);
    }
}
