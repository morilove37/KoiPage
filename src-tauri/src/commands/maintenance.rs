//! Maintenance: the diagnostics bundle and SQLite housekeeping.
//!
//! Both exist because the same support conversation kept happening: "游戏库越来越慢"
//! and "帮我看看为什么打不开". The first is usually a `galgame.db` that has grown a
//! large free-list after years of metadata refreshes; the second needs the logs,
//! the schema version and the storage layout in one file the user can attach to a
//! message.
//!
//! Neither touches game data. `VACUUM` rewrites the file but not its contents, and
//! the bundle only reads.

use super::error::{CmdError, CmdResult};
use super::games::pool;
use serde::Serialize;
use sqlx::Row;
use std::path::Path;
use tauri::{AppHandle, Manager};

fn error(message: impl Into<String>) -> CmdError {
    CmdError(message.into())
}

// ---------------------------------------------------------------------------
// Diagnostics bundle
// ---------------------------------------------------------------------------

/// What the bundle writer collected, so the UI can say "已包含 3 个日志文件".
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticsReport {
    pub path: String,
    pub bytes: u64,
    pub log_files: usize,
    pub games: i64,
    pub sessions: i64,
}

/// Count rows without letting a missing table abort the whole bundle.
///
/// A database mid-migration (or restored from an older backup) can legitimately
/// lack a table; a diagnostics file that refuses to be written because of that is
/// useless exactly when it is needed most.
async fn count(db: &sqlx::SqlitePool, sql: &str) -> i64 {
    sqlx::query_scalar::<_, i64>(sql)
        .fetch_one(db)
        .await
        .unwrap_or(-1)
}

/// One `PRAGMA` value rendered as text.
async fn pragma(db: &sqlx::SqlitePool, name: &str) -> String {
    match sqlx::query(&format!("PRAGMA {name}")).fetch_optional(db).await {
        Ok(Some(row)) => row
            .try_get::<i64, _>(0)
            .map(|value| value.to_string())
            .or_else(|_| row.try_get::<String, _>(0))
            .unwrap_or_else(|_| "?".into()),
        Ok(None) => "?".into(),
        Err(e) => format!("错误: {e}"),
    }
}

/// `diagnostics_export` — write one plain-text file with everything support needs.
#[tauri::command]
pub async fn diagnostics_export(app: AppHandle, path: String) -> CmdResult<DiagnosticsReport> {
    let target = Path::new(&path);
    if target.extension().is_none() {
        return Err(error("请选择带扩展名的保存位置"));
    }
    let db = pool(&app).await?;
    let mut out = String::new();

    out.push_str("KoiPage 诊断包\n");
    out.push_str(&format!("版本: {}\n", env!("CARGO_PKG_VERSION")));
    out.push_str(&format!(
        "系统: {} {} / {}\n",
        std::env::consts::OS,
        std::env::consts::ARCH,
        std::env::consts::FAMILY
    ));
    out.push_str(&format!("导出时间: {}\n", super::util::now_iso8601()));

    out.push_str("\n=== 存储 ===\n");
    match super::data_storage::database_directory(&app) {
        Ok(dir) => out.push_str(&format!("数据库目录: {}\n", dir.display())),
        Err(e) => out.push_str(&format!("数据库目录: 不可用 ({e})\n")),
    }
    match super::resource_storage::root(&app) {
        Ok(root) => out.push_str(&format!("资源目录: {}\n", root.display())),
        Err(e) => out.push_str(&format!("资源目录: 不可用 ({e})\n")),
    }

    out.push_str("\n=== 数据库 ===\n");
    out.push_str(&format!("schema_version: {}\n", pragma(&db, "user_version").await));
    out.push_str(&format!("journal_mode: {}\n", pragma(&db, "journal_mode").await));
    out.push_str(&format!("page_count: {}\n", pragma(&db, "page_count").await));
    out.push_str(&format!("page_size: {}\n", pragma(&db, "page_size").await));
    out.push_str(&format!("freelist_count: {}\n", pragma(&db, "freelist_count").await));
    out.push_str(&format!("games: {}\n", count(&db, "SELECT COUNT(*) FROM games").await));
    out.push_str(&format!(
        "play_sessions: {}\n",
        count(&db, "SELECT COUNT(*) FROM play_sessions").await
    ));
    out.push_str(&format!(
        "game_media: {}\n",
        count(&db, "SELECT COUNT(*) FROM game_media").await
    ));
    out.push_str(&format!("tags: {}\n", count(&db, "SELECT COUNT(*) FROM tags").await));
    out.push_str(&format!(
        "game_tags: {}\n",
        count(&db, "SELECT COUNT(*) FROM game_tags").await
    ));

    out.push_str("\n=== 运行状态 ===\n");
    let running = app.state::<crate::launcher::RunningGames>();
    let active = running
        .0
        .lock()
        .map(|map| map.len())
        .unwrap_or_default();
    out.push_str(&format!("正在运行的游戏: {active}\n"));

    // Logs last: they are the longest section and everything above is a summary
    // that stays readable even if the log block is cut off.
    out.push_str("\n=== 日志 ===\n");
    let info = crate::logging::logs_info()?;
    out.push_str(&format!(
        "日志目录: {}\n文件数: {} / 总字节: {} / 单文件上限: {}\n\n",
        info.directory, info.file_count, info.total_bytes, info.max_file_bytes
    ));
    match crate::logging::export_text() {
        Ok(text) => out.push_str(&text),
        Err(e) => out.push_str(&format!("日志读取失败: {e}\n")),
    }

    let bytes = out.len() as u64;
    let target_owned = target.to_path_buf();
    tauri::async_runtime::spawn_blocking(move || -> CmdResult<()> {
        if let Some(parent) = target_owned.parent() {
            std::fs::create_dir_all(parent).map_err(|e| error(format!("无法创建目录：{e}")))?;
        }
        std::fs::write(&target_owned, out.as_bytes())
            .map_err(|e| error(format!("无法写入诊断包：{e}")))
    })
    .await
    .map_err(|e| error(format!("导出诊断包失败：{e}")))??;
    crate::logging::record("INFO", "diagnostics", &format!("诊断包已导出 {bytes} 字节"));
    Ok(DiagnosticsReport {
        path: path.clone(),
        bytes,
        log_files: info.file_count,
        games: count(&db, "SELECT COUNT(*) FROM games").await,
        sessions: count(&db, "SELECT COUNT(*) FROM play_sessions").await,
    })
}

