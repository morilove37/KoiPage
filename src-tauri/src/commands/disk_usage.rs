//! Disk usage calculation & 1-click "backup saves + recycle game folder + archive" cleanup.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use super::error::{CmdError, CmdResult};
use super::games::pool;
use super::util::{not_found, now_iso8601};

const DISK_SETTING_PREFIX: &str = "game_disk_bytes:";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CachedDiskEntry {
    bytes: u64,
    path: String,
    scanned_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameDiskUsage {
    pub game_id: i64,
    pub bytes: Option<u64>,
    pub exists: bool,
    pub archived: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveCleanupResult {
    pub game_id: i64,
    pub backup_id: Option<String>,
    pub freed_bytes: u64,
    pub archived: bool,
}

fn dir_size(root: &Path) -> std::io::Result<u64> {
    let meta = fs::symlink_metadata(root)?;
    if meta.file_type().is_symlink() {
        return Ok(0);
    }
    if meta.is_file() {
        return Ok(meta.len());
    }
    if !meta.is_dir() {
        return Ok(0);
    }

    let mut total = 0u64;
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(m) = fs::symlink_metadata(entry.path()) else {
                continue;
            };
            if m.file_type().is_symlink() {
                continue;
            }
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if (m.file_attributes() & 0x400) != 0 {
                    continue;
                }
            }
            if m.is_file() {
                total = total.saturating_add(m.len());
            } else if m.is_dir() {
                stack.push(entry.path());
            }
        }
    }
    Ok(total)
}

#[tauri::command]
pub async fn game_disk_usage_cached(app: AppHandle) -> CmdResult<Vec<(i64, u64)>> {
    let db = pool(&app).await?;
    let rows: Vec<(String, Option<String>)> =
        sqlx::query_as("SELECT key, value FROM settings WHERE key LIKE 'game_disk_bytes:%'")
            .fetch_all(&db)
            .await?;
    let mut out = Vec::new();
    for (key, value) in rows {
        let Some(id_str) = key.strip_prefix(DISK_SETTING_PREFIX) else {
            continue;
        };
        let Ok(id) = id_str.parse::<i64>() else {
            continue;
        };
        let Some(raw) = value else { continue };
        if let Ok(entry) = serde_json::from_str::<CachedDiskEntry>(&raw) {
            out.push((id, entry.bytes));
        }
    }
    Ok(out)
}

