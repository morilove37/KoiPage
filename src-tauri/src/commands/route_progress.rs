//! Route / ending tracking per game.
//!
//! A 分岐型 visual novel is played as several routes, and the library's single
//! `status` column cannot say "走完了 真琴线，还差 一条". This table holds one row per
//! (route, ending) pair so the detail page can show a checklist and the home page
//! can compute how much of the game is actually seen.
//!
//! `ending` is part of the uniqueness key on purpose: 真琴线 / 结局 A and 真琴线 /
//! 结局 B are two distinct facts, and collapsing them would make the checklist
//! unable to represent a route with multiple ends.

use super::error::{CmdError, CmdResult};
use super::games::pool;
use serde::{Deserialize, Serialize};
use tauri::AppHandle;

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct RouteProgress {
    pub id: i64,
    pub game_id: i64,
    pub route: String,
    pub ending: String,
    pub achieved_at: Option<String>,
    pub notes: Option<String>,
    pub position: i64,
}

/// Payload for creating or updating one row.
///
/// `id` absent means insert; present means update that row in place, which keeps
/// the drag position and the created time when only the note changes.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RouteInput {
    pub id: Option<i64>,
    pub route: String,
    #[serde(default)]
    pub ending: String,
    #[serde(default)]
    pub achieved_at: Option<String>,
    #[serde(default)]
    pub notes: Option<String>,
}

fn error(message: impl Into<String>) -> CmdError {
    CmdError(message.into())
}

fn trimmed(value: &str, field: &str, max: usize) -> CmdResult<String> {
    let value = value.trim();
    if value.is_empty() {
        return Err(error(format!("{field}不能为空")));
    }
    if value.chars().count() > max {
        return Err(error(format!("{field}过长")));
    }
    Ok(value.to_string())
}

/// `route_progress_list` — every route recorded for one game, in display order.
#[tauri::command]
pub async fn route_progress_list(app: AppHandle, game_id: i64) -> CmdResult<Vec<RouteProgress>> {
    let db = pool(&app).await?;
    let rows = sqlx::query_as::<_, RouteProgress>(
        "SELECT id, game_id, route, ending, achieved_at, notes, position \
         FROM route_progress WHERE game_id = ? ORDER BY position, id",
    )
    .bind(game_id)
    .fetch_all(&db)
    .await?;
    Ok(rows)
}

/// `route_progress_save` — insert a new route or update an existing one.
///
/// The unique key is (game, route, ending); a duplicate is reported rather than
/// silently overwritten, because "same route, same ending" can only mean the
/// checklist already contains it.
#[tauri::command]
pub async fn route_progress_save(
    app: AppHandle,
    game_id: i64,
    input: RouteInput,
) -> CmdResult<RouteProgress> {
    let route = trimmed(&input.route, "路线名称", 120)?;
    let ending = input.ending.trim().to_string();
    if ending.chars().count() > 120 {
        return Err(error("结局名称过长"));
    }
    let notes = input
        .notes
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|value| value.chars().take(2000).collect::<String>());
    let achieved = match input.achieved_at.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
        Some(value) => {
            super::util::validate_iso8601(value, "达成时间")?;
            Some(value.to_string())
        }
        None => None,
    };

    let db = pool(&app).await?;
    let exists: Option<i64> = sqlx::query_scalar("SELECT id FROM games WHERE id = ?")
        .bind(game_id)
        .fetch_optional(&db)
        .await?;
    if exists.is_none() {
        return Err(super::util::not_found("game", game_id));
    }

    let id = match input.id {
        Some(id) => {
            let result = sqlx::query(
                "UPDATE route_progress SET route = ?, ending = ?, achieved_at = ?, notes = ? \
                 WHERE id = ? AND game_id = ?",
            )
            .bind(&route)
            .bind(&ending)
            .bind(&achieved)
            .bind(&notes)
            .bind(id)
            .bind(game_id)
            .execute(&db)
            .await
            .map_err(duplicate)?;
            if result.rows_affected() == 0 {
                return Err(super::util::not_found("route progress", id));
            }
            id
        }
        None => {
            // New rows go to the end of the checklist instead of position 0, which
            // would sort them ahead of everything the user already arranged.
            let next: i64 = sqlx::query_scalar(
                "SELECT COALESCE(MAX(position), 0) + 1 FROM route_progress WHERE game_id = ?",
            )
            .bind(game_id)
            .fetch_one(&db)
            .await?;
            sqlx::query_scalar::<_, i64>(
                "INSERT INTO route_progress (game_id, route, ending, achieved_at, notes, position) \
                 VALUES (?, ?, ?, ?, ?, ?) RETURNING id",
            )
            .bind(game_id)
            .bind(&route)
            .bind(&ending)
            .bind(&achieved)
            .bind(&notes)
            .bind(next)
            .fetch_one(&db)
            .await
            .map_err(duplicate)?
        }
    };

    let row = sqlx::query_as::<_, RouteProgress>(
        "SELECT id, game_id, route, ending, achieved_at, notes, position \
         FROM route_progress WHERE id = ?",
    )
    .bind(id)
    .fetch_one(&db)
    .await?;
    Ok(row)
}

