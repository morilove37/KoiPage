//! `library_health_check` — one pass over the library reporting broken records.
//!
//! Besides reporting, this pass auto-archives entries whose install directory
//! truly vanished: the drive/share is still reachable but the saved folder is
//! gone. Those are recorded as uninstalled (the same `game_archived:` flag the
//! manual "标记为已卸载并归档" action writes) so the library stops treating a
//! deleted/moved game as a broken installed record.
//!
//! A missing folder is NOT auto-archived when the drive itself is offline (an
//! unplugged external disk), or when the launcher/cover is merely missing. Those
//! are only reported, so a temporarily detached disk never mass-archives games.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{self, ErrorKind};
use std::path::Path;

use serde::Serialize;
use sqlx::{Sqlite, SqlitePool, Transaction};
use tauri::{AppHandle, Manager};

use super::error::{CmdError, CmdResult};
use super::games::pool;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum InstallProblem {
    Missing,
    Offline,
    NotDirectory,
    Inaccessible,
    InvalidPath,
    Running,
    Restored,
    Changed,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthIssue {
    pub id: i64,
    pub title: String,
    pub install_path: String,
    pub exe_path: Option<String>,
    pub cover_path: Option<String>,
    /// `missingInstall` | `missingExe` | `missingCover` | `duplicateInstall`
    pub problems: Vec<&'static str>,
    install_problem: Option<InstallProblem>,
}

/// One game that this pass archived because its install directory was gone.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoArchivedGame {
    pub id: i64,
    pub title: String,
    pub install_path: String,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct HealthReport {
    pub checked: usize,
    pub healthy: usize,
    /// Install paths that need attention and were left unchanged.
    pub missing_install: usize,
    pub missing_exe: usize,
    pub missing_cover: usize,
    pub duplicate_install: usize,
    /// Entries that were already archived before this pass and were skipped.
    pub archived: usize,
    /// Entries newly archived by this pass because their install folder vanished.
    pub auto_archived: usize,
    pub issues: Vec<HealthIssue>,
    pub auto_archived_games: Vec<AutoArchivedGame>,
    undo_batch_id: Option<u64>,
}

#[derive(sqlx::FromRow)]
struct Row {
    id: i64,
    title: String,
    install_path: String,
    exe_path: Option<String>,
    cover_path: Option<String>,
    workdir: Option<String>,
    save_path: Option<String>,
    created_at: String,
    archive_rowid: Option<i64>,
    archive_value: Option<String>,
}

impl Row {
    fn issue(
        self,
        problems: Vec<&'static str>,
        install_problem: Option<InstallProblem>,
    ) -> HealthIssue {
        HealthIssue {
            id: self.id,
            title: self.title,
            install_path: self.install_path,
            exe_path: self.exe_path,
            cover_path: self.cover_path,
            problems,
            install_problem,
        }
    }

    async fn paths_unchanged(&self, tx: &mut Transaction<'_, Sqlite>) -> CmdResult<bool> {
        Ok(sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM games WHERE id=? AND created_at=? AND install_path=? \
             AND exe_path IS ? AND workdir IS ? AND save_path IS ?)",
        )
        .bind(self.id)
        .bind(&self.created_at)
        .bind(&self.install_path)
        .bind(&self.exe_path)
        .bind(&self.workdir)
        .bind(&self.save_path)
        .fetch_one(&mut **tx)
        .await?)
    }
}

impl HealthReport {
    fn install_issue(&mut self, row: Row, problem: InstallProblem) {
        self.missing_install += 1;
        self.issues
            .push(row.issue(vec!["missingInstall"], Some(problem)));
    }
}

struct ArchiveChange {
    row: Row,
    archived_rowid: i64,
}

struct UndoBatch {
    id: u64,
    count: usize,
    changes: Vec<ArchiveChange>,
}

#[derive(Default)]
struct UndoState {
    last_id: u64,
    batch: Option<UndoBatch>,
}

/// Holds the undo for the current report in this app session.
#[derive(Default)]
pub struct HealthArchiveUndo(tokio::sync::Mutex<UndoState>);

