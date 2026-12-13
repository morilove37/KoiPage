use super::*;

/// Confidence as a wire string.
fn confidence_label(strength: crate::metadata::matching::Match) -> Option<String> {
    use crate::metadata::matching::Match;
    match strength {
        Match::Exact => Some("exact".to_string()),
        Match::Strong => Some("strong".to_string()),
        Match::Weak => Some("weak".to_string()),
        Match::None => None,
    }
}

/// Delay between games, to stay inside the upstream rate limits.
///
/// Anonymous NextMoe allows 30 requests/minute and VNDB 200 per 5 minutes, and
/// each game costs one search per enabled source. A pause keeps a bulk import of
/// a few dozen games from tripping the limits; a throttled source still reports
/// per-game rather than aborting the batch.
const DEFAULT_AUTOFETCH_DELAY_MS: u64 = 700;


/// Emit one progress event, ignoring a failure to deliver it.
fn emit_progress(app: &AppHandle, outcome: &AutofetchOutcome, index: usize, total: usize) {
    use tauri::Emitter;
    let payload = AutofetchProgress {
        game_id: outcome.game_id,
        title: outcome.title.clone(),
        index,
        total,
        status: outcome.status,
    };
    if let Err(error) = app.emit("metadata-autofetch-progress", payload) {
        // The UI missing a progress tick must not abort the batch.
        crate::app_warn!("[autofetch] could not emit progress: {error}");
    }
}

/// Sleep between upstream calls, unless the delay is zero.
async fn sleep_between(delay_ms: u64) {
    if delay_ms > 0 {
        tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
    }
}

/// Fetch a detail record from the provider the candidate came from.
///
/// Uses the same enrichment path as the manual lookup, so auto-fetch also picks
/// up NextMoe's Chinese title when available.
async fn fetch_detail(
    provider: Provider,
    external_id: &str,
    nextmoe_key: Option<&str>,
    enabled: &[Sources],
) -> CmdResult<MetadataDetail> {
    let sources = match provider {
        Provider::Nextmoe => Sources::Nextmoe,
        Provider::Vndb => Sources::Vndb,
        Provider::Bangumi => Sources::Bangumi,
        Provider::TwoDfan => Sources::TwoDfan,
        Provider::Dlsite => Sources::Dlsite,
        Provider::Getchu => Sources::Getchu,
    };
    resolve_detail(sources, external_id, nextmoe_key, enabled).await
}


