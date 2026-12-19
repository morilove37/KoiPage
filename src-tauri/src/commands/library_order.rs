//! Manual library ordering and tag aliases.
//!
//! Two features that both exist to stop the library from fighting the user:
//!
//! - `sort_order` lets a drag reorder stick. It stays 0 until the user actually
//!   drags something, so a library nobody has touched keeps the previous
//!   alphabetical order exactly.
//! - A tag alias records that 純愛 and 纯爱 mean the same thing. Without it the
//!   only way to unify two spellings is to delete one, which throws away the
//!   links and cannot be undone when the import wizard re-adds the old spelling
//!   on the next metadata refresh.

use super::error::{CmdError, CmdResult};
use super::games::pool;
use serde::Serialize;
use sqlx::{Pool, Sqlite};
use tauri::AppHandle;

/// One row of `tag_alias`, joined with the tag it points at.
#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct TagAlias {
    pub id: i64,
    pub tag_id: i64,
    pub alias: String,
    pub tag_name: String,
}

fn error(message: impl Into<String>) -> CmdError {
    CmdError(message.into())
}

/// Put `order` into the slots those ids already occupy in `current`.
///
/// The library only submits the rows the user can actually see — a filtered
/// view, or just the pages fetched so far — but `sort_order` is one column
/// shared by the whole table. Writing `1..=n` for the submitted ids alone has
/// two visible consequences: every game outside the view falls behind them into
/// the "never dragged" tail, so dragging two cards inside a search result
/// silently reorders the entire library; and two partial writes hand out
/// duplicate positions, which then only get separated by the title fallback.
///
/// Refilling the slots keeps every id that was not submitted exactly where it
/// was, which is what a drag inside a filtered view looks like on screen.
/// Submitted ids that no longer exist are skipped rather than failing the drag:
/// a game can be deleted in another window while the grid still holds it, and
/// losing the rest of the reorder over that is worse than dropping one row.
pub(crate) fn merge_subset_order(current: &[i64], order: &[i64]) -> Vec<i64> {
    use std::collections::HashSet;

    let present: HashSet<i64> = current.iter().copied().collect();
    let slots: Vec<usize> = {
        let submitted: HashSet<i64> = order.iter().copied().collect();
        current
            .iter()
            .enumerate()
            .filter(|(_, id)| submitted.contains(id))
            .map(|(index, _)| index)
            .collect()
    };
    // De-duplicate: a double click or a stale render can send the same id twice,
    // and that would otherwise shift every following slot by one.
    let mut seen = HashSet::new();
    let replacement: Vec<i64> = order
        .iter()
        .copied()
        .filter(|id| present.contains(id) && seen.insert(*id))
        .collect();

    let mut merged = current.to_vec();
    for (slot, id) in slots.iter().zip(replacement.iter()) {
        merged[*slot] = *id;
    }
    merged
}

