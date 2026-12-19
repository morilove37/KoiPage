use super::*;

pub(super) async fn validate_database(path: &Path, m: &Manifest) -> CmdResult<()> {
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
                let migration = crate::commands::migrations()
                    .into_iter()
                    .find(|x| x.version == version)
                    .ok_or_else(|| error("未知数据库迁移"))?;
                if !success
                    || (checksum.as_slice() != sha2::Sha384::digest(migration.sql.as_bytes()).as_slice()
                        && !(version == 8 && crate::commands::media_sql_for_checksum(&checksum).is_some()))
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
pub(super) async fn inspect(path: &Path, temp_root: &Path) -> CmdResult<(Manifest, Vec<Vec<u8>>)> {
    let path = path.to_path_buf();
    let temp_root = temp_root.to_path_buf();
    let (m, p, tmp, db) = tauri::async_runtime::spawn_blocking(move || -> CmdResult<_> {
        let bytes = read_limited(&path, MAX_ARCHIVE)?;
        let (mut m, p) = unpack(&bytes)?;
        m.archive_sha256 = hash(&bytes);
        let tmp = TempDir::new(&temp_root)?;
        let db = tmp.0.join("check.sqlite");
        write_sync(&db, &p[0])?;
        Ok((m, p, tmp, db))
    })
    .await
    .map_err(|e| error(format!("解析备份文件线程异常：{e}")))??;
    validate_database(&db, &m).await?;
    validate_saves(&m, &p, &tmp.0, &db).await?;
    Ok((m, p))
}
/// Validate binary snapshot manifests, ownership and exact file counts before publication.
pub(super) async fn validate_saves(m: &Manifest, payloads: &[Vec<u8>], temp: &Path, database: &Path) -> CmdResult<()> {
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
        if !crate::commands::save_backups::valid_transfer_path(&entry.path) || !ids.contains(parts[1]) { return Err(error("存档快照不属于备份中的游戏")); }
        let dir = root.join(parts[1]).join(parts[2]);
        *groups.entry(dir).or_default() += 1;
        let dest = root.join(entry.path.strip_prefix("saves/").ok_or_else(|| error("存档路径无效"))?);
        fs::create_dir_all(dest.parent().ok_or_else(|| error("存档路径无效"))?).map_err(error)?;
        write_sync(&dest, &payloads[i])?;
    }
    if groups.len() != m.save_snapshots { return Err(error("存档快照数量与清单不符")); }
    for (dir, count) in groups {
        if crate::commands::save_backups::validate_snapshot(&dir)? != count { return Err(error("存档快照含有多余文件")); }
    }
    Ok(())
}
