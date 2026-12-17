//! Library-level statistics that span more than one game.
//!
//! Everything here is read-only and computed from `play_sessions` plus the
//! `games` row, so a user who edits history sees the numbers move immediately.
//! The heavy lifting is done in SQL rather than Rust: the tables are indexed on
//! `started_at`, and pulling a year of sessions into memory just to bucket them
//! by day would be slower than letting SQLite group them.
//!
//! 周/月/年环比（`periodCompare` / `periodWindows`）刻意没有对应的命令：
//! `library_calendar(731)` 已经把两年内每天的秒数和次数一次交给前端，再开一个
//! `library_periods` 只会对同一份数据做第二次往返。更重要的是窗口的定义（一周
//! 从周一还是周日算、去年同期怎么对齐）属于展示口径，放在
//! `src/features/insights/insights-model.ts` 里改一处即可，不必前后端同时发版。

use serde::Serialize;
use sqlx::{Pool, Sqlite};
use tauri::AppHandle;

use super::error::{CmdError, CmdResult};
use super::games::pool;

/// Consecutive-day streak information for the play calendar.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Streak {
    /// Days played in a row, counting back from today (or yesterday).
    pub current: i64,
    /// Longest run ever recorded.
    pub best: i64,
    /// Distinct days with at least one session, all time.
    pub active_days: i64,
    /// The day the current run started, `None` when the run is zero.
    pub since: Option<String>,
    /// Today's accumulated play time, in seconds.
    pub today_seconds: i64,
    /// Configured daily goal in minutes; 0 means no goal.
    pub goal_minutes: i64,
}

/// One day of the contribution-style calendar.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarDay {
    /// `YYYY-MM-DD` in local time.
    pub date: String,
    pub seconds: i64,
    pub sessions: i64,
}

/// A year (or any window) summarised for the recap page.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Recap {
    pub year: i64,
    pub sessions: i64,
    pub seconds: i64,
    pub games_played: i64,
    pub games_completed: i64,
    pub games_added: i64,
    pub active_days: i64,
    /// Longest single session, with the game it belonged to.
    pub longest_session_seconds: i64,
    pub longest_session_game: Option<String>,
    /// Most played game of the window.
    pub top_game: Option<String>,
    pub top_game_seconds: i64,
    /// Busiest month (1-12) and its total, for the bar chart.
    pub busiest_month: Option<i64>,
    /// Twelve entries, January first; months with no play are zero.
    pub months: Vec<i64>,
}

/// A developer (or series) with its aggregate counters.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupSummary {
    pub name: String,
    pub games: i64,
    pub completed: i64,
    pub favorite: i64,
    pub seconds: i64,
    pub average_rating: Option<f64>,
    pub first_release: Option<String>,
    pub last_release: Option<String>,
    /// Best cover among the group's games, for the card header.
    pub cover_path: Option<String>,
}

/// One local game that a friend also owns.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OverlapGame {
    pub id: i64,
    pub title: String,
    pub cover_path: Option<String>,
    pub status: String,
    pub play_time_seconds: i64,
    /// `vndb`, `bangumi` or `title` — how the match was made.
    pub matched_by: String,
}

/// `today` in local time as `YYYY-MM-DD`, straight from SQLite.
///
/// Local, not UTC: a session at 23:30 belongs to the day the user experienced,
/// and a UTC day boundary would split an evening in half for most of Asia.
/// Asking SQLite keeps this identical to the `date(started_at, 'localtime')`
/// grouping in [`daily_totals`], so the calendar can never disagree with itself.
async fn local_today(db: &Pool<Sqlite>) -> CmdResult<String> {
    Ok(sqlx::query_scalar("SELECT date('now', 'localtime')")
        .fetch_one(db)
        .await?)
}

/// Days since 1970-01-01 for a civil date (Howard Hinnant's algorithm).
///
/// Hand-rolled because the `time` crate's local-offset support is not compiled
/// in, and because date arithmetic here must not depend on the process timezone
/// at all — the strings are already local by the time they arrive.
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = if year >= 0 { year } else { year - 399 } / 400;
    let year_of_era = year - era * 400;
    let day_of_year = (153 * (if month > 2 { month - 3 } else { month + 9 }) + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

/// Inverse of [`days_from_civil`].
fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let days = days + 719_468;
    let era = if days >= 0 { days } else { days - 146_096 } / 146_097;
    let day_of_era = days - era * 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1460 + day_of_era / 36524 - day_of_era / 146_096) / 365;
    let year = year_of_era + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let mp = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    (if month <= 2 { year + 1 } else { year }, month, day)
}

