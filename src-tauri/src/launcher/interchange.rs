use super::*;

// ---------------------------------------------------------------------------
// Export / import
// ---------------------------------------------------------------------------

/// Flat, portable representation of a game for JSON/CSV interchange.
///
/// Deliberately not the DB row: `id` and the audit timestamps are dropped so an
/// export can be imported on another machine without id collisions.
///
/// # Field naming
///
/// The Rust fields are **snake_case**, so `sqlx::FromRow` matches them against
/// the snake_case SQL columns directly — no `#[sqlx(rename)]` or SQL aliases are
/// needed. `#[serde(rename_all = "camelCase")]` affects **only** serde (the JSON
/// export and the CSV header row), which is why the JSON keys are camelCase
/// while the column mapping stays trivial. The two concerns are independent;
/// `export_game_row_mapping_is_not_shifted_by_serde_rename` guards this.
#[derive(Debug, Clone, Default, Serialize, Deserialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct ExportGame {
    pub title: String,
    #[serde(default)]
    pub original_title: Option<String>,
    #[serde(default)]
    pub developer: Option<String>,
    #[serde(default)]
    pub release_date: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub rating: Option<f64>,
    #[serde(default)]
    pub favorite: Option<i64>,
    #[serde(default)]
    pub cover_path: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub install_path: String,
    #[serde(default)]
    pub exe_path: Option<String>,
    #[serde(default)]
    pub launch_args: Option<String>,
    #[serde(default)]
    pub workdir: Option<String>,
    #[serde(default)]
    pub save_path: Option<String>,
    #[serde(default)]
    pub play_time_seconds: Option<i64>,
    #[serde(default)]
    pub last_played_at: Option<String>,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default)]
    pub vndb_id: Option<String>,
    #[serde(default)]
    pub bangumi_id: Option<String>,
}

/// Column order for CSV output. Also the header row.
pub(super) const CSV_COLUMNS: [&str; 19] = [
    "title",
    "originalTitle",
    "developer",
    "releaseDate",
    "status",
    "rating",
    "favorite",
    "coverPath",
    "description",
    "installPath",
    "exePath",
    "launchArgs",
    "workdir",
    "savePath",
    "playTimeSeconds",
    "lastPlayedAt",
    "notes",
    "vndbId",
    "bangumiId",
];

fn game_to_csv_row(game: &ExportGame) -> Vec<String> {
    let opt = |v: &Option<String>| v.clone().unwrap_or_default();
    let opt_num = |v: &Option<i64>| v.map(|n| n.to_string()).unwrap_or_default();
    vec![
        game.title.clone(),
        opt(&game.original_title),
        opt(&game.developer),
        opt(&game.release_date),
        opt(&game.status),
        game.rating.map(|rating| rating.to_string()).unwrap_or_default(),
        opt_num(&game.favorite),
        opt(&game.cover_path),
        opt(&game.description),
        game.install_path.clone(),
        opt(&game.exe_path),
        opt(&game.launch_args),
        opt(&game.workdir),
        opt(&game.save_path),
        opt_num(&game.play_time_seconds),
        opt(&game.last_played_at),
        opt(&game.notes),
        opt(&game.vndb_id),
        opt(&game.bangumi_id),
    ]
}

/// Quote one CSV field per RFC 4180.
///
/// A field is quoted when it contains a comma, a double quote, CR or LF. Inner
/// double quotes are doubled. Fields without those characters are emitted
/// verbatim, so plain data stays readable.
pub(super) fn csv_escape(field: &str) -> String {
    let needs_quotes = field.contains(',')
        || field.contains('"')
        || field.contains('\n')
        || field.contains('\r');
    if !needs_quotes {
        return field.to_string();
    }
    let mut out = String::with_capacity(field.len() + 2);
    out.push('"');
    for ch in field.chars() {
        if ch == '"' {
            out.push('"');
        }
        out.push(ch);
    }
    out.push('"');
    out
}

/// Serialise games as an RFC 4180 CSV document (CRLF line endings, trailing
/// newline). Quoting/escaping is handled by [`csv_escape`].
pub fn games_to_csv(games: &[ExportGame]) -> String {
    let mut out = String::new();
    out.push_str(&CSV_COLUMNS.join(","));
    out.push_str("\r\n");
    for game in games {
        let row: Vec<String> = game_to_csv_row(game).iter().map(|f| csv_escape(f)).collect();
        out.push_str(&row.join(","));
        out.push_str("\r\n");
    }
    out
}

