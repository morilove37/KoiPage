//! Small helpers shared across command modules.

use sqlx::{Pool, Sqlite};

use super::error::{CmdError, CmdResult};

/// 开一个写事务，用 `BEGIN IMMEDIATE` 而不是 sqlx 默认的延迟 `BEGIN`。
///
/// 延迟事务要到第一条写语句才把读锁升级成写锁。两个延迟事务同时持读锁、又都想
/// 升级时，SQLite 直接返回 `SQLITE_BUSY` 而**不等** `busy_timeout`——真实库上
/// 连点三次「加入待玩」有两次报 `database is locked` 就是这么来的。`IMMEDIATE`
/// 在事务开始时就拿写锁，后来的调用会老实等 `busy_timeout`
/// （见 `data_storage::base_options`，那里设了 10 秒）。
pub async fn begin_write(db: &Pool<Sqlite>) -> CmdResult<sqlx::Transaction<'static, Sqlite>> {
    Ok(db.begin_with("BEGIN IMMEDIATE").await?)
}

/// Current time as an ISO8601 UTC string with a `Z` suffix, second precision.
///
/// The schema stores every timestamp in this format, so all writes go through
/// this helper rather than `SQLite`'s `datetime()` (which emits `YYYY-MM-DD
/// HH:MM:SS` without a timezone).
pub fn now_iso8601() -> String {
    let now = time::OffsetDateTime::now_utc();
    // Both operations below are infallible for a UTC instant, but logging must
    // never be the reason a command panics, so fall back to a manual rendering.
    let second = now.replace_nanosecond(0).unwrap_or(now);
    second
        .format(&time::format_description::well_known::Rfc3339)
        .unwrap_or_else(|_| format!(
            "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z",
            second.year(), u8::from(second.month()), second.day(), second.hour(), second.minute(), second.second()
        ))
}

/// Reject a malformed timestamp before it reaches the database.
pub fn validate_iso8601(value: &str, field: &str) -> CmdResult<()> {
    time::OffsetDateTime::parse(value, &time::format_description::well_known::Rfc3339)
        .map(|_| ())
        .map_err(|e| CmdError(format!("{field} must be an ISO8601 timestamp: {e}")))
}

/// Trim a required string and reject blanks.
pub fn required_string(value: &str, field: &str) -> CmdResult<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(CmdError(format!("{field} must not be empty")));
    }
    Ok(trimmed.to_string())
}

/// Normalise an optional string: trim, then treat blank as absent.
pub fn optional_string(value: Option<String>) -> Option<String> {
    value
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

/// Validate `games.status` against the allowed set.
pub fn validate_status(status: &str) -> CmdResult<String> {
    let status = status.trim();
    if super::model::ALL_STATUSES.contains(&status) {
        Ok(status.to_string())
    } else {
        Err(CmdError(format!(
            "status must be one of {:?}, got {status:?}",
            super::model::ALL_STATUSES
        )))
    }
}

/// Validate a finite 0-10 rating and round to two decimal places.
pub fn validate_rating(rating: Option<f64>) -> CmdResult<Option<f64>> {
    match rating {
        Some(r) if !r.is_finite() || !(0.0..=10.0).contains(&r) => {
            Err(CmdError(format!("rating must be between 0 and 10, got {r}")))
        }
        Some(r) => Ok(Some(crate::rating::round_rating(r))),
        None => Ok(None),
    }
}

/// Validate `scan_roots.max_depth` (>= 1) when present.
pub fn validate_max_depth(max_depth: Option<i64>) -> CmdResult<Option<i64>> {
    match max_depth {
        Some(d) if d < 1 => Err(CmdError(format!("maxDepth must be >= 1, got {d}"))),
        other => Ok(other),
    }
}

/// Map a "no rows" condition to a friendly error.
pub fn not_found(entity: &str, id: i64) -> CmdError {
    CmdError(format!("{entity} {id} not found"))
}
