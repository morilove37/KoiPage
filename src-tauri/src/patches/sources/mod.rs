//! Multi-provider patch search aggregator with SQLite caching and quick links.

pub mod custom;
pub mod github;
pub mod twodfan;
pub mod vndb;

use sqlx::{Pool, Sqlite};
use tauri::AppHandle;

use crate::commands::error::CmdResult;
use crate::commands::model::GameDetail;
use crate::commands::util::now_iso8601;

use super::model::{
    PatchCategory, PatchSearchResult, ProviderSearchStatus, QuickSearchLink,
};
use super::store;

const CACHE_KEY: &str = "aggregated_v2";
const CACHE_TTL_SECONDS: i64 = 24 * 3600;

fn url_encode(raw: &str) -> String {
    let mut out = String::new();
    for b in raw.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(*b as char);
        } else {
            use std::fmt::Write;
            let _ = write!(&mut out, "%{b:02X}");
        }
    }
    out
}

pub fn build_quick_links(game: &GameDetail, keyword: Option<&str>) -> Vec<QuickSearchLink> {
    let g = &game.game;
    let kw = keyword.map(str::trim).filter(|s| !s.is_empty());
    let title = kw
        .or_else(|| {
            g.original_title
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
        })
        .unwrap_or(&g.title);
    let cn_or_kw = kw.unwrap_or(&g.title);
    let q_title = url_encode(title);
    let q_cn = url_encode(cn_or_kw);

    let mut links = Vec::new();
    if kw.is_none() {
        if let Some(vid) = g.vndb_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let vid_norm = if vid.starts_with('v') {
                vid.to_string()
            } else {
                format!("v{vid}")
            };
            links.push(QuickSearchLink {
                id: "vndb".into(),
                label: "VNDB 发行与补丁页".into(),
                url: format!("https://vndb.org/{vid_norm}"),
            });
        } else {
            links.push(QuickSearchLink {
                id: "vndb".into(),
                label: "在 VNDB 搜索".into(),
                url: format!("https://vndb.org/v?q={q_title}"),
            });
        }

        if let Some(tid) = g.twodfan_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            links.push(QuickSearchLink {
                id: "twodfan".into(),
                label: "2DFan 条目与下载".into(),
                url: format!("https://2dfan.com/subjects/{tid}/downloads"),
            });
        } else {
            links.push(QuickSearchLink {
                id: "twodfan".into(),
                label: "在 2DFan 搜索".into(),
                url: format!("https://2dfan.com/search?keyword={q_cn}"),
            });
        }

        if let Some(bid) = g.bangumi_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            links.push(QuickSearchLink {
                id: "bangumi".into(),
                label: "Bangumi 条目讨论".into(),
                url: format!("https://bgm.tv/subject/{bid}"),
            });
        }
    } else {
        links.push(QuickSearchLink {
            id: "vndb".into(),
            label: "在 VNDB 搜索".into(),
            url: format!("https://vndb.org/v?q={q_title}"),
        });
        links.push(QuickSearchLink {
            id: "twodfan".into(),
            label: "在 2DFan 搜索".into(),
            url: format!("https://2dfan.com/search?keyword={q_cn}"),
        });
    }

    links.push(QuickSearchLink {
        id: "steam".into(),
        label: "Steam 社区指南检索".into(),
        url: format!("https://steamcommunity.com/app/0/guides/?searchText={q_title}"),
    });
    links.push(QuickSearchLink {
        id: "github".into(),
        label: "GitHub 补丁仓库检索".into(),
        url: format!("https://github.com/search?q={q_title}+patch+OR+汉化&type=repositories"),
    });

    links
}

fn category_rank(cat: PatchCategory) -> u8 {
    match cat {
        PatchCategory::Translation => 0,
        PatchCategory::R18 => 1,
        PatchCategory::Official => 2,
        PatchCategory::Fix => 3,
        PatchCategory::Other => 4,
    }
}

