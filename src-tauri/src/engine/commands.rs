//! Engine commands the UI can call, whatever feature is open.

use std::path::Path;

use serde::Serialize;
use tauri::{AppHandle, Manager};

use super::{ffmpeg, probe, waveform};
use crate::error::{AppError, AppResult};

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
