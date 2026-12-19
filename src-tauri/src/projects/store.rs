//! The projects' database: one SQLite file, one row per project.
//!
//! A project's edit, its view (playhead, zoom…) and its assistant chat are kept as JSON text the
//! UI writes and reads (src/features/edit-video/project.ts); nothing here looks inside them. The
//! numbers the projects grid shows (length, size, clips) are kept beside them, so listing the
//! projects never reads a whole edit.

use std::{
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

/// Longest project name, in characters.
pub const NAME_LIMIT: usize = 120;
/// Biggest thumbnail kept, in bytes.
pub const THUMBNAIL_LIMIT: usize = 2 << 20;
/// What a new project is called, with a number after it when that name is taken.
const UNTITLED: &str = "Untitled project";

/// A project as the projects grid shows it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub id: i64,
    pub name: String,
    /// Milliseconds since 1970.
    pub created_at: i64,
    /// When its edit or chat last changed (moving the playhead doesn't count).
    pub updated_at: i64,
    /// Seconds of finished video.
    pub duration: f64,
    pub width: u32,
    pub height: u32,
    pub clips: u32,
    /// When its thumbnail last changed; 0 when it has none.
    pub thumbnail_at: i64,
}

/// A whole project, to open it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    #[serde(flatten)]
    pub summary: Summary,
    /// JSON, or empty for a new project.
    pub edit: String,
    pub view: String,
    pub chat: String,
}

/// What changed in a project. Anything left out stays as it was.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Changes {
    pub edit: Option<String>,
    pub view: Option<String>,
    pub chat: Option<String>,
    pub stats: Option<Stats>,
}

/// The numbers shown for a project in the grid.
#[derive(Debug, Clone, Copy, Default, Deserialize)]
pub struct Stats {
    pub duration: f64,
    pub width: u32,
    pub height: u32,
    pub clips: u32,
}

pub fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

pub struct Store {
    db: Connection,
}

const SUMMARY: &str = "id, name, created_at, updated_at, duration, width, height, clips, thumbnail_at";

fn summary(row: &Row) -> rusqlite::Result<Summary> {
    Ok(Summary {
        id: row.get(0)?,
        name: row.get(1)?,
        created_at: row.get(2)?,
        updated_at: row.get(3)?,
        duration: row.get(4)?,
        width: row.get(5)?,
        height: row.get(6)?,
        clips: row.get(7)?,
        thumbnail_at: row.get(8)?,
    })
}

/// A name as typed, tidied: spaces trimmed and run together, not too long.
pub fn clean_name(name: &str) -> AppResult<String> {
    let name: String = name.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(NAME_LIMIT).collect();
    if name.is_empty() {
        return Err(AppError::user("A project needs a name."));
    }
    Ok(name)
}

