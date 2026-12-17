//! `metadata_*` commands — external metadata lookup and application.
//!
//! These orchestrate the provider modules in [`crate::metadata`]: search across
//! sources, resolve a chosen candidate into a merged detail, then optionally
//! write the selected fields onto a game row.
//!
//! Nothing here runs automatically. The frontend drives every step and shows the
//! results for confirmation, because upstream data is frequently wrong or
//! matches the wrong work — silently overwriting a user's curated fields would
//! be worse than storing nothing.

mod autofetch;
use autofetch::*;
mod retry;
use retry::{append_search_context, reconcile_search};
mod search;
pub use search::search_all;
use search::*;
mod detail;
pub(crate) use detail::resolve_detail_with_choices;
use detail::*;
mod apply;
pub(crate) use apply::text_columns;
pub use apply::AUTOFETCH_FIELDS;
pub(crate) use apply::apply_detail;
use apply::*;

use tauri::AppHandle;
use crate::metadata::search_progress::{report, MetadataSourceProgress};

use crate::metadata::{
    self, bangumi, merge, nextmoe, resolve_title, vndb, twodfan, MetadataCandidate, MetadataDetail, Provider,
    TitlePreference, TITLE_LANGUAGE_KEY,
};

use super::error::{CmdError, CmdResult};
use super::games::pool;
use super::settings::settings_get_impl;
use super::util::{now_iso8601, required_string};

/// Settings key holding the optional NextMoe API key.
pub(crate) const NEXTMOE_KEY: &str = "nextmoe_api_key";

/// Current title-language preference from the `settings` table.
pub(crate) async fn title_preference(pool: &sqlx::Pool<sqlx::Sqlite>) -> TitlePreference {
    let stored = settings_get_impl(pool, TITLE_LANGUAGE_KEY).await.ok().flatten();
    TitlePreference::parse(stored.as_deref())
}

pub(crate) async fn source_preference(pool: &sqlx::SqlitePool) -> CmdResult<Provider> {
    let value = settings_get_impl(pool, metadata::DEFAULT_SOURCE_KEY).await?;
    let preferred = metadata::default_source(value.as_deref());
    let enabled = enabled_sources(pool).await?;
    Ok(enabled.iter().find(|source| source.provider() == preferred)
        .or_else(|| enabled.first()).map(|source| source.provider()).unwrap_or(preferred))
}

const ENABLED_SOURCES_KEY: &str = "metadata_enabled_sources";
const ALL_SOURCES: [Sources; 5] = [Sources::Nextmoe, Sources::Vndb, Sources::Bangumi, Sources::TwoDfan, Sources::Dlsite];

pub(crate) async fn enabled_sources(pool: &sqlx::SqlitePool) -> CmdResult<Vec<Sources>> {
    let Some(stored) = settings_get_impl(pool, ENABLED_SOURCES_KEY).await? else {
        return Ok(ALL_SOURCES.to_vec());
    };
    // Malformed/empty explicit settings must never silently re-enable a source.
    let values = serde_json::from_str::<Vec<serde_json::Value>>(&stored).unwrap_or_default();
    let mut enabled = Vec::new();
    for value in values {
        if let Some(source) = value.as_str().and_then(Sources::parse) {
            if !enabled.contains(&source) { enabled.push(source); }
        }
    }
    Ok(enabled)
}

fn requested_sources(requested: &[String], enabled: &[Sources]) -> CmdResult<Vec<Sources>> {
    let wanted: Vec<_> = enabled.iter().copied().filter(|source| requested.is_empty()
        || requested.iter().any(|name| Sources::parse(name) == Some(*source))).collect();
    if wanted.is_empty() {
        return Err(CmdError("没有可用的搜索数据源，请在设置中启用至少一个数据源。".into()));
    }
    Ok(wanted)
}

fn search_result(query: &str, mut candidates: Vec<MetadataCandidate>, errors: Vec<ProviderError>, preferred: Provider) -> MetadataSearchResult {
    let automatic_candidates = metadata::matching::ranked_candidates(query, &candidates, preferred)
        .into_iter().map(|(candidate, _)| candidate.clone()).collect();
    // Stable grouping keeps each source's own relevance order intact.
    candidates.sort_by_key(|candidate| candidate.provider != preferred);
    MetadataSearchResult { candidates, errors, automatic_candidates }
}

/// Which providers a search should query.
///
/// Public because [`search_all`] takes it as a parameter, which is what lets the
/// fan-out be tested against the live APIs without a Tauri `AppHandle`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Sources {
    Nextmoe,
    Vndb,
    Bangumi,
    TwoDfan,
    Dlsite,
}

