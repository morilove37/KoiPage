//! Game launching, play-time accounting, and library import/export/backup.
//!
//! This module is intentionally separate from [`crate::commands`]: the commands
//! module is the pure SQLite data layer, while everything here has side effects
//! on the *outside* world (spawning processes, touching the filesystem).
//!
//! ## Launch lifecycle
//!
//! `launch_game` inserts a `play_sessions` row and spawns the child process, then
//! hands the waiting to a background task so the command returns immediately
//! with the new session id. When the tracked launch, its descendants, and any
//! game process that took over through the Windows desktop shell exit,
//! that task closes the session,
//! folds the elapsed time into `games.play_time_seconds`, and emits a
//! `game-exited` event so the UI can refetch without polling.
//!
//! Running processes are tracked in [`RunningGames`], which lets `stop_game`
//! find and kill a child that was started earlier in the same app session.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

mod launch;
use launch::*;
mod arguments;
pub use arguments::split_args;
pub use arguments::is_script;
use arguments::*;
mod interchange;
pub use interchange::ExportGame;
pub use interchange::games_to_csv;
pub use interchange::parse_csv;
use interchange::*;

use serde::{Deserialize, Serialize};
use sqlx::{Pool, Sqlite};
use tauri::{AppHandle, Emitter, Manager};

use crate::commands::error::{CmdError, CmdResult};
use crate::commands::games::pool;
use crate::commands::util::{not_found, now_iso8601};
pub mod locale;
pub mod magpie;
pub mod luna;
mod process_tree;
pub mod sessions;
mod steam;
pub mod timing;
use process_tree::{LaunchTargetHint, TrackedChild};

/// Settings key holding the path of the locale-emulation tool ("转区工具").
pub const LOCALE_TOOL_PATH_KEY: &str = "locale_tool_path";
/// Settings key holding `"1"` / `"0"` for whether the locale tool is used.
pub const LOCALE_TOOL_USE_KEY: &str = "locale_tool_use";
pub const LOCALE_TOOL_SOURCE_KEY: &str = "locale_tool_source";

// ---------------------------------------------------------------------------
// Running-process registry
// ---------------------------------------------------------------------------

/// Games with a tracked launch still alive, keyed by game id.
///
/// Only used so `stop_game` can terminate a launch that this app started; a game
/// launched outside the manager, or before a restart, is simply not tracked.
#[derive(Default)]
pub struct RunningGames(
    pub Mutex<HashMap<i64, RunningGame>>,
    pub tokio::sync::Mutex<()>,
);

/// One tracked launch: its process group and the session it belongs to.
pub struct RunningGame {
    child: TrackedChild,
    pub session_id: i64,
    pub started_at: String,
    active_millis: u64,
    last_tick: std::time::Instant,
    paused: bool,
}

impl RunningGame {
    fn new(child: TrackedChild, session_id: i64, started_at: String) -> Self {
        Self {
            child,
            session_id,
            started_at,
            active_millis: 0,
            last_tick: std::time::Instant::now(),
            paused: false,
        }
    }

    fn tick_timing(&mut self, now: std::time::Instant, now_paused: bool) {
        if !self.paused && !self.child.is_pending_exit() {
            self.active_millis = self.active_millis.saturating_add(
                now.saturating_duration_since(self.last_tick).as_millis() as u64,
            );
        }
        self.paused = now_paused;
        self.last_tick = now;
    }

    fn elapsed_seconds(&self) -> i64 {
        let live = if self.paused || self.child.is_pending_exit() {
            self.active_millis
        } else {
            self.active_millis.saturating_add(self.last_tick.elapsed().as_millis() as u64)
        };
        (live / 1000) as i64
    }
}

enum ProcessState {
    Gone,
    Alive(i64),
    Exited(Option<i32>, i64),
}

impl RunningGames {
    fn is_idle(&self) -> bool {
        self.0.lock().is_ok_and(|map| map.is_empty())
    }

    pub fn all_active_pids(&self) -> Vec<u32> {
        let Ok(map) = self.0.lock() else { return Vec::new() };
        let mut pids = Vec::new();
        for game in map.values() {
            pids.extend(game.child.active_pids());
        }
        pids.sort_unstable();
        pids.dedup();
        pids
    }

    /// Public social data is selected later; clone only runtime identifiers under this lock.
    pub fn presence_snapshot(&self) -> CmdResult<Vec<(i64,i64,String,i64)>> {
        Ok(self.0.lock().map_err(|_|CmdError("进程表已损坏".into()))?.iter()
            .map(|(id,g)|(*id,g.session_id,g.started_at.clone(),g.elapsed_seconds())).collect())
    }
    #[cfg(test)]
    fn poll_exit(&self, game_id: i64, session_id: i64) -> CmdResult<ProcessState> {
        self.poll_exit_with_policy(game_id, session_id, None)
    }

