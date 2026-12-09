//! What is in a media file: picture, sound, size, length, codec. Read with FFprobe.

use std::{path::Path, process::Stdio};

use serde::Serialize;
use serde_json::Value;

use super::ffmpeg::{collect_stderr, command, summarize_stderr, tools};
use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum MediaKind {
    Video,
    Image,
    Audio,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaInfo {
    pub path: String,
    pub name: String,
    pub kind: MediaKind,
    /// Seconds. 0 for images.
    pub duration: f64,
    /// Size as shown on screen, with any phone rotation applied. 0 for sound-only files.
    pub width: u32,
    pub height: u32,
    /// Clockwise degrees the picture is turned when shown: 0, 90, 180 or 270.
    pub rotation: u32,
    pub fps: Option<f64>,
    pub video_codec: Option<String>,
    pub has_audio: bool,
    pub size_bytes: u64,
}

const IMAGE_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff"];

pub async fn probe(path: &Path) -> AppResult<MediaInfo> {
    let meta = std::fs::metadata(path)
        .map_err(|_| AppError::user(format!("Can't open {}. Was it moved or deleted?", path.display())))?;
    if !meta.is_file() {
        return Err(AppError::user(format!("{} is not a file.", path.display())));
    }

    let tools = tools()?;
    let mut child = command(&tools.ffprobe)
        .args(["-v", "error", "-print_format", "json", "-show_format", "-show_streams"])
        .arg(path)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let stderr = collect_stderr(&mut child);
    let mut stdout = Vec::new();
    if let Some(mut out) = child.stdout.take() {
        tokio::io::AsyncReadExt::read_to_end(&mut out, &mut stdout).await?;
    }
    let status = child.wait().await?;
    if !status.success() {
        let why = summarize_stderr(&stderr.await.unwrap_or_default());
        return Err(AppError::user(format!(
            "{} isn't a video, image or song Reevz Editz can read ({why}).",
            file_name(path)
        )));
    }
    let json: Value = serde_json::from_slice(&stdout)?;
    let mut info = parse(path, &json, meta.len())?;
    if info.kind == MediaKind::Image {
        // Phone photos are often stored sideways with an EXIF note to turn them. FFmpeg turns
        // them when it decodes, so report the size as shown.
        let turn = image_rotation(path).await;
        if turn % 180 == 90 {
            std::mem::swap(&mut info.width, &mut info.height);
        }
        info.rotation = turn;
    }
    if info.kind != MediaKind::Image && info.duration <= 0.0 {
        // Recordings made in a browser often don't say how long they are.
        info.duration = measure_duration(path).await.unwrap_or(0.0);
    }
    if info.kind != MediaKind::Image && info.duration <= 0.0 {
        return Err(AppError::user(format!("Can't tell how long {} is.", info.name)));
    }
    Ok(info)
}

/// How a video's picture and sound are stored: what re-encoding it without changing how it looks
/// needs to know, beyond `MediaInfo`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct StreamFormat {
    /// The picture's pixel format, such as "yuv420p" or "yuv420p10le" (10-bit, as in HDR video).
    pub pix_fmt: Option<String>,
    /// The picture's width as stored, before any turn. Narrower than shown when its pixels
    /// aren't square.
    pub stored_width: u32,
    /// The sound's codec, such as "aac".
    pub audio_codec: Option<String>,
}

impl StreamFormat {
    /// More than 8 bits a colour, as in HDR video.
    pub fn deep_color(&self) -> bool {
        let Some(f) = self.pix_fmt.as_deref() else { return false };
        if ["p010", "p012", "p016"].iter().any(|p| f.starts_with(p)) {
            return true;
        }
        // "yuv420p10le", "gray12be": bits after a p or y. Not "nv12", which is 8-bit.
        let name = f.trim_end_matches("le").trim_end_matches("be");
        let digits = name.len() - name.trim_end_matches(|c: char| c.is_ascii_digit()).len();
        let bits: u32 = name[name.len() - digits..].parse().unwrap_or(0);
        let before = name[..name.len() - digits].chars().last();
        bits > 8 && matches!(before, Some('p' | 'y'))
    }
}

