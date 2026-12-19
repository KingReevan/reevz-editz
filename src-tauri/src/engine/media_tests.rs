//! End-to-end checks of what the assistant reads from files, with real FFmpeg on generated clips.
//! Not run by plain `npm test`, because they need FFmpeg: run them with `npm run test:media`.
//!
//! The speech check also needs a whisper.cpp model: set `REEVZ_WHISPER_MODEL` to its path (for
//! example ggml-tiny.en.bin), or it passes without listening.

use std::path::PathBuf;

use super::{ffmpeg, frames, moments, thumbnails, transcribe, waveform};
use crate::jobs::CancelToken;

fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join("reevz-editz-tests").join("assistant");
    std::fs::create_dir_all(&dir).unwrap();
    dir.join(name)
}

async fn ffmpeg(args: &[&str]) {
    ffmpeg::run_with_progress(args, 0.0, &CancelToken::default(), |_| {}).await.unwrap();
}

/// Ten seconds at 30 fps: moving pictures (0–4 s), black (4–5 s), still bars (5–8 s), a still
/// colour (8–10 s). Sound: a tone (0–3 s), silence (3–6 s), a much louder tone (6–10 s).
async fn shots() -> PathBuf {
    let path = scratch("shots.mp4");
    let graph = "testsrc2=s=320x180:r=30:d=4[a];color=black:s=320x180:r=30:d=1[b];smptebars=s=320x180:r=30:d=3[c];\
                 color=0x3366aa:s=320x180:r=30:d=2[d];[a][b][c][d]concat=n=4:v=1:a=0[v];\
                 sine=f=440:d=3:sample_rate=48000[s1];anullsrc=r=48000:cl=mono:d=3[s2];\
                 sine=f=880:d=4:sample_rate=48000,volume=8[s3];[s1][s2][s3]concat=n=3:v=0:a=1[s]";
    ffmpeg(&[
        "-y", "-filter_complex", graph, "-map", "[v]", "-map", "[s]", "-c:v", "libx264", "-pix_fmt", "yuv420p",
        "-c:a", "aac", path.to_str().unwrap(),
    ])
    .await;
    path
}

fn near(a: f64, b: f64, by: f64) -> bool {
    (a - b).abs() <= by
}

#[tokio::test]
#[ignore = "needs FFmpeg"]
async fn finds_pauses_cuts_black_and_loud_moments() {
    let path = shots().await;
    let request = moments::Request {
        path: path.to_string_lossy().into_owned(),
        from: 1.0,
        to: 10.0,
        kinds: vec![moments::Kind::Pauses, moments::Kind::Cuts, moments::Kind::Black, moments::Kind::Frozen, moments::Kind::Loud],
        pause_db: None,
        min_pause: None,
    };
    let mut last = 0.0;
    let m = moments::find(&request, &CancelToken::default(), |p| last = p).await.unwrap();
    // Times count from the start of the file, though the search started at 1 s.
    assert_eq!(m.pauses.len(), 1, "{m:?}");
    assert!(near(m.pauses[0].start, 3.0, 0.1) && near(m.pauses[0].end, 6.0, 0.1), "{m:?}");
    assert!(m.cuts.iter().any(|c| near(c.at, 4.0, 0.1)), "{m:?}");
    assert!(m.cuts.iter().any(|c| near(c.at, 5.0, 0.1)), "{m:?}");
    assert_eq!(m.black.len(), 1, "{m:?}");
    assert!(near(m.black[0].start, 4.0, 0.1) && near(m.black[0].end, 5.0, 0.1), "{m:?}");
    assert!(m.frozen.iter().any(|f| near(f.start, 5.0, 0.1)), "{m:?}");
    // The loud tone is from 6 s on.
    assert!(m.loud.first().is_some_and(|p| p.at > 6.0), "{m:?}");
    assert!(m.loudness.is_some());
    assert!(last > 0.5, "progress was reported");
}

#[tokio::test]
#[ignore = "needs FFmpeg"]
async fn a_frame_is_the_exact_moment() {
    let path = shots().await;
    // 4.5 s is in the black part; 2 s is not.
    let black = frames::frame(&path, 4.5, 160).await.unwrap();
    let moving = frames::frame(&path, 2.0, 160).await.unwrap();
    assert_eq!(&black[..2], &[0xFF, 0xD8], "a JPEG");
    assert!(black.len() < moving.len() / 2, "black {} bytes, moving {} bytes", black.len(), moving.len());
    assert!(frames::frame(&path, 60.0, 160).await.is_err(), "past the end");
}