/// Shift a `YYYY-MM-DD` string by whole days; `None` when it is not a date.
fn shift_date(date: &str, days: i64) -> Option<String> {
    let mut parts = date.split('-');
    let year: i64 = parts.next()?.parse().ok()?;
    let month: i64 = parts.next()?.parse().ok()?;
    let day: i64 = parts.next()?.parse().ok()?;
    if parts.next().is_some() || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let (year, month, day) = civil_from_days(days_from_civil(year, month, day) + days);
    Some(format!("{year:04}-{month:02}-{day:02}"))
}

/// Play time per local day, newest first.
///
/// `date(started_at, 'localtime')` uses the same local zone the UI renders in,
/// which is what keeps the calendar from disagreeing with the session list.
///
/// `since_utc` optionally bounds the scan so the calendar only reads the days
/// it can actually show. `started_at` is UTC, so the caller passes a UTC lower
/// bound a little *earlier* than the first local day it needs; rows are still
/// bucketed by their local date here. When `None` (streaks and recaps that look
/// at all history) the whole table is scanned. Values SQLite cannot parse as a
/// date sort before any bound; those rows have always produced a `NULL` day and
/// were grouped into one bucket the callers never displayed, so excluding them
/// from a bounded scan does not change any visible number.
async fn daily_totals(
    db: &Pool<Sqlite>,
    since_utc: Option<&str>,
) -> CmdResult<Vec<(String, i64, i64)>> {
    let rows: Vec<(String, i64, i64)> = match since_utc {
        Some(since) => {
            sqlx::query_as(
                "SELECT date(started_at, 'localtime') AS day, \
                        CAST(COALESCE(SUM(duration_seconds), 0) AS INTEGER), \
                        COUNT(*) \
                 FROM play_sessions \
                 WHERE started_at IS NOT NULL AND started_at >= ? \
                 GROUP BY day \
                 ORDER BY day DESC",
            )
            .bind(since)
            .fetch_all(db)
            .await?
        }
        None => {
            sqlx::query_as(
                "SELECT date(started_at, 'localtime') AS day, \
                        CAST(COALESCE(SUM(duration_seconds), 0) AS INTEGER), \
                        COUNT(*) \
                 FROM play_sessions \
                 WHERE started_at IS NOT NULL \
                 GROUP BY day \
                 ORDER BY day DESC",
            )
            .fetch_all(db)
            .await?
        }
    };
    Ok(rows)
}

/// Longest run of consecutive days ending today or yesterday.
///
/// Yesterday counts as "still alive": a user who has not played yet today has
/// not broken a streak, and showing 0 every morning would be wrong.
fn streak_from(days: &[String], today: &str) -> (i64, Option<String>) {
    let mut run = 0i64;
    let mut expected = today.to_string();
    let mut since: Option<String> = None;
    // A run that ends yesterday still counts; start the cursor there when today
    // has no play yet.
    if !days.iter().any(|day| day == today) {
        match shift_date(today, -1) {
            Some(yesterday) => expected = yesterday,
            None => return (0, None),
        }
    }
    for day in days {
        if day != &expected {
            break;
        }
        run += 1;
        since = Some(day.clone());
        match shift_date(&expected, -1) {
            Some(previous) => expected = previous,
            None => break,
        }
    }
    (run, since)
}

/// Longest run anywhere in the history, not just the current one.
fn best_streak(days: &[String]) -> i64 {
    let mut best = 0i64;
    let mut run = 0i64;
    let mut previous: Option<String> = None;
    // `days` arrives newest first; walk forward in time to compare neighbours.
    for day in days.iter().rev() {
        let consecutive = previous
            .as_deref()
            .and_then(|last| shift_date(last, 1))
            .is_some_and(|next| &next == day);
        run = if consecutive { run + 1 } else { 1 };
        best = best.max(run);
        previous = Some(day.clone());
    }
    best
}

async fn setting_i64(db: &Pool<Sqlite>, key: &str, fallback: i64) -> i64 {
    sqlx::query_scalar::<_, Option<String>>("SELECT value FROM settings WHERE key = ?")
        .bind(key)
        .fetch_optional(db)
        .await
        .ok()
        .flatten()
        .flatten()
        .and_then(|value| value.trim().parse::<i64>().ok())
        .unwrap_or(fallback)
}

