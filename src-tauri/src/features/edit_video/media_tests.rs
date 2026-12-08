//! End-to-end checks that run real FFmpeg on generated clips. Not run by plain `npm test`,
//! because they need FFmpeg installed: run them with `npm run test:media`.

use std::{path::PathBuf, process::Stdio, time::Instant};

use super::plan::{self, ExportRequest, Piece};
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

/// The brightness of each frame of `path`, read from its middle pixel.
async fn brightness(path: &PathBuf) -> Vec<u8> {
    let tools = ffmpeg::tools().unwrap();
    let out = ffmpeg::command(&tools.ffmpeg)
        .args(["-v", "error", "-i", s(path), "-f", "rawvideo", "-pix_fmt", "yuv420p", "-"])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
        .await
        .unwrap();
    // Each frame is a 64×64 brightness plane followed by two 32×32 colour planes.
    out.stdout.chunks_exact(64 * 64 * 3 / 2).map(|frame| frame[32 * 64 + 32]).collect()
}

/// The frame number each frame of `path` shows (mod 32).
async fn frame_numbers(path: &PathBuf) -> Vec<u32> {
    brightness(path).await.iter().map(|&b| (f64::from(b) / 8.0).round() as u32 % 32).collect()
}

/// Clips one after another from the start of the edit, from (start, end) pairs.
fn back_to_back(clips: &[(f64, f64)]) -> Vec<Piece> {
    let mut at = 0.0;
    clips
        .iter()
        .map(|&(start, end)| {
            let p = Piece { at, start, end };
            at += end - start;
            p
        })
        .collect()
}

/// The same clips on the picture and sound tracks, as the timeline starts out.
fn request(source: &PathBuf, out: &PathBuf, clips: &[(f64, f64)]) -> ExportRequest {
    tracks(source, out, back_to_back(clips), back_to_back(clips))
}

fn tracks(source: &PathBuf, out: &PathBuf, video: Vec<Piece>, audio: Vec<Piece>) -> ExportRequest {
    ExportRequest { source_path: s(source).into(), output_path: s(out).into(), video, audio }
}

