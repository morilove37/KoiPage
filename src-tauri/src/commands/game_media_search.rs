//! Locates official Steam trailers through the game's VNDB release links.

use super::{
    error::CmdResult,
    game_media::{error, public_https, steam_stream},
    games::pool,
};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    sync::Mutex,
    time::Duration,
};
use tauri::AppHandle;
use tokio::{
    task::JoinSet,
    time::{Instant, timeout_at},
};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    pub title: String,
    pub value: String,
    pub web_url: String,
    pub attribution: String,
}

struct SearchHistory {
    game_id: i64,
    vndb_id: String,
    items: Vec<Candidate>,
}

static SEARCH_HISTORY: Mutex<Vec<SearchHistory>> = Mutex::new(Vec::new());

pub(super) fn verified_candidate(game_id: i64, vndb_id: &str, value: &str) -> Option<Candidate> {
    SEARCH_HISTORY
        .lock()
        .ok()?
        .iter()
        .find(|search| search.game_id == game_id && search.vndb_id == vndb_id)
        .and_then(|search| search.items.iter().find(|item| item.value == value))
        .cloned()
}

#[derive(Deserialize)]
struct SteamDetails {
    data: Option<SteamGameDetails>,
}

#[derive(Deserialize)]
struct SteamGameDetails {
    #[serde(default)]
    movies: Vec<SteamMovie>,
}

#[derive(Deserialize)]
struct SteamMovie {
    name: String,
    hls_h264: Option<String>,
    mp4: Option<SteamMp4>,
}

#[derive(Deserialize)]
struct SteamMp4 {
    max: Option<String>,
    #[serde(rename = "480")]
    preview: Option<String>,
}

async fn steam_trailers(
    client: &Client,
    app_id: u64,
    attribution: String,
) -> reqwest::Result<Vec<Candidate>> {
    let id = app_id.to_string();
    let mut response: HashMap<String, SteamDetails> = client
        .get("https://store.steampowered.com/api/appdetails")
        .query(&[("appids", id.as_str()), ("l", "english"), ("cc", "us")])
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    Ok(response
        .remove(&id)
        .and_then(|item| item.data)
        .map(|item| item.movies)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|item| {
            let mp4 = item.mp4.unwrap_or(SteamMp4 {
                max: None,
                preview: None,
            });
            let url = [mp4.max, mp4.preview, item.hls_h264]
                .into_iter()
                .flatten()
                .filter_map(|value| public_https(&value).ok())
                .find(steam_stream)?;
            Some(Candidate {
                title: item.name,
                value: url.to_string(),
                web_url: format!("https://store.steampowered.com/app/{id}/"),
                attribution: attribution.clone(),
            })
        })
        .take(6)
        .collect())
}

async fn vndb_pvs(client: &Client, id: &str) -> CmdResult<Vec<Candidate>> {
    let deadline = Instant::now() + Duration::from_secs(10);
    let releases = timeout_at(deadline, crate::metadata::vndb::steam_releases(id))
        .await
        .map_err(|_| error("VNDB 发行版搜索超时。"))??;
    if releases.is_empty() {
        return Ok(Vec::new());
    }

    let mut lookups = JoinSet::new();
    for (position, release) in releases.into_iter().enumerate() {
        let client = client.clone();
        lookups.spawn(async move {
            let attribution = format!("VNDB · {}", release.title);
            let items = steam_trailers(&client, release.app_id, attribution).await?;
            Ok::<_, reqwest::Error>((position, items))
        });
    }

    let mut batches = Vec::new();
    while let Ok(Some(result)) = timeout_at(deadline, lookups.join_next()).await {
        if let Ok(Ok(batch)) = result {
            batches.push(batch);
        }
    }
    if batches.is_empty() {
        return Err(error(
            "已找到 VNDB 的 Steam 发行版，Steam 暂时无法返回预告片。",
        ));
    }
    batches.sort_by_key(|(position, _)| *position);
    let mut seen = HashSet::new();
    Ok(batches
        .into_iter()
        .flat_map(|(_, items)| items)
        .filter(|item| seen.insert(item.value.clone()))
        .take(6)
        .collect())
}

#[tauri::command]
pub async fn game_media_search(app: AppHandle, game_id: i64) -> CmdResult<Vec<Candidate>> {
    let db = pool(&app).await?;
    let id: Option<String> = sqlx::query_scalar("SELECT vndb_id FROM games WHERE id = ?")
        .bind(game_id)
        .fetch_optional(&db)
        .await?
        .ok_or_else(|| error("找不到这款游戏。"))?;
    let id = id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .ok_or_else(|| error("请先为游戏绑定 VNDB 条目。"))?;
    let client = crate::net::proxy::shared(crate::net::proxy::Profile::MediaSearch)
        .map_err(|_| error("无法初始化官方 PV 搜索。"))?;
    let items = vndb_pvs(&client, id).await?;
    if let Ok(mut history) = SEARCH_HISTORY.lock() {
        history.retain(|search| search.game_id != game_id);
        if history.len() >= 12 {
            history.remove(0);
        }
        history.push(SearchHistory {
            game_id,
            vndb_id: id.to_owned(),
            items: items.clone(),
        });
    }
    Ok(items)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    #[ignore = "requests the live VNDB and Steam public catalogs"]
    async fn vndb_steam_link_locates_an_official_pv() {
        // G2: the only remaining `Client::builder()` in this file lives in this
        // ignored live test; route it through the shared no-redirect client too
        // so the whole crate has a single construction point (`crate::net::proxy`).
        let client = crate::net::proxy::shared(crate::net::proxy::Profile::NoRedirect)
            .unwrap()
            .clone();
        let items = vndb_pvs(&client, "v4").await.unwrap();
        assert!(
            items.iter().any(|item| {
                item.web_url == "https://store.steampowered.com/app/324160/"
                    && item.attribution.starts_with("VNDB · ")
                    && public_https(&item.value).is_ok_and(|url| steam_stream(&url))
            }),
            "{items:?}"
        );
    }
}
