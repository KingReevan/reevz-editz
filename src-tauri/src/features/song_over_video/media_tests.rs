//! End-to-end checks that run real FFmpeg on generated clips. Not run by plain `npm test`,
//! because they need FFmpeg installed: run them with `npm run test:media`.

use std::{path::PathBuf, time::Instant};

use super::plan::{self, ExportRequest};
use crate::{
    engine::{
        ffmpeg,
        probe::{self, MediaKind},
        render::run_steps,
        scratch::ScratchDir,
        waveform,
    },
    error::AppError,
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

fn request(visual: &PathBuf, song: &PathBuf, out: &PathBuf) -> ExportRequest {
    ExportRequest {
        visual_path: s(visual).into(),
        song_path: s(song).into(),
        output_path: s(out).into(),
        song_start: 5.0,
        part_length: None,
        song_volume: 1.0,
        keep_original_sound: false,
        original_volume: 0.4,
    }
}

/// A 20 s song, as an MP3.
async fn make_song() -> PathBuf {
    let song = scratch("song.mp3");
    ffmpeg(&["-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=20", "-c:a", "libmp3lame", "-b:a", "192k", s(&song)]).await;
    song
}

async fn export(req: &ExportRequest) -> (plan::Plan, probe::MediaInfo, f64) {
    let visual = probe::probe(req.visual_path.as_ref()).await.unwrap();
    let song = probe::probe(req.song_path.as_ref()).await.unwrap();
    let out = PathBuf::from(&req.output_path);
    let scratch = ScratchDir::new("test-export").unwrap();
    let target = plan::Target { write_to: &out, scratch: scratch.path(), aac_encoder: ffmpeg::aac_encoder().await };
    let plan = plan::build(req, &visual, &song, &target).unwrap();
    let started = Instant::now();
    let mut last = 0.0;
    let mut labels = Vec::new();
    run_steps(&plan.steps, &CancelToken::default(), |label, p| {
        assert!(p >= last - 1e-9, "progress only goes forward ({last} then {p})");
        last = p;
        labels.extend(label.map(str::to_owned));
    })
    .await
    .unwrap();
    let secs = started.elapsed().as_secs_f64();
    assert!(last > 0.9, "progress was reported (last {last})");
    assert_eq!(labels.len(), plan.steps.len());
    (plan, probe::probe(&out).await.unwrap(), secs)
}

#[tokio::test]
#[ignore = "needs FFmpeg"]
async fn song_over_a_rotated_phone_video_keeps_picture_and_rotation() {
    let song = make_song().await;
    let flat = scratch("flat.mp4");
    let clip = scratch("phone.mp4");
    ffmpeg(&[
        "-y", "-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=30:duration=6",
        "-f", "lavfi", "-i", "sine=frequency=300:duration=6",
        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", s(&flat),
    ])
    .await;
    // Like a phone video filmed upright: stored sideways, turned when shown.
    ffmpeg(&["-y", "-display_rotation", "90", "-i", s(&flat), "-c", "copy", s(&clip)]).await;
    let source = probe::probe(&clip).await.unwrap();
    assert_eq!((source.width, source.height), (1080, 1920));

    let mut req = request(&clip, &song, &scratch("phone_with_song.mp4"));
    req.keep_original_sound = true;
    let (plan, out, secs) = export(&req).await;
    println!("video export: {secs:.2}s");
    assert!(plan.video_copied);
    assert_eq!(out.kind, MediaKind::Video);
    assert!(out.has_audio);
    assert_eq!((out.width, out.height, out.rotation), (1080, 1920, source.rotation));
    assert!((out.duration - 6.0).abs() < 0.1, "duration {}", out.duration);
}

#[tokio::test]
#[ignore = "needs FFmpeg"]
async fn image_becomes_a_video_as_long_as_the_part() {
    let song = make_song().await;
    let img = scratch("cover odd%size.png");
    ffmpeg(&["-y", "-f", "lavfi", "-i", "testsrc2=size=1081x1921", "-frames:v", "1", s(&img)]).await;

    let mut req = request(&img, &song, &scratch("cover_with_song.mp4"));
    req.part_length = Some(12.0);
    let (plan, out, secs) = export(&req).await;
    println!("image export (12 s at 1080x1920): {secs:.2}s");
    assert_eq!((out.width, out.height), (plan.width, plan.height));
    assert_eq!((out.width, out.height), (1080, 1920));
    assert!(out.has_audio);
    assert!((out.duration - 12.0).abs() < 0.1, "duration {}", out.duration);
}

#[tokio::test]
#[ignore = "needs FFmpeg"]
async fn three_minutes_of_4k_from_an_image_is_quick() {
    let song = scratch("long.mp3");
    ffmpeg(&["-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=200", "-c:a", "libmp3lame", "-b:a", "192k", s(&song)]).await;
    let img = scratch("big.png");
    ffmpeg(&["-y", "-f", "lavfi", "-i", "testsrc2=size=2160x3840", "-frames:v", "1", s(&img)]).await;
    let mut req = request(&img, &song, &scratch("big_with_song.mp4"));
    req.part_length = Some(180.0);
    let (_, out, secs) = export(&req).await;
    println!("image export (3:00 at 2160x3840, {}): {secs:.2}s", ffmpeg::aac_encoder().await);
    assert_eq!((out.width, out.height), (2160, 3840));
    assert!((out.duration - 180.0).abs() < 0.1, "duration {}", out.duration);
}

#[tokio::test]
#[ignore = "needs FFmpeg"]
async fn waveform_measures_the_song() {
    let song = make_song().await;
    let w = waveform::compute(&song, 400).await.unwrap();
    assert_eq!(w.peaks.len(), 400);
    assert!((w.duration - 20.0).abs() < 0.1, "duration {}", w.duration);
    assert!(w.peaks.iter().all(|p| (0.0..=1.0).contains(p)));
}

#[tokio::test]
#[ignore = "needs FFmpeg"]
async fn cancel_stops_ffmpeg() {
    let song = make_song().await;
    let img = scratch("cancel.png");
    ffmpeg(&["-y", "-f", "lavfi", "-i", "testsrc2=size=2160x3840", "-frames:v", "1", s(&img)]).await;
    let out = scratch("cancelled.mp4");
    let req = request(&img, &song, &out);
    let visual = probe::probe(&img).await.unwrap();
    let song = probe::probe(&song).await.unwrap();
    let scratch = ScratchDir::new("test-cancel").unwrap();
    let target = plan::Target { write_to: &out, scratch: scratch.path(), aac_encoder: "aac" };
    let plan = plan::build(&req, &visual, &song, &target).unwrap();

    let token = CancelToken::default();
    let canceller = token.clone();
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        canceller.cancel();
    });
    let started = Instant::now();
    let result = run_steps(&plan.steps, &token, |_, _| {}).await;
    assert!(matches!(result, Err(AppError::Cancelled)), "{result:?}");
    assert!(started.elapsed().as_secs_f64() < 3.0);
}

