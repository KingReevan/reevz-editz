//! Edit video: put videos, pictures and songs on a timeline of tracks, cut and layer them, then
//! export the result as one MP4.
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
}

#[tauri::command]
pub async fn edit_video_export(
    jobs: State<'_, Jobs>,
    job_id: String,
    request: ExportRequest,
    on_event: Channel<JobEvent>,
) -> AppResult<ExportResult> {
    let mut request = request;
    let started = Instant::now();
    let job = jobs.start(&job_id, on_event);

    job.stage("Checking your files");
    // Holds the text clips' and graphics' pictures, and the filter graph of a long edit (too
    // long for a command line).
    let scratch = ScratchDir::new(&format!("edit-video-{job_id}"))?;
    // The text pictures become files, read like any still picture after the edit's own files.
    for (file, bytes) in plan::text_files(&request.texts, scratch.path())? {
        std::fs::write(&file, bytes)?;
        request.sources.push(file.to_string_lossy().into_owned());
    }
    request.texts.clear();
    // Read again here rather than trusting the UI: a file may have changed since.
    let mut sources = Vec::with_capacity(request.sources.len());
    for path in &request.sources {
        sources.push(probe::probe(Path::new(path)).await?);
    }
    let output = PathBuf::from(&request.output_path);
    let partial = render::partial_path(&output);
    if !request.graphics.is_empty() {
        job.stage("Getting the graphics ready");
        let (graphics, files) = plan::graphic_files(&request, request.fps, scratch.path())?;
        for (path, bytes) in &files {
            std::fs::write(path, bytes)?;
        }
        sources.extend(graphics);
    }
    let graph_path = scratch.path().join("graph.txt");
    let target = plan::Target { write_to: &partial, aac_encoder: ffmpeg::aac_encoder().await, graph_path: &graph_path };
    let plan = plan::build(&request, &sources, &target)?;
    if let Some(graph) = &plan.graph_file {
        std::fs::write(&graph_path, graph)?;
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
    })
}
