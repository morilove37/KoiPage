//! Resume points for the soundtrack / PV player.
//!
//! A 40-minute OST disc is the normal case, and closing the player meant
//! starting the track from 0:00 next time. The position is stored per media row
//! rather than per game, so skipping between two tracks on the same album does
//! not overwrite either one's place.
//!
//! Writes are debounced on the frontend (every few seconds plus on pause), so
//! this layer stays a plain upsert.

use super::error::{CmdError, CmdResult};
use super::games::pool;
use serde::Serialize;
use tauri::AppHandle;

/// One saved position, returned with the row so the player can seek before the
/// audio element has loaded metadata.
#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct MediaProgress {
    pub media_id: i64,
    pub position_seconds: f64,
    pub duration_seconds: Option<f64>,
    pub updated_at: String,
}

fn error(message: impl Into<String>) -> CmdError {
    CmdError(message.into())
}

/// Reject a position that could not have come from a real playback clock.
///
/// A NaN reaching the column would poison every comparison afterwards, and the
/// player computes `currentTime` from a media element that can report NaN on a
/// broken decode.
fn sane(value: f64, field: &str) -> CmdResult<f64> {
    if !value.is_finite() || value < 0.0 {
        return Err(error(format!("{field} 不是有效的播放位置")));
    }
    // 100 hours is far past any real track; anything larger is a decode glitch.
    Ok(value.min(360_000.0))
}

/// `media_progress_get` — the saved position for one media row, if any.
#[tauri::command]
pub async fn media_progress_get(app: AppHandle, media_id: i64) -> CmdResult<Option<MediaProgress>> {
    let db = pool(&app).await?;
    let row = sqlx::query_as::<_, MediaProgress>(
        "SELECT media_id, position_seconds, duration_seconds, updated_at \
         FROM media_progress WHERE media_id = ?",
    )
    .bind(media_id)
    .fetch_optional(&db)
    .await?;
    Ok(row)
}

/// `media_progress_save` — record where playback stopped.
#[tauri::command]
pub async fn media_progress_save(
    app: AppHandle,
    media_id: i64,
    position_seconds: f64,
    duration_seconds: Option<f64>,
) -> CmdResult<()> {
    let position = sane(position_seconds, "positionSeconds")?;
    let duration = duration_seconds.map(|value| sane(value, "durationSeconds")).transpose()?;
    let db = pool(&app).await?;
    // A media row that was removed while the player was open should not fail the
    // save: the foreign key would reject it, and the frontend would surface a
    // spurious error on a track the user just deleted.
    let exists: Option<i64> = sqlx::query_scalar("SELECT id FROM game_media WHERE id = ?")
        .bind(media_id)
        .fetch_optional(&db)
        .await?;
    if exists.is_none() {
        return Ok(());
    }
    sqlx::query(
        "INSERT INTO media_progress (media_id, position_seconds, duration_seconds, updated_at) \
         VALUES (?, ?, ?, ?) \
         ON CONFLICT(media_id) DO UPDATE SET \
           position_seconds = excluded.position_seconds, \
           duration_seconds = excluded.duration_seconds, \
           updated_at = excluded.updated_at",
    )
    .bind(media_id)
    .bind(position)
    .bind(duration)
    .bind(super::util::now_iso8601())
    .execute(&db)
    .await?;
    Ok(())
}

/// `media_progress_clear` — forget a position, e.g. after the track finishes.
#[tauri::command]
pub async fn media_progress_clear(app: AppHandle, media_id: i64) -> CmdResult<()> {
    let db = pool(&app).await?;
    sqlx::query("DELETE FROM media_progress WHERE media_id = ?")
        .bind(media_id)
        .execute(&db)
        .await?;
    Ok(())
}

/// `media_progress_list` — every saved position for one game.
///
/// The player loads this once per game so switching tracks is instant instead of
/// one round trip per track.
#[tauri::command]
pub async fn media_progress_list(app: AppHandle, game_id: i64) -> CmdResult<Vec<MediaProgress>> {
    let db = pool(&app).await?;
    let rows = sqlx::query_as::<_, MediaProgress>(
        "SELECT p.media_id, p.position_seconds, p.duration_seconds, p.updated_at \
         FROM media_progress p JOIN game_media m ON m.id = p.media_id \
         WHERE m.game_id = ? ORDER BY p.media_id",
    )
    .bind(game_id)
    .fetch_all(&db)
    .await?;
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn positions_reject_nan_and_clamp_absurd_values() {
        assert!(sane(f64::NAN, "p").is_err());
        assert!(sane(f64::INFINITY, "p").is_err());
        assert!(sane(-1.0, "p").is_err());
        assert_eq!(sane(12.5, "p").unwrap(), 12.5);
        assert_eq!(sane(1e9, "p").unwrap(), 360_000.0);
    }
}