pub async fn stream_format(path: &Path) -> AppResult<StreamFormat> {
    let tools = tools()?;
    let out = command(&tools.ffprobe)
        .args(["-v", "error", "-print_format", "json", "-show_streams"])
        .arg(path)
        .stderr(Stdio::null())
        .output()
        .await?;
    let json: Value = serde_json::from_slice(&out.stdout)?;
    Ok(parse_stream_format(&json))
}

/// Builds `StreamFormat` from FFprobe's JSON. Separate from `stream_format` so it can be tested.
pub fn parse_stream_format(json: &Value) -> StreamFormat {
    let empty = Vec::new();
    let streams = json["streams"].as_array().unwrap_or(&empty);
    let video = streams
        .iter()
        .find(|s| s["codec_type"] == "video" && s["disposition"]["attached_pic"].as_i64() != Some(1));
    let audio = streams.iter().find(|s| s["codec_type"] == "audio");
    let text = |v: &Value| v.as_str().map(str::to_owned);
    StreamFormat {
        pix_fmt: video.and_then(|v| text(&v["pix_fmt"])),
        stored_width: video.and_then(|v| v["width"].as_u64()).unwrap_or(0) as u32,
        audio_codec: audio.and_then(|a| text(&a["codec_name"])),
    }
}

/// Clockwise degrees FFmpeg turns an image by when decoding it (from its EXIF orientation).
async fn image_rotation(path: &Path) -> u32 {
    let Ok(tools) = tools() else { return 0 };
    let out = command(&tools.ffprobe)
        .args(["-v", "error", "-select_streams", "v:0", "-read_intervals", "%+#1"])
        .args(["-show_entries", "frame_side_data=rotation", "-of", "json"])
        .arg(path)
        .stderr(Stdio::null())
        .output()
        .await;
    out.ok()
        .and_then(|o| serde_json::from_slice::<Value>(&o.stdout).ok())
        .map(|json| rotation(&json["frames"][0]))
        .unwrap_or(0)
}

/// Reads every packet's end time (fast: nothing is decoded) and returns the last.
async fn measure_duration(path: &Path) -> AppResult<f64> {
    let tools = tools()?;
    let out = command(&tools.ffprobe)
        .args(["-v", "error", "-show_entries", "packet=pts_time,duration_time", "-of", "csv=p=0"])
        .arg(path)
        .stderr(Stdio::null())
        .output()
        .await?;
    let text = String::from_utf8_lossy(&out.stdout);
    Ok(text
        .lines()
        .filter_map(|line| {
            let mut parts = line.split(',').map(|p| p.trim().parse::<f64>().ok());
            let pts = parts.next().flatten()?;
            Some(pts + parts.next().flatten().unwrap_or(0.0))
        })
        .fold(0.0, f64::max))
}