/// `library_streak` — consecutive days played and today's progress.
#[tauri::command]
pub async fn library_streak(app: AppHandle) -> CmdResult<Streak> {
    let db = pool(&app).await?;
    let rows = daily_totals(&db, None).await?;
    let today = local_today(&db).await?;
    let days: Vec<String> = rows.iter().map(|(day, _, _)| day.clone()).collect();
    let (current, since) = streak_from(&days, &today);
    let today_seconds = rows
        .iter()
        .find(|(day, _, _)| day == &today)
        .map(|(_, seconds, _)| *seconds)
        .unwrap_or(0);
    Ok(Streak {
        current,
        best: best_streak(&days),
        active_days: days.len() as i64,
        since,
        today_seconds,
        goal_minutes: setting_i64(&db, "play_goal_minutes", 0).await,
    })
}

/// `library_calendar` — the last `days` days of play time, oldest first.
#[tauri::command]
pub async fn library_calendar(app: AppHandle, days: Option<i64>) -> CmdResult<Vec<CalendarDay>> {
    let db = pool(&app).await?;
    let days = days.unwrap_or(120).clamp(7, 731);
    let today = local_today(&db).await?;
    // Layout: the window is the `days` local dates ending at `today` (inclusive),
    // i.e. [today - (days - 1), today]. A session belongs to its local day, so
    // its UTC timestamp is at most the zone offset away from local midnight.
    // Take the global UTC offset range [-14h, +14h] into account and pull the
    // lower bound one more day back: any session that can fall on or after
    // `today - (days - 1)` locally has `started_at >= first_day - 2 days (UTC)`,
    // and rows slightly newer than needed are dropped by the HashMap lookup
    // below. The index on (started_at, duration_seconds) turns this into a
    // range scan instead of reading every session ever recorded.
    let first_local_day = shift_date(&today, -(days - 1));
    let since_utc: Option<String> = first_local_day
        .as_deref()
        .and_then(|first| shift_date(first, -2));
    let rows = daily_totals(&db, since_utc.as_deref()).await?;
    // HashMap lookup instead of a linear scan over every active day.
    let totals: std::collections::HashMap<&str, &(String, i64, i64)> = rows
        .iter()
        .map(|row| (row.0.as_str(), row))
        .collect();
    let mut out = Vec::with_capacity(days as usize);
    for offset in (0..days).rev() {
        let Some(date) = shift_date(&today, -offset) else {
            continue;
        };
        let found = totals.get(date.as_str()).copied();
        out.push(CalendarDay {
            seconds: found.map(|(_, seconds, _)| *seconds).unwrap_or(0),
            sessions: found.map(|(_, _, sessions)| *sessions).unwrap_or(0),
            date,
        });
    }
    Ok(out)
}

/// `play_goal_set` — daily goal in minutes, 0 to disable.
#[tauri::command]
pub async fn play_goal_set(app: AppHandle, minutes: i64) -> CmdResult<()> {
    if !(0..=1440).contains(&minutes) {
        return Err(CmdError("每日目标需在 0 到 1440 分钟之间".into()));
    }
    let db = pool(&app).await?;
    super::settings::settings_set_impl(
        &db,
        "play_goal_minutes",
        if minutes == 0 { None } else { Some(minutes.to_string()) },
    )
    .await
}

