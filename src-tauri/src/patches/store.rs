//! SQLite persistence for installed patches, file manifests, search cache, and settings.

use sqlx::{Pool, Sqlite};

use crate::commands::error::CmdResult;
use crate::commands::settings::{settings_get_impl, settings_set_impl};
use crate::commands::util::{begin_write, now_iso8601};

use super::model::{
    CustomPatchSource, InstalledPatch, PatchCategory, PatchFileRecord, PatchInstallMode,
    PatchSearchResult, PatchSettings, PatchStatus,
};

const CUSTOM_SOURCES_KEY: &str = "patch_custom_sources";
const XDELTA3_PATH_KEY: &str = "patch_xdelta3_path";

#[derive(sqlx::FromRow)]
struct PatchRow {
    id: String,
    game_id: i64,
    name: String,
    category: String,
    version: Option<String>,
    source: String,
    source_url: Option<String>,
    install_mode: String,
    status: String,
    keep_toggle_copy: i64,
    backup_bytes: i64,
    snapshot_bytes: i64,
    added_count: i64,
    overwritten_count: i64,
    notes: Option<String>,
    installed_at: String,
    updated_at: String,
}

impl From<PatchRow> for InstalledPatch {
    fn from(r: PatchRow) -> Self {
        Self {
            id: r.id,
            game_id: r.game_id,
            name: r.name,
            category: PatchCategory::from_db(&r.category),
            version: r.version,
            source: r.source,
            source_url: r.source_url,
            install_mode: PatchInstallMode::from_db(&r.install_mode),
            status: PatchStatus::from_db(&r.status),
            keep_toggle_copy: r.keep_toggle_copy != 0,
            backup_bytes: r.backup_bytes,
            snapshot_bytes: r.snapshot_bytes,
            added_count: r.added_count,
            overwritten_count: r.overwritten_count,
            notes: r.notes,
            installed_at: r.installed_at,
            updated_at: r.updated_at,
        }
    }
}

#[derive(sqlx::FromRow)]
pub struct FullPatchRow {
    pub id: String,
    pub game_id: i64,
    pub name: String,
    pub category: String,
    pub version: Option<String>,
    pub source: String,
    pub source_url: Option<String>,
    pub install_mode: String,
    pub status: String,
    pub keep_toggle_copy: i64,
    pub backup_rel_dir: Option<String>,
    pub snapshot_rel_dir: Option<String>,
    pub backup_bytes: i64,
    pub snapshot_bytes: i64,
    pub added_count: i64,
    pub overwritten_count: i64,
    pub notes: Option<String>,
    pub installed_at: String,
    pub updated_at: String,
}

impl FullPatchRow {
    pub fn into_public(self) -> InstalledPatch {
        InstalledPatch {
            id: self.id,
            game_id: self.game_id,
            name: self.name,
            category: PatchCategory::from_db(&self.category),
            version: self.version,
            source: self.source,
            source_url: self.source_url,
            install_mode: PatchInstallMode::from_db(&self.install_mode),
            status: PatchStatus::from_db(&self.status),
            keep_toggle_copy: self.keep_toggle_copy != 0,
            backup_bytes: self.backup_bytes,
            snapshot_bytes: self.snapshot_bytes,
            added_count: self.added_count,
            overwritten_count: self.overwritten_count,
            notes: self.notes,
            installed_at: self.installed_at,
            updated_at: self.updated_at,
        }
    }
}

#[derive(Clone, sqlx::FromRow)]
pub struct FullPatchFileRow {
    pub id: i64,
    pub patch_id: String,
    pub rel_path: String,
    pub action: String,
    pub orig_sha256: Option<String>,
    pub orig_size: Option<i64>,
    pub patch_sha256: String,
    pub patch_size: i64,
    pub backup_rel_path: Option<String>,
    pub snapshot_rel_path: Option<String>,
}

impl From<FullPatchFileRow> for PatchFileRecord {
    fn from(r: FullPatchFileRow) -> Self {
        Self {
            id: r.id,
            patch_id: r.patch_id,
            rel_path: r.rel_path,
            action: r.action,
            orig_sha256: r.orig_sha256,
            orig_size: r.orig_size,
            patch_sha256: r.patch_sha256,
            patch_size: r.patch_size,
        }
    }
}

pub struct NewPatchFile {
    pub rel_path: String,
    pub action: String,
    pub orig_sha256: Option<String>,
    pub orig_size: Option<i64>,
    pub patch_sha256: String,
    pub patch_size: i64,
    pub backup_rel_path: Option<String>,
    pub snapshot_rel_path: Option<String>,
}

