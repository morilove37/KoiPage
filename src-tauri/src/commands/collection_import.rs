//! One-click cold-start collection import from Bangumi and VNDB user lists.
//!
//! Imported entries have no local installation yet, so they are inserted with
//! `install_path = ''` (allowed since migration 0012) and marked with
//! `game_archived:<id> = 'true'` so path health checks do not flag them.

use std::collections::HashSet;
use std::time::Duration;

use reqwest::header::{AUTHORIZATION, HeaderMap, HeaderValue};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{Pool, Sqlite};
use tauri::AppHandle;

use super::error::{CmdError, CmdResult};
use super::games::pool;
use super::model::ALL_STATUSES;
use super::util::now_iso8601;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ImportCollectionItem {
    pub source: String,
    pub external_id: String,
    pub title: String,
    pub original_title: Option<String>,
    pub developer: Option<String>,
    pub release_date: Option<String>,
    pub status: String,
    pub rating: Option<f64>,
    pub notes: Option<String>,
    pub description: Option<String>,
    pub already_in_library: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportCollectionPreview {
    pub source: String,
    pub account_label: String,
    pub total: usize,
    pub existing: usize,
    pub items: Vec<ImportCollectionItem>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ImportCollectionReport {
    pub imported: usize,
    pub skipped: usize,
}

pub fn normalize_vndb_user_id(raw: &str) -> CmdResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(CmdError("请输入 VNDB 用户 ID（例如 u12345）".into()));
    }
    let normalized = if trimmed.chars().all(|c| c.is_ascii_digit()) {
        format!("u{trimmed}")
    } else if let Some(rest) = trimmed.strip_prefix('U') {
        format!("u{rest}")
    } else {
        trimmed.to_string()
    };
    let Some(digits) = normalized.strip_prefix('u') else {
        return Err(CmdError("VNDB 用户 ID 格式应为 u12345".into()));
    };
    if digits.is_empty() || !digits.chars().all(|c| c.is_ascii_digit()) {
        return Err(CmdError("VNDB 用户 ID 格式应为 u12345".into()));
    }
    Ok(normalized)
}

pub fn vndb_labels_to_status(label_ids: &[i64]) -> &'static str {
    if label_ids.contains(&1) {
        "playing"
    } else if label_ids.contains(&2) {
        "completed"
    } else if label_ids.contains(&3) {
        "on_hold"
    } else if label_ids.contains(&4) {
        "dropped"
    } else if label_ids.contains(&5) {
        "wishlist"
    } else {
        "unplayed"
    }
}

pub fn vndb_vote_to_rating(vote: Option<i64>) -> Option<f64> {
    vote.filter(|v| (10..=100).contains(v))
        .map(|v| (v as f64) / 10.0)
}

