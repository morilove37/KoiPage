//! Getchu's public catalogue (`www.getchu.com`).
//!
//! Getchu is the oldest surviving Japanese galgame shop database, and it is the
//! only source that reliably has a release date and brand for physical-only
//! releases that never reached VNDB.
//!
//! Two things make this module different from the others:
//!
//! * **EUC-JP.** The pages are not UTF-8, so they must be decoded before parsing
//!   or every Japanese character becomes mojibake and no title will ever match.
//! * **No stable class names.** The markup is 2000s-era table layout, so the
//!   parser reads labelled text (`ブランド名：…`) out of the document rather than
//!   selecting by CSS class. That survives the site's occasional restyling.

use super::{CmdError, CmdResult, MetadataCandidate, MetadataDetail, Provider, SourceRating};
use scraper::{ElementRef, Html, Selector};

const BASE: &str = "https://www.getchu.com";
const TIMEOUT: std::time::Duration = std::time::Duration::from_secs(20);
const TIMEOUT_MESSAGE: &str = "Getchu 请求超时，请稍后重试";

fn selector(css: &str) -> Selector {
    Selector::parse(css).expect("CSS literals in this module are covered by tests")
}

/// Decode a Getchu response: UTF-8 when it says so, EUC-JP otherwise.
pub(super) fn decode(bytes: &[u8]) -> String {
    let (text, _, malformed) = encoding_rs::EUC_JP.decode(bytes);
    if !malformed {
        // EUC-JP decoding of pure ASCII is identical to UTF-8, so a UTF-8 page
        // that happens to be ASCII still reads correctly.
        return text.into_owned();
    }
    match String::from_utf8(bytes.to_vec()) {
        Ok(value) => value,
        Err(_) => encoding_rs::EUC_JP.decode(bytes).0.into_owned(),
    }
}

/// Absolute URL for a root- or parent-relative Getchu asset.
fn absolute(value: &str) -> Option<String> {
    let value = value.trim();
    if value.is_empty() || value.starts_with("data:") { return None; }
    if value.starts_with("//") { return Some(format!("https:{value}")); }
    reqwest::Url::parse(&format!("{BASE}/soft.phtml")).ok()?.join(value).ok().map(|url| url.to_string())
}

fn is_soft_id(value: &str) -> bool {
    !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit())
}

/// `../soft.phtml?id=877668` → `877668`.
fn soft_id_from_href(href: &str) -> Option<String> {
    let marker = "soft.phtml?id=";
    let start = href.find(marker)? + marker.len();
    let rest = &href[start..];
    let end = rest.find(['&', '#', '"']).unwrap_or(rest.len());
    let id = &rest[..end];
    is_soft_id(id).then(|| id.to_string())
}

/// Getchu scores are 0-10 with one decimal, and `0` means "not rated yet".
fn score(value: f64) -> Option<f64> {
    (value.is_finite() && value > 0.0 && value <= 10.0).then(|| crate::rating::round_rating(value))
}

/// Text of an element with line breaks preserved at block boundaries.
///
/// Getchu's labels and values are separated by `<BR>`, so collapsing whitespace
/// first would glue `ブランド名：` to the previous line's value and make the
/// label scan match the wrong row.
fn block_text(root: ElementRef<'_>) -> String {
    let mut output = String::new();
    for node in root.descendants() {
        match node.value() {
            scraper::Node::Text(value) => output.push_str(value),
            scraper::Node::Element(element) if matches!(element.name(), "br" | "p" | "tr" | "div" | "li" | "td") => output.push('\n'),
            _ => {}
        }
    }
    output.lines().map(str::trim).filter(|line| !line.is_empty()).collect::<Vec<_>>().join("\n")
}

/// First value following `label` on its own line, e.g. `発売日：2026/10/01`.
fn labelled(text: &str, labels: &[&str]) -> Option<String> {
    for line in text.lines() {
        for label in labels {
            let Some(rest) = line.split_once(label).map(|(_, rest)| rest) else { continue };
            let value = rest.trim_start_matches([':', '：', ' ', '\u{3000}']).trim();
            // A label with nothing after it on the same line is a header cell; the
            // value would be on the next line, which is not worth guessing.
            if !value.is_empty() {
                return Some(value.split('\u{3000}').next().unwrap_or(value).trim().to_string())
                    .filter(|value| !value.is_empty());
            }
        }
    }
    None
}