pub(super) async fn autofetch_impl(
    app: AppHandle,
    game_ids: Vec<i64>,
    sources: Vec<String>,
    apply: Option<bool>,
    delay_ms: Option<u64>,
) -> CmdResult<AutofetchSummary> {
    let _resources = crate::commands::resource_storage::operation_guard()?;
    if game_ids.is_empty() {
        return Ok(AutofetchSummary::default());
    }
    let apply = apply.unwrap_or(true);
    let delay = delay_ms.unwrap_or(DEFAULT_AUTOFETCH_DELAY_MS).min(10_000);

    let pool = pool(&app).await?;
    let enabled = enabled_sources(&pool).await?;
    let wanted = requested_sources(&sources, &enabled)?;
    let key = settings_get_impl(&pool, NEXTMOE_KEY).await.ok().flatten();
    let key_ref = key.as_deref();

    let fields: Vec<String> = AUTOFETCH_FIELDS.iter().map(|f| f.to_string()).collect();
    // Read once per batch: the preference decides which language becomes the
    // stored game name (Chinese by default, so autofetch stops writing English).
    let preference = title_preference(&pool).await;
    let preferred = source_preference(&pool).await?;
    let total = game_ids.len();
    let mut summary = AutofetchSummary::default();

    for (position, game_id) in game_ids.iter().enumerate() {
        // Re-read each time so a title edited mid-batch is respected.
        let row: Option<(String, String)> =
            sqlx::query_as("SELECT title, install_path FROM games WHERE id = ?")
                .bind(game_id)
                .fetch_optional(&pool)
                .await?;

        let Some((title, _install_path)) = row else {
            summary.push(AutofetchOutcome {
                game_id: *game_id,
                title: String::new(),
                status: AutofetchStatus::Failed,
                provider: None,
                external_id: None,
                matched_title: None,
                confidence: None,
                fields_applied: 0,
                tags_added: 0,
                cover_path: None,
                message: Some(format!("游戏 {game_id} 不存在")),
            });
            continue;
        };

        let mut outcome = AutofetchOutcome {
            game_id: *game_id,
            title: title.clone(),
            status: AutofetchStatus::NoMatch,
            provider: None,
            external_id: None,
            matched_title: None,
            confidence: None,
            fields_applied: 0,
            tags_added: 0,
            cover_path: None,
            message: None,
        };

        let (candidates, errors) = search_all(&title, &wanted, 8, key_ref).await;
        // Every source failing is a lookup failure, not a "no match".
        if candidates.is_empty() && !errors.is_empty() {
            outcome.status = AutofetchStatus::Failed;
            outcome.message = Some(
                errors
                    .iter()
                    .map(|e| format!("{}: {}", e.provider.as_str(), e.message))
                    .collect::<Vec<_>>()
                    .join("；"),
            );
            emit_progress(&app, &outcome, position + 1, total);
            summary.push(outcome);
            sleep_between(delay).await;
            continue;
        }

        let ranked = metadata::matching::ranked_candidates(&title, &candidates, preferred);
        let best = ranked.first().copied().or_else(|| metadata::matching::best_match(&title, &candidates));
        match best {
            None => {
                outcome.status = AutofetchStatus::NoMatch;
            }
            Some((candidate, strength)) => {
                outcome.provider = Some(candidate.provider);
                outcome.external_id = Some(candidate.external_id.clone());
                outcome.matched_title = Some(candidate.title.clone());
                outcome.confidence = confidence_label(strength);

                if !strength.is_confident() {
                    // Deliberately write nothing: confirm with the user first.
                    outcome.status = AutofetchStatus::NeedsReview;
                } else if !apply {
                    // Caller asked for a dry run.
                    outcome.status = AutofetchStatus::NeedsReview;
                } else {
                    let mut resolved = None;
                    let mut failures = Vec::new();
                    for (alternative, confidence) in &ranked {
                        match fetch_detail(alternative.provider, &alternative.external_id, key_ref, &enabled).await {
                            Ok(detail) => {
                                outcome.provider = Some(alternative.provider);
                                outcome.external_id = Some(alternative.external_id.clone());
                                outcome.matched_title = Some(alternative.title.clone());
                                outcome.confidence = confidence_label(*confidence);
                                resolved = Some(detail);
                                break;
                            }
                            Err(error) => failures.push(format!("{}：{}", alternative.provider.as_str(), error.0)),
                        }
                    }
                    let resolved = resolved.ok_or_else(|| CmdError(failures.join("；")));
                    match resolved {
                        Err(error) => {
                            outcome.status = AutofetchStatus::Failed;
                            outcome.message = Some(error.0);
                        }
                        Ok(detail) => {
                            match apply_missing_detail(&pool, *game_id, &detail, &fields, preference).await {
                                Err(error) => {
                                    outcome.status = AutofetchStatus::Failed;
                                    outcome.message = Some(error.0);
                                }
                                Ok(applied) => {
                                    outcome.status = AutofetchStatus::Applied;
                                    outcome.fields_applied = applied.fields_applied;
                                    outcome.tags_added = applied.tags_added;
                                    if detail.bangumi_id.is_some() { crate::bangumi_sync::mark_dirty(&app); }
                                }
                            }
                            // Cover is best-effort: a missing image must not
                            // downgrade a successful metadata write.
                            let has_cover: bool = sqlx::query_scalar("SELECT cover_path IS NOT NULL AND TRIM(cover_path) <> '' FROM games WHERE id=?")
                                .bind(game_id).fetch_one(&pool).await?;
                            if let Some(url) = detail.cover_url.as_deref().filter(|_| !has_cover) {
                                let cached = match crate::commands::covers::directory(&app) {
                                    Ok(directory) => cache_cover(url, &directory).await,
                                    Err(error) => Err(error),
                                };
                                match cached {
                                    Ok(path) => {
                                        if let Err(error) = sqlx::query(
                                            "UPDATE games SET cover_path = ? WHERE id = ? AND (cover_path IS NULL OR TRIM(cover_path) = '')",
                                        )
                                        .bind(&path)
                                        .bind(game_id)
                                        .execute(&pool)
                                        .await
                                        {
                                            crate::app_warn!("[autofetch] cover_path update failed: {error}");
                                        } else {
                                            crate::allow_asset_file(&app, &path);
                                            outcome.cover_path = Some(path);
                                        }
                                    }
                                    Err(error) => {
                                        crate::app_warn!("[autofetch] cover cache failed: {}", error.0);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        emit_progress(&app, &outcome, position + 1, total);
        summary.push(outcome);
        // Space the requests out; skip the wait after the final game.
        if position + 1 < total {
            sleep_between(delay).await;
        }
    }

    if summary.applied > 0 {
        crate::commands::credits::trigger_background_sweep(&app);
    }

    Ok(summary)
}