fn non_empty_trimmed(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

#[tauri::command]
pub async fn collection_import_bangumi_preview(
    app: AppHandle,
) -> CmdResult<ImportCollectionPreview> {
    let db = pool(&app).await?;
    let token = crate::bangumi_sync::credentials::load()?
        .ok_or_else(|| CmdError("请先在「Bangumi 同步」中验证并保存个人访问令牌".into()))?;
    let client = crate::bangumi_sync::client::Client::new(&token)?;
    let account = client.me().await?;
    let collections = client.collections(&account.username).await?;

    let existing_rows: Vec<(Option<String>,)> = sqlx::query_as(
        "SELECT bangumi_id FROM games WHERE bangumi_id IS NOT NULL AND trim(bangumi_id) <> ''",
    )
    .fetch_all(&db)
    .await?;
    let existing_ids: HashSet<String> = existing_rows
        .into_iter()
        .filter_map(|(id,)| id.map(|s| s.trim().to_string()))
        .collect();

    let mut existing = 0usize;
    let mut items = Vec::with_capacity(collections.len());

    for entry in collections {
        let external_id = entry.subject_id.to_string();
        let already = existing_ids.contains(&external_id);
        if already {
            existing += 1;
        }
        let status = crate::bangumi_sync::merge::to_local_status(entry.collection_type)
            .unwrap_or("unplayed")
            .to_string();
        let subject = entry.subject.as_ref();
        let cn = subject.and_then(|s| non_empty_trimmed(&s.name_cn));
        let orig = subject.and_then(|s| non_empty_trimmed(&s.name));
        let title = cn
            .clone()
            .or_else(|| orig.clone())
            .unwrap_or_else(|| format!("Bangumi #{external_id}"));
        let original_title = match (cn, orig) {
            (Some(c), Some(o)) if c != o => Some(o),
            _ => None,
        };
        let release_date = subject.and_then(|s| non_empty_trimmed(&s.date));
        let description = subject.and_then(|s| non_empty_trimmed(&s.short_summary));
        let rating = (entry.rate > 0 && entry.rate <= 10).then_some(entry.rate as f64);
        let notes = non_empty_trimmed(&entry.comment);

        items.push(ImportCollectionItem {
            source: "bangumi".into(),
            external_id,
            title,
            original_title,
            developer: None,
            release_date,
            status,
            rating,
            notes,
            description,
            already_in_library: already,
        });
    }

    let account_label = if account.nickname.trim().is_empty() {
        account.username
    } else {
        format!("{} ({})", account.nickname, account.username)
    };

    Ok(ImportCollectionPreview {
        source: "bangumi".into(),
        account_label,
        total: items.len(),
        existing,
        items,
    })
}

#[derive(Deserialize)]
struct VndbUlistResponse {
    #[serde(default)]
    more: bool,
    #[serde(default)]
    results: Vec<VndbUlistEntry>,
}

#[derive(Deserialize)]
struct VndbUlistEntry {
    id: String,
    #[serde(default)]
    vote: Option<i64>,
    #[serde(default)]
    notes: Option<String>,
    #[serde(default)]
    labels: Vec<VndbUlistLabel>,
    #[serde(default)]
    vn: Option<VndbUlistVn>,
}

#[derive(Deserialize)]
struct VndbUlistLabel {
    id: i64,
}

#[derive(Deserialize)]
struct VndbUlistVn {
    #[serde(default)]
    title: String,
    #[serde(default)]
    alttitle: Option<String>,
    #[serde(default)]
    released: Option<String>,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    developers: Vec<VndbDeveloper>,
}

#[derive(Deserialize)]
struct VndbDeveloper {
    name: String,
}

#[tauri::command]
pub async fn collection_import_vndb_preview(
    app: AppHandle,
    user_id: String,
    token: Option<String>,
) -> CmdResult<ImportCollectionPreview> {
    let uid = normalize_vndb_user_id(&user_id)?;
    let db = pool(&app).await?;

    let mut headers = HeaderMap::new();
    if let Some(raw_token) = token.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let mut auth = HeaderValue::from_str(&format!("Token {raw_token}"))
            .map_err(|_| CmdError("VNDB 令牌格式无效".into()))?;
        auth.set_sensitive(true);
        headers.insert(AUTHORIZATION, auth);
    }

    let client = crate::net::proxy::apply(
        reqwest::Client::builder()
            .default_headers(headers)
            .user_agent(concat!("KoiPage/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(30)),
    )
    .build()
    .map_err(|e| CmdError(format!("无法创建 VNDB 客户端：{e}")))?;

    let existing_rows: Vec<(Option<String>,)> = sqlx::query_as(
        "SELECT vndb_id FROM games WHERE vndb_id IS NOT NULL AND trim(vndb_id) <> ''",
    )
    .fetch_all(&db)
    .await?;
    let existing_ids: HashSet<String> = existing_rows
        .into_iter()
        .filter_map(|(id,)| id.map(|s| s.trim().to_ascii_lowercase()))
        .collect();

    let mut items = Vec::new();
    let mut existing = 0usize;

    for page in 1..=20 {
        let body = json!({
            "user": uid,
            "fields": "id, vote, notes, labels.id, vn.title, vn.alttitle, vn.released, vn.description, vn.developers.name",
            "results": 100,
            "page": page
        });

        let response = client
            .post("https://api.vndb.org/kana/ulist")
            .json(&body)
            .send()
            .await
            .map_err(|e| CmdError(format!("连接 VNDB 失败：{e}")))?;

        if !response.status().is_success() {
            let status = response.status();
            let hint = if status.as_u16() == 401 || status.as_u16() == 403 {
                "权限不足，若清单为私密请在下方填写 VNDB API Token"
            } else if status.as_u16() == 404 {
                "找不到该 VNDB 用户清单"
            } else {
                "VNDB 返回错误"
            };
            return Err(CmdError(format!("{hint}（HTTP {}）", status.as_u16())));
        }

        let payload: VndbUlistResponse = response
            .json()
            .await
            .map_err(|e| CmdError(format!("解析 VNDB 清单失败：{e}")))?;

        for entry in payload.results {
            let external_id = entry.id.trim().to_string();
            if external_id.is_empty() {
                continue;
            }
            let already = existing_ids.contains(&external_id.to_ascii_lowercase());
            if already {
                existing += 1;
            }
            let label_ids: Vec<i64> = entry.labels.iter().map(|l| l.id).collect();
            let status = vndb_labels_to_status(&label_ids).to_string();
            let vn = entry.vn.as_ref();
            let title = vn
                .and_then(|v| non_empty_trimmed(&v.title))
                .unwrap_or_else(|| external_id.clone());
            let original_title = vn
                .and_then(|v| v.alttitle.as_deref())
                .and_then(non_empty_trimmed)
                .filter(|alt| alt != &title);
            let developer = vn
                .and_then(|v| v.developers.first())
                .and_then(|d| non_empty_trimmed(&d.name));
            let release_date = vn
                .and_then(|v| v.released.as_deref())
                .and_then(non_empty_trimmed)
                .filter(|d| d != "TBA");
            let description = vn
                .and_then(|v| v.description.as_deref())
                .and_then(non_empty_trimmed);
            let rating = vndb_vote_to_rating(entry.vote);
            let notes = entry.notes.as_deref().and_then(non_empty_trimmed);

            items.push(ImportCollectionItem {
                source: "vndb".into(),
                external_id,
                title,
                original_title,
                developer,
                release_date,
                status,
                rating,
                notes,
                description,
                already_in_library: already,
            });
        }

        if !payload.more || items.len() >= 2_000 {
            break;
        }
    }

    Ok(ImportCollectionPreview {
        source: "vndb".into(),
        account_label: uid,
        total: items.len(),
        existing,
        items,
    })
}

pub(crate) async fn apply_collection_items(
    db: &Pool<Sqlite>,
    items: &[ImportCollectionItem],
) -> CmdResult<ImportCollectionReport> {
    if items.is_empty() {
        return Ok(ImportCollectionReport {
            imported: 0,
            skipped: 0,
        });
    }

    let now = now_iso8601();
    let mut tx = db.begin().await?;

    let existing_bgm: Vec<(Option<String>,)> = sqlx::query_as(
        "SELECT bangumi_id FROM games WHERE bangumi_id IS NOT NULL AND trim(bangumi_id) <> ''",
    )
    .fetch_all(&mut *tx)
    .await?;
    let mut bgm_set: HashSet<String> = existing_bgm
        .into_iter()
        .filter_map(|(id,)| id.map(|s| s.trim().to_string()))
        .collect();

    let existing_vndb: Vec<(Option<String>,)> = sqlx::query_as(
        "SELECT vndb_id FROM games WHERE vndb_id IS NOT NULL AND trim(vndb_id) <> ''",
    )
    .fetch_all(&mut *tx)
    .await?;
    let mut vndb_set: HashSet<String> = existing_vndb
        .into_iter()
        .filter_map(|(id,)| id.map(|s| s.trim().to_ascii_lowercase()))
        .collect();

    let mut imported = 0usize;
    let mut skipped = 0usize;

    for item in items {
        let title = item.title.trim();
        let ext_id = item.external_id.trim();
        if title.is_empty() || ext_id.is_empty() {
            skipped += 1;
            continue;
        }

        let source = item.source.trim().to_ascii_lowercase();
        let (vndb_id, bangumi_id) = match source.as_str() {
            "bangumi" => {
                if !bgm_set.insert(ext_id.to_string()) {
                    skipped += 1;
                    continue;
                }
                (None, Some(ext_id.to_string()))
            }
            "vndb" => {
                if !vndb_set.insert(ext_id.to_ascii_lowercase()) {
                    skipped += 1;
                    continue;
                }
                (Some(ext_id.to_string()), None)
            }
            _ => {
                skipped += 1;
                continue;
            }
        };

        let status = if ALL_STATUSES.contains(&item.status.as_str()) {
            item.status.as_str()
        } else {
            "unplayed"
        };
        let rating = item
            .rating
            .filter(|r| r.is_finite() && (0.0..=10.0).contains(r));

        let result = sqlx::query(
            "INSERT INTO games (
                title, original_title, developer, release_date, status, rating,
                description, install_path, notes, vndb_id, bangumi_id, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?)",
        )
        .bind(title)
        .bind(item.original_title.as_deref())
        .bind(item.developer.as_deref())
        .bind(item.release_date.as_deref())
        .bind(status)
        .bind(rating)
        .bind(item.description.as_deref())
        .bind(item.notes.as_deref())
        .bind(vndb_id.as_deref())
        .bind(bangumi_id.as_deref())
        .bind(&now)
        .bind(&now)
        .execute(&mut *tx)
        .await?;

        let game_id = result.last_insert_rowid();
        let archived_key = format!("game_archived:{game_id}");
        sqlx::query(
            "INSERT INTO settings (key, value) VALUES (?, 'true')
             ON CONFLICT(key) DO UPDATE SET value = 'true'",
        )
        .bind(archived_key)
        .execute(&mut *tx)
        .await?;

        imported += 1;
    }

    tx.commit().await?;
    Ok(ImportCollectionReport { imported, skipped })
}

#[tauri::command]
pub async fn collection_import_apply(
    app: AppHandle,
    items: Vec<ImportCollectionItem>,
) -> CmdResult<ImportCollectionReport> {
    let db = pool(&app).await?;
    let report = apply_collection_items(&db, &items).await?;
    if report.imported > 0 {
        super::credits::trigger_background_sweep(&app);
    }
    Ok(report)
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
        sqlx::raw_sql(include_str!("../../migrations/0012_archived_no_install_path.sql"))
            .execute(&pool)
            .await
            .unwrap();
        pool
    }

    #[test]
    fn vndb_helpers_normalize_and_map_correctly() {
        assert_eq!(normalize_vndb_user_id("12345").unwrap(), "u12345");
        assert_eq!(normalize_vndb_user_id("U99").unwrap(), "u99");
        assert!(normalize_vndb_user_id("abc").is_err());

        assert_eq!(vndb_labels_to_status(&[2]), "completed");
        assert_eq!(vndb_labels_to_status(&[5]), "wishlist");
        assert_eq!(vndb_labels_to_status(&[99]), "unplayed");

        assert_eq!(vndb_vote_to_rating(Some(85)), Some(8.5));
        assert_eq!(vndb_vote_to_rating(None), None);
    }

    #[tokio::test]
    async fn apply_collection_items_inserts_archived_games_and_dedupes() {
        let db = test_db().await;
        let items = vec![
            ImportCollectionItem {
                source: "bangumi".into(),
                external_id: "1001".into(),
                title: "千恋万花".into(),
                original_title: Some("千恋＊万花".into()),
                developer: Some("柚子社".into()),
                release_date: Some("2016-07-29".into()),
                status: "completed".into(),
                rating: Some(8.5),
                notes: Some("好甜".into()),
                description: Some("简介".into()),
                already_in_library: false,
            },
            ImportCollectionItem {
                source: "vndb".into(),
                external_id: "v19073".into(),
                title: "Senren * Banka".into(),
                original_title: None,
                developer: Some("Yuzusoft".into()),
                release_date: Some("2016-07-29".into()),
                status: "wishlist".into(),
                rating: None,
                notes: None,
                description: None,
                already_in_library: false,
            },
        ];

        let first = apply_collection_items(&db, &items).await.unwrap();
        assert_eq!(first, ImportCollectionReport { imported: 2, skipped: 0 });

        let second = apply_collection_items(&db, &items).await.unwrap();
        assert_eq!(second, ImportCollectionReport { imported: 0, skipped: 2 });

        let archived_count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM settings WHERE key LIKE 'game_archived:%' AND value = 'true'",
        )
        .fetch_one(&db)
        .await
        .unwrap();
        assert_eq!(archived_count, 2);
    }
}