fn normalise_date(value: &str) -> Option<String> {
    let cleaned: String = value
        .chars()
        .map(|ch| if ch == '年' || ch == '月' || ch == '/' || ch == '.' { '-' } else { ch })
        .filter(|ch| *ch != '日' && *ch != ' ')
        .collect();
    let parts: Vec<&str> = cleaned.split('-').filter(|part| !part.is_empty()).collect();
    if parts.len() != 3 || parts[0].len() != 4 { return None; }
    if !parts.iter().all(|part| part.chars().all(|ch| ch.is_ascii_digit())) { return None; }
    let month: u32 = parts[1].parse().ok()?;
    let day: u32 = parts[2].parse().ok()?;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) { return None; }
    Some(format!("{}-{:0>2}-{:0>2}", parts[0], month, day))
}

fn parse_search(html: &str, limit: usize) -> CmdResult<Vec<MetadataCandidate>> {
    let document = Html::parse_document(html);
    let mut result: Vec<MetadataCandidate> = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    for link in document.select(&selector("a[href*='soft.phtml?id=']")) {
        if result.len() >= limit { break; }
        let Some(href) = link.attr("href") else { continue };
        let Some(id) = soft_id_from_href(href) else { continue };
        if seen.contains(&id) { continue; }
        // The result list links each work twice (thumbnail and title); the title
        // link is the one with real text in it.
        let title = link.text().collect::<Vec<_>>().join(" ").split_whitespace().collect::<Vec<_>>().join(" ");
        if title.is_empty() || title.chars().count() < 2 { continue; }
        seen.push(id.clone());
        // Everything for one work lives in the enclosing `<li>` of the result list.
        let block = enclosing_list_item(link);
        let text = block.map(block_text).unwrap_or_default();
        let cover_url = block.and_then(|element| {
            element.select(&selector("img[data-original]")).next().and_then(|img| img.attr("data-original")).and_then(absolute)
                .or_else(|| element.select(&selector("img[src*='brandnew']")).next().and_then(|img| img.attr("src")).and_then(absolute))
        });
        result.push(MetadataCandidate {
            provider: Provider::Getchu,
            external_id: id,
            title: title.clone(),
            original_title: None,
            aliases: Vec::new(),
            release_date: labelled(&text, &["発売日"]).as_deref().and_then(normalise_date),
            cover_url,
            rating: None,
            source_label: "Getchu".into(),
        });
    }
    Ok(result)
}