#[tokio::test]
#[ignore = "needs FFmpeg"]
async fn sideways_phone_photo_is_reported_and_exported_upright() {
    let song = make_song().await;
    let photo = scratch("phone_photo.jpg");
    // A JPEG stored 1600x1200 with EXIF orientation 6 ("turn 90 degrees clockwise to view").
    ffmpeg(&["-y", "-f", "lavfi", "-i", "testsrc2=size=1600x1200", "-frames:v", "1", s(&photo)]).await;
    let mut bytes = std::fs::read(&photo).unwrap();
    // APP1 Exif segment, big-endian TIFF, one IFD entry: Orientation (0x0112) SHORT = 6.
    let exif: [u8; 36] = [
        0xFF, 0xE1, 0x00, 0x22, b'E', b'x', b'i', b'f', 0, 0, b'M', b'M', 0, 0x2A, 0, 0, 0, 8, 0, 1,
        0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0,
    ];
    bytes.splice(2..2, exif);
    std::fs::write(&photo, bytes).unwrap();

    let info = probe::probe(&photo).await.unwrap();
    assert_eq!((info.width, info.height, info.rotation), (1200, 1600, 90));

    let mut req = request(&photo, &song, &scratch("phone_photo_with_song.mp4"));
    req.part_length = Some(3.0);
    let (plan, out, _) = export(&req).await;
    assert_eq!((out.width, out.height), (1200, 1600));
    assert_eq!((plan.width, plan.height), (1200, 1600));
}
