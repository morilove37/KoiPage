// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/

mod ai;
mod bangumi_sync;
pub mod birthdays;
pub mod commands;
pub mod extract;
pub mod file_ops;
mod friends;
pub mod instance;
pub mod launcher;
pub mod logging;
pub mod metadata;
pub mod net;
pub mod patches;
mod rating;
pub mod scanner;

use commands::DB_URL;

/// Grant read access to one locally stored cover image.
pub fn allow_asset_file(app: &tauri::AppHandle, path: &str) {
    use tauri::Manager;

    let file = std::path::Path::new(path);
    if !file.is_file() {
        return;
    }
    if let Err(error) = app.asset_protocol_scope().allow_file(file) {
        crate::app_warn!("[asset-scope] could not allow {path}: {error}");
    }
}

/// Create the tray icon that keeps the app reachable after the window is hidden.
///
/// The frontend decides on `CloseRequested` whether to hide or exit; the tray is
/// always available so "缩小至托盘" never strands the window with no way back.
fn setup_tray(app: &tauri::AppHandle) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

    let show = MenuItem::with_id(app, "tray-show", "显示恋页", true, None::<&str>)?;
    let safe_mode = MenuItem::with_id(app, "tray-safe-mode", "切换安全模式（打码）", true, None::<&str>)?;
    let boss_key = MenuItem::with_id(app, "tray-boss-key", "老板键（隐藏 / 恢复）", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "tray-quit", "退出恋页", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &safe_mode, &boss_key, &quit])?;

    let Some(icon) = app.default_window_icon().cloned() else {
        crate::app_warn!("[tray] default window icon is missing; tray icon disabled");
        return Ok(());
    };

    TrayIconBuilder::with_id("koipage-tray")
        .icon(icon)
        .tooltip(if cfg!(debug_assertions) {
            "恋页 KoiPage（开发版）"
        } else {
            "恋页 KoiPage"
        })
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "tray-show" => commands::window::show_main_window(app),
            "tray-safe-mode" => {
                use tauri::Emitter;
                let _ = app.emit("toggle-safe-mode", ());
            }
            "tray-boss-key" => {
                let _ = commands::boss_key::toggle_now(app);
            }
            "tray-quit" => {
                use tauri::Emitter;
                commands::window::show_main_window(app);
                let _ = app.emit("quit-requested", ());
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                commands::window::show_main_window(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut context = tauri::generate_context!();
    #[cfg(debug_assertions)]
    if let Some(main) = context
        .config_mut()
        .app
        .windows
        .iter_mut()
        .find(|window| window.label == "main")
    {
        main.title = "恋页 KoiPage（开发版）· Galgame 管理器".to_string();
    }
    // WebView2's environment override otherwise replaces every window's
    // requested profile, including the separate 2DFan session. Consume it
    // before app-created threads start and apply it only to the main window.
    #[cfg(windows)]
    {
        let inherited = std::env::var_os("WEBVIEW2_USER_DATA_FOLDER");
        if inherited.is_some() {
            unsafe { std::env::remove_var("WEBVIEW2_USER_DATA_FOLDER"); }
        }
        let main_profile = inherited.filter(|value| !value.is_empty()).or_else(||
            std::env::var_os("KOIPAGE_MAIN_WEBVIEW_DATA_DIRECTORY").filter(|value| !value.is_empty()));
        if let Some(path) = main_profile {
            // Preserve the main profile across app.restart without applying a
            // WebView2-wide override to the independent site window.
            unsafe { std::env::set_var("KOIPAGE_MAIN_WEBVIEW_DATA_DIRECTORY", &path); }
            if let Some(main) = context.config_mut().app.windows.iter_mut().find(|window| window.label == "main") {
                main.data_directory = Some(std::path::PathBuf::from(path));
            }
        }
    }
    // A second launch shows a notice and activates the existing window, then
    // exits before another manager, tray icon or database connection is created.
    if instance::acquire() == instance::Role::Duplicate {
        return;
    }
    logging::init();

    tauri::Builder::default()
        .manage(ai::AiState::default())
        .manage(friends::FriendsState::default())
        .manage(bangumi_sync::SyncState::default())
        .manage(commands::metadata_refresh::RefreshJob::default())
        // Guards the startup 2DFan auto-bind sweep against a second run.
        .manage(commands::twodfan_topics::AutobindSweepJob::default())
        .manage(commands::credits::CreditsSweepJob::default())
        .manage(commands::hotkey::HotkeyState::default())
        .manage(commands::boss_key::BossKeyState::default())
        .manage(commands::screenshots::ScreenshotHotkeyState::default())
        .manage(launcher::timing::PlaytimePolicyState::default())
        .manage(patches::PatchJobState::default())
        .manage(commands::downloader::DownloadRegistry::default())
        .plugin(commands::backup::restore_plugin())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .setup(|app| {
            commands::window::remember_app(app.handle().clone());
            metadata::verification::remember_app(app.handle().clone());
            // Open and migrate the database while the window is still being
            // created, then load the saved proxy before the first request can
            // run. The frontend's first settings read would otherwise have to
            // wait for the connection; this overlaps it with startup. Until the
            // proxy is loaded the cache is empty and traffic goes direct, which
            // is the safe default rather than an error.
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                commands::data_storage::warm_up(&handle).await;
                match commands::games::pool(&handle).await {
                    Ok(pool) => {
                        if let Err(error) = net::proxy::reload(&pool).await {
                            app_warn!("[net] saved proxy is unusable: {error}");
                        }
                    }
                    Err(error) => app_warn!("[net] could not read proxy settings: {error}"),
                }
            });
            #[cfg(desktop)]
            app.handle()
                .plugin(tauri_plugin_updater::Builder::new().build())?;
            setup_tray(app.handle())?;
            // From now on a re-launch wakes this window instead of opening a
            // second manager.
            instance::listen_for_activation(app.handle().clone());
            // Once a day, after the window is up: a copy of the database in the
            // app data directory so a damaged file costs one day, not the library.
            commands::auto_backup::spawn_startup(app.handle().clone());
            commands::hotkey::spawn_startup(app.handle().clone());
            commands::boss_key::spawn_startup(app.handle().clone());
            commands::screenshots::spawn_startup(app.handle().clone());
            launcher::timing::spawn_startup(app.handle().clone());
            Ok(())
        })
        // The window must not vanish on its own: the frontend shows the close
        // prompt (缩小至托盘 / 直接关闭) and calls a command back. Programmatic
        // exits (`app.exit`, used by the tray menu and the updater) bypass this.
        .on_window_event(|window, event| {
            use tauri::{Emitter, WindowEvent};
            if window.label() != "main" { return; }
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                if let Err(error) = window.emit("close-requested", ()) {
                    crate::app_warn!("[window] could not emit close-requested: {error}");
                }
            }
        })
        .plugin(
            tauri_plugin_sql::Builder::new()
                // Migrations only run once the database is actually connected,
                // which `preload` does during plugin setup. Without it the
                // frontend's first `Database.load(DB_URL)` would be the
                // trigger, so keep this list in sync with commands::DB_URL.
                .add_migrations(DB_URL, commands::migrations())
                .build(),
        )
        // `launcher` commands call `app.state::<RunningGames>()`, which panics
        // at runtime if the state was never managed.
        .manage(launcher::RunningGames::default())
        .manage(commands::library_health::HealthArchiveUndo::default())
        .invoke_handler(tauri::generate_handler![
            ai::ai_config_get,
            ai::ai_config_save,
            ai::ai_request,
            ai::ai_cancel,
            friends::friends_status,
            friends::friends_activity,
            friends::friends_library_games,
            friends::friends_shareable_games,
            friends::friends_interact_send,
            friends::friends_interact,
            friends::friends_profile,
            friends::friends_sync_library,
            friends::friends_authenticate,
            friends::friends_logout,
            friends::friends_snapshot,
            friends::friends_mailbox,
            friends::friends_action,
            friends::friends_preferences,
            friends::friends_change_password,
            friends::friends_send_email_code,
            friends::friends_bind_email,
            friends::friends_search_users,
            friends::friends_request_user,
            friends::friends_report,
            friends::friends_history,
            friends::friends_history_covers,
            friends::friends_delete_account,
            friends::friends_resume_deletion,
            friends::friends_cover_status,
            friends::friends_verify_cover,
            friends::friends_title_state,
            friends::friends_title_claim,
            friends::friends_title_save,
            friends::friends_submit_feedback,
            logging::logs_info,
            logging::logs_write,
            logging::logs_export,
            logging::logs_open_directory,
            // games
            commands::games::games_list,
            commands::games::games_list_page,
            commands::library_batch::games_batch_update,
            commands::launch_profiles::launch_profile_get,
            commands::launch_profiles::launch_profile_save,
            commands::launch_presets::launch_presets_get,
            commands::launch_presets::launch_presets_save,
            commands::launch_presets::launch_preset_activate,
        commands::launch_preflight::launch_preflight,
        commands::hotkey::hotkey_get,
        commands::hotkey::hotkey_set,
        commands::screenshots::screenshot_hotkey_get,
        commands::screenshots::screenshot_hotkey_set,
        commands::screenshots::screenshots_list,
        commands::screenshots::screenshots_recent,
        commands::screenshots::screenshot_capture_now,
        commands::screenshots::screenshot_import,
        commands::screenshots::screenshot_update,
        commands::screenshots::screenshot_delete,
        commands::screenshots::screenshot_set_as_cover,
            commands::relocation::game_paths_check,
            commands::relocation::game_open_install_directory,
            commands::relocation::game_paths_preview,
            commands::relocation::game_paths_apply,
            commands::games::game_get,
            commands::games::game_create,
            commands::games::game_update,
            commands::games::game_delete,
            commands::games::games_delete,
            commands::games::archived_game_ids,
            commands::games::games_search_note_ids,
            commands::games::game_tab_counts,
            commands::games::games_tags_get,
            commands::games::games_stats,
            commands::library_order::library_order_set,
            commands::library_order::library_order_reset,
            commands::route_progress::route_progress_list,
            commands::route_progress::route_progress_save,
            commands::route_progress::route_progress_delete,
            commands::route_progress::route_progress_order,
            commands::route_progress::route_progress_summary,
            commands::maintenance::diagnostics_export,
            commands::maintenance::db_maintain,
            commands::auto_backup::auto_backup_settings_get,
            commands::auto_backup::auto_backup_settings_set,
            commands::auto_backup::auto_backup_list,
            commands::auto_backup::auto_backup_run,
            commands::auto_backup::auto_backup_delete,
            commands::covers::cover_cache_stats,
            commands::covers::cover_cache_clean,
            commands::covers::cover_cache_rebuild,
            commands::save_backups::save_backup_diff,
            commands::save_backups::save_backup_files,
            commands::media_progress::media_progress_get,
            commands::media_progress::media_progress_save,
            commands::media_progress::media_progress_clear,
            commands::media_progress::media_progress_list,
            commands::insights::library_streak,
            commands::insights::library_calendar,
            commands::insights::library_recap,
            commands::insights::library_groups,
            commands::insights::library_overlap,
            commands::insights::play_goal_set,
            // backlog
            commands::backlog::backlog_list,
            commands::backlog::backlog_add,
            commands::backlog::backlog_remove,
            commands::backlog::backlog_move,
            commands::backlog::backlog_clear,
            // tags
            commands::tags::tags_list,
            commands::tags::tag_create,
            commands::tags::tag_update,
            commands::tags::tag_delete,
            commands::tags::game_set_tags,
            commands::library_order::tag_aliases_list,
            commands::library_order::tag_alias_add,
            commands::library_order::tag_alias_delete,
            commands::library_order::tag_merge,
            // play sessions
            commands::play_sessions::play_session_start,
            commands::play_sessions::play_session_end,
            commands::play_sessions::play_sessions_list,
            // settings
            commands::settings::settings_get,
            commands::settings::settings_set,
            commands::settings::settings_get_all,
            commands::settings::settings_delete,
            // outbound proxy
            commands::network::network_proxy_get,
            commands::network::network_proxy_save,
            commands::network::network_proxy_test,
            commands::resource_storage::resource_storage_info,
            commands::game_media::game_media_list,
            commands::game_media::game_media_pick,
            commands::game_media::game_media_import,
            commands::game_media::game_media_scan_local,
            commands::game_media::game_media_remove,
            commands::game_media::game_media_relink,
            commands::game_media::game_media_resolve,
            commands::game_media::game_media_open,
            commands::game_media::game_media_lyrics,
            commands::game_media::game_media_add_candidate,
            commands::game_media::game_media_add_pv_link,
            commands::game_media_search::game_media_search,
            commands::data_storage::initialize_database,
            commands::resource_storage::resource_storage_restart,
            commands::resource_storage::resource_storage_change,
            bangumi_sync::bangumi_sync_status,
            bangumi_sync::bangumi_sync_connect,
            bangumi_sync::bangumi_sync_disconnect,
            bangumi_sync::bangumi_sync_configure,
            bangumi_sync::bangumi_sync_run,
            bangumi_sync::bangumi_sync_items,
            bangumi_sync::bangumi_sync_profile_get,
            bangumi_sync::bangumi_sync_profile_save,
            bangumi_sync::bangumi_sync_pause,
            bangumi_sync::bangumi_sync_resolve,
            commands::collection_import::collection_import_bangumi_preview,
            commands::collection_import::collection_import_vndb_preview,
            commands::collection_import::collection_import_apply,
            commands::installation::game_archive_set,
            commands::downloader::download_file,
            commands::downloader::download_cancel,
            commands::save_backups::save_backup_settings_get,
            commands::save_backups::save_backup_settings_set,
            commands::save_backups::save_backup_create,
            commands::save_backups::save_backup_list,
            commands::save_backups::save_backup_restore,
            commands::save_backups::save_backup_delete,
            commands::save_backups::save_backup_directory,
            commands::save_detect::save_path_detect,
            commands::updater::ensure_update_ready,
            commands::share::share_cover_read,
            commands::share::share_image_save,
            commands::share::share_images_upload,
            // custom backdrop (液态玻璃 theme wallpaper)
            commands::settings::background_asset_grant,
            // scan roots
            commands::scan_roots::scan_roots_list,
            commands::scan_roots::scan_root_create,
            commands::scan_roots::scan_root_update,
            commands::scan_roots::scan_root_delete,
            commands::scan_roots::sync_asset_scope,
            // external metadata (NextMoe / VNDB / Bangumi)
            commands::metadata::metadata_search,
            metadata::verification::twodfan_verification_open,
            metadata::verification::twodfan_verification_sync,
            commands::metadata::metadata_search_stream,
            commands::metadata::metadata_search_reconcile,
            commands::metadata::metadata_detail,
            commands::metadata::metadata_detail_by_ids,
            commands::credits::game_credits_get,
            commands::credits::game_credits_sync,
            commands::credits::credits_sync_sweep,
            commands::credits::credits_sync_status,
            commands::credits::credits_catalog_list,
            commands::credits::credits_games_by_person,
            commands::metadata::metadata_apply,
            commands::metadata::metadata_cover_cache,
            commands::metadata::metadata_cover_preview,
            commands::covers::game_cover_import,
            commands::society_logos::society_logo_get,
            commands::society_logos::society_logo_set,
            commands::covers::covers_migrate,
            commands::library_health::library_health_check,
            commands::library_health::library_health_undo,
            commands::library_dedupe::library_duplicates_find,
            commands::library_dedupe::library_games_merge,
            commands::metadata::metadata_autofetch,
            // 2DFan guides and VNDB related works
            commands::twodfan_topics::twodfan_autobind,
            commands::twodfan_topics::twodfan_autobind_sweep,
            commands::twodfan_topics::twodfan_topics_list,
            commands::twodfan_topics::twodfan_topic_read,
            commands::twodfan_topics::metadata_relations,
            commands::metadata_refresh::metadata_refresh_status,
            commands::metadata_refresh::metadata_refresh_start,
            commands::metadata_refresh::metadata_refresh_cancel,
            // cached library character birthdays
            birthdays::birthdays_list,
            birthdays::birthdays_update,
            birthdays::birthdays_sync_start,
            birthdays::birthdays_sync_cancel,
            birthdays::birthdays_export,
            birthdays::birthdays_import,
            // scanner (scan-import)
            scanner::scan_directory,
            scanner::scan_ignored_executables,
            scanner::scan_set_executable_ignored,
            // scanner (manual exe import)
            scanner::inspect_exe_file,
            // archive extraction (archive-import)
            extract::archive_group,
            extract::archive_extract,
            // launcher (launch-settings)
            launcher::launch_game,
            launcher::locale::locale_tool_status,
            launcher::magpie::magpie_status,
            launcher::magpie::magpie_launch,
            launcher::magpie::magpie_quit,
            launcher::luna::luna_status,
            launcher::luna::luna_launch,
            launcher::luna::luna_quit,
            launcher::magpie::magpie_scaling_config,
            launcher::magpie::magpie_scaling_set,
            launcher::magpie::magpie_scaling_reset,
            launcher::game_running,
            launcher::stop_game,
            launcher::timing::playtime_policy_get,
            launcher::timing::playtime_policy_set,
            commands::boss_key::boss_key_get,
            commands::boss_key::boss_key_set,
            commands::boss_key::boss_key_toggle,
            commands::overlay::overlay_open,
            commands::overlay::overlay_close,
            commands::overlay::overlay_set_opacity,
            commands::overlay::overlay_set_always_on_top,
            commands::disk_usage::game_disk_usage_cached,
            commands::disk_usage::game_disk_usage_scan,
            commands::disk_usage::game_archive_cleanup,
            commands::window::app_set_window_title,
            launcher::export_games,
            launcher::import_games,
            launcher::backup_database,
            commands::webdav::webdav_config_get,
            commands::webdav::webdav_config_save,
            commands::webdav::webdav_test_connection,
            commands::webdav::webdav_sync_library_backup,
            commands::webdav::webdav_sync_game_saves,
            commands::backup::backup_create,
            commands::backup::backup_estimate,
            commands::backup::backup_preview,
            commands::backup::backup_restore_prepare,
            commands::backup::backup_restore_notice,
            launcher::sessions::recover_play_sessions,
            launcher::sessions::settle_orphan_session,
            launcher::sessions::play_session_save,
            launcher::sessions::play_session_delete,
            launcher::sessions::prepare_manager_exit,
            // window / tray lifecycle
            commands::window::app_show_window,
            commands::window::app_hide_to_tray,
            commands::window::app_quit,
            commands::window::manager_running_count,
            commands::window::app_set_fullscreen,
            // patches
            patches::patch_list,
            patches::patch_files_list,
            patches::patch_inspect,
            patches::patch_staging_discard,
            patches::patch_apply,
            patches::patch_run_installer,
            patches::patch_toggle,
            patches::patch_uninstall,
            patches::patch_search,
            patches::patch_download,
            patches::patch_download_cancel,
            patches::patch_custom_sources_get,
            patches::patch_custom_sources_save,
            patches::patch_settings_get,
            patches::patch_settings_save,
        ])
        .run(context)
        .unwrap_or_else(|error| {
            eprintln!("error while running tauri application: {error}");
            std::process::exit(1);
        });
}