impl Sources {
    pub(crate) fn provider(self) -> Provider {
        match self {
            Self::Nextmoe => Provider::Nextmoe,
            Self::Vndb => Provider::Vndb,
            Self::Bangumi => Provider::Bangumi,
            Self::TwoDfan => Provider::TwoDfan,
            Self::Dlsite => Provider::Dlsite,
        }
    }
    fn parse(value: &str) -> Option<Self> {
        match value {
            "nextmoe" => Some(Self::Nextmoe),
            "vndb" => Some(Self::Vndb),
            "bangumi" => Some(Self::Bangumi),
            "2dfan" => Some(Self::TwoDfan),
            "dlsite" => Some(Self::Dlsite),
            _ => None,
        }
    }
}

/// Read the optional NextMoe API key.
///
/// Absent key is normal: anonymous reads are allowed, just rate-limited lower.
async fn nextmoe_key(app: &AppHandle) -> Option<String> {
    let pool = pool(app).await.ok()?;
    settings_get_impl(&pool, NEXTMOE_KEY).await.ok().flatten()
}

/// `metadata_search` — query one or more providers and return the merged list.
#[tauri::command]
pub async fn metadata_search(
    app: AppHandle,
    query: String,
    sources: Vec<String>,
    limit: Option<u32>,
) -> CmdResult<MetadataSearchResult> {
    metadata_search_impl(&app, &query, &sources, limit, None, None).await
}

/// Manual searches stream progress without changing existing automated callers.
#[tauri::command]
pub async fn metadata_search_stream(
    app: AppHandle,
    query: String,
    sources: Vec<String>,
    limit: Option<u32>,
    on_source: tauri::ipc::Channel<MetadataSourceProgress>,
    context_candidates: Option<Vec<MetadataCandidate>>,
) -> CmdResult<MetadataSearchResult> {
    metadata_search_impl(&app, &query, &sources, limit, Some(&on_source), context_candidates).await
}

/// Reconcile a settled manual-search snapshot. No provider requests occur here.
#[tauri::command]
pub async fn metadata_search_reconcile(
    app: AppHandle,
    query: String,
    sources: Vec<String>,
    candidates: Vec<MetadataCandidate>,
) -> CmdResult<MetadataSearchResult> {
    reconcile_search(app, query, sources, candidates).await
}

/// `metadata_detail` — resolve one provider record into merged metadata.
///
/// When the chosen provider is not NextMoe, the external id is also used to try
/// and pull the *other* sources through NextMoe's `refs=` batch lane. That costs
/// one extra request and frequently fills in a Chinese title or extra ratings
/// that the primary source lacks.
#[tauri::command]
pub async fn metadata_detail(
    app: AppHandle,
    provider: String,
    external_id: String,
    include_description_choices: Option<bool>,
) -> CmdResult<MetadataDetail> {
    let provider = Sources::parse(&provider)
        .ok_or_else(|| CmdError(format!("未知的数据源：{provider}")))?;
    let external_id = required_string(&external_id, "externalId")?;

    let enabled = enabled_sources(&pool(&app).await?).await?;
    if !enabled.contains(&provider) {
        return Err(CmdError("该数据源已停用，请在设置中启用后重试。".into()));
    }
    let key = nextmoe_key(&app).await;
    resolve_detail_with_choices(provider, &external_id, key.as_deref(), &enabled, include_description_choices.unwrap_or(false)).await
}

/// `metadata_detail_by_ids` — resolve metadata directly from explicit VNDB and/or 2DFan IDs.
#[tauri::command]
pub async fn metadata_detail_by_ids(
    app: AppHandle,
    vndb_id: Option<String>,
    twodfan_id: Option<String>,
    include_description_choices: Option<bool>,
) -> CmdResult<MetadataDetail> {
    let db = pool(&app).await?;
    let enabled = enabled_sources(&db).await?;
    let preferred = source_preference(&db).await?;
    let key = nextmoe_key(&app).await;
    resolve_detail_by_ids(
        vndb_id.as_deref(),
        twodfan_id.as_deref(),
        preferred,
        key.as_deref(),
        &enabled,
        include_description_choices.unwrap_or(false),
    )
    .await
}

#[tauri::command]
pub async fn metadata_apply(
    app: AppHandle,
    game_id: i64,
    detail: MetadataDetail,
    fields: Vec<String>,
    tag_mode: Option<String>,
) -> CmdResult<AppliedMetadata> {
    let pool = pool(&app).await?;
    // Manual confirmation keeps naming the game after the user's search query;
    // only automatic fetching applies the configured title-language preference.
    let result = apply_detail(
        &pool,
        game_id,
        &detail,
        &fields,
        tag_mode.as_deref(),
        TitlePreference::Source,
    )
    .await?;
    super::metadata_refresh::resolve_manual_match(&app, &pool, game_id, &detail, &fields).await?;
    if fields.iter().any(|f| f == "bangumi_id") { crate::bangumi_sync::mark_dirty(&app); }
    if fields.iter().any(|f| f == "vndb_id" || f == "bangumi_id") {
        super::credits::trigger_background_sweep(&app);
    }
    Ok(result)
}