    fn poll_exit_with_policy(
        &self,
        game_id: i64,
        session_id: i64,
        policy: Option<&timing::PlaytimePolicyState>,
    ) -> CmdResult<ProcessState> {
        let mut map = self.0.lock().map_err(|_| CmdError("进程表已损坏".to_string()))?;
        let Some(entry) = map.get_mut(&game_id) else { return Ok(ProcessState::Gone) };
        if entry.session_id != session_id { return Ok(ProcessState::Gone) }
        let now = std::time::Instant::now();
        let now_paused = policy.is_some_and(|p| {
            let pids = entry.child.active_pids();
            timing::should_pause_timing(p, &pids)
        });
        entry.tick_timing(now, now_paused);
        let code = match entry.child.try_wait() {
            Ok(None) => return Ok(ProcessState::Alive(entry.elapsed_seconds())),
            Ok(Some(status)) => status.code(),
            Err(error) => return Err(CmdError(format!("查询游戏进程失败：{error}"))),
        };
        let elapsed = entry.elapsed_seconds();
        map.remove(&game_id);
        Ok(ProcessState::Exited(code, elapsed))
    }
}

// ---------------------------------------------------------------------------
// Result types
// ---------------------------------------------------------------------------

/// Returned by `launch_game` once the process has been spawned.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchResult {
    pub session_id: i64,
    /// OS process id, so the frontend can show/link it.
    pub pid: u32,
}

/// Returned by `import_games`. `skipped` counts rows whose `install_path`
/// already existed (or that were invalid), `imported` counts new rows.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    pub imported: usize,
    pub skipped: usize,
}

/// Emitted as the `game-exited` event once a launched process terminates.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameExitedPayload {
    pub game_id: i64,
    pub session_id: i64,
    pub duration_seconds: i64,
    /// `null` when the process was killed rather than exiting on its own.
    pub exit_code: Option<i32>,
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/// A minimal view of the columns `launch_game` needs, so a launch does not have
/// to deserialize a whole [`crate::commands::model::Game`].
///
/// `id` is not selected: the caller already has it as `game_id`.
#[derive(Debug, Clone, sqlx::FromRow)]
struct LaunchTarget {
    install_path: Option<String>,
    exe_path: Option<String>,
    launch_args: Option<String>,
    workdir: Option<String>,
}

/// Read one `settings` value, treating blank as absent.
async fn setting(pool: &Pool<Sqlite>, key: &str) -> CmdResult<Option<String>> {
    let row: Option<(Option<String>,)> = sqlx::query_as("SELECT value FROM settings WHERE key = ?")
        .bind(key)
        .fetch_optional(pool)
        .await?;
    Ok(row
        .and_then(|(v,)| v)
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty()))
}

/// Is a truthy settings flag set? Accepts the usual spellings so a hand-edited
/// database does not silently disable the feature.
fn flag_is_on(value: Option<&str>) -> bool {
    matches!(
        value.map(str::trim).map(str::to_ascii_lowercase).as_deref(),
        Some("1" | "true" | "yes" | "on")
    )
}

/// `YYYYMMDD-HHMMSS` in UTC, for timestamped backup file names.
fn timestamp_slug() -> String {
    let now = time::OffsetDateTime::now_utc();
    format!(
        "{:04}{:02}{:02}-{:02}{:02}{:02}",
        now.year(),
        u8::from(now.month()),
        now.day(),
        now.hour(),
        now.minute(),
        now.second()
    )
}

// ---------------------------------------------------------------------------
// launch_game / stop_game
// ---------------------------------------------------------------------------

/// `launch_game` — start a game's executable and open a play session.
///
/// Returns as soon as the process is spawned; the session is closed later by a
/// background task that awaits the child.
#[tauri::command]
pub async fn launch_game(app: AppHandle, game_id: i64) -> CmdResult<LaunchResult> {
    launch_game_impl(app, game_id).await
}

/// `game_running` — whether this app currently tracks a live process for a game.
///
/// The launch dialog uses this when it is reopened, so its stop button reflects
/// the real process registry instead of resetting to "not running" locally.
#[tauri::command]
pub fn game_running(app: AppHandle, game_id: i64) -> CmdResult<bool> {
    let running = app.state::<RunningGames>();
    let mut map = running
        .0
        .lock()
        .map_err(|_| CmdError("进程表已损坏".to_string()))?;
    let Some(entry) = map.get_mut(&game_id) else {
        return Ok(false);
    };
    match entry.child.try_wait() {
        Ok(None) => Ok(true),
        // Keep an exited entry until the watcher closes its play session and
        // emits `game-exited`; removing it here would lose that bookkeeping.
        Ok(Some(_)) => Ok(false),
        Err(error) => Err(CmdError(format!("查询游戏进程失败：{error}"))),
    }
}

