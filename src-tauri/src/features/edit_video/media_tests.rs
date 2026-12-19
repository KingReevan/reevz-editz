//! End-to-end checks that run real FFmpeg on generated clips. Not run by plain `npm test`,
//! because they need FFmpeg installed: run them with `npm run test:media`.

use std::{path::PathBuf, process::Stdio, time::Instant};

use super::plan::{self, ExportRequest, GraphicSource, Piece, Shown};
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
            let p = Piece::new(at, start, end);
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
    layers(&[source], out, vec![video], vec![audio])
}

/// Picture tracks (bottom first) and sound tracks of clips from `sources`, in the first video's frame.
fn layers(sources: &[&PathBuf], out: &PathBuf, video: Vec<Vec<Piece>>, audio: Vec<Vec<Piece>>) -> ExportRequest {
    ExportRequest {
        output_path: s(out).into(),
        sources: sources.iter().map(|p| s(p).to_owned()).collect(),
        texts: Vec::new(),
        width: 0,
        height: 0,
        fps: 0.0,
        duration: 0.0,
        video,
        audio,
        graphics: vec![],
    }
}

async fn export(req: &ExportRequest) -> (plan::Plan, probe::MediaInfo, f64) {
    let mut sources = Vec::new();
    for path in &req.sources {
        sources.push(probe::probe(path.as_ref()).await.unwrap());
    }
    let out = PathBuf::from(&req.output_path);
    if !req.graphics.is_empty() {
        let dir = out.with_extension("graphics");
        std::fs::create_dir_all(&dir).unwrap();
        let (graphics, files) = plan::graphic_files(req, req.fps, &dir).unwrap();
        for (path, bytes) in &files {
            std::fs::write(path, bytes).unwrap();
        }
        sources.extend(graphics);
    }
    let graph_path = out.with_extension("graph.txt");
    let target = plan::Target { write_to: &out, aac_encoder: ffmpeg::aac_encoder().await, graph_path: &graph_path };
    let plan = plan::build(req, &sources, &target).unwrap();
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
    assert_eq!(plan.video[0].len(), 3);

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
    assert_eq!(plan.video[0].len(), 2);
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
    let video = vec![Piece::new(0.5, 2.0, 2.5)];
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
    let audio = vec![Piece::new(0.0, 1.0, 4.0)];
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

/// A video of one flat colour.
async fn flat_video(name: &str, color: &str, size: &str, rate: u32, secs: u32) -> PathBuf {
    let path = scratch(name);
    let picture = format!("color=c={color}:s={size}:r={rate}:d={secs}");
    ffmpeg(&["-y", "-f", "lavfi", "-i", &picture, "-c:v", "libx264", "-qp", "0", "-pix_fmt", "yuv420p", s(&path)]).await;
    path
}

/// Every frame of `path` as rows of brightness, `width` pixels wide.
async fn gray_frames(path: &PathBuf, width: usize, height: usize) -> Vec<Vec<u8>> {
    let tools = ffmpeg::tools().unwrap();
    let out = ffmpeg::command(&tools.ffmpeg)
        .args(["-v", "error", "-i", s(path), "-f", "rawvideo", "-pix_fmt", "gray", "-"])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
        .await
        .unwrap();
    out.stdout.chunks_exact(width * height).map(<[u8]>::to_vec).collect()
}

fn clip(source: usize, at: f64, start: f64, end: f64) -> Piece {
    Piece { source, ..Piece::new(at, start, end) }
}

#[tokio::test]
#[ignore = "needs FFmpeg"]
async fn an_overlay_sits_where_it_was_put() {
    // Grey underneath; a white square picture over it.
    let base = flat_video("grey.mp4", "0x404040", "160x90", 30, 2).await;
    let logo = scratch("white.png");
    ffmpeg(&["-y", "-f", "lavfi", "-i", "color=c=white:s=32x32:d=1", "-frames:v", "1", s(&logo)]).await;
    let out = scratch("overlay.mp4");
    // Half its fitted size (90 → 46 pixels), a quarter of the width right of centre: x 98–143,
    // y 22–67. Solid from 0.5 s, half see-through from 1 s, gone at 1.5 s.
    let solid = Piece { scale: 0.5, x: 0.25, ..clip(1, 0.5, 0.0, 0.5) };
    let faded = Piece { opacity: 0.5, ..solid };
    let faded = Piece { at: 1.0, ..faded };
    let req = layers(&[&base, &logo], &out, vec![back_to_back(&[(0.0, 2.0)]), vec![solid, faded]], vec![]);
    let (plan, info, _) = export(&req).await;
    assert_eq!(plan.inputs, 3);
    assert_eq!((info.width, info.height), (160, 90));

    let frames = gray_frames(&out, 160, 90).await;
    assert_eq!(frames.len(), 60);
    let at = |f: usize, x: usize, y: usize| i32::from(frames[f][y * 160 + x]);
    let grey = at(5, 121, 45);
    assert!((40..100).contains(&grey), "grey underneath: {grey}");
    for f in [5, 20, 40, 55] {
        // Beside it and above it, always the grey.
        assert!((at(f, 40, 45) - grey).abs() < 8, "frame {f} left: {}", at(f, 40, 45));
        assert!((at(f, 121, 8) - grey).abs() < 8, "frame {f} above: {}", at(f, 121, 8));
        assert!((at(f, 92, 45) - grey).abs() < 8, "frame {f} just left of it: {}", at(f, 92, 45));
    }
    assert!(at(20, 121, 45) > 220, "solid: {}", at(20, 121, 45));
    assert!(at(20, 101, 25) > 220, "solid near its corner: {}", at(20, 101, 25));
    let half = at(40, 121, 45);
    assert!((half - (grey + 235) / 2).abs() < 16, "half see-through: {half} over {grey}");
    assert!((at(55, 121, 45) - grey).abs() < 8, "gone: {}", at(55, 121, 45));
}

#[tokio::test]
#[ignore = "needs FFmpeg"]
async fn another_shape_and_frame_rate_fit_the_edit() {
    // A 16:9 grey video at 30 fps sets the frame; then a 4:3 white video at 60 fps.
    let base = flat_video("grey_wide.mp4", "0x404040", "160x90", 30, 1).await;
    let square = flat_video("white_43.mp4", "white", "120x90", 60, 2).await;
    let out = scratch("fitted.mp4");
    let video = vec![Piece::new(0.0, 0.0, 1.0), clip(1, 1.0, 0.5, 1.5)];
    let (_, info, _) = export(&layers(&[&base, &square], &out, vec![video], vec![])).await;
    assert!((info.duration - 2.0).abs() < 0.04, "duration {}", info.duration);
    let frames = gray_frames(&out, 160, 90).await;
    // Every frame of the edit, at its rate.
    assert_eq!(frames.len(), 60);
    let at = |f: usize, x: usize| frames[f][45 * 160 + x];
    assert!((40..100).contains(&at(15, 5)), "grey across the frame: {}", at(15, 5));
    // Fitted to the height in the middle (x 20–139), with black either side.
    assert!(at(45, 5) < 30 && at(45, 154) < 30, "black bars: {} {}", at(45, 5), at(45, 154));
    assert!(at(45, 24) > 220 && at(45, 80) > 220, "picture: {} {}", at(45, 24), at(45, 80));
}

/// The sound of `path`, mono at 48 kHz, -1 to 1.
async fn samples(path: &PathBuf) -> Vec<f64> {
    let tools = ffmpeg::tools().unwrap();
    let out = ffmpeg::command(&tools.ffmpeg)
        .args(["-v", "error", "-i", s(path), "-vn", "-ac", "1", "-ar", "48000", "-f", "s16le", "-"])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
        .await
        .unwrap();
    out.stdout.chunks_exact(2).map(|b| f64::from(i16::from_le_bytes([b[0], b[1]])) / 32768.0).collect()
}

/// How loud `sound` is from `from` to `to` seconds (root mean square).
fn loudness(sound: &[f64], from: f64, to: f64) -> f64 {
    let part = &sound[(from * 48_000.0) as usize..(to * 48_000.0) as usize];
    (part.iter().map(|v| v * v).sum::<f64>() / part.len() as f64).sqrt()
}

#[tokio::test]
#[ignore = "needs FFmpeg"]
async fn sound_tracks_are_heard_together() {
    let picture = counting_video("count_mix.mp4", 2, false).await;
    let (high, low) = (scratch("tone_high.wav"), scratch("tone_low.wav"));
    ffmpeg(&["-y", "-f", "lavfi", "-i", "sine=frequency=1000:duration=2", "-c:a", "pcm_s16le", s(&high)]).await;
    ffmpeg(&["-y", "-f", "lavfi", "-i", "sine=frequency=300:duration=2", "-c:a", "pcm_s16le", s(&low)]).await;
    let out = scratch("mixed.mp4");
    // A1: the high tone from 0.5 s to 1.5 s, then at a quarter of its loudness to 2 s.
    // A2: the low tone from 1 s to 1.5 s.
    let a1 = vec![clip(1, 0.5, 0.0, 1.0), Piece { volume: 0.25, ..clip(1, 1.5, 1.0, 1.5) }];
    let a2 = vec![clip(2, 1.0, 0.0, 0.5)];
    let req = layers(&[&picture, &high, &low], &out, vec![back_to_back(&[(0.0, 2.0)])], vec![a1, a2]);
    let (_, info, _) = export(&req).await;
    assert!(info.has_audio);
    let sound = samples(&out).await;
    let silent = loudness(&sound, 0.1, 0.4);
    let one = loudness(&sound, 0.6, 0.9);
    let both = loudness(&sound, 1.1, 1.4);
    let quiet = loudness(&sound, 1.6, 1.9);
    assert!(silent < 0.003, "silence first: {silent}");
    assert!(one > 0.05, "one tone: {one}");
    // Two tones of the same loudness: √2 times louder together.
    assert!((both / one - 2f64.sqrt()).abs() < 0.15, "both: {both} vs {one}");
    assert!((quiet / one - 0.25).abs() < 0.05, "a quarter: {quiet} vs {one}");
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

/// A 64×64 PNG of one colour, in base64 as the UI sends it.
async fn solid_png(name: &str, color: &str) -> String {
    let path = scratch(name);
    let source = format!("color=c={color}:s=64x64");
    ffmpeg(&["-y", "-f", "lavfi", "-i", &source, "-frames:v", "1", s(&path)]).await;
    crate::engine::png::encode(&std::fs::read(&path).unwrap())
}

#[tokio::test]
#[ignore = "needs FFmpeg"]
async fn a_timer_changes_on_its_frames_and_a_graphic_fades_in() {
    let out = scratch("graphics_out.mp4");
    // A timer of three pictures (white, grey, dark grey) for 30, 30 and 15 frames, filling the
    // frame from 0 s; then a white still graphic from 3 s, fading in over its first second.
    let timer = GraphicSource {
        pictures: vec![solid_png("g_white.png", "white").await, solid_png("g_grey.png", "0x808080").await, solid_png("g_dark.png", "0x404040").await],
        shows: vec![Shown { picture: 0, frames: 30 }, Shown { picture: 1, frames: 30 }, Shown { picture: 2, frames: 15 }],
    };
    let still = GraphicSource { pictures: vec![solid_png("g_white2.png", "white").await], shows: vec![] };
    let req = ExportRequest {
        output_path: s(&out).into(),
        sources: vec![],
        texts: vec![],
        width: 64,
        height: 64,
        fps: 30.0,
        duration: 0.0,
        video: vec![vec![clip(0, 0.0, 0.0, 2.5), Piece { fade_in: 1.0, ..clip(1, 3.0, 0.0, 2.0) }]],
        audio: vec![],
        graphics: vec![timer, still],
    };
    let (_, info, _) = export(&req).await;
    assert_eq!(info.kind, MediaKind::Video);
    let y = brightness(&out).await;
    assert_eq!(y.len(), 150, "5 s at 30 fps");
    let near = |v: u8, want: u8| (i32::from(v) - i32::from(want)).abs() <= 6;
    // Each picture on exactly its frames: white is 235, grey 126, dark grey 69 (video levels).
    for (frames, want) in [(0..30, 235), (30..60, 126), (60..75, 69)] {
        for f in frames {
            assert!(near(y[f], want), "frame {f}: {} (wanted {want}); all: {:?}", y[f], &y[..80]);
        }
    }
    // The gap before the still graphic is black.
    assert!(near(y[80], 16), "frame 80: {}", y[80]);
    // Fading in: black on its first frame, half way after half a second, white after a second.
    assert!(near(y[90], 16), "frame 90: {}", y[90]);
    assert!(near(y[105], 126), "frame 105: {}", y[105]);
    assert!(near(y[120], 235) && near(y[149], 235), "frames 120, 149: {}, {}", y[120], y[149]);
}
