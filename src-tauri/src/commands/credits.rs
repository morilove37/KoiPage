use super::{
    error::{CmdError, CmdResult},
    games::pool,
    settings::settings_get_impl,
    util::{begin_write, now_iso8601},
};
use crate::metadata::{MetadataDetail, Provider};
use serde::Serialize;
use serde_json::{json, Value};
use sqlx::SqlitePool;
use std::{
    collections::{HashMap, HashSet},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager};

/// Bumped whenever the stored shape or the localization quality changes.
///
/// v3 exists because v2 could persist half-Japanese rows: a `429` in the middle
/// of the Bangumi name lookups aborted the remaining requests, yet the partial
/// result was still written as `status='ok'`, which no later pass would revisit.
/// Raising the version puts every such game back into the sweep queue once.
const CURRENT_SCHEMA_VERSION: i64 = 3;
const NAME_CACHE_TTL_SECONDS: i64 = 30 * 24 * 60 * 60;
const EMPTY_RETRY_SECONDS: i64 = 7 * 24 * 60 * 60;
const ERROR_RETRY_SECONDS: i64 = 6 * 60 * 60;
/// Pause between two games in the library sweep.
const SWEEP_GAME_PAUSE: Duration = Duration::from_millis(450);
/// Bangumi detail lookups per wave. Two is the highest rate that stayed under
/// the anonymous quota in testing; four reliably tripped `429`.
const BGM_DETAIL_BATCH_SIZE: usize = 2;
/// Pause between waves. Jittered inside 350–450 ms so several parallel lookups
/// cannot line up into a burst.
const BGM_DETAIL_BATCH_PAUSE_MIN_MS: u64 = 350;
const BGM_DETAIL_BATCH_PAUSE_JITTER_MS: u64 = 100;
/// One short retry before a single `429` is allowed to poison the whole wave.
const BGM_RATE_LIMIT_RETRY_PAUSE: Duration = Duration::from_millis(1500);
/// Escalating backoff when a whole sweep pass hits the provider rate limit.
const SWEEP_RATE_LIMIT_BACKOFF: [Duration; 2] = [
    Duration::from_secs(15),
    Duration::from_secs(30),
];
/// How many backoff attempts one game may cost before the pass pauses.
const SWEEP_RATE_LIMIT_ATTEMPTS: usize = 3;

/// Warning surfaced to the UI when Bangumi refuses restricted adult subjects.
pub(crate) const BANGUMI_AUTH_WARNING: &str =
    "部分 Bangumi 成人条目需要有效个人令牌（设置 → Bangumi 同步）；缺失时人物与声优会回退为日文数据源";

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Staff {
    person_name: String,
    original_name: Option<String>,
    role: String,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Voice {
    character_name: String,
    cv_name: String,
    role_type: String,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Credits {
    staff: Vec<Staff>,
    cast: Vec<Voice>,
    needs_refresh: bool,
}

#[derive(Serialize, sqlx::FromRow)]
pub struct Person {
    kind: String,
    name: String,
    count: i64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct CreditsUpdated {
    game_id: i64,
}

/// Live progress of the library-wide credits sweep, mirrored to the frontend.
///
/// Every field is a plain snapshot value: the UI renders the numbers directly and
/// never has to accumulate events itself, so a dropped `credits-sweep-progress`
/// event only costs one stale frame instead of a permanently wrong counter.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreditsSweepStatus {
    /// A pass is executing right now.
    running: bool,
    /// Games this pass intends to visit.
    total: usize,
    /// Games already finished (success, empty, or failure).
    completed: usize,
    /// Games whose credits were actually rewritten this pass.
    updated: usize,
    /// Games that ended in an error state.
    failed: usize,
    /// The provider rate limit stopped the pass; the user may resume manually.
    rate_limited: bool,
    /// Non-fatal advice for the UI (currently only the Bangumi token hint).
    auth_warning: Option<String>,
    /// Title of the game being processed, so the UI can say what it is doing.
    current_title: Option<String>,
}

impl CreditsSweepStatus {
    fn begin(&mut self, total: usize) {
        self.running = true;
        self.total = total;
        self.completed = 0;
        self.updated = 0;
        self.failed = 0;
        self.rate_limited = false;
        self.current_title = None;
    }

    fn finish(&mut self) {
        self.running = false;
        self.current_title = None;
    }
}

#[derive(Default)]
pub struct CreditsSweepJob {
    running: AtomicBool,
    rerun: AtomicBool,
    /// Set by the "sync everything" button; consumed by the next pass so a manual
    /// request is never lost to a pass that was already in flight.
    force_pending: AtomicBool,
    in_flight: Mutex<HashSet<i64>>,
    status: Mutex<CreditsSweepStatus>,
    /// Set once a Bangumi `401/403/404` proves the saved token is unusable or
    /// missing; kept for the session so the UI can keep showing the hint.
    auth_warning: AtomicBool,
}

struct InFlightGuard<'a> {
    set: &'a Mutex<HashSet<i64>>,
    game_id: i64,
}

impl<'a> InFlightGuard<'a> {
    fn try_acquire(set: &'a Mutex<HashSet<i64>>, game_id: i64) -> Option<Self> {
        let mut guard = set.lock().unwrap_or_else(|e| e.into_inner());
        if guard.insert(game_id) {
            Some(Self { set, game_id })
        } else {
            None
        }
    }
}

impl Drop for InFlightGuard<'_> {
    fn drop(&mut self) {
        let mut guard = self.set.lock().unwrap_or_else(|e| e.into_inner());
        guard.remove(&self.game_id);
    }
}

#[derive(Debug)]
enum ProviderErr {
    RateLimited(String),
    /// The upstream refused the request for authentication reasons. Bangumi
    /// answers `401/403/404` for restricted adult subjects when the personal
    /// token is missing or stale, so this doubles as "the token needs attention"
    /// — worth telling the user instead of silently degrading to Japanese.
    Auth(String),
    Other(String),
}

impl ProviderErr {
    fn message(&self) -> &str {
        match self {
            Self::RateLimited(m) | Self::Auth(m) | Self::Other(m) => m,
        }
    }
    fn is_rate_limited(&self) -> bool {
        matches!(self, Self::RateLimited(_))
    }
    fn is_auth(&self) -> bool {
        matches!(self, Self::Auth(_))
    }
}

fn field<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_default().trim()
}

fn non_empty_trimmed(v: Option<&str>) -> Option<&str> {
    v.map(str::trim).filter(|s| !s.is_empty())
}

fn name(v: &Value) -> String {
    let original = field(v, "original");
    if original.is_empty() {
        field(v, "name")
    } else {
        original
    }
    .to_owned()
}

fn rows(v: &Value) -> CmdResult<&[Value]> {
    v.as_array()
        .map(Vec::as_slice)
        .ok_or_else(|| CmdError("人物数据格式异常".into()))
}

fn unwrap_array(v: &Value) -> &[Value] {
    if let Some(arr) = v.as_array() {
        arr.as_slice()
    } else if let Some(arr) = v["items"].as_array() {
        arr.as_slice()
    } else {
        &[]
    }
}

fn map_staff_role(role: &str, relation: &str) -> Option<&'static str> {
    match (role, relation) {
        ("scenario", _) | (_, "剧本" | "脚本" | "劇本" | "シナリオ" | "脚本・シナリオ") => {
            Some("scenario")
        }
        ("art", _) | (_, "原画" | "原畫" | "SD原画" | "SD原畫" | "SDイラスト") => Some("art"),
        ("music", _) | (_, "音乐" | "音楽" | "音樂" | "作曲" | "编曲" | "編曲") => Some("music"),
        ("director" | "dir", _) | (_, "导演" | "监督" | "監督" | "監修" | "ディレクター") => {
            Some("director")
        }
        ("chardesign", _)
        | (
            _,
            "人物设定" | "人物設定" | "角色设计" | "角色設計" | "角色设定" | "人物原案"
            | "キャラクターデザイン" | "原案",
        ) => Some("chardesign"),
        _ => None,
    }
}

fn dedupe_staff(items: Vec<Staff>) -> Vec<Staff> {
    let mut seen = HashSet::new();
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        if item.person_name.is_empty() {
            continue;
        }
        if seen.insert((item.role.clone(), item.person_name.clone())) {
            out.push(item);
        }
    }
    out
}

fn dedupe_cast(items: Vec<Voice>) -> Vec<Voice> {
    let mut seen = HashSet::new();
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        if item.character_name.is_empty() {
            continue;
        }
        if seen.insert((item.character_name.clone(), item.cv_name.clone())) {
            out.push(item);
        }
    }
    out
}

