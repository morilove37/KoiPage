use super::*;

pub(super) fn pack(manifest: &Manifest, payloads: &[Vec<u8>]) -> CmdResult<Vec<u8>> {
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
pub(super) fn unpack(bytes: &[u8]) -> CmdResult<(Manifest, Vec<Vec<u8>>)> {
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
            > crate::commands::migrations()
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
                !manifest.includes_save_snapshots || entry.source.is_some() || !crate::commands::save_backups::valid_transfer_path(&entry.path)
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

/// Database-only archive, shared with the scheduled auto-backup.
pub(crate) async fn create_archive(db: &SqlitePool, dest: &Path, temp_root: &Path) -> CmdResult<Manifest> {
    create_archive_with_saves(db, dest, temp_root, None).await
}
/// Only a missing file is optional. Permission errors and damaged images still
/// fail loudly so a backup never hides an unrelated disk problem.
pub(super) fn read_optional_image(path: &Path) -> CmdResult<Option<Vec<u8>>> {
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
pub(super) async fn create_archive_with_saves(db: &SqlitePool, dest: &Path, temp_root: &Path, save_root: Option<&Path>) -> CmdResult<Manifest> {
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
            let (count, files) = crate::commands::save_backups::transfer_files(root, &ids, MAX_ARCHIVE.saturating_sub(total))?;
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
