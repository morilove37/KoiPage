//! User-subscribed custom JSON patch manifest sources.
//!
//! Expected manifest JSON format:
//! ```json
//! {
//!   "name": "Community Patches",
//!   "patches": [
//!     {
//!       "id": "optional-id",
//!       "title": "简体中文汉化补丁 v1.1",
//!       "category": "translation",
//!       "version": "1.1",
//!       "author": "某汉化组",
//!       "released": "2025-06-01",
//!       "notes": "支持 Steam 版",
//!       "url": "https://example.com/release-page",
//!       "downloadUrl": "https://example.com/patch-v1.1.7z",
//!       "sha256": "...",
//!       "languages": ["zh-Hans"],
//!       "official": false,
//!       "machineTranslation": false,
//!       "vndbId": "v21",
//!       "bangumiId": "51",
//!       "twodfanId": "21",
//!       "titles": ["CLANNAD", "クラナド"]
//!     }
//!   ]
//! }
//! ```

use serde::Deserialize;

use crate::commands::error::{CmdError, CmdResult};
use crate::commands::model::GameDetail;
use crate::metadata::matching::normalise;

use super::super::model::{CustomPatchSource, PatchCandidate, PatchCategory};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CustomManifest {
    name: Option<String>,
    #[serde(default)]
    patches: Vec<CustomManifestItem>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CustomManifestItem {
    id: Option<String>,
    title: String,
    category: Option<String>,
    version: Option<String>,
    author: Option<String>,
    released: Option<String>,
    notes: Option<String>,
    url: Option<String>,
    download_url: Option<String>,
    sha256: Option<String>,
    #[serde(default)]
    languages: Vec<String>,
    #[serde(default)]
    official: bool,
    #[serde(default)]
    machine_translation: bool,
    vndb_id: Option<String>,
    bangumi_id: Option<String>,
    twodfan_id: Option<String>,
    #[serde(default)]
    titles: Vec<String>,
}

fn strip_v(s: &str) -> &str {
    s.strip_prefix('v').unwrap_or(s)
}

fn same_id(a: Option<&str>, b: Option<&str>) -> bool {
    let Some(a) = a.map(str::trim).filter(|s| !s.is_empty()) else {
        return false;
    };
    let Some(b) = b.map(str::trim).filter(|s| !s.is_empty()) else {
        return false;
    };
    strip_v(a).eq_ignore_ascii_case(strip_v(b))
}

fn matches_game(item: &CustomManifestItem, game: &GameDetail) -> bool {
    let g = &game.game;
    if same_id(item.vndb_id.as_deref(), g.vndb_id.as_deref())
        || same_id(item.bangumi_id.as_deref(), g.bangumi_id.as_deref())
        || same_id(item.twodfan_id.as_deref(), g.twodfan_id.as_deref())
    {
        return true;
    }

    let g_title = normalise(&g.title);
    let g_orig = g.original_title.as_deref().map(normalise);
    for t in &item.titles {
        let nt = normalise(t);
        if nt.is_empty() {
            continue;
        }
        if nt == g_title || g_orig.as_deref() == Some(nt.as_str()) {
            return true;
        }
    }
    false
}

pub fn parse_custom_manifest(
    source: &CustomPatchSource,
    json: &str,
    game: &GameDetail,
) -> CmdResult<Vec<PatchCandidate>> {
    let manifest: CustomManifest = serde_json::from_str(json)
        .map_err(|e| CmdError(format!("自定义补丁源「{}」JSON 解析失败：{e}", source.name)))?;
    let label = manifest
        .name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&source.name)
        .to_string();

    let mut out = Vec::new();
    for (idx, item) in manifest.patches.into_iter().enumerate() {
        if !matches_game(&item, game) {
            continue;
        }
        let cid = item
            .id
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("{}:{idx}", source.id));
        out.push(PatchCandidate {
            id: format!("custom:{cid}"),
            provider: format!("custom:{}", source.id),
            provider_label: label.clone(),
            title: item.title,
            category: item
                .category
                .as_deref()
                .map(PatchCategory::from_db)
                .unwrap_or(PatchCategory::Other),
            languages: item.languages,
            version: item.version,
            released: item.released,
            producer: item.author,
            official: item.official,
            machine_translation: item.machine_translation,
            notes: item.notes,
            url: item.url,
            direct_download_url: item.download_url,
            expected_sha256: item.sha256,
        });
    }
    Ok(out)
}

pub async fn search_custom_source(
    source: &CustomPatchSource,
    game: &GameDetail,
) -> CmdResult<Vec<PatchCandidate>> {
    let loc = source.url.trim();
    if loc.is_empty() {
        return Ok(Vec::new());
    }

    let text = if loc.starts_with("http://") || loc.starts_with("https://") {
        let client = crate::net::proxy::apply(
            reqwest::Client::builder()
                .user_agent("KoiPage/0.8")
                .timeout(std::time::Duration::from_secs(15)),
        )
        .build()
        .map_err(|e| CmdError(format!("创建自定义源客户端失败：{e}")))?;
        let resp = client
            .get(loc)
            .send()
            .await
            .map_err(|e| CmdError(format!("请求自定义补丁源失败：{e}{}", crate::net::proxy::failure_hint())))?
            .error_for_status()
            .map_err(|e| CmdError(format!("自定义补丁源返回错误：{e}")))?;
        resp.text()
            .await
            .map_err(|e| CmdError(format!("读取自定义补丁源失败：{e}")))?
    } else {
        std::fs::read_to_string(loc)
            .map_err(|e| CmdError(format!("读取本地自定义补丁源失败：{e}")))?
    };

    parse_custom_manifest(source, &text, game)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::model::{Game, GameDetail};

    fn dummy_game() -> GameDetail {
        GameDetail {
            game: Game {
                id: 1,
                title: "CLANNAD".into(),
                original_title: Some("クラナド".into()),
                developer: None,
                release_date: None,
                status: "unplayed".into(),
                rating: None,
                favorite: 0,
                cover_path: None,
                description: None,
                install_path: "E:\\Games\\CLANNAD".into(),
                exe_path: None,
                launch_args: None,
                workdir: None,
                save_path: None,
                play_time_seconds: 0,
                last_played_at: None,
                notes: None,
                vndb_id: Some("v4".into()),
                bangumi_id: Some("51".into()),
                twodfan_id: Some("21".into()),
                sort_order: 0,
                created_at: String::new(),
                updated_at: String::new(),
            },
            tags: Vec::new(),
        }
    }

    #[test]
    fn matches_custom_manifest_by_ids_or_title() {
        let src = CustomPatchSource {
            id: "s1".into(),
            name: "Community".into(),
            url: "https://example.com/index.json".into(),
            enabled: true,
        };
        let json = r#"{
            "name": "GalPatch Hub",
            "patches": [
                {
                    "id": "p1",
                    "title": "CLANNAD 汉化修正补丁",
                    "category": "translation",
                    "version": "1.2",
                    "downloadUrl": "https://example.com/clannad.7z",
                    "sha256": "abc123",
                    "vndbId": "4"
                },
                {
                    "id": "p2",
                    "title": "Other Game Patch",
                    "vndbId": "v99999",
                    "titles": ["Other"]
                }
            ]
        }"#;
        let items = parse_custom_manifest(&src, json, &dummy_game()).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].provider_label, "GalPatch Hub");
        assert_eq!(items[0].expected_sha256.as_deref(), Some("abc123"));
    }
}