fn parse_vndb_staff(items: &Value) -> CmdResult<Vec<Staff>> {
    let mut staff = vec![];
    for p in rows(items)? {
        let Some(role) = map_staff_role(field(p, "role"), field(p, "relation")) else {
            continue;
        };
        let roman = field(p, "name");
        let original = field(p, "original");
        let display = if original.is_empty() { roman } else { original };
        if !display.is_empty() {
            staff.push(Staff {
                person_name: display.into(),
                original_name: (!original.is_empty()).then(|| original.to_string()),
                role: role.into(),
            });
        }
    }
    Ok(dedupe_staff(staff))
}

fn parse_vndb(v: &Value, id: &str) -> CmdResult<Credits> {
    let work = &v["results"][0];
    let mut cast = vec![];
    for va in rows(&work["va"])? {
        let c = &va["character"];
        let role = c["vns"]
            .as_array()
            .and_then(|list| list.iter().find(|item| field(item, "id") == id))
            .map(|item| field(item, "role"))
            .unwrap_or_default();
        let character_name = name(c);
        if !character_name.is_empty() {
            cast.push(Voice {
                character_name,
                cv_name: name(&va["staff"]),
                role_type: role.into(),
            });
        }
    }
    Ok(Credits {
        staff: parse_vndb_staff(&work["staff"])?,
        cast: dedupe_cast(cast),
        needs_refresh: false,
    })
}

fn extract_bgm_zh_name(v: &Value) -> Option<String> {
    let infobox = v["infobox"].as_array()?;
    for key in ["简体中文名", "中文名"] {
        for entry in infobox {
            if entry["key"].as_str().map(str::trim) != Some(key) {
                continue;
            }
            let val = &entry["value"];
            if let Some(s) = non_empty_trimmed(val.as_str()) {
                return Some(s.to_string());
            }
            if let Some(arr) = val.as_array() {
                for item in arr {
                    if let Some(s) = non_empty_trimmed(item["v"].as_str())
                        .or_else(|| non_empty_trimmed(item.as_str()))
                    {
                        return Some(s.to_string());
                    }
                }
            }
        }
    }
    None
}

struct BgmRawStaff {
    entity_id: Option<i64>,
    orig_name: String,
    role: String,
}

struct BgmRawCast {
    char_id: Option<i64>,
    char_orig: String,
    role_type: String,
    actors: Vec<(Option<i64>, String)>,
}

struct BgmRaw {
    staff: Vec<BgmRawStaff>,
    cast: Vec<BgmRawCast>,
}

fn parse_bgm_raw(people: &Value, characters: &Value) -> CmdResult<BgmRaw> {
    let mut staff = vec![];
    for p in rows(people)? {
        let Some(role) = map_staff_role(field(p, "role"), field(p, "relation")) else {
            continue;
        };
        let orig_name = field(p, "name");
        if orig_name.is_empty() {
            continue;
        }
        staff.push(BgmRawStaff {
            entity_id: p["id"].as_i64().filter(|id| *id > 0),
            orig_name: orig_name.to_string(),
            role: role.to_string(),
        });
    }

    let mut cast = vec![];
    for c in rows(characters)? {
        let char_orig = name(c);
        if char_orig.is_empty() {
            continue;
        }
        let role_type = match field(c, "relation") {
            "主角" => "main",
            "配角" => "side",
            "客串" | "闲角" => "appears",
            other => other,
        }
        .to_string();
        let actors = c["actors"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|a| {
                let actor_name = name(a);
                (!actor_name.is_empty()).then(|| (a["id"].as_i64().filter(|id| *id > 0), actor_name))
            })
            .collect();
        cast.push(BgmRawCast {
            char_id: c["id"].as_i64().filter(|id| *id > 0),
            char_orig,
            role_type,
            actors,
        });
    }

    Ok(BgmRaw { staff, cast })
}

fn collect_bgm_entities(raw: &BgmRaw) -> Vec<(&'static str, i64)> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for s in &raw.staff {
        if let Some(id) = s.entity_id {
            if seen.insert(("person", id)) {
                out.push(("person", id));
            }
        }
    }
    for c in &raw.cast {
        if let Some(id) = c.char_id {
            if seen.insert(("character", id)) {
                out.push(("character", id));
            }
        }
        for (aid, _) in &c.actors {
            if let Some(id) = *aid {
                if seen.insert(("person", id)) {
                    out.push(("person", id));
                }
            }
        }
    }
    out
}

fn build_bgm_credits(raw: BgmRaw, zh_map: &HashMap<(String, String), String>) -> Credits {
    let lookup = |kind: &str, id: Option<i64>| -> Option<&str> {
        let id = id?;
        zh_map
            .get(&(kind.to_string(), id.to_string()))
            .map(String::as_str)
            .filter(|s| !s.trim().is_empty())
    };

    let staff = dedupe_staff(
        raw.staff
            .into_iter()
            .map(|s| {
                let zh = lookup("person", s.entity_id);
                let person_name = zh.unwrap_or(&s.orig_name).to_string();
                let original_name = (person_name != s.orig_name).then_some(s.orig_name);
                Staff {
                    person_name,
                    original_name,
                    role: s.role,
                }
            })
            .collect(),
    );

    let mut cast = Vec::new();
    for c in raw.cast {
        let character_name = lookup("character", c.char_id)
            .unwrap_or(&c.char_orig)
            .to_string();
        if c.actors.is_empty() {
            cast.push(Voice {
                character_name,
                cv_name: String::new(),
                role_type: c.role_type,
            });
        } else {
            for (aid, actor_orig) in c.actors {
                let cv_name = lookup("person", aid).unwrap_or(&actor_orig).to_string();
                cast.push(Voice {
                    character_name: character_name.clone(),
                    cv_name,
                    role_type: c.role_type.clone(),
                });
            }
        }
    }

    Credits {
        staff,
        cast: dedupe_cast(cast),
        needs_refresh: false,
    }
}

#[cfg(test)]
fn parse_bgm(people: &Value, characters: &Value) -> CmdResult<Credits> {
    let raw = parse_bgm_raw(people, characters)?;
    Ok(build_bgm_credits(raw, &HashMap::new()))
}

fn nextmoe_display_name(v: &Value) -> (String, Option<String>) {
    let orig = field(v, "display_name");
    let loc = &v["localized"];
    for lang in ["zh-Hans", "zh-Hant", "zh"] {
        if let Some(zh) = non_empty_trimmed(loc[lang]["value"].as_str()) {
            let original = (!orig.is_empty() && orig != zh).then(|| orig.to_string());
            return (zh.to_string(), original);
        }
    }
    (orig.to_string(), None)
}

fn map_nextmoe_role(role_key: &str) -> Option<&'static str> {
    match role_key {
        "scenario" => Some("scenario"),
        "illustration" | "art" => Some("art"),
        "music" | "composer" => Some("music"),
        "director" => Some("director"),
        "character-design" => Some("chardesign"),
        _ => None,
    }
}

fn parse_nextmoe_work(work: &Value) -> (Option<u64>, Credits) {
    let discovered_bgm = unwrap_array(&work["refs"]).iter().find_map(|r| {
        (field(r, "source") == "bangumi")
            .then(|| field(r, "external_id").parse::<u64>().ok())
            .flatten()
    });

    let mut staff = Vec::new();
    for group in unwrap_array(&work["credits"]) {
        let Some(role) = map_nextmoe_role(field(group, "role_key")) else {
            continue;
        };
        for item in unwrap_array(&group["credits"]) {
            let (person_name, original_name) = nextmoe_display_name(item);
            if !person_name.is_empty() {
                staff.push(Staff {
                    person_name,
                    original_name,
                    role: role.to_string(),
                });
            }
        }
    }

    let mut cast = Vec::new();
    for ch in unwrap_array(&work["characters"]) {
        let (character_name, _) = nextmoe_display_name(ch);
        if character_name.is_empty() {
            continue;
        }
        let role_type = match field(ch, "roster_role") {
            "main" => "main",
            "primary" => "primary",
            "secondary" | "side" => "side",
            "appears" => "appears",
            _ => "",
        }
        .to_string();
        let mut voices: Vec<String> = unwrap_array(&ch["voices"])
            .iter()
            .map(|v| nextmoe_display_name(v).0)
            .filter(|n| !n.is_empty())
            .collect();
        if voices.is_empty() {
            voices.push(String::new());
        }
        for cv_name in voices {
            cast.push(Voice {
                character_name: character_name.clone(),
                cv_name,
                role_type: role_type.clone(),
            });
        }
    }

    (
        discovered_bgm,
        Credits {
            staff: dedupe_staff(staff),
            cast: dedupe_cast(cast),
            needs_refresh: false,
        },
    )
}