fn file_name(path: &Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

/// Numbers in FFprobe's JSON are mostly strings ("12.345").
fn num(v: &Value) -> Option<f64> {
    match v {
        Value::String(s) => s.trim().parse().ok(),
        Value::Number(n) => n.as_f64(),
        _ => None,
    }
    .filter(|x: &f64| x.is_finite())
}

/// "30000/1001" → 29.97
fn rate(v: &Value) -> Option<f64> {
    let (n, d) = v.as_str()?.split_once('/')?;
    let (n, d): (f64, f64) = (n.parse().ok()?, d.parse().ok()?);
    (n > 0.0 && d > 0.0).then(|| n / d)
}

/// The width a picture is shown at: wider than it is stored when its pixels aren't square (as
/// in some camcorder video), the way FFmpeg's `iw*sar` rounds down.
fn shown_width(stored: u32, sample_aspect_ratio: &Value) -> u32 {
    let ratio = sample_aspect_ratio.as_str().and_then(|r| r.split_once(':')).and_then(|(n, d)| {
        let (n, d): (u64, u64) = (n.parse().ok()?, d.parse().ok()?);
        (n > 0 && d > 0 && n != d).then_some((n, d))
    });
    match ratio {
        Some((n, d)) => (u64::from(stored) * n / d) as u32,
        None => stored,
    }
}

fn rotation(stream: &Value) -> u32 {
    let from_side_data = stream["side_data_list"]
        .as_array()
        .and_then(|list| list.iter().find_map(|sd| num(&sd["rotation"])));
    let degrees = from_side_data.or_else(|| num(&stream["tags"]["rotate"])).unwrap_or(0.0);
    // FFprobe reports counter-clockwise turns as positive; keep a clockwise 0–359 value.
    ((-degrees.round() as i64).rem_euclid(360)) as u32
}

/// Builds `MediaInfo` from FFprobe's JSON. Separate from `probe` so it can be tested.
pub fn parse(path: &Path, json: &Value, size_bytes: u64) -> AppResult<MediaInfo> {
    let empty = Vec::new();
    let streams = json["streams"].as_array().unwrap_or(&empty);
    let is_cover_art = |s: &Value| s["disposition"]["attached_pic"].as_i64() == Some(1);
    let video = streams.iter().find(|s| s["codec_type"] == "video" && !is_cover_art(s));
    let audio = streams.iter().find(|s| s["codec_type"] == "audio");

    let ext = path
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let format_name = json["format"]["format_name"].as_str().unwrap_or("");
    // FFmpeg can show a text file as video ("tty"); that isn't something to edit.
    if format_name == "tty" {
        return Err(AppError::user(format!("{} isn't a video, image or song.", file_name(path))));
    }
    let looks_like_image = IMAGE_EXTENSIONS.contains(&ext.as_str())
        || format_name == "image2"
        || format_name.ends_with("_pipe");

    let kind = match (video, audio) {
        (Some(_), _) if looks_like_image => MediaKind::Image,
        (Some(_), _) => MediaKind::Video,
        (None, Some(_)) => MediaKind::Audio,
        (None, None) => {
            return Err(AppError::user(format!(
                "{} has no picture or sound in it.",
                file_name(path)
            )))
        }
    };

    let format_duration = num(&json["format"]["duration"]);
    let duration = match kind {
        MediaKind::Image => 0.0,
        MediaKind::Video => video.and_then(|v| num(&v["duration"])).or(format_duration).unwrap_or(0.0),
        MediaKind::Audio => format_duration.or_else(|| audio.and_then(|a| num(&a["duration"]))).unwrap_or(0.0),
    };
    let (mut width, mut height, rotation) = match video {
        Some(v) => (
            shown_width(v["width"].as_u64().unwrap_or(0) as u32, &v["sample_aspect_ratio"]),
            v["height"].as_u64().unwrap_or(0) as u32,
            rotation(v),
        ),
        None => (0, 0, 0),
    };
    if rotation % 180 == 90 {
        std::mem::swap(&mut width, &mut height);
    }

    Ok(MediaInfo {
        path: path.to_string_lossy().into_owned(),
        name: file_name(path),
        kind,
        duration,
        width,
        height,
        rotation,
        fps: video.and_then(|v| rate(&v["avg_frame_rate"]).or_else(|| rate(&v["r_frame_rate"]))),
        video_codec: video.and_then(|v| v["codec_name"].as_str().map(str::to_owned)),
        has_audio: audio.is_some(),
        size_bytes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn phone_video_turned_on_its_side() {
        let j = json!({
            "streams": [
                { "codec_type": "video", "codec_name": "h264", "width": 1920, "height": 1080,
                  "avg_frame_rate": "30000/1001", "duration": "12.5",
                  "side_data_list": [{ "side_data_type": "Display Matrix", "rotation": -90 }] },
                { "codec_type": "audio", "codec_name": "aac" }
            ],
            "format": { "format_name": "mov,mp4,m4a,3gp,3g2,mj2", "duration": "12.6" }
        });
        let info = parse(Path::new("C:/clips/a.MP4"), &j, 10).unwrap();
        assert_eq!(info.kind, MediaKind::Video);
        assert_eq!((info.width, info.height, info.rotation), (1080, 1920, 90));
        assert_eq!(info.duration, 12.5);
        assert!(info.has_audio);
        assert!((info.fps.unwrap() - 29.97).abs() < 0.01);
    }

    #[test]
    fn wide_pixels_are_shown_wider() {
        let j = json!({
            "streams": [{ "codec_type": "video", "codec_name": "h264", "width": 1440, "height": 1080,
                          "sample_aspect_ratio": "4:3", "duration": "3" }],
            "format": { "format_name": "mov,mp4,m4a,3gp,3g2,mj2", "duration": "3" }
        });
        let info = parse(Path::new("hdv.mp4"), &j, 10).unwrap();
        assert_eq!((info.width, info.height), (1920, 1080));
        // Square pixels, or nothing said, leave it as stored.
        assert_eq!(shown_width(1280, &json!("1:1")), 1280);
        assert_eq!(shown_width(1280, &json!("0:1")), 1280);
        assert_eq!(shown_width(1280, &Value::Null), 1280);
    }

    #[test]
    fn song_with_cover_art_is_audio() {
        let j = json!({
            "streams": [
                { "codec_type": "audio", "codec_name": "mp3" },
                { "codec_type": "video", "codec_name": "mjpeg", "width": 600, "height": 600,
                  "disposition": { "attached_pic": 1 } }
            ],
            "format": { "format_name": "mp3", "duration": "201.3" }
        });
        let info = parse(Path::new("song.mp3"), &j, 10).unwrap();
        assert_eq!(info.kind, MediaKind::Audio);
        assert_eq!(info.duration, 201.3);
        assert_eq!(info.width, 0);
    }

    #[test]
    fn picture_is_an_image() {
        let j = json!({
            "streams": [{ "codec_type": "video", "codec_name": "png", "width": 1081, "height": 1921 }],
            "format": { "format_name": "png_pipe" }
        });
        let info = parse(Path::new("cover.png"), &j, 10).unwrap();
        assert_eq!(info.kind, MediaKind::Image);
        assert_eq!(info.duration, 0.0);
        assert_eq!((info.width, info.height), (1081, 1921));
    }

    #[test]
    fn text_file_is_rejected() {
        let j = json!({
            "streams": [{ "codec_type": "video", "codec_name": "ansi", "width": 640, "height": 400 }],
            "format": { "format_name": "tty", "duration": "0.12" }
        });
        assert!(parse(Path::new("notes.txt"), &j, 10).is_err());
    }

    #[test]
    fn stream_format_of_an_hdr_phone_video() {
        let j = json!({
            "streams": [
                { "codec_type": "video", "codec_name": "hevc", "width": 3840, "height": 2160, "pix_fmt": "yuv420p10le" },
                { "codec_type": "audio", "codec_name": "aac" },
                { "codec_type": "video", "codec_name": "mjpeg", "width": 320, "pix_fmt": "yuvj420p",
                  "disposition": { "attached_pic": 1 } }
            ]
        });
        let f = parse_stream_format(&j);
        assert_eq!(f.pix_fmt.as_deref(), Some("yuv420p10le"));
        assert_eq!(f.stored_width, 3840);
        assert_eq!(f.audio_codec.as_deref(), Some("aac"));
        assert!(f.deep_color());
        let with = |p: &str| StreamFormat { pix_fmt: Some(p.into()), ..Default::default() };
        for deep in ["p010le", "yuv422p10le", "yuv420p12be", "gbrp16le"] {
            assert!(with(deep).deep_color(), "{deep}");
        }
        for plain in ["yuv420p", "yuvj420p", "nv12", "yuv410p", "yuv444p", "rgb24"] {
            assert!(!with(plain).deep_color(), "{plain}");
        }
        assert_eq!(parse_stream_format(&json!({})), StreamFormat::default());
    }

    #[test]
    fn empty_file_is_rejected() {
        let j = json!({ "streams": [], "format": { "format_name": "data" } });
        assert!(parse(Path::new("x.bin"), &j, 10).is_err());
    }
}