/// Download to managed app storage, independent of the game's install folder.
#[tauri::command]
pub async fn metadata_cover_cache(
    app: AppHandle,
    game_id: i64,
    cover_url: String,
    install_path: String,
) -> CmdResult<String> {
    let _resources = super::resource_storage::operation_guard()?;
    let url = required_string(&cover_url, "coverUrl")?;
    let _ = (game_id, install_path); // Retain the existing IPC argument contract.
    let path = cache_cover(&url, &super::covers::directory(&app)?).await?;
    crate::allow_asset_file(&app, &path);
    Ok(path)
}

/// Browser previews for the protected 2DFan CDN use the same download path as imports.
#[tauri::command]
pub async fn metadata_cover_preview(cover_url: String) -> CmdResult<tauri::ipc::Response> {
    if !metadata::protected_cover(&cover_url) { return Err(CmdError("不支持此封面预览地址".into())); }
    Ok(tauri::ipc::Response::new(metadata::download_cover(&cover_url).await?))
}

/// Search result: merged candidates plus per-provider failures.
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetadataSearchResult {
    pub candidates: Vec<MetadataCandidate>,
    pub errors: Vec<ProviderError>,
    /// Only confident matches, default source first, for automatic imports.
    pub automatic_candidates: Vec<MetadataCandidate>,
}

/// One provider that failed during a search.
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderError {
    pub provider: Provider,
    pub message: String,
}

/// Outcome of applying metadata.
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppliedMetadata {
    pub game_id: i64,
    pub fields_applied: usize,
    pub tags_added: usize,
}

/// What auto-fetch did for one game.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum AutofetchStatus {
    /// A confident match was found and its fields were written.
    Applied,
    /// A match was found but not confidently, so nothing was written. The
    /// candidate is reported so the UI can offer it for confirmation.
    NeedsReview,
    /// Nothing matched this title.
    NoMatch,
    /// The lookup itself failed (network, rate limit, upstream error).
    Failed,
}

/// Result for one game in an auto-fetch batch.
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutofetchOutcome {
    pub game_id: i64,
    /// The game's title at the time of the lookup, for display.
    pub title: String,
    pub status: AutofetchStatus,
    pub provider: Option<Provider>,
    pub external_id: Option<String>,
    /// The matched work's title, useful even when nothing was written.
    pub matched_title: Option<String>,
    /// `exact` or `strong` when a match was accepted; `weak` for review.
    pub confidence: Option<String>,
    /// How many columns were written (0 unless `Applied`).
    pub fields_applied: usize,
    pub tags_added: usize,
    /// Local path of the cached cover, when one was downloaded.
    pub cover_path: Option<String>,
    /// Failure reason, present only for `Failed`.
    pub message: Option<String>,
}

/// Summary of an auto-fetch batch.
#[derive(Debug, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutofetchSummary {
    pub outcomes: Vec<AutofetchOutcome>,
    pub applied: usize,
    pub needs_review: usize,
    pub no_match: usize,
    pub failed: usize,
}

impl AutofetchSummary {
    fn push(&mut self, outcome: AutofetchOutcome) {
        match outcome.status {
            AutofetchStatus::Applied => self.applied += 1,
            AutofetchStatus::NeedsReview => self.needs_review += 1,
            AutofetchStatus::NoMatch => self.no_match += 1,
            AutofetchStatus::Failed => self.failed += 1,
        }
        self.outcomes.push(outcome);
    }
}

/// Payload of the `metadata-autofetch-progress` event.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutofetchProgress {
    pub game_id: i64,
    pub title: String,
    /// 1-based position in the batch.
    pub index: usize,
    pub total: usize,
    pub status: AutofetchStatus,
}

/// `metadata_autofetch` — look up and apply metadata for a batch of games.
///
/// This is what runs immediately after an import, so the user does not have to
/// search each game by hand.
///
/// ## Why "found something" is not enough to write it
///
/// A wrong match is worse than no match: it silently replaces the correct title
/// with an unrelated work's. So a candidate is only written when
/// [`crate::metadata::matching::Match::is_confident`] — an exact or prefix match
/// on the normalised title. A weaker match is reported as
/// [`AutofetchStatus::NeedsReview`] with its candidate, and the user decides.
///
/// ## Progress
///
/// One `metadata-autofetch-progress` event is emitted per game so the UI can
/// show movement during a batch that may take a minute. Games are processed
/// sequentially, spaced by `delay_ms`, to respect upstream rate limits.
#[tauri::command]
pub async fn metadata_autofetch(
    app: AppHandle,
    game_ids: Vec<i64>,
    sources: Vec<String>,
    apply: Option<bool>,
    delay_ms: Option<u64>,
) -> CmdResult<AutofetchSummary> {
    autofetch_impl(app, game_ids, sources, apply, delay_ms).await
}

/// Shared by manual matching and automatic metadata imports.
async fn cache_cover(url: &str, directory: &std::path::Path) -> CmdResult<String> {
    super::covers::retain(directory, url).await
}

#[cfg(test)]
mod tests;
