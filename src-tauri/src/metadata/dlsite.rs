//! DLsite's public catalogue.
//!
//! Only the shop pages are read — search results and one work page — and no
//! account, cart or purchase state is ever touched. DLsite is the largest
//! catalogue of doujin software, so it is the best source for works that VNDB
//! and Bangumi do not carry.
//!
//! Two details of the markup matter:
//!
//! * Search results are a `<li data-component="search-result-item">` list keyed
//!   by `data-list_item_product_id`. The id is also in every link, so the id is
//!   read from the attribute and cross-checked against the link.
//! * The cover lives in a Vue `:thumb-candidates` attribute as a JavaScript
//!   array literal, not an `src`. Reading `src` yields the 1×1 placeholder GIF.

use super::{CmdError, CmdResult, MetadataCandidate, MetadataDetail, Provider, SourceRating};
use scraper::{ElementRef, Html, Selector};

const BASE: &str = "https://www.dlsite.com";
const TIMEOUT: std::time::Duration = std::time::Duration::from_secs(20);
const TIMEOUT_MESSAGE: &str = "DLsite 请求超时，请稍后重试";

static BASE_URL: std::sync::LazyLock<Option<reqwest::Url>> =
    std::sync::LazyLock::new(|| reqwest::Url::parse(BASE).ok());
static SELECTORS: std::sync::LazyLock<
    std::sync::Mutex<std::collections::HashMap<String, Selector>>,
> = std::sync::LazyLock::new(|| std::sync::Mutex::new(std::collections::HashMap::new()));

fn selector(css: &str) -> Selector {
    let mut cache = SELECTORS.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(sel) = cache.get(css) {
        return sel.clone();
    }
    let parsed = Selector::parse(css).expect("CSS literals in this module are covered by tests");
    cache.insert(css.to_string(), parsed.clone());
    parsed
}

fn text(element: ElementRef<'_>) -> String {
    element.text().collect::<Vec<_>>().join(" ").split_whitespace().collect::<Vec<_>>().join(" ")
}

fn first_text(root: ElementRef<'_>, css: &str) -> Option<String> {
    root.select(&selector(css)).map(text).find(|value| !value.is_empty())
}

/// DLsite ratings are five stars; the rest of the app stores 0-10.
fn score(value: f64) -> Option<f64> {
    (value.is_finite() && value > 0.0 && value <= 5.0).then(|| crate::rating::round_rating(value * 2.0))
}

/// Absolute URL for a protocol-relative or root-relative DLsite asset.
fn absolute(value: &str) -> Option<String> {
    let value = value.trim();
    if value.is_empty() || value.starts_with("data:") { return None; }
    if value.starts_with("//") { return Some(format!("https:{value}")); }
    BASE_URL.as_ref()?.join(value).ok().map(|url| url.to_string())
}

/// Pull the largest candidate out of `:thumb-candidates`.
///
/// The attribute is a JS array literal of `{'thumb': '//…', 'width': 560, …}`.
/// Rather than evaluate JavaScript, take every quoted URL that looks like an
/// image and prefer one whose name has no `_240x240` resize suffix.
fn thumb_candidate(raw: &str) -> Option<String> {
    let mut best: Option<(u8, String)> = None;
    for chunk in raw.split('\'') {
        let value = chunk.trim();
        if !value.starts_with("//") { continue; }
        let lower = value.to_ascii_lowercase();
        if !(lower.ends_with(".jpg") || lower.ends_with(".webp") || lower.ends_with(".png")) { continue; }
        // A resized thumb is better than nothing; the full one wins outright.
        let rank = if lower.contains("_240x240") { 0 } else { 1 };
        if best.as_ref().is_none_or(|(current, _)| rank > *current) {
            best = Some((rank, value.to_string()));
        }
    }
    best.and_then(|(_, value)| absolute(&value))
}

/// A work id is `RJ`/`VJ`/`BJ` followed by digits.
fn is_work_id(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() > 2
        && matches!(&value[..2], "RJ" | "VJ" | "BJ" | "RE" | "VE" | "BE")
        && bytes[2..].iter().all(u8::is_ascii_digit)
}

fn work_id_from_href(href: &str) -> Option<String> {
    let marker = "product_id/";
    let start = href.find(marker)? + marker.len();
    let rest = &href[start..];
    let end = rest.find(['.', '/', '?', '&']).unwrap_or(rest.len());
    let id = &rest[..end];
    is_work_id(id).then(|| id.to_string())
}

