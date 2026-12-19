//! Scheduled automatic database backups.
//!
//! The manual backup in `backup.rs` produces a portable `.koibak` the user picks
//! a location for. This module is the other half: an unattended copy in the app's
//! own data directory, taken once per day at most, so a corrupted `galgame.db`
//! costs a day of play sessions instead of the whole library.
//!
//! Deliberately not a full `.koibak`: covers and save snapshots are already
//! reproducible (covers are re-fetched, saves live in the game's own folder), and
//! including them would make each copy tens of megabytes and turn a safety net
//! into a disk-space problem.

use super::error::{CmdError, CmdResult};
use super::games::pool;
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

/// Settings key holding whether the daily copy is enabled. Default: enabled.
const ENABLED_KEY: &str = "auto_backup_enabled";
/// Settings key holding how many copies to keep. Default 7.
const KEEP_KEY: &str = "auto_backup_keep";
/// Settings key holding the last successful run, ISO8601.
const LAST_KEY: &str = "auto_backup_last_at";
/// Directory name under the app data dir.
const DIRECTORY: &str = "auto-backups";
/// Minimum spacing between two automatic copies.
const INTERVAL_SECONDS: i64 = 24 * 60 * 60;
const DEFAULT_KEEP: i64 = 7;
const MIN_KEEP: i64 = 2;
const MAX_KEEP: i64 = 60;

