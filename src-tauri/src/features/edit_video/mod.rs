//! Edit video: cut parts out of a video on a timeline, then export the rest as one MP4.
//!
//! The timeline itself lives in the UI (`src/features/edit-video`); Rust only renders it.

mod plan;
#[cfg(test)]
mod media_tests;

use std::{
    path::{Path, PathBuf},
    time::Instant,
};

use serde::Serialize;
use tauri::{ipc::Channel, State};

use crate::{
    engine::{ffmpeg, probe, render},
    error::AppResult,
    jobs::{JobEvent, Jobs},
};

pub use plan::ExportRequest;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    pub output_path: String,
    pub size_bytes: u64,
    pub duration: f64,
    pub width: u32,
    pub height: u32,
    pub elapsed_ms: u64,
}

#[tauri::command]
pub async fn edit_video_export(
    jobs: State<'_, Jobs>,
    job_id: String,
    request: ExportRequest,
    on_event: Channel<JobEvent>,
) -> AppResult<ExportResult> {
    let started = Instant::now();
    let job = jobs.start(&job_id, on_event);

    job.stage("Checking your video");
    // Read again here rather than trusting the UI: the file may have changed since.
    let source = probe::probe(Path::new(&request.source_path)).await?;
    let output = PathBuf::from(&request.output_path);
    let partial = render::partial_path(&output);
    let target = plan::Target { write_to: &partial, aac_encoder: ffmpeg::aac_encoder().await };
    let plan = plan::build(&request, &source, &target)?;

    let run = render::run_steps(&plan.steps, &job.token, |label, progress| {
        if let Some(label) = label {
            job.stage(label);
        }
        job.progress(progress);
    })
    .await;
    render::finish(run, &partial, &output)?;
    job.progress(1.0);

    Ok(ExportResult {
        output_path: request.output_path,
        size_bytes: std::fs::metadata(&output).map(|m| m.len()).unwrap_or(0),
        duration: plan.duration,
        width: plan.width,
        height: plan.height,
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}
