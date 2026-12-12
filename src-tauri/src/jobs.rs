//! Long-running tasks ("jobs"): exports today, YouTube uploads later.
//!
//! The UI makes up a job id, passes it with a `Channel` to a feature command, and receives
//! `JobEvent`s on that channel while the command runs. It can call `cancel_job(id)` at any time.

use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};

use serde::Serialize;
use tauri::{ipc::Channel, State};
use tokio::sync::Notify;

/// What a running job tells the UI.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum JobEvent {
    /// A new step started, such as "Mixing the sound".
    Stage { label: String },
    /// How far along the job is, from 0.0 to 1.0.
    Progress { value: f64 },
}

/// Set once, by `cancel()`. Anything waiting on `cancelled()` wakes up.
#[derive(Clone, Default)]
pub struct CancelToken(Arc<CancelInner>);

#[derive(Default)]
struct CancelInner {
    flag: AtomicBool,
    notify: Notify,
}

impl CancelToken {
    pub fn cancel(&self) {
        self.0.flag.store(true, Ordering::SeqCst);
        self.0.notify.notify_waiters();
    }

    pub fn is_cancelled(&self) -> bool {
        self.0.flag.load(Ordering::SeqCst)
    }

    /// Resolves once the job is cancelled.
    pub async fn cancelled(&self) {
        loop {
            // Created before the check, so a cancel between the two is not missed.
            let notified = self.0.notify.notified();
            if self.is_cancelled() {
                return;
            }
            notified.await;
        }
    }
}

/// The jobs that are running now, by id. Managed as Tauri state.
#[derive(Clone, Default)]
pub struct Jobs(Arc<Mutex<HashMap<String, CancelToken>>>);

impl Jobs {
    /// Registers a job. It stays registered until the returned handle is dropped.
    pub fn start(&self, id: &str, channel: Channel<JobEvent>) -> Job {
        let token = CancelToken::default();
        self.lock().insert(id.to_owned(), token.clone());
        Job { id: id.to_owned(), jobs: self.clone(), token, channel }
    }

    /// Registers something that can be stopped but reports no progress, such as a request to
    /// Claude. `cancel_job(id)` stops it; it stays registered until the returned handle is dropped.
    pub fn watch(&self, id: &str) -> Watch {
        let token = CancelToken::default();
        self.lock().insert(id.to_owned(), token.clone());
        Watch { id: id.to_owned(), jobs: self.clone(), token }
    }

    pub fn cancel(&self, id: &str) -> bool {
        match self.lock().get(id) {
            Some(token) => {
                token.cancel();
                true
            }
            None => false,
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, CancelToken>> {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

/// A running job: report progress through it, and pass `token` to whatever should stop on cancel.
pub struct Job {
    id: String,
    jobs: Jobs,
    pub token: CancelToken,
    channel: Channel<JobEvent>,
}

impl Job {
    pub fn stage(&self, label: impl Into<String>) {
        // The window may have closed; there is nobody to tell then.
        let _ = self.channel.send(JobEvent::Stage { label: label.into() });
    }

    pub fn progress(&self, value: f64) {
        let _ = self.channel.send(JobEvent::Progress { value: value.clamp(0.0, 1.0) });
    }
}

impl Drop for Job {
    fn drop(&mut self) {
        self.jobs.lock().remove(&self.id);
    }
}

/// Something registered by `Jobs::watch`: pass `token` to whatever should stop on cancel.
pub struct Watch {
    id: String,
    jobs: Jobs,
    pub token: CancelToken,
}

impl Drop for Watch {
    fn drop(&mut self) {
        self.jobs.lock().remove(&self.id);
    }
}

/// Asks a running job to stop. Returns false if no job has that id (it already finished).
#[tauri::command]
pub fn cancel_job(jobs: State<'_, Jobs>, id: String) -> bool {
    jobs.cancel(&id)
}
