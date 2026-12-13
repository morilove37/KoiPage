use super::*;

/// Resolve one provider id into merged metadata, enriching from NextMoe.
///
/// Shared by the manual lookup and auto-fetch so a title fetched automatically
/// also benefits from the Chinese title and ratings NextMoe may know about.
pub(super) async fn resolve_detail(
    provider: Sources,
    external_id: &str,
    nextmoe_key: Option<&str>,
    enabled: &[Sources],
) -> CmdResult<MetadataDetail> {
    resolve_detail_with_choices(provider, external_id, nextmoe_key, enabled, false).await
}

pub(crate) async fn resolve_detail_with_choices(
    provider: Sources, external_id: &str, nextmoe_key: Option<&str>, enabled: &[Sources], collect_choices: bool,
) -> CmdResult<MetadataDetail> {
    let primary = match provider {
        Sources::Nextmoe => nextmoe::detail(external_id, nextmoe_key).await?,
        Sources::Vndb => vndb::detail(external_id).await?,
        Sources::Bangumi => bangumi::detail(external_id).await?,
        Sources::TwoDfan => twodfan::detail(external_id).await?,
        Sources::Dlsite => metadata::dlsite::detail(external_id).await?,
        Sources::Getchu => metadata::getchu::detail(external_id).await?,
    };

    // Failure is expected (NextMoe may not know the work) and must not break
    // the lookup.
    let mut detail = primary;
    merge::remember_description(&mut detail);
    let nextmoe_ref_attempted = enabled.contains(&Sources::Nextmoe) && matches!(provider, Sources::Vndb | Sources::Bangumi);
    if nextmoe_ref_attempted {
        let source_name = match provider {
            Sources::Vndb => "vndb",
            Sources::Bangumi => "bangumi",
            Sources::Nextmoe => unreachable!(),
            Sources::TwoDfan => unreachable!(),
            Sources::Dlsite => unreachable!(),
            Sources::Getchu => unreachable!(),
        };
        let reference = format!("{source_name}:{external_id}");
        if let Ok(Some(extra)) = nextmoe::detail_by_ref(&reference, nextmoe_key).await {
            merge::merge_into(&mut detail, extra);
        }
    }
    if collect_choices {
        let (nextmoe, vndb, bangumi, twodfan) = tokio::join!(
            supplementary_description(&detail, Sources::Nextmoe, enabled, nextmoe_key, nextmoe_ref_attempted),
            supplementary_description(&detail, Sources::Vndb, enabled, nextmoe_key, false),
            supplementary_description(&detail, Sources::Bangumi, enabled, nextmoe_key, false),
            supplementary_description(&detail, Sources::TwoDfan, enabled, nextmoe_key, false),
        );
        for extra in [nextmoe, vndb, bangumi, twodfan].into_iter().flatten() {
            metadata::description::merge_verified_supplement(&mut detail, &extra);
        }
    } else {
        for source in [Sources::Bangumi, Sources::TwoDfan] {
            if !needs_supplement(&detail, provider, source, enabled) { continue; }
            // Supplementary providers must not make a successful VNDB lookup
            // wait indefinitely. Each gets at most six seconds including search.
            let result = tokio::time::timeout(std::time::Duration::from_secs(6),
                metadata::description::fetch_description(&detail, source.provider(), nextmoe_key)).await;
            match result {
                Ok(Ok(Some(extra))) => { metadata::description::merge_verified_supplement(&mut detail, &extra); }
                Ok(Err(error)) => crate::app_warn!("[metadata] {} 简介补充失败：{}", source.provider().as_str(), error.0),
                Err(_) => crate::app_warn!("[metadata] {} 简介补充超时，保留已有资料", source.provider().as_str()),
                Ok(Ok(None)) => {}
            }
        }
    }
    Ok(detail)
}

pub(super) fn needs_supplement(detail: &MetadataDetail, primary: Sources, source: Sources, enabled: &[Sources]) -> bool {
    let needs_intro = primary == Sources::Vndb && !merge::has_chinese_description(detail);
    let needs_binding = source == Sources::Bangumi && detail.bangumi_id.as_deref().is_none_or(|id| id.trim().is_empty());
    enabled.contains(&source) && source != primary && (needs_intro || needs_binding)
}

pub(super) async fn supplementary_description(
    detail: &MetadataDetail, source: Sources, enabled: &[Sources], nextmoe_key: Option<&str>, already_requested: bool,
) -> Option<MetadataDetail> {
    if already_requested || !enabled.contains(&source) || detail.provider == Some(source.provider()) { return None; }
    match tokio::time::timeout(std::time::Duration::from_secs(6),
        metadata::description::fetch_description(detail, source.provider(), nextmoe_key)).await {
        Ok(Ok(found)) => found,
        Ok(Err(error)) => { crate::app_warn!("[metadata] {} 简介选项读取失败：{}", source.provider().as_str(), error.0); None }
        Err(_) => { crate::app_warn!("[metadata] {} 简介选项读取超时", source.provider().as_str()); None }
    }
}
