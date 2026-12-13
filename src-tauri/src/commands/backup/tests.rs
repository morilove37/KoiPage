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
    sqlx::raw_sql(include_str!("../../../migrations/0001_init.sql"))
        .execute(&db)
        .await
        .unwrap();
    sqlx::raw_sql(include_str!("../../../migrations/0003_birthdays.sql"))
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
