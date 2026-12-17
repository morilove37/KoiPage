//! VNDB Releases API patch source (`patch = 1`) with optional keyword VN resolution.

use serde::Deserialize;

use crate::commands::error::{CmdError, CmdResult};

use super::super::model::{PatchCandidate, PatchCategory};

const VN_ENDPOINT: &str = "https://api.vndb.org/kana/vn";
const RELEASE_ENDPOINT: &str = "https://api.vndb.org/kana/release";
const FIELDS: &str = "id,title,alttitle,released,languages{lang,title,mtl},\
official,freeware,patch,notes,producers{id,name,developer,publisher},extlinks{url,label,name}";

#[derive(Debug, Deserialize)]
struct KanaVnsResponse {
    #[serde(default)]
    results: Vec<KanaVnHit>,
}

#[derive(Debug, Deserialize)]
struct KanaVnHit {
    id: String,
}

#[derive(Debug, Deserialize)]
struct KanaReleasesResponse {
    #[serde(default)]
    results: Vec<KanaRelease>,
}

#[derive(Debug, Deserialize)]
struct KanaRelease {
    id: String,
    title: Option<String>,
    alttitle: Option<String>,
    released: Option<String>,
    #[serde(default)]
    languages: Vec<KanaLang>,
    #[serde(default)]
    official: bool,
    #[allow(dead_code)]
    #[serde(default)]
    freeware: bool,
    notes: Option<String>,
    #[serde(default)]
    producers: Vec<KanaProducer>,
    #[serde(default)]
    extlinks: Vec<KanaExtLink>,
}

#[derive(Debug, Deserialize)]
struct KanaLang {
    lang: String,
    #[serde(default)]
    mtl: bool,
}

#[derive(Debug, Deserialize)]
struct KanaProducer {
    name: Option<String>,
}

#[derive(Debug, Deserialize)]
struct KanaExtLink {
    url: String,
    label: Option<String>,
    name: Option<String>,
}

fn is_direct_download_url(url: &str) -> bool {
    let lower = url.split(['?', '#']).next().unwrap_or(url).to_ascii_lowercase();
    [".zip", ".7z", ".rar", ".exe", ".msi", ".ips", ".bps", ".xdelta", ".xdelta3", ".vcdiff"]
        .iter()
        .any(|ext| lower.ends_with(ext))
}

fn classify_release(rel: &KanaRelease) -> PatchCategory {
    let text = format!(
        "{} {} {}",
        rel.title.as_deref().unwrap_or(""),
        rel.alttitle.as_deref().unwrap_or(""),
        rel.notes.as_deref().unwrap_or("")
    )
    .to_ascii_lowercase();

    if ["18+", "r18", "r-18", "adult", "uncensor", "restoration", "mosaic", "h-patch", "反和谐"]
        .iter()
        .any(|k| text.contains(k))
    {
        return PatchCategory::R18;
    }

    let has_zh = rel
        .languages
        .iter()
        .any(|l| matches!(l.lang.as_str(), "zh-Hans" | "zh-Hant" | "zh"));
    if has_zh
        || ["汉化", "漢化", "中文", "translation", "english patch", "fan translation"]
            .iter()
            .any(|k| text.contains(k))
    {
        return PatchCategory::Translation;
    }
    if rel.official
        || ["official", "update", "ver.", "version", "修正パッチ", "アップデート", "アペンド"]
            .iter()
            .any(|k| text.contains(k))
    {
        return PatchCategory::Official;
    }
    if ["fix", "bug", "compat", "win10", "win11", "crash", "font"]
        .iter()
        .any(|k| text.contains(k))
    {
        return PatchCategory::Fix;
    }
    PatchCategory::Other
}

fn build_client() -> CmdResult<reqwest::Client> {
    crate::net::proxy::shared(crate::net::proxy::Profile::Plain)
        .map_err(|e| CmdError(format!("创建 VNDB 客户端失败：{}", e.0)))
}

const VNDB_USER_AGENT: &str = "KoiPage/0.8 (https://github.com/morilove37/koipage)";
const VNDB_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(15);

pub async fn resolve_vn_id_by_keyword(keyword: &str) -> CmdResult<Option<String>> {
    let clean = keyword.trim();
    if clean.is_empty() {
        return Ok(None);
    }
    let client = build_client()?;
    let body = serde_json::json!({
        "filters": ["search", "=", clean],
        "fields": "id,title",
        "results": 1
    });
    let resp = client
        .post(VN_ENDPOINT)
        .header(reqwest::header::USER_AGENT, VNDB_USER_AGENT)
        .timeout(VNDB_TIMEOUT)
        .json(&body)
        .send()
        .await
        .map_err(|e| CmdError(format!("VNDB 搜索请求失败：{e}{}", crate::net::proxy::failure_hint())))?;
    if !resp.status().is_success() {
        return Err(CmdError(format!("VNDB 搜索返回错误状态：{}", resp.status())));
    }
    let parsed: KanaVnsResponse = resp
        .json()
        .await
        .map_err(|e| CmdError(format!("解析 VNDB 搜索响应失败：{e}")))?;
    Ok(parsed.results.into_iter().next().map(|v| v.id))
}

