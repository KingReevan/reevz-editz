// Hides the extra console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! Reevz Editz, the Rust side.
//!
//! - `engine`   shared media tools every feature uses: find FFmpeg, read files, draw waveforms,
//!              run FFmpeg with progress and cancel.
//! - `jobs`     long tasks (exports now, YouTube uploads later): progress events and cancel.
//! - `features` one folder per editor feature. Each one owns its commands.
//! - `assistant` the AI assistant's sign-in and its requests to the Claude API.
//! - `projects` the person's projects, kept in a SQLite file as they work.
//!
//! To add a feature: create `features/<name>/`, add it to `features/mod.rs`, and list its
//! commands in `generate_handler!` below.

mod assistant;
mod engine;
mod error;
mod features;
mod jobs;
mod projects;

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(jobs::Jobs::default())
        .manage(projects::Projects::default())
        .invoke_handler(tauri::generate_handler![
            // Shared engine
            engine::commands::engine_status,
            engine::commands::probe_media,
            engine::commands::audio_waveform,
            engine::commands::audio_loudness,
            engine::commands::video_thumbnails,
            engine::commands::video_closeups,
            engine::commands::video_frame,
            engine::commands::find_moments,
            engine::commands::transcribe_speech,
            jobs::cancel_job,
            // Projects
            projects::projects_list,
            projects::project_create,
            projects::project_open,
            projects::project_save,
            projects::project_rename,
            projects::project_duplicate,
            projects::project_delete,
            projects::project_set_thumbnail,
            projects::project_thumbnail,
            // The AI assistant
            assistant::assistant_sign_in_status,
            assistant::assistant_save_key,
            assistant::assistant_clear_key,
            assistant::proxy::assistant_fetch,
            assistant::claude_code::claude_code_status,
            assistant::claude_code::claude_code_run,
            assistant::mcp::assistant_tools_serve,
            assistant::mcp::assistant_tool_done,
            // Features
            features::counter_overlay::counter_overlay_export,
            features::edit_video::edit_video_export,
            features::song_over_video::song_over_video_export,
        ])
        .run(tauri::generate_context!())
        .expect("Reevz Editz failed to start");
}