fn duplicate(e: sqlx::Error) -> CmdError {
    if e.to_string().contains("UNIQUE") {
        error("这条路线和结局已经记录过了")
    } else {
        CmdError(e.to_string())
    }
}

/// `route_progress_delete` — remove one checklist row.
#[tauri::command]
pub async fn route_progress_delete(app: AppHandle, id: i64) -> CmdResult<()> {
    let db = pool(&app).await?;
    let result = sqlx::query("DELETE FROM route_progress WHERE id = ?")
        .bind(id)
        .execute(&db)
        .await?;
    if result.rows_affected() == 0 {
        return Err(super::util::not_found("route progress", id));
    }
    Ok(())
}

/// `route_progress_order` — persist a drag reorder of the checklist.
#[tauri::command]
pub async fn route_progress_order(app: AppHandle, game_id: i64, order: Vec<i64>) -> CmdResult<()> {
    if order.len() > 5000 {
        return Err(error("路线列表过长"));
    }
    let db = pool(&app).await?;
    let mut tx = super::util::begin_write(&db).await?;
    for (index, id) in order.iter().enumerate() {
        sqlx::query("UPDATE route_progress SET position = ? WHERE id = ? AND game_id = ?")
            .bind((index as i64) + 1)
            .bind(id)
            .bind(game_id)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(())
}

/// Completion summary used by the library card and the home page.
#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct RouteSummary {
    pub game_id: i64,
    pub routes: i64,
    pub achieved: i64,
}

/// `route_progress_summary` — one row per game that has any route recorded.
///
/// Returned as a whole table rather than per game so the library grid can show
/// progress badges for every card from a single query.
#[tauri::command]
pub async fn route_progress_summary(app: AppHandle) -> CmdResult<Vec<RouteSummary>> {
    let db = pool(&app).await?;
    let rows = sqlx::query_as::<_, RouteSummary>(
        "SELECT game_id, COUNT(*) AS routes, \
                SUM(CASE WHEN achieved_at IS NOT NULL AND achieved_at <> '' THEN 1 ELSE 0 END) AS achieved \
         FROM route_progress GROUP BY game_id ORDER BY game_id",
    )
    .fetch_all(&db)
    .await?;
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::Sqlite;

    async fn test_pool() -> sqlx::Pool<Sqlite> {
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

    #[test]
    fn names_are_trimmed_and_bounded() {
        assert_eq!(trimmed("  真琴线 ", "路线名称", 10).unwrap(), "真琴线");
        assert!(trimmed("   ", "路线名称", 10).is_err());
        assert!(trimmed(&"x".repeat(11), "路线名称", 10).is_err());
    }

    #[tokio::test]
    async fn duplicate_route_and_ending_is_rejected_but_a_second_ending_is_not() {
        let pool = test_pool().await;
        let game: i64 = sqlx::query_scalar(
            "INSERT INTO games (title, install_path, created_at, updated_at) \
             VALUES ('A', 'E:\\A', 'now', 'now') RETURNING id",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        let insert = |ending: &'static str| {
            let pool = pool.clone();
            async move {
                sqlx::query(
                    "INSERT INTO route_progress (game_id, route, ending, position) VALUES (?, '真琴线', ?, 1)",
                )
                .bind(game)
                .bind(ending)
                .execute(&pool)
                .await
            }
        };
        assert!(insert("结局 A").await.is_ok());
        assert!(insert("结局 A").await.is_err());
        assert!(insert("结局 B").await.is_ok());
        pool.close().await;
    }

    #[tokio::test]
    async fn summary_counts_achieved_rows_only() {
        let pool = test_pool().await;
        let game: i64 = sqlx::query_scalar(
            "INSERT INTO games (title, install_path, created_at, updated_at) \
             VALUES ('A', 'E:\\A', 'now', 'now') RETURNING id",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        for (route, achieved) in [("线1", Some("2026-01-01T00:00:00Z")), ("线2", None)] {
            sqlx::query(
                "INSERT INTO route_progress (game_id, route, ending, achieved_at, position) \
                 VALUES (?, ?, '', ?, 1)",
            )
            .bind(game)
            .bind(route)
            .bind(achieved)
            .execute(&pool)
            .await
            .unwrap();
        }
        let row: (i64, i64) = sqlx::query_as(
            "SELECT COUNT(*), SUM(CASE WHEN achieved_at IS NOT NULL AND achieved_at <> '' THEN 1 ELSE 0 END) \
             FROM route_progress WHERE game_id = ?",
        )
        .bind(game)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(row, (2, 1));
        pool.close().await;
    }
}