pub async fn list_patches(db: &Pool<Sqlite>, game_id: i64) -> CmdResult<Vec<InstalledPatch>> {
    let rows: Vec<PatchRow> = sqlx::query_as(
        "SELECT id, game_id, name, category, version, source, source_url, install_mode, status,
                keep_toggle_copy, backup_bytes, snapshot_bytes,
                added_count, overwritten_count, notes, installed_at, updated_at
         FROM game_patches
         WHERE game_id = ?
         ORDER BY installed_at DESC, rowid DESC",
    )
    .bind(game_id)
    .fetch_all(db)
    .await?;
    Ok(rows.into_iter().map(InstalledPatch::from).collect())
}

pub async fn get_patch(db: &Pool<Sqlite>, patch_id: &str) -> CmdResult<Option<FullPatchRow>> {
    let row = sqlx::query_as(
        "SELECT id, game_id, name, category, version, source, source_url, install_mode, status,
                keep_toggle_copy, backup_rel_dir, snapshot_rel_dir, backup_bytes, snapshot_bytes,
                added_count, overwritten_count, notes, installed_at, updated_at
         FROM game_patches
         WHERE id = ?",
    )
    .bind(patch_id)
    .fetch_optional(db)
    .await?;
    Ok(row)
}

pub async fn get_patch_files(db: &Pool<Sqlite>, patch_id: &str) -> CmdResult<Vec<FullPatchFileRow>> {
    let rows = sqlx::query_as(
        "SELECT id, patch_id, rel_path, action, orig_sha256, orig_size, patch_sha256, patch_size,
                backup_rel_path, snapshot_rel_path
         FROM game_patch_files
         WHERE patch_id = ?
         ORDER BY rel_path ASC",
    )
    .bind(patch_id)
    .fetch_all(db)
    .await?;
    Ok(rows)
}

pub async fn enabled_file_owners(
    db: &Pool<Sqlite>,
    game_id: i64,
    exclude_patch_id: Option<&str>,
) -> CmdResult<Vec<(String, String, String, String)>> {
    // Returns (rel_path_lower, patch_id, patch_name, installed_at)
    let rows: Vec<(String, String, String, String)> = sqlx::query_as(
        "SELECT f.rel_path, p.id, p.name, p.installed_at
         FROM game_patch_files f
         JOIN game_patches p ON p.id = f.patch_id
         WHERE p.game_id = ? AND p.status = 'enabled'
         ORDER BY p.installed_at DESC, p.rowid DESC",
    )
    .bind(game_id)
    .fetch_all(db)
    .await?;

    Ok(rows
        .into_iter()
        .filter(|(_, pid, _, _)| exclude_patch_id != Some(pid.as_str()))
        .map(|(rel, pid, pname, ts)| (rel.to_ascii_lowercase(), pid, pname, ts))
        .collect())
}

