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
fn pack(manifest: &Manifest, payloads: &[Vec<u8>]) -> CmdResult<Vec<u8>> {
    let mut manifest = manifest.clone();
    if manifest.entries.is_empty() {
        manifest.entries = payloads
            .iter()
            .enumerate()
            .map(|(i, b)| Entry {
                path: if i == 0 {
                    "database.sqlite".into()
                } else {
                    format!("assets/{i}.img")
                },
                source: None,
                size: b.len() as u64,
                sha256: hash(b),
            })
            .collect();
    }
    let json = serde_json::to_vec(&manifest).map_err(error)?;
    if json.len() > 16 * 1024 * 1024 || manifest.entries.len() > 100_000 {
        return Err(error("备份文件或清单条目过多"));
    }
    let mut out = MAGIC.to_vec();
    out.extend_from_slice(&(json.len() as u64).to_le_bytes());
    out.extend_from_slice(&json);
    for p in payloads {
        out.extend_from_slice(p);
    }
    if out.len() as u64 > MAX_ARCHIVE {
        return Err(error("备份超过 1 GB 限制"));
    }
    Ok(out)
}
fn unpack(bytes: &[u8]) -> CmdResult<(Manifest, Vec<Vec<u8>>)> {
    let start = MAGIC.len() + 8;
    if bytes.len() < start || bytes.len() as u64 > MAX_ARCHIVE || !bytes.starts_with(MAGIC) {
        return Err(error("文件格式无效"));
    }
    let n = u64::from_le_bytes(bytes[MAGIC.len()..start].try_into().map_err(error)?) as usize;
    if n > 16 * 1024 * 1024 || n > bytes.len() - start {
        return Err(error("清单长度无效"));
    }
    let manifest: Manifest = serde_json::from_slice(&bytes[start..start + n]).map_err(error)?;
    if ![1, 2].contains(&manifest.format_version)
        || manifest.schema_version
            > super::migrations()
                .iter()
                .map(|m| m.version)
                .max()
                .unwrap_or(0)
    {
        return Err(error("该备份由更新版本创建，请升级恋页后恢复"));
    }
    if manifest.entries.is_empty()
        || manifest.entries.len() > 100_000
        || manifest.entries[0].path != "database.sqlite"
        || manifest.assets != manifest.entries.iter().skip(1).filter(|e| e.path.starts_with("assets/")).count()
        || (manifest.format_version == 1 && (manifest.includes_save_snapshots || manifest.save_snapshots != 0 || manifest.save_bytes != 0))
        || (manifest.includes_save_snapshots && manifest.format_version != 2)
    {
        return Err(error("清单计数无效"));
    }
    let mut seen = HashSet::new();
    let mut sources = HashSet::new();
    let mut offset = start + n;
    let mut payloads = vec![];
    for (i, entry) in manifest.entries.iter().enumerate() {
        let save_entry = entry.path.starts_with("saves/");
        if !safe_entry(&entry.path)
            || !seen.insert(entry.path.to_lowercase())
            || (i > 0 && if save_entry {
                !manifest.includes_save_snapshots || entry.source.is_some() || !super::save_backups::valid_transfer_path(&entry.path)
            } else {
                !entry.path.starts_with("assets/") || entry.source.as_ref().is_none_or(|s| s.is_empty() || !sources.insert(s))
            })
        { return Err(error("清单包含不安全或重复路径")); }
        let len = usize::try_from(entry.size).map_err(error)?;
        if len > bytes.len() - offset || (i > 0 && !save_entry && entry.size > MAX_IMAGE) {
            return Err(error("文件长度无效"));
        }
        let payload = &bytes[offset..offset + len];
        if hash(payload) != entry.sha256 {
            return Err(error(format!("校验失败：{}", entry.path)));
        }
        if i > 0 && !save_entry {
            validate_image(payload)?;
        }
        payloads.push(payload.to_vec());
        offset += len;
    }
    if offset != bytes.len() {
        return Err(error("归档包含额外数据"));
    }
    let save_bytes: u64 = manifest.entries.iter().filter(|e| e.path.starts_with("saves/")).map(|e| e.size).sum();
    if save_bytes != manifest.save_bytes { return Err(error("存档快照体积与清单不符")); }
    Ok((manifest, payloads))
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
/// Database-only archive, shared with the scheduled auto-backup.
pub(crate) async fn create_archive(db: &SqlitePool, dest: &Path, temp_root: &Path) -> CmdResult<Manifest> {
    create_archive_with_saves(db, dest, temp_root, None).await
}
/// Only a missing file is optional. Permission errors and damaged images still
/// fail loudly so a backup never hides an unrelated disk problem.
fn read_optional_image(path: &Path) -> CmdResult<Option<Vec<u8>>> {
    let file = match fs::File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(error(e)),
    };
    let mut bytes = Vec::new();
    file.take(MAX_IMAGE + 1).read_to_end(&mut bytes).map_err(error)?;
    if bytes.len() as u64 > MAX_IMAGE { return Err(error("图片超过大小限制")); }
    validate_image(&bytes)?;
    Ok(Some(bytes))
}
/// Clear unavailable references in the export snapshot, never the live DB.
async fn clear_missing_image(db: &SqlitePool, source: &str) -> CmdResult<()> {
    sqlx::query("UPDATE games SET cover_path=NULL WHERE cover_path=?").bind(source).execute(db).await?;
    let birthdays: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sqlite_master WHERE name='birthday_characters'").fetch_one(db).await?;
    if birthdays > 0 {
        sqlx::query("UPDATE birthday_characters SET avatar_path=NULL WHERE avatar_path=?").bind(source).execute(db).await?;
        sqlx::query("UPDATE birthday_characters SET override_avatar=NULL WHERE override_avatar=?").bind(source).execute(db).await?;
    }
    sqlx::query("UPDATE settings SET value=NULL WHERE key='background_image_path' AND value=?").bind(source).execute(db).await?;
    let prefs: Vec<(String, String)> = sqlx::query_as("SELECT key,value FROM settings WHERE (key GLOB 'game_cover:*' OR key GLOB 'society_logo:*') AND value IS NOT NULL").fetch_all(db).await?;
    for (key, raw) in prefs {
        if let Ok(mut value) = serde_json::from_str::<serde_json::Value>(&raw) {
            let mut changed = false;
            for field in ["customPath", "path"] {
                if value.get(field).and_then(|v| v.as_str()).map(str::trim) == Some(source) {
                    value[field] = serde_json::Value::Null; changed = true;
                }
            }
            if value.get("crop").and_then(|v| v.get("path")).and_then(|v| v.as_str()) == Some(source) {
                value["crop"] = serde_json::Value::Null; changed = true;
            }
            if changed { sqlx::query("UPDATE settings SET value=? WHERE key=?").bind(value.to_string()).bind(key).execute(db).await?; }
        }
    }
    Ok(())
}
async fn create_archive_with_saves(db: &SqlitePool, dest: &Path, temp_root: &Path, save_root: Option<&Path>) -> CmdResult<Manifest> {
    let tmp = TempDir::new(temp_root)?;
    let snapshot = tmp.0.join("database.sqlite");
    sqlx::query("VACUUM INTO ?")
        .bind(snapshot.to_string_lossy().as_ref())
        .execute(db)
        .await?;
    let snap = open_db(&snapshot).await?;
    let result = async {
        let mut m = Manifest::empty();
        m.schema_version = schema(&snap).await?;
        m.games = sqlx::query_scalar("SELECT COUNT(*) FROM games")
            .fetch_one(&snap)
            .await?;
        m.sessions = sqlx::query_scalar("SELECT COUNT(*) FROM play_sessions")
            .fetch_one(&snap)
            .await?;
        let paths = references(&snap).await?;
        let mut images = Vec::new();
        let mut image_bytes = 0u64;
        for source in paths {
            if source.starts_with("http:") || source.starts_with("https:") {
                return Err(error(format!("图片尚未保存在本地：{source}，请先重新匹配封面")));
            }
            match read_optional_image(Path::new(&source))? {
                Some(bytes) => {
                    image_bytes += bytes.len() as u64;
                    if image_bytes + fs::metadata(&snapshot).map_err(error)?.len() > MAX_ARCHIVE { return Err(error("备份超过 1 GB 限制")); }
                    images.push((source, bytes));
                },
                None => { clear_missing_image(&snap, &source).await?; m.skipped_images += 1; }
            }
        }
        // Checkpoint snapshot edits before reading the database payload.
        sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)").execute(&snap).await?;
        let mut payloads = vec![read_limited(&snapshot, MAX_ARCHIVE)?];
        m.entries.push(Entry {
            path: "database.sqlite".into(),
            source: None,
            size: payloads[0].len() as u64,
            sha256: hash(&payloads[0]),
        });
        let mut total = payloads[0].len() as u64;
        for (source, b) in images {
            total += b.len() as u64;
            if total > MAX_ARCHIVE {
                return Err(error("备份超过 1 GB 限制"));
            }
            let extension = image::guess_format(&b).map_err(error)?.extensions_str()[0];
            m.entries.push(Entry {
                path: format!("assets/{}.{extension}", m.entries.len()),
                source: Some(source),
                size: b.len() as u64,
                sha256: hash(&b),
            });
            payloads.push(b);
        }
        m.assets = payloads.len() - 1;
        if let Some(root) = save_root {
            m.format_version = 2;
            m.includes_save_snapshots = true;
            let ids: Vec<i64> = sqlx::query_scalar("SELECT id FROM games").fetch_all(&snap).await?;
            let (count, files) = super::save_backups::transfer_files(root, &ids, MAX_ARCHIVE.saturating_sub(total))?;
            m.save_snapshots = count;
            for (path, bytes) in files {
                m.save_bytes += bytes.len() as u64;
                m.entries.push(Entry { path, source: None, size: bytes.len() as u64, sha256: hash(&bytes) });
                payloads.push(bytes);
            }
        }
        let bytes = pack(&m, &payloads)?;
        let output = tmp.0.join("archive.partial");
        write_sync(&output, &bytes)?;
        // Refuse overwriting an existing export, including a database path.
        let mut destination = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(dest)
            .map_err(error)?;
        if let Err(e) = destination
            .write_all(&bytes)
            .and_then(|_| destination.sync_all())
        {
            drop(destination);
            let _ = fs::remove_file(dest);
            return Err(error(e));
        }
        Ok(m)
    }
    .await;
    snap.close().await;
    result
}
async fn validate_database(path: &Path, m: &Manifest) -> CmdResult<()> {
    let db = open_db(path).await?;
    let result = async {
        let unsafe_schema: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_master WHERE type IN ('trigger','view')",
        )
        .fetch_one(&db)
        .await?;
        if unsafe_schema > 0 {
            return Err(error("备份包含不受支持的数据库触发器或视图"));
        }
        for name in [
            "games",
            "tags",
            "game_tags",
            "play_sessions",
            "settings",
            "scan_roots",
        ] {
            let count: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?",
            )
            .bind(name)
            .fetch_one(&db)
            .await?;
            if count != 1 {
                return Err(error(format!("备份缺少必要数据表：{name}")));
            }
        }
        if m.schema_version > 0 {
            let applied: Vec<(i64, Vec<u8>, bool)> = sqlx::query_as(
                "SELECT version,checksum,success FROM _sqlx_migrations ORDER BY version",
            )
            .fetch_all(&db)
            .await?;
            for (version, checksum, success) in applied {
                let migration = super::migrations()
                    .into_iter()
                    .find(|x| x.version == version)
                    .ok_or_else(|| error("未知数据库迁移"))?;
                if !success
                    || (checksum.as_slice() != sha2::Sha384::digest(migration.sql.as_bytes()).as_slice()
                        && !(version == 8 && super::media_sql_for_checksum(&checksum).is_some()))
                {
                    return Err(error("数据库迁移校验失败"));
                }
            }
        }
        let integrity: String = sqlx::query_scalar("PRAGMA integrity_check")
            .fetch_one(&db)
            .await?;
        if integrity != "ok" {
            return Err(error("数据库完整性检查失败"));
        }
        if !sqlx::query("PRAGMA foreign_key_check")
            .fetch_all(&db)
            .await?
            .is_empty()
        {
            return Err(error("数据库外键检查失败"));
        }
        let games: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM games")
            .fetch_one(&db)
            .await?;
        let sessions: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM play_sessions")
            .fetch_one(&db)
            .await?;
        if games != m.games || sessions != m.sessions || schema(&db).await? != m.schema_version {
            return Err(error("数据库版本或计数与清单不符"));
        }
        let expected: HashSet<String> = m.entries.iter().filter_map(|e| e.source.clone()).collect();
        if references(&db).await?.into_iter().collect::<HashSet<_>>() != expected {
            return Err(error("数据库引用的图片与清单不符"));
        }
        Ok(())
    }
    .await;
    db.close().await;
    result
}
async fn inspect(path: &Path, temp_root: &Path) -> CmdResult<(Manifest, Vec<Vec<u8>>)> {
    let bytes = read_limited(path, MAX_ARCHIVE)?;
    let (mut m, p) = unpack(&bytes)?;
    m.archive_sha256 = hash(&bytes);
    let tmp = TempDir::new(temp_root)?;
    let db = tmp.0.join("check.sqlite");
    write_sync(&db, &p[0])?;
    validate_database(&db, &m).await?;
    validate_saves(&m, &p, &tmp.0, &db).await?;
    Ok((m, p))
}
/// Validate binary snapshot manifests, ownership and exact file counts before publication.
async fn validate_saves(m: &Manifest, payloads: &[Vec<u8>], temp: &Path, database: &Path) -> CmdResult<()> {
    if !m.includes_save_snapshots { return Ok(()); }
    let root = temp.join("validate-saves");
    fs::create_dir_all(&root).map_err(error)?;
    let db = open_db(database).await?;
    let ids = sqlx::query_scalar::<_, i64>("SELECT id FROM games").fetch_all(&db).await;
    db.close().await;
    let ids: HashSet<_> = ids?.into_iter().map(|id| id.to_string()).collect();
    let mut groups = std::collections::HashMap::<PathBuf, usize>::new();
    for (i, entry) in m.entries.iter().enumerate().filter(|(_,e)| e.path.starts_with("saves/")) {
        let parts: Vec<_> = entry.path.split('/').collect();
        if !super::save_backups::valid_transfer_path(&entry.path) || !ids.contains(parts[1]) { return Err(error("存档快照不属于备份中的游戏")); }
        let dir = root.join(parts[1]).join(parts[2]);
        *groups.entry(dir).or_default() += 1;
        let dest = root.join(entry.path.strip_prefix("saves/").ok_or_else(|| error("存档路径无效"))?);
        fs::create_dir_all(dest.parent().ok_or_else(|| error("存档路径无效"))?).map_err(error)?;
        write_sync(&dest, &payloads[i])?;
    }
    if groups.len() != m.save_snapshots { return Err(error("存档快照数量与清单不符")); }
    for (dir, count) in groups {
        if super::save_backups::validate_snapshot(&dir)? != count { return Err(error("存档快照含有多余文件")); }
    }
    Ok(())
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
    let mut asset_bytes = 0u64;
    let mut skipped_images = 0usize;
    for path in &paths {
        if path.starts_with("http:") || path.starts_with("https:") { return Err(error("存在尚未保存在本地的图片，请先重新匹配封面")); }
        match read_optional_image(Path::new(path))? {
            Some(bytes) => asset_bytes += bytes.len() as u64,
            None => skipped_images += 1,
        }
        if asset_bytes > MAX_ARCHIVE { return Err(error("图片总量超过 1 GB 限制")); }
    }
    let ids: Vec<i64> = sqlx::query_scalar("SELECT id FROM games").fetch_all(&db).await?;
    let (save_snapshots, files) = if include_save_snapshots {
        super::save_backups::transfer_files(&super::save_backups::storage_root(&app).await?, &ids, MAX_ARCHIVE.saturating_sub(asset_bytes))?
    } else { (0, vec![]) };
    let save_bytes: u64 = files.iter().map(|(_,b)| b.len() as u64).sum();
    let pages: i64 = sqlx::query_scalar("PRAGMA page_count").fetch_one(&db).await?;
    let size: i64 = sqlx::query_scalar("PRAGMA page_size").fetch_one(&db).await?;
    let estimated_bytes = (pages * size) as u64 + asset_bytes + save_bytes + 4096 + (files.len() + paths.len()) as u64 * 512;
    if estimated_bytes > MAX_ARCHIVE { return Err(error("预计迁移包超过 1 GB 限制，请减少存档快照后重试")); }
    Ok(BackupEstimate { games: ids.len() as i64, sessions: sqlx::query_scalar("SELECT COUNT(*) FROM play_sessions").fetch_one(&db).await?, assets: paths.len() - skipped_images, skipped_images, save_snapshots, save_bytes, estimated_bytes })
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
    let bytes = read_limited(Path::new(&path), MAX_ARCHIVE)?;
    if hash(&bytes) != expected_sha256 {
        return Err(error("备份文件在预览后已改变，请重新预览"));
    }
    let (m, p) = unpack(&bytes)?;
    let validation = TempDir::new(&config)?;
    let check = validation.0.join("check.sqlite");
    write_sync(&check, &p[0])?;
    validate_database(&check, &m).await?;
    validate_saves(&m, &p, &validation.0, &check).await?;
    let safety = config.join(format!(
        "before-restore-{}.koibak",
        time::OffsetDateTime::now_utc().unix_timestamp_nanos()
    ));
    create_archive(&pool(&app).await?, &safety, &config).await?;
    let (_, current) = unpack(&read_limited(&safety, MAX_ARCHIVE)?)?;
    stage_restore(
        &config,
        &super::resource_storage::root(&app)?.join("restored-assets"),
        &m,
        &p,
        &current[0],
    )
    .await?;
    crate::friends::stop(&app,true).await;
    Ok(RestorePrepared {
        safety_backup: safety.to_string_lossy().into(),
        restart_required: true,
    })
}
async fn stage_restore(
    config: &Path,
    asset_base: &Path,
    m: &Manifest,
    p: &[Vec<u8>],
    rollback: &[u8],
) -> CmdResult<()> {
    let stage = config.join(STAGE);
    if stage.exists() {
        return Err(error("已有待恢复数据"));
    }
    let tmp = TempDir::new(config)?;
    let next = tmp.0.join("database.next");
    write_sync(&next, &p[0])?;
    write_sync(&tmp.0.join("rollback.sqlite"), rollback)?;
    let asset_root = asset_base.join(
        time::OffsetDateTime::now_utc()
            .unix_timestamp_nanos()
            .to_string(),
    );
    fs::create_dir_all(&asset_root).map_err(error)?;
    let db = open_db(&next).await?;
    let mut staged_assets = vec![];
    let mut staged_saves = vec![];
    let result = async {
        let mut tx = db.begin().await?;
        // The backup's resource preference may refer to another computer. Keep
        // this installation's selected destination for the restored database.
        sqlx::query("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
            .bind(super::resource_storage::ROOT_KEY)
            .bind(asset_base.parent().ok_or_else(||error("资源目录无效"))?.to_string_lossy().as_ref())
            .execute(&mut *tx).await?;
        // A restored database must never silently resume remote account writes.
        sqlx::query("UPDATE settings SET value=json_set(value,'$.enabled',json('false'),'$.shareGame',json('false'),'$.shareLibrary',json('false'),'$.shareHistory',json('false')) WHERE key='friends_config' AND json_valid(value)")
            .execute(&mut *tx).await?;
        // The cached account snapshot belongs to the login being replaced; a
        // restored database must not resurrect it.
        sqlx::query("DELETE FROM settings WHERE key IN ('friends_account','friends_delete_receipt')")
            .execute(&mut *tx).await?;
        let sync_config: Option<String> = sqlx::query_scalar::<_,Option<String>>("SELECT value FROM settings WHERE key='bangumi_sync_config'")
            .fetch_optional(&mut *tx).await?.flatten();
        if let Some(config) = sync_config.and_then(|s|serde_json::from_str::<serde_json::Value>(&s).ok()).filter(|v|v.is_object()) {
            let mut config=config;config["enabled"]=serde_json::Value::Bool(false);
            config["lastError"]=serde_json::Value::String("备份已恢复，请确认账号和收藏后重新开启 Bangumi 自动同步".into());
            sqlx::query("UPDATE settings SET value=? WHERE key='bangumi_sync_config'").bind(config.to_string()).execute(&mut *tx).await?;
        }
        // v1 contains no snapshots. Retain only an existing root owned by this
        // installation, so ordinary/safety restores after a migration keep access.
        let previous: Option<String> = sqlx::query_scalar::<_, Option<String>>("SELECT value FROM settings WHERE key='save_backup_storage_root'")
            .fetch_optional(&mut *tx).await?.flatten();
        let local_previous = previous.as_ref().is_some_and(|root|
            super::save_backups::verified_storage_root(Path::new(root), asset_base).is_ok());
        if m.includes_save_snapshots || !local_previous {
            sqlx::query("DELETE FROM settings WHERE key='save_backup_storage_root'").execute(&mut *tx).await?;
        }
        if m.includes_save_snapshots {
            let saves = asset_root.join("saves");
            fs::create_dir_all(&saves).map_err(error)?;
            sqlx::query("INSERT INTO settings(key,value) VALUES('save_backup_storage_root',?)")
                .bind(saves.to_string_lossy().as_ref()).execute(&mut *tx).await?;
        }
        for (i, entry) in m.entries.iter().enumerate().skip(1) {
            if entry.path.starts_with("saves/") {
                let dest = asset_root.join(&entry.path);
                fs::create_dir_all(dest.parent().ok_or_else(|| error("存档路径无效"))?).map_err(error)?;
                write_sync(&dest, &p[i])?;
                staged_saves.push((dest, entry.sha256.clone()));
                continue;
            }
            let dest = asset_root.join(
                Path::new(&entry.path)
                    .file_name()
                    .ok_or_else(|| error("图片文件名无效"))?,
            );
            write_sync(&dest, &p[i])?;
            staged_assets.push((dest.clone(), entry.sha256.clone()));
            let source = entry.source.as_ref().ok_or_else(|| error("图片引用缺失"))?;
            let dest = dest.to_string_lossy();
            sqlx::query("UPDATE games SET cover_path=? WHERE cover_path=?")
                .bind(dest.as_ref())
                .bind(source)
                .execute(&mut *tx)
                .await?;
            let exists: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM sqlite_master WHERE name='birthday_characters'",
            )
            .fetch_one(&mut *tx)
            .await?;
            if exists > 0 {
                for column in ["avatar_path", "override_avatar"] {
                    sqlx::query(&format!(
                        "UPDATE birthday_characters SET {column}=? WHERE {column}=?"
                    ))
                    .bind(dest.as_ref())
                    .bind(source)
                    .execute(&mut *tx)
                    .await?;
                }
            }
            sqlx::query(
                "UPDATE settings SET value=? WHERE key='background_image_path' AND value=?",
            )
            .bind(dest.as_ref())
            .bind(source)
            .execute(&mut *tx)
            .await?;
            let prefs: Vec<(String, String)> =
                sqlx::query_as("SELECT key,value FROM settings WHERE key GLOB 'game_cover:*' OR key GLOB 'society_logo:*'")
                    .fetch_all(&mut *tx)
                    .await?;
            for (key, value) in prefs {
                if let Ok(mut value) = serde_json::from_str::<serde_json::Value>(&value) {
                    let mut changed = false;
                    if key.starts_with("society_logo:") && value.get("path").and_then(|v| v.as_str()) == Some(source.as_str()) {
                        value["path"] = serde_json::Value::String(dest.to_string());
                        changed = true;
                    }
                    if value
                        .get("customPath")
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        == Some(source.as_str())
                    {
                        value["customPath"] = serde_json::Value::String(dest.to_string());
                        changed = true;
                    }
                    // Crop coordinates belong to this image's identity. Restored
                    // images move together with their source/custom cover paths.
                    if value
                        .get("crop")
                        .and_then(|v| v.get("path"))
                        .and_then(|v| v.as_str())
                        == Some(source.as_str())
                    {
                        value["crop"]["path"] = serde_json::Value::String(dest.to_string());
                        changed = true;
                    }
                    if changed {
                        sqlx::query("UPDATE settings SET value=? WHERE key=?")
                            .bind(value.to_string())
                            .bind(key)
                            .execute(&mut *tx)
                            .await?;
                    }
                }
            }
        }
        tx.commit().await?;
        Ok::<_, CmdError>(())
    }
    .await;
    db.close().await;
    if let Err(e) = result {
        let _ = fs::remove_dir_all(&asset_root);
        return Err(e);
    }
    fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(&next)
        .map_err(error)?
        .sync_all()
        .map_err(error)?;
    let ready = Ready {
        database_sha256: hash(&read_limited(&next, MAX_ARCHIVE)?),
        rollback_sha256: hash(rollback),
        assets: staged_assets,
        save_assets: staged_saves,
    };
    write_sync(
        &tmp.0.join("ready"),
        &serde_json::to_vec(&ready).map_err(error)?,
    )?;
    publish_stage_directory(&tmp.0, &stage).map_err(error)?;
    Ok(())
}