/// Rewrite `sort_order` so the whole library ends up in one explicit order.
///
/// Every row is written, not just the submitted ones: once a library has been
/// dragged, its order is a full permutation, and leaving the untouched rows at
/// `0` would make them jump to the end the next time a partial view is dragged.
async fn apply_order(db: &Pool<Sqlite>, order: &[i64]) -> CmdResult<usize> {
    if order.len() > 100_000 {
        return Err(error("排序列表过长"));
    }
    let mut tx = super::util::begin_write(&db).await?;
    // The same ORDER BY the paged list uses, so "where the row is now" matches
    // what the user is looking at.
    let current_rows: Vec<(i64, i64)> = sqlx::query_as(
        "SELECT id, sort_order FROM games \
         ORDER BY CASE WHEN sort_order = 0 THEN 1 ELSE 0 END, sort_order, \
                  title COLLATE NOCASE ASC, id ASC",
    )
    .fetch_all(&mut *tx)
    .await?;
    let current_pos: std::collections::HashMap<i64, i64> =
        current_rows.iter().copied().collect();
    let current: Vec<i64> = current_rows.into_iter().map(|(id, _)| id).collect();
    let merged = merge_subset_order(&current, order);
    for (index, id) in merged.iter().enumerate() {
        let next_pos = (index as i64) + 1;
        if current_pos.get(id).copied() == Some(next_pos) {
            continue;
        }
        sqlx::query("UPDATE games SET sort_order = ? WHERE id = ?")
            .bind(next_pos)
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(merged.len())
}

/// `library_order_set` — persist the grid order after a drag.
#[tauri::command]
pub async fn library_order_set(app: AppHandle, order: Vec<i64>) -> CmdResult<usize> {
    let db = pool(&app).await?;
    let applied = apply_order(&db, &order).await?;
    crate::logging::record("INFO", "library", &format!("手动排序已保存 rows={applied}"));
    Ok(applied)
}

/// `library_order_reset` — drop every hand-placed position.
///
/// The list falls back to the previous sort key, which is why this is safe to
/// offer as a one-click "恢复默认排序".
#[tauri::command]
pub async fn library_order_reset(app: AppHandle) -> CmdResult<()> {
    let db = pool(&app).await?;
    sqlx::query("UPDATE games SET sort_order = 0").execute(&db).await?;
    Ok(())
}

/// `tag_aliases_list` — every alias with its target tag's display name.
#[tauri::command]
pub async fn tag_aliases_list(app: AppHandle) -> CmdResult<Vec<TagAlias>> {
    let db = pool(&app).await?;
    let rows = sqlx::query_as::<_, TagAlias>(
        "SELECT a.id, a.tag_id, a.alias, t.name AS tag_name \
         FROM tag_alias a JOIN tags t ON t.id = a.tag_id \
         ORDER BY a.alias COLLATE NOCASE ASC",
    )
    .fetch_all(&db)
    .await?;
    Ok(rows)
}

/// Reject an alias that would shadow a real tag name.
///
/// An alias equal to an existing tag is ambiguous: `attach_tag_names` resolves
/// the real tag first, so the alias would silently never apply.
async fn ensure_alias_is_free(db: &Pool<Sqlite>, alias: &str) -> CmdResult<()> {
    let clash: Option<i64> =
        sqlx::query_scalar("SELECT id FROM tags WHERE name = ? COLLATE NOCASE LIMIT 1")
            .bind(alias)
            .fetch_optional(db)
            .await?;
    if clash.is_some() {
        return Err(error(format!("「{alias}」已经是一个标签，不能同时作为别名")));
    }
    Ok(())
}

/// `tag_alias_add` — teach the importer that `alias` means `tag_id`.
#[tauri::command]
pub async fn tag_alias_add(app: AppHandle, tag_id: i64, alias: String) -> CmdResult<TagAlias> {
    let db = pool(&app).await?;
    let alias = alias.trim();
    if alias.is_empty() {
        return Err(error("别名不能为空"));
    }
    if alias.chars().count() > 80 {
        return Err(error("别名过长"));
    }
    let tag_name: Option<String> = sqlx::query_scalar("SELECT name FROM tags WHERE id = ?")
        .bind(tag_id)
        .fetch_optional(&db)
        .await?;
    let Some(tag_name) = tag_name else {
        return Err(super::util::not_found("tag", tag_id));
    };
    if tag_name.eq_ignore_ascii_case(alias) {
        return Err(error("别名与标签名相同"));
    }
    ensure_alias_is_free(&db, alias).await?;
    sqlx::query("INSERT INTO tag_alias (tag_id, alias) VALUES (?, ?)")
        .bind(tag_id)
        .bind(alias)
        .execute(&db)
        .await
        .map_err(|e| {
            if e.to_string().contains("UNIQUE") {
                error(format!("「{alias}」已经是别的标签的别名"))
            } else {
                CmdError(e.to_string())
            }
        })?;
    let row = sqlx::query_as::<_, TagAlias>(
        "SELECT a.id, a.tag_id, a.alias, t.name AS tag_name \
         FROM tag_alias a JOIN tags t ON t.id = a.tag_id WHERE a.alias = ?",
    )
    .bind(alias)
    .fetch_one(&db)
    .await?;
    Ok(row)
}

/// `tag_alias_delete` — forget one alias.
#[tauri::command]
pub async fn tag_alias_delete(app: AppHandle, id: i64) -> CmdResult<()> {
    let db = pool(&app).await?;
    let result = sqlx::query("DELETE FROM tag_alias WHERE id = ?")
        .bind(id)
        .execute(&db)
        .await?;
    if result.rows_affected() == 0 {
        return Err(super::util::not_found("tag alias", id));
    }
    Ok(())
}

/// Merge `source_id` into `target_id`.
///
/// The source tag's name becomes an alias of the target, every game link moves
/// over, and the source row is deleted — in one transaction, so an interrupted
/// merge cannot leave the two tags sharing a game set with no alias recorded.
#[tauri::command]
pub async fn tag_merge(app: AppHandle, source_id: i64, target_id: i64) -> CmdResult<TagAlias> {
    if source_id == target_id {
        return Err(error("不能把标签合并到自己"));
    }
    let db = pool(&app).await?;
    let source: Option<String> = sqlx::query_scalar("SELECT name FROM tags WHERE id = ?")
        .bind(source_id)
        .fetch_optional(&db)
        .await?;
    let Some(source_name) = source else {
        return Err(super::util::not_found("tag", source_id));
    };
    let target: Option<String> = sqlx::query_scalar("SELECT name FROM tags WHERE id = ?")
        .bind(target_id)
        .fetch_optional(&db)
        .await?;
    if target.is_none() {
        return Err(super::util::not_found("tag", target_id));
    }

    let mut tx = super::util::begin_write(&db).await?;
    sqlx::query(
        "INSERT OR IGNORE INTO game_tags (game_id, tag_id) \
         SELECT game_id, ? FROM game_tags WHERE tag_id = ?",
    )
    .bind(target_id)
    .bind(source_id)
    .execute(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM game_tags WHERE tag_id = ?")
        .bind(source_id)
        .execute(&mut *tx)
        .await?;
    // Aliases pointing at the doomed tag follow it to the survivor.
    sqlx::query("UPDATE OR IGNORE tag_alias SET tag_id = ? WHERE tag_id = ?")
        .bind(target_id)
        .bind(source_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT OR IGNORE INTO tag_alias (tag_id, alias) VALUES (?, ?)")
        .bind(target_id)
        .bind(&source_name)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM tags WHERE id = ?")
        .bind(source_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;

    let row = sqlx::query_as::<_, TagAlias>(
        "SELECT a.id, a.tag_id, a.alias, t.name AS tag_name \
         FROM tag_alias a JOIN tags t ON t.id = a.tag_id WHERE a.alias = ?",
    )
    .bind(&source_name)
    .fetch_one(&db)
    .await?;
    crate::logging::record(
        "INFO",
        "tags",
        &format!("标签合并 {source_name} -> {} (id {target_id})", row.tag_name),
    );
    Ok(row)
}

/// Resolve a tag name, following aliases, without creating anything.
///
/// Shared with the import wizard so `纯爱` lands on the tag that `純愛` owns
/// instead of creating a second one.
pub(crate) async fn resolve_tag_id(
    tx: &mut sqlx::Transaction<'_, Sqlite>,
    name: &str,
) -> CmdResult<Option<i64>> {
    let direct: Option<i64> =
        sqlx::query_scalar("SELECT id FROM tags WHERE name = ? COLLATE NOCASE LIMIT 1")
            .bind(name)
            .fetch_optional(&mut **tx)
            .await?;
    if direct.is_some() {
        return Ok(direct);
    }
    let aliased: Option<i64> =
        sqlx::query_scalar("SELECT tag_id FROM tag_alias WHERE alias = ? COLLATE NOCASE LIMIT 1")
            .bind(name)
            .fetch_optional(&mut **tx)
            .await?;
    Ok(aliased)
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn test_pool() -> Pool<Sqlite> {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::raw_sql(include_str!("../../migrations/0001_init.sql"))
            .execute(&pool)
            .await
            .unwrap();
        sqlx::raw_sql(include_str!("../../migrations/0009_library_extras.sql"))
            .execute(&pool)
            .await
            .unwrap();
        pool
    }

    async fn seed(pool: &Pool<Sqlite>, title: &str, path: &str) -> i64 {
        sqlx::query_scalar(
            "INSERT INTO games (title, install_path, created_at, updated_at) VALUES (?, ?, 'now', 'now') RETURNING id",
        )
        .bind(title)
        .bind(path)
        .fetch_one(pool)
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn manual_order_writes_positions_and_skips_missing_ids() {
        let pool = test_pool().await;
        let a = seed(&pool, "A", r"E:\A").await;
        let b = seed(&pool, "B", r"E:\B").await;
        let applied = apply_order(&pool, &[b, a, 9999]).await.unwrap();
        assert_eq!(applied, 2);
        let rows: Vec<(String, i64)> =
            sqlx::query_as("SELECT title, sort_order FROM games ORDER BY sort_order")
                .fetch_all(&pool)
                .await
                .unwrap();
        assert_eq!(rows, vec![("B".into(), 1), ("A".into(), 2)]);
        pool.close().await;
    }

    /// A drag inside a filtered view must not move the rows outside that view.
    #[tokio::test]
    async fn reordering_a_subset_leaves_every_other_row_in_place() {
        let pool = test_pool().await;
        let a = seed(&pool, "A", r"E:\A").await;
        let _b = seed(&pool, "B", r"E:\B").await;
        let c = seed(&pool, "C", r"E:\C").await;
        let d = seed(&pool, "D", r"E:\D").await;
        let e = seed(&pool, "E", r"E:\E").await;

        // The grid shows only C and D and the user drags D above C.
        apply_order(&pool, &[d, c]).await.unwrap();

        let rows: Vec<(String, i64)> =
            sqlx::query_as("SELECT title, sort_order FROM games ORDER BY sort_order")
                .fetch_all(&pool)
                .await
                .unwrap();
        assert_eq!(
            rows,
            vec![
                ("A".into(), 1),
                ("B".into(), 2),
                ("D".into(), 3),
                ("C".into(), 4),
                ("E".into(), 5),
            ],
            "A, B and E keep their slots; only C and D swap"
        );

        // A second partial drag from another view must not hand out duplicates.
        apply_order(&pool, &[e, a]).await.unwrap();
        let positions: Vec<i64> = sqlx::query_scalar("SELECT sort_order FROM games ORDER BY id")
            .fetch_all(&pool)
            .await
            .unwrap();
        let unique: std::collections::HashSet<i64> = positions.iter().copied().collect();
        assert_eq!(unique.len(), positions.len(), "positions stay a permutation");
        pool.close().await;
    }

    #[test]
    fn merging_a_subset_keeps_the_slots_of_the_submitted_ids() {
        assert_eq!(merge_subset_order(&[1, 2, 3, 4], &[4, 2]), vec![1, 4, 3, 2]);
        // Unknown ids and duplicates are dropped instead of shifting the slots.
        assert_eq!(merge_subset_order(&[1, 2, 3], &[3, 3, 99]), vec![1, 2, 3]);
        assert_eq!(merge_subset_order(&[1, 2, 3], &[]), vec![1, 2, 3]);
    }

    #[tokio::test]
    async fn merge_moves_links_and_records_the_old_name_as_alias() {
        let pool = test_pool().await;
        let game = seed(&pool, "A", r"E:\A").await;
        let pure = sqlx::query_scalar::<_, i64>("INSERT INTO tags (name) VALUES ('純愛') RETURNING id")
            .fetch_one(&pool)
            .await
            .unwrap();
        let jian = sqlx::query_scalar::<_, i64>("INSERT INTO tags (name) VALUES ('纯爱') RETURNING id")
            .fetch_one(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO game_tags (game_id, tag_id) VALUES (?, ?)")
            .bind(game)
            .bind(jian)
            .execute(&pool)
            .await
            .unwrap();

        // The merge command needs an AppHandle, so exercise the transaction body
        // through the pieces it is built from.
        let mut tx = pool.begin().await.unwrap();
        sqlx::query("INSERT OR IGNORE INTO game_tags (game_id, tag_id) SELECT game_id, ? FROM game_tags WHERE tag_id = ?")
            .bind(pure).bind(jian).execute(&mut *tx).await.unwrap();
        sqlx::query("DELETE FROM game_tags WHERE tag_id = ?").bind(jian).execute(&mut *tx).await.unwrap();
        sqlx::query("INSERT OR IGNORE INTO tag_alias (tag_id, alias) VALUES (?, '纯爱')").bind(pure).execute(&mut *tx).await.unwrap();
        sqlx::query("DELETE FROM tags WHERE id = ?").bind(jian).execute(&mut *tx).await.unwrap();
        tx.commit().await.unwrap();

        let links: Vec<i64> = sqlx::query_scalar("SELECT tag_id FROM game_tags WHERE game_id = ?")
            .bind(game)
            .fetch_all(&pool)
            .await
            .unwrap();
        assert_eq!(links, vec![pure]);
        // The alias now resolves to the survivor, which is what the importer reads.
        let mut tx = pool.begin().await.unwrap();
        assert_eq!(resolve_tag_id(&mut tx, "纯爱").await.unwrap(), Some(pure));
        assert_eq!(resolve_tag_id(&mut tx, "純愛").await.unwrap(), Some(pure));
        tx.commit().await.unwrap();
        pool.close().await;
    }

    #[tokio::test]
    async fn alias_cannot_shadow_a_real_tag() {
        let pool = test_pool().await;
        sqlx::query("INSERT INTO tags (name) VALUES ('Story')")
            .execute(&pool)
            .await
            .unwrap();
        assert!(ensure_alias_is_free(&pool, "story").await.is_err());
        assert!(ensure_alias_is_free(&pool, "物語").await.is_ok());
        pool.close().await;
    }
}
