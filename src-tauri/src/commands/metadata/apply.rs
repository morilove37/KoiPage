use super::*;

/// `metadata_apply` — copy selected metadata onto an existing game.
///
/// Only fields the caller explicitly lists are written, so the user can accept a
/// title while rejecting an upstream description. Tags are looked up by name and
/// created when missing, then merged into the game's existing set rather than
/// replacing it.
/// Text columns to write for the accepted `fields`.
///
/// A field the caller accepted but the provider has no value for is **skipped**,
/// never written as NULL. Applying metadata can therefore only ever *add*
/// information; clearing a column stays the job of the edit form. Binding NULL
/// here would silently destroy a value the user had curated themselves — which
/// is what the first version of this command did.
///
/// Extracted from the command so the rule is testable without a database.
pub(crate) fn text_columns(
    detail: &MetadataDetail,
    fields: &[String],
    preference: TitlePreference,
) -> CmdResult<Vec<(&'static str, String)>> {
    let wants = |name: &str| fields.iter().any(|f| f == name);
    let mut columns: Vec<(&'static str, String)> = Vec::new();
    let resolved_title = resolve_title(detail, preference);

    if wants("title") {
        if resolved_title.trim().is_empty() {
            return Err(CmdError("拒绝应用空标题".to_string()));
        }
        columns.push(("title", resolved_title.clone()));
    }

    // Appended only when the provider actually supplies a non-blank value.
    let mut push = |column: &'static str, value: Option<String>| {
        if let Some(value) = value.filter(|v| !v.trim().is_empty()) {
            columns.push((column, value));
        }
    };

    if wants("original_title") {
        // With a Japanese-first preference the resolved name *is* the original
        // title; writing the same string twice would just be noise.
        let duplicate_of_title =
            wants("title") && resolved_title.trim() == detail.title_original.as_deref().unwrap_or("").trim();
        if !duplicate_of_title {
            push("original_title", detail.title_original.clone());
        }
    }
    if wants("developer") {
        push("developer", detail.developer.clone());
    }
    if wants("release_date") {
        push("release_date", detail.release_date.clone());
    }
    if wants("description") {
        push("description", detail.description.clone());
    }
    if wants("vndb_id") {
        push("vndb_id", detail.vndb_id.clone());
    }
    if wants("bangumi_id") {
        push("bangumi_id", detail.bangumi_id.clone());
    }
    if wants("twodfan_id") {
        push("twodfan_id", detail.twodfan_id.clone());
    }

    Ok(columns)
}

/// Fields the auto-fetch path writes when it is confident about a match.
///
/// The cover is handled separately (it is downloaded, not copied from the
/// detail), and external IDs are included so the links survive for later
/// refreshes and guide/patch lookups.
pub const AUTOFETCH_FIELDS: &[&str] = &[
    "title",
    "original_title",
    "developer",
    "release_date",
    "rating",
    "description",
    "tags",
    "vndb_id",
    "bangumi_id",
    "twodfan_id",
];

/// Write `detail` onto `game_id`, touching only `fields`.
///
/// Shared by the `metadata_apply` command and the auto-fetch batch so both paths
/// write identically — in particular so both inherit the "never write NULL for
/// an absent upstream field" rule from [`text_columns`].
pub(crate) async fn apply_detail(
    pool: &sqlx::Pool<sqlx::Sqlite>,
    game_id: i64,
    detail: &MetadataDetail,
    fields: &[String],
    tag_mode: Option<&str>,
    preference: TitlePreference,
) -> CmdResult<AppliedMetadata> {
    apply_detail_policy(pool, game_id, detail, fields, tag_mode, preference, false).await
}

