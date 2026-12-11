//! 2DFan patch/download & topic scraper reusing `metadata::twodfan` session cookies & verification.

use scraper::Html;

use crate::commands::error::{CmdError, CmdResult};
use crate::metadata::twodfan::{absolute_url, fetch, first_text, selector, text, BASE, VERIFY_HINT};

use super::super::model::{PatchCandidate, PatchCategory};

const PATCH_KEYWORDS: &[&str] = &[
    "补丁", "補丁", "汉化", "漢化", "中文", "简中", "繁中", "反和谐", "反和諧",
    "r18", "r-18", "18+", "去码", "步兵", "修正", "修复", "patch", "chs", "cht",
    "nodvd", "免dvd", "破解",
];

fn is_save_archive_title(title: &str) -> bool {
    let lower = title.to_ascii_lowercase();
    (lower.contains("存档") || lower.contains("cg包") || lower.contains("全cg"))
        && !["补丁", "補丁", "汉化", "漢化", "反和谐", "r18", "patch", "修正", "修复"]
            .iter()
            .any(|k| lower.contains(k))
}

fn classify_twodfan_title(title: &str, kind: Option<&str>) -> PatchCategory {
    let hay = format!("{} {}", kind.unwrap_or(""), title).to_ascii_lowercase();
    if ["r18", "r-18", "18+", "反和谐", "反和諧", "去码", "步兵", "成人", "h补丁"]
        .iter()
        .any(|k| hay.contains(k))
    {
        PatchCategory::R18
    } else if ["汉化", "漢化", "中文", "简中", "繁中", "chs", "cht"]
        .iter()
        .any(|k| hay.contains(k))
    {
        PatchCategory::Translation
    } else if ["官方", "升级", "upgrade", "update", "ver."]
        .iter()
        .any(|k| hay.contains(k))
    {
        PatchCategory::Official
    } else if ["修正", "修复", "兼容", "fix", "nodvd", "免dvd"]
        .iter()
        .any(|k| hay.contains(k))
    {
        PatchCategory::Fix
    } else {
        PatchCategory::Other
    }
}

fn looks_like_patch(title: &str, kind: Option<&str>) -> bool {
    let hay = format!("{} {}", kind.unwrap_or(""), title).to_ascii_lowercase();
    if hay.contains("攻略") && !hay.contains("补丁") && !hay.contains("汉化") {
        return false;
    }
    PATCH_KEYWORDS.iter().any(|kw| hay.contains(kw))
}

fn is_verification_or_auth_error(err: &CmdError) -> bool {
    err.0.contains("验证") || err.0.contains("登录") || err.0.contains("403") || err.0.contains("401")
}

/// Parse `/subjects/{id}/downloads` or `/subjects/{id}` sidebar download entries.
pub fn parse_twodfan_downloads_html(html: &str) -> Vec<PatchCandidate> {
    let document = Html::parse_document(html);
    let mut out = Vec::new();
    let mut seen_urls = std::collections::HashSet::new();

    // 1. Structured rows on `/subjects/{id}/downloads` or topic-like cards
    for row in document.select(&selector(
        ".resource-topic-row, .resource-download-row, .download-row, .download-item",
    )) {
        let Some(link) = row
            .select(&selector(
                "a[href*='/downloads/'], a[href*='/topics/'], .resource-topic-row__title",
            ))
            .next()
        else {
            continue;
        };
        let href = link.attr("href").and_then(absolute_url);
        let Some(url) = href.clone() else { continue };
        if !seen_urls.insert(url.clone()) {
            continue;
        }
        let title = link
            .attr("title")
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| text(link));
        if title.is_empty() {
            continue;
        }
        let kind = first_text(row, ".resource-topic-row__type, .download-tag, .resource-tag");
        let published = row
            .select(&selector("time[datetime]"))
            .next()
            .and_then(|e| e.attr("datetime"))
            .map(str::to_owned);
        let id_part = url.rsplit('/').next().unwrap_or(&title);
        let is_save = is_save_archive_title(&title);

        out.push(PatchCandidate {
            id: format!("2dfan:dl:{id_part}"),
            provider: "twodfan".into(),
            provider_label: "2DFan".into(),
            title: title.clone(),
            category: if is_save {
                PatchCategory::Other
            } else {
                classify_twodfan_title(&title, kind.as_deref())
            },
            languages: vec!["zh-Hans".into()],
            version: None,
            released: published,
            producer: None,
            official: false,
            machine_translation: title.to_ascii_lowercase().contains("机翻"),
            notes: if is_save {
                Some("存档/资源".into())
            } else {
                kind.or_else(|| Some("2DFan 下载资源".into()))
            },
            url: Some(url),
            direct_download_url: None,
            expected_sha256: None,
        });
    }

    // 2. Sidebar & inline links `<a class="related-link" href="/downloads/19615">` or generic `/downloads/{id}` links
    for link in document.select(&selector("a[href*='/downloads/']")) {
        let Some(href) = link.attr("href") else { continue };
        // Ignore `/subjects/{id}/downloads` or `/downloads/new`
        let is_item_link = href
            .split(['?', '#'])
            .next()
            .and_then(|p| p.strip_prefix("/downloads/"))
            .is_some_and(|rest| !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit()));
        if !is_item_link {
            continue;
        }
        let Some(url) = absolute_url(href) else { continue };
        if !seen_urls.insert(url.clone()) {
            continue;
        }

        let title = link
            .attr("title")
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| first_text(link, ".related-link__key"))
            .unwrap_or_else(|| text(link));
        if title.is_empty() {
            continue;
        }
        let id_part = url.rsplit('/').next().unwrap_or(&title);
        let is_save = is_save_archive_title(&title);

        out.push(PatchCandidate {
            id: format!("2dfan:dl:{id_part}"),
            provider: "twodfan".into(),
            provider_label: "2DFan".into(),
            title: title.clone(),
            category: if is_save {
                PatchCategory::Other
            } else {
                classify_twodfan_title(&title, None)
            },
            languages: vec!["zh-Hans".into()],
            version: None,
            released: None,
            producer: None,
            official: false,
            machine_translation: title.to_ascii_lowercase().contains("机翻"),
            notes: Some(if is_save {
                "存档/资源".into()
            } else {
                "2DFan 相关下载".into()
            }),
            url: Some(url),
            direct_download_url: None,
            expected_sha256: None,
        });
    }

    out
}

