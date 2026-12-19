//! Duplicate game detection and transactional merging.
//!
//! Clusters entries sharing a non-empty `vndb_id`, `bangumi_id`, or normalized
//! title/original_title, then lets the user merge duplicates into a chosen
//! primary entry while preserving play sessions, tags, routes, media,
//! screenshots, and alternate launch executables as presets.

use std::collections::{HashMap, HashSet};

use serde::Serialize;
use sqlx::{Pool, Sqlite};
use tauri::{AppHandle, Manager};

use super::error::{CmdError, CmdResult};
use super::games::pool;
use super::launch_presets::{LaunchPreset, PresetSet};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateEntry {
    pub id: i64,
    pub title: String,
    pub original_title: Option<String>,
    pub developer: Option<String>,
    pub install_path: String,
    pub exe_path: Option<String>,
    pub status: String,
    pub play_time_seconds: i64,
    pub rating: Option<f64>,
    pub vndb_id: Option<String>,
    pub bangumi_id: Option<String>,
    pub archived: bool,
    pub session_count: i64,
    pub tag_count: i64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateGroup {
    pub reason: String,
    pub entries: Vec<DuplicateEntry>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MergeReport {
    pub primary_id: i64,
    pub merged_count: usize,
    pub sessions_moved: usize,
    pub tags_added: usize,
    pub routes_added: usize,
    pub presets_added: usize,
}

/// Normalize a game title for duplicate clustering.
///
/// Strips bracketed edition/translation tags (`[汉化版]`, `(中文版)`, `【Ver1.0】`),
/// common trailing version/edition suffixes (`汉化版`, `中文版`, `HD`, `v1.02`),
/// whitespace, and punctuation.
pub fn normalize_title_for_dedupe(raw: &str) -> String {
    let mut cleaned = String::with_capacity(raw.len());
    let mut depth_square = 0usize;
    let mut depth_round = 0usize;
    let mut depth_cn_round = 0usize;
    let mut depth_cn_bracket = 0usize;

    for ch in raw.chars() {
        match ch {
            '[' => depth_square += 1,
            ']' => depth_square = depth_square.saturating_sub(1),
            '(' => depth_round += 1,
            ')' => depth_round = depth_round.saturating_sub(1),
            '（' => depth_cn_round += 1,
            '）' => depth_cn_round = depth_cn_round.saturating_sub(1),
            '【' => depth_cn_bracket += 1,
            '】' => depth_cn_bracket = depth_cn_bracket.saturating_sub(1),
            _ if depth_square > 0 || depth_round > 0 || depth_cn_round > 0 || depth_cn_bracket > 0 => {}
            _ => cleaned.push(ch),
        }
    }

    let mut s = cleaned.trim().to_lowercase();
    for suffix in [
        "简体中文版",
        "繁体中文版",
        "官方中文版",
        "中文硬盘版",
        "中文版",
        "汉化硬盘版",
        "汉化版",
        "硬盘版",
        "绿色版",
        "免安装版",
        "hd版",
        "remastered",
        "append",
    ] {
        if let Some(stripped) = s.strip_suffix(suffix) {
            s = stripped.trim().to_string();
        }
    }

    // Strip trailing version tags like `v1.02` or `ver1.2`.
    if let Some(idx) = s.rfind(|c: char| c.is_whitespace() || c == '_') {
        let tail = s[idx + 1..].trim();
        if (tail.starts_with('v') || tail.starts_with("ver"))
            && tail.chars().any(|c| c.is_ascii_digit())
        {
            s.truncate(idx);
        }
    }

    s.chars()
        .filter(|c| c.is_alphanumeric())
        .collect()
}

struct DisjointSet {
    parent: Vec<usize>,
}

impl DisjointSet {
    fn new(len: usize) -> Self {
        Self {
            parent: (0..len).collect(),
        }
    }

    fn find(&mut self, mut x: usize) -> usize {
        while self.parent[x] != x {
            self.parent[x] = self.parent[self.parent[x]];
            x = self.parent[x];
        }
        x
    }

    fn union(&mut self, a: usize, b: usize) {
        let ra = self.find(a);
        let rb = self.find(b);
        if ra != rb {
            self.parent[rb] = ra;
        }
    }
}

#[derive(sqlx::FromRow)]
struct GameRow {
    id: i64,
    title: String,
    original_title: Option<String>,
    developer: Option<String>,
    install_path: String,
    exe_path: Option<String>,
    status: String,
    play_time_seconds: i64,
    rating: Option<f64>,
    vndb_id: Option<String>,
    bangumi_id: Option<String>,
    description: Option<String>,
    cover_path: Option<String>,
}

pub(crate) async fn find_duplicate_groups(db: &Pool<Sqlite>) -> CmdResult<Vec<DuplicateGroup>> {
    let rows: Vec<GameRow> = sqlx::query_as(
        "SELECT id, title, original_title, developer, install_path, exe_path, status,
                play_time_seconds, CAST(rating AS REAL) AS rating, vndb_id, bangumi_id, description, cover_path
         FROM games
         ORDER BY id ASC",
    )
    .fetch_all(db)
    .await?;

    if rows.len() < 2 {
        return Ok(Vec::new());
    }

    let archived_rows: Vec<(String,)> = sqlx::query_as(
        "SELECT key FROM settings WHERE key LIKE 'game_archived:%' AND value = 'true'",
    )
    .fetch_all(db)
    .await?;
    let archived_ids: HashSet<i64> = archived_rows
        .into_iter()
        .filter_map(|(k,)| k.strip_prefix("game_archived:")?.parse().ok())
        .collect();

    let session_counts: HashMap<i64, i64> = sqlx::query_as::<_, (i64, i64)>(
        "SELECT game_id, COUNT(*) FROM play_sessions GROUP BY game_id",
    )
    .fetch_all(db)
    .await?
    .into_iter()
    .collect();

    let tag_counts: HashMap<i64, i64> = sqlx::query_as::<_, (i64, i64)>(
        "SELECT game_id, COUNT(*) FROM game_tags GROUP BY game_id",
    )
    .fetch_all(db)
    .await?
    .into_iter()
    .collect();

    let mut dsu = DisjointSet::new(rows.len());
    let mut by_vndb: HashMap<String, usize> = HashMap::new();
    let mut by_bgm: HashMap<String, usize> = HashMap::new();
    let mut by_title: HashMap<String, usize> = HashMap::new();
    let mut root_reasons: HashMap<usize, &'static str> = HashMap::new();

    for (idx, row) in rows.iter().enumerate() {
        if let Some(vndb) = row
            .vndb_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_ascii_lowercase)
        {
            if let Some(&prev) = by_vndb.get(&vndb) {
                dsu.union(prev, idx);
                root_reasons.insert(dsu.find(prev), "相同 VNDB ID");
            } else {
                by_vndb.insert(vndb, idx);
            }
        }

        if let Some(bgm) = row
            .bangumi_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
        {
            if let Some(&prev) = by_bgm.get(&bgm) {
                dsu.union(prev, idx);
                root_reasons.entry(dsu.find(prev)).or_insert("相同 Bangumi ID");
            } else {
                by_bgm.insert(bgm, idx);
            }
        }

        let norm_title = normalize_title_for_dedupe(&row.title);
        if norm_title.chars().count() >= 2 {
            if let Some(&prev) = by_title.get(&norm_title) {
                dsu.union(prev, idx);
                root_reasons.entry(dsu.find(prev)).or_insert("相近标题");
            } else {
                by_title.insert(norm_title, idx);
            }
        }

        if let Some(orig) = row.original_title.as_deref() {
            let norm_orig = normalize_title_for_dedupe(orig);
            if norm_orig.chars().count() >= 2 {
                if let Some(&prev) = by_title.get(&norm_orig) {
                    dsu.union(prev, idx);
                    root_reasons.entry(dsu.find(prev)).or_insert("相近原名 / 标题");
                } else {
                    by_title.insert(norm_orig, idx);
                }
            }
        }
    }

    let mut clusters: HashMap<usize, Vec<usize>> = HashMap::new();
    for idx in 0..rows.len() {
        clusters.entry(dsu.find(idx)).or_default().push(idx);
    }

    let mut groups = Vec::new();
    for (root, indices) in clusters {
        if indices.len() < 2 {
            continue;
        }
        let reason = root_reasons.get(&root).copied().unwrap_or("疑似重复条目");
        let mut items: Vec<(i32, DuplicateEntry)> = indices
            .into_iter()
            .map(|idx| {
                let row = &rows[idx];
                let archived = archived_ids.contains(&row.id);
                let has_install = !row.install_path.trim().is_empty();
                let mut priority = 0i32;
                if !archived && has_install {
                    priority += 100;
                }
                if row.play_time_seconds > 0 {
                    priority += 40;
                }
                if row.cover_path.as_deref().is_some_and(|s| !s.trim().is_empty()) {
                    priority += 10;
                }
                if row.description.as_deref().is_some_and(|s| !s.trim().is_empty()) {
                    priority += 5;
                }
                if row.vndb_id.as_deref().is_some_and(|s| !s.trim().is_empty()) {
                    priority += 5;
                }
                if row.bangumi_id.as_deref().is_some_and(|s| !s.trim().is_empty()) {
                    priority += 5;
                }

                let entry = DuplicateEntry {
                    id: row.id,
                    title: row.title.clone(),
                    original_title: row.original_title.clone(),
                    developer: row.developer.clone(),
                    install_path: row.install_path.clone(),
                    exe_path: row.exe_path.clone(),
                    status: row.status.clone(),
                    play_time_seconds: row.play_time_seconds,
                    rating: row.rating,
                    vndb_id: row.vndb_id.clone(),
                    bangumi_id: row.bangumi_id.clone(),
                    archived,
                    session_count: *session_counts.get(&row.id).unwrap_or(&0),
                    tag_count: *tag_counts.get(&row.id).unwrap_or(&0),
                };
                (priority, entry)
            })
            .collect();

        items.sort_by(|(pa, a), (pb, b)| {
            pb.cmp(pa)
                .then_with(|| b.play_time_seconds.cmp(&a.play_time_seconds))
                .then_with(|| a.id.cmp(&b.id))
        });

        groups.push(DuplicateGroup {
            reason: reason.to_string(),
            entries: items.into_iter().map(|(_, e)| e).collect(),
        });
    }

    groups.sort_by(|a, b| a.entries[0].id.cmp(&b.entries[0].id));
    Ok(groups)
}

#[derive(sqlx::FromRow)]
struct FullMergeRow {
    id: i64,
    title: String,
    original_title: Option<String>,
    developer: Option<String>,
    release_date: Option<String>,
    status: String,
    rating: Option<f64>,
    favorite: i64,
    cover_path: Option<String>,
    description: Option<String>,
    exe_path: Option<String>,
    launch_args: Option<String>,
    workdir: Option<String>,
    save_path: Option<String>,
    notes: Option<String>,
    vndb_id: Option<String>,
    bangumi_id: Option<String>,
    twodfan_id: Option<String>,
}

fn pick_non_empty(current: &mut Option<String>, candidate: Option<String>) {
    if current.as_deref().is_none_or(|s| s.trim().is_empty()) {
        if let Some(value) = candidate.filter(|s| !s.trim().is_empty()) {
            *current = Some(value);
        }
    }
}

fn status_rank(status: &str) -> u8 {
    match status {
        "completed" => 5,
        "playing" => 4,
        "on_hold" => 3,
        "wishlist" => 2,
        "dropped" => 1,
        _ => 0,
    }
}

pub(crate) async fn merge_games_tx(
    db: &Pool<Sqlite>,
    primary_id: i64,
    duplicate_ids: &[i64],
) -> CmdResult<MergeReport> {
    let mut unique_dups = Vec::new();
    let mut seen = HashSet::new();
    for &id in duplicate_ids {
        if id == primary_id {
            return Err(CmdError("不能把主条目合并到自身".into()));
        }
        if seen.insert(id) {
            unique_dups.push(id);
        }
    }
    if unique_dups.is_empty() {
        return Err(CmdError("请至少选择一个要合并的重复条目".into()));
    }

    let mut tx = super::util::begin_write(db).await?;

    let mut primary: FullMergeRow = sqlx::query_as(
        "SELECT id, title, original_title, developer, release_date, status, CAST(rating AS REAL) AS rating,
                favorite, cover_path, description, exe_path, launch_args, workdir,
                save_path, notes, vndb_id, bangumi_id, twodfan_id
         FROM games WHERE id = ?",
    )
    .bind(primary_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| CmdError("主条目不存在".into()))?;

    let mut sessions_moved = 0usize;
    let mut tags_added = 0usize;
    let mut routes_added = 0usize;
    let mut presets_added = 0usize;

    // Load existing presets for primary so duplicate executables can be preserved.
    let preset_key = format!("game_launch_presets_{primary_id}");
    let existing_presets_json: Option<String> =
        sqlx::query_scalar("SELECT value FROM settings WHERE key = ?")
            .bind(&preset_key)
            .fetch_optional(&mut *tx)
            .await?;
    let mut preset_set: PresetSet = existing_presets_json
        .as_deref()
        .and_then(|raw| serde_json::from_str(raw).ok())
        .unwrap_or_default();

    // Collect staff & cast from primary + duplicates before any delete/update so
    // `clear_rebound_credits` (triggered when vndb_id/bangumi_id is backfilled)
    // does not wipe merged credits.
    let mut merged_staff: Vec<(String, Option<String>, String)> = sqlx::query_as(
        "SELECT person_name, original_name, role FROM game_staff WHERE game_id = ?",
    )
    .bind(primary_id)
    .fetch_all(&mut *tx)
    .await?;
    let mut merged_cast: Vec<(String, String, String)> = sqlx::query_as(
        "SELECT character_name, cv_name, role_type FROM game_cast WHERE game_id = ?",
    )
    .bind(primary_id)
    .fetch_all(&mut *tx)
    .await?;
    for dup_id in &unique_dups {
        let s: Vec<(String, Option<String>, String)> = sqlx::query_as(
            "SELECT person_name, original_name, role FROM game_staff WHERE game_id = ?",
        )
        .bind(dup_id)
        .fetch_all(&mut *tx)
        .await?;
        merged_staff.extend(s);
        let c: Vec<(String, String, String)> = sqlx::query_as(
            "SELECT character_name, cv_name, role_type FROM game_cast WHERE game_id = ?",
        )
        .bind(dup_id)
        .fetch_all(&mut *tx)
        .await?;
        merged_cast.extend(c);
    }

    for dup_id in &unique_dups {
        let dup: FullMergeRow = sqlx::query_as(
            "SELECT id, title, original_title, developer, release_date, status, CAST(rating AS REAL) AS rating,
                    favorite, cover_path, description, exe_path, launch_args, workdir,
                    save_path, notes, vndb_id, bangumi_id, twodfan_id
             FROM games WHERE id = ?",
        )
        .bind(dup_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| CmdError(format!("待合并条目 #{dup_id} 不存在")))?;

        // 1. Move play sessions
        let moved = sqlx::query("UPDATE play_sessions SET game_id = ? WHERE game_id = ?")
            .bind(primary_id)
            .bind(dup_id)
            .execute(&mut *tx)
            .await?
            .rows_affected();
        sessions_moved += moved as usize;

        // 2. Merge tags
        let added_tags = sqlx::query(
            "INSERT OR IGNORE INTO game_tags (game_id, tag_id)
             SELECT ?, tag_id FROM game_tags WHERE game_id = ?",
        )
        .bind(primary_id)
        .bind(dup_id)
        .execute(&mut *tx)
        .await?
        .rows_affected();
        tags_added += added_tags as usize;

        // 3. Merge route progress
        let added_routes = sqlx::query(
            "INSERT OR IGNORE INTO route_progress (game_id, route, ending, achieved_at, notes, position)
             SELECT ?, route, ending, achieved_at, notes, position FROM route_progress WHERE game_id = ?",
        )
        .bind(primary_id)
        .bind(dup_id)
        .execute(&mut *tx)
        .await?
        .rows_affected();
        routes_added += added_routes as usize;

        // 4. Merge media & screenshots
        sqlx::query(
            "INSERT OR IGNORE INTO game_media (game_id, kind, source, title, album, value, web_url, disc, track, position)
             SELECT ?, kind, source, title, album, value, web_url, disc, track, position FROM game_media WHERE game_id = ?",
        )
        .bind(primary_id)
        .bind(dup_id)
        .execute(&mut *tx)
        .await?;

        sqlx::query("UPDATE game_screenshots SET game_id = ? WHERE game_id = ?")
            .bind(primary_id)
            .bind(dup_id)
            .execute(&mut *tx)
            .await?;

        // 5. Preserve distinct launch executable as a launch preset on primary
        if let Some(dup_exe) = dup.exe_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let same_as_primary = primary
                .exe_path
                .as_deref()
                .is_some_and(|p| p.trim().eq_ignore_ascii_case(dup_exe));
            let already_in_presets = preset_set
                .presets
                .iter()
                .any(|p| p.exe_path.trim().eq_ignore_ascii_case(dup_exe));
            if !same_as_primary && !already_in_presets && preset_set.presets.len() < 24 {
                let mut name = dup.title.chars().take(36).collect::<String>();
                if preset_set
                    .presets
                    .iter()
                    .any(|p| p.name.eq_ignore_ascii_case(&name))
                {
                    name = format!("{} #{}", dup.title.chars().take(28).collect::<String>(), dup.id);
                }
                preset_set.presets.push(LaunchPreset {
                    name,
                    exe_path: dup_exe.to_string(),
                    launch_args: dup.launch_args.unwrap_or_default(),
                    workdir: dup.workdir.unwrap_or_default(),
                });
                presets_added += 1;
            }
        }

        // 6. Backfill empty metadata fields on primary
        pick_non_empty(&mut primary.original_title, dup.original_title);
        pick_non_empty(&mut primary.developer, dup.developer);
        pick_non_empty(&mut primary.release_date, dup.release_date);
        pick_non_empty(&mut primary.cover_path, dup.cover_path);
        pick_non_empty(&mut primary.description, dup.description);
        pick_non_empty(&mut primary.save_path, dup.save_path);
        pick_non_empty(&mut primary.vndb_id, dup.vndb_id);
        pick_non_empty(&mut primary.bangumi_id, dup.bangumi_id);
        pick_non_empty(&mut primary.twodfan_id, dup.twodfan_id);

        if primary.rating.is_none() && dup.rating.is_some() {
            primary.rating = dup.rating;
        }
        if dup.favorite == 1 {
            primary.favorite = 1;
        }
        if status_rank(&dup.status) > status_rank(&primary.status) {
            primary.status = dup.status;
        }
        if let Some(dup_notes) = dup.notes.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
            match primary.notes.as_mut().map(|s| s.trim().to_string()) {
                Some(cur) if !cur.is_empty() && cur != dup_notes => {
                    primary.notes = Some(format!("{cur}\n\n---\n\n{dup_notes}"));
                }
                _ => primary.notes = Some(dup_notes),
            }
        }

        // 7. Delete duplicate game & clean its settings keys
        sqlx::query("DELETE FROM games WHERE id = ?")
            .bind(dup_id)
            .execute(&mut *tx)
            .await?;
        for prefix in [
            "game_archived:",
            "game_cover:",
            "game_disk_bytes:",
            "game_launch_presets_",
            "game_launch_profile_",
            "game_nsfw:",
            "game_nsfw_source:",
            "game_save_backup:",
            "game_save_backup_last:",
            "twodfan_autobind:",
        ] {
            sqlx::query("DELETE FROM settings WHERE key = ?")
                .bind(format!("{prefix}{dup_id}"))
                .execute(&mut *tx)
                .await?;
        }
    }

    if presets_added > 0 {
        let json = serde_json::to_string(&preset_set)
            .map_err(|e| CmdError(format!("保存启动配置失败：{e}")))?;
        sqlx::query(
            "INSERT INTO settings (key, value) VALUES (?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        )
        .bind(&preset_key)
        .bind(json)
        .execute(&mut *tx)
        .await?;
    }

    // Recompute primary play_time_seconds & last_played_at from all merged sessions
    // (while keeping manual/base play time when no sessions existed on duplicates).
    let (session_total, latest_session_at): (i64, Option<String>) = sqlx::query_as(
        "SELECT COALESCE(SUM(duration_seconds), 0), MAX(COALESCE(ended_at, started_at))
         FROM play_sessions WHERE game_id = ?",
    )
    .bind(primary_id)
    .fetch_one(&mut *tx)
    .await?;

    let existing_play_time: i64 =
        sqlx::query_scalar("SELECT play_time_seconds FROM games WHERE id = ?")
            .bind(primary_id)
            .fetch_one(&mut *tx)
            .await?;
    let merged_play_time = existing_play_time.max(session_total);

    sqlx::query(
        "UPDATE games SET
            original_title = ?, developer = ?, release_date = ?, status = ?,
            rating = ?, favorite = ?, cover_path = ?, description = ?,
            save_path = ?, notes = ?, vndb_id = ?, bangumi_id = ?, twodfan_id = ?,
            play_time_seconds = ?,
            last_played_at = COALESCE(?, last_played_at),
            updated_at = ?
         WHERE id = ?",
    )
    .bind(primary.original_title)
    .bind(primary.developer)
    .bind(primary.release_date)
    .bind(primary.status)
    .bind(primary.rating)
    .bind(primary.favorite)
    .bind(primary.cover_path)
    .bind(primary.description)
    .bind(primary.save_path)
    .bind(primary.notes)
    .bind(primary.vndb_id)
    .bind(primary.bangumi_id)
    .bind(primary.twodfan_id)
    .bind(merged_play_time)
    .bind(latest_session_at)
    .bind(super::util::now_iso8601())
    .bind(primary_id)
    .execute(&mut *tx)
    .await?;

    for (person_name, original_name, role) in merged_staff {
        sqlx::query(
            "INSERT OR IGNORE INTO game_staff (game_id, person_name, original_name, role)
             VALUES (?, ?, ?, ?)",
        )
        .bind(primary_id)
        .bind(person_name)
        .bind(original_name)
        .bind(role)
        .execute(&mut *tx)
        .await?;
    }
    for (character_name, cv_name, role_type) in merged_cast {
        sqlx::query(
            "INSERT OR IGNORE INTO game_cast (game_id, character_name, cv_name, role_type)
             VALUES (?, ?, ?, ?)",
        )
        .bind(primary_id)
        .bind(character_name)
        .bind(cv_name)
        .bind(role_type)
        .execute(&mut *tx)
        .await?;
    }

    tx.commit().await?;

    Ok(MergeReport {
        primary_id,
        merged_count: unique_dups.len(),
        sessions_moved,
        tags_added,
        routes_added,
        presets_added,
    })
}