pub async fn search_all_sources(
    app: &AppHandle,
    db: &Pool<Sqlite>,
    game_id: i64,
    force_refresh: bool,
    keyword: Option<String>,
) -> CmdResult<PatchSearchResult> {
    let custom_kw = keyword
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    if custom_kw.is_none() && !force_refresh {
        if let Some(cached) = store::cache_get(db, game_id, CACHE_KEY, CACHE_TTL_SECONDS).await? {
            return Ok(cached);
        }
    }

    let game = crate::commands::games::game_get(app.clone(), game_id).await?;
    let quick_links = build_quick_links(&game, custom_kw.as_deref());
    let custom_sources = store::custom_sources_get(db).await?;

    let fallback_title = game
        .game
        .original_title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&game.game.title)
        .to_string();
    let search_kw = custom_kw.clone().unwrap_or_else(|| fallback_title.clone());

    let vndb_fut = async {
        if custom_kw.is_none() {
            if let Some(vid) = game.game.vndb_id.as_deref().filter(|s| !s.trim().is_empty()) {
                return Some(vndb::search_vndb_patches(vid).await);
            }
        }
        match vndb::resolve_vn_id_by_keyword(&search_kw).await {
            Ok(Some(resolved_id)) => Some(vndb::search_vndb_patches(&resolved_id).await),
            Ok(None) => Some(Ok(Vec::new())),
            Err(e) => Some(Err(e)),
        }
    };

    let twodfan_fut = async {
        if custom_kw.is_none() {
            if let Some(tid) = game.game.twodfan_id.as_deref().filter(|s| !s.trim().is_empty()) {
                return Some(twodfan::search_twodfan_patches(tid).await);
            }
        }
        None
    };

    let github_fut = github::search_github_patches(&search_kw);

    let (vndb_res, twodfan_res, github_res) = tokio::join!(vndb_fut, twodfan_fut, github_fut);

    let mut candidates = Vec::new();
    let mut providers = Vec::new();
    let mut any_real_success = false;
    let mut any_real_error = false;
    let mut any_needs_verification = false;

    match vndb_res {
        Some(Ok(items)) => {
            any_real_success = true;
            providers.push(ProviderSearchStatus {
                provider: "vndb".into(),
                label: "VNDB".into(),
                ok: true,
                count: items.len(),
                error: None,
                needs_verification: false,
            });
            candidates.extend(items);
        }
        Some(Err(e)) => {
            any_real_error = true;
            providers.push(ProviderSearchStatus {
                provider: "vndb".into(),
                label: "VNDB".into(),
                ok: false,
                count: 0,
                error: Some(e.0),
                needs_verification: false,
            });
        }
        None => {}
    }

    match twodfan_res {
        Some(Ok(items)) => {
            any_real_success = true;
            providers.push(ProviderSearchStatus {
                provider: "twodfan".into(),
                label: "2DFan".into(),
                ok: true,
                count: items.len(),
                error: None,
                needs_verification: false,
            });
            candidates.extend(items);
        }
        Some(Err(e)) => {
            any_real_error = true;
            let needs_verify = e.0.contains("验证") || e.0.contains("登录") || e.0.contains("403");
            if needs_verify {
                any_needs_verification = true;
            }
            providers.push(ProviderSearchStatus {
                provider: "twodfan".into(),
                label: "2DFan".into(),
                ok: false,
                count: 0,
                error: Some(e.0),
                needs_verification: needs_verify,
            });
        }
        None => {
            providers.push(ProviderSearchStatus {
                provider: "twodfan".into(),
                label: "2DFan".into(),
                ok: true,
                count: 0,
                error: Some(if custom_kw.is_some() {
                    "关键词检索不走 2DFan 绑定条目，可用下方「在 2DFan 搜索」".into()
                } else {
                    "未绑定 2DFan 条目，可在「攻略与关联」或资料匹配中绑定".into()
                }),
                needs_verification: false,
            });
        }
    }

    match github_res {
        Ok(items) => {
            any_real_success = true;
            providers.push(ProviderSearchStatus {
                provider: "github".into(),
                label: "GitHub".into(),
                ok: true,
                count: items.len(),
                error: None,
                needs_verification: false,
            });
            candidates.extend(items);
        }
        Err(e) => {
            any_real_error = true;
            providers.push(ProviderSearchStatus {
                provider: "github".into(),
                label: "GitHub".into(),
                ok: false,
                count: 0,
                error: Some(e.0),
                needs_verification: false,
            });
        }
    }

    for src in custom_sources.into_iter().filter(|s| s.enabled) {
        match custom::search_custom_source(&src, &game).await {
            Ok(items) => {
                any_real_success = true;
                providers.push(ProviderSearchStatus {
                    provider: format!("custom:{}", src.id),
                    label: src.name.clone(),
                    ok: true,
                    count: items.len(),
                    error: None,
                    needs_verification: false,
                });
                candidates.extend(items);
            }
            Err(e) => {
                any_real_error = true;
                providers.push(ProviderSearchStatus {
                    provider: format!("custom:{}", src.id),
                    label: src.name.clone(),
                    ok: false,
                    count: 0,
                    error: Some(e.0),
                    needs_verification: false,
                });
            }
        }
    }

    candidates.sort_by(|a, b| {
        category_rank(a.category)
            .cmp(&category_rank(b.category))
            .then_with(|| b.direct_download_url.is_some().cmp(&a.direct_download_url.is_some()))
            .then_with(|| a.machine_translation.cmp(&b.machine_translation))
            .then_with(|| b.released.cmp(&a.released))
    });

    let result = PatchSearchResult {
        candidates,
        providers,
        quick_links,
        from_cache: false,
        fetched_at: now_iso8601(),
    };

    // Never poison cache when custom keyword is used, when 2DFan needs verification,
    // or when an active provider errored and yielded zero results.
    let should_cache = custom_kw.is_none()
        && !any_needs_verification
        && any_real_success
        && (!result.candidates.is_empty() || !any_real_error);
    if should_cache {
        let _ = store::cache_put(db, game_id, CACHE_KEY, &result).await;
    }

    Ok(result)
}
