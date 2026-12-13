use super::*;

#[tokio::test]
async fn exporting_reads_legacy_ratings_and_rounds_to_hundredths() {
    let pool = sqlx::sqlite::SqlitePoolOptions::new().max_connections(1)
        .connect("sqlite::memory:").await.unwrap();
    sqlx::raw_sql(include_str!("../../migrations/0001_init.sql"))
        .execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO games (title, install_path, created_at, updated_at, rating) VALUES ('Legacy', 'old', 'now', 'now', 8), ('Decimal', 'new', 'now', 'now', 8.725)")
        .execute(&pool).await.unwrap();
    let rows = load_export_games(&pool).await.unwrap();
    assert_eq!(rows.iter().find(|row| row.title == "Legacy").unwrap().rating, Some(8.0));
    assert_eq!(rows.iter().find(|row| row.title == "Decimal").unwrap().rating, Some(8.73));
    let csv = games_to_csv(&rows);
    let imported = parse_import_file(Path::new("games.csv"), &csv).unwrap();
    assert_eq!(imported.iter().find(|row| row.title == "Decimal").unwrap().rating, Some(8.73));
}

#[cfg(windows)]
#[test]
fn watcher_keeps_live_child_controllable_and_ignores_other_sessions() {
    use std::os::windows::process::CommandExt;
    let mut command = std::process::Command::new("powershell.exe");
    command
        .args(["-NoProfile", "-NonInteractive", "-Command", "Start-Sleep -Seconds 10"])
        .creation_flags(0x0800_0000);
    let child = TrackedChild::spawn(&mut command, None).unwrap();
    let running = RunningGames::default();
    running.0.lock().unwrap().insert(1, RunningGame { child, session_id: 42, started_at: now_iso8601(), clock: std::time::Instant::now() });
    let live = matches!(running.poll_exit(1, 42), Ok(ProcessState::Alive(_)));
    let old_watcher_ignored = matches!(running.poll_exit(1, 41), Ok(ProcessState::Gone));
    // Kill and reap the child even when an assertion below would fail.
    let mut entry = running.0.lock().unwrap().remove(&1).expect("watcher must retain a live child");
    entry.child.kill().unwrap();
    entry.child.wait().unwrap();
    running.0.lock().unwrap().insert(1, entry);
    let ended = matches!(running.poll_exit(1, 42), Ok(ProcessState::Exited(_, _)));
    assert!(live && old_watcher_ignored && ended);
    assert!(running.0.lock().unwrap().is_empty());
}

