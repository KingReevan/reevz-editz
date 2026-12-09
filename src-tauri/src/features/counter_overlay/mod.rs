//! Counter overlay: show a running count on a video (juggles, reps, goals, laps), going up at
//! the moments marked in the UI, and burn it into a copy of the video at the same size and frame
//! rate.
//!
//! Marking and the look of the counter live in the UI (`src/features/counter-overlay`), which
//! also draws the counter's pictures; Rust lays them over the video.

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
    engine::{ffmpeg, probe, render, scratch::ScratchDir},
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
    pub audio_copied: bool,
}

#[tauri::command]
pub async fn counter_overlay_export(
    jobs: State<'_, Jobs>,
    job_id: String,
    request: ExportRequest,
    on_event: Channel<JobEvent>,
) -> AppResult<ExportResult> {
    let started = Instant::now();
    let job = jobs.start(&job_id, on_event);

    job.stage("Checking your video");
    // Read again here rather than trusting the UI: the file may have changed since.
    let path = Path::new(&request.video_path);
    let video = probe::probe(path).await?;
    let format = probe::stream_format(path).await?;
    let output = PathBuf::from(&request.output_path);
    let partial = render::partial_path(&output);
    let scratch = ScratchDir::new(&format!("counter-overlay-{job_id}"))?;
    let target = plan::Target { write_to: &partial, scratch: scratch.path(), aac_encoder: ffmpeg::aac_encoder().await };
    let plan = plan::build(&request, &video, &format, &target)?;
    for (file, bytes) in &plan.files {
        std::fs::write(file, bytes)?;
    }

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
        audio_copied: plan.audio_copied,
    })
}