impl HealthArchiveUndo {
    pub async fn forget_game(&self, game_id: i64) {
        if let Some(batch) = &mut self.0.lock().await.batch {
            batch.changes.retain(|change| change.row.id != game_id);
        }
    }
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UndoReport {
    restored: usize,
    skipped: usize,
}

/// A cover is only broken when it is a local path that no longer exists.
/// Remote URLs and empty values are not damage.
fn cover_missing(path: Option<&str>) -> bool {
    let Some(path) = path.map(str::trim).filter(|path| !path.is_empty()) else {
        return false;
    };
    if path.starts_with("http://") || path.starts_with("https://") {
        return false;
    }
    !Path::new(path).is_file()
}

fn exe_missing(path: Option<&str>) -> bool {
    path.map(str::trim)
        .filter(|path| !path.is_empty())
        .is_none_or(|path| !Path::new(path).is_file())
}

fn filesystem_problem(error: &io::Error) -> InstallProblem {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::{
            ERROR_BAD_NET_NAME, ERROR_BAD_NETPATH, ERROR_CONNECTION_UNAVAIL,
            ERROR_DEVICE_NOT_CONNECTED, ERROR_INVALID_DRIVE, ERROR_NOT_READY,
        };
        if matches!(
            error.raw_os_error().map(|code| code as u32),
            Some(
                ERROR_BAD_NET_NAME
                    | ERROR_BAD_NETPATH
                    | ERROR_CONNECTION_UNAVAIL
                    | ERROR_DEVICE_NOT_CONNECTED
                    | ERROR_INVALID_DRIVE
                    | ERROR_NOT_READY
            )
        ) {
            return InstallProblem::Offline;
        }
    }
    match error.kind() {
        ErrorKind::NotADirectory => InstallProblem::NotDirectory,
        ErrorKind::HostUnreachable
        | ErrorKind::NetworkUnreachable
        | ErrorKind::NetworkDown
        | ErrorKind::NotConnected => InstallProblem::Offline,
        _ => InstallProblem::Inaccessible,
    }
}

fn install_problem(path: &Path) -> Option<InstallProblem> {
    if !path.is_absolute() {
        return Some(InstallProblem::InvalidPath);
    }
    // A missing child only confirms absence once an ancestor is a reachable
    // directory. A file in the path or an inaccessible ancestor is ambiguous.
    for (depth, entry) in path.ancestors().enumerate() {
        match fs::metadata(entry) {
            Ok(metadata) if metadata.is_dir() => {
                return (depth > 0).then_some(InstallProblem::Missing);
            }
            Ok(_) => return Some(InstallProblem::NotDirectory),
            Err(error) if error.kind() == ErrorKind::NotFound => {
                // A broken junction/symlink may point to a detached disk.
                match fs::symlink_metadata(entry) {
                    Ok(_) => return Some(InstallProblem::Inaccessible),
                    Err(error) if error.kind() == ErrorKind::NotFound => {}
                    Err(error) => return Some(filesystem_problem(&error)),
                }
            }
            Err(error) => return Some(filesystem_problem(&error)),
        }
    }
    Some(InstallProblem::Offline)
}

async fn scan(db: &SqlitePool) -> CmdResult<(HealthReport, Vec<Row>)> {
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT g.id,g.title,g.install_path,g.exe_path,g.cover_path,g.workdir,g.save_path,g.created_at, \
         s.rowid AS archive_rowid,s.value AS archive_value FROM games g \
         LEFT JOIN settings s ON s.key=('game_archived:' || g.id) ORDER BY g.id",
    )
    .fetch_all(db)
    .await?;

    let mut counts: HashMap<String, usize> = HashMap::new();
    for row in &rows {
        let key = row.install_path.trim().to_lowercase();
        if !key.is_empty() {
            *counts.entry(key).or_default() += 1;
        }
    }
    tauri::async_runtime::spawn_blocking(move || {
        let mut report = HealthReport {
            checked: rows.len(),
            ..HealthReport::default()
        };
        let mut candidates = Vec::new();
        for row in rows {
            if row.archive_value.as_deref() == Some("true") {
                report.archived += 1;
                continue;
            }
            if let Some(problem) = install_problem(Path::new(row.install_path.trim())) {
                if problem == InstallProblem::Missing {
                    candidates.push(row);
                } else {
                    report.install_issue(row, problem);
                }
                continue;
            }
            let mut problems: Vec<&'static str> = Vec::new();
            if exe_missing(row.exe_path.as_deref()) {
                problems.push("missingExe");
                report.missing_exe += 1;
            }
            if cover_missing(row.cover_path.as_deref()) {
                problems.push("missingCover");
                report.missing_cover += 1;
            }
            if counts
                .get(&row.install_path.trim().to_lowercase())
                .is_some_and(|count| *count > 1)
            {
                problems.push("duplicateInstall");
                report.duplicate_install += 1;
            }
            if problems.is_empty() {
                report.healthy += 1;
                continue;
            }
            report.issues.push(row.issue(problems, None));
        }
        (report, candidates)
    })
    .await
    .map_err(|error| CmdError(format!("库健康检查失败：{error}")))
}