async fn apply_detail_policy(
    pool: &sqlx::SqlitePool, game_id: i64, detail: &MetadataDetail,
    fields: &[String], tag_mode: Option<&str>, preference: TitlePreference, only_missing: bool,
) -> CmdResult<AppliedMetadata> {
    let wants = |name: &str| fields.iter().any(|f| f == name);
    let now = now_iso8601();

    // Build the update from only the accepted fields, dropping any the provider
    // has no value for. See `text_columns` for why that matters.
    let columns = text_columns(detail, fields, preference)?;

    // A typed binding list keeps the `?` placeholders and the `.bind()` calls in
    // a single ordered walk. Building the SQL by string surgery instead (e.g.
    // splicing a clause in with `replace`) is easy to get subtly wrong.
    enum Binding {
        Text(String),
        Real(f64),
    }

    let mut sets: Vec<String> = Vec::new();
    let mut bindings: Vec<Binding> = Vec::new();

    for (column, value) in columns {
        sets.push(if only_missing {
            format!("{column} = CASE WHEN {column} IS NULL OR TRIM({column}) = '' THEN ? ELSE {column} END")
        } else { format!("{column} = ?") });
        bindings.push(Binding::Text(value));
    }

    if wants("rating") {
        // `rating` is guarded separately: it is numeric, and an upstream with
        // no score must not overwrite a rating the user set.
        if let Some(rating) = crate::commands::util::validate_rating(detail.rating)? {
            sets.push(if only_missing { "rating = COALESCE(rating, ?)" } else { "rating = ?" }.to_string());
            bindings.push(Binding::Real(rating));
        }
    }

    let mut tx = crate::commands::util::begin_write(pool).await?;

    if sets.is_empty() {
        // Nothing to write to the row itself; only tags will change below.
    } else {
        sets.push("updated_at = ?".to_string());
        bindings.push(Binding::Text(now.clone()));

        let query = format!("UPDATE games SET {} WHERE id = ?", sets.join(", "));
        let mut statement = sqlx::query(&query);
        for binding in &bindings {
            statement = match binding {
                Binding::Text(value) => statement.bind(value),
                Binding::Real(value) => statement.bind(value),
            };
        }
        let result = statement.bind(game_id).execute(&mut *tx).await?;
        if result.rows_affected() == 0 {
            return Err(CmdError(format!("游戏 {game_id} 不存在")));
        }
    }

    // Tags: `merge` (default) keeps existing tags and adds new ones; `replace`
    // swaps the whole set for the metadata's.
    let mut tags_added = 0usize;
    if wants("tags") && !detail.tags.is_empty() {
        let replace = tag_mode == Some("replace");
        if replace {
            sqlx::query("DELETE FROM game_tags WHERE game_id = ?")
                .bind(game_id)
                .execute(&mut *tx)
                .await?;
        }
        for name in &detail.tags {
            let trimmed = name.trim();
            if trimmed.is_empty() {
                continue;
            }
            // Resolve aliases first so merged tags map to the canonical tag.
            let tag_id = match crate::commands::library_order::resolve_tag_id(&mut tx, trimmed).await? {
                Some(id) => Some(id),
                None => {
                    sqlx::query("INSERT OR IGNORE INTO tags (name) VALUES (?)")
                        .bind(trimmed)
                        .execute(&mut *tx)
                        .await?;
                    sqlx::query_scalar("SELECT id FROM tags WHERE name = ?")
                        .bind(trimmed)
                        .fetch_optional(&mut *tx)
                        .await?
                }
            };
            if let Some(tag_id) = tag_id {
                let inserted = sqlx::query(
                    "INSERT OR IGNORE INTO game_tags (game_id, tag_id) VALUES (?, ?)",
                )
                .bind(game_id)
                .bind(tag_id)
                .execute(&mut *tx)
                .await?;
                tags_added += inserted.rows_affected() as usize;
            }
        }
    }

    // Keep provider age evidence separate from the user's manual flag. Once a
    // provider identifies an adult work, a later provider cannot downgrade it.
    if let Some(nsfw) = detail.nsfw {
        sqlx::query(
            "INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=CASE WHEN settings.value='1' THEN '1' ELSE excluded.value END",
        )
        .bind(format!("game_nsfw_source:{game_id}"))
        .bind(if nsfw { "1" } else { "0" })
        .execute(&mut *tx)
        .await?;
    }

    tx.commit().await?;

    Ok(AppliedMetadata {
        game_id,
        // Count the columns actually written, not the fields requested: a
        // requested-but-empty field is skipped, and telling the user otherwise
        // would be a lie.
        fields_applied: sets
            .iter()
            .filter(|s| !s.starts_with("updated_at"))
            .count(),
        tags_added,
    })
}

/// Automatic refresh fills blanks; manual confirmation may explicitly overwrite.
pub(super) async fn apply_missing_detail(
    pool: &sqlx::SqlitePool, game_id: i64, detail: &MetadataDetail,
    fields: &[String], preference: TitlePreference,
) -> CmdResult<AppliedMetadata> {
    use sqlx::Row;
    let row = sqlx::query("SELECT title,original_title,developer,release_date,CAST(rating AS REAL) AS rating,description,vndb_id,bangumi_id,twodfan_id FROM games WHERE id=?")
        .bind(game_id).fetch_one(pool).await?;
    let mut missing = Vec::new();
    for field in fields {
        if field == "tags" { missing.push(field.clone()); continue; }
        if !AUTOFETCH_FIELDS.contains(&field.as_str()) { continue; }
        let empty = if field == "rating" {
            row.try_get::<Option<f64>, _>(field.as_str())?.is_none()
        } else {
            row.try_get::<Option<String>, _>(field.as_str())?.is_none_or(|v| v.trim().is_empty())
        };
        if empty { missing.push(field.clone()); }
    }
    apply_detail_policy(pool, game_id, detail, &missing, Some("merge"), preference, true).await
}
