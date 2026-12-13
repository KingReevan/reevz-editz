//! End-to-end checks that run real FFmpeg on generated clips. Not run by plain `npm test`,
//! because they need FFmpeg installed: run them with `npm run test:media`.

use std::path::PathBuf;

use serde_json::Value;

use super::plan::{self, ExportRequest};
use crate::engine::png::encode;
use crate::{
    engine::{
        ffmpeg::{self, command, tools},
        probe::{self, MediaInfo},
        render::run_steps,
        scratch::ScratchDir,
    },
    jobs::CancelToken,
};

fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join("reevz-editz-tests");
    std::fs::create_dir_all(&dir).unwrap();
    dir.join(name)
}

fn s(p: &PathBuf) -> &str {
    p.to_str().unwrap()
}

async fn ffmpeg(args: &[&str]) {
    ffmpeg::run_with_progress(args, 0.0, &CancelToken::default(), |_| {}).await.unwrap();
}

/// A solid-colour counter picture, as the UI would send it.
async fn picture(colour: &str) -> String {
    let file = scratch(&format!("counter_{colour}.png"));
    ffmpeg(&["-y", "-f", "lavfi", "-i", &format!("color=c={colour}:s=64x32"), "-frames:v", "1", "-update", "1", s(&file)])
        .await;
    encode(&std::fs::read(&file).unwrap())
}

async fn export(video: &PathBuf, out: &PathBuf, pictures: Vec<String>, changes: &[f64], (x, y): (i64, i64)) -> plan::Plan {
    let req = ExportRequest {
        video_path: s(video).into(),
        output_path: s(out).into(),
        pictures,
        changes: changes.to_vec(),
        x,
        y,
    };
    let info = probe::probe(video).await.unwrap();
    let format = probe::stream_format(video).await.unwrap();
    let dir = ScratchDir::new("test-counter").unwrap();
    let target = plan::Target { write_to: out, scratch: dir.path(), aac_encoder: ffmpeg::aac_encoder().await };
    let plan = plan::build(&req, &info, &format, &target).unwrap();
    for (file, bytes) in &plan.files {
        std::fs::write(file, bytes).unwrap();
    }
    run_steps(&plan.steps, &CancelToken::default(), |_, _| {}).await.unwrap();
    plan
}

/// The first video stream, as FFprobe reads it, with its frames counted.
async fn video_stream(path: &PathBuf) -> Value {
    let out = command(&tools().unwrap().ffprobe)
        .args(["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_streams", "-of", "json"])
        .arg(path)
        .output()
        .await
        .unwrap();
    serde_json::from_slice::<Value>(&out.stdout).unwrap()["streams"][0].clone()
}

async fn audio_codec(path: &PathBuf) -> Option<String> {
    probe::stream_format(path).await.unwrap().audio_codec
}

/// The colour of one pixel of frame `n`, as RGB.
async fn pixel(path: &PathBuf, n: u32, x: u32, y: u32) -> [u8; 3] {
    let out = command(&tools().unwrap().ffmpeg)
        .args(["-v", "error", "-i"])
        .arg(path)
        .args(["-vf", &format!("select=eq(n\\,{n}),format=rgb24,crop=1:1:{x}:{y}")])
        .args(["-frames:v", "1", "-f", "rawvideo", "pipe:1"])
        .output()
        .await
        .unwrap();
    out.stdout[..3].try_into().unwrap()
}

fn colour(rgb: [u8; 3]) -> &'static str {
    match rgb {
        [r, g, b] if r > 200 && g < 60 && b < 60 => "red",
        [r, g, b] if r < 60 && g > 200 && b < 60 => "lime",
        [r, g, b] if r < 60 && g < 60 && b > 200 => "blue",
        _ => "other",
    }
}

fn same_size(a: &MediaInfo, b: &MediaInfo) {
    assert_eq!((a.width, a.height), (b.width, b.height), "size as shown");
}

#[tokio::test]
#[ignore = "needs FFmpeg"]
async fn counter_changes_on_the_marked_frames_and_nothing_else_changes() {
    let clip = scratch("count_me.mp4");
    ffmpeg(&[
        "-y", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=4",
        "-f", "lavfi", "-i", "sine=frequency=300:duration=4",
        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", s(&clip),
    ])
    .await;
    let out = scratch("count_me_counted.mp4");
    let pictures = vec![picture("red").await, picture("lime").await, picture("blue").await];
    // Frames 30 and 61 (at 30 fps).
    let plan = export(&clip, &out, pictures, &[1.0, 61.0 / 30.0], (1100, 40)).await;
    assert!(plan.audio_copied);

    let (before, after) = (probe::probe(&clip).await.unwrap(), probe::probe(&out).await.unwrap());
    same_size(&before, &after);
    let (a, b) = (video_stream(&clip).await, video_stream(&out).await);
    assert_eq!(b["r_frame_rate"], a["r_frame_rate"]);
    assert_eq!(b["nb_read_frames"], a["nb_read_frames"], "every frame is kept");
    assert_eq!(b["pix_fmt"], "yuv420p");
    assert_eq!(audio_codec(&out).await.as_deref(), Some("aac"));
    assert!((after.duration - before.duration).abs() < 0.05);

    for (frame, want) in [(0, "red"), (29, "red"), (30, "lime"), (60, "lime"), (61, "blue"), (119, "blue")] {
        assert_eq!(colour(pixel(&out, frame, 1132, 56).await), want, "frame {frame}");
    }
    // Outside the counter, the picture is the original's.
    assert_eq!(colour(pixel(&out, 30, 1090, 56).await), colour(pixel(&clip, 30, 1090, 56).await));
}