fn age_seconds(iso: &str) -> Option<i64> {
    let parsed =
        time::OffsetDateTime::parse(iso, &time::format_description::well_known::Rfc3339).ok()?;
    Some((time::OffsetDateTime::now_utc() - parsed).whole_seconds())
}

fn is_recent(iso: &str, window_seconds: i64) -> bool {
    age_seconds(iso).is_some_and(|age| (0..window_seconds).contains(&age))
}

fn cutoff_iso(window_seconds: i64) -> String {
    let target = time::OffsetDateTime::now_utc() - time::Duration::seconds(window_seconds);
    let second = target.replace_nanosecond(0).unwrap_or(target);
    second
        .format(&time::format_description::well_known::Rfc3339)
        .unwrap_or_else(|_| "1970-01-01T00:00:00Z".to_string())
}

fn encode_query(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.as_bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*byte as char)
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

/// GET a Bangumi endpoint, mapping the status codes this module reacts to.
///
/// `retry_on_429` exists for the person/character detail lookups: those run in
/// small waves and one transient `429` used to abort the whole wave, leaving
/// half the names untranslated. One short retry absorbs that without hiding a
/// real rate limit, which still surfaces as [`ProviderErr::RateLimited`].
async fn bgm_get_json(url: &str, retry_on_429: bool) -> Result<Value, ProviderErr> {
    let mut attempt = 0;
    loop {
        let req = crate::metadata::bangumi::request(reqwest::Method::GET, url)
            .map_err(|e| ProviderErr::Other(e.0))?;
        let resp = req
            .send()
            .await
            .map_err(|e| ProviderErr::Other(format!("人物同步失败：{e}")))?;
        let status = resp.status();
        if status.as_u16() == 429 {
            if retry_on_429 && attempt == 0 {
                attempt += 1;
                tokio::time::sleep(BGM_RATE_LIMIT_RETRY_PAUSE).await;
                continue;
            }
            return Err(ProviderErr::RateLimited(
                "Bangumi 请求过于频繁，请稍后重试".into(),
            ));
        }
        if matches!(status.as_u16(), 401 | 403 | 404) {
            return Err(ProviderErr::Auth(BANGUMI_AUTH_WARNING.to_string()));
        }
        if !status.is_success() {
            return Err(ProviderErr::Other(format!(
                "人物同步失败：Bangumi 返回 HTTP {status}"
            )));
        }
        return resp
            .json::<Value>()
            .await
            .map_err(|e| ProviderErr::Other(format!("人物同步失败：{e}")));
    }
}