/// Width and height of a JPEG, from its frame header.
fn jpeg_size(jpeg: &[u8]) -> (u32, u32) {
    let at = jpeg.windows(2).position(|w| w[0] == 0xFF && (w[1] == 0xC0 || w[1] == 0xC2)).expect("a frame header");
    let h = &jpeg[at + 5..at + 9];
    (u16::from_be_bytes([h[2], h[3]]) as u32, u16::from_be_bytes([h[0], h[1]]) as u32)
}

#[tokio::test]
#[ignore = "needs FFmpeg"]
async fn closeups_are_the_frames_showing_at_each_moment() {
    let path = shots().await;
    let one = |start: f64| thumbnails::closeups(&path, thumbnails::Closeups { start, step: 1.0 / 30.0, count: 1, height: 72 });
    // Black starts at exactly 4 s (frame 120): the moment on it is black, just before is not.
    let (before, on, after) = (one(119.0 / 30.0 + 0.02).await.unwrap(), one(4.0).await.unwrap(), one(4.02).await.unwrap());
    assert!(on.len() < before.len() / 2, "on {} bytes, before {} bytes", on.len(), before.len());
    assert!(after.len() < before.len() / 2, "after {} bytes, before {} bytes", after.len(), before.len());
    // Sixteen side by side, in the video's shape; past the end, the last frame again.
    let strip = thumbnails::closeups(&path, thumbnails::Closeups { start: 9.8, step: 2.0 / 30.0, count: 16, height: 72 })
        .await
        .unwrap();
    assert_eq!(jpeg_size(&strip), (16 * 128, 72));
}

#[tokio::test]
#[ignore = "needs FFmpeg"]
async fn fine_loudness_follows_the_sound_every_2_ms() {
    let path = shots().await;
    let bytes = waveform::fine(&path).await.unwrap();
    let duration = f64::from_le_bytes(bytes[0..8].try_into().unwrap());
    let per_second = f64::from_le_bytes(bytes[8..16].try_into().unwrap());
    let values = &bytes[16..];
    assert!(near(duration, 10.0, 0.05), "{duration}");
    assert_eq!(per_second, 500.0);
    assert!(near(values.len() as f64, 5000.0, 30.0), "{}", values.len());
    let at = |from: f64, to: f64| &values[(from * per_second) as usize..(to * per_second) as usize];
    // Silence, a tone, and a tone eight times as loud (square-rooted, about a third as tall).
    assert!(at(3.5, 5.5).iter().all(|&v| v < 10), "silence");
    let quiet = at(1.0, 2.0).iter().map(|&v| v as f64).sum::<f64>() / 500.0;
    let loud = at(7.0, 9.0).iter().map(|&v| v as f64).sum::<f64>() / 1000.0;
    assert!(loud > 200.0 && quiet > 40.0 && quiet < loud / 2.0, "quiet {quiet}, loud {loud}");
}

#[tokio::test]
#[ignore = "needs FFmpeg and REEVZ_WHISPER_MODEL"]
async fn hears_words_with_their_times() {
    let Some(model) = std::env::var_os("REEVZ_WHISPER_MODEL") else { return };
    // A recording of a few spoken sentences, kept next to the model as speech.wav.
    let speech = PathBuf::from(&model).with_file_name("speech.wav");
    if !speech.is_file() {
        return;
    }
    let request = transcribe::Request {
        path: speech.to_string_lossy().into_owned(),
        from: 0.0,
        to: 0.0,
        model: model.to_string_lossy().into_owned(),
        language: Some("en".into()),
        gpu: false,
    };
    let words = transcribe::transcribe(&request, "test-transcribe", &CancelToken::default(), |_| {}).await.unwrap();
    assert!(words.len() > 5, "{words:?}");
    assert!(words.windows(2).all(|w| w[0].start <= w[1].start + 0.5), "{words:?}");

    // Part of the file, as the assistant usually asks: the words are still heard, at file times.
    let part = transcribe::Request { from: 2.0, to: 9.0, ..request };
    let words = transcribe::transcribe(&part, "test-transcribe-part", &CancelToken::default(), |_| {}).await.unwrap();
    assert!(words.len() > 3, "{words:?}");
    assert!(words.iter().all(|w| w.start >= 2.0 && w.start <= 9.5), "{words:?}");
}