async fn archive_setting(
    tx: &mut Transaction<'_, Sqlite>,
    key: &str,
) -> CmdResult<Option<(i64, Option<String>)>> {
    Ok(
        sqlx::query_as("SELECT rowid,value FROM settings WHERE key=?")
            .bind(key)
            .fetch_optional(&mut **tx)
            .await?,
    )
}

async fn archive_missing(
    db: &SqlitePool,
    report: &mut HealthReport,
    candidates: Vec<Row>,
    running: &HashSet<i64>,
) -> CmdResult<Vec<ArchiveChange>> {
    let candidates: Vec<_> = candidates
        .into_iter()
        .filter_map(|row| {
            if running.contains(&row.id) {
                report.install_issue(row, InstallProblem::Running);
                None
            } else {
                Some(row)
            }
        })
        .collect();
    if candidates.is_empty() {
        return Ok(Vec::new());
    }

    // Recheck only candidates before taking the SQLite write lock. A folder
    // may have reappeared or its volume become unavailable during the scan.
    let (candidates, issues) = tauri::async_runtime::spawn_blocking(move || {
        let mut missing = Vec::new();
        let mut issues = Vec::new();
        for row in candidates {
            match install_problem(Path::new(row.install_path.trim())) {
                Some(InstallProblem::Missing) => missing.push(row),
                problem => issues.push((row, problem.unwrap_or(InstallProblem::Restored))),
            }
        }
        (missing, issues)
    })
    .await
    .map_err(|error| CmdError(format!("复查安装目录失败：{error}")))?;
    for (row, problem) in issues {
        report.install_issue(row, problem);
    }
    if candidates.is_empty() {
        report.issues.sort_by_key(|issue| issue.id);
        return Ok(Vec::new());
    }

    let mut tx = db.begin_with("BEGIN IMMEDIATE").await?;
    let mut changes = Vec::new();
    for row in candidates {
        let key = format!("game_archived:{}", row.id);
        let expected = row.archive_rowid.map(|id| (id, row.archive_value.clone()));
        if !row.paths_unchanged(&mut tx).await? || archive_setting(&mut tx, &key).await? != expected
        {
            report.install_issue(row, InstallProblem::Changed);
            continue;
        }
        let archived_rowid = sqlx::query_scalar(
            "INSERT INTO settings(key,value) VALUES(?,'true') \
             ON CONFLICT(key) DO UPDATE SET value='true' RETURNING rowid",
        )
        .bind(key)
        .fetch_one(&mut *tx)
        .await?;
        report.auto_archived_games.push(AutoArchivedGame {
            id: row.id,
            title: row.title.clone(),
            install_path: row.install_path.clone(),
        });
        changes.push(ArchiveChange {
            row,
            archived_rowid,
        });
    }
    tx.commit().await?;
    report.auto_archived = changes.len();
    report.issues.sort_by_key(|issue| issue.id);
    Ok(changes)
}

async fn undo_archives(
    db: &SqlitePool,
    batch: &UndoBatch,
    running: &HashSet<i64>,
) -> CmdResult<UndoReport> {
    let mut restored = 0;
    if !batch.changes.is_empty() {
        let mut tx = db.begin_with("BEGIN IMMEDIATE").await?;
        for change in &batch.changes {
            let row = &change.row;
            let key = format!("game_archived:{}", row.id);
            if running.contains(&row.id)
                || !row.paths_unchanged(&mut tx).await?
                || !archive_setting(&mut tx, &key)
                    .await?
                    .is_some_and(|(rowid, value)| {
                        rowid == change.archived_rowid && value.as_deref() == Some("true")
                    })
            {
                continue;
            }
            if row.archive_rowid.is_some() {
                sqlx::query("UPDATE settings SET value=? WHERE key=?")
                    .bind(&row.archive_value)
                    .bind(&key)
                    .execute(&mut *tx)
                    .await?;
            } else {
                sqlx::query("DELETE FROM settings WHERE key=?")
                    .bind(&key)
                    .execute(&mut *tx)
                    .await?;
            }
            restored += 1;
        }
        tx.commit().await?;
    }
    Ok(UndoReport {
        restored,
        skipped: batch.count - restored,
    })
}