// ---------------------------------------------------------------------------
// Database maintenance
// ---------------------------------------------------------------------------

/// Result of a `db_maintain` run.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MaintainReport {
    pub bytes_before: u64,
    pub bytes_after: u64,
    pub freed_bytes: u64,
    pub freelist_before: i64,
    pub integrity_ok: bool,
    pub duration_ms: u64,
}

/// File size of the database plus its `-wal`, since a checkpoint is part of the
/// operation and leaving the WAL out would make "freed" numbers lie.
fn database_bytes(directory: &Path) -> u64 {
    ["galgame.db", "galgame.db-wal"]
        .iter()
        .filter_map(|name| std::fs::metadata(directory.join(name)).ok())
        .map(|meta| meta.len())
        .sum()
}

/// `db_maintain` — checkpoint the WAL, ANALYZE, VACUUM, and report what it freed.
///
/// Requires no running game: `VACUUM` rewrites the whole file and would hold the
/// write lock for its duration, which a session settle would then block on.
#[tauri::command]
pub async fn db_maintain(app: AppHandle) -> CmdResult<MaintainReport> {
    let running = app.state::<crate::launcher::RunningGames>();
    let _guard = running.1.lock().await;
    if !running
        .0
        .lock()
        .map_err(|_| error("进程表已损坏"))?
        .is_empty()
    {
        return Err(error("请先结束所有正在运行的游戏"));
    }
    let directory = super::data_storage::database_directory(&app)?;
    let db = pool(&app).await?;
    let started = std::time::Instant::now();

    let dir_before = directory.clone();
    let bytes_before = tauri::async_runtime::spawn_blocking(move || database_bytes(&dir_before))
        .await
        .map_err(|e| error(format!("统计数据库大小失败：{e}")))?;
    let freelist_before: i64 = sqlx::query_scalar("PRAGMA freelist_count")
        .fetch_one(&db)
        .await
        .unwrap_or(0);

    // A corrupt file must be reported, not silently rewritten by VACUUM.
    let integrity: String = sqlx::query_scalar("PRAGMA integrity_check")
        .fetch_one(&db)
        .await
        .map_err(|e| error(format!("完整性检查失败：{e}")))?;
    let integrity_ok = integrity == "ok";

    sqlx::query("ANALYZE")
        .execute(&db)
        .await
        .map_err(|e| error(format!("统计信息更新失败：{e}")))?;
    if integrity_ok {
        // VACUUM cannot run inside a transaction and sqlx's pool gives us an
        // autocommit connection, which is what this needs.
        sqlx::query("VACUUM")
            .execute(&db)
            .await
            .map_err(|e| error(format!("数据库整理失败：{e}")))?;
    }
    let _ = sqlx::query("PRAGMA optimize").execute(&db).await;
    sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)")
        .execute(&db)
        .await
        .map_err(|e| error(format!("WAL 检查点失败：{e}")))?;

    let bytes_after = tauri::async_runtime::spawn_blocking(move || database_bytes(&directory))
        .await
        .map_err(|e| error(format!("统计数据库大小失败：{e}")))?;
    let report = MaintainReport {
        bytes_before,
        bytes_after,
        freed_bytes: bytes_before.saturating_sub(bytes_after),
        freelist_before,
        integrity_ok,
        duration_ms: started.elapsed().as_millis() as u64,
    };
    crate::logging::record(
        "INFO",
        "maintenance",
        &format!(
            "数据库整理完成 freed={} integrity={}",
            report.freed_bytes, report.integrity_ok
        ),
    );
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn freed_bytes_never_underflows() {
        // A VACUUM can grow the file when the schema gained pages; the UI shows a
        // "释放 0 B" instead of a wrapped u64.
        let report = MaintainReport {
            bytes_before: 100,
            bytes_after: 250,
            freed_bytes: 100u64.saturating_sub(250),
            freelist_before: 4,
            integrity_ok: true,
            duration_ms: 1,
        };
        assert_eq!(report.freed_bytes, 0);
    }

    #[tokio::test]
    async fn count_reports_minus_one_for_a_missing_table() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        assert_eq!(count(&pool, "SELECT COUNT(*) FROM nope").await, -1);
        pool.close().await;
    }
}