pub async fn search_twodfan_patches(subject_id: &str) -> CmdResult<Vec<PatchCandidate>> {
    let clean = subject_id.trim();
    if clean.is_empty() || !clean.bytes().all(|b| b.is_ascii_digit()) {
        return Ok(Vec::new());
    }

    let mut out = Vec::new();
    let mut last_auth_err: Option<CmdError> = None;
    let mut any_page_ok = false;

    // 1. Primary patch source on 2DFan: `/subjects/{id}/downloads`
    if let Ok(dl_url) = reqwest::Url::parse(&format!("{BASE}/subjects/{clean}/downloads")) {
        match fetch(dl_url).await {
            Ok(html) => {
                any_page_ok = true;
                out.extend(parse_twodfan_downloads_html(&html));
            }
            Err(err) => {
                if is_verification_or_auth_error(&err) {
                    last_auth_err = Some(err);
                }
            }
        }
    }

    // 2. Fallback / supplement: subject detail page `/subjects/{id}` sidebar "相关下载"
    if out.is_empty() {
        if let Ok(subj_url) = reqwest::Url::parse(&format!("{BASE}/subjects/{clean}")) {
            match fetch(subj_url).await {
                Ok(html) => {
                    any_page_ok = true;
                    for item in parse_twodfan_downloads_html(&html) {
                        if !out.iter().any(|e| e.url == item.url) {
                            out.push(item);
                        }
                    }
                }
                Err(err) => {
                    if is_verification_or_auth_error(&err) {
                        last_auth_err = Some(err);
                    }
                }
            }
        }
    }

    // 3. Also inspect subject topics for patch posts (ignoring walkthroughs)
    match crate::metadata::twodfan_topics::topics(clean).await {
        Ok(topics) => {
            any_page_ok = true;
            for topic in topics {
                if !looks_like_patch(&topic.title, topic.kind.as_deref()) {
                    continue;
                }
                let topic_url = topic.url.clone();
                if out.iter().any(|existing| existing.url.as_deref() == Some(&topic_url)) {
                    continue;
                }
                out.push(PatchCandidate {
                    id: format!("2dfan:topic:{}", topic.topic_id),
                    provider: "twodfan".into(),
                    provider_label: "2DFan".into(),
                    title: topic.title.clone(),
                    category: classify_twodfan_title(&topic.title, topic.kind.as_deref()),
                    languages: vec!["zh-Hans".into()],
                    version: None,
                    released: topic.published_at,
                    producer: topic.author,
                    official: false,
                    machine_translation: topic.title.to_ascii_lowercase().contains("机翻"),
                    notes: topic.kind,
                    url: Some(topic_url),
                    direct_download_url: None,
                    expected_sha256: None,
                });
            }
        }
        Err(err) => {
            if is_verification_or_auth_error(&err) {
                last_auth_err = Some(err);
            }
        }
    }

    if !any_page_ok {
        if let Some(err) = last_auth_err {
            return Err(err);
        }
        return Err(CmdError(format!("2DFan 补丁读取失败。{VERIFY_HINT}")));
    }

    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filters_and_classifies_twodfan_patch_items() {
        assert!(looks_like_patch("CLANNAD 简体中文汉化补丁 v1.0", Some("资源")));
        assert!(looks_like_patch("Steam版反和谐补丁", None));
        assert!(!looks_like_patch("CLANNAD 宿管智代线攻略", Some("攻略")));
        assert_eq!(
            classify_twodfan_title("Steam版R18反和谐补丁", None),
            PatchCategory::R18
        );
        assert_eq!(
            classify_twodfan_title("简体中文汉化补丁", None),
            PatchCategory::Translation
        );
    }

    #[test]
    fn parses_real_twodfan_subject_sidebar_and_download_rows() {
        let html = r#"
        <section class="sidebar-section">
          <h3 class="sidebar-section-title">
            相关下载
            <small>(<a class="nexus-inline-link" href="/subjects/3100/downloads">全部</a>)</small>
          </h3>
          <ul class="related-list">
            <li>
              <a class="related-link" title="千恋＊万花修正补丁" href="/downloads/8460">
                <span class="related-link__key">修正补丁</span>
              </a>
            </li>
            <li>
              <a class="related-link" title="千恋＊万花R18补丁" href="/downloads/19615">
                <span class="related-link__key">R18补丁</span>
              </a>
            </li>
            <li>
              <a class="related-link" title="千恋＊万花全CG存档" href="/downloads/8164">
                <span class="related-link__key">全CG存档</span>
              </a>
            </li>
          </ul>
        </section>"#;
        let items = parse_twodfan_downloads_html(html);
        assert_eq!(items.len(), 3);
        assert_eq!(items[0].title, "千恋＊万花修正补丁");
        assert_eq!(items[0].category, PatchCategory::Fix);
        assert_eq!(items[0].url.as_deref(), Some("https://2dfan.com/downloads/8460"));
        assert_eq!(items[1].category, PatchCategory::R18);
        assert_eq!(items[2].category, PatchCategory::Other);
        assert_eq!(items[2].notes.as_deref(), Some("存档/资源"));
    }
}