#[tauri::command]
pub async fn library_duplicates_find(app: AppHandle) -> CmdResult<Vec<DuplicateGroup>> {
    let db = pool(&app).await?;
    find_duplicate_groups(&db).await
}

#[tauri::command]
pub async fn library_games_merge(
    app: AppHandle,
    primary_id: i64,
    duplicate_ids: Vec<i64>,
) -> CmdResult<MergeReport> {
    let running = app.state::<crate::launcher::RunningGames>();
    let _guard = running.1.lock().await;
    {
        let map = running
            .0
            .lock()
            .map_err(|_| CmdError("进程表不可用".into()))?;
        if map.contains_key(&primary_id) || duplicate_ids.iter().any(|id| map.contains_key(id)) {
            return Err(CmdError("请先退出正在运行中的相关游戏后再合并".into()));
        }
    }
    let db = pool(&app).await?;
    merge_games_tx(&db, primary_id, &duplicate_ids).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    async fn test_db() -> Pool<Sqlite> {
        let pool = SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::raw_sql(include_str!("../../migrations/0001_init.sql"))
            .execute(&pool)
            .await
            .unwrap();
        sqlx::raw_sql(include_str!("../../migrations/0005_twodfan_topics.sql"))
            .execute(&pool)
            .await
            .unwrap();
        sqlx::raw_sql(include_str!("../../migrations/0008_game_media.sql"))
            .execute(&pool)
            .await
            .unwrap();
        sqlx::raw_sql(include_str!("../../migrations/0009_library_extras.sql"))
            .execute(&pool)
            .await
            .unwrap();
        sqlx::raw_sql(include_str!("../../migrations/0012_archived_no_install_path.sql"))
            .execute(&pool)
            .await
            .unwrap();
        sqlx::raw_sql(include_str!("../../migrations/0013_game_screenshots.sql"))
            .execute(&pool)
            .await
            .unwrap();
        sqlx::raw_sql(include_str!("../../migrations/0014_game_credits.sql"))
            .execute(&pool)
            .await
            .unwrap();
        pool
    }

    #[test]
    fn title_normalization_strips_brackets_and_edition_suffixes() {
        assert_eq!(normalize_title_for_dedupe("千恋*万花 [汉化版]"), "千恋万花");
        assert_eq!(normalize_title_for_dedupe("千恋万花 中文硬盘版"), "千恋万花");
        assert_eq!(normalize_title_for_dedupe("Sabbat of the Witch v1.02"), "sabbatofthewitch");
    }

    #[tokio::test]
    async fn clusters_and_merges_duplicates_preserving_sessions_tags_routes_and_presets() {
        let db = test_db().await;
        sqlx::query(
            "INSERT INTO games (id, title, status, install_path, exe_path, vndb_id, play_time_seconds, created_at, updated_at)
             VALUES
             (1, '千恋万花', 'playing', 'E:\\Games\\Senren1', 'E:\\Games\\Senren1\\senren.exe', 'v19073', 100, '2026-01-01', '2026-01-01'),
             (2, '千恋*万花 [汉化版]', 'completed', 'E:\\Games\\SenrenCN', 'E:\\Games\\SenrenCN\\senren_cn.exe', NULL, 250, '2026-01-02', '2026-01-02')",
        )
        .execute(&db)
        .await
        .unwrap();
        sqlx::query("UPDATE games SET bangumi_id = '176652', rating = 8 WHERE id = 2")
            .execute(&db)
            .await
            .unwrap();
        sqlx::query("INSERT INTO game_staff (game_id, person_name, original_name, role) VALUES (2, '天宮りつ', '天宮りつ', 'scenario')")
            .execute(&db)
            .await
            .unwrap();
        sqlx::query("INSERT INTO game_cast (game_id, character_name, cv_name, role_type) VALUES (2, '朝武芳乃', '遥そら', 'main')")
            .execute(&db)
            .await
            .unwrap();

        sqlx::query("INSERT INTO tags (id, name) VALUES (1, '纯爱'), (2, '和风')")
            .execute(&db)
            .await
            .unwrap();
        sqlx::query("INSERT INTO game_tags (game_id, tag_id) VALUES (1, 1), (2, 1), (2, 2)")
            .execute(&db)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO play_sessions (game_id, started_at, ended_at, duration_seconds)
             VALUES (1, '2026-01-01T10:00:00Z', '2026-01-01T10:01:40Z', 100),
                    (2, '2026-01-02T10:00:00Z', '2026-01-02T10:04:10Z', 250)",
        )
        .execute(&db)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO route_progress (game_id, route, ending, achieved_at)
             VALUES (2, '芳乃线', 'Good End', '2026-01-02')",
        )
        .execute(&db)
        .await
        .unwrap();

        let groups = find_duplicate_groups(&db).await.unwrap();
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].entries.len(), 2);
        assert!(groups[0].entries.iter().any(|entry| entry.rating == Some(8.0)));

        let report = merge_games_tx(&db, 1, &[2]).await.unwrap();
        let rating: i64 = sqlx::query_scalar("SELECT rating FROM games WHERE id = 1")
            .fetch_one(&db)
            .await
            .unwrap();
        assert_eq!(rating, 8);
        assert_eq!(
            report,
            MergeReport {
                primary_id: 1,
                merged_count: 1,
                sessions_moved: 1,
                tags_added: 1,
                routes_added: 1,
                presets_added: 1,
            }
        );

        let remaining: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM games")
            .fetch_one(&db)
            .await
            .unwrap();
        assert_eq!(remaining, 1);

        let (total_time, status): (i64, String) =
            sqlx::query_as("SELECT play_time_seconds, status FROM games WHERE id = 1")
                .fetch_one(&db)
                .await
                .unwrap();
        assert_eq!(total_time, 350);
        assert_eq!(status, "completed");

        let preset_raw: String =
            sqlx::query_scalar("SELECT value FROM settings WHERE key = 'game_launch_presets_1'")
                .fetch_one(&db)
                .await
                .unwrap();
        assert!(preset_raw.contains("senren_cn.exe"));

        let staff_count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM game_staff WHERE game_id = 1")
                .fetch_one(&db)
                .await
                .unwrap();
        let cast_count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM game_cast WHERE game_id = 1")
                .fetch_one(&db)
                .await
                .unwrap();
        assert_eq!(staff_count, 1);
        assert_eq!(cast_count, 1);
    }
}
