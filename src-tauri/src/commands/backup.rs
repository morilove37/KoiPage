//! Versioned complete backup archive and restart-time restore.

use super::{
    error::{CmdError, CmdResult},
    games::pool,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::{
    SqlitePool,
    sqlite::{SqliteConnectOptions, SqlitePoolOptions},
};
use std::{
    collections::HashSet,
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager};

mod archive;
pub(crate) use archive::create_archive;
use archive::*;
mod preview;
use preview::*;
mod restore;
pub use restore::apply_pending;
use restore::*;

const MAGIC: &[u8] = b"KOIPAGE-BACKUP-1\n";
const MAX_ARCHIVE: u64 = 1024 * 1024 * 1024;
const MAX_IMAGE: u64 = 32 * 1024 * 1024;
const STAGE: &str = ".koipage-restore";
fn error(e: impl std::fmt::Display) -> CmdError {
    CmdError(format!("完整备份：{e}"))
}
fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
fn safe_entry(path: &str) -> bool {
    !path.is_empty()
        && !path.contains(['\\', ':'])
        && path
            .split('/')
            .all(|p| !p.is_empty() && p != "." && p != "..")
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Entry {
    path: String,
    source: Option<String>,
    size: u64,
    sha256: String,
}
#[derive(Serialize, Deserialize)]
struct Ready {
    database_sha256: String,
    rollback_sha256: String,
    assets: Vec<(PathBuf, String)>,
    #[serde(default)]
    save_assets: Vec<(PathBuf, String)>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Manifest {
    format_version: u32,
    app_version: String,
    schema_version: i64,
    created_at: String,
    pub games: i64,
    pub sessions: i64,
    pub assets: usize,
    #[serde(default, skip_serializing_if = "is_zero_usize")]
    pub skipped_images: usize,
    #[serde(default, skip_serializing_if = "is_false")]
    pub includes_save_snapshots: bool,
    #[serde(default, skip_serializing_if = "is_zero_usize")]
    pub save_snapshots: usize,
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub save_bytes: u64,
    entries: Vec<Entry>,
    #[serde(default)]
    pub archive_sha256: String,
}
fn is_false(value: &bool) -> bool { !value }
fn is_zero_usize(value: &usize) -> bool { *value == 0 }
fn is_zero_u64(value: &u64) -> bool { *value == 0 }
impl Manifest {
    fn empty() -> Self {
        Self {
            format_version: 1,
            app_version: env!("CARGO_PKG_VERSION").into(),
            schema_version: 0,
            created_at: super::util::now_iso8601(),
            games: 0,
            sessions: 0,
            assets: 0,
            skipped_images: 0,
            includes_save_snapshots: false,
            save_snapshots: 0,
            save_bytes: 0,
            entries: vec![],
            archive_sha256: String::new(),
        }
    }
}
fn validate_image(bytes: &[u8]) -> CmdResult<()> {
    let mut reader = image::ImageReader::new(std::io::Cursor::new(bytes))
        .with_guessed_format()
        .map_err(error)?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(16384);
    limits.max_image_height = Some(16384);
    limits.max_alloc = Some(256 * 1024 * 1024);
    reader.limits(limits);
    reader.decode().map_err(error)?;
    Ok(())
}
fn read_limited(path: &Path, limit: u64) -> CmdResult<Vec<u8>> {
    let f = fs::File::open(path).map_err(error)?;
    let mut b = vec![];
    f.take(limit + 1).read_to_end(&mut b).map_err(error)?;
    if b.len() as u64 > limit {
        return Err(error("文件超过大小限制"));
    }
    Ok(b)
}
fn write_sync(path: &Path, bytes: &[u8]) -> CmdResult<()> {
    let mut f = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(error)?;
    f.write_all(bytes).map_err(error)?;
    f.sync_all().map_err(error)
}
struct TempDir(PathBuf);
impl TempDir {
    fn new(root: &Path) -> CmdResult<Self> {
        fs::create_dir_all(root).map_err(error)?;
        let p = root.join(format!(
            ".backup-{}-{}",
            std::process::id(),
            time::OffsetDateTime::now_utc().unix_timestamp_nanos()
        ));
        fs::create_dir(&p).map_err(error)?;
        Ok(Self(p))
    }
}
impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
async fn open_db(path: &Path) -> CmdResult<SqlitePool> {
    Ok(SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(
            SqliteConnectOptions::new()
                .filename(path)
                .read_only(false)
                .create_if_missing(false)
                .pragma("trusted_schema", "OFF"),
        )
        .await?)
}
async fn schema(db: &SqlitePool) -> CmdResult<i64> {
    let exists: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM sqlite_master WHERE name='_sqlx_migrations'")
            .fetch_one(db)
            .await?;
    if exists == 0 {
        return Ok(0);
    }
    Ok(
        sqlx::query_scalar("SELECT COALESCE(MAX(version),0) FROM _sqlx_migrations WHERE success=1")
            .fetch_one(db)
            .await?,
    )
}
async fn references(db: &SqlitePool) -> CmdResult<Vec<String>> {
    let mut paths: Vec<Option<String>> = sqlx::query_scalar("SELECT cover_path FROM games")
        .fetch_all(db)
        .await?;
    let exists: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM sqlite_master WHERE name='birthday_characters'")
            .fetch_one(db)
            .await?;
    if exists > 0 {
        paths.extend(sqlx::query_scalar::<_,Option<String>>("SELECT avatar_path FROM birthday_characters UNION SELECT override_avatar FROM birthday_characters").fetch_all(db).await?);
    }
    paths.extend(
        sqlx::query_scalar::<_, Option<String>>(
            "SELECT value FROM settings WHERE key='background_image_path'",
        )
        .fetch_all(db)
        .await?,
    );
    let custom: Vec<String> =
        sqlx::query_scalar("SELECT value FROM settings WHERE key GLOB 'game_cover:*' OR key GLOB 'society_logo:*'")
            .fetch_all(db)
            .await?;
    for value in custom {
        if let Ok(value) = serde_json::from_str::<serde_json::Value>(&value) {
            if let Some(path) = value
                .get("customPath").or_else(|| value.get("path"))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|v| !v.is_empty())
            {
                paths.push(Some(path.into()));
            }
        }
    }
    let mut set = HashSet::new();
    Ok(paths
        .into_iter()
        .flatten()
        .filter(|s| !s.trim().is_empty() && set.insert(s.clone()))
        .collect())
}
fn ensure_idle(app: &AppHandle) -> CmdResult<()> {
    if !app
        .state::<crate::launcher::RunningGames>()
        .0
        .lock()
        .map_err(error)?
        .is_empty()
    {
        return Err(error("请先结束所有正在运行的游戏"));
    }
    Ok(())
}
#[tauri::command]
pub async fn backup_create(app: AppHandle, path: String, include_save_snapshots: Option<bool>) -> CmdResult<Manifest> {
    let running = app.state::<crate::launcher::RunningGames>();
    let _guard = running.1.lock().await;
    ensure_idle(&app)?;
    let root = if include_save_snapshots.unwrap_or(false) { Some(super::save_backups::storage_root(&app).await?) } else { None };
    create_archive_with_saves(
        &pool(&app).await?,
        Path::new(&path),
        &super::data_storage::database_directory(&app)?,
        root.as_deref(),
    )
    .await
}
#[tauri::command]
pub async fn backup_preview(app: AppHandle, path: String) -> CmdResult<Manifest> {
    Ok(inspect(Path::new(&path), &super::data_storage::database_directory(&app)?)
        .await?
        .0)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupEstimate {
    games: i64,
    sessions: i64,
    assets: usize,
    skipped_images: usize,
    save_snapshots: usize,
    save_bytes: u64,
    estimated_bytes: u64,
}

#[tauri::command]
pub async fn backup_estimate(app: AppHandle, include_save_snapshots: bool) -> CmdResult<BackupEstimate> {
    let running = app.state::<crate::launcher::RunningGames>();
    let _guard = running.1.lock().await;
    ensure_idle(&app)?;
    let db = pool(&app).await?;
    let paths = references(&db).await?;
    for path in &paths {
        if path.starts_with("http:") || path.starts_with("https:") {
            return Err(error("存在尚未保存在本地的图片，请先重新匹配封面"));
        }
    }
    let path_count = paths.len();
    let (asset_bytes, skipped_images) = tauri::async_runtime::spawn_blocking(move || -> CmdResult<(u64, usize)> {
        let mut asset_bytes = 0u64;
        let mut skipped_images = 0usize;
        for path in &paths {
            match fs::metadata(path) {
                Ok(meta) => {
                    let len = meta.len();
                    if len > MAX_IMAGE {
                        return Err(error("图片超过大小限制"));
                    }
                    asset_bytes += len;
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => skipped_images += 1,
                Err(e) => return Err(error(e)),
            }
            if asset_bytes > MAX_ARCHIVE {
                return Err(error("图片总量超过 1 GB 限制"));
            }
        }
        Ok((asset_bytes, skipped_images))
    })
    .await
    .map_err(|e| error(format!("估算图片体积线程异常：{e}")))??;
    let ids: Vec<i64> = sqlx::query_scalar("SELECT id FROM games").fetch_all(&db).await?;
    let game_count = ids.len() as i64;
    let (save_snapshots, save_file_count, save_bytes) = if include_save_snapshots {
        let save_root = super::save_backups::storage_root(&app).await?;
        let remaining = MAX_ARCHIVE.saturating_sub(asset_bytes);
        tauri::async_runtime::spawn_blocking(move || {
            super::save_backups::transfer_files_estimate(&save_root, &ids, remaining)
        })
        .await
        .map_err(|e| error(format!("估算存档体积线程异常：{e}")))??
    } else {
        (0, 0, 0)
    };
    let pages: i64 = sqlx::query_scalar("PRAGMA page_count").fetch_one(&db).await?;
    let size: i64 = sqlx::query_scalar("PRAGMA page_size").fetch_one(&db).await?;
    let estimated_bytes = (pages * size) as u64
        + asset_bytes
        + save_bytes
        + 4096
        + (save_file_count + path_count) as u64 * 512;
    if estimated_bytes > MAX_ARCHIVE {
        return Err(error("预计迁移包超过 1 GB 限制，请减少存档快照后重试"));
    }
    Ok(BackupEstimate {
        games: game_count,
        sessions: sqlx::query_scalar("SELECT COUNT(*) FROM play_sessions").fetch_one(&db).await?,
        assets: path_count - skipped_images,
        skipped_images,
        save_snapshots,
        save_bytes,
        estimated_bytes,
    })
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestorePrepared {
    safety_backup: String,
    restart_required: bool,
}
#[tauri::command]
pub async fn backup_restore_prepare(
    app: AppHandle,
    path: String,
    confirmed: bool,
    expected_sha256: String,
) -> CmdResult<RestorePrepared> {
    if !confirmed {
        return Err(error("恢复前必须明确确认"));
    }
    let running = app.state::<crate::launcher::RunningGames>();
    let _guard = running.1.lock().await;
    ensure_idle(&app)?;
    let config = super::data_storage::database_directory(&app)?;
    let stage = config.join(STAGE);
    if stage.exists() {
        return Err(error("已有待恢复数据，请先完全退出并重新打开恋页"));
    }
    let config_for_unpack = config.clone();
    let path_owned = PathBuf::from(&path);
    let (m, p, validation, check) = tauri::async_runtime::spawn_blocking(move || -> CmdResult<_> {
        let bytes = read_limited(&path_owned, MAX_ARCHIVE)?;
        if hash(&bytes) != expected_sha256 {
            return Err(error("备份文件在预览后已改变，请重新预览"));
        }
        let (m, p) = unpack(&bytes)?;
        let validation = TempDir::new(&config_for_unpack)?;
        let check = validation.0.join("check.sqlite");
        write_sync(&check, &p[0])?;
        Ok((m, p, validation, check))
    })
    .await
    .map_err(|e| error(format!("读取备份文件线程异常：{e}")))??;
    validate_database(&check, &m).await?;
    validate_saves(&m, &p, &validation.0, &check).await?;
    let safety = config.join(format!(
        "before-restore-{}.koibak",
        time::OffsetDateTime::now_utc().unix_timestamp_nanos()
    ));
    let (_, current_db) = create_archive_returning_db(&pool(&app).await?, &safety, &config).await?;
    stage_restore(
        &config,
        &super::resource_storage::root(&app)?.join("restored-assets"),
        &m,
        &p,
        &current_db,
    )
    .await?;
    crate::friends::stop(&app,true).await;
    Ok(RestorePrepared {
        safety_backup: safety.to_string_lossy().into(),
        restart_required: true,
    })
}
pub fn restore_plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new("backup-restore")
        .setup(|app, _| {
            let config=super::data_storage::database_directory(&app)?;
            let had_pending=config.join(STAGE).join("ready").is_file();
            if let Err(failure)=apply_pending(&config) {
                recover_failed_restore(&config)?;
                crate::app_warn!("[backup-restore] Restore failed; original data retained: {failure}");
                let notice=config.join("restore-failure.txt");
                let _=fs::write(notice,format!("恢复失败，已自动保留原有数据：{failure}\n安全备份及失败暂存文件保留在应用配置目录。"));
            } else if had_pending {
                let _=fs::remove_file(config.join("restore-failure.txt"));
            }
            Ok(())
        })
        .build()
}
#[tauri::command]
pub fn backup_restore_notice(app: AppHandle) -> CmdResult<Option<String>> {
    let path = super::data_storage::database_directory(&app)?.join("restore-failure.txt");
    if !path.is_file() {
        return Ok(None);
    }
    Ok(Some(
        String::from_utf8_lossy(&read_limited(&path, 64 * 1024)?).into_owned(),
    ))
}

#[cfg(test)]
mod tests;