#[tauri::command]
pub async fn game_disk_usage_scan(
    app: AppHandle,
    game_ids: Option<Vec<i64>>,
) -> CmdResult<Vec<GameDiskUsage>> {
    let db = pool(&app).await?;
    let rows: Vec<(i64, String)> = sqlx::query_as("SELECT id, install_path FROM games")
        .fetch_all(&db)
        .await?;
    let archived_rows: Vec<(String,)> = sqlx::query_as(
        "SELECT key FROM settings WHERE key LIKE 'game_archived:%' AND value = 'true'",
    )
    .fetch_all(&db)
    .await?;
    let archived_ids: HashSet<i64> = archived_rows
        .into_iter()
        .filter_map(|(k,)| k.strip_prefix("game_archived:")?.parse::<i64>().ok())
        .collect();

    let filter_set: Option<HashSet<i64>> = game_ids.map(|ids| ids.into_iter().collect());
    let targets: Vec<(i64, String, bool)> = rows
        .into_iter()
        .filter(|(id, _)| filter_set.as_ref().is_none_or(|set| set.contains(id)))
        .map(|(id, path)| (id, path, archived_ids.contains(&id)))
        .collect();

    let results = tauri::async_runtime::spawn_blocking(move || {
        targets
            .into_iter()
            .map(|(game_id, install_path, archived)| {
                let trimmed = install_path.trim();
                if archived || trimmed.is_empty() {
                    return (
                        GameDiskUsage {
                            game_id,
                            bytes: None,
                            exists: false,
                            archived,
                            error: None,
                        },
                        None,
                    );
                }
                let path = Path::new(trimmed);
                if !path.exists() {
                    return (
                        GameDiskUsage {
                            game_id,
                            bytes: None,
                            exists: false,
                            archived: false,
                            error: None,
                        },
                        None,
                    );
                }
                match dir_size(path) {
                    Ok(bytes) => (
                        GameDiskUsage {
                            game_id,
                            bytes: Some(bytes),
                            exists: true,
                            archived: false,
                            error: None,
                        },
                        Some(trimmed.to_string()),
                    ),
                    Err(err) => (
                        GameDiskUsage {
                            game_id,
                            bytes: None,
                            exists: true,
                            archived: false,
                            error: Some(err.to_string()),
                        },
                        None,
                    ),
                }
            })
            .collect::<Vec<_>>()
    })
    .await
    .map_err(|error| CmdError(format!("计算磁盘占用失败：{error}")))?;

    let now = now_iso8601();
    let mut out = Vec::with_capacity(results.len());
    let mut tx = super::util::begin_write(&db).await?;
    for (usage, path_opt) in results {
        if let (Some(bytes), Some(path)) = (usage.bytes, path_opt) {
            let entry = CachedDiskEntry {
                bytes,
                path,
                scanned_at: now.clone(),
            };
            if let Ok(json) = serde_json::to_string(&entry) {
                let _ = sqlx::query(
                    "INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                )
                .bind(format!("{DISK_SETTING_PREFIX}{}", usage.game_id))
                .bind(json)
                .execute(&mut *tx)
                .await;
            }
        }
        out.push(usage);
    }
    tx.commit().await?;
    Ok(out)
}

#[tauri::command]
pub async fn game_archive_cleanup(
    app: AppHandle,
    game_id: i64,
    delete_files: bool,
    backup_saves: bool,
) -> CmdResult<ArchiveCleanupResult> {
    let running = app.state::<crate::launcher::RunningGames>();
    let _guard = running.1.lock().await;
    if running
        .0
        .lock()
        .map_err(|_| CmdError("进程表不可用".into()))?
        .contains_key(&game_id)
    {
        return Err(CmdError("请先退出该游戏，再执行清理归档".into()));
    }

    let db = pool(&app).await?;
    let install_path: Option<String> =
        sqlx::query_scalar("SELECT install_path FROM games WHERE id=?")
            .bind(game_id)
            .fetch_optional(&db)
            .await?;
    let Some(install_path) = install_path else {
        return Err(not_found("game", game_id));
    };

    // 1. Back up saves BEFORE touching any game installation files.
    let backup_id = if backup_saves {
        super::save_backups::backup_before_cleanup(&app, game_id)
            .await?
            .map(|snap| snap.id)
    } else {
        None
    };

    // 2. Measure and move installation folder to Recycle Bin if requested.
    let trimmed = install_path.trim().to_string();
    let freed_bytes = if delete_files && !trimmed.is_empty() {
        let target = PathBuf::from(&trimmed);
        if target.exists() {
            let bytes = tauri::async_runtime::spawn_blocking(move || -> CmdResult<u64> {
                let size = dir_size(&target).unwrap_or(0);
                crate::extract::recycle_files(&[target])
                    .map_err(|err| CmdError(format!("移入回收站失败：{err}")))?;
                Ok(size)
            })
            .await
            .map_err(|err| CmdError(format!("清理游戏文件失败：{err}")))??;
            bytes
        } else {
            0
        }
    } else {
        0
    };

    // 3. Mark game as archived and clear cached disk size.
    super::installation::set_archived(&db, game_id, true).await?;
    let _ = sqlx::query("DELETE FROM settings WHERE key=?")
        .bind(format!("{DISK_SETTING_PREFIX}{game_id}"))
        .execute(&db)
        .await;
    app.state::<super::library_health::HealthArchiveUndo>()
        .forget_game(game_id)
        .await;

    Ok(ArchiveCleanupResult {
        game_id,
        backup_id,
        freed_bytes,
        archived: true,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dir_size_counts_nested_files() {
        let root = std::env::temp_dir().join(format!(
            "koipage-disk-test-{}",
            time::OffsetDateTime::now_utc().unix_timestamp_nanos()
        ));
        let sub = root.join("sub");
        fs::create_dir_all(&sub).unwrap();
        fs::write(root.join("a.bin"), vec![1u8; 100]).unwrap();
        fs::write(sub.join("b.bin"), vec![2u8; 250]).unwrap();
        assert_eq!(dir_size(&root).unwrap(), 350);
        fs::remove_dir_all(&root).unwrap();
    }
}