pub fn parse_vndb_releases(json: &str) -> CmdResult<Vec<PatchCandidate>> {
    let parsed: KanaReleasesResponse = serde_json::from_str(json)
        .map_err(|e| CmdError(format!("解析 VNDB 补丁响应失败：{e}")))?;

    let mut out = Vec::new();
    for rel in parsed.results {
        let raw_title = rel
            .alttitle
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| rel.title.as_deref().map(str::trim).filter(|s| !s.is_empty()))
            .unwrap_or(&rel.id)
            .to_string();

        let category = classify_release(&rel);
        let languages: Vec<String> = rel.languages.iter().map(|l| l.lang.clone()).collect();
        let mtl = !rel.languages.is_empty() && rel.languages.iter().all(|l| l.mtl);

        let title = if category == PatchCategory::Translation
            && !raw_title.contains("补丁")
            && !raw_title.contains("汉化")
            && !raw_title.to_ascii_lowercase().contains("patch")
        {
            if mtl {
                format!("{raw_title}（机翻汉化补丁）")
            } else if languages.iter().any(|l| l == "zh-Hant") {
                format!("{raw_title}（繁中汉化补丁）")
            } else if languages.iter().any(|l| l.starts_with("zh")) {
                format!("{raw_title}（简中汉化补丁）")
            } else {
                raw_title
            }
        } else {
            raw_title
        };

        let producer = rel
            .producers
            .iter()
            .filter_map(|p| p.name.as_deref().map(str::trim))
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(" / ");

        let direct_download_url = rel
            .extlinks
            .iter()
            .find(|l| is_direct_download_url(&l.url))
            .map(|l| l.url.clone());

        let page_url = rel
            .extlinks
            .iter()
            .find(|l| !is_direct_download_url(&l.url))
            .map(|l| l.url.clone())
            .or_else(|| Some(format!("https://vndb.org/{}", rel.id)));

        let mut note_parts = Vec::new();
        if let Some(n) = rel.notes.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            note_parts.push(n.chars().take(280).collect::<String>());
        }
        for ext in &rel.extlinks {
            if let Some(label) = ext.label.as_deref().or(ext.name.as_deref()) {
                if !label.is_empty() && !note_parts.iter().any(|p| p.contains(label)) {
                    note_parts.push(format!("链接：{label}"));
                }
            }
        }

        out.push(PatchCandidate {
            id: format!("vndb:{}", rel.id),
            provider: "vndb".into(),
            provider_label: "VNDB".into(),
            title,
            category,
            languages,
            version: None,
            released: rel.released.filter(|s| !s.is_empty() && s != "tba"),
            producer: (!producer.is_empty()).then_some(producer),
            official: rel.official,
            machine_translation: mtl,
            notes: (!note_parts.is_empty()).then(|| note_parts.join(" · ")),
            url: page_url,
            direct_download_url,
            expected_sha256: None,
        });
    }

    Ok(out)
}

pub async fn search_vndb_patches(vndb_id: &str) -> CmdResult<Vec<PatchCandidate>> {
    let clean = vndb_id.trim();
    if clean.is_empty() {
        return Ok(Vec::new());
    }
    let id = if clean.starts_with('v') {
        clean.to_string()
    } else {
        format!("v{clean}")
    };

    let client = build_client()?;
    let body = serde_json::json!({
        "filters": ["and", ["vn", "=", ["id", "=", id]], ["patch", "=", 1]],
        "fields": FIELDS,
        "results": 50
    });

    let resp = client
        .post(RELEASE_ENDPOINT)
        .header(reqwest::header::USER_AGENT, VNDB_USER_AGENT)
        .timeout(VNDB_TIMEOUT)
        .json(&body)
        .send()
        .await
        .map_err(|e| CmdError(format!("VNDB 补丁请求失败：{e}{}", crate::net::proxy::failure_hint())))?;

    if !resp.status().is_success() {
        return Err(CmdError(format!("VNDB 返回错误状态：{}", resp.status())));
    }
    let text = resp
        .text()
        .await
        .map_err(|e| CmdError(format!("读取 VNDB 响应失败：{e}")))?;
    parse_vndb_releases(&text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_vndb_patch_releases_and_classifies() {
        let json = r#"{
            "results": [
                {
                    "id": "r1001",
                    "title": "CLANNAD Chinese Fan Translation",
                    "alttitle": "CLANNAD 简体中文汉化补丁 v1.2",
                    "released": "2020-05-01",
                    "languages": [{"lang": "zh-Hans", "mtl": false}],
                    "official": false,
                    "freeware": true,
                    "notes": "Full voice & text",
                    "producers": [{"name": "某汉化组"}],
                    "extlinks": [
                        {"url": "https://example.org/patch_v1.2.7z", "label": "Direct"},
                        {"url": "https://example.org/release", "label": "Homepage"}
                    ]
                },
                {
                    "id": "r1002",
                    "title": "18+ Restoration Patch",
                    "released": "2021-01-10",
                    "languages": [{"lang": "en", "mtl": false}],
                    "official": true,
                    "producers": [{"name": "Publisher"}],
                    "extlinks": []
                },
                {
                    "id": "r1003",
                    "title": "Qianlian * Wanhua",
                    "alttitle": "千恋*万花",
                    "released": "2016-11-30",
                    "languages": [{"lang": "zh-Hans", "mtl": false}],
                    "official": false,
                    "producers": [{"name": "心愿屋汉化组"}],
                    "extlinks": []
                }
            ]
        }"#;
        let items = parse_vndb_releases(json).unwrap();
        assert_eq!(items.len(), 3);
        assert_eq!(items[0].category, PatchCategory::Translation);
        assert_eq!(
            items[0].direct_download_url.as_deref(),
            Some("https://example.org/patch_v1.2.7z")
        );
        assert_eq!(items[0].url.as_deref(), Some("https://example.org/release"));
        assert_eq!(items[1].category, PatchCategory::R18);
        assert!(items[1].official);
        assert_eq!(items[1].url.as_deref(), Some("https://vndb.org/r1002"));
        assert_eq!(items[2].title, "千恋*万花（简中汉化补丁）");
    }
}
