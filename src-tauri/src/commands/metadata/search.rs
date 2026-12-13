use super::*;

/// Fan a search out across `wanted` providers and collect whatever comes back.
///
/// Split out from the command so it can be exercised against the live APIs
/// without a Tauri `AppHandle`. The command itself is a thin shell around this;
/// the interesting behaviour (concurrency, per-provider error isolation) lives
/// here.
///
/// A provider that fails — network trouble, VNDB's 200-request/5-minute limit,
/// an occasional Bangumi 5xx — contributes an entry to the returned error list
/// rather than failing the whole search. Losing every result because one source
/// is throttled would be a poor trade, and the UI surfaces the errors so the
/// user can tell "no match" apart from "that source is down".
pub async fn search_all(
    query: &str,
    wanted: &[Sources],
    limit: u32,
    nextmoe_key: Option<&str>,
) -> (Vec<MetadataCandidate>, Vec<ProviderError>) {
    search_all_with_progress(query, wanted, limit, nextmoe_key, |_| {}).await
}

async fn search_all_with_progress<F: Fn(MetadataSourceProgress) + Sync>(
    query: &str,
    wanted: &[Sources],
    limit: u32,
    nextmoe_key: Option<&str>,
    on_progress: F,
) -> (Vec<MetadataCandidate>, Vec<ProviderError>) {
    // Report each completion independently; only the final aggregate waits for all.
    let timeout = std::time::Duration::from_secs(30);
    let nextmoe_fut = async {
        if wanted.contains(&Sources::Nextmoe) {
            Some(report(Provider::Nextmoe, nextmoe::search(query, limit, nextmoe_key), &on_progress, timeout).await)
        } else {
            None
        }
    };
    let vndb_fut = async {
        if wanted.contains(&Sources::Vndb) {
            Some(report(Provider::Vndb, vndb::search(query, limit), &on_progress, timeout).await)
        } else {
            None
        }
    };
    let bangumi_fut = async {
        if wanted.contains(&Sources::Bangumi) {
            Some(report(Provider::Bangumi, bangumi::search(query, limit), &on_progress, timeout).await)
        } else {
            None
        }
    };

    let twodfan_fut = async {
        if wanted.contains(&Sources::TwoDfan) {
            Some(report(Provider::TwoDfan, twodfan::search(query, limit), &on_progress, timeout).await)
        } else { None }
    };
    let dlsite_fut = async {
        if wanted.contains(&Sources::Dlsite) {
            Some(report(Provider::Dlsite, metadata::dlsite::search(query, limit), &on_progress, timeout).await)
        } else { None }
    };
    let getchu_fut = async {
        if wanted.contains(&Sources::Getchu) {
            Some(report(Provider::Getchu, metadata::getchu::search(query, limit), &on_progress, timeout).await)
        } else { None }
    };
    let (n, v, b, d, l, g) = tokio::join!(nextmoe_fut, vndb_fut, bangumi_fut, twodfan_fut, dlsite_fut, getchu_fut);

    let mut candidates: Vec<MetadataCandidate> = Vec::new();
    let mut errors: Vec<ProviderError> = Vec::new();

    for (provider, outcome) in [
        (Provider::Nextmoe, n),
        (Provider::Vndb, v),
        (Provider::Bangumi, b),
        (Provider::TwoDfan, d),
        (Provider::Dlsite, l),
        (Provider::Getchu, g),
    ] {
        match outcome {
            None => {}
            Some(Ok(mut found)) => {
                crate::logging::record("INFO", "metadata", &format!("搜索完成 source={} candidates={}", provider.as_str(), found.len()));
                candidates.append(&mut found);
            }
            Some(Err(error)) => {
                crate::logging::record("WARN", "metadata", &format!("搜索失败 source={} error={}", provider.as_str(), error.0));
                errors.push(ProviderError { provider, message: error.0 });
            }
        }
    }

    metadata::matching::enrich_twodfan_aliases(&mut candidates);
    (candidates, errors)
}


pub(super) async fn metadata_search_impl(
    app: &AppHandle,
    query: &str,
    sources: &[String],
    limit: Option<u32>,
    on_source: Option<&tauri::ipc::Channel<MetadataSourceProgress>>,
    context_candidates: Option<Vec<MetadataCandidate>>,
) -> CmdResult<MetadataSearchResult> {
    let query = required_string(query, "query")?;
    let limit = limit.unwrap_or(10).clamp(1, 30);

    let pool = pool(app).await?;
    let enabled = enabled_sources(&pool).await?;
    let wanted = requested_sources(sources, &enabled)?;

    let key = nextmoe_key(app).await;
    let preferred = source_preference(&pool).await?;
    let (mut candidates, errors) = search_all_with_progress(&query, &wanted, limit, key.as_deref(), |progress| {
        // A dismissed dialog no longer needs events; its read-only lookup may finish.
        if let Some(channel) = &on_source { let _ = channel.send(progress); }
    }).await;

    append_search_context(&mut candidates, context_candidates.unwrap_or_default(), &enabled, &wanted);

    Ok(search_result(&query, candidates, errors, preferred))
}