/// `stop_game` — kill a process this app started, closing its session.
///
/// Returns `false` when nothing was running for that game.
#[tauri::command]
pub async fn stop_game(app: AppHandle, game_id: i64) -> CmdResult<bool> {
    let running_state = app.state::<RunningGames>();
    let _session_guard = running_state.1.lock().await;
    let entry = {
        let running = app.state::<RunningGames>();
        let mut map = running
            .0
            .lock()
            .map_err(|_| CmdError("进程表已损坏".to_string()))?;
        map.remove(&game_id)
    };

    let Some(mut entry) = entry else {
        return Ok(false);
    };

    // The original launcher may already be gone. Terminate the remaining
    // processes in the launch job or the game that took over from the shell.
    if let Err(error) = entry.child.kill() {
        if !matches!(entry.child.try_wait(), Ok(Some(_))) {
            // A failed termination must keep the process controllable and
            // tracked by its existing watcher.
            app.state::<RunningGames>().0.lock()
                .map_err(|_| CmdError("进程表已损坏".to_string()))?
                .insert(game_id, entry);
            return Err(CmdError(format!("结束进程失败: {error}")));
        }
    }
    // `Child::wait` blocks the thread until the process exits; keep it off the
    // async runtime's worker threads.
    let session_id = entry.session_id;
    let elapsed = entry.elapsed_seconds();
    let exit_code = tauri::async_runtime::spawn_blocking(move || {
        entry.child.wait().ok().and_then(|s| s.code())
    })
    .await
    .map_err(|error| CmdError(format!("等待进程退出失败: {error}")))?;

    // Reap the session here; the wait task in `launch_game` finds the map entry
    // already gone and returns without touching it.
    finish_session(&app, game_id, session_id, elapsed, exit_code).await?;

    Ok(true)
}

/// `export_games` — write the library to `path` as JSON or CSV.
///
/// `format` is `"json"` or `"csv"` (case-insensitive). Returns the number of
/// games written.
#[tauri::command]
pub async fn export_games(app: AppHandle, format: String, path: String) -> CmdResult<usize> {
    let db = pool(&app).await?;
    let path = path.trim();
    if path.is_empty() {
        return Err(CmdError("导出路径不能为空".to_string()));
    }

    let games = load_export_games(&db).await?;
    let format = format.trim().to_ascii_lowercase();
    let dest = PathBuf::from(path);

    // Serialising the whole library and writing it to disk are blocking; run
    // them on the blocking pool.
    tauri::async_runtime::spawn_blocking(move || -> CmdResult<usize> {
        let body = match format.as_str() {
            "json" => serde_json::to_string_pretty(&games)
                .map_err(|e| CmdError(format!("序列化 JSON 失败: {e}")))?,
            "csv" => games_to_csv(&games),
            other => {
                return Err(CmdError(format!(
                    "不支持的导出格式 {other:?}，请使用 \"json\" 或 \"csv\""
                )));
            }
        };

        let dest = dest.as_path();
        if let Some(parent) = dest.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| CmdError(format!("无法创建目录 {}: {e}", parent.display())))?;
            }
        }
        std::fs::write(dest, body)
            .map_err(|e| CmdError(format!("写入 {} 失败: {e}", dest.display())))?;

        Ok(games.len())
    })
    .await
    .map_err(|error| CmdError(format!("导出失败: {error}")))?
}