/// `library_recap` — a year summarised for the review page.
#[tauri::command]
pub async fn library_recap(app: AppHandle, year: Option<i64>) -> CmdResult<Recap> {
    let db = pool(&app).await?;
    let year = match year {
        Some(year) => year,
        None => {
            let today = local_today(&db).await?;
            today
                .split('-')
                .next()
                .and_then(|value| value.parse::<i64>().ok())
                .unwrap_or(1970)
        }
    };
    if !(1970..=9999).contains(&year) {
        return Err(CmdError("年份无效".into()));
    }
    // Every other insight query groups by `date(started_at, 'localtime')`, and
    // `started_at` is stored as UTC (`util::now_iso8601`). Filtering the recap by
    // a `LIKE '{year}-%'` prefix on the raw column would put a session played at
    // 01:00 on January 1st into the previous year, and would bucket the monthly
    // bars by UTC months while the calendar shows local days. One year boundary
    // and one month expression keep the page internally consistent.
    //
    // G3: the year is matched on the *local* year, but the range predicate is
    // on the raw UTC column so SQLite can use `idx_play_sessions_started_at`.
    // Wrapping `started_at` in `strftime(..., 'localtime')` in the WHERE clause
    // forced a full table scan for every one of the five recap queries. Local
    // time can be up to 14h ahead of or behind UTC, so the UTC window is widened
    // by one full day on each side; the exact local-year check is then applied
    // row-by-row via the same `strftime` expression as before, so the numbers
    // are identical to the old query.
    let year_text = format!("{year:04}");
    let month_expr = "strftime('%m', started_at, 'localtime')";
    let start_utc = format!("{:04}-12-30T00:00:00", year - 1);
    let end_utc = format!("{:04}-01-03T00:00:00", year + 1);
    // Same widened UTC window for the `created_at` side of `games_added`.
    let range_filter =
        "started_at >= ? AND started_at < ? AND strftime('%Y', started_at, 'localtime') = ?";
    let created_filter =
        "created_at >= ? AND created_at < ? AND strftime('%Y', created_at, 'localtime') = ?";

    let (sessions, seconds): (i64, i64) = sqlx::query_as(&format!(
        "SELECT COUNT(*), CAST(COALESCE(SUM(duration_seconds), 0) AS INTEGER) \
         FROM play_sessions WHERE {range_filter}"
    ))
    .bind(&start_utc)
    .bind(&end_utc)
    .bind(&year_text)
    .fetch_one(&db)
    .await?;

    let games_played: i64 = sqlx::query_scalar(&format!(
        "SELECT COUNT(DISTINCT game_id) FROM play_sessions WHERE {range_filter}"
    ))
    .bind(&start_utc)
    .bind(&end_utc)
    .bind(&year_text)
    .fetch_one(&db)
    .await?;

    // Completion is a current-state fact, not a dated event, so it counts every
    // game that is completed now rather than "completed during this year".
    let games_completed: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM games WHERE status = 'completed'")
            .fetch_one(&db)
            .await?;
    // `created_at` is written by the same UTC clock, so it needs the same
    // treatment as `started_at` (same widened UTC window + exact local check).
    let games_added: i64 = sqlx::query_scalar(&format!(
        "SELECT COUNT(*) FROM games WHERE {created_filter}"
    ))
    .bind(&start_utc)
    .bind(&end_utc)
    .bind(&year_text)
    .fetch_one(&db)
    .await?;

    // Fully bounded by the UTC range AND the exact local-year check; no
    // `IS NOT NULL` relaxation on the raw column any more.
    let active_days: i64 = sqlx::query_scalar(&format!(
        "SELECT COUNT(DISTINCT date(started_at, 'localtime')) \
         FROM play_sessions WHERE {range_filter} AND date(started_at, 'localtime') IS NOT NULL"
    ))
    .bind(&start_utc)
    .bind(&end_utc)
    .bind(&year_text)
    .fetch_one(&db)
    .await?;

    // `duration_seconds > 0` keeps a session that never wrote its end time from
    // winning "longest session" with a zero-minute entry.
    let longest: Option<(i64, String)> = sqlx::query_as(&format!(
        "SELECT s.duration_seconds, g.title FROM play_sessions s \
         JOIN games g ON g.id = s.game_id \
         WHERE {range_filter} AND s.duration_seconds > 0 \
         ORDER BY s.duration_seconds DESC LIMIT 1"
    ))
    .bind(&start_utc)
    .bind(&end_utc)
    .bind(&year_text)
    .fetch_optional(&db)
    .await?;

    let top: Option<(String, i64)> = sqlx::query_as(&format!(
        "SELECT g.title, CAST(COALESCE(SUM(s.duration_seconds), 0) AS INTEGER) AS total \
         FROM play_sessions s JOIN games g ON g.id = s.game_id \
         WHERE {range_filter} GROUP BY g.id ORDER BY total DESC LIMIT 1"
    ))
    .bind(&start_utc)
    .bind(&end_utc)
    .bind(&year_text)
    .fetch_optional(&db)
    .await?;

    let months: Vec<i64> = {
        let rows: Vec<(String, i64)> = sqlx::query_as(&format!(
            "SELECT {month_expr} AS month, \
                    CAST(COALESCE(SUM(duration_seconds), 0) AS INTEGER) \
             FROM play_sessions WHERE {range_filter} GROUP BY month"
        ))
        .bind(&start_utc)
        .bind(&end_utc)
        .bind(&year_text)
        .fetch_all(&db)
        .await?;
        let mut months = vec![0i64; 12];
        for (month, total) in rows {
            if let Ok(index) = month.parse::<usize>() {
                if (1..=12).contains(&index) {
                    months[index - 1] = total;
                }
            }
        }
        months
    };
    let busiest_month = months
        .iter()
        .enumerate()
        .filter(|(_, total)| **total > 0)
        .max_by_key(|(_, total)| **total)
        .map(|(index, _)| index as i64 + 1);

    Ok(Recap {
        year,
        sessions,
        seconds,
        games_played,
        games_completed,
        games_added,
        active_days,
        longest_session_seconds: longest.as_ref().map(|(value, _)| *value).unwrap_or(0),
        longest_session_game: longest.map(|(_, title)| title),
        top_game_seconds: top.as_ref().map(|(_, total)| *total).unwrap_or(0),
        top_game: top.map(|(title, _)| title),
        busiest_month,
        months,
    })
}

