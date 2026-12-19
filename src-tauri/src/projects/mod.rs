//! Projects: every edit the person keeps, with its view and its assistant chat, saved as they work
//! (see `store.rs`). The database is `projects.sqlite3` in the app's local data folder, or in
//! `REEVZ_DATA_DIR` when that is set (automated checks use it to keep away from real projects).

mod store;

use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
};

use tauri::{
    ipc::{InvokeBody, Request, Response},
    AppHandle, Manager, State,
};

use crate::error::{AppError, AppResult};
pub use store::{Changes, Project, Summary};
use store::{now, Store};

/// The open database, opened on first use.
#[derive(Default)]
pub struct Projects(Arc<Mutex<Option<Store>>>);

fn db_path(app: &AppHandle) -> AppResult<PathBuf> {
    let dir = match std::env::var_os("REEVZ_DATA_DIR") {
        Some(dir) => PathBuf::from(dir),
        None => app.path().app_local_data_dir().map_err(|e| AppError::user(e.to_string()))?,
    };
    Ok(dir.join("projects.sqlite3"))
}

/// Runs `f` on the database, away from the window's thread.
async fn with<T: Send + 'static>(
    app: &AppHandle,
    projects: &State<'_, Projects>,
    f: impl FnOnce(&mut Store) -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    let store = projects.0.clone();
    let path = db_path(app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut guard = store.lock().unwrap_or_else(|e| e.into_inner());
        if guard.is_none() {
            *guard = Some(Store::open(&path)?);
        }
        f(guard.as_mut().expect("opened above"))
    })
    .await
    .map_err(|e| AppError::user(format!("Couldn't reach your projects ({e}).")))?
}

/// Every project, the latest first.
#[tauri::command]
pub async fn projects_list(app: AppHandle, projects: State<'_, Projects>) -> AppResult<Vec<Summary>> {
    with(&app, &projects, |s| s.list()).await
}

/// A new, empty project.
#[tauri::command]
pub async fn project_create(app: AppHandle, projects: State<'_, Projects>, name: Option<String>) -> AppResult<Summary> {
    with(&app, &projects, move |s| s.create(name.as_deref(), now())).await
}

#[tauri::command]
pub async fn project_open(app: AppHandle, projects: State<'_, Projects>, id: i64) -> AppResult<Project> {
    with(&app, &projects, move |s| s.get(id)).await
}

/// Saves what changed in a project (see `store::Changes`).
#[tauri::command]
pub async fn project_save(app: AppHandle, projects: State<'_, Projects>, id: i64, changes: Changes) -> AppResult<Summary> {
    with(&app, &projects, move |s| s.save(id, &changes, now())).await
}

#[tauri::command]
pub async fn project_rename(app: AppHandle, projects: State<'_, Projects>, id: i64, name: String) -> AppResult<Summary> {
    with(&app, &projects, move |s| s.rename(id, &name)).await
}

#[tauri::command]
pub async fn project_duplicate(app: AppHandle, projects: State<'_, Projects>, id: i64) -> AppResult<Summary> {
    with(&app, &projects, move |s| s.duplicate(id, now())).await
}

#[tauri::command]
pub async fn project_delete(app: AppHandle, projects: State<'_, Projects>, id: i64) -> AppResult<()> {
    with(&app, &projects, move |s| s.delete(id)).await
}

/// Keeps a project's thumbnail: a JPEG sent as the request's body, with the project's id in the
/// `project` header.
#[tauri::command]
pub async fn project_set_thumbnail(app: AppHandle, projects: State<'_, Projects>, request: Request<'_>) -> AppResult<Summary> {
    let id: i64 = request
        .headers()
        .get("project")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse().ok())
        .ok_or_else(|| AppError::user("Which project is this picture for?"))?;
    let InvokeBody::Raw(jpeg) = request.body() else {
        return Err(AppError::user("The project's picture didn't arrive."));
    };
    let jpeg = jpeg.clone();
    with(&app, &projects, move |s| s.set_thumbnail(id, &jpeg, now())).await
}

/// A project's thumbnail, as JPEG bytes (none when it has none).
#[tauri::command]
pub async fn project_thumbnail(app: AppHandle, projects: State<'_, Projects>, id: i64) -> AppResult<Response> {
    let jpeg = with(&app, &projects, move |s| s.thumbnail(id)).await?;
    Ok(Response::new(jpeg.unwrap_or_default()))
}
