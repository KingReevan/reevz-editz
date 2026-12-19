//! One error type for every command. The UI receives `{ kind, message }`, where `message` is
//! written for the person using the app and `kind` lets the UI react (for example, a cancelled
//! export is not shown as a failure).

use serde::ser::{Serialize, SerializeStruct, Serializer};

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    /// A plain message for the person using the app.
    #[error("{0}")]
    User(String),

    #[error(
        "FFmpeg was not found. Install it with `winget install Gyan.FFmpeg`, then restart Reevz Editz."
    )]
    FfmpegMissing,

    /// FFmpeg ran and failed. Holds the last lines it printed.
    #[error("FFmpeg stopped with an error: {0}")]
    Ffmpeg(String),

    #[error("Cancelled")]
    Cancelled,

    /// The assistant has no way to sign in to the Claude API.
    #[error(
        "The assistant isn't signed in to Claude. Paste a Claude API key in Settings › AI assistant, or run `ant auth login` and restart Reevz Editz."
    )]
    NoCredentials,

    #[error("{0}")]
    Io(#[from] std::io::Error),

    #[error("Couldn't read FFmpeg's answer: {0}")]
    Json(#[from] serde_json::Error),

    /// The projects' database (see `projects`).
    #[error("Couldn't read or save your projects ({0}).")]
    Db(#[from] rusqlite::Error),
}

impl AppError {
    pub fn user(message: impl Into<String>) -> Self {
        Self::User(message.into())
    }

    fn kind(&self) -> &'static str {
        match self {
            Self::User(_) => "user",
            Self::FfmpegMissing => "ffmpegMissing",
            Self::Ffmpeg(_) => "ffmpeg",
            Self::Cancelled => "cancelled",
            Self::NoCredentials => "noCredentials",
            Self::Io(_) => "io",
            Self::Json(_) => "json",
            Self::Db(_) => "db",
        }
    }
}

impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut s = serializer.serialize_struct("AppError", 2)?;
        s.serialize_field("kind", self.kind())?;
        s.serialize_field("message", &self.to_string())?;
        s.end()
    }
}

pub type AppResult<T> = Result<T, AppError>;