/// Climb to the `<li>` that wraps one search result.
fn enclosing_list_item(element: ElementRef<'_>) -> Option<ElementRef<'_>> {
    element.ancestors().filter_map(ElementRef::wrap).find(|node| node.value().name() == "li")
}

fn page_title(document: &Html) -> Option<String> {
    let heading = document.select(&selector("h1")).next().map(block_text).filter(|value| !value.is_empty());
    if heading.is_some() { return heading; }
    let raw = document.select(&selector("title")).next()?.text().collect::<String>();
    // `サノバウィッチ [ゆずソフト] - Getchu.com`
    let trimmed = raw.split(" - Getchu").next().unwrap_or(&raw).trim().to_string();
    let without_brand = trimmed.rsplit_once(" [").map(|(title, _)| title.to_string()).unwrap_or(trimmed);
    Some(without_brand.trim().to_string()).filter(|value| !value.is_empty())
}

fn parse_detail(html: &str, id: &str) -> CmdResult<MetadataDetail> {
    let document = Html::parse_document(html);
    let root = document.root_element();
    let text = block_text(root);
    let title = page_title(&document).ok_or_else(|| {
        CmdError("Getchu 作品页面无法识别，可能需要年龄确认或网站结构已变化".into())
    })?;

    let developer = labelled(&text, &["ブランド名", "ブランド", "メーカー"]);
    let release_date = labelled(&text, &["発売日", "販売日"]).as_deref().and_then(normalise_date);
    let rating = labelled(&text, &["得点", "平均点"]).as_deref()
        .and_then(|value| value.split_whitespace().next())
        .and_then(|value| value.trim_end_matches(['点', 'p']).parse::<f64>().ok())
        .and_then(score);

    let mut tags = Vec::new();
    if let Some(genre) = labelled(&text, &["ジャンル", "カテゴリ"]) {
        for part in genre.split(['、', ',', '/', '　']) {
            let name = part.trim();
            if !name.is_empty() && !tags.contains(&name.to_string()) { tags.push(name.to_string()); }
        }
    }

    let cover_url = root.select(&selector("img[src*='package'], img[data-original*='package']")).next()
        .and_then(|img| img.attr("data-original").or_else(|| img.attr("src")))
        .and_then(absolute);

    let description = root.select(&selector("#soft_description, .soft_description, [itemprop='description']")).next()
        .map(block_text)
        .filter(|value| !value.is_empty());

    Ok(MetadataDetail {
        provider: Some(Provider::Getchu),
        external_id: Some(id.to_string()),
        title: title.clone(),
        title_zh: None,
        title_original: Some(title),
        developer,
        release_date,
        cover_url,
        rating,
        ratings: rating.map(|score| vec![SourceRating { source: "getchu".into(), score, vote_count: None }]).unwrap_or_default(),
        description,
        description_lang: Some("ja".into()),
        description_source: Some(Provider::Getchu),
        tags,
        attribution: Some("Getchu".into()),
        ..Default::default()
    })
}

async fn fetch(url: reqwest::Url) -> CmdResult<String> {
    let client = super::http_client()?;
    let response = tokio::time::timeout(TIMEOUT, client.get(url).header(reqwest::header::ACCEPT_LANGUAGE, "ja,en;q=0.8").send())
        .await
        .map_err(|_| CmdError(TIMEOUT_MESSAGE.into()))?
        .map_err(|error| CmdError(format!("Getchu 请求失败：{error}")))?;
    let status = response.status();
    if !status.is_success() {
        return Err(CmdError(format!("Getchu 返回 HTTP {status}")));
    }
    let bytes = tokio::time::timeout(TIMEOUT, response.bytes())
        .await
        .map_err(|_| CmdError(TIMEOUT_MESSAGE.into()))?
        .map_err(|error| CmdError(format!("Getchu 页面读取失败：{error}")))?;
    if bytes.len() > 8 * 1024 * 1024 { return Err(CmdError("Getchu 页面过大，无法解析".into())); }
    Ok(decode(&bytes))
}

pub async fn search(query: &str, limit: u32) -> CmdResult<Vec<MetadataCandidate>> {
    let mut url = reqwest::Url::parse(&format!("{BASE}/php/nsearch.phtml"))
        .map_err(|_| CmdError("Getchu 搜索地址无效".into()))?;
    url.query_pairs_mut().append_pair("search_keyword", query.trim());
    let found = parse_search(&fetch(url).await?, limit as usize)?;
    if found.is_empty() {
        if let Some(keyword) = super::twodfan::fallback_keyword(query) {
            let mut retry = reqwest::Url::parse(&format!("{BASE}/php/nsearch.phtml"))
                .map_err(|_| CmdError("Getchu 搜索地址无效".into()))?;
            retry.query_pairs_mut().append_pair("search_keyword", keyword);
            return parse_search(&fetch(retry).await?, limit as usize);
        }
    }
    Ok(found)
}

pub async fn detail(id: &str) -> CmdResult<MetadataDetail> {
    if !is_soft_id(id) { return Err(CmdError("Getchu 作品编号必须为数字".into())); }
    let url = reqwest::Url::parse(&format!("{BASE}/soft.phtml?id={id}"))
        .map_err(|_| CmdError("Getchu 作品地址无效".into()))?;
    parse_detail(&fetch(url).await?, id)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Encoded as EUC-JP so the decode path is exercised, not bypassed.
    fn euc_jp(value: &str) -> Vec<u8> {
        let (bytes, _, _) = encoding_rs::EUC_JP.encode(value);
        bytes.into_owned()
    }

    // `r##` because the markup contains `href="#"`, which would close `r#"…"#`.
    const SEARCH: &str = r##"<html><body><ul class="display">
      <li><div class="content_block">
        <div class="package"><A HREF="../soft.phtml?id=1373108"><IMG class="lazy" src="/common/images/space.gif" data-original="https://www.getchu.com/brandnew/1373108/c1373108package_ss.jpg" width="120" height="120"></A></div>
        <div class="detail_block"><TABLE><TR><TD>
          <A HREF="../soft.phtml?id=1373108" class="blueb">サノバウィッチ</A>
        </TD></TR><TR><TD><p>
          発売日：2015/02/27<BR>
          ブランド名： <A href="#">ゆずソフト</A><BR>
        </p></TD></TR></TABLE></div>
      </div></li>
      <li><div class="content_block">
        <div class="package"><A HREF="../soft.phtml?id=999999"><IMG src="/common/images/space.gif"></A></div>
        <div class="detail_block"><A HREF="../soft.phtml?id=999999" class="blueb">別の作品</A></div>
      </div></li>
    </ul></body></html>"##;

    #[test]
    fn search_reads_one_candidate_per_work_and_skips_the_thumbnail_link() {
        let found = parse_search(SEARCH, 10).unwrap();
        assert_eq!(found.len(), 2);
        assert_eq!(found[0].external_id, "1373108");
        assert_eq!(found[0].title, "サノバウィッチ");
        assert_eq!(found[0].provider, Provider::Getchu);
        assert_eq!(found[0].cover_url.as_deref(), Some("https://www.getchu.com/brandnew/1373108/c1373108package_ss.jpg"));
        assert_eq!(found[0].release_date.as_deref(), Some("2015-02-27"));
        assert_eq!(found[1].external_id, "999999");
        assert_eq!(found[1].release_date, None);
    }

    #[test]
    fn euc_jp_pages_decode_without_mojibake() {
        let bytes = euc_jp(SEARCH);
        let text = decode(&bytes);
        assert!(text.contains("サノバウィッチ"), "decoded: {text}");
        assert!(!text.contains("�"));
    }

    #[test]
    fn utf8_pages_still_decode() {
        let text = decode(SEARCH.as_bytes());
        assert!(text.contains("サノバウィッチ"));
    }

    const DETAIL: &str = r##"<html><head><title>サノバウィッチ [ゆずソフト] - Getchu.com</title></head>
      <body><TABLE><TR><TD>
        <img src="/brandnew/877668/c877668package.jpg" width="200">
        <p>ブランド名： <A href="#">ゆずソフト</A><BR>
        発売日：2015/02/27<BR>
        ジャンル：アドベンチャー、学園、恋愛<BR>
        得点： 8.5点<BR></p>
      </TD></TR></TABLE></body></html>"##;

    #[test]
    fn detail_reads_labels_and_falls_back_to_the_page_title() {
        let detail = parse_detail(DETAIL, "877668").unwrap();
        assert_eq!(detail.title, "サノバウィッチ");
        assert_eq!(detail.developer.as_deref(), Some("ゆずソフト"));
        assert_eq!(detail.release_date.as_deref(), Some("2015-02-27"));
        assert_eq!(detail.rating, Some(8.5));
        assert_eq!(detail.tags, vec!["アドベンチャー".to_string(), "学園".to_string(), "恋愛".to_string()]);
        assert_eq!(detail.provider, Some(Provider::Getchu));
    }

    #[test]
    fn a_page_without_a_title_is_an_error() {
        assert!(parse_detail("<html><body>年齢確認</body></html>", "1").is_err());
    }

    #[test]
    fn soft_ids_must_be_digits() {
        assert!(is_soft_id("877668"));
        assert!(!is_soft_id(""));
        assert!(!is_soft_id("87a"));
        assert_eq!(soft_id_from_href("../soft.phtml?id=877668").as_deref(), Some("877668"));
        assert!(soft_id_from_href("../soft.phtml?id=abc").is_none());
    }

    #[test]
    fn a_zero_score_means_unrated() {
        assert_eq!(score(0.0), None);
        assert_eq!(score(8.5), Some(8.5));
        assert_eq!(score(11.0), None);
    }
}
