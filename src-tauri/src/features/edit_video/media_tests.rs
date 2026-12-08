//! End-to-end checks that run real FFmpeg on generated clips. Not run by plain `npm test`,
//! because they need FFmpeg installed: run them with `npm run test:media`.

use std::{path::PathBuf, process::Stdio, time::Instant};

use super::plan::{self, ExportRequest, Part};
use crate::{
    engine::{
        ffmpeg,
        probe::{self, MediaKind},
        render::run_steps,
        thumbnails,
    },
    jobs::CancelToken,
};

fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join("reevz-editz-tests").join("edit-video");
    std::fs::create_dir_all(&dir).unwrap();
    dir.join(name)
}

fn s(p: &PathBuf) -> &str {
    p.to_str().unwrap()
}

async fn ffmpeg(args: &[&str]) {
    ffmpeg::run_with_progress(args, 0.0, &CancelToken::default(), |_| {}).await.unwrap();
}

/// A 64×64 video at 30 fps whose brightness counts frames: frame `n` is `(n * 8) % 256`, so
/// every frame in a run of 32 can be told apart after a lossy export. Keyframes every second.
async fn counting_video(name: &str, secs: u32, audio: bool) -> PathBuf {
    let path = scratch(name);
    let picture = format!("nullsrc=s=64x64:r=30:d={secs},format=yuv420p,geq=lum='mod(N*8,256)':cb=128:cr=128");
    let sound = format!("sine=frequency=440:duration={secs}");
    let mut args = vec!["-y", "-f", "lavfi", "-i", picture.as_str()];
    if audio {
        args.extend(["-f", "lavfi", "-i", sound.as_str(), "-c:a", "aac"]);
    }
    args.extend(["-c:v", "libx264", "-qp", "0", "-g", "30", "-pix_fmt", "yuv420p", s(&path)]);
    ffmpeg(&args).await;
    path
}

/// The frame number each frame of `path` shows (mod 32), read from its middle pixel.
async fn frame_numbers(path: &PathBuf) -> Vec<u32> {
    let tools = ffmpeg::tools().unwrap();
    let out = ffmpeg::command(&tools.ffmpeg)
        .args(["-v", "error", "-i", s(path), "-f", "rawvideo", "-pix_fmt", "yuv420p", "-"])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
        .await
        .unwrap();
    // Each frame is a 64×64 brightness plane followed by two 32×32 colour planes.
    out.stdout
        .chunks_exact(64 * 64 * 3 / 2)
        .map(|frame| (f64::from(frame[32 * 64 + 32]) / 8.0).round() as u32 % 32)
        .collect()
}

fn request(source: &PathBuf, out: &PathBuf, clips: &[(f64, f64)]) -> ExportRequest {
    ExportRequest {
        source_path: s(source).into(),
        output_path: s(out).into(),
        clips: clips.iter().map(|&(start, end)| Part { start, end }).collect(),
    }
}

async fn export(req: &ExportRequest) -> (plan::Plan, probe::MediaInfo, f64) {
    let source = probe::probe(req.source_path.as_ref()).await.unwrap();
    let out = PathBuf::from(&req.output_path);
    let target = plan::Target { write_to: &out, aac_encoder: ffmpeg::aac_encoder().await };
    let plan = plan::build(req, &source, &target).unwrap();
    let started = Instant::now();
    let mut last = 0.0;
    run_steps(&plan.steps, &CancelToken::default(), |_, p| {
        assert!(p >= last - 1e-9, "progress only goes forward ({last} then {p})");
        last = p;
    })
    .await
    .unwrap();
    let secs = started.elapsed().as_secs_f64();
    assert!(last > 0.9, "progress was reported (last {last})");
    (plan, probe::probe(&out).await.unwrap(), secs)
}

#[tokio::test]
#[ignore = "needs FFmpeg"]
async fn keeps_exactly_the_frames_on_the_timeline() {
    let source = counting_video("count.mp4", 10, true).await;
    let out = scratch("count_cut.mp4");
    // Cuts away from keyframes: frames 45–74, 105–119 and 270–299.
    let req = request(&source, &out, &[(1.5, 2.5), (3.5, 4.0), (9.0, 10.0)]);
    let (plan, info, secs) = export(&req).await;
    println!("cut export: {secs:.2}s");
    assert_eq!(plan.parts.len(), 3);

    let expected: Vec<u32> = (45..75).chain(105..120).chain(270..300).map(|n| n % 32).collect();
    assert_eq!(frame_numbers(&out).await, expected);
    assert!(info.has_audio);
    assert!((info.duration - 2.5).abs() < 0.04, "duration {}", info.duration);
}

#[tokio::test]
#[ignore = "needs FFmpeg"]
async fn first_frame_and_touching_clips_are_kept_whole() {
    let source = counting_video("count_start.mp4", 4, true).await;
    let out = scratch("count_start_cut.mp4");
    // Starts on the very first frame; the second clip touches the first, so nothing is lost.
    let req = request(&source, &out, &[(0.0, 0.5), (0.5, 1.0), (2.0, 2.1)]);
    let (plan, _, _) = export(&req).await;
    assert_eq!(plan.parts.len(), 2);
    let expected: Vec<u32> = (0..30).chain(60..63).map(|n| n % 32).collect();
    assert_eq!(frame_numbers(&out).await, expected);
}

#[tokio::test]
#[ignore = "needs FFmpeg"]
async fn a_video_without_sound_exports_without_sound() {
    let source = counting_video("count_silent.mp4", 4, false).await;
    let out = scratch("count_silent_cut.mp4");
    let (_, info, _) = export(&request(&source, &out, &[(0.0, 1.0), (3.0, 4.0)])).await;
    assert!(!info.has_audio);
    assert_eq!(frame_numbers(&out).await.len(), 60);
}

#[tokio::test]
#[ignore = "needs FFmpeg"]
async fn a_phone_video_comes_out_upright() {
    let flat = scratch("flat.mp4");
    let phone = scratch("phone.mp4");
    ffmpeg(&[
        "-y", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30:duration=4",
        "-f", "lavfi", "-i", "sine=frequency=300:duration=4",
        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", s(&flat),
    ])
    .await;
    // Stored sideways and turned when shown, like a phone video filmed upright.
    ffmpeg(&["-y", "-display_rotation", "90", "-i", s(&flat), "-c", "copy", s(&phone)]).await;

    let out = scratch("phone_cut.mp4");
    let (plan, info, _) = export(&request(&phone, &out, &[(0.5, 1.5), (2.5, 3.5)])).await;
    assert_eq!((plan.width, plan.height), (180, 320));
    assert_eq!((info.width, info.height, info.rotation), (180, 320, 0));
    assert!((info.duration - 2.0).abs() < 0.04, "duration {}", info.duration);
}

#[tokio::test]
#[ignore = "needs FFmpeg"]
async fn filmstrip_is_one_tiled_jpeg() {
    let source = counting_video("count_thumbs.mp4", 6, false).await;
    let layout = thumbnails::Layout { interval_ms: 1000, count: 6, columns: 4, height: 32 };
    let jpeg = thumbnails::filmstrip(&source, layout).await.unwrap();
    let path = scratch("thumbs.jpg");
    std::fs::write(&path, jpeg).unwrap();
    let info = probe::probe(&path).await.unwrap();
    assert_eq!(info.kind, MediaKind::Image);
    // 4 columns × 2 rows of 32×32 pictures.
    assert_eq!((info.width, info.height), (128, 64));
}