#[allow(clippy::too_many_arguments)]
pub async fn insert_patch(
    db: &Pool<Sqlite>,
    id: &str,
    game_id: i64,
    name: &str,
    category: PatchCategory,
    version: Option<&str>,
    source: &str,
    source_url: Option<&str>,
    install_mode: PatchInstallMode,
    keep_toggle_copy: bool,
    backup_rel_dir: Option<&str>,
    snapshot_rel_dir: Option<&str>,
    backup_bytes: i64,
    snapshot_bytes: i64,
    notes: Option<&str>,
    files: &[NewPatchFile],
) -> CmdResult<InstalledPatch> {
    let now = now_iso8601();
    let added_count = files.iter().filter(|f| f.action == "added").count() as i64;
    let overwritten_count = files.iter().filter(|f| f.action == "overwritten").count() as i64;

    let mut tx = begin_write(db).await?;
    sqlx::query(
        "INSERT INTO game_patches (
            id, game_id, name, category, version, source, source_url, install_mode, status,
            keep_toggle_copy, backup_rel_dir, snapshot_rel_dir, backup_bytes, snapshot_bytes,
            added_count, overwritten_count, notes, installed_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'enabled', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(id)
    .bind(game_id)
    .bind(name)
    .bind(category.as_str())
    .bind(version)
    .bind(source)
    .bind(source_url)
    .bind(install_mode.as_str())
    .bind(if keep_toggle_copy { 1i64 } else { 0i64 })
    .bind(backup_rel_dir)
    .bind(snapshot_rel_dir)
    .bind(backup_bytes)
    .bind(snapshot_bytes)
    .bind(added_count)
    .bind(overwritten_count)
    .bind(notes)
    .bind(&now)
    .bind(&now)
    .execute(&mut *tx)
    .await?;

    for file in files {
        sqlx::query(
            "INSERT INTO game_patch_files (
                patch_id, rel_path, action, orig_sha256, orig_size, patch_sha256, patch_size,
                backup_rel_path, snapshot_rel_path
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(id)
        .bind(&file.rel_path)
        .bind(&file.action)
        .bind(&file.orig_sha256)
        .bind(file.orig_size)
        .bind(&file.patch_sha256)
        .bind(file.patch_size)
        .bind(&file.backup_rel_path)
        .bind(&file.snapshot_rel_path)
        .execute(&mut *tx)
        .await?;
    }

    tx.commit().await?;

    Ok(InstalledPatch {
        id: id.to_string(),
        game_id,
        name: name.to_string(),
        category,
        version: version.map(str::to_string),
        source: source.to_string(),
        source_url: source_url.map(str::to_string),
        install_mode,
        status: PatchStatus::Enabled,
        keep_toggle_copy,
        backup_bytes,
        snapshot_bytes,
        added_count,
        overwritten_count,
        notes: notes.map(str::to_string),
        installed_at: now.clone(),
        updated_at: now,
    })
}

pub async fn set_patch_status(
    db: &Pool<Sqlite>,
    patch_id: &str,
    status: PatchStatus,
) -> CmdResult<()> {
    let now = now_iso8601();
    let mut tx = begin_write(db).await?;
    sqlx::query("UPDATE game_patches SET status = ?, updated_at = ? WHERE id = ?")
        .bind(status.as_str())
        .bind(&now)
        .bind(patch_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

pub async fn delete_patch(db: &Pool<Sqlite>, patch_id: &str) -> CmdResult<()> {
    let mut tx = begin_write(db).await?;
    sqlx::query("DELETE FROM game_patches WHERE id = ?")
        .bind(patch_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

pub async fn cache_get(
    db: &Pool<Sqlite>,
    game_id: i64,
    provider: &str,
    max_age_seconds: i64,
) -> CmdResult<Option<PatchSearchResult>> {
    let row: Option<(String, String)> = sqlx::query_as(
        "SELECT payload_json, fetched_at FROM patch_search_cache WHERE game_id = ? AND provider = ?",
    )
    .bind(game_id)
    .bind(provider)
    .fetch_optional(db)
    .await?;

    let Some((json, fetched_at)) = row else {
        return Ok(None);
    };
    let Ok(parsed_ts) =
        time::OffsetDateTime::parse(&fetched_at, &time::format_description::well_known::Rfc3339)
    else {
        return Ok(None);
    };
    let age = (time::OffsetDateTime::now_utc() - parsed_ts).whole_seconds();
    if age > max_age_seconds {
        return Ok(None);
    }
    let Ok(mut result) = serde_json::from_str::<PatchSearchResult>(&json) else {
        return Ok(None);
    };
    result.from_cache = true;
    Ok(Some(result))
}

pub async fn cache_put(
    db: &Pool<Sqlite>,
    game_id: i64,
    provider: &str,
    result: &PatchSearchResult,
) -> CmdResult<()> {
    let json = serde_json::to_string(result)
        .map_err(|e| crate::commands::error::CmdError(e.to_string()))?;
    let mut tx = begin_write(db).await?;
    sqlx::query(
        "INSERT INTO patch_search_cache (game_id, provider, payload_json, fetched_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (game_id, provider) DO UPDATE SET
            payload_json = excluded.payload_json,
            fetched_at = excluded.fetched_at",
    )
    .bind(game_id)
    .bind(provider)
    .bind(json)
    .bind(&result.fetched_at)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

pub async fn custom_sources_get(db: &Pool<Sqlite>) -> CmdResult<Vec<CustomPatchSource>> {
    let raw = settings_get_impl(db, CUSTOM_SOURCES_KEY).await?;
    let Some(raw) = raw else {
        return Ok(Vec::new());
    };
    Ok(serde_json::from_str(&raw).unwrap_or_default())
}

pub async fn custom_sources_save(
    db: &Pool<Sqlite>,
    sources: &[CustomPatchSource],
) -> CmdResult<()> {
    let json = serde_json::to_string(sources)
        .map_err(|e| crate::commands::error::CmdError(e.to_string()))?;
    settings_set_impl(db, CUSTOM_SOURCES_KEY, Some(json)).await
}

pub async fn patch_settings_get(db: &Pool<Sqlite>) -> CmdResult<PatchSettings> {
    let xdelta3_path = settings_get_impl(db, XDELTA3_PATH_KEY).await?;
    Ok(PatchSettings { xdelta3_path })
}

pub async fn patch_settings_save(db: &Pool<Sqlite>, xdelta3_path: Option<String>) -> CmdResult<PatchSettings> {
    let clean = xdelta3_path
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    settings_set_impl(db, XDELTA3_PATH_KEY, clean.clone()).await?;
    Ok(PatchSettings { xdelta3_path: clean })
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
    use std::str::FromStr;

    async fn setup_test_db() -> Pool<Sqlite> {
        let opts = SqliteConnectOptions::from_str("sqlite::memory:")
            .unwrap()
            .foreign_keys(true);
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(opts)
            .await
            .unwrap();
        sqlx::raw_sql(
            "CREATE TABLE games (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                install_path TEXT NOT NULL
            );
            CREATE TABLE settings (
                key TEXT PRIMARY KEY,
                value TEXT
            );",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::raw_sql(include_str!("../../migrations/0011_patches.sql"))
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO games (id, title, install_path) VALUES (1, 'CLANNAD', 'E:\\Games\\CLANNAD')")
            .execute(&pool)
            .await
            .unwrap();
        pool
    }

    #[tokio::test]
    async fn migration_0011_and_store_roundtrip_and_cascade() {
        let pool = setup_test_db().await;

        let files = vec![
            NewPatchFile {
                rel_path: "script.xp3".into(),
                action: "overwritten".into(),
                orig_sha256: Some("orig1".into()),
                orig_size: Some(100),
                patch_sha256: "patch1".into(),
                patch_size: 120,
                backup_rel_path: Some("backups/game_1/p1/script.xp3".into()),
                snapshot_rel_path: Some("snapshots/game_1/p1/script.xp3".into()),
            },
            NewPatchFile {
                rel_path: "cn.dll".into(),
                action: "added".into(),
                orig_sha256: None,
                orig_size: None,
                patch_sha256: "patch2".into(),
                patch_size: 50,
                backup_rel_path: None,
                snapshot_rel_path: Some("snapshots/game_1/p1/cn.dll".into()),
            },
        ];

        let inserted = insert_patch(
            &pool,
            "p1",
            1,
            "汉化补丁",
            PatchCategory::Translation,
            Some("v1.0"),
            "local",
            None,
            PatchInstallMode::Overlay,
            true,
            Some("backups/game_1/p1"),
            Some("snapshots/game_1/p1"),
            100,
            170,
            Some("备注"),
            &files,
        )
        .await
        .unwrap();
        assert_eq!(inserted.added_count, 1);
        assert_eq!(inserted.overwritten_count, 1);
        assert!(inserted.keep_toggle_copy);

        let list = list_patches(&pool, 1).await.unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].name, "汉化补丁");

        let stored_files = get_patch_files(&pool, "p1").await.unwrap();
        assert_eq!(stored_files.len(), 2);

        let owners = enabled_file_owners(&pool, 1, None).await.unwrap();
        assert_eq!(owners.len(), 2);

        set_patch_status(&pool, "p1", PatchStatus::Disabled).await.unwrap();
        let owners_after_disable = enabled_file_owners(&pool, 1, None).await.unwrap();
        assert!(owners_after_disable.is_empty());

        let search_res = PatchSearchResult {
            candidates: Vec::new(),
            providers: Vec::new(),
            quick_links: Vec::new(),
            from_cache: false,
            fetched_at: now_iso8601(),
        };
        cache_put(&pool, 1, "aggregated", &search_res).await.unwrap();
        let cached = cache_get(&pool, 1, "aggregated", 3600).await.unwrap().unwrap();
        assert!(cached.from_cache);

        let src = vec![CustomPatchSource {
            id: "s1".into(),
            name: "测试源".into(),
            url: "https://example.com/p.json".into(),
            enabled: true,
        }];
        custom_sources_save(&pool, &src).await.unwrap();
        assert_eq!(custom_sources_get(&pool).await.unwrap().len(), 1);

        let settings = patch_settings_save(&pool, Some(" C:\\tools\\xdelta3.exe ".into()))
            .await
            .unwrap();
        assert_eq!(settings.xdelta3_path.as_deref(), Some("C:\\tools\\xdelta3.exe"));
        assert_eq!(
            patch_settings_get(&pool).await.unwrap().xdelta3_path.as_deref(),
            Some("C:\\tools\\xdelta3.exe")
        );

        // Cascade delete when parent game is removed.
        sqlx::query("DELETE FROM games WHERE id = 1")
            .execute(&pool)
            .await
            .unwrap();
        assert!(list_patches(&pool, 1).await.unwrap().is_empty());
        let file_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM game_patch_files")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(file_count, 0);
    }
}
