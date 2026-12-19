//! Engine commands the UI can call, whatever feature is open.

use std::path::Path;

use serde::Serialize;
use tauri::{
    ipc::{Channel, Response},
    AppHandle, Manager, State,
};

use super::{ffmpeg, frames, moments, probe, thumbnails, transcribe, waveform};
use crate::{
    error::{AppError, AppResult},
    jobs::{JobEvent, Jobs},
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineStatus {
    pub ready: bool,
    pub ffmpeg_version: Option<String>,
    pub message: Option<String>,
}

/// Whether FFmpeg was found, and which version. Shown in the sidebar.
#[tauri::command]
pub async fn engine_status() -> EngineStatus {
    match ffmpeg::version().await {
        Ok(version) => {
            // Decided now, so the first export doesn't wait for it.
            ffmpeg::aac_encoder().await;
            EngineStatus { ready: true, ffmpeg_version: Some(version), message: None }
        }
        Err(e) => EngineStatus { ready: false, ffmpeg_version: None, message: Some(e.to_string()) },
    }
}

/// Reads a file's details, and lets the UI preview it.
#[tauri::command]
pub async fn probe_media(app: AppHandle, path: String) -> AppResult<probe::MediaInfo> {
    let info = probe::probe(Path::new(&path)).await?;
    // The webview may only load files the app has allowed; allow the ones the user picks.
    app.asset_protocol_scope()
        .allow_file(&path)
        .map_err(|e| AppError::user(format!("Can't preview that file: {e}")))?;
    Ok(info)
}

#[tauri::command]
pub async fn audio_waveform(path: String, bins: Option<usize>) -> AppResult<waveform::Waveform> {
    waveform::compute(Path::new(&path), bins.unwrap_or(1600)).await
}

/// How loud every 2 ms of a file's sound is, for a timeline that zooms in close (see `waveform::fine`).
#[tauri::command]
pub async fn audio_loudness(path: String) -> AppResult<Response> {
    Ok(Response::new(waveform::fine(Path::new(&path)).await?))
}

/// Exact frames of a video, `step` seconds apart from `start`, side by side in one JPEG: what a
/// timeline zoomed in close shows (see `thumbnails::closeups`).
#[tauri::command]
pub async fn video_closeups(path: String, start: f64, step: f64, count: u32, height: u32) -> AppResult<Response> {
    let jpeg = thumbnails::closeups(Path::new(&path), thumbnails::Closeups { start, step, count, height }).await?;
    Ok(Response::new(jpeg))
}

/// Pictures along a video for its timeline, as one JPEG (see `thumbnails.rs` for the layout).
#[tauri::command]
pub async fn video_thumbnails(
    path: String,
    interval_ms: u32,
    count: u32,
    columns: u32,
    height: u32,
) -> AppResult<Response> {
    let layout = thumbnails::Layout { interval_ms, count, columns, height };
    let jpeg = thumbnails::filmstrip(Path::new(&path), layout).await?;
    Ok(Response::new(jpeg))
}

/// One exact frame of a video (or a picture), at most `width` pixels wide, as a JPEG.
#[tauri::command]
pub async fn video_frame(path: String, seconds: f64, width: u32) -> AppResult<Response> {
    let jpeg = frames::frame(Path::new(&path), seconds, width).await?;
    Ok(Response::new(jpeg))
}

/// Pauses, cuts, black or frozen picture and loud moments in part of a file (see `moments.rs`).
#[tauri::command]
pub async fn find_moments(
    jobs: State<'_, Jobs>,
    job_id: String,
    request: moments::Request,
    on_event: Channel<JobEvent>,
) -> AppResult<moments::Moments> {
    let job = jobs.start(&job_id, on_event);
    job.stage("Looking through the file");
    moments::find(&request, &job.token, |p| job.progress(p)).await
}

/// What is said in part of a file, word by word (see `transcribe.rs`).
#[tauri::command]
pub async fn transcribe_speech(
    jobs: State<'_, Jobs>,
    job_id: String,
    request: transcribe::Request,
    on_event: Channel<JobEvent>,
) -> AppResult<Vec<transcribe::Word>> {
    let job = jobs.start(&job_id, on_event);
    job.stage("Listening");
    transcribe::transcribe(&request, &format!("transcribe-{job_id}"), &job.token, |p| job.progress(p)).await
}