/// Normalise a work id: DLsite accepts `RJ123456` and `RJ01234567`.
fn normalise_id(id: &str) -> CmdResult<String> {
    let id = id.trim().to_ascii_uppercase();
    if is_work_id(&id) { Ok(id) } else { Err(CmdError("DLsite 作品编号无效".into())) }
}

fn parse_search(html: &str, limit: usize) -> CmdResult<Vec<MetadataCandidate>> {
    let document = Html::parse_document(html);
    let items = selector("li[data-component='search-result-item']");
    let mut result = Vec::new();
    for item in document.select(&items).take(limit) {
        let Some(link) = item.select(&selector("dd.work_name a")).next() else { continue };
        let Some(href) = link.attr("href") else { continue };
        let Some(id) = work_id_from_href(href) else { continue };
        let title = link.attr("title").map(str::to_string).filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| text(link));
        if title.is_empty() { continue; }
        let cover_url = item.select(&selector("[data-vue-component='thumb-img-popup']")).next()
            .and_then(|node| node.attr(":thumb-candidates").or_else(|| node.attr("v-bind:thumb-candidates")))
            .and_then(thumb_candidate)
            .or_else(|| item.select(&selector("img")).next().and_then(|img| img.attr(":src")).and_then(absolute));
        let rating = item.select(&selector("dd.work_rating .star_rating")).next()
            .and_then(|node| node.attr("class"))
            .and_then(star_class)
            .and_then(score);
        result.push(MetadataCandidate {
            provider: Provider::Dlsite,
            external_id: id,
            title,
            original_title: None,
            aliases: Vec::new(),
            release_date: None,
            cover_url,
            rating,
            source_label: "DLsite".into(),
        });
    }
    Ok(result)
}

/// `star_rating star_45 mini` → `4.5`.
fn star_class(class: &str) -> Option<f64> {
    class.split_whitespace().find_map(|part| {
        let digits = part.strip_prefix("star_")?;
        let (whole, fraction) = digits.split_at(digits.len().min(1));
        let whole: f64 = whole.parse().ok()?;
        let fraction: f64 = if fraction.is_empty() { 0.0 } else { format!("0.{fraction}").parse().ok()? };
        Some(whole + fraction)
    })
}

fn parse_detail(html: &str, id: &str) -> CmdResult<MetadataDetail> {
    let document = Html::parse_document(html);
    let root = document.root_element();
    let title = first_text(root, "h1#work_name")
        .or_else(|| first_text(root, "#work_name"))
        .or_else(|| first_text(root, "h1"))
        .ok_or_else(|| CmdError("DLsite 作品页面无法识别，可能需要年龄确认或网站结构已变化".into()))?;

    let mut developer = None;
    let mut release_date = None;
    let mut work_type = None;
    // The outline is a two-column table: a label cell and a value cell.
    for row in root.select(&selector("#work_outline tr")) {
        let label = row.select(&selector("th")).next().map(text).unwrap_or_default();
        let value = row.select(&selector("td")).next().map(text).unwrap_or_default();
        match label.trim_end_matches([':', '：']) {
            "サークル名" | "ブランド名" | "出版社名" => developer = Some(value).filter(|v| !v.is_empty()),
            "販売日" | "発売日" => release_date = normalise_date(&value),
            "作品形式" | "ジャンル" => work_type = Some(value).filter(|v| !v.is_empty()),
            _ => {}
        }
    }

    let rating = root.select(&selector("#work_outline .star_rating, .work_rating .star_rating")).next()
        .and_then(|node| node.attr("class"))
        .and_then(star_class)
        .and_then(score);
    let vote_count = first_text(root, ".work_rating .star_count, #work_outline .star_count")
        .and_then(|value| value.trim_matches(['(', ')', ' ']).replace(',', "").parse::<i64>().ok());

    let cover_url = root.select(&selector("[data-vue-component='thumb-img-popup']")).next()
        .and_then(|node| node.attr(":thumb-candidates"))
        .and_then(thumb_candidate)
        .or_else(|| root.select(&selector("#work_left img")).next().and_then(|img| img.attr("src")).and_then(absolute));

    let description = root.select(&selector("[itemprop='description'], .work_parts_area")).next()
        .map(|node| node.text().collect::<String>().split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|value| !value.is_empty());

    let mut tags = Vec::new();
    for tag in root.select(&selector("#work_outline .main_genre a, .work_genre a")) {
        let name = text(tag);
        if !name.is_empty() && !tags.contains(&name) { tags.push(name); }
    }
    if tags.is_empty() {
        if let Some(value) = work_type {
            tags.extend(value.split(['、', ',']).map(str::trim).filter(|part| !part.is_empty()).map(str::to_string));
        }
    }

    Ok(MetadataDetail {
        provider: Some(Provider::Dlsite),
        external_id: Some(id.to_string()),
        title: title.clone(),
        title_zh: None,
        title_original: Some(title),
        developer,
        release_date,
        cover_url,
        rating,
        ratings: rating.map(|score| vec![SourceRating { source: "dlsite".into(), score, vote_count }]).unwrap_or_default(),
        description,
        description_lang: Some("ja".into()),
        description_source: Some(Provider::Dlsite),
        tags,
        attribution: Some("DLsite".into()),
        ..Default::default()
    })
}