/// Apply before the SQL plugin opens any connection. Persistent stage files make
/// each interrupted rename safe to retry; the old database is retained on disk.
fn publish_stage_directory(from: &Path, to: &Path) -> std::io::Result<()> {
    match fs::rename(from, to) {
        Ok(()) => return Ok(()),
        Err(e) if cfg!(windows) && e.raw_os_error() == Some(17) => {}
        Err(e) => return Err(e),
    }
    // Only backup-owned flat staging directories use this fallback. A copy is
    // not atomic: publish ready last, after every payload has been flushed.
    // Until ready exists, startup ignores and cleans an interrupted publication.
    fs::create_dir(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        if entry.file_name() == "ready" {
            continue;
        }
        if !entry.file_type()?.is_file() {
            return Err(std::io::Error::other(
                "backup stage must contain only regular files",
            ));
        }
        let dest = to.join(entry.file_name());
        fs::copy(entry.path(), &dest)?;
        fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(dest)?
            .sync_all()?;
    }
    let ready = fs::read(from.join("ready"))?;
    write_sync(&to.join("ready"), &ready).map_err(std::io::Error::other)?;
    // Disable replay in the old stage before cleanup. Once published, cleanup
    // failure is harmless; an unready fixed stage is removed on next startup.
    fs::remove_file(from.join("ready"))?;
    let _ = fs::remove_dir_all(from);
    Ok(())
}
pub fn apply_pending(config: &Path) -> CmdResult<()> {
    let stage = config.join(STAGE);
    if !stage.join("ready").is_file() {
        if stage.is_dir() {
            fs::remove_dir_all(&stage).map_err(error)?;
        }
        return Ok(());
    }
    let target = config.join("galgame.db");
    let next = stage.join("database.next");
    let old = stage.join("database.previous");
    let ready: Ready =
        serde_json::from_slice(&read_limited(&stage.join("ready"), 16 * 1024 * 1024)?)
            .map_err(error)?;
    let validated = (|| {
        if hash(&read_limited(&stage.join("rollback.sqlite"), MAX_ARCHIVE)?)
            != ready.rollback_sha256
        {
            return Err(error("回退快照校验失败"));
        }
        for (path, sha) in &ready.assets {
            let bytes = read_limited(path, MAX_IMAGE)?;
            if hash(&bytes) != *sha {
                return Err(error("待恢复图片校验失败"));
            }
            validate_image(&bytes)?;
        }
        for (path, sha) in &ready.save_assets {
            if hash(&read_limited(path, MAX_ARCHIVE)?) != *sha { return Err(error("待恢复存档快照校验失败")); }
        }
        if next.exists() && hash(&read_limited(&next, MAX_ARCHIVE)?) != ready.database_sha256 {
            return Err(error("待恢复数据库校验失败，原数据库未改变"));
        }
        if !next.exists()
            && target.is_file()
            && hash(&read_limited(&target, MAX_ARCHIVE)?) != ready.database_sha256
        {
            return Err(error("恢复后的数据库校验失败"));
        }
        Ok(())
    })();
    if let Err(e) = validated {
        if !target.exists()
            && hash(&read_limited(&stage.join("rollback.sqlite"), MAX_ARCHIVE)?)
                == ready.rollback_sha256
        {
            for suffix in ["-wal", "-shm"] {
                let p = config.join(format!("galgame.db{suffix}"));
                if p.exists() {
                    fs::remove_file(p).map_err(error)?;
                }
            }
            fs::copy(stage.join("rollback.sqlite"), &target).map_err(error)?;
        }
        return Err(e);
    }
    if next.exists() {
        if !old.exists() && target.exists() {
            crate::file_ops::rename(&target, &old).map_err(error)?;
        }
        for suffix in ["-wal", "-shm"] {
            let p = config.join(format!("galgame.db{suffix}"));
            if p.exists() {
                crate::file_ops::rename(p, stage.join(format!("database.previous{suffix}")))
                    .map_err(error)?;
            }
        }
        if let Err(e) = crate::file_ops::rename(&next, &target) {
            if !target.exists() {
                fs::copy(stage.join("rollback.sqlite"), &target).map_err(error)?;
            }
            return Err(error(e));
        }
    } else if !target.exists() {
        if stage.join("rollback.sqlite").is_file() {
            fs::copy(stage.join("rollback.sqlite"), &target).map_err(error)?;
        }
        return Err(error("恢复文件缺失，已保留原数据库"));
    }
    // Keep the previous DB for manual recovery, but stop replaying on startup.
    let completed = config.join(format!(
        "restore-completed-{}",
        time::OffsetDateTime::now_utc().unix_timestamp_nanos()
    ));
    publish_stage_directory(&stage, &completed).map_err(error)?;
    Ok(())
}
/// A failed pending restore must not trap the user in a startup error loop.
/// Retire it and retain the original DB, using the consistent rollback snapshot
/// whenever swapping had begun. Never rely on a raw DB missing its WAL.
fn recover_failed_restore(config: &Path) -> CmdResult<()> {
    let stage = config.join(STAGE);
    let target = config.join("galgame.db");
    if stage.join("database.previous").exists() || !target.is_file() {
        let ready: Ready =
            serde_json::from_slice(&read_limited(&stage.join("ready"), 16 * 1024 * 1024)?)
                .map_err(error)?;
        let bytes = read_limited(&stage.join("rollback.sqlite"), MAX_ARCHIVE)?;
        if hash(&bytes) != ready.rollback_sha256 {
            return Err(error("无法验证回退快照；已停止启动以保留现有数据"));
        }
        let replacement = stage.join("rollback.apply");
        if replacement.exists() {
            fs::remove_file(&replacement).map_err(error)?;
        }
        write_sync(&replacement, &bytes)?;
        if target.exists() {
            crate::file_ops::rename(
                &target,
                stage.join(format!(
                    "database.rejected-{}",
                    time::OffsetDateTime::now_utc().unix_timestamp_nanos()
                )),
            )
            .map_err(error)?;
        }
        for suffix in ["-wal", "-shm"] {
            let sidecar = config.join(format!("galgame.db{suffix}"));
            if sidecar.exists() {
                crate::file_ops::rename(sidecar, stage.join(format!("database.rejected{suffix}")))
                    .map_err(error)?;
            }
        }
        crate::file_ops::rename(replacement, &target).map_err(error)?;
    }
    if !target.is_file() {
        return Err(error("无法回退恢复：原数据库不可用"));
    }
    let failed = config.join(format!(
        "restore-failed-{}",
        time::OffsetDateTime::now_utc().unix_timestamp_nanos()
    ));
    publish_stage_directory(&stage, &failed).map_err(error)?;
    Ok(())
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
mod tests {
    use super::*;

    #[tokio::test]
    async fn restored_backup_never_resumes_bangumi_account_writes() {
        let tmp=TempDir::new(&test_root()).unwrap();let db=fixture(&tmp.0).await;
        sqlx::query("INSERT INTO settings(key,value) VALUES('bangumi_sync_config',?)")
            .bind(r#"{"enabled":true,"account":{"id":42,"username":"tester","nickname":"Test"},"privateNew":true}"#).execute(&db).await.unwrap();
        sqlx::query("INSERT INTO settings(key,value) VALUES('friends_config',?)").bind(r#"{"enabled":true,"shareGame":true,"hiddenGameIds":[1]}"#).execute(&db).await.unwrap();
        let archive=tmp.0.join("sync-enabled.koibak");create_archive(&db,&archive,&tmp.0).await.unwrap();
        let (m,p)=inspect(&archive,&tmp.0).await.unwrap();
        stage_restore(&tmp.0,&tmp.0.join("assets"),&m,&p,&p[0]).await.unwrap();db.close().await;apply_pending(&tmp.0).unwrap();
        let db=open_db(&tmp.0.join("galgame.db")).await.unwrap();
        let text:String=sqlx::query_scalar("SELECT value FROM settings WHERE key='bangumi_sync_config'").fetch_one(&db).await.unwrap();
        let value:serde_json::Value=serde_json::from_str(&text).unwrap();assert_eq!(value["enabled"],false);assert_eq!(value["account"]["id"],42);
        let social:String=sqlx::query_scalar("SELECT value FROM settings WHERE key='friends_config'").fetch_one(&db).await.unwrap();let social:serde_json::Value=serde_json::from_str(&social).unwrap();
        assert_eq!(social["enabled"],false);assert_eq!(social["shareGame"],false);assert_eq!(social["hiddenGameIds"],serde_json::json!([1]));
        db.close().await;
    }

    #[tokio::test]
    async fn migration_roundtrips_binary_snapshots_and_remaps_storage() {
        let tmp = TempDir::new(&test_root()).unwrap();
        let db = fixture(&tmp.0).await;
        let saves = tmp.0.join("source-snapshots");
        let source = tmp.0.join("actual-save");
        fs::create_dir_all(source.join("empty")).unwrap();
        fs::write(source.join("save.dat"), [0, 255, 7, 1]).unwrap();
        let snapshot = super::super::save_backups::create_snapshot(&source, &saves.join("7"), super::super::save_backups::BackupReason::Manual).unwrap();
        let archive = tmp.0.join("migration.koibak");
        let m = create_archive_with_saves(&db, &archive, &tmp.0, Some(&saves)).await.unwrap();
        assert_eq!(m.format_version, 2);
        assert_eq!(m.save_snapshots, 1);
        let (m, p) = inspect(&archive, &tmp.0).await.unwrap();
        stage_restore(&tmp.0, &tmp.0.join("restored-assets"), &m, &p, &p[0]).await.unwrap();
        db.close().await;
        apply_pending(&tmp.0).unwrap();
        let restored = open_db(&tmp.0.join("galgame.db")).await.unwrap();
        let root: String = sqlx::query_scalar("SELECT value FROM settings WHERE key='save_backup_storage_root'").fetch_one(&restored).await.unwrap();
        let path = Path::new(&root).join("7").join(&snapshot.id);
        assert_eq!(fs::read(path.join("files/0")).unwrap(), [0,255,7,1]);
        super::super::save_backups::validate_snapshot(&path).unwrap();
        let target = tmp.0.join("restored-save");
        super::super::save_backups::restore_snapshot(&target, &Path::new(&root).join("7"), &snapshot.id).unwrap();
        assert_eq!(fs::read(target.join("save.dat")).unwrap(), [0,255,7,1]);
        assert!(target.join("empty").is_dir());
        // An ordinary/safety backup on this same installation must retain access
        // to migrated snapshots, even when it does not embed their payloads.
        let ordinary = tmp.0.join("ordinary-after-migration.koibak");
        create_archive(&restored, &ordinary, &tmp.0).await.unwrap();
        let (old, payloads) = inspect(&ordinary, &tmp.0).await.unwrap();
        assert_eq!(old.format_version, 1);
        stage_restore(&tmp.0, &tmp.0.join("restored-assets"), &old, &payloads, &payloads[0]).await.unwrap();
        restored.close().await;
        apply_pending(&tmp.0).unwrap();
        let restored = open_db(&tmp.0.join("galgame.db")).await.unwrap();
        let preserved: Option<String> = sqlx::query_scalar("SELECT value FROM settings WHERE key='save_backup_storage_root'").fetch_optional(&restored).await.unwrap();
        assert_eq!(preserved.as_deref(), Some(root.as_str()));
        restored.close().await;
        let mut corrupt = fs::read(&archive).unwrap();
        *corrupt.last_mut().unwrap() ^= 1;
        assert!(unpack(&corrupt).is_err());
    }

    #[tokio::test]
    async fn migration_rejects_unknown_game_extra_files_and_tampered_manifest() {
        let tmp = TempDir::new(&test_root()).unwrap();
        let db = fixture(&tmp.0).await;
        let source = tmp.0.join("save.dat");
        fs::write(&source, b"save").unwrap();
        let saves = tmp.0.join("snapshots");
        super::super::save_backups::create_snapshot(&source, &saves.join("7"), super::super::save_backups::BackupReason::Manual).unwrap();
        let archive = tmp.0.join("good.koibak");
        create_archive_with_saves(&db, &archive, &tmp.0, Some(&saves)).await.unwrap();
        let (m, payloads) = inspect(&archive, &tmp.0).await.unwrap();
        let mut foreign = m.clone();
        for entry in &mut foreign.entries { entry.path = entry.path.replace("saves/7/", "saves/999/"); }
        let bad = tmp.0.join("foreign.koibak");
        fs::write(&bad, pack(&foreign, &payloads).unwrap()).unwrap();
        assert!(inspect(&bad, &tmp.0).await.is_err());

        let mut extra = m.clone();
        let mut p = payloads.clone();
        let mut entry = extra.entries.last().unwrap().clone();
        entry.path = entry.path.strip_suffix('0').unwrap().to_string() + "99";
        extra.save_bytes += entry.size;
        extra.entries.push(entry);
        p.push(p.last().unwrap().clone());
        let bad = tmp.0.join("extra.koibak");
        fs::write(&bad, pack(&extra, &p).unwrap()).unwrap();
        assert!(inspect(&bad, &tmp.0).await.is_err());

        let mut broken = m.clone();
        let mut p = payloads;
        let index = broken.entries.iter().position(|e| e.path.ends_with("manifest.json")).unwrap();
        broken.save_bytes -= broken.entries[index].size;
        p[index] = b"{}".to_vec();
        broken.entries[index].size = 2;
        broken.entries[index].sha256 = hash(&p[index]);
        broken.save_bytes += 2;
        let bad = tmp.0.join("manifest.koibak");
        fs::write(&bad, pack(&broken, &p).unwrap()).unwrap();
        assert!(inspect(&bad, &tmp.0).await.is_err());
        db.close().await;
    }

    #[test]
    fn ordinary_archives_keep_the_legacy_manifest_shape_and_save_paths_are_strict() {
        let value = serde_json::to_value(Manifest::empty()).unwrap();
        for name in ["includesSaveSnapshots", "saveSnapshots", "saveBytes"] { assert!(value.get(name).is_none()); }
        for path in ["saves/7/save-123/manifest.json", "saves/7/save-123/files/0"] {
            assert!(super::super::save_backups::valid_transfer_path(path));
        }
        for path in ["saves/0/save-123/files/0", "saves/07/save-123/files/0", "saves/7/../manifest.json", "saves/7/save-123/files/01", "saves/7/save-123/files/0.", "saves/7/save-123/unknown"] {
            assert!(!super::super::save_backups::valid_transfer_path(path));
        }
    }
    fn test_root() -> PathBuf {
        std::env::var_os("KOIPAGE_TEST_ENCRYPTED_ROOT")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir)
    }
    #[test]
    fn startup_discards_only_unpublished_task_owned_stage() {
        let tmp = TempDir::new(&test_root()).unwrap();
        let stage = tmp.0.join(STAGE);
        fs::create_dir(&stage).unwrap();
        fs::write(stage.join("database.next"), b"partial").unwrap();
        fs::write(tmp.0.join("galgame.db"), b"unchanged original").unwrap();
        apply_pending(&tmp.0).unwrap();
        assert!(!stage.exists());
        assert_eq!(
            fs::read(tmp.0.join("galgame.db")).unwrap(),
            b"unchanged original"
        );
    }
    #[tokio::test]
    async fn interrupted_copy_to_live_database_is_retried_from_verified_source() {
        let tmp = TempDir::new(&test_root()).unwrap();
        let db = fixture(&tmp.0).await;
        let archive = tmp.0.join("complete.koibak");
        create_archive(&db, &archive, &tmp.0).await.unwrap();
        let (m, p) = inspect(&archive, &tmp.0).await.unwrap();
        stage_restore(&tmp.0, &tmp.0.join("assets"), &m, &p, &p[0])
            .await
            .unwrap();
        db.close().await;
        crate::file_ops::rename(
            tmp.0.join("galgame.db"),
            tmp.0.join(STAGE).join("database.previous"),
        )
        .unwrap();
        fs::write(tmp.0.join("galgame.db"), b"partial interrupted native copy").unwrap();
        apply_pending(&tmp.0).unwrap();
        let restored = open_db(&tmp.0.join("galgame.db")).await.unwrap();
        assert_eq!(
            sqlx::query_scalar::<_, String>("SELECT title FROM games")
                .fetch_one(&restored)
                .await
                .unwrap(),
            "Original"
        );
        restored.close().await;
    }
    #[test]
    fn archive_rejects_traversal_and_corrupt_payloads() {
        assert!(!safe_entry("../database.sqlite"));
        assert!(!safe_entry("assets\\evil"));
        assert!(!safe_entry("C:/evil"));
        assert!(safe_entry("assets/0.png"));
        let mut bytes = pack(&Manifest::empty(), &[b"SQLite payload".to_vec()]).unwrap();
        assert!(unpack(&bytes).is_ok());
        *bytes.last_mut().unwrap() ^= 1;
        assert!(unpack(&bytes).is_err());
        let mut future = Manifest::empty();
        future.schema_version = i64::MAX;
        assert!(unpack(&pack(&future, &[vec![1]]).unwrap()).is_err());
    }
    async fn fixture(root: &Path) -> SqlitePool {
        let path = root.join("galgame.db");
        fs::File::create(&path).unwrap();
        let db = open_db(&path).await.unwrap();
        sqlx::raw_sql(include_str!("../../migrations/0001_init.sql"))
            .execute(&db)
            .await
            .unwrap();
        sqlx::raw_sql(include_str!("../../migrations/0003_birthdays.sql"))
            .execute(&db)
            .await
            .unwrap();
        let img = root.join("original.png");
        image::RgbaImage::new(2, 2).save(&img).unwrap();
        let img = img.to_string_lossy().into_owned();
        sqlx::query("INSERT INTO games(id,title,install_path,cover_path,created_at,updated_at) VALUES(7,'Original','D:/Game',?,'now','now')").bind(&img).execute(&db).await.unwrap();
        sqlx::query("INSERT INTO settings(key,value) VALUES('background_image_path',?)")
            .bind(&img)
            .execute(&db)
            .await
            .unwrap();
        let custom = root.join("custom.png");
        image::RgbaImage::new(3, 3).save(&custom).unwrap();
        sqlx::query("INSERT INTO settings(key,value) VALUES('game_cover:7',?)")
            .bind(
                serde_json::json!({"customPath":custom.to_string_lossy(),"censored":true,
                    "crop":{"path":custom.to_string_lossy(),"x":0.25,"y":0.1,"width":0.3,"height":0.4}})
                    .to_string(),
            )
            .execute(&db)
            .await
            .unwrap();
        sqlx::query("INSERT INTO settings(key,value) VALUES('game_cover:8',?)")
            .bind(
                serde_json::json!({"customPath":null,"censored":false,
                "crop":{"path":img,"x":0.2,"y":0.1,"width":0.3,"height":0.4}})
                .to_string(),
            )
            .execute(&db)
            .await
            .unwrap();
        sqlx::query("INSERT INTO birthday_characters(id,source,external_id,name,avatar_path,override_avatar) VALUES('c1','vndb','c1','Character',?,?)").bind(&img).bind(&img).execute(&db).await.unwrap();
        db
    }
    #[tokio::test]
    async fn full_backup_restores_snapshot_and_remaps_every_image_reference() {
        let tmp = TempDir::new(&test_root()).unwrap();
        let db = fixture(&tmp.0).await;
        sqlx::query("PRAGMA journal_mode=WAL")
            .execute(&db)
            .await
            .unwrap();
        image::RgbaImage::new(4, 4).save(tmp.0.join("logo.png")).unwrap();
        sqlx::query("INSERT INTO settings(key,value) VALUES('society_logo:test',?)")
            .bind(serde_json::json!({"path":tmp.0.join("logo.png").to_string_lossy(),"custom":true,"source":"custom","checkedAt":1,"retryAfter":0}).to_string())
            .execute(&db).await.unwrap();
        let archive = tmp.0.join("complete.koibak");
        let manifest = create_archive(&db, &archive, &tmp.0).await.unwrap();
        assert_eq!((manifest.games, manifest.assets), (1, 3));
        let (m, p) = inspect(&archive, &tmp.0).await.unwrap();
        sqlx::query("UPDATE games SET title='Changed'")
            .execute(&db)
            .await
            .unwrap();
        stage_restore(&tmp.0, &tmp.0.join("restored-assets"), &m, &p, &p[0])
            .await
            .unwrap();
        // The live DB remains untouched until all connections are closed.
        assert_eq!(
            sqlx::query_scalar::<_, String>("SELECT title FROM games")
                .fetch_one(&db)
                .await
                .unwrap(),
            "Changed"
        );
        db.close().await;
        apply_pending(&tmp.0).unwrap();
        apply_pending(&tmp.0).unwrap();
        let restored = open_db(&tmp.0.join("galgame.db")).await.unwrap();
        assert_eq!(
            sqlx::query_scalar::<_, String>("SELECT title FROM games")
                .fetch_one(&restored)
                .await
                .unwrap(),
            "Original"
        );
        let refs = references(&restored).await.unwrap();
        assert_eq!(refs.len(), 3);
        assert!(Path::new(&refs[0]).is_file());
        assert!(refs[0].contains("restored-assets"));
        let prefs: String =
            sqlx::query_scalar("SELECT value FROM settings WHERE key='game_cover:7'")
                .fetch_one(&restored)
                .await
                .unwrap();
        let prefs: serde_json::Value = serde_json::from_str(&prefs).unwrap();
        assert_eq!(prefs["censored"], true);
        assert_eq!(prefs["crop"]["path"], prefs["customPath"]);
        assert_eq!(prefs["crop"]["x"], 0.25);
        assert_eq!(prefs["crop"]["width"], 0.3);
        assert!(
            prefs["customPath"]
                .as_str()
                .unwrap()
                .contains("restored-assets")
        );
        assert_eq!(
            sqlx::query_scalar::<_, String>("SELECT override_avatar FROM birthday_characters")
                .fetch_one(&restored)
                .await
                .unwrap(),
            refs[0]
        );
        let source_prefs: String =
            sqlx::query_scalar("SELECT value FROM settings WHERE key='game_cover:8'")
                .fetch_one(&restored)
                .await
                .unwrap();
        let source_prefs: serde_json::Value = serde_json::from_str(&source_prefs).unwrap();
        assert_eq!(source_prefs["crop"]["path"], refs[0]);
        assert_eq!(source_prefs["crop"]["x"], 0.2);
        assert_eq!(source_prefs["crop"]["height"], 0.4);
        let logo: String = sqlx::query_scalar("SELECT value FROM settings WHERE key='society_logo:test'").fetch_one(&restored).await.unwrap();
        let logo: serde_json::Value = serde_json::from_str(&logo).unwrap();
        assert!(logo["path"].as_str().unwrap().contains("restored-assets"));
        assert!(Path::new(logo["path"].as_str().unwrap()).is_file());
        assert_eq!(logo["custom"], true);
        restored.close().await;
    }
    #[tokio::test]
    async fn startup_resumes_after_old_database_rename_and_rejects_tampering() {
        let tmp = TempDir::new(&test_root()).unwrap();
        let db = fixture(&tmp.0).await;
        let archive = tmp.0.join("complete.koibak");
        create_archive(&db, &archive, &tmp.0).await.unwrap();
        let (m, p) = inspect(&archive, &tmp.0).await.unwrap();
        stage_restore(&tmp.0, &tmp.0.join("assets"), &m, &p, &p[0])
            .await
            .unwrap();
        db.close().await;
        let next = tmp.0.join(STAGE).join("database.next");
        let good = fs::read(&next).unwrap();
        fs::write(&next, b"broken").unwrap();
        assert!(apply_pending(&tmp.0).is_err());
        assert!(tmp.0.join("galgame.db").is_file());
        fs::write(&next, good).unwrap();
        crate::file_ops::rename(
            tmp.0.join("galgame.db"),
            tmp.0.join(STAGE).join("database.previous"),
        )
        .unwrap();
        apply_pending(&tmp.0).unwrap();
        assert!(tmp.0.join("galgame.db").is_file());
    }
    #[tokio::test]
    async fn startup_rejects_missing_restored_assets_before_touching_live_database() {
        let tmp = TempDir::new(&test_root()).unwrap();
        let db = fixture(&tmp.0).await;
        let archive = tmp.0.join("complete.koibak");
        create_archive(&db, &archive, &tmp.0).await.unwrap();
        let (m, p) = inspect(&archive, &tmp.0).await.unwrap();
        let assets = tmp.0.join("assets");
        stage_restore(&tmp.0, &assets, &m, &p, &p[0]).await.unwrap();
        db.close().await;
        let folder = fs::read_dir(&assets)
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        let image = fs::read_dir(folder)
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        fs::remove_file(image).unwrap();
        assert!(apply_pending(&tmp.0).is_err());
        assert!(tmp.0.join("galgame.db").is_file());
        assert!(!tmp.0.join(STAGE).join("database.previous").exists());
        recover_failed_restore(&tmp.0).unwrap();
        assert!(!tmp.0.join(STAGE).exists());
        let original = open_db(&tmp.0.join("galgame.db")).await.unwrap();
        assert_eq!(
            sqlx::query_scalar::<_, String>("SELECT title FROM games")
                .fetch_one(&original)
                .await
                .unwrap(),
            "Original"
        );
        original.close().await;
    }
    #[tokio::test]
    async fn interrupted_restore_rolls_back_from_consistent_snapshot_not_raw_wal_database() {
        let tmp = TempDir::new(&test_root()).unwrap();
        let db = fixture(&tmp.0).await;
        sqlx::query("PRAGMA journal_mode=WAL")
            .execute(&db)
            .await
            .unwrap();
        let archive = tmp.0.join("complete.koibak");
        create_archive(&db, &archive, &tmp.0).await.unwrap();
        let (m, p) = inspect(&archive, &tmp.0).await.unwrap();
        sqlx::query("UPDATE games SET title='Latest committed WAL data'")
            .execute(&db)
            .await
            .unwrap();
        let rollback = tmp.0.join("safety.sqlite");
        sqlx::query("VACUUM INTO ?")
            .bind(rollback.to_string_lossy().as_ref())
            .execute(&db)
            .await
            .unwrap();
        let rollback = fs::read(rollback).unwrap();
        stage_restore(&tmp.0, &tmp.0.join("assets"), &m, &p, &rollback)
            .await
            .unwrap();
        db.close().await;
        let stage = tmp.0.join(STAGE);
        crate::file_ops::rename(tmp.0.join("galgame.db"), stage.join("database.previous")).unwrap();
        fs::write(
            stage.join("database.previous"),
            b"raw database incomplete without WAL",
        )
        .unwrap();
        fs::remove_file(stage.join("database.next")).unwrap();
        assert!(apply_pending(&tmp.0).is_err());
        let restored = open_db(&tmp.0.join("galgame.db")).await.unwrap();
        assert_eq!(
            sqlx::query_scalar::<_, String>("SELECT title FROM games")
                .fetch_one(&restored)
                .await
                .unwrap(),
            "Latest committed WAL data"
        );
        restored.close().await;
    }
    #[tokio::test]
    async fn missing_images_are_skipped_only_in_snapshot_and_custom_cover_survives() {
        let tmp = TempDir::new(&test_root()).unwrap();
        let db = fixture(&tmp.0).await;
        fs::remove_file(tmp.0.join("original.png")).unwrap();
        let archive = tmp.0.join("bad.koibak");
        let manifest = create_archive(&db, &archive, &tmp.0).await.unwrap();
        assert_eq!(manifest.assets, 1);
        assert_eq!(manifest.skipped_images, 1);
        let (manifest, payloads) = inspect(&archive, &tmp.0).await.unwrap();
        let snapshot = tmp.0.join("checked.sqlite");
        fs::write(&snapshot, &payloads[0]).unwrap();
        let restored = open_db(&snapshot).await.unwrap();
        let cover: Option<String> = sqlx::query_scalar("SELECT cover_path FROM games WHERE id=7").fetch_one(&restored).await.unwrap();
        assert!(cover.is_none());
        let prefs: String = sqlx::query_scalar("SELECT value FROM settings WHERE key='game_cover:7'").fetch_one(&restored).await.unwrap();
        assert!(prefs.contains("custom.png"));
        assert_eq!(manifest.games, 1);
        let original: Option<String> = sqlx::query_scalar("SELECT cover_path FROM games WHERE id=7").fetch_one(&db).await.unwrap();
        assert!(original.is_some());
        restored.close().await;
        db.close().await;
    }
    #[tokio::test]
    async fn missing_custom_cover_clears_only_its_snapshot_reference_and_crop() {
        let tmp = TempDir::new(&test_root()).unwrap();
        let db = fixture(&tmp.0).await;
        fs::remove_file(tmp.0.join("custom.png")).unwrap();
        let archive = tmp.0.join("missing-custom.koibak");
        let manifest = create_archive(&db, &archive, &tmp.0).await.unwrap();
        assert_eq!((manifest.assets, manifest.skipped_images), (1, 1));
        let (_, payloads) = inspect(&archive, &tmp.0).await.unwrap();
        let snapshot = tmp.0.join("snapshot.sqlite"); fs::write(&snapshot, &payloads[0]).unwrap();
        let restored = open_db(&snapshot).await.unwrap();
        let raw: String = sqlx::query_scalar("SELECT value FROM settings WHERE key='game_cover:7'").fetch_one(&restored).await.unwrap();
        let value: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert!(value["customPath"].is_null()); assert!(value["crop"].is_null()); assert_eq!(value["censored"], true);
        let cover: Option<String> = sqlx::query_scalar("SELECT cover_path FROM games WHERE id=7").fetch_one(&restored).await.unwrap();
        assert!(cover.is_some());
        let raw: String = sqlx::query_scalar("SELECT value FROM settings WHERE key='game_cover:7'").fetch_one(&db).await.unwrap();
        assert!(raw.contains("custom.png"));
        restored.close().await; db.close().await;
    }
    #[tokio::test]
    async fn corrupt_images_still_abort_without_publishing_a_backup() {
        let tmp = TempDir::new(&test_root()).unwrap(); let db = fixture(&tmp.0).await;
        fs::write(tmp.0.join("custom.png"), b"invalid image").unwrap();
        let archive = tmp.0.join("corrupt.koibak");
        assert!(create_archive(&db, &archive, &tmp.0).await.is_err()); assert!(!archive.exists());
        db.close().await;
    }
    #[tokio::test]
    async fn preview_rejects_invalid_sqlite_and_manifest_count_mismatch() {
        let tmp = TempDir::new(&test_root()).unwrap();
        let archive = tmp.0.join("broken.koibak");
        fs::write(
            &archive,
            pack(&Manifest::empty(), &[b"not SQLite".to_vec()]).unwrap(),
        )
        .unwrap();
        assert!(inspect(&archive, &tmp.0).await.is_err());
        let db = fixture(&tmp.0).await;
        let good = tmp.0.join("good.koibak");
        create_archive(&db, &good, &tmp.0).await.unwrap();
        let (mut m, p) = unpack(&fs::read(&good).unwrap()).unwrap();
        m.games = 100;
        fs::write(&archive, pack(&m, &p).unwrap()).unwrap();
        assert!(inspect(&archive, &tmp.0).await.is_err());
        db.close().await;
    }
}