#[tokio::test]
#[ignore = "needs FFmpeg"]
async fn a_video_that_starts_late_counts_on_the_same_frames() {
    let flat = scratch("count_late_flat.mp4");
    ffmpeg(&[
        "-y", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=3",
        "-f", "lavfi", "-i", "sine=frequency=300:duration=3",
        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", s(&flat),
    ])
    .await;
    // Its first frame is at 0.5 s, and the preview says so too.
    let clip = scratch("count_late.mp4");
    ffmpeg(&["-y", "-i", s(&flat), "-c", "copy", "-output_ts_offset", "0.5", s(&clip)]).await;
    let out = scratch("count_late_counted.mp4");
    // Frame 30, a second in.
    export(&clip, &out, vec![picture("red").await, picture("lime").await], &[1.5], (1100, 40)).await;
    for (frame, want) in [(0, "red"), (29, "red"), (30, "lime"), (89, "lime")] {
        assert_eq!(colour(pixel(&out, frame, 1132, 56).await), want, "frame {frame}");
    }
    let (a, b) = (video_stream(&clip).await, video_stream(&out).await);
    assert_eq!(b["nb_read_frames"], a["nb_read_frames"]);
}

#[tokio::test]
#[ignore = "needs FFmpeg"]
async fn phone_video_at_29_97_keeps_its_size_and_rate() {
    let flat = scratch("count_flat.mp4");
    let clip = scratch("count_phone.mov");
    ffmpeg(&[
        "-y", "-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=30000/1001:duration=3",
        "-f", "lavfi", "-i", "anoisesrc=duration=3",
        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "pcm_s16le", "-shortest", s(&flat),
    ])
    .await;
    // Filmed upright: stored sideways, turned when shown. Sound an MP4 can't copy.
    ffmpeg(&["-y", "-display_rotation", "90", "-i", s(&flat), "-c", "copy", s(&clip)]).await;
    let out = scratch("count_phone_counted.mp4");
    let plan = export(&clip, &out, vec![picture("red").await, picture("blue").await], &[1.5], (20, 1800)).await;
    assert!(!plan.audio_copied);

    let (before, after) = (probe::probe(&clip).await.unwrap(), probe::probe(&out).await.unwrap());
    assert_eq!((before.width, before.height), (1080, 1920));
    same_size(&before, &after);
    assert_eq!(after.rotation, 0, "stored upright, so it shows the same everywhere");
    let (a, b) = (video_stream(&clip).await, video_stream(&out).await);
    assert_eq!(b["r_frame_rate"], "30000/1001");
    assert_eq!(b["nb_read_frames"], a["nb_read_frames"]);
    assert_eq!(audio_codec(&out).await.as_deref(), Some("aac"));
}

#[tokio::test]
#[ignore = "needs FFmpeg"]
async fn ten_bit_video_stays_ten_bit() {
    let clip = scratch("count_hdr.mp4");
    ffmpeg(&[
        "-y", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=25:duration=1",
        "-c:v", "libx265", "-preset", "ultrafast", "-pix_fmt", "yuv420p10le", "-x265-params", "log-level=error", s(&clip),
    ])
    .await;
    let out = scratch("count_hdr_counted.mp4");
    export(&clip, &out, vec![picture("white").await], &[], (10, 10)).await;
    let b = video_stream(&out).await;
    assert_eq!(b["codec_name"], "hevc");
    assert_eq!(b["pix_fmt"], "yuv420p10le");
    assert_eq!((b["width"].as_u64(), b["height"].as_u64()), (Some(640), Some(360)));
    assert_eq!(b["nb_read_frames"], "25");
}

#[tokio::test]
#[ignore = "needs FFmpeg"]
async fn odd_sizes_and_wide_pixels_are_kept() {
    let odd = scratch("count_odd.mp4");
    ffmpeg(&[
        "-y", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30:duration=1", "-vf", "scale=641:361",
        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv444p", s(&odd),
    ])
    .await;
    let out = scratch("count_odd_counted.mp4");
    export(&odd, &out, vec![picture("red").await], &[], (0, 0)).await;
    let b = video_stream(&out).await;
    assert_eq!((b["width"].as_u64(), b["height"].as_u64()), (Some(641), Some(361)));

    // Stored 720×480, shown wider (as from a DVD or old camcorder).
    let wide = scratch("count_wide.mp4");
    ffmpeg(&[
        "-y", "-f", "lavfi", "-i", "testsrc2=size=720x480:rate=30:duration=1", "-vf", "setsar=32/27",
        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", s(&wide),
    ])
    .await;
    let out = scratch("count_wide_counted.mp4");
    export(&wide, &out, vec![picture("red").await], &[], (700, 400)).await;
    let (a, b) = (video_stream(&wide).await, video_stream(&out).await);
    assert_eq!((b["width"].as_u64(), b["height"].as_u64()), (Some(720), Some(480)));
    assert_eq!(b["sample_aspect_ratio"], a["sample_aspect_ratio"]);
    same_size(&probe::probe(&wide).await.unwrap(), &probe::probe(&out).await.unwrap());
}