/// `library_groups` — games aggregated by developer.
///
/// Blank developers are skipped: a single "unknown" bucket with half the library
/// in it is noise, not a group.
///
/// G3: the header cover used to be a per-group query (one extra round trip per
/// developer — N+1). It is now picked inside the same statement with
/// `ROW_NUMBER() OVER (PARTITION BY developer COLLATE NOCASE ORDER BY rating IS
/// NULL, rating DESC, id ASC)`, restricted to rows that actually have a cover;
/// the aggregate groups are LEFT JOINed to the rank-1 row of their partition so
/// a group without any cover still appears with `cover_path = NULL`, exactly
/// like the old `fetch_optional` returning nothing.
#[tauri::command]
pub async fn library_groups(app: AppHandle) -> CmdResult<Vec<GroupSummary>> {
    let db = pool(&app).await?;
    #[allow(clippy::type_complexity)]
    let rows: Vec<(
        String,
        i64,
        i64,
        i64,
        i64,
        Option<f64>,
        Option<String>,
        Option<String>,
        Option<String>,
    )> = sqlx::query_as(
        "WITH filtered AS ( \
             SELECT id, developer, status, favorite, play_time_seconds, rating, release_date, cover_path \
             FROM games \
             WHERE developer IS NOT NULL AND TRIM(developer) <> '' \
         ), \
         grouped AS ( \
             SELECT developer AS name, COUNT(*) AS games, \
                    SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed, \
                    SUM(CASE WHEN favorite = 1 THEN 1 ELSE 0 END) AS favorite, \
                    CAST(COALESCE(SUM(play_time_seconds), 0) AS INTEGER) AS seconds, \
                    AVG(rating) AS average, MIN(release_date) AS first_release, MAX(release_date) AS last_release \
             FROM filtered \
             GROUP BY developer COLLATE NOCASE \
         ), \
         ranked AS ( \
             SELECT developer, cover_path, \
                    ROW_NUMBER() OVER ( \
                        PARTITION BY developer COLLATE NOCASE \
                        ORDER BY rating IS NULL, rating DESC, id ASC \
                    ) AS rn \
             FROM filtered \
             WHERE cover_path IS NOT NULL AND cover_path <> '' \
         ) \
         SELECT g.name, g.games, g.completed, g.favorite, g.seconds, g.average, g.first_release, g.last_release, r.cover_path \
         FROM grouped g \
         LEFT JOIN ranked r ON r.rn = 1 AND r.developer = g.name COLLATE NOCASE \
         ORDER BY g.games DESC, g.name COLLATE NOCASE ASC",
    )
    .fetch_all(&db)
    .await?;

    let mut out = Vec::with_capacity(rows.len());
    for (name, games, completed, favorite, seconds, average, first, last, cover) in rows {
        out.push(GroupSummary {
            name,
            games,
            completed,
            favorite,
            seconds,
            average_rating: average.map(crate::rating::round_rating),
            first_release: first,
            last_release: last,
            cover_path: cover,
        });
    }
    Ok(out)
}
/// Normalise a title for overlap matching: lowercase, strip punctuation and
/// spaces, so `CLANNAD` and `Clannad!` collapse to the same key.
fn title_key(value: &str) -> String {
    value
        .chars()
        .filter(|ch| ch.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

/// `library_overlap` — which local games a friend's shared list also contains.
///
/// Matching runs local-id first (VNDB / Bangumi ids are exact), then falls back
/// to the normalised title. Ids are preferred because two localizations of one
/// game can have completely different titles.
#[tauri::command]
pub async fn library_overlap(
    app: AppHandle,
    vndb_ids: Option<Vec<String>>,
    bangumi_ids: Option<Vec<String>>,
    titles: Option<Vec<String>>,
) -> CmdResult<Vec<OverlapGame>> {
    let db = pool(&app).await?;
    let rows: Vec<(i64, String, Option<String>, String, i64, Option<String>, Option<String>)> =
        sqlx::query_as(
            "SELECT id, title, cover_path, status, play_time_seconds, vndb_id, bangumi_id FROM games",
        )
        .fetch_all(&db)
        .await?;

    let vndb: std::collections::HashSet<String> = vndb_ids
        .unwrap_or_default()
        .into_iter()
        .map(|id| id.trim().to_ascii_lowercase())
        .filter(|id| !id.is_empty())
        .collect();
    let bangumi: std::collections::HashSet<String> = bangumi_ids
        .unwrap_or_default()
        .into_iter()
        .map(|id| id.trim().to_ascii_lowercase())
        .filter(|id| !id.is_empty())
        .collect();
    let keys: std::collections::HashSet<String> = titles
        .unwrap_or_default()
        .into_iter()
        .map(|title| title_key(&title))
        .filter(|key| !key.is_empty())
        .collect();

    let mut out = Vec::new();
    for (id, title, cover_path, status, seconds, vndb_id, bangumi_id) in rows {
        let matched_by = if vndb_id
            .as_deref()
            .map(|value| vndb.contains(&value.trim().to_ascii_lowercase()))
            .unwrap_or(false)
        {
            Some("vndb")
        } else if bangumi_id
            .as_deref()
            .map(|value| bangumi.contains(&value.trim().to_ascii_lowercase()))
            .unwrap_or(false)
        {
            Some("bangumi")
        } else if keys.contains(&title_key(&title)) {
            Some("title")
        } else {
            None
        };
        if let Some(matched_by) = matched_by {
            out.push(OverlapGame {
                id,
                title,
                cover_path,
                status,
                play_time_seconds: seconds,
                matched_by: matched_by.to_string(),
            });
        }
    }
    // Most played first: that is the one worth talking about.
    out.sort_by(|a, b| {
        b.play_time_seconds
            .cmp(&a.play_time_seconds)
            .then_with(|| a.title.cmp(&b.title))
    });
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn streak_continues_through_yesterday_but_not_the_day_before() {
        let days = vec!["2026-01-03".to_string(), "2026-01-02".to_string()];
        assert_eq!(streak_from(&days, "2026-01-03").0, 2);
        // Played yesterday but not today: the run is still alive.
        assert_eq!(streak_from(&days, "2026-01-04").0, 2);
        // Two days without play breaks it.
        assert_eq!(streak_from(&days, "2026-01-05").0, 0);
    }

    #[test]
    fn streak_reports_the_start_date_of_the_current_run() {
        let days = vec![
            "2026-01-03".to_string(),
            "2026-01-02".to_string(),
            "2026-01-01".to_string(),
            "2025-12-30".to_string(),
        ];
        let (run, since) = streak_from(&days, "2026-01-03");
        assert_eq!(run, 3);
        assert_eq!(since.as_deref(), Some("2026-01-01"));
    }

    #[test]
    fn best_streak_survives_a_gap() {
        let days = vec![
            "2026-01-10".to_string(),
            "2026-01-09".to_string(),
            "2026-01-08".to_string(),
            "2026-01-01".to_string(),
        ];
        assert_eq!(best_streak(&days), 3);
        assert_eq!(best_streak(&[]), 0);
    }

    #[test]
    fn title_keys_ignore_punctuation_case_and_spacing() {
        assert_eq!(title_key("CLANNAD"), title_key("Clannad!"));
        assert_eq!(title_key("サノバウィッチ"), title_key(" サノバウィッチ "));
        assert_ne!(title_key("CLANNAD"), title_key("CLANNAD 2"));
    }

    #[test]
    fn shift_date_crosses_month_and_year_boundaries() {
        assert_eq!(shift_date("2026-03-01", -1).as_deref(), Some("2026-02-28"));
        assert_eq!(shift_date("2026-01-01", -1).as_deref(), Some("2025-12-31"));
        assert_eq!(shift_date("2024-03-01", -1).as_deref(), Some("2024-02-29"));
    }
}