/// Look up Bangumi's Chinese names for the given people/characters.
///
/// Returns the resolved map plus an `incomplete` flag. The flag is the whole
/// point of the tuple: when the provider rate limit cuts the round short, the
/// caller must **not** record the game as fully localized, otherwise the
/// half-Japanese rows become permanent because no later pass revisits `ok`.
/// Names resolved before the cut are still written to `credit_name_cache`, so
/// the next attempt resumes instead of re-requesting them.
async fn resolve_bangumi_zh_names(
    db: &SqlitePool,
    entities: &[(&'static str, i64)],
) -> (HashMap<(String, String), String>, bool) {
    let mut out = HashMap::new();
    if entities.is_empty() {
        return (out, false);
    }
    let cutoff = cutoff_iso(NAME_CACHE_TTL_SECONDS);
    let mut missing: Vec<(&'static str, i64)> = Vec::new();
    // Batch cache lookup per kind using `json_each` instead of N round trips.
    let mut person_ids = Vec::new();
    let mut char_ids = Vec::new();
    for &(kind, id) in entities {
        if kind == "character" {
            char_ids.push(id.to_string());
        } else {
            person_ids.push(id.to_string());
        }
    }
    for (kind, ids) in [("person", person_ids), ("character", char_ids)] {
        if ids.is_empty() {
            continue;
        }
        if let Ok(json) = serde_json::to_string(&ids)
            && let Ok(rows) = sqlx::query_as::<_, (String, String)>(
                "SELECT entity_id, zh_name FROM credit_name_cache \
                 WHERE source='bangumi' AND kind=? AND fetched_at >= ? \
                 AND entity_id IN (SELECT value FROM json_each(?))",
            )
            .bind(kind)
            .bind(&cutoff)
            .bind(json)
            .fetch_all(db)
            .await
        {
            for (entity_id, zh) in rows {
                out.insert((kind.to_string(), entity_id), zh);
            }
        }
    }
    for &(kind, id) in entities {
        let key = (kind.to_string(), id.to_string());
        if !out.contains_key(&key) {
            missing.push((kind, id));
        }
    }
    if missing.is_empty() {
        return (out, false);
    }

    let total_chunks = missing.chunks(BGM_DETAIL_BATCH_SIZE).len();
    let mut incomplete = false;
    for (idx, chunk) in missing.chunks(BGM_DETAIL_BATCH_SIZE).enumerate() {
        let mut handles = Vec::with_capacity(chunk.len());
        for &(kind, id) in chunk {
            handles.push(tokio::spawn(async move {
                let segment = if kind == "character" {
                    "characters"
                } else {
                    "persons"
                };
                let url = format!("https://api.bgm.tv/v0/{segment}/{id}");
                match bgm_get_json(&url, true).await {
                    Ok(val) => (kind, id, Ok(Some(extract_bgm_zh_name(&val).unwrap_or_default()))),
                    Err(ProviderErr::RateLimited(_)) => (kind, id, Err(())),
                    // A missing translation or an unreachable subject is not a
                    // reason to distrust the rest of the round.
                    Err(_) => (kind, id, Ok(None)),
                }
            }));
        }

        let mut rate_limited = false;
        let now = now_iso8601();
        let mut to_upsert: Vec<(&'static str, String, String)> = Vec::new();
        for handle in handles {
            let Ok((kind, id, result)) = handle.await else {
                continue;
            };
            match result {
                Err(()) => rate_limited = true,
                Ok(Some(zh)) => {
                    let id_str = id.to_string();
                    out.insert((kind.to_string(), id_str.clone()), zh.clone());
                    to_upsert.push((kind, id_str, zh));
                }
                Ok(None) => {}
            }
        }
        if !to_upsert.is_empty()
            && let Ok(mut tx) = super::util::begin_write(db).await
        {
            for (kind, id_str, zh) in to_upsert {
                let _ = sqlx::query(
                    "INSERT INTO credit_name_cache(source,kind,entity_id,zh_name,fetched_at) \
                     VALUES('bangumi',?,?,?,?) \
                     ON CONFLICT(source,kind,entity_id) DO UPDATE SET zh_name=excluded.zh_name, fetched_at=excluded.fetched_at",
                )
                .bind(kind)
                .bind(&id_str)
                .bind(&zh)
                .bind(&now)
                .execute(&mut *tx)
                .await;
            }
            let _ = tx.commit().await;
        }
        if rate_limited {
            // Stop the round instead of hammering the limiter; the caller marks
            // the game `partial` and a later pass finishes the remainder.
            incomplete = true;
            break;
        }
        if idx + 1 < total_chunks {
            let jitter = (now_millis() % u128::from(BGM_DETAIL_BATCH_PAUSE_JITTER_MS)) as u64;
            tokio::time::sleep(Duration::from_millis(
                BGM_DETAIL_BATCH_PAUSE_MIN_MS + jitter,
            ))
            .await;
        }
    }

    (out, incomplete)
}

/// Milliseconds since the Unix epoch, used only for pause jitter.
fn now_millis() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

/// `Ok(credits)` plus whether the Chinese names are complete. `false` means the
/// caller must persist the game as `partial` so the sweep comes back for it.
async fn fetch_bangumi(db: &SqlitePool, id: u64) -> Result<(Credits, bool), ProviderErr> {
    let url = format!("https://api.bgm.tv/v0/subjects/{id}");
    let persons_url = format!("{url}/persons");
    let chars_url = format!("{url}/characters");
    let (p, c) = tokio::try_join!(
        bgm_get_json(&persons_url, true),
        bgm_get_json(&chars_url, true)
    )?;
    let raw = parse_bgm_raw(&p, &c).map_err(|e| ProviderErr::Other(e.0))?;
    let entities = collect_bgm_entities(&raw);
    let (zh_map, incomplete) = resolve_bangumi_zh_names(db, &entities).await;
    Ok((build_bgm_credits(raw, &zh_map), incomplete))
}

async fn nextmoe_get_json(url: &str, api_key: Option<&str>) -> Result<Value, ProviderErr> {
    let client = crate::metadata::http_client().map_err(|e| ProviderErr::Other(e.0))?;
    let mut req = client.get(url).header("Accept", "application/json");
    if let Some(key) = api_key.map(str::trim).filter(|k| !k.is_empty()) {
        req = req.bearer_auth(key);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| ProviderErr::Other(format!("人物同步失败：{e}")))?;
    let status = resp.status();
    if status.as_u16() == 429 {
        return Err(ProviderErr::RateLimited(
            "NextMoe 请求过于频繁，请稍后重试".into(),
        ));
    }
    if !status.is_success() {
        return Err(ProviderErr::Other(format!(
            "人物同步失败：NextMoe 返回 HTTP {status}"
        )));
    }
    resp.json::<Value>()
        .await
        .map_err(|e| ProviderErr::Other(format!("人物同步失败：{e}")))
}

async fn fetch_nextmoe(
    db: &SqlitePool,
    vndb: Option<&str>,
    bgm: Option<u64>,
) -> Result<Option<(Option<u64>, Credits)>, ProviderErr> {
    let reference = if let Some(id) = vndb.map(str::trim).filter(|s| !s.is_empty()) {
        format!("vndb:v{}", id.strip_prefix('v').unwrap_or(id))
    } else if let Some(id) = bgm {
        format!("bangumi:{id}")
    } else {
        return Ok(None);
    };

    let api_key = settings_get_impl(db, crate::commands::metadata::NEXTMOE_KEY)
        .await
        .ok()
        .flatten();
    let key_ref = api_key.as_deref();

    let lookup_url = format!(
        "https://api.nextmoe.dev/v2/catalog/works?refs={}",
        encode_query(&reference)
    );
    let list = nextmoe_get_json(&lookup_url, key_ref).await?;
    let Some(work_id) = list["items"]
        .as_array()
        .and_then(|arr| arr.first())
        .and_then(|w| w["id"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return Ok(None);
    };

    let detail_url = format!(
        "https://api.nextmoe.dev/v2/catalog/works/{}?include=refs,credits,characters",
        encode_query(work_id)
    );
    let work = nextmoe_get_json(&detail_url, key_ref).await?;
    Ok(Some(parse_nextmoe_work(&work)))
}

async fn fetch_vndb(vndb_id: &str) -> Result<Credits, ProviderErr> {
    let client = crate::metadata::http_client().map_err(|e| ProviderErr::Other(e.0))?;
    let id = vndb_id.trim();
    let id = format!("v{}", id.strip_prefix('v').unwrap_or(id));
    let resp = client
        .post("https://api.vndb.org/kana/vn")
        .json(&json!({
            "filters": ["id", "=", id],
            "fields": "staff{name,original,role},va{staff{name,original},character{name,original,vns{id,role}}}"
        }))
        .send()
        .await
        .map_err(|e| ProviderErr::Other(format!("人物同步失败：{e}")))?;
    let status = resp.status();
    if status.as_u16() == 429 {
        return Err(ProviderErr::RateLimited(
            "VNDB 请求过于频繁，请稍后重试".into(),
        ));
    }
    if !status.is_success() {
        return Err(ProviderErr::Other(format!(
            "人物同步失败：VNDB 返回 HTTP {status}"
        )));
    }
    let val = resp
        .json::<Value>()
        .await
        .map_err(|e| ProviderErr::Other(format!("人物同步失败：{e}")))?;
    parse_vndb(&val, &id).map_err(|e| ProviderErr::Other(e.0))
}

fn has_credits(c: &Credits) -> bool {
    !c.staff.is_empty() || !c.cast.is_empty()
}

/// Result of a provider waterfall run.
struct FetchOutcome {
    /// Which provider supplied the rows; stored in `game_credits_sync.source`.
    source: &'static str,
    data: Credits,
    /// The Chinese names are known to be incomplete (the provider rate limit cut
    /// the lookup round short). Callers must persist `partial`, never `ok`.
    incomplete: bool,
    /// Bangumi refused a restricted subject; the UI should point at the token.
    auth_warning: bool,
}

impl FetchOutcome {
    fn new(source: &'static str, data: Credits) -> Self {
        Self {
            source,
            data,
            incomplete: false,
            auth_warning: false,
        }
    }
}

/// Best-effort Bangumi binding for a game that only knows its VNDB id.
///
/// Reuses the strict title/date verification from
/// [`crate::metadata::description`] instead of a loose search, so a wrong match
/// cannot quietly attach another work's cast list. Nothing is written back to
/// `games`; the discovered id only serves this fetch.
async fn discover_bangumi_id(db: &SqlitePool, game_id: i64) -> Option<u64> {
    let row: Option<(String, Option<String>, Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT title, original_title, release_date, vndb_id FROM games WHERE id=?",
    )
    .bind(game_id)
    .fetch_optional(db)
    .await
    .ok()
    .flatten();
    let (title, original_title, release_date, vndb_id) = row?;
    let primary = MetadataDetail {
        provider: Some(Provider::Vndb),
        title,
        title_original: original_title,
        release_date,
        vndb_id,
        ..Default::default()
    };
    let found = crate::metadata::description::fetch_description(&primary, Provider::Bangumi, None)
        .await
        .ok()
        .flatten()?;
    found
        .bangumi_id
        .as_deref()
        .map(str::trim)
        .and_then(|id| id.parse::<u64>().ok())
}

/// Provider waterfall: Bangumi → NextMoe (plus any Bangumi ref it reveals) → VNDB.
///
/// Every provider can contribute a localized (Chinese) name set; VNDB cannot, so
/// it is last and only used when nothing better produced rows. A Bangumi auth
/// failure is remembered in [`FetchOutcome::auth_warning`] rather than swallowed,
/// because the fallback silently degrades names to Japanese.
async fn fetch_best(
    db: &SqlitePool,
    game_id: i64,
    vndb: Option<&str>,
    bgm: Option<&str>,
) -> Result<FetchOutcome, ProviderErr> {
    let vndb = vndb.map(str::trim).filter(|s| !s.is_empty());
    let mut bgm_id = bgm.and_then(|s| s.trim().parse::<u64>().ok());
    if vndb.is_none() && bgm_id.is_none() {
        return Err(ProviderErr::Other("请先绑定 VNDB 或 Bangumi 条目".into()));
    }

    let mut any_empty_ok = false;
    let mut last_err: Option<ProviderErr> = None;
    let mut auth_warning = false;

    if bgm_id.is_none() {
        // VNDB-only game: try to borrow a verified Bangumi binding so the cast
        // list can still come out in Chinese.
        bgm_id = discover_bangumi_id(db, game_id).await;
    }

    if let Some(id) = bgm_id {
        match fetch_bangumi(db, id).await {
            Ok((data, incomplete)) if has_credits(&data) => {
                return Ok(FetchOutcome {
                    source: "bangumi",
                    data,
                    incomplete,
                    auth_warning,
                })
            }
            Ok(_) => any_empty_ok = true,
            Err(e) => {
                if e.is_rate_limited() {
                    return Err(e);
                }
                auth_warning |= e.is_auth();
                last_err = Some(e);
            }
        }
    }

    match fetch_nextmoe(db, vndb, bgm_id).await {
        Ok(Some((discovered_bgm, nm_credits))) => {
            if let Some(discovered_id) = discovered_bgm.filter(|id| Some(*id) != bgm_id) {
                match fetch_bangumi(db, discovered_id).await {
                    Ok((data, incomplete)) if has_credits(&data) => {
                        return Ok(FetchOutcome {
                            source: "bangumi",
                            data,
                            incomplete,
                            auth_warning,
                        })
                    }
                    Ok(_) => {}
                    Err(e) => {
                        if e.is_rate_limited() {
                            return Err(e);
                        }
                        auth_warning |= e.is_auth();
                        if last_err.is_none() {
                            last_err = Some(e);
                        }
                    }
                }
            }
            if has_credits(&nm_credits) {
                let mut outcome = FetchOutcome::new("nextmoe", nm_credits);
                outcome.auth_warning = auth_warning;
                return Ok(outcome);
            }
            any_empty_ok = true;
        }
        Ok(None) => {}
        Err(e) => {
            if e.is_rate_limited() && vndb.is_none() {
                return Err(e);
            }
            if last_err.is_none() {
                last_err = Some(e);
            }
        }
    }

    if let Some(id) = vndb {
        match fetch_vndb(id).await {
            Ok(data) if has_credits(&data) => {
                let mut outcome = FetchOutcome::new("vndb", data);
                outcome.auth_warning = auth_warning;
                return Ok(outcome);
            }
            Ok(_) => any_empty_ok = true,
            Err(e) => {
                if e.is_rate_limited() {
                    return Err(e);
                }
                if last_err.is_none() {
                    last_err = Some(e);
                }
            }
        }
    }

    if any_empty_ok {
        let mut outcome = FetchOutcome::new("empty", Credits::default());
        outcome.auth_warning = auth_warning;
        return Ok(outcome);
    }

    Err(last_err.unwrap_or_else(|| ProviderErr::Other("数据源暂无制作人员或角色信息".into())))
}

type Sources = (Option<String>, Option<String>);
const SOURCES: &str = "SELECT vndb_id,bangumi_id FROM games WHERE id=?";

/// One sweep queue row: what to fetch plus a title for the progress line.
#[derive(sqlx::FromRow)]
struct SweepRow {
    vndb_id: Option<String>,
    bangumi_id: Option<String>,
    title: String,
}

async fn read(db: &SqlitePool, id: i64) -> CmdResult<Credits> {
    let mut tx = db.begin().await?;
    let staff =
        sqlx::query_as("SELECT * FROM game_staff WHERE game_id=? ORDER BY role,person_name")
            .bind(id)
            .fetch_all(&mut *tx)
            .await?;
    let cast = sqlx::query_as(
        "SELECT * FROM game_cast WHERE game_id=? ORDER BY CASE role_type WHEN 'main' THEN 0 WHEN 'primary' THEN 1 WHEN 'side' THEN 2 ELSE 3 END,rowid",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    let sources: Option<Sources> = sqlx::query_as(SOURCES)
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?;
    let sync_row: Option<(i64, String, String)> = sqlx::query_as(
        "SELECT schema_version, status, synced_at FROM game_credits_sync WHERE game_id=?",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    tx.commit().await?;

    let bound = sources.is_some_and(|(v, b)| {
        v.as_deref().is_some_and(|s| !s.trim().is_empty())
            || b.as_deref().is_some_and(|s| !s.trim().is_empty())
    });
    let has_rows = !staff.is_empty() || !cast.is_empty();
    let needs_refresh = if !bound {
        false
    } else {
        match sync_row {
            None => true,
            Some((ver, status, synced_at)) => match status.as_str() {
                "ok" => ver < CURRENT_SCHEMA_VERSION,
                "empty" => !is_recent(&synced_at, EMPTY_RETRY_SECONDS),
                // A partial row means the provider cut the Chinese-name lookup
                // short; retrying immediately (without the error cooldown) is the
                // only way the remaining names ever arrive.
                "partial" => true,
                _ => !has_rows || !is_recent(&synced_at, ERROR_RETRY_SECONDS),
            },
        }
    };

    Ok(Credits {
        staff,
        cast,
        needs_refresh,
    })
}

#[tauri::command]
pub async fn game_credits_get(app: AppHandle, game_id: i64) -> CmdResult<Credits> {
    read(&pool(&app).await?, game_id).await
}

/// Persist one game's credits.
///
/// `status` is `"ok"` only when the localized names are known to be complete.
/// A rate-limited round saves `"partial"` instead: the rows that did resolve are
/// kept (so the panel shows Chinese where available), while the sweep query keeps
/// selecting the game until a later pass finishes the job.
async fn save(
    db: &SqlitePool,
    id: i64,
    sources: Sources,
    source_label: &str,
    data: Credits,
    status: &str,
) -> CmdResult<Credits> {
    let mut tx = begin_write(db).await?;
    if sqlx::query_as::<_, Sources>(SOURCES)
        .bind(id)
        .fetch_one(&mut *tx)
        .await?
        != sources
    {
        return Err(CmdError("作品绑定已变更，请重新刷新".into()));
    }
    sqlx::query("DELETE FROM game_staff WHERE game_id=?")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM game_cast WHERE game_id=?")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    for p in data.staff {
        sqlx::query(
            "INSERT INTO game_staff(game_id,person_name,original_name,role) VALUES(?,?,?,?) ON CONFLICT DO NOTHING",
        )
        .bind(id)
        .bind(p.person_name)
        .bind(p.original_name)
        .bind(p.role)
        .execute(&mut *tx)
        .await?;
    }
    for c in data.cast {
        sqlx::query(
            "INSERT INTO game_cast(game_id,character_name,cv_name,role_type) VALUES(?,?,?,?) ON CONFLICT DO NOTHING",
        )
        .bind(id)
        .bind(c.character_name)
        .bind(c.cv_name)
        .bind(c.role_type)
        .execute(&mut *tx)
        .await?;
    }
    sqlx::query(
        "INSERT INTO game_credits_sync(game_id,source,schema_version,synced_at,status,error) \
         VALUES(?,?,?,?,?,NULL) \
         ON CONFLICT(game_id) DO UPDATE SET source=excluded.source, schema_version=excluded.schema_version, \
         synced_at=excluded.synced_at, status=excluded.status, error=NULL",
    )
    .bind(id)
    .bind(source_label)
    .bind(CURRENT_SCHEMA_VERSION)
    .bind(now_iso8601())
    .bind(status)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    read(db, id).await
}

async fn record_sync_outcome(
    db: &SqlitePool,
    id: i64,
    source_label: &str,
    status: &str,
    error: Option<&str>,
) -> CmdResult<()> {
    let mut tx = begin_write(db).await?;
    sqlx::query(
        "INSERT INTO game_credits_sync(game_id,source,schema_version,synced_at,status,error) \
         VALUES(?,?,?,?,?,?) \
         ON CONFLICT(game_id) DO UPDATE SET source=excluded.source, schema_version=excluded.schema_version, \
         synced_at=excluded.synced_at, status=excluded.status, error=excluded.error",
    )
    .bind(id)
    .bind(source_label)
    .bind(CURRENT_SCHEMA_VERSION)
    .bind(now_iso8601())
    .bind(status)
    .bind(error)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

async fn acquire_for_interactive_sync<'a>(
    job: &'a CreditsSweepJob,
    game_id: i64,
) -> Option<InFlightGuard<'a>> {
    for _ in 0..80 {
        if let Some(guard) = InFlightGuard::try_acquire(&job.in_flight, game_id) {
            return Some(guard);
        }
        tokio::time::sleep(Duration::from_millis(125)).await;
    }
    None
}

#[tauri::command]
pub async fn game_credits_sync(app: AppHandle, game_id: i64) -> CmdResult<Credits> {
    let db = pool(&app).await?;
    let job = app.state::<CreditsSweepJob>();
    let _guard = acquire_for_interactive_sync(&job, game_id).await;

    let sources: Sources = sqlx::query_as(SOURCES).bind(game_id).fetch_one(&db).await?;
    match fetch_best(&db, game_id, sources.0.as_deref(), sources.1.as_deref()).await {
        Ok(outcome) if outcome.source == "empty" => {
            note_auth_warning(&app, outcome.auth_warning);
            let _ = record_sync_outcome(&db, game_id, "none", "empty", None).await;
            Err(CmdError("数据源暂无制作人员或角色信息".into()))
        }
        Ok(outcome) => {
            note_auth_warning(&app, outcome.auth_warning);
            let status = if outcome.incomplete { "partial" } else { "ok" };
            let saved = save(
                &db,
                game_id,
                sources,
                outcome.source,
                outcome.data,
                status,
            )
            .await?;
            let _ = app.emit("credits-updated", CreditsUpdated { game_id });
            Ok(saved)
        }
        Err(err) => {
            if !err.is_rate_limited() {
                note_auth_warning(&app, err.is_auth());
                let _ = record_sync_outcome(&db, game_id, "error", "error", Some(err.message()))
                    .await;
            }
            Err(CmdError(err.message().to_string()))
        }
    }
}

/// Remember a Bangumi auth problem for the rest of the session and refresh the
/// published status so the library banner can appear without another command.
fn note_auth_warning(app: &AppHandle, warning: bool) {
    if !warning {
        return;
    }
    let job = app.state::<CreditsSweepJob>();
    if !job.auth_warning.swap(true, Ordering::AcqRel) {
        publish_status(app);
    }
}

fn publish_status(app: &AppHandle) {
    let job = app.state::<CreditsSweepJob>();
    let snapshot = job.snapshot();
    let _ = app.emit("credits-sweep-progress", snapshot);
}

impl CreditsSweepJob {
    fn snapshot(&self) -> CreditsSweepStatus {
        let mut status = self
            .status
            .lock()
            .map(|guard| guard.clone())
            .unwrap_or_default();
        if self.auth_warning.load(Ordering::Acquire) {
            status.auth_warning = Some(BANGUMI_AUTH_WARNING.to_string());
        }
        status
    }

    fn update(&self, edit: impl FnOnce(&mut CreditsSweepStatus)) {
        if let Ok(mut guard) = self.status.lock() {
            edit(&mut guard);
        }
    }
}

/// Games the sweep should visit.
///
/// `partial` rows are always included: they hold the Chinese names that did
/// resolve while the rate limit cut the round short, so the next pass must finish
/// them instead of treating them as done. `force` drops every cooldown so a
/// manual "sync everything" also retries `error`/`empty` and every game whose
/// rows came from a provider without Chinese names.
async fn pending_sweep_game_ids(db: &SqlitePool, force: bool) -> CmdResult<Vec<i64>> {
    let err_cutoff = cutoff_iso(ERROR_RETRY_SECONDS);
    let empty_cutoff = cutoff_iso(EMPTY_RETRY_SECONDS);
    let bound = "((g.bangumi_id IS NOT NULL AND TRIM(g.bangumi_id) <> '') \
                 OR (g.vndb_id IS NOT NULL AND TRIM(g.vndb_id) <> ''))";
    let sql = if force {
        format!(
            "SELECT g.id FROM games g \
             LEFT JOIN game_credits_sync s ON s.game_id = g.id \
             WHERE {bound} \
               AND (s.game_id IS NULL OR s.status <> 'ok' OR s.source <> 'bangumi' \
                    OR s.schema_version < ?) \
             ORDER BY g.id"
        )
    } else {
        format!(
            "SELECT g.id FROM games g \
             LEFT JOIN game_credits_sync s ON s.game_id = g.id \
             WHERE {bound} \
               AND ( \
                 s.game_id IS NULL \
                 OR s.status = 'partial' \
                 OR (s.status = 'ok' AND s.schema_version < ?) \
                 OR (s.status = 'error' AND s.synced_at < ?) \
                 OR (s.status = 'empty' AND s.synced_at < ?) \
               ) \
             ORDER BY g.id"
        )
    };
    let mut query = sqlx::query_scalar::<_, i64>(&sql).bind(CURRENT_SCHEMA_VERSION);
    if !force {
        query = query.bind(&err_cutoff).bind(&empty_cutoff);
    }
    Ok(query.fetch_all(db).await?)
}

/// How a sweep pass ended.
#[derive(PartialEq, Eq)]
enum PassEnd {
    Finished,
    /// The provider kept answering `429` past the backoff budget.
    RateLimited,
}

/// Sleep through a rate limit for one game, retrying the fetch.
///
/// Returns the outcome of the last attempt. `None` means the budget ran out and
/// the pass must stop so the user can resume deliberately instead of hammering
/// the provider.
async fn fetch_with_backoff(
    app: &AppHandle,
    db: &SqlitePool,
    game_id: i64,
    sources: &Sources,
) -> Option<Result<FetchOutcome, ProviderErr>> {
    let mut attempt = 0usize;
    loop {
        match fetch_best(db, game_id, sources.0.as_deref(), sources.1.as_deref()).await {
            Err(err) if err.is_rate_limited() => {
                if attempt + 1 >= SWEEP_RATE_LIMIT_ATTEMPTS {
                    crate::app_warn!(
                        "[credits] sweep gave up after {} rate limits: {}",
                        SWEEP_RATE_LIMIT_ATTEMPTS,
                        err.message()
                    );
                    return Some(Err(err));
                }
                let pause = SWEEP_RATE_LIMIT_BACKOFF
                    [attempt.min(SWEEP_RATE_LIMIT_BACKOFF.len() - 1)];
                attempt += 1;
                crate::app_warn!(
                    "[credits] rate limited, backing off {}s (attempt {})",
                    pause.as_secs(),
                    attempt
                );
                app.state::<CreditsSweepJob>().update(|s| s.rate_limited = true);
                publish_status(app);
                tokio::time::sleep(pause).await;
                app.state::<CreditsSweepJob>().update(|s| s.rate_limited = false);
                publish_status(app);
            }
            other => return Some(other),
        }
    }
}

async fn run_sweep_pass(app: &AppHandle, db: &SqlitePool, force: bool) -> PassEnd {
    let ids = match pending_sweep_game_ids(db, force).await {
        Ok(ids) => ids,
        Err(error) => {
            crate::app_warn!("[credits] sweep query failed: {}", error.0);
            return PassEnd::Finished;
        }
    };
    if ids.is_empty() {
        return PassEnd::Finished;
    }

    let job = app.state::<CreditsSweepJob>();
    let total = ids.len();
    job.update(|s| s.begin(total));
    publish_status(app);

    let mut end = PassEnd::Finished;
    for (idx, game_id) in ids.into_iter().enumerate() {
        if idx > 0 {
            tokio::time::sleep(SWEEP_GAME_PAUSE).await;
        }
        let Some(_guard) = InFlightGuard::try_acquire(&job.in_flight, game_id) else {
            job.update(|s| s.completed += 1);
            publish_status(app);
            continue;
        };
        let row: Option<SweepRow> = sqlx::query_as(
            "SELECT vndb_id,bangumi_id,title FROM games WHERE id=?",
        )
        .bind(game_id)
        .fetch_optional(db)
        .await
        .ok()
        .flatten();
        let Some(row) = row else {
            job.update(|s| s.completed += 1);
            publish_status(app);
            continue;
        };
        let sources: Sources = (row.vndb_id, row.bangumi_id);
        let has_binding = sources.0.as_deref().is_some_and(|s| !s.trim().is_empty())
            || sources.1.as_deref().is_some_and(|s| !s.trim().is_empty());
        if !has_binding {
            job.update(|s| s.completed += 1);
            publish_status(app);
            continue;
        }

        job.update(|s| s.current_title = Some(row.title));
        publish_status(app);

        match fetch_with_backoff(app, db, game_id, &sources).await {
            Some(Ok(outcome)) if outcome.source == "empty" => {
                note_auth_warning(app, outcome.auth_warning);
                let _ = record_sync_outcome(db, game_id, "none", "empty", None).await;
                job.update(|s| s.completed += 1);
            }
            Some(Ok(outcome)) => {
                note_auth_warning(app, outcome.auth_warning);
                let status = if outcome.incomplete { "partial" } else { "ok" };
                match save(db, game_id, sources, outcome.source, outcome.data, status).await {
                    Ok(_) => {
                        let _ = app.emit("credits-updated", CreditsUpdated { game_id });
                        job.update(|s| {
                            s.completed += 1;
                            s.updated += 1;
                        });
                    }
                    Err(error) => {
                        crate::app_warn!("[credits] sweep save failed: {}", error.0);
                        job.update(|s| {
                            s.completed += 1;
                            s.failed += 1;
                        });
                    }
                }
            }
            Some(Err(err)) if err.is_rate_limited() => {
                note_auth_warning(app, err.is_auth());
                // Leave the game untouched so the next pass retries it, and stop
                // this pass: the provider is refusing service.
                job.update(|s| s.rate_limited = true);
                end = PassEnd::RateLimited;
                publish_status(app);
                break;
            }
            Some(Err(err)) => {
                note_auth_warning(app, err.is_auth());
                let _ = record_sync_outcome(db, game_id, "error", "error", Some(err.message()))
                    .await;
                job.update(|s| {
                    s.completed += 1;
                    s.failed += 1;
                });
            }
            None => {
                job.update(|s| s.rate_limited = true);
                end = PassEnd::RateLimited;
                publish_status(app);
                break;
            }
        }
        publish_status(app);
    }

    job.update(CreditsSweepStatus::finish);
    if end == PassEnd::RateLimited {
        job.update(|s| s.rate_limited = true);
    }
    publish_status(app);
    end
}

pub(crate) fn trigger_background_sweep(app: &AppHandle) {
    trigger_sweep(app, false);
}

/// Start (or re-flag) the background sweep.
///
/// `force` makes the next pass ignore every cooldown and re-fetch anything that
/// is not already `ok` from Bangumi — that is the "sync the whole library" button.
fn trigger_sweep(app: &AppHandle, force: bool) {
    let job = app.state::<CreditsSweepJob>();
    if force {
        job.force_pending.store(true, Ordering::Release);
    }
    if job.running.swap(true, Ordering::AcqRel) {
        job.rerun.store(true, Ordering::Release);
        return;
    }
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let Ok(db) = pool(&handle).await else {
            handle
                .state::<CreditsSweepJob>()
                .running
                .store(false, Ordering::Release);
            return;
        };
        loop {
            let job = handle.state::<CreditsSweepJob>();
            job.rerun.store(false, Ordering::Release);
            let force = job.force_pending.swap(false, Ordering::AcqRel);
            let end = run_sweep_pass(&handle, &db, force).await;
            let pending_rerun = job.rerun.swap(false, Ordering::AcqRel);
            if end == PassEnd::RateLimited || !pending_rerun {
                job.running.store(false, Ordering::Release);
                break;
            }
        }
    });
}

#[tauri::command]
pub async fn credits_sync_sweep(app: AppHandle, force: Option<bool>) -> CmdResult<()> {
    trigger_sweep(&app, force.unwrap_or(false));
    Ok(())
}

/// Live sweep progress for the library toolbar.
///
/// Read on mount and after any manual trigger; afterwards the frontend keeps up
/// through the `credits-sweep-progress` event.
#[tauri::command]
pub async fn credits_sync_status(app: AppHandle) -> CmdResult<CreditsSweepStatus> {
    Ok(app.state::<CreditsSweepJob>().snapshot())
}

async fn catalog(db: &SqlitePool) -> CmdResult<Vec<Person>> {
    Ok(sqlx::query_as(
        "SELECT kind,name,count(DISTINCT game_id) AS count FROM credit_people GROUP BY kind,name ORDER BY count DESC,kind,name",
    )
    .fetch_all(db)
    .await?)
}

#[tauri::command]
pub async fn credits_catalog_list(app: AppHandle) -> CmdResult<Vec<Person>> {
    catalog(&pool(&app).await?).await
}

async fn games(db: &SqlitePool, name: &str, kind: &str) -> CmdResult<Vec<i64>> {
    Ok(sqlx::query_scalar(
        "SELECT DISTINCT game_id FROM credit_people WHERE kind=? AND name=? ORDER BY game_id",
    )
    .bind(kind)
    .bind(name.trim())
    .fetch_all(db)
    .await?)
}

#[tauri::command]
pub async fn credits_games_by_person(
    app: AppHandle,
    name: String,
    kind: String,
) -> CmdResult<Vec<i64>> {
    games(&pool(&app).await?, &name, &kind).await
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn test_db() -> SqlitePool {
        let db = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::raw_sql(
            "CREATE TABLE games(id INTEGER PRIMARY KEY,vndb_id TEXT,bangumi_id TEXT); \
             CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT);",
        )
        .execute(&db)
        .await
        .unwrap();
        sqlx::raw_sql(include_str!("../../migrations/0014_game_credits.sql"))
            .execute(&db)
            .await
            .unwrap();
        sqlx::raw_sql(include_str!(
            "../../migrations/0015_credits_localization_and_sync.sql"
        ))
        .execute(&db)
        .await
        .unwrap();
        db
    }

    #[test]
    fn vndb_roles() {
        let data = parse_vndb(
            &json!({"results":[{"staff":[{"name":"A","original":"甲","role":"art"}],"va":[{"staff":{"original":"乙"},"character":{"name":"C","vns":[{"id":"v2","role":"side"},{"id":"v1","role":"primary"}]}}]}]}),
            "v1",
        )
        .unwrap();
        assert_eq!(data.staff[0].person_name, "甲");
        assert_eq!(data.staff[0].original_name.as_deref(), Some("甲"));
        assert_eq!(data.cast[0].cv_name, "乙");
        assert_eq!(data.cast[0].role_type, "primary");
    }

    #[test]
    fn bangumi_infobox_chinese_name_extraction() {
        assert_eq!(
            extract_bgm_zh_name(&json!({
                "infobox": [
                    {"key": "中文名", "value": "备用中文名"},
                    {"key": "简体中文名", "value": "广桥凉"}
                ]
            }))
            .as_deref(),
            Some("广桥凉")
        );
        assert_eq!(
            extract_bgm_zh_name(&json!({
                "infobox": [
                    {"key": "简体中文名", "value": "   "},
                    {"key": "中文名", "value": [{"v": "花泽香菜"}]}
                ]
            }))
            .as_deref(),
            Some("花泽香菜")
        );
        assert_eq!(
            extract_bgm_zh_name(&json!({"infobox": [{"key": "别名", "value": "X"}]})),
            None
        );
    }

    #[test]
    fn bangumi_applies_zh_names_and_dedupes() {
        let people = json!([
            {"id": 2402, "name": "樋上いたる", "relation": "原画"},
            {"id": 1916, "name": "麻枝准", "relation": "剧本"}
        ]);
        let chars = json!([
            {
                "id": 7,
                "name": "藤林杏",
                "relation": "主角",
                "actors": [{"id": 4165, "name": "広橋涼"}]
            },
            {
                "id": 9,
                "name": "春原陽平",
                "relation": "配角",
                "actors": [{"id": 4000, "name": "阪口大助"}]
            }
        ]);
        let raw = parse_bgm_raw(&people, &chars).unwrap();
        let mut zh_map = HashMap::new();
        zh_map.insert(("person".into(), "2402".into()), "樋上至".into());
        zh_map.insert(("person".into(), "4165".into()), "广桥凉".into());
        zh_map.insert(("character".into(), "9".into()), "春原阳平".into());
        let credits = build_bgm_credits(raw, &zh_map);

        assert_eq!(credits.staff[0].person_name, "樋上至");
        assert_eq!(credits.staff[0].original_name.as_deref(), Some("樋上いたる"));
        assert_eq!(credits.staff[1].person_name, "麻枝准");
        assert_eq!(credits.staff[1].original_name, None);
        assert_eq!(credits.cast[0].character_name, "藤林杏");
        assert_eq!(credits.cast[0].cv_name, "广桥凉");
        assert_eq!(credits.cast[1].character_name, "春原阳平");
        assert_eq!(credits.cast[1].cv_name, "阪口大助");
    }

    #[test]
    fn nextmoe_parses_both_enveloped_and_bare_arrays_with_zh_hans() {
        let work = json!({
            "refs": [
                {"source": "vndb", "external_id": "v4"},
                {"source": "bangumi", "external_id": "13"}
            ],
            "credits": {
                "items": [
                    {
                        "role_key": "scenario",
                        "credits": [
                            {"display_name": "馬場隆博", "localized": {"zh-Hans": {"value": "马场隆博"}}},
                            {"display_name": "麻枝准", "localized": {}}
                        ]
                    },
                    {
                        "role_key": "illustration",
                        "credits": [
                            {"display_name": "樋上いたる", "localized": {"zh-Hans": {"value": "樋上至"}}}
                        ]
                    }
                ]
            },
            "characters": [
                {
                    "display_name": "一ノ瀬 ことみ",
                    "localized": {"zh-Hans": {"value": "一之濑琴美"}},
                    "roster_role": "main",
                    "voices": [
                        {"display_name": "能登 麻美子", "localized": {"zh-Hans": {"value": "能登麻美子"}}}
                    ]
                }
            ]
        });
        let (bgm, credits) = parse_nextmoe_work(&work);
        assert_eq!(bgm, Some(13));
        assert_eq!(credits.staff.len(), 3);
        assert_eq!(credits.staff[0].person_name, "马场隆博");
        assert_eq!(credits.staff[0].original_name.as_deref(), Some("馬場隆博"));
        assert_eq!(credits.staff[1].person_name, "麻枝准");
        assert_eq!(credits.staff[1].original_name, None);
        assert_eq!(credits.staff[2].role, "art");
        assert_eq!(credits.cast[0].character_name, "一之濑琴美");
        assert_eq!(credits.cast[0].cv_name, "能登麻美子");
        assert_eq!(credits.cast[0].role_type, "main");
    }

    #[tokio::test]
    async fn schema_bangumi_and_reverse_lookup() {
        let db = test_db().await;
        sqlx::raw_sql("INSERT INTO games(id) VALUES(1),(2);")
            .execute(&db)
            .await
            .unwrap();
        for id in 1..=2 {
            let data = parse_bgm(
                &json!([{"name":"甲","relation":"剧本"},{"name":"甲","relation":"剧本"}]),
                &json!([{"name":"A","relation":"主角","actors":[{"name":"甲"},{"name":"乙"}]},{"name":"B","actors":[{"name":"甲"}]}]),
            )
            .unwrap();
            let saved = save(&db, id, (None, None), "bangumi", data, "ok")
                .await
                .unwrap();
            assert_eq!(saved.staff.len(), 1);
            assert_eq!(saved.cast.len(), 3);
            assert_eq!(saved.cast[0].role_type, "main");
            assert!(!saved.needs_refresh);
        }
        assert_eq!(
            catalog(&db)
                .await
                .unwrap()
                .iter()
                .find(|p| p.kind == "cv" && p.name == "甲")
                .unwrap()
                .count,
            2
        );
        assert_eq!(games(&db, "甲", "cv").await.unwrap(), [1, 2]);
        assert!(games(&db, "甲", "music").await.unwrap().is_empty());
        sqlx::raw_sql("DELETE FROM games WHERE id=1; UPDATE games SET bangumi_id='3' WHERE id=2;")
            .execute(&db)
            .await
            .unwrap();
        assert!(catalog(&db).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn migration_15_upgrades_legacy_romanized_staff_and_sweep_selection() {
        let db = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::raw_sql("CREATE TABLE games(id INTEGER PRIMARY KEY,vndb_id TEXT,bangumi_id TEXT);")
            .execute(&db)
            .await
            .unwrap();
        sqlx::raw_sql(include_str!("../../migrations/0014_game_credits.sql"))
            .execute(&db)
            .await
            .unwrap();
        sqlx::raw_sql(
            "INSERT INTO games(id,vndb_id,bangumi_id) VALUES \
             (1, NULL, NULL), \
             (2, 'v4', NULL), \
             (3, NULL, '13'), \
             (4, 'v20424', NULL), \
             (5, 'v99', NULL), \
             (6, 'v100', NULL), \
             (7, NULL, '14'); \
             INSERT INTO game_staff(game_id,person_name,original_name,role) VALUES \
             (2, 'Maeda Jun', '麻枝准', 'scenario');",
        )
        .execute(&db)
        .await
        .unwrap();

        sqlx::raw_sql(include_str!(
            "../../migrations/0015_credits_localization_and_sync.sql"
        ))
        .execute(&db)
        .await
        .unwrap();

        let person_name: String =
            sqlx::query_scalar("SELECT person_name FROM game_staff WHERE game_id=2")
                .fetch_one(&db)
                .await
                .unwrap();
        assert_eq!(person_name, "麻枝准");

        // Legacy v1 game (game 2) has no sync row, so needs_refresh is true.
        assert!(read(&db, 2).await.unwrap().needs_refresh);
        assert!(!read(&db, 1).await.unwrap().needs_refresh);

        // game 3: current schema from Bangumi → skip.
        // game 4: old error → retry.
        // game 5: recent empty → skip.
        // game 6: localized by an older schema version → retry.
        // game 7: `partial` (rate limit cut the Chinese names short) → always retry.
        let now = now_iso8601();
        let old = cutoff_iso(ERROR_RETRY_SECONDS + 60);
        sqlx::query("INSERT INTO game_credits_sync VALUES(3,'bangumi',?,?,'ok',NULL)")
            .bind(CURRENT_SCHEMA_VERSION)
            .bind(&now)
            .execute(&db)
            .await
            .unwrap();
        sqlx::query("INSERT INTO game_credits_sync VALUES(4,'error',?,?,'error','timeout')")
            .bind(CURRENT_SCHEMA_VERSION)
            .bind(&old)
            .execute(&db)
            .await
            .unwrap();
        sqlx::query("INSERT INTO game_credits_sync VALUES(5,'none',?,?,'empty',NULL)")
            .bind(CURRENT_SCHEMA_VERSION)
            .bind(&now)
            .execute(&db)
            .await
            .unwrap();
        sqlx::query("INSERT INTO game_credits_sync VALUES(6,'vndb',?,?,'ok',NULL)")
            .bind(CURRENT_SCHEMA_VERSION - 1)
            .bind(&now)
            .execute(&db)
            .await
            .unwrap();
        sqlx::query("INSERT INTO game_credits_sync VALUES(7,'bangumi',?,?,'partial',NULL)")
            .bind(CURRENT_SCHEMA_VERSION)
            .bind(&now)
            .execute(&db)
            .await
            .unwrap();

        let pending = pending_sweep_game_ids(&db, false).await.unwrap();
        assert_eq!(pending, vec![2, 4, 6, 7]);

        // A forced pass drops every cooldown and also re-fetches rows that came
        // from a provider without Chinese names (source != 'bangumi').
        let forced = pending_sweep_game_ids(&db, true).await.unwrap();
        assert!(forced.contains(&5), "forced pass retries recent empty rows");
        assert!(!forced.contains(&3), "current Bangumi rows are already good");
        assert!(forced.contains(&6));

        // Rebinding clears sync state too.
        sqlx::query("UPDATE games SET bangumi_id='999' WHERE id=3")
            .execute(&db)
            .await
            .unwrap();
        let pending_after_rebind = pending_sweep_game_ids(&db, false).await.unwrap();
        assert!(pending_after_rebind.contains(&3));
    }

    #[tokio::test]
    async fn partial_rows_stay_in_the_queue_and_keep_resolved_names() {
        let db = test_db().await;
        sqlx::raw_sql("INSERT INTO games(id,vndb_id,bangumi_id) VALUES(1,NULL,'13');")
            .execute(&db)
            .await
            .unwrap();
        let data = parse_bgm(
            &json!([{"name":"麻枝准","relation":"剧本"}]),
            &json!([{"name":"藤林杏","relation":"主角","actors":[{"name":"広橋涼"}]}]),
        )
        .unwrap();
        let saved = save(&db, 1, (None, Some("13".into())), "bangumi", data, "partial")
            .await
            .unwrap();
        // The names that did resolve are kept for display…
        assert_eq!(saved.staff[0].person_name, "麻枝准");
        // …but the game is not considered done: it needs another pass.
        assert!(saved.needs_refresh);
        assert_eq!(pending_sweep_game_ids(&db, false).await.unwrap(), vec![1]);

        let status: String = sqlx::query_scalar("SELECT status FROM game_credits_sync WHERE game_id=1")
            .fetch_one(&db)
            .await
            .unwrap();
        assert_eq!(status, "partial");
    }

    #[tokio::test]
    async fn empty_error_rows_retry_on_open_and_empty_name_cache_is_reused() {
        let db = test_db().await;
        sqlx::raw_sql(
            "INSERT INTO games(id,vndb_id,bangumi_id) VALUES \
             (1, NULL, '101'), \
             (2, NULL, '102'), \
             (3, NULL, '103');",
        )
        .execute(&db)
        .await
        .unwrap();

        let now = now_iso8601();
        sqlx::query("INSERT INTO game_credits_sync VALUES(1,'error',?,?,'error','network')")
            .bind(CURRENT_SCHEMA_VERSION)
            .bind(&now)
            .execute(&db)
            .await
            .unwrap();
        sqlx::query("INSERT INTO game_credits_sync VALUES(2,'none',?,?,'empty',NULL)")
            .bind(CURRENT_SCHEMA_VERSION)
            .bind(&now)
            .execute(&db)
            .await
            .unwrap();
        sqlx::query("INSERT INTO game_credits_sync VALUES(3,'error',?,?,'error','network')")
            .bind(CURRENT_SCHEMA_VERSION)
            .bind(&now)
            .execute(&db)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO game_staff(game_id,person_name,original_name,role) VALUES(3,'麻枝准',NULL,'scenario')",
        )
        .execute(&db)
        .await
        .unwrap();

        assert!(read(&db, 1).await.unwrap().needs_refresh);
        assert!(!read(&db, 2).await.unwrap().needs_refresh);
        assert!(!read(&db, 3).await.unwrap().needs_refresh);

        // Cached empty `zh_name` should resolve as a cache hit without hitting the network.
        sqlx::query(
            "INSERT INTO credit_name_cache(source,kind,entity_id,zh_name,fetched_at) VALUES('bangumi','person','999999999','',?)",
        )
        .bind(&now)
        .execute(&db)
        .await
        .unwrap();
        let (zh_map, incomplete) = resolve_bangumi_zh_names(&db, &[("person", 999999999)]).await;
        assert!(!incomplete);
        assert_eq!(
            zh_map.get(&("person".into(), "999999999".into())).map(String::as_str),
            Some("")
        );
    }
}
