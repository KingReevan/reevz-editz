//! The AI assistant's Rust side. It reaches Claude one of two ways: through Claude Code on the
//! person's own Claude plan (`claude_code`, with the editor's tools offered by `mcp`), or through
//! the Claude API with a Console sign-in or key (`credentials`, `proxy`). The assistant itself
//! (its conversation and the tools it edits with) runs in the UI, in `src/lib/agent`; what it
//! reads from video files comes from `engine` (`frames`, `moments`, `transcribe`).

pub mod claude_code;
pub mod credentials;
pub mod mcp;
pub mod proxy;

use crate::error::AppResult;

/// Where the assistant's credential comes from, for Settings.
#[tauri::command]
pub async fn assistant_sign_in_status() -> credentials::Status {
    credentials::status().await
}

/// Saves a pasted API key in Windows Credential Manager.
#[tauri::command]
pub async fn assistant_save_key(key: String) -> AppResult<()> {
    credentials::save_key(&key)
}

/// Removes the saved API key.
#[tauri::command]
pub async fn assistant_clear_key() -> AppResult<()> {
    credentials::clear_key()
}