fn error(message: impl Into<String>) -> CmdError {
    CmdError(message.into())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoBackupSettings {
    pub enabled: bool,
    pub keep: i64,
    pub last_at: Option<String>,
    pub directory: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoBackupEntry {
    pub path: String,
    pub created_at: String,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoBackupRun {
    pub created: Option<AutoBackupEntry>,
    pub skipped: Option<String>,
    pub pruned: usize,
}

/// Where the copies live. Beside the database, not inside the resource root: the
/// resource root can be relocated to another drive, and a backup that moves with
/// the data it protects is not a backup.
fn directory(app: &AppHandle) -> CmdResult<PathBuf> {
    Ok(super::data_storage::database_directory(app)?.join(DIRECTORY))
}

async fn settings(db: &sqlx::SqlitePool) -> CmdResult<AutoBackupSettings> {
    let enabled = super::settings::settings_get_impl(db, ENABLED_KEY)
        .await?
        .map(|value| value != "0" && !value.eq_ignore_ascii_case("false"))
        .unwrap_or(true);
    let keep = super::settings::settings_get_impl(db, KEEP_KEY)
        .await?
        .and_then(|value| value.parse::<i64>().ok())
        .unwrap_or(DEFAULT_KEEP)
        .clamp(MIN_KEEP, MAX_KEEP);
    let last_at = super::settings::settings_get_impl(db, LAST_KEY).await?;
    Ok(AutoBackupSettings {
        enabled,
        keep,
        last_at,
        directory: String::new(),
    })
}

/// True when `last` is recent enough that another copy would be redundant.
///
/// An unparseable timestamp counts as "not recent": a corrupt marker must not be
/// able to disable the safety net forever.
fn is_fresh(last: Option<&str>) -> bool {
    let Some(last) = last else { return false };
    let Ok(parsed) = time::OffsetDateTime::parse(
        last,
        &time::format_description::well_known::Rfc3339,
    ) else {
        return false;
    };
    let age = time::OffsetDateTime::now_utc() - parsed;
    age.whole_seconds() < INTERVAL_SECONDS
}

/// Existing copies, newest first, read from the file names.
///
/// The name is the only metadata needed, and reading it back from the directory
/// means a copy the user moved in by hand still counts toward retention.
fn entries(directory: &Path) -> Vec<AutoBackupEntry> {
    let Ok(read) = std::fs::read_dir(directory) else {
        return Vec::new();
    };
    let mut list: Vec<AutoBackupEntry> = read
        .filter_map(Result::ok)
        .filter_map(|item| {
            let path = item.path();
            if path.extension()?.to_str()? != "koibak" {
                return None;
            }
            let name = path.file_stem()?.to_str()?;
            let stamp = name.strip_prefix("auto-")?;
            let created_at = parse_stamp(stamp)?;
            Some(AutoBackupEntry {
                bytes: item.metadata().ok()?.len(),
                path: path.to_string_lossy().into_owned(),
                created_at,
            })
        })
        .collect();
    list.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    list
}

/// `20261207-180500` -> `2026-12-07T18:05:00Z`.
///
/// A file whose name does not match is ignored rather than guessed at: it is not
/// one of ours, and deleting it during pruning would destroy something the user
/// put there.
fn parse_stamp(stamp: &str) -> Option<String> {
    let (date, clock) = stamp.split_once('-')?;
    if date.len() != 8 || clock.len() != 6 {
        return None;
    }
    if !date.chars().chain(clock.chars()).all(|c| c.is_ascii_digit()) {
        return None;
    }
    Some(format!(
        "{}-{}-{}T{}:{}:{}Z",
        &date[0..4],
        &date[4..6],
        &date[6..8],
        &clock[0..2],
        &clock[2..4],
        &clock[4..6]
    ))
}

fn stamp(now: time::OffsetDateTime) -> String {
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

/// Delete all but the newest `keep` copies, returning how many were removed.
fn prune(directory: &Path, keep: i64) -> usize {
    let mut removed = 0;
    for entry in entries(directory).into_iter().skip(keep.max(1) as usize) {
        if std::fs::remove_file(&entry.path).is_ok() {
            removed += 1;
        }
    }
    removed
}

/// `auto_backup_settings_get` — read the current configuration.
#[tauri::command]
pub async fn auto_backup_settings_get(app: AppHandle) -> CmdResult<AutoBackupSettings> {
    let db = pool(&app).await?;
    let mut settings = settings(&db).await?;
    settings.directory = directory(&app)?.to_string_lossy().into_owned();
    Ok(settings)
}

/// `auto_backup_settings_set` — enable/disable and choose the retention count.
#[tauri::command]
pub async fn auto_backup_settings_set(
    app: AppHandle,
    enabled: bool,
    keep: i64,
) -> CmdResult<AutoBackupSettings> {
    if !(MIN_KEEP..=MAX_KEEP).contains(&keep) {
        return Err(error(format!("保留份数必须在 {MIN_KEEP} 到 {MAX_KEEP} 之间")));
    }
    let db = pool(&app).await?;
    super::settings::settings_set_impl(&db, ENABLED_KEY, Some(if enabled { "1" } else { "0" }.into())).await?;
    super::settings::settings_set_impl(&db, KEEP_KEY, Some(keep.to_string())).await?;
    let mut settings = settings(&db).await?;
    settings.directory = directory(&app)?.to_string_lossy().into_owned();
    Ok(settings)
}

/// `auto_backup_list` — copies currently on disk, newest first.
#[tauri::command]
pub async fn auto_backup_list(app: AppHandle) -> CmdResult<Vec<AutoBackupEntry>> {
    let dir = directory(&app)?;
    tauri::async_runtime::spawn_blocking(move || entries(&dir))
        .await
        .map_err(|e| error(format!("读取自动备份列表失败：{e}")))
}

/// `auto_backup_run` — take a copy now, unless one was already taken today.
///
/// `force` bypasses the daily spacing for the "立即备份一次" button; the scheduled
/// caller never passes it.
#[tauri::command]
pub async fn auto_backup_run(app: AppHandle, force: Option<bool>) -> CmdResult<AutoBackupRun> {
    run(&app, force.unwrap_or(false)).await
}

/// `auto_backup_delete` — remove one copy by its absolute path.
#[tauri::command]
pub async fn auto_backup_delete(app: AppHandle, path: String) -> CmdResult<()> {
    let root = directory(&app)?;
    tauri::async_runtime::spawn_blocking(move || -> CmdResult<()> {
        let target = Path::new(&path);
        // Only files inside the managed directory: this command takes a path from the
        // frontend, and a stale entry must not be able to delete anything else.
        let canonical_root = root.canonicalize().map_err(|e| error(format!("备份目录不可用：{e}")))?;
        let canonical = target
            .canonicalize()
            .map_err(|e| error(format!("备份文件不存在：{e}")))?;
        if !canonical.starts_with(&canonical_root) {
            return Err(error("只能删除自动备份目录中的文件"));
        }
        std::fs::remove_file(&canonical).map_err(|e| error(format!("无法删除备份：{e}")))?;
        Ok(())
    })
    .await
    .map_err(|e| error(format!("删除自动备份失败：{e}")))?
}

/// Shared by the command and the startup task.
pub(crate) async fn run(app: &AppHandle, force: bool) -> CmdResult<AutoBackupRun> {
    let db = pool(app).await?;
    let settings = settings(&db).await?;
    if !settings.enabled && !force {
        return Ok(AutoBackupRun {
            created: None,
            skipped: Some("自动备份已关闭".into()),
            pruned: 0,
        });
    }
    if !force && is_fresh(settings.last_at.as_deref()) {
        return Ok(AutoBackupRun {
            created: None,
            skipped: Some("今天已经备份过了".into()),
            pruned: 0,
        });
    }
    // A running game holds a write transaction only briefly, but `VACUUM INTO`
    // reads the whole file and the copy would be of a half-settled state. Waiting
    // for the next launch is cheaper than a copy that cannot be trusted.
    if !app
        .state::<crate::launcher::RunningGames>()
        .0
        .lock()
        .map_err(|_| error("进程表已损坏"))?
        .is_empty()
    {
        return Ok(AutoBackupRun {
            created: None,
            skipped: Some("有游戏正在运行，稍后再备份".into()),
            pruned: 0,
        });
    }

    let directory = directory(app)?;
    let dir_for_create = directory.clone();
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::create_dir_all(&dir_for_create)
            .map_err(|e| error(format!("无法创建备份目录：{e}")))
    })
    .await
    .map_err(|e| error(format!("创建自动备份目录失败：{e}")))??;
    let target = directory.join(format!("auto-{}.koibak", stamp(time::OffsetDateTime::now_utc())));
    let temp_root = super::data_storage::database_directory(app)?;
    super::backup::create_archive(&db, &target, &temp_root).await?;

    let target_for_meta = target.clone();
    let keep = settings.keep;
    let (bytes, pruned) = tauri::async_runtime::spawn_blocking(move || {
        let bytes = std::fs::metadata(&target_for_meta).map(|meta| meta.len()).unwrap_or(0);
        let pruned = prune(&directory, keep);
        (bytes, pruned)
    })
    .await
    .map_err(|e| error(format!("整理自动备份失败：{e}")))?;
    super::settings::settings_set_impl(&db, LAST_KEY, Some(super::util::now_iso8601())).await?;
    crate::logging::record(
        "INFO",
        "auto-backup",
        &format!("自动备份完成 {bytes} 字节，清理 {pruned} 份"),
    );
    Ok(AutoBackupRun {
        created: Some(AutoBackupEntry {
            path: target.to_string_lossy().into_owned(),
            created_at: super::util::now_iso8601(),
            bytes,
        }),
        skipped: None,
        pruned,
    })
}

/// Startup hook: take today's copy if it is due.
///
/// Spawned after the window is up so the copy never delays first paint; failures
/// are logged and swallowed because a missing backup must not look like a broken
/// launch.
pub fn spawn_startup(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        // Give the pool a moment to finish opening and migrating.
        tokio::time::sleep(std::time::Duration::from_secs(20)).await;
        match run(&app, false).await {
            Ok(report) => {
                if let Some(skipped) = report.skipped {
                    crate::logging::record("INFO", "auto-backup", &format!("跳过：{skipped}"));
                }
            }
            Err(e) => crate::logging::record("WARN", "auto-backup", &format!("自动备份失败：{e}")),
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stamp_round_trips_through_the_parser() {
        let now = time::OffsetDateTime::parse(
            "2026-12-07T18:05:09Z",
            &time::format_description::well_known::Rfc3339,
        )
        .unwrap();
        let name = stamp(now);
        assert_eq!(name, "20261207-180509");
        assert_eq!(parse_stamp(&name).as_deref(), Some("2026-12-07T18:05:09Z"));
    }

    #[test]
    fn foreign_file_names_are_ignored_rather_than_guessed() {
        assert!(parse_stamp("manual-backup").is_none());
        assert!(parse_stamp("2026120-180509").is_none());
        assert!(parse_stamp("20261207-18050x").is_none());
    }

    #[test]
    fn freshness_requires_a_parseable_recent_timestamp() {
        assert!(!is_fresh(None));
        assert!(!is_fresh(Some("not a date")));
        let recent = (time::OffsetDateTime::now_utc() - time::Duration::hours(2))
            .format(&time::format_description::well_known::Rfc3339)
            .unwrap();
        assert!(is_fresh(Some(&recent)));
        let old = (time::OffsetDateTime::now_utc() - time::Duration::hours(30))
            .format(&time::format_description::well_known::Rfc3339)
            .unwrap();
        assert!(!is_fresh(Some(&old)));
    }

    #[test]
    fn pruning_keeps_the_newest_and_ignores_unrelated_files() {
        let root = std::env::temp_dir().join(format!("koipage-auto-backup-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        for name in ["auto-20261201-000000.koibak", "auto-20261205-000000.koibak", "auto-20261207-000000.koibak"] {
            std::fs::write(root.join(name), b"x").unwrap();
        }
        std::fs::write(root.join("notes.txt"), b"keep me").unwrap();
        let removed = prune(&root, 2);
        assert_eq!(removed, 1);
        assert!(root.join("auto-20261201-000000.koibak").exists() == false);
        assert!(root.join("auto-20261207-000000.koibak").exists());
        assert!(root.join("notes.txt").exists());
        let listed = entries(&root);
        assert_eq!(listed.len(), 2);
        assert!(listed[0].created_at > listed[1].created_at);
        let _ = std::fs::remove_dir_all(&root);
    }
}
