//! Patch finder, safe transactional installer, delta patcher, and uninstaller.

pub mod delta;
pub mod download;
pub mod engine;
pub mod model;
pub mod path_guard;
pub mod sources;
pub mod staging;
pub mod store;

use tauri::{AppHandle, State};

use crate::commands::error::CmdResult;
use crate::commands::games::pool;

use download::DownloadRegistry;
use model::{
    CustomPatchSource, InstalledPatch, PatchApplyRequest, PatchApplyResult, PatchDownloadResult,
    PatchFileRecord, PatchInspectRequest, PatchInspectResult, PatchInstallerRunRequest,
    PatchInstallerRunResult, PatchSearchResult, PatchSettings, PatchToggleResult,
    PatchUninstallRequest, PatchUninstallResult,
};

#[derive(Default)]
pub struct PatchJobState {
    pub downloads: DownloadRegistry,
}

#[tauri::command]
pub async fn patch_list(app: AppHandle, game_id: i64) -> CmdResult<Vec<InstalledPatch>> {
    let db = pool(&app).await?;
    store::list_patches(&db, game_id).await
}

#[tauri::command]
pub async fn patch_files_list(app: AppHandle, patch_id: String) -> CmdResult<Vec<PatchFileRecord>> {
    let db = pool(&app).await?;
    let rows = store::get_patch_files(&db, &patch_id).await?;
    Ok(rows.into_iter().map(PatchFileRecord::from).collect())
}

#[tauri::command]
pub async fn patch_inspect(
    app: AppHandle,
    request: PatchInspectRequest,
) -> CmdResult<PatchInspectResult> {
    let db = pool(&app).await?;
    staging::inspect_patch(&app, &db, request).await
}

#[tauri::command]
pub fn patch_staging_discard(app: AppHandle, staging_id: String) -> CmdResult<()> {
    staging::discard_staging(&app, &staging_id)
}

#[tauri::command]
pub async fn patch_apply(
    app: AppHandle,
    request: PatchApplyRequest,
) -> CmdResult<PatchApplyResult> {
    let db = pool(&app).await?;
    engine::apply_patch(&app, &db, request).await
}

#[tauri::command]
pub async fn patch_run_installer(
    app: AppHandle,
    request: PatchInstallerRunRequest,
) -> CmdResult<PatchInstallerRunResult> {
    let db = pool(&app).await?;
    engine::run_installer_patch(&app, &db, request).await
}

#[tauri::command]
pub async fn patch_toggle(
    app: AppHandle,
    patch_id: String,
    enable: bool,
) -> CmdResult<PatchToggleResult> {
    let db = pool(&app).await?;
    engine::toggle_patch(&app, &db, &patch_id, enable).await
}

#[tauri::command]
pub async fn patch_uninstall(
    app: AppHandle,
    request: PatchUninstallRequest,
) -> CmdResult<PatchUninstallResult> {
    let db = pool(&app).await?;
    engine::uninstall_patch(&app, &db, request).await
}

#[tauri::command]
pub async fn patch_search(
    app: AppHandle,
    game_id: i64,
    force_refresh: bool,
    keyword: Option<String>,
) -> CmdResult<PatchSearchResult> {
    let db = pool(&app).await?;
    sources::search_all_sources(&app, &db, game_id, force_refresh, keyword).await
}

#[tauri::command]
pub async fn patch_download(
    app: AppHandle,
    state: State<'_, PatchJobState>,
    download_id: String,
    url: String,
    expected_sha256: Option<String>,
    filename: Option<String>,
) -> CmdResult<PatchDownloadResult> {
    download::download_patch(
        &app,
        &state.downloads,
        download_id,
        url,
        expected_sha256,
        filename,
    )
    .await
}

#[tauri::command]
pub fn patch_download_cancel(state: State<'_, PatchJobState>, download_id: String) -> CmdResult<bool> {
    Ok(state.downloads.cancel(&download_id))
}

#[tauri::command]
pub async fn patch_custom_sources_get(app: AppHandle) -> CmdResult<Vec<CustomPatchSource>> {
    let db = pool(&app).await?;
    store::custom_sources_get(&db).await
}

#[tauri::command]
pub async fn patch_custom_sources_save(
    app: AppHandle,
    sources: Vec<CustomPatchSource>,
) -> CmdResult<()> {
    let db = pool(&app).await?;
    store::custom_sources_save(&db, &sources).await
}

#[tauri::command]
pub async fn patch_settings_get(app: AppHandle) -> CmdResult<PatchSettings> {
    let db = pool(&app).await?;
    store::patch_settings_get(&db).await
}

#[tauri::command]
pub async fn patch_settings_save(
    app: AppHandle,
    xdelta3_path: Option<String>,
) -> CmdResult<PatchSettings> {
    let db = pool(&app).await?;
    store::patch_settings_save(&db, xdelta3_path).await
}