impl Store {
    pub fn open(path: &Path) -> AppResult<Self> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        Self::start(Connection::open(path)?)
    }

    #[cfg(test)]
    pub fn in_memory() -> AppResult<Self> {
        Self::start(Connection::open_in_memory()?)
    }

    fn start(db: Connection) -> AppResult<Self> {
        // Written ahead to a log, so a crash mid-save never leaves a half-written project, and
        // the grid can be read while a save goes on.
        db.pragma_update(None, "journal_mode", "WAL")?;
        db.pragma_update(None, "synchronous", "NORMAL")?;
        db.busy_timeout(std::time::Duration::from_secs(5))?;
        let store = Self { db };
        store.migrate()?;
        Ok(store)
    }

    /// Brings an older database up to date. `user_version` counts the steps taken.
    fn migrate(&self) -> AppResult<()> {
        let version: i64 = self.db.pragma_query_value(None, "user_version", |r| r.get(0))?;
        if version < 1 {
            self.db.execute_batch(
                "BEGIN;
                 CREATE TABLE projects (
                   id INTEGER PRIMARY KEY,
                   name TEXT NOT NULL,
                   created_at INTEGER NOT NULL,
                   updated_at INTEGER NOT NULL,
                   duration REAL NOT NULL DEFAULT 0,
                   width INTEGER NOT NULL DEFAULT 0,
                   height INTEGER NOT NULL DEFAULT 0,
                   clips INTEGER NOT NULL DEFAULT 0,
                   edit TEXT NOT NULL DEFAULT '',
                   view TEXT NOT NULL DEFAULT '',
                   chat TEXT NOT NULL DEFAULT '',
                   thumbnail BLOB,
                   thumbnail_at INTEGER NOT NULL DEFAULT 0
                 );
                 CREATE INDEX projects_latest ON projects (updated_at DESC, id DESC);
                 PRAGMA user_version = 1;
                 COMMIT;",
            )?;
        }
        Ok(())
    }

    /// Every project, the latest first.
    pub fn list(&self) -> AppResult<Vec<Summary>> {
        let mut q = self.db.prepare(&format!("SELECT {SUMMARY} FROM projects ORDER BY updated_at DESC, id DESC"))?;
        let rows = q.query_map([], summary)?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    fn summary(&self, id: i64) -> AppResult<Summary> {
        self.db
            .query_row(&format!("SELECT {SUMMARY} FROM projects WHERE id = ?1"), [id], summary)
            .optional()?
            .ok_or_else(gone)
    }

    /// A new, empty project, called `name` or else "Untitled project" (numbered when taken).
    pub fn create(&mut self, name: Option<&str>, at: i64) -> AppResult<Summary> {
        let name = match name {
            Some(n) => clean_name(n)?,
            None => self.free_name(UNTITLED)?,
        };
        self.db.execute(
            "INSERT INTO projects (name, created_at, updated_at) VALUES (?1, ?2, ?2)",
            params![name, at],
        )?;
        self.summary(self.db.last_insert_rowid())
    }

    /// `base`, or `base 2`, `base 3`… whichever no project has yet.
    fn free_name(&self, base: &str) -> AppResult<String> {
        let mut q = self.db.prepare("SELECT name FROM projects WHERE name = ?1 OR name LIKE ?1 || ' %'")?;
        let taken = q.query_map([base], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        if !taken.iter().any(|n| n == base) {
            return Ok(base.to_owned());
        }
        let n = (2..).find(|n| !taken.contains(&format!("{base} {n}"))).unwrap_or(2);
        Ok(format!("{base} {n}"))
    }

    pub fn get(&self, id: i64) -> AppResult<Project> {
        self.db
            .query_row(&format!("SELECT {SUMMARY}, edit, view, chat FROM projects WHERE id = ?1"), [id], |row| {
                Ok(Project { summary: summary(row)?, edit: row.get(9)?, view: row.get(10)?, chat: row.get(11)? })
            })
            .optional()?
            .ok_or_else(gone)
    }

    /// Saves what changed. A changed edit or chat makes it the latest project; the view alone doesn't.
    pub fn save(&mut self, id: i64, changes: &Changes, at: i64) -> AppResult<Summary> {
        let tx = self.db.transaction()?;
        let found = tx.query_row("SELECT 1 FROM projects WHERE id = ?1", [id], |_| Ok(())).optional()?;
        if found.is_none() {
            return Err(gone());
        }
        if let Some(edit) = &changes.edit {
            tx.execute("UPDATE projects SET edit = ?2, updated_at = ?3 WHERE id = ?1", params![id, edit, at])?;
        }
        if let Some(chat) = &changes.chat {
            tx.execute("UPDATE projects SET chat = ?2, updated_at = ?3 WHERE id = ?1", params![id, chat, at])?;
        }
        if let Some(view) = &changes.view {
            tx.execute("UPDATE projects SET view = ?2 WHERE id = ?1", params![id, view])?;
        }
        if let Some(s) = changes.stats {
            let duration = if s.duration.is_finite() { s.duration.max(0.0) } else { 0.0 };
            tx.execute(
                "UPDATE projects SET duration = ?2, width = ?3, height = ?4, clips = ?5 WHERE id = ?1",
                params![id, duration, s.width, s.height, s.clips],
            )?;
        }
        tx.commit()?;
        self.summary(id)
    }

    pub fn rename(&mut self, id: i64, name: &str) -> AppResult<Summary> {
        let name = clean_name(name)?;
        if self.db.execute("UPDATE projects SET name = ?2 WHERE id = ?1", params![id, name])? == 0 {
            return Err(gone());
        }
        self.summary(id)
    }

    /// A copy of a project, as the latest, called "<name> copy" (numbered when taken).
    pub fn duplicate(&mut self, id: i64, at: i64) -> AppResult<Summary> {
        let from = self.summary(id)?;
        let name = self.free_name(&format!("{} copy", from.name.chars().take(NAME_LIMIT - 8).collect::<String>()))?;
        self.db.execute(
            "INSERT INTO projects (name, created_at, updated_at, duration, width, height, clips, edit, view, chat, thumbnail, thumbnail_at)
             SELECT ?2, ?3, ?3, duration, width, height, clips, edit, view, chat, thumbnail, thumbnail_at FROM projects WHERE id = ?1",
            params![id, name, at],
        )?;
        self.summary(self.db.last_insert_rowid())
    }

    pub fn delete(&mut self, id: i64) -> AppResult<()> {
        self.db.execute("DELETE FROM projects WHERE id = ?1", [id])?;
        Ok(())
    }

    /// Keeps a small JPEG of the project for the grid. It doesn't make the project the latest.
    pub fn set_thumbnail(&mut self, id: i64, jpeg: &[u8], at: i64) -> AppResult<Summary> {
        if !jpeg.starts_with(&[0xFF, 0xD8]) || jpeg.len() > THUMBNAIL_LIMIT {
            return Err(AppError::user("That isn't a picture the projects grid can show."));
        }
        if self.db.execute("UPDATE projects SET thumbnail = ?2, thumbnail_at = ?3 WHERE id = ?1", params![id, jpeg, at])? == 0 {
            return Err(gone());
        }
        self.summary(id)
    }

    pub fn thumbnail(&self, id: i64) -> AppResult<Option<Vec<u8>>> {
        let found: Option<Option<Vec<u8>>> =
            self.db.query_row("SELECT thumbnail FROM projects WHERE id = ?1", [id], |r| r.get(0)).optional()?;
        Ok(found.flatten())
    }
}

fn gone() -> AppError {
    AppError::user("That project isn't there any more.")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stats(duration: f64) -> Changes {
        Changes { stats: Some(Stats { duration, width: 1920, height: 1080, clips: 2 }), ..Changes::default() }
    }

    #[test]
    fn the_latest_project_comes_first() {
        let mut s = Store::in_memory().unwrap();
        let a = s.create(None, 1000).unwrap();
        let b = s.create(None, 2000).unwrap();
        let c = s.create(Some("  Trip   to the coast "), 3000).unwrap();
        assert_eq!((a.name.as_str(), b.name.as_str(), c.name.as_str()), ("Untitled project", "Untitled project 2", "Trip to the coast"));
        let order = |s: &Store| s.list().unwrap().iter().map(|p| p.id).collect::<Vec<_>>();
        assert_eq!(order(&s), vec![c.id, b.id, a.id]);

        // Editing the oldest makes it the latest.
        let edit = Changes { edit: Some("{\"clips\":[]}".into()), ..stats(12.5) };
        let saved = s.save(a.id, &edit, 4000).unwrap();
        assert_eq!((saved.updated_at, saved.duration, saved.width, saved.clips), (4000, 12.5, 1920, 2));
        assert_eq!(order(&s), vec![a.id, c.id, b.id]);
        // So does a chat; moving around (the view) doesn't.
        s.save(b.id, &Changes { chat: Some("[]".into()), ..Changes::default() }, 5000).unwrap();
        s.save(c.id, &Changes { view: Some("{\"playhead\":3}".into()), ..Changes::default() }, 6000).unwrap();
        assert_eq!(order(&s), vec![b.id, a.id, c.id]);

        let p = s.get(a.id).unwrap();
        assert_eq!(p.edit, "{\"clips\":[]}");
        assert_eq!(s.get(c.id).unwrap().view, "{\"playhead\":3}");
        assert_eq!(p.summary.created_at, 1000);
    }

    #[test]
    fn renames_copies_and_deletes() {
        let mut s = Store::in_memory().unwrap();
        let a = s.create(Some("Vlog"), 1000).unwrap();
        s.save(a.id, &Changes { edit: Some("E".into()), view: Some("V".into()), chat: Some("C".into()), ..stats(3.0) }, 2000).unwrap();
        s.set_thumbnail(a.id, &[0xFF, 0xD8, 1, 2], 2500).unwrap();

        let copy = s.duplicate(a.id, 3000).unwrap();
        assert_eq!(copy.name, "Vlog copy");
        assert_eq!(s.duplicate(a.id, 3100).unwrap().name, "Vlog copy 2");
        let p = s.get(copy.id).unwrap();
        assert_eq!((p.edit.as_str(), p.view.as_str(), p.chat.as_str(), p.summary.duration), ("E", "V", "C", 3.0));
        assert_eq!(s.thumbnail(copy.id).unwrap(), Some(vec![0xFF, 0xD8, 1, 2]));
        assert_eq!(s.list().unwrap()[1].id, copy.id, "a copy is new, so it comes first");

        assert_eq!(s.rename(a.id, " Vlog, final ").unwrap().name, "Vlog, final");
        assert!(s.rename(a.id, "   ").is_err());
        assert_eq!(s.rename(a.id, &"x".repeat(500)).unwrap().name.len(), NAME_LIMIT);

        s.delete(a.id).unwrap();
        assert!(s.get(a.id).is_err());
        assert!(s.save(a.id, &stats(1.0), 4000).is_err());
        assert_eq!(s.list().unwrap().len(), 2);
    }

    #[test]
    fn keeps_only_pictures_as_thumbnails() {
        let mut s = Store::in_memory().unwrap();
        let a = s.create(None, 1).unwrap();
        assert_eq!(s.thumbnail(a.id).unwrap(), None);
        assert_eq!(a.thumbnail_at, 0);
        assert!(s.set_thumbnail(a.id, b"<script>", 2).is_err());
        assert_eq!(s.set_thumbnail(a.id, &[0xFF, 0xD8], 7).unwrap().thumbnail_at, 7);
        assert_eq!(s.get(a.id).unwrap().summary.updated_at, 1, "a new thumbnail isn't an edit");
    }

    #[test]
    fn keeps_projects_in_a_file_between_runs() {
        let dir = std::env::temp_dir().join("reevz-editz-tests").join(format!("projects-{}", now()));
        let path = dir.join("projects.sqlite3");
        let id = Store::open(&path).unwrap().create(Some("Kept"), 1).unwrap().id;
        let again = Store::open(&path).unwrap();
        assert_eq!(again.get(id).unwrap().summary.name, "Kept");
        drop(again);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