fn running_ids(state: &crate::launcher::RunningGames) -> CmdResult<HashSet<i64>> {
    Ok(state
        .0
        .lock()
        .map_err(|_| CmdError("进程表不可用".into()))?
        .keys()
        .copied()
        .collect())
}

#[tauri::command]
pub async fn library_health_check(app: AppHandle) -> CmdResult<HealthReport> {
    let db = pool(&app).await?;
    let (mut report, candidates) = scan(&db).await?;
    {
        // Serialize writes with launch and manual installation-status changes.
        let running = app.state::<crate::launcher::RunningGames>();
        let _guard = running.1.lock().await;
        let undo = app.state::<HealthArchiveUndo>();
        let mut undo = undo.0.lock().await;
        let changes =
            archive_missing(&db, &mut report, candidates, &running_ids(&running)?).await?;
        undo.batch = if changes.is_empty() {
            None
        } else {
            undo.last_id += 1;
            report.undo_batch_id = Some(undo.last_id);
            Some(UndoBatch {
                id: undo.last_id,
                count: changes.len(),
                changes,
            })
        };
    };
    crate::logging::record(
        "INFO",
        "library",
        &format!(
            "库健康检查 checked={} healthy={} install={} exe={} cover={} duplicate={} archived={} auto_archived={}",
            report.checked,
            report.healthy,
            report.missing_install,
            report.missing_exe,
            report.missing_cover,
            report.duplicate_install,
            report.archived,
            report.auto_archived
        ),
    );
    Ok(report)
}