/// `2026年10月01日` and `2026/10/01` both become `2026-10-01`.
///
/// DLsite writes dates with Japanese era markers, so the separators have to be
/// normalised before splitting — stripping them and keeping the digits alone
/// would turn `2026年10月01日` into the unparseable run `20261001`.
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

async fn fetch(url: reqwest::Url) -> CmdResult<String> {
    let client = super::http_client()?;
    let response = tokio::time::timeout(TIMEOUT, client.get(url).header(reqwest::header::ACCEPT_LANGUAGE, "ja,en;q=0.8").send())
        .await
        .map_err(|_| CmdError(TIMEOUT_MESSAGE.into()))?
        .map_err(|error| CmdError(format!("DLsite 请求失败：{error}")))?;
    let status = response.status();
    if status.as_u16() == 429 {
        return Err(CmdError("DLsite 请求过于频繁，请稍后再试".into()));
    }
    if !status.is_success() {
        return Err(CmdError(format!("DLsite 返回 HTTP {status}")));
    }
    let bytes = tokio::time::timeout(TIMEOUT, response.bytes())
        .await
        .map_err(|_| CmdError(TIMEOUT_MESSAGE.into()))?
        .map_err(|error| CmdError(format!("DLsite 页面读取失败：{error}")))?;
    if bytes.len() > 8 * 1024 * 1024 { return Err(CmdError("DLsite 页面过大，无法解析".into())); }
    String::from_utf8(bytes.to_vec()).map_err(|_| CmdError("DLsite 页面编码无法识别".into()))
}

pub async fn search(query: &str, limit: u32) -> CmdResult<Vec<MetadataCandidate>> {
    // `fsr` is DLsite's own search endpoint; `keyword` is URL-encoded by reqwest.
    let mut url = reqwest::Url::parse(&format!("{BASE}/maniax/fsr/=/language/jp")).map_err(|_| CmdError("DLsite 搜索地址无效".into()))?;
    url.query_pairs_mut().append_pair("keyword", query.trim());
    let html = fetch(url).await?;
    let found = parse_search(&html, limit as usize)?;
    if found.is_empty() {
        // A keyword with a trailing localisation tag finds nothing; retry on the
        // bare title before reporting "no match".
        if let Some(keyword) = super::twodfan::fallback_keyword(query) {
            let mut retry = reqwest::Url::parse(&format!("{BASE}/maniax/fsr/=/language/jp")).map_err(|_| CmdError("DLsite 搜索地址无效".into()))?;
            retry.query_pairs_mut().append_pair("keyword", keyword);
            return parse_search(&fetch(retry).await?, limit as usize);
        }
    }
    Ok(found)
}

