use super::*;

// Keep eligible results from other sources when retrying one provider.
pub(super) fn append_search_context(candidates: &mut Vec<MetadataCandidate>, context: Vec<MetadataCandidate>, enabled: &[Sources], wanted: &[Sources]) {
    for candidate in context.into_iter().take(120) {
        if enabled.iter().any(|source| source.provider() == candidate.provider)
            && !wanted.iter().any(|source| source.provider() == candidate.provider)
            && !candidates.iter().any(|existing| existing.provider == candidate.provider && existing.external_id == candidate.external_id) {
            candidates.push(candidate);
        }
    }
    metadata::matching::enrich_twodfan_aliases(candidates);
}

pub(super) async fn reconcile_search(
    app: AppHandle,
    query: String,
    sources: Vec<String>,
    candidates: Vec<MetadataCandidate>,
) -> CmdResult<MetadataSearchResult> {
    let query = required_string(&query, "query")?;
    let db = pool(&app).await?;
    let enabled = enabled_sources(&db).await?;
    let wanted = requested_sources(&sources, &enabled)?;
    let preferred = source_preference(&db).await?;
    let mut candidates: Vec<_> = candidates.into_iter().filter(|candidate|
        wanted.iter().any(|source| source.provider() == candidate.provider)).take(120).collect();
    metadata::matching::enrich_twodfan_aliases(&mut candidates);
    Ok(search_result(&query, candidates, vec![], preferred))
}
