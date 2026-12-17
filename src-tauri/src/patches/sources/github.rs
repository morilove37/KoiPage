//! GitHub public repositories search for community translation/fix patches.

use serde::Deserialize;

use crate::commands::error::{CmdError, CmdResult};

use super::super::model::{PatchCandidate, PatchCategory};

const SEARCH_ENDPOINT: &str = "https://api.github.com/search/repositories";

#[derive(Debug, Deserialize)]
struct GithubSearchResponse {
    #[serde(default)]
    items: Vec<GithubRepo>,
}

#[derive(Debug, Deserialize)]
struct GithubRepo {
    id: u64,
    full_name: String,
    html_url: String,
    description: Option<String>,
    stargazers_count: u64,
    updated_at: Option<String>,
    owner: Option<GithubOwner>,
}

#[derive(Debug, Deserialize)]
struct GithubOwner {
    login: String,
}

fn classify_repo(name: &str, desc: &str) -> (PatchCategory, bool) {
    let hay = format!("{name} {desc}").to_ascii_lowercase();
    let mtl = ["machine", "gpt", "llm", "deepl", "机翻", "ai翻译"]
        .iter()
        .any(|k| hay.contains(k));
    let cat = if ["r18", "18+", "uncensor", "反和谐", "去码"]
        .iter()
        .any(|k| hay.contains(k))
    {
        PatchCategory::R18
    } else if [
        "汉化", "漢化", "中文", "localization", "translation", "chs", "cht", "zh-cn", "localiz",
    ]
    .iter()
    .any(|k| hay.contains(k))
    {
        PatchCategory::Translation
    } else if ["fix", "hook", "compat", "修复", "兼容", "patch"]
        .iter()
        .any(|k| hay.contains(k))
    {
        PatchCategory::Fix
    } else {
        PatchCategory::Other
    };
    (cat, mtl)
}

pub fn parse_github_search(json: &str) -> CmdResult<Vec<PatchCandidate>> {
    let parsed: GithubSearchResponse = serde_json::from_str(json)
        .map_err(|e| CmdError(format!("解析 GitHub 搜索结果失败：{e}")))?;

    let mut out = Vec::new();
    for repo in parsed.items {
        let desc = repo.description.as_deref().unwrap_or("").trim();
        let (category, mtl) = classify_repo(&repo.full_name, desc);
        let released = repo
            .updated_at
            .as_deref()
            .and_then(|s| s.get(..10))
            .map(str::to_string);
        let mut note_parts = Vec::new();
        if !desc.is_empty() {
            note_parts.push(desc.chars().take(180).collect::<String>());
        }
        note_parts.push(format!("★ {}", repo.stargazers_count));

        out.push(PatchCandidate {
            id: format!("github:{}", repo.id),
            provider: "github".into(),
            provider_label: "GitHub".into(),
            title: repo.full_name.clone(),
            category,
            languages: if category == PatchCategory::Translation {
                vec!["zh-Hans".into()]
            } else {
                Vec::new()
            },
            version: None,
            released,
            producer: repo.owner.map(|o| o.login),
            official: false,
            machine_translation: mtl,
            notes: Some(note_parts.join(" · ")),
            url: Some(repo.html_url),
            direct_download_url: None,
            expected_sha256: None,
        });
    }
    Ok(out)
}

pub async fn search_github_patches(keyword: &str) -> CmdResult<Vec<PatchCandidate>> {
    let clean = keyword.trim();
    if clean.is_empty() {
        return Ok(Vec::new());
    }

    let query = format!("{clean} patch OR 汉化 OR localization");
    let url = reqwest::Url::parse_with_params(
        SEARCH_ENDPOINT,
        &[("q", query.as_str()), ("sort", "stars"), ("per_page", "6")],
    )
    .map_err(|_| CmdError("GitHub 搜索地址无效".into()))?;

    let client = crate::net::proxy::shared(crate::net::proxy::Profile::Plain)
        .map_err(|e| CmdError(format!("创建 GitHub 客户端失败：{}", e.0)))?;

    let resp = client
        .get(url)
        .header(reqwest::header::USER_AGENT, "KoiPage/0.8")
        .timeout(std::time::Duration::from_secs(12))
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| CmdError(format!("GitHub 搜索请求失败：{e}{}", crate::net::proxy::failure_hint())))?;

    if !resp.status().is_success() {
        return Err(CmdError(format!("GitHub 返回状态 {}", resp.status())));
    }
    let text = resp
        .text()
        .await
        .map_err(|e| CmdError(format!("读取 GitHub 响应失败：{e}")))?;
    parse_github_search(&text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_github_repos_and_flags_mtl() {
        let json = r#"{
            "items": [
                {
                    "id": 123,
                    "full_name": "user/sakuranotoki_localization",
                    "html_url": "https://github.com/user/sakuranotoki_localization",
                    "description": "machine-translated version",
                    "stargazers_count": 4,
                    "updated_at": "2026-01-01T12:00:00Z",
                    "owner": { "login": "user" }
                }
            ]
        }"#;
        let items = parse_github_search(json).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].category, PatchCategory::Translation);
        assert!(items[0].machine_translation);
        assert!(items[0].notes.as_deref().unwrap().contains("★ 4"));
    }
}