/// Parse an RFC 4180 CSV document into records.
///
/// Handles quoted fields containing commas, doubled quotes (`""` → `"`), and
/// embedded CR/LF inside quotes. A bare CR or LF outside quotes ends a record;
/// both `\r\n` and `\n` are accepted, and a trailing newline does not create a
/// spurious empty record.
pub fn parse_csv(input: &str) -> Vec<Vec<String>> {
    let mut records: Vec<Vec<String>> = Vec::new();
    let mut record: Vec<String> = Vec::new();
    let mut field = String::new();
    let mut in_quotes = false;
    // Distinguishes `a,` (two fields, second empty) from `a` (one field).
    let mut field_started = false;

    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        if in_quotes {
            match ch {
                '"' => {
                    if chars.peek() == Some(&'"') {
                        field.push('"');
                        chars.next();
                    } else {
                        in_quotes = false;
                    }
                }
                c => field.push(c),
            }
            continue;
        }

        match ch {
            '"' if field.is_empty() => {
                // Only the first character of a field may open a quoted section.
                in_quotes = true;
                field_started = true;
            }
            ',' => {
                record.push(std::mem::take(&mut field));
                field_started = false;
            }
            '\r' => {
                // Swallow the LF of a CRLF pair.
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                record.push(std::mem::take(&mut field));
                field_started = false;
                records.push(std::mem::take(&mut record));
            }
            '\n' => {
                record.push(std::mem::take(&mut field));
                field_started = false;
                records.push(std::mem::take(&mut record));
            }
            c => {
                field.push(c);
                field_started = true;
            }
        }
    }

    // Flush the final field/record unless the document ended on a newline.
    if field_started || !field.is_empty() || !record.is_empty() {
        record.push(field);
        records.push(record);
    }

    // Drop rows that are completely empty (e.g. blank lines between records).
    records
        .into_iter()
        .filter(|r| !(r.len() == 1 && r[0].is_empty()))
        .collect()
}

pub(super) fn csv_record_to_game(header: &[String], record: &[String]) -> ExportGame {
    let mut game = ExportGame::default();
    let get = |name: &str| -> Option<String> {
        let idx = header.iter().position(|h| h == name)?;
        record
            .get(idx)
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
    };
    let get_num = |name: &str| -> Option<i64> { get(name).and_then(|v| v.parse::<i64>().ok()) };

    game.title = get("title").unwrap_or_default();
    game.original_title = get("originalTitle");
    game.developer = get("developer");
    game.release_date = get("releaseDate");
    game.status = get("status");
    game.rating = get("rating").and_then(|value| value.parse::<f64>().ok());
    game.favorite = get_num("favorite");
    game.cover_path = get("coverPath");
    game.description = get("description");
    game.install_path = get("installPath").unwrap_or_default();
    game.exe_path = get("exePath");
    game.launch_args = get("launchArgs");
    game.workdir = get("workdir");
    game.save_path = get("savePath");
    game.play_time_seconds = get_num("playTimeSeconds");
    game.last_played_at = get("lastPlayedAt");
    game.notes = get("notes");
    game.vndb_id = get("vndbId");
    game.bangumi_id = get("bangumiId");
    game
}

/// Load every game in export form, ordered by title.
pub(super) async fn load_export_games(db: &Pool<Sqlite>) -> CmdResult<Vec<ExportGame>> {
    let rows = sqlx::query_as::<_, ExportGame>(
        "SELECT title, original_title, developer, release_date, status, ROUND(CAST(rating AS REAL) + 1e-12, 2) AS rating, favorite, \
         cover_path, description, install_path, exe_path, launch_args, workdir, save_path, \
         play_time_seconds, last_played_at, notes, vndb_id, bangumi_id FROM games \
         ORDER BY title COLLATE NOCASE ASC, id ASC",
    )
    .fetch_all(db)
    .await?;
    Ok(rows)
}


/// Decode an export file based on its extension: `.json` or `.csv`.
pub(super) fn parse_import_file(path: &Path, contents: &str) -> CmdResult<Vec<ExportGame>> {
    let ext = path
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();

    match ext.as_str() {
        "json" => serde_json::from_str::<Vec<ExportGame>>(contents)
            .map_err(|e| CmdError(format!("解析 JSON 失败: {e}"))),
        "csv" => {
            let mut records = parse_csv(contents);
            if records.is_empty() {
                return Err(CmdError("CSV 文件为空或没有数据行".to_string()));
            }
            let header = records.remove(0);
            Ok(records
                .iter()
                .map(|r| csv_record_to_game(&header, r))
                .collect())
        }
        other => Err(CmdError(format!(
            "不支持的文件类型 {other:?}，请选择 .json 或 .csv 文件"
        ))),
    }
}