/// `import_games` — insert games from a JSON/CSV export.
///
/// De-duplicates on `install_path`: a row whose path already exists is counted
/// as skipped, as is a row missing `title` or `installPath`.
#[tauri::command]
pub async fn import_games(app: AppHandle, path: String) -> CmdResult<ImportResult> {
    let _resources = crate::commands::resource_storage::operation_guard()?;
    let db = pool(&app).await?;
    let src = PathBuf::from(path.trim());
    // Reading and parsing the export file are blocking filesystem work.
    let games = tauri::async_runtime::spawn_blocking(move || -> CmdResult<Vec<ExportGame>> {
        if !src.is_file() {
            return Err(CmdError(format!("文件不存在: {}", src.display())));
        }
        let contents = std::fs::read_to_string(&src)
            .map_err(|e| CmdError(format!("读取 {} 失败: {e}", src.display())))?;
        parse_import_file(&src, &contents)
    })
    .await
    .map_err(|error| CmdError(format!("导入失败: {error}")))??;

    let now = now_iso8601();
    let mut imported = 0usize;
    let mut skipped = 0usize;

    let mut tx = crate::commands::util::begin_write(&db).await?;
    for game in games {
        let title = game.title.trim();
        let install_path = game.install_path.trim();
        if title.is_empty() || install_path.is_empty() {
            skipped += 1;
            continue;
        }

        // Skip anything already present, including a duplicate inside the file.
        let exists: Option<(i64,)> = sqlx::query_as("SELECT id FROM games WHERE install_path = ?")
            .bind(install_path)
            .fetch_optional(&mut *tx)
            .await?;
        if exists.is_some() {
            skipped += 1;
            continue;
        }

        let result = sqlx::query(
            "INSERT INTO games (title, original_title, developer, release_date, status, rating, \
             favorite, cover_path, description, install_path, exe_path, launch_args, workdir, \
             save_path, play_time_seconds, last_played_at, notes, vndb_id, bangumi_id, created_at, \
             updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, \
             ?15, ?16, ?17, ?18, ?19, ?20, ?20)",
        )
        .bind(title)
        .bind(game.original_title)
        .bind(game.developer)
        .bind(game.release_date)
        .bind(
            game.status
                .filter(|s| crate::commands::model::ALL_STATUSES.contains(&s.as_str()))
                .unwrap_or_else(|| crate::commands::model::STATUS_UNPLAYED.to_string()),
        )
        .bind(crate::commands::util::validate_rating(game.rating)?)
        .bind(game.favorite.unwrap_or(0))
        .bind(game.cover_path)
        .bind(game.description)
        .bind(install_path)
        .bind(game.exe_path)
        .bind(game.launch_args)
        .bind(game.workdir)
        .bind(game.save_path)
        .bind(game.play_time_seconds.unwrap_or(0))
        .bind(game.last_played_at)
        .bind(game.notes)
        .bind(game.vndb_id)
        .bind(game.bangumi_id)
        .bind(&now)
        .execute(&mut *tx)
        .await;

        match result {
            Ok(_) => imported += 1,
            // The unique index on install_path turns a race into a skip.
            Err(sqlx::Error::Database(e)) if e.is_unique_violation() => skipped += 1,
            Err(e) => return Err(CmdError(e.to_string())),
        }
    }
    tx.commit().await?;

    if imported > 0 {
        let saved = match crate::commands::covers::directory(&app) {
            Ok(directory) => crate::commands::covers::migrate(&db, &directory).await,
            Err(error) => Err(error),
        };
        if let Err(error) = saved { crate::app_warn!("[covers] imported library cover preservation: {error}"); }
        if let Err(error) = crate::commands::scan_roots::sync_asset_scope(app).await {
            crate::app_warn!("[covers] imported library asset grants: {error}");
        }
    }
    Ok(ImportResult { imported, skipped })
}

// ---------------------------------------------------------------------------
// Backup
// ---------------------------------------------------------------------------

/// `backup_database` — copy the sqlite file into `dest_dir` with a timestamp.
///
/// SQLite creates a consistent standalone snapshot with `VACUUM INTO`, so pages
/// committed in WAL mode are included. Returns the new file's path.
#[tauri::command]
pub async fn backup_database(app: AppHandle, dest_dir: String) -> CmdResult<String> {
    let db = pool(&app).await?;

    let dest_dir = dest_dir.trim();
    if dest_dir.is_empty() {
        return Err(CmdError("备份目录不能为空".to_string()));
    }
    let dest_dir = PathBuf::from(dest_dir);

    let dest = tauri::async_runtime::spawn_blocking(move || -> CmdResult<PathBuf> {
        std::fs::create_dir_all(&dest_dir)
            .map_err(|e| CmdError(format!("无法创建目录 {}: {e}", dest_dir.display())))?;
        let base = format!("galgame-{}", timestamp_slug());
        let mut dest = dest_dir.join(format!("{base}.db"));
        let mut suffix = 1usize;
        while dest.exists() {
            dest = dest_dir.join(format!("{base}-{suffix}.db"));
            suffix += 1;
        }
        Ok(dest)
    })
    .await
    .map_err(|error| CmdError(format!("无法准备备份目录：{error}")))??;

    // `VACUUM INTO` asks SQLite itself for a transactionally consistent
    // snapshot. A filesystem copy can silently omit committed pages that are
    // still in the WAL file.
    write_snapshot(&db, &dest).await?;
    Ok(dest.to_string_lossy().into_owned())
}

async fn write_snapshot(db: &Pool<Sqlite>, dest: &Path) -> CmdResult<()> {
    sqlx::query("VACUUM INTO ?")
        .bind(dest.to_string_lossy().into_owned())
        .execute(db)
        .await
        .map_err(|e| CmdError(format!("创建数据库备份失败: {e}")))?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests;