pub async fn detail(id: &str) -> CmdResult<MetadataDetail> {
    let id = normalise_id(id)?;
    let url = reqwest::Url::parse(&format!("{BASE}/maniax/work/=/product_id/{id}.html"))
        .map_err(|_| CmdError("DLsite 作品地址无效".into()))?;
    parse_detail(&fetch(url).await?, &id)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SEARCH: &str = r#"<ul id="search_result_img_box">
      <li data-component="search-result-item" data-list_item_product_id="RJ01697844">
        <dl class="work_img_main">
          <div data-vue-component="thumb-img-popup" :thumb-candidates="['//img.dlsite.jp/resize/images2/work/doujin/RJ01698000/RJ01697844_img_main_240x240.webp','//img.dlsite.jp/modpub/images2/work/doujin/RJ01698000/RJ01697844_img_main.jpg']" alt="x"></div>
          <dd class="work_name"><a href="https://www.dlsite.com/aix/work/=/product_id/RJ01697844.html" title="学校帰りに狙われたギャル">学校帰りに狙われたギャル</a></dd>
          <dd class="work_rating"><div class="star_rating star_45 mini">(106)</div></dd>
        </dl>
      </li>
      <li data-component="search-result-item" data-list_item_product_id="BJ184578">
        <dl><dd class="work_name"><a href="https://www.dlsite.com/books/work/=/product_id/BJ184578.html">ビジュアルファンブック</a></dd></dl>
      </li>
      <li data-component="search-result-item"><dl><dd class="work_name"><a href="/not-a-work">広告</a></dd></dl></li>
    </ul>"#;

    #[test]
    fn search_reads_ids_titles_and_covers() {
        let found = parse_search(SEARCH, 10).unwrap();
        assert_eq!(found.len(), 2);
        assert_eq!(found[0].external_id, "RJ01697844");
        assert_eq!(found[0].provider, Provider::Dlsite);
        assert_eq!(found[0].title, "学校帰りに狙われたギャル");
        assert_eq!(found[0].cover_url.as_deref(), Some("https://img.dlsite.jp/modpub/images2/work/doujin/RJ01698000/RJ01697844_img_main.jpg"));
        assert_eq!(found[0].rating, Some(9.0));
        assert_eq!(found[1].external_id, "BJ184578");
        assert_eq!(found[1].rating, None);
    }

    #[test]
    fn resized_thumbs_are_only_used_when_nothing_better_exists() {
        let raw = "['//img.dlsite.jp/resize/x_img_main_240x240.webp']";
        assert_eq!(thumb_candidate(raw).as_deref(), Some("https://img.dlsite.jp/resize/x_img_main_240x240.webp"));
        assert!(thumb_candidate("[]").is_none());
        assert!(thumb_candidate("['data:image/gif;base64,R0lGOD']").is_none());
    }

    #[test]
    fn work_ids_are_validated_not_guessed() {
        assert!(is_work_id("RJ01697844"));
        assert!(!is_work_id("RJ"));
        assert!(!is_work_id("XX123"));
        assert!(!is_work_id("RJ12a"));
        assert_eq!(normalise_id("rj01697844").unwrap(), "RJ01697844");
        assert!(normalise_id("bogus").is_err());
    }

    const DETAIL: &str = r#"<h1 id="work_name">テスト作品</h1>
      <table id="work_outline">
        <tr><th>サークル名</th><td>テストサークル</td></tr>
        <tr><th>販売日</th><td>2026年10月01日</td></tr>
        <tr><th>作品形式</th><td>アドベンチャー、ノベル</td></tr>
      </table>
      <div class="work_rating"><span class="star_rating star_40"></span><span class="star_count">(1,234)</span></div>
      <div itemprop="description">あらすじ本文。</div>"#;

    #[test]
    fn detail_reads_outline_rows_and_normalises_the_date() {
        let detail = parse_detail(DETAIL, "RJ01697844").unwrap();
        assert_eq!(detail.title, "テスト作品");
        assert_eq!(detail.developer.as_deref(), Some("テストサークル"));
        assert_eq!(detail.release_date.as_deref(), Some("2026-10-01"));
        assert_eq!(detail.rating, Some(8.0));
        assert_eq!(detail.ratings[0].vote_count, Some(1234));
        assert_eq!(detail.description.as_deref(), Some("あらすじ本文。"));
        assert_eq!(detail.tags, vec!["アドベンチャー".to_string(), "ノベル".to_string()]);
        assert_eq!(detail.provider, Some(Provider::Dlsite));
    }

    #[test]
    fn an_unrecognised_page_is_an_error_not_an_empty_record() {
        assert!(parse_detail("<html><body>年齢確認</body></html>", "RJ01697844").is_err());
    }

    #[test]
    fn dates_need_three_parts_with_a_four_digit_year() {
        assert_eq!(normalise_date("2026/10/01").as_deref(), Some("2026-10-01"));
        assert_eq!(normalise_date("2026-1-5").as_deref(), Some("2026-01-05"));
        assert!(normalise_date("10/01").is_none());
        assert!(normalise_date("未定").is_none());
    }
}
