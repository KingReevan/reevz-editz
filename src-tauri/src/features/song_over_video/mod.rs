//! Song over video: put part of a song over a video, or turn one image into a music video.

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
    engine::{ffmpeg, probe, scratch::ScratchDir},
    error::{AppError, AppResult},
    jobs::{CancelToken, JobEvent, Jobs},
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
    pub video_copied: bool,
}

#[tauri::command]
pub async fn song_over_video_export(
    jobs: State<'_, Jobs>,
    job_id: String,
    request: ExportRequest,
    on_event: Channel<JobEvent>,
) -> AppResult<ExportResult> {
    let started = Instant::now();
    let job = jobs.start(&job_id, on_event);

    job.stage("Checking your files");
    // Read again here rather than trusting the UI: the files may have changed since.
    let visual = probe::probe(Path::new(&request.visual_path)).await?;
    let song = probe::probe(Path::new(&request.song_path)).await?;
    let output = PathBuf::from(&request.output_path);
    // Written beside the target and moved into place at the end, so a failed or cancelled
    // export never leaves half a video, or replaces a file that was there.
    let partial = partial_path(&output);
    let scratch = ScratchDir::new(&job_id)?;
    let target = plan::Target {
        write_to: &partial,
        scratch: scratch.path(),
        aac_encoder: ffmpeg::aac_encoder().await,
    };
    let plan = plan::build(&request, &visual, &song, &target)?;

    let run = run_plan(&plan, &job.token, |label, progress| {
        if let Some(label) = label {
            job.stage(label);
        }
        job.progress(progress);
    })
    .await;
    if let Err(e) = run {
        let _ = std::fs::remove_file(&partial);
        return Err(e);
    }
    if let Err(e) = std::fs::rename(&partial, &output) {
        let _ = std::fs::remove_file(&partial);
        return Err(AppError::user(format!("Couldn't save {}: {e}", output.display())));
    }
    job.progress(1.0);

    Ok(ExportResult {
        output_path: request.output_path,
        size_bytes: std::fs::metadata(&output).map(|m| m.len()).unwrap_or(0),
        duration: plan.duration,
        width: plan.width,
        height: plan.height,
        elapsed_ms: started.elapsed().as_millis() as u64,
        video_copied: plan.video_copied,
    })
}

/// Runs each step in turn. `report` gets a label when a step starts, and the whole plan's
/// progress (0–1) as it goes.
async fn run_plan(
    plan: &plan::Plan,
    token: &CancelToken,
    mut report: impl FnMut(Option<&str>, f64),
) -> AppResult<()> {
    let total: f64 = plan.steps.iter().map(|s| s.weight).sum::<f64>().max(f64::EPSILON);
    let mut done = 0.0;
    for step in &plan.steps {
        if token.is_cancelled() {
            return Err(AppError::Cancelled);
        }
        report(Some(step.label), done / total);
        ffmpeg::run_with_progress(&step.args, step.output_secs, token, |p| {
            report(None, (done + p * step.weight) / total)
        })
        .await?;
        done += step.weight;
    }
    Ok(())
}

fn partial_path(output: &Path) -> PathBuf {
    let mut name = output.as_os_str().to_owned();
    name.push(".part");
    PathBuf::from(name)
}
