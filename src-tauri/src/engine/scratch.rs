//! A private temporary folder for a job's in-between files, deleted when dropped.

use std::path::{Path, PathBuf};

use crate::error::AppResult;

pub struct ScratchDir(PathBuf);

impl ScratchDir {
    /// `%TEMP%\reevz-editz\<name>`, empty.
    pub fn new(name: &str) -> AppResult<Self> {
        let safe: String = name.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
        let dir = std::env::temp_dir().join("reevz-editz").join(if safe.is_empty() { "job" } else { &safe });
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir)?;
        Ok(Self(dir))
    }

    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}