#[tauri::command]
pub async fn library_health_undo(app: AppHandle, batch_id: u64) -> CmdResult<UndoReport> {
    let db = pool(&app).await?;
    let running = app.state::<crate::launcher::RunningGames>();
    let _guard = running.1.lock().await;
    let undo = app.state::<HealthArchiveUndo>();
    let mut undo = undo.0.lock().await;
    let Some(batch) = undo.batch.as_ref().filter(|batch| batch.id == batch_id) else {
        return Err(CmdError("这次检查结果已失效，请重新检查。".into()));
    };
    let report = undo_archives(&db, batch, &running_ids(&running)?).await?;
    undo.batch = None;
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::SqlitePool;

    #[test]
    fn empty_and_remote_covers_are_not_damage() {
        assert!(!cover_missing(None));
        assert!(!cover_missing(Some("   ")));
        assert!(!cover_missing(Some("https://example.test/cover.jpg")));
        assert!(!cover_missing(Some("http://example.test/cover.jpg")));
        assert!(cover_missing(Some("E:/nowhere/cover.jpg")));
    }

    #[test]
    fn a_cover_that_still_exists_is_healthy() {
        let root = std::env::temp_dir().join(format!("koipage-health-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let cover = root.join("cover.png");
        std::fs::write(&cover, b"bytes").unwrap();
        assert!(!cover_missing(Some(cover.to_str().unwrap())));
        std::fs::remove_file(&cover).unwrap();
        assert!(cover_missing(Some(cover.to_str().unwrap())));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_missing_or_blank_launcher_counts_as_damage() {
        assert!(exe_missing(None));
        assert!(exe_missing(Some("  ")));
        assert!(exe_missing(Some("E:/nowhere/game.exe")));
    }

    #[test]
    fn invalid_paths_and_permission_failures_are_distinct_from_missing() {
        assert_eq!(
            install_problem(Path::new("")),
            Some(InstallProblem::InvalidPath)
        );
        assert_eq!(
            install_problem(Path::new("relative/game")),
            Some(InstallProblem::InvalidPath)
        );
        assert_eq!(
            filesystem_problem(&io::Error::from(ErrorKind::PermissionDenied)),
            InstallProblem::Inaccessible
        );
    }

    async fn memory_db() -> SqlitePool {
        let db = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::raw_sql(
            "CREATE TABLE games(id INTEGER PRIMARY KEY,title TEXT,install_path TEXT,exe_path TEXT,cover_path TEXT,\
             workdir TEXT,save_path TEXT,created_at TEXT NOT NULL DEFAULT 'created');\
             CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);",
        )
        .execute(&db)
        .await
        .unwrap();
        db
    }

    async fn insert_game(db: &SqlitePool, id: i64, install: &str) {
        sqlx::query(
            "INSERT INTO games(id,title,install_path,exe_path,cover_path) VALUES(?,?,?,?,NULL)",
        )
        .bind(id)
        .bind(format!("Game {id}"))
        .bind(install)
        .bind(format!("{install}\\game.exe"))
        .execute(db)
        .await
        .unwrap();
    }

    async fn health(db: &SqlitePool, running: &HashSet<i64>) -> CmdResult<HealthReport> {
        let (mut report, candidates) = scan(db).await?;
        archive_missing(db, &mut report, candidates, running).await?;
        Ok(report)
    }

    #[tokio::test]
    async fn a_file_in_the_install_path_is_reported_without_archiving() {
        let db = memory_db().await;
        let entry =
            std::env::temp_dir().join(format!("koipage-health-file-{}", std::process::id()));
        std::fs::write(&entry, b"fixture").unwrap();
        insert_game(&db, 1, entry.to_str().unwrap()).await;
        insert_game(&db, 2, entry.join("child").to_str().unwrap()).await;

        let report = health(&db, &HashSet::new()).await.unwrap();
        std::fs::remove_file(entry).unwrap();

        assert_eq!(report.auto_archived, 0);
        assert_eq!(report.missing_install, 2);
        assert_eq!(report.issues.len(), 2);
        assert!(
            report
                .issues
                .iter()
                .all(|issue| issue.install_problem == Some(InstallProblem::NotDirectory))
        );
        let settings: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM settings")
            .fetch_one(&db)
            .await
            .unwrap();
        assert_eq!(settings, 0);
    }

    #[tokio::test]
    async fn a_deleted_folder_on_a_reachable_drive_is_auto_archived() {
        let db = memory_db().await;
        let root = std::env::temp_dir().join(format!("koipage-health-auto-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let missing = root.join("gone");
        insert_game(&db, 1, missing.to_str().unwrap()).await;

        let report = health(&db, &HashSet::new()).await.unwrap();
        assert_eq!(report.auto_archived, 1);
        assert_eq!(report.auto_archived_games.len(), 1);
        assert_eq!(report.auto_archived_games[0].id, 1);
        assert_eq!(report.missing_install, 0);
        let archived: Option<String> =
            sqlx::query_scalar("SELECT value FROM settings WHERE key='game_archived:1'")
                .fetch_optional(&db)
                .await
                .unwrap();
        assert_eq!(archived.as_deref(), Some("true"));

        std::fs::remove_dir_all(root).unwrap();
        db.close().await;
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn an_offline_drive_is_reported_but_not_archived() {
        let db = memory_db().await;
        let drive = ('A'..='Z')
            .rev()
            .find(|letter| !Path::new(&format!("{letter}:\\")).exists())
            .expect("an unused drive letter");
        insert_game(&db, 2, &format!("{drive}:\\koipage-health-offline\\game")).await;

        let report = health(&db, &HashSet::new()).await.unwrap();
        assert_eq!(report.auto_archived, 0);
        assert_eq!(report.missing_install, 1);
        assert_eq!(report.issues.len(), 1);
        assert_eq!(report.issues[0].problems, vec!["missingInstall"]);
        assert_eq!(
            report.issues[0].install_problem,
            Some(InstallProblem::Offline)
        );
        let archived: Option<String> =
            sqlx::query_scalar("SELECT value FROM settings WHERE key='game_archived:2'")
                .fetch_optional(&db)
                .await
                .unwrap();
        assert!(archived.is_none());

        db.close().await;
    }

    #[tokio::test]
    async fn already_archived_and_running_games_are_not_touched() {
        let db = memory_db().await;
        let root = std::env::temp_dir().join(format!("koipage-health-run-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        insert_game(&db, 3, root.join("gone3").to_str().unwrap()).await;
        insert_game(&db, 4, root.join("gone4").to_str().unwrap()).await;
        sqlx::query("INSERT INTO settings(key,value) VALUES('game_archived:3','true')")
            .execute(&db)
            .await
            .unwrap();

        let running: HashSet<i64> = [4].into_iter().collect();
        let report = health(&db, &running).await.unwrap();
        // Game 3 was already archived; game 4 is running, so neither is archived now.
        assert_eq!(report.archived, 1);
        assert_eq!(report.auto_archived, 0);
        assert_eq!(report.missing_install, 1);
        assert_eq!(
            report.issues[0].install_problem,
            Some(InstallProblem::Running)
        );
        let four: Option<String> =
            sqlx::query_scalar("SELECT value FROM settings WHERE key='game_archived:4'")
                .fetch_optional(&db)
                .await
                .unwrap();
        assert!(four.is_none());

        std::fs::remove_dir_all(root).unwrap();
        db.close().await;
    }

    #[tokio::test]
    async fn archive_confirms_the_path_and_flag_still_match_the_scan() {
        let db = memory_db().await;
        for id in 1..=3 {
            let path = std::env::temp_dir()
                .join(format!("koipage-health-race-{}-{id}", std::process::id()));
            insert_game(&db, id, path.to_str().unwrap()).await;
        }
        let (mut report, candidates) = scan(&db).await.unwrap();
        sqlx::raw_sql(
            "UPDATE games SET exe_path='updated' WHERE id=1; \
             INSERT INTO settings VALUES ('game_archived:2','true');",
        )
        .execute(&db)
        .await
        .unwrap();

        let changes = archive_missing(&db, &mut report, candidates, &HashSet::new())
            .await
            .unwrap();
        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].row.id, 3);
        assert_eq!(report.auto_archived, 1);
        assert_eq!(
            report
                .issues
                .iter()
                .map(|issue| (issue.id, issue.install_problem))
                .collect::<Vec<_>>(),
            vec![
                (1, Some(InstallProblem::Changed)),
                (2, Some(InstallProblem::Changed))
            ]
        );
    }

    #[tokio::test]
    async fn archive_rechecks_a_directory_that_reappeared_after_the_scan() {
        let db = memory_db().await;
        let path = std::env::temp_dir().join(format!(
            "koipage-health-reappeared-{}",
            time::OffsetDateTime::now_utc().unix_timestamp_nanos()
        ));
        insert_game(&db, 1, path.to_str().unwrap()).await;
        let (mut report, candidates) = scan(&db).await.unwrap();
        assert_eq!(candidates.len(), 1);
        std::fs::create_dir(&path).unwrap();

        let result = archive_missing(&db, &mut report, candidates, &HashSet::new()).await;
        std::fs::remove_dir(path).unwrap();

        assert!(result.unwrap().is_empty());
        assert_eq!(report.auto_archived, 0);
        assert_eq!(
            report.issues[0].install_problem,
            Some(InstallProblem::Restored)
        );
    }

    #[tokio::test]
    async fn undo_restores_exact_previous_flags_and_skips_changed_records() {
        let db = memory_db().await;
        for id in 1..=7 {
            let path = std::env::temp_dir()
                .join(format!("koipage-health-undo-{}-{id}", std::process::id()));
            insert_game(&db, id, path.to_str().unwrap()).await;
        }
        sqlx::raw_sql(
            "INSERT INTO settings VALUES ('game_archived:2',NULL), ('game_archived:3','false'), \
             ('game_archived:7','true'), ('unrelated','keep');",
        )
        .execute(&db)
        .await
        .unwrap();
        let (mut report, candidates) = scan(&db).await.unwrap();
        let changes = archive_missing(&db, &mut report, candidates, &HashSet::new())
            .await
            .unwrap();
        let undo = HealthArchiveUndo::default();
        undo.0.lock().await.batch = Some(UndoBatch {
            id: 1,
            count: changes.len(),
            changes,
        });
        sqlx::raw_sql(
            "UPDATE games SET save_path='changed' WHERE id=4; \
             UPDATE settings SET value='false' WHERE key='game_archived:5'; \
             UPDATE games SET title='Renamed' WHERE id=1;",
        )
        .execute(&db)
        .await
        .unwrap();
        // The manual installation command invalidates its entry, even when
        // the game was already archived and the stored flag did not change.
        undo.forget_game(6).await;

        let undo = undo.0.lock().await;
        let result = undo_archives(&db, undo.batch.as_ref().unwrap(), &HashSet::new())
            .await
            .unwrap();
        assert_eq!(result.restored, 3);
        assert_eq!(result.skipped, 3);
        let flags: Vec<(String, Option<String>)> =
            sqlx::query_as("SELECT key,value FROM settings ORDER BY key")
                .fetch_all(&db)
                .await
                .unwrap();
        assert_eq!(
            flags,
            vec![
                ("game_archived:2".into(), None),
                ("game_archived:3".into(), Some("false".into())),
                ("game_archived:4".into(), Some("true".into())),
                ("game_archived:5".into(), Some("false".into())),
                ("game_archived:6".into(), Some("true".into())),
                ("game_archived:7".into(), Some("true".into())),
                ("unrelated".into(), Some("keep".into())),
            ]
        );
        let title: String = sqlx::query_scalar("SELECT title FROM games WHERE id=1")
            .fetch_one(&db)
            .await
            .unwrap();
        assert_eq!(title, "Renamed");
    }
}