async fn export(req: &ExportRequest) -> (plan::Plan, probe::MediaInfo, f64) {
    let source = probe::probe(req.source_path.as_ref()).await.unwrap();
    let out = PathBuf::from(&req.output_path);
    let graph_path = out.with_extension("graph.txt");
    let target = plan::Target { write_to: &out, aac_encoder: ffmpeg::aac_encoder().await, graph_path: &graph_path };
    let plan = plan::build(req, &source, &target).unwrap();
    if let Some(graph) = &plan.graph_file {
        std::fs::write(&graph_path, graph).unwrap();
    }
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
    assert_eq!(plan.video.len(), 3);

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
    assert_eq!(plan.video.len(), 2);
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
async fn reordered_and_repeated_clips_keep_their_frames() {
    let source = counting_video("count_order.mp4", 8, true).await;
    let out = scratch("count_order_cut.mp4");
    // The end of the video, then its start, then the end again.
    let req = request(&source, &out, &[(5.0, 5.5), (1.0, 1.5), (5.0, 5.2)]);
    let (plan, info, _) = export(&req).await;
    // Per track: one reading for the first clip; the second jumps back and reads on into the third.
    assert_eq!(plan.inputs, 4);
    let expected: Vec<u32> = (150..165).chain(30..45).chain(150..156).map(|n| n % 32).collect();
    assert_eq!(frame_numbers(&out).await, expected);
    assert!((info.duration - 1.2).abs() < 0.04, "duration {}", info.duration);
}

#[tokio::test]
#[ignore = "needs FFmpeg"]
async fn readings_can_take_turns() {
    let source = counting_video("count_turns.mp4", 8, true).await;
    let out = scratch("count_turns_cut.mp4");
    // Early, late, then early again further on: the first reading waits while the second plays.
    let req = request(&source, &out, &[(1.0, 1.5), (6.0, 6.5), (2.0, 2.3)]);
    let (plan, _, _) = export(&req).await;
    assert_eq!(plan.inputs, 4);
    let expected: Vec<u32> = (30..45).chain(180..195).chain(60..69).map(|n| n % 32).collect();
    assert_eq!(frame_numbers(&out).await, expected);
}

#[tokio::test]
#[ignore = "needs FFmpeg"]
async fn gaps_are_black() {
    let source = counting_video("count_gap.mp4", 4, false).await;
    let out = scratch("count_gap_cut.mp4");
    // Half a second of nothing, then frames 60–74, then nothing until 1.5 s.
    let video = vec![Piece { at: 0.5, start: 2.0, end: 2.5 }];
    let req = tracks(&source, &out, video, vec![]);
    let (_, info, _) = export(&req).await;
    let frames = brightness(&out).await;
    assert_eq!(frames.len(), 30);
    assert!(frames[..15].iter().all(|&b| b <= 20), "black: {:?}", &frames[..15]);
    let numbers: Vec<u32> = frames[15..].iter().map(|&b| (f64::from(b) / 8.0).round() as u32 % 32).collect();
    assert_eq!(numbers, (60..75).map(|n| n % 32).collect::<Vec<_>>());
    assert!(!info.has_audio);
}

#[tokio::test]
#[ignore = "needs FFmpeg"]
async fn sound_moved_out_of_step_plays_when_placed() {
    // Silence with a beep from 2.0 s to 2.2 s.
    let source = scratch("beep.mp4");
    ffmpeg(&[
        "-y", "-f", "lavfi", "-i", "testsrc2=size=64x64:rate=30:duration=4",
        "-f", "lavfi", "-i", "aevalsrc='if(between(t,2,2.2),0.8*sin(2*PI*440*t),0)':s=48000:d=4",
        "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", s(&source),
    ])
    .await;
    let out = scratch("beep_moved.mp4");
    // The picture as it was; the sound from 1 s on, so the beep comes at 1 s.
    let video = back_to_back(&[(0.0, 3.0)]);
    let audio = vec![Piece { at: 0.0, start: 1.0, end: 4.0 }];
    let (_, info, _) = export(&tracks(&source, &out, video, audio)).await;
    assert!((info.duration - 3.0).abs() < 0.05, "duration {}", info.duration);

    let tools = ffmpeg::tools().unwrap();
    let log = ffmpeg::command(&tools.ffmpeg)
        .args(["-i", s(&out), "-af", "silencedetect=n=-30dB:d=0.1", "-f", "null", "-"])
        .stdout(Stdio::null())
        .output()
        .await
        .unwrap();
    let text = String::from_utf8_lossy(&log.stderr);
    let beep_at: f64 = text
        .split("silence_end: ")
        .nth(1)
        .and_then(|rest| rest.split_whitespace().next())
        .and_then(|n| n.parse().ok())
        .unwrap_or_else(|| panic!("no beep found in {text}"));
    assert!((beep_at - 1.0).abs() < 0.03, "beep at {beep_at}");
}

#[tokio::test]
#[ignore = "needs FFmpeg"]
async fn a_long_jump_cut_edit_keeps_every_frame() {
    let source = counting_video("count_jumps.mp4", 20, true).await;
    let out = scratch("count_jumps_cut.mp4");
    // 150 cuts: two frames kept, two dropped, over and over.
    let clips: Vec<(f64, f64)> = (0..150).map(|i| (f64::from(i * 4) / 30.0, f64::from(i * 4 + 2) / 30.0)).collect();
    let (plan, _, secs) = export(&request(&source, &out, &clips)).await;
    println!("150-cut export: {secs:.2}s");
    assert!(plan.graph_file.is_some());
    let expected: Vec<u32> = (0..150).flat_map(|i| [i * 4, i * 4 + 1]).map(|n| n % 32).collect();
    assert_eq!(frame_numbers(&out).await, expected);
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
