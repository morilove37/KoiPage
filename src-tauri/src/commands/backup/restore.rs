use super::*;

pub(super) async fn stage_restore(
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
            .bind(crate::commands::resource_storage::ROOT_KEY)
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
            crate::commands::save_backups::verified_storage_root(Path::new(root), asset_base).is_ok());
        if m.includes_save_snapshots || !local_previous {
            sqlx::query("DELETE FROM settings WHERE key='save_backup_storage_root'").execute(&mut *tx).await?;
        }
        if m.includes_save_snapshots {
            let saves = asset_root.join("saves");
            fs::create_dir_all(&saves).map_err(error)?;
            sqlx::query("INSERT INTO settings(key,value) VALUES('save_backup_storage_root',?)")
                .bind(saves.to_string_lossy().as_ref()).execute(&mut *tx).await?;
        }
        let has_birthdays: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_master WHERE name='birthday_characters'",
        )
        .fetch_one(&mut *tx)
        .await?;
        let prefs_raw: Vec<(String, String)> = sqlx::query_as(
            "SELECT key,value FROM settings WHERE key GLOB 'game_cover:*' OR key GLOB 'society_logo:*'",
        )
        .fetch_all(&mut *tx)
        .await?;
        let mut prefs: Vec<(String, Option<serde_json::Value>, bool)> = prefs_raw
            .into_iter()
            .map(|(k, raw)| (k, serde_json::from_str::<serde_json::Value>(&raw).ok(), false))
            .collect();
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
            if has_birthdays > 0 {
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
            for (key, value_opt, dirty) in &mut prefs {
                let Some(value) = value_opt.as_mut() else { continue };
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
                    *dirty = true;
                }
            }
        }
        for (key, value_opt, dirty) in prefs {
            if dirty && let Some(value) = value_opt {
                sqlx::query("UPDATE settings SET value=? WHERE key=?")
                    .bind(value.to_string())
                    .bind(key)
                    .execute(&mut *tx)
                    .await?;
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
pub(super) fn recover_failed_restore(config: &Path) -> CmdResult<()> {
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