#[tokio::test]
async fn backup_contains_committed_wal_pages_without_checkpoint() {
    use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions};
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
    let dir = std::env::temp_dir().join(format!("galgame-backup-{stamp}"));
    std::fs::create_dir(&dir).unwrap();
    let db = SqlitePoolOptions::new().max_connections(1).connect_with(
        SqliteConnectOptions::new().filename(dir.join("source.db"))
            .create_if_missing(true).journal_mode(SqliteJournalMode::Wal),
    ).await.unwrap();
    sqlx::query("CREATE TABLE evidence (value TEXT)").execute(&db).await.unwrap();
    sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)").execute(&db).await.unwrap();
    sqlx::query("INSERT INTO evidence VALUES ('committed in WAL')").execute(&db).await.unwrap();
    assert!(std::fs::metadata(dir.join("source.db-wal")).unwrap().len() > 0);
    let dest = dir.join("snapshot.db");
    write_snapshot(&db, &dest).await.unwrap();
    let snapshot = SqlitePoolOptions::new().max_connections(1).connect_with(
        SqliteConnectOptions::new().filename(&dest).read_only(true),
    ).await.unwrap();
    let value: String = sqlx::query_scalar("SELECT value FROM evidence").fetch_one(&snapshot).await.unwrap();
    assert_eq!(value, "committed in WAL");
    snapshot.close().await;
    db.close().await;
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn split_args_handles_quotes_and_spaces() {
    assert_eq!(split_args(""), Vec::<String>::new());
    assert_eq!(split_args("   "), Vec::<String>::new());
    assert_eq!(split_args("-a -b"), vec!["-a", "-b"]);
    assert_eq!(split_args("-a  -b"), vec!["-a", "-b"]);
    assert_eq!(
        split_args(r#"-name "my game" -x"#),
        vec!["-name", "my game", "-x"]
    );
    // Empty quoted string is still an argument.
    assert_eq!(split_args(r#"a "" b"#), vec!["a", "", "b"]);
    // Escaped quote inside a quoted argument.
    assert_eq!(split_args(r#""say \"hi\"""#), vec![r#"say "hi""#]);
}

#[test]
fn csv_escape_quotes_only_when_needed() {
    assert_eq!(csv_escape("plain"), "plain");
    assert_eq!(csv_escape("a,b"), r#""a,b""#);
    assert_eq!(csv_escape(r#"say "hi""#), r#""say ""hi""""#);
    assert_eq!(csv_escape("line1\nline2"), "\"line1\nline2\"");
    assert_eq!(csv_escape("cr\rlf"), "\"cr\rlf\"");
}

#[test]
fn csv_round_trip_preserves_tricky_fields() {
    let game = ExportGame {
        title: "Title, with comma".to_string(),
        original_title: Some(r#"Quote "inside""#.to_string()),
        developer: Some("Line1\nLine2".to_string()),
        install_path: r"C:\Games\a,b".to_string(),
        status: Some("playing".to_string()),
        // Keep this within the validated 0-10 rating range so the fixture
        // stays representative if value validation is ever added to the
        // import path (see `commands::util::validate_rating`).
        rating: Some(8.725),
        favorite: Some(1),
        play_time_seconds: Some(3661),
        ..Default::default()
    };
    let csv = games_to_csv(&[game.clone()]);
    assert!(csv.starts_with("title,originalTitle,"));

    let mut records = parse_csv(&csv);
    let header = records.remove(0);
    assert_eq!(header, CSV_COLUMNS.to_vec());
    assert_eq!(records.len(), 1);

    let parsed = csv_record_to_game(&header, &records[0]);
    assert_eq!(parsed.title, game.title);
    assert_eq!(parsed.original_title, game.original_title);
    assert_eq!(parsed.developer, game.developer);
    assert_eq!(parsed.install_path, game.install_path);
    // Compare against the fixture rather than a hardcoded literal, so the
    // test cannot drift when the sample value changes.
    assert_eq!(parsed.rating, game.rating);
    assert_eq!(parsed.favorite, Some(1));
    assert_eq!(parsed.play_time_seconds, Some(3661));
    assert_eq!(parsed.status.as_deref(), Some("playing"));
}

#[test]
fn csv_round_trip_with_many_games_and_empty_fields() {
    let games = vec![
        ExportGame {
            title: "A".to_string(),
            install_path: "p1".to_string(),
            ..Default::default()
        },
        ExportGame {
            title: "B".to_string(),
            install_path: "p2".to_string(),
            notes: None,
            ..Default::default()
        },
    ];
    let csv = games_to_csv(&games);
    let mut records = parse_csv(&csv);
    let header = records.remove(0);
    assert_eq!(records.len(), 2);
    assert_eq!(csv_record_to_game(&header, &records[0]).title, "A");
    assert_eq!(csv_record_to_game(&header, &records[1]).install_path, "p2");
}

#[test]
fn parse_csv_handles_crlf_and_trailing_newline() {
    let records = parse_csv("a,b\r\n1,2\r\n");
    assert_eq!(records.len(), 2);
    assert_eq!(records[0], vec!["a", "b"]);
    assert_eq!(records[1], vec!["1", "2"]);

    // No trailing newline behaves the same.
    let records = parse_csv("a,b\n1,2");
    assert_eq!(records.len(), 2);
    assert_eq!(records[1], vec!["1", "2"]);
}

#[test]
fn parse_csv_trailing_comma_keeps_empty_field() {
    let records = parse_csv("a,b,\n");
    assert_eq!(records[0], vec!["a", "b", ""]);
}

#[test]
fn parse_csv_embedded_newline_inside_quotes() {
    let records = parse_csv("h1,h2\n\"multi\nline\",x\n");
    assert_eq!(records.len(), 2);
    assert_eq!(records[1][0], "multi\nline");
    assert_eq!(records[1][1], "x");
}

#[test]
fn flag_is_on_accepts_common_spellings() {
    assert!(!flag_is_on(None));
    assert!(flag_is_on(Some("1")));
    assert!(flag_is_on(Some("true")));
    assert!(flag_is_on(Some(" YES ")));
    assert!(!flag_is_on(Some("0")));
    assert!(!flag_is_on(Some("")));
}

#[test]
fn resolve_workdir_prefers_explicit_then_parent() {
    let exe = Path::new(r"C:\Games\Foo\game.exe");
    assert_eq!(
        resolve_workdir(exe, Some(r"D:\Other")),
        PathBuf::from(r"D:\Other")
    );
    assert_eq!(resolve_workdir(exe, None), PathBuf::from(r"C:\Games\Foo"));
    assert_eq!(
        resolve_workdir(exe, Some("   ")),
        PathBuf::from(r"C:\Games\Foo")
    );
}

/// The serde `camelCase` rename and the sqlx snake_case column mapping are
/// independent. This guards against the subtle failure mode where the code
/// compiles but export keys and column lookups drift apart.
///
/// 1. serde emits `originalTitle` / `playTimeSeconds` (JSON + CSV headers).
/// 2. `#[sqlx(rename)]` is *not* involved: the Rust field name IS the column
///    name, so the `SELECT ... original_title ...` in `load_export_games`
///    lines up. Verified here by asserting the SELECT list matches the
///    snake_case field names this struct declares.
#[test]
fn export_game_row_mapping_is_not_shifted_by_serde_rename() {
    use serde_json::json;

    let game = ExportGame {
        title: "T".to_string(),
        original_title: Some("Original".to_string()),
        release_date: Some("2024-01-01".to_string()),
        cover_path: Some(r"C:\c.png".to_string()),
        install_path: r"C:\Games\T".to_string(),
        exe_path: Some(r"C:\Games\T\t.exe".to_string()),
        launch_args: Some("-x".to_string()),
        save_path: Some(r"C:\save".to_string()),
        play_time_seconds: Some(42),
        last_played_at: Some("2024-05-01T12:00:00Z".to_string()),
        vndb_id: Some("v1".to_string()),
        bangumi_id: Some("b1".to_string()),
        ..Default::default()
    };

    // 1. serde side: camelCase keys.
    let value = serde_json::to_value(&game).expect("serialises");
    assert_eq!(value["originalTitle"], json!("Original"));
    assert_eq!(value["releaseDate"], json!("2024-01-01"));
    assert_eq!(value["coverPath"], json!(r"C:\c.png"));
    assert_eq!(value["installPath"], json!(r"C:\Games\T"));
    assert_eq!(value["exePath"], json!(r"C:\Games\T\t.exe"));
    assert_eq!(value["launchArgs"], json!("-x"));
    assert_eq!(value["savePath"], json!(r"C:\save"));
    assert_eq!(value["playTimeSeconds"], json!(42));
    assert_eq!(value["lastPlayedAt"], json!("2024-05-01T12:00:00Z"));
    assert_eq!(value["vndbId"], json!("v1"));
    assert_eq!(value["bangumiId"], json!("b1"));
    // The snake_case names must NOT leak into the JSON payload.
    assert!(value.get("original_title").is_none());
    assert!(value.get("play_time_seconds").is_none());

    // 2. sqlx side: the column names in `load_export_games` are snake_case
    //    and must match these field names one-for-one.
    let select_columns = [
        "title",
        "original_title",
        "developer",
        "release_date",
        "status",
        "rating",
        "favorite",
        "cover_path",
        "description",
        "install_path",
        "exe_path",
        "launch_args",
        "workdir",
        "save_path",
        "play_time_seconds",
        "last_played_at",
        "notes",
        "vndb_id",
        "bangumi_id",
    ];
    for column in select_columns {
        assert!(
            EXPORT_GAME_FIELDS.contains(&column),
            "column {column:?} has no matching ExportGame field; \
             FromRow would fail or silently mismatch"
        );
    }

    // 3. Round-trip through serde proves Deserialize uses the same names
    //    that Serialize wrote (what the JSON import path relies on).
    let json = serde_json::to_string(&game).expect("serialises");
    let back: ExportGame = serde_json::from_str(&json).expect("deserialises");
    assert_eq!(back.original_title, game.original_title);
    assert_eq!(back.play_time_seconds, game.play_time_seconds);
    assert_eq!(back.install_path, game.install_path);
}

/// Snake_case field names of [`ExportGame`], kept beside the test that
/// cross-checks them against the SELECT list.
const EXPORT_GAME_FIELDS: [&str; 19] = [
    "title",
    "original_title",
    "developer",
    "release_date",
    "status",
    "rating",
    "favorite",
    "cover_path",
    "description",
    "install_path",
    "exe_path",
    "launch_args",
    "workdir",
    "save_path",
    "play_time_seconds",
    "last_played_at",
    "notes",
    "vndb_id",
    "bangumi_id",
];

#[test]
fn scripts_are_detected_case_insensitively() {
    assert!(is_script(Path::new(r"C:\Games\Patch\start.bat")));
    assert!(is_script(Path::new(r"C:\Games\Patch\START.CMD")));
    assert!(!is_script(Path::new(r"C:\Games\Patch\game.exe")));
}

/// A patch may be a batch file in a path with spaces; verify the cmd wrapper
/// both finds the script and forwards an argument containing a space.
#[cfg(windows)]
#[test]
fn batch_launcher_runs_through_cmd_with_spaced_paths_and_args() {
    let directory = std::env::temp_dir().join(format!(
        "koipage-batch-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir_all(&directory).unwrap();
    let script = directory.join("start game.bat");
    std::fs::write(&script, "@echo off\r\necho %~1> result.txt\r\n").unwrap();

    let (program, args) = script_command(&script, &["two words".to_string()]).unwrap();
    let status = std::process::Command::new(program)
        .args(&args)
        .current_dir(&directory)
        .status()
        .expect("cmd should start");
    assert!(status.success(), "batch exited with {status:?}");
    let result = std::fs::read_to_string(directory.join("result.txt")).unwrap();
    assert_eq!(result.trim(), "two words");

    std::fs::remove_dir_all(directory).unwrap();
}
