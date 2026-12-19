use super::*;

/// Called with the launch mutex held. Keep background results available even
/// when the saves tab is closed and its event listeners are not mounted.
async fn automatic_save_backup(app: &AppHandle, game_id: i64,
    reason: crate::commands::save_backups::BackupReason) -> CmdResult<()> {
    let outcome = crate::commands::save_backups::auto_backup(app, game_id, reason).await;
    let (success, message) = match &outcome {
        Ok(Some(_)) => (true, "自动存档备份已完成。".to_string()),
        Ok(None) => return Ok(()),
        Err(error) => (false, error.to_string()),
    };
    let created_at = now_iso8601();
    let status = serde_json::json!({ "createdAt": created_at, "success": success, "message": message });
    if let Ok(db) = pool(app).await {
        if let Err(error) = sqlx::query("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
            .bind(format!("game_save_backup_last:{game_id}"))
            .bind(status.to_string()).execute(&db).await {
            crate::app_warn!("[save-backup] status persistence game_id={game_id}: {error}");
        }
    }
    let _ = app.emit(if success { "save-backup-completed" } else { "save-backup-failed" },
        serde_json::json!({ "gameId": game_id, "createdAt": created_at, "success": success, "message": message }));
    outcome.map(|_| ())
}

/// Close a play session and fold its duration into the game's total.
///
/// Idempotent: a session that is already closed keeps its stored duration, so a
/// kill path that races the natural-exit path cannot double-count.
pub(super) async fn finish_session(
    app: &AppHandle,
    game_id: i64,
    session_id: i64,
    elapsed: i64,
    exit_code: Option<i32>,
) -> CmdResult<GameExitedPayload> {
    if app.state::<RunningGames>().is_idle() {
        let window_app = app.clone();
        if let Err(error) = app.run_on_main_thread(move || {
            // A new launch can register before the UI thread handles the restore.
            if window_app.state::<RunningGames>().is_idle() {
                crate::commands::window::show_main_window(&window_app);
            }
        }) {
            crate::app_warn!("[launcher] restore manager after game exit: {error}");
        }
    }

    let db = pool(app).await?;
    let duration = sessions::settle(&db, session_id,
        Some(elapsed)).await?;

    let payload = GameExitedPayload {
        game_id,
        session_id,
        duration_seconds: duration,
        exit_code,
    };
    // A missing webview (app shutting down) must not fail the bookkeeping.
    crate::logging::record("INFO", "launcher", &format!("游戏退出 game_id={game_id} session_id={session_id} duration_seconds={duration} exit_code={exit_code:?}"));
    let _ = app.emit("game-exited", payload.clone());
    Ok(payload)
}

pub(super) async fn launch_game_impl(app: AppHandle, game_id: i64) -> CmdResult<LaunchResult> {
    // Reserve launch setup across its database awaits, so concurrent requests
    // cannot both pass the registry check before either inserts its child.
    let running_state = app.state::<RunningGames>();
    let _launch_guard = running_state.1.lock().await;
    if crate::commands::data_storage::database_directory(&app)?.join(".koipage-restore/ready").is_file() {
        return Err(CmdError("恢复已准备完成，请完全退出恋页后重新打开，再启动游戏。".into()));
    }
    let db = pool(&app).await?;

    if crate::commands::installation::is_archived(&db, game_id).await? {
        return Err(CmdError("该游戏已卸载并归档，请先重新安装并恢复安装状态后再启动。".into()));
    }

    let mut target = sqlx::query_as::<_, LaunchTarget>(
        "SELECT install_path, exe_path, launch_args, workdir FROM games WHERE id = ?",
    )
    .bind(game_id)
    .fetch_optional(&db)
    .await?
    .ok_or_else(|| not_found("game", game_id))?;

    // A preset replaces the entry point only; locale/Magpie/Luna stay on the
    // launch profile so the two features cannot disagree about the same flag.
    if let Some(preset) = crate::commands::launch_presets::active_target(&db, game_id).await? {
        target.exe_path = Some(preset.exe_path);
        target.launch_args = (!preset.launch_args.is_empty()).then_some(preset.launch_args);
        target.workdir = (!preset.workdir.is_empty()).then_some(preset.workdir);
    }

    let exe = target
        .exe_path
        .as_deref()
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .ok_or_else(|| CmdError(format!("游戏 {game_id} 尚未设置可执行文件路径")))?;
    let exe_path = PathBuf::from(exe);
    if !exe_path.is_file() {
        return Err(CmdError(format!("可执行文件不存在: {}", exe_path.display())));
    }

    // Refuse a second concurrent launch rather than leaking a second child.
    {
        let running = app.state::<RunningGames>();
        let map = running
            .0
            .lock()
            .map_err(|_| CmdError("进程表已损坏".to_string()))?;
        if map.contains_key(&game_id) {
            return Err(CmdError(format!("游戏 {game_id} 已在运行中或正在结算，请稍后重试")));
        }
    }

    let args = split_args(target.launch_args.as_deref().unwrap_or(""));
    let workdir = resolve_workdir(&exe_path, target.workdir.as_deref());
    // A patch may ship as `start.bat` rather than an executable; those can only
    // be started through `cmd.exe`, never with `CreateProcess` directly.
    let script = is_script(&exe_path);

    // Start Magpie first when the user opted in, so the scaling hotkey is ready
    // by the time the game window appears. Best effort only — a missing or
    // broken Magpie install must never stop the game from launching.
    let launch_profile = crate::commands::launch_profiles::resolve(&db, game_id).await?;
    if launch_profile.magpie {
        // Read the identity settings first: "Magpie is running" must mean this
        // app's own Magpie, not any process that happens to share the exe name.
        let source = setting(&db, magpie::SOURCE_KEY).await?;
        let custom = setting(&db, magpie::PATH_KEY).await?;
        if !launch_profile.profile.scaling_mode.trim().is_empty()
            && magpie::is_running(&app, custom.as_deref())
        {
            return Err(CmdError("Magpie 正在运行。请在启动面板中确认退出并重新启动 Magpie，以应用本款缩放模式。".into()));
        }
        let scaling = launch_profile.scaling_mode.clone();
        magpie::autostart(&app, source.as_deref(), custom.as_deref(), scaling.as_deref());
    }

    if launch_profile.luna {
        if let Err(error) = luna::luna_launch(app.clone()).await {
            crate::app_warn!("[luna] optional per-game autostart: {error}");
        }
    }

    let locale_use = launch_profile.locale;
    if locale_use && script {
        return Err(CmdError(
            "转区启动暂不支持 .bat/.cmd 启动脚本；请改用游戏 exe，或先关闭转区启动。".into(),
        ));
    }
    let (program, program_args): (PathBuf, Vec<String>) = if locale_use {
        if launch_profile.locale_source == "custom" {
            let tool = launch_profile.locale_path.clone()
                .filter(|path| Path::new(path).is_file())
                .ok_or_else(|| CmdError("转区工具不存在，请在设置中选择工具，或改用内置 LE。".into()))?;
            let tool = PathBuf::from(tool);
            let le = tool.file_name().is_some_and(|name| name.to_string_lossy().eq_ignore_ascii_case("LEProc.exe"));
            let all = if le { locale::arguments(&exe_path, &args, false) } else {
                std::iter::once(exe_path.to_string_lossy().into_owned()).chain(args).collect()
            };
            (tool, all)
        } else {
            locale::validate_game(&exe_path)?;
            (locale::bundled_path(&app)?, locale::arguments(&exe_path, &args, true))
        }
    } else if script {
        // `/C` executes the script and then cmd exits; args stay separate so
        // Rust's Windows quoting protects paths with spaces.
        script_command(&exe_path, &args)?
    } else {
        (exe_path.clone(), args)
    };
    let mut command = std::process::Command::new(&program);
    command.args(&program_args);
    if workdir.is_dir() {
        command.current_dir(&workdir);
    }

    automatic_save_backup(&app, game_id, crate::commands::save_backups::BackupReason::BeforeLaunch).await?;

    let install_path = target
        .install_path
        .as_deref()
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .map(Path::new);
    let game_exe_owned = (!script).then(|| exe_path.clone());
    let entry_path_owned = exe_path.clone();
    let install_path_owned = install_path.map(PathBuf::from);
    let program_display = program.to_string_lossy().into_owned();
    let mut child = tauri::async_runtime::spawn_blocking(move || {
        let hint_ref = LaunchTargetHint {
            game_exe: game_exe_owned.as_deref(),
            entry_path: Some(entry_path_owned.as_path()),
            install_path: install_path_owned.as_deref(),
        };
        TrackedChild::spawn(&mut command, hint_ref)
    })
    .await
    .map_err(|e| CmdError(format!("启动线程异常 {program_display}: {e}")))?
    .map_err(|e| CmdError(format!("启动失败 {program_display}: {e}")))?;
    let pid = child.id();

    // Session is opened *after* a successful spawn so a failed launch does not
    // leave a dangling open session behind.
    let started_at = now_iso8601();
    let session_result: CmdResult<i64> = async {
    let mut tx = crate::commands::util::begin_write(&db).await?;
    let session_id: i64 = sqlx::query_scalar(
        "INSERT INTO play_sessions (game_id, started_at, ended_at, duration_seconds) \
         VALUES (?, ?, NULL, 0) RETURNING id",
    )
    .bind(game_id)
    .bind(&started_at)
    .fetch_one(&mut *tx)
    .await?;

    sqlx::query(
        "UPDATE games SET last_played_at = ?, \
         status = CASE WHEN status IN ('unplayed', 'wishlist') THEN 'playing' ELSE status END, \
         updated_at = ? WHERE id = ?",
    )
    .bind(&started_at)
    .bind(&started_at)
    .bind(game_id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(session_id)
    }.await;
    let session_id = match session_result {
        Ok(id) => id,
        Err(error) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(error);
        }
    };
    crate::bangumi_sync::mark_dirty(&app);

    {
        let running = app.state::<RunningGames>();
        let mut map = running
            .0
            .lock()
            .map_err(|_| CmdError("进程表已损坏".to_string()))?;
        map.insert(
            game_id,
            RunningGame::new(child, session_id, started_at.clone()),
        );
    }

    // Keep the manager from covering a fullscreen game while it is running.
    if let Err(error) = crate::commands::window::minimize_main_window(&app) {
        crate::app_warn!("[launcher] minimize manager after launch: {error}");
    }

    // Poll with `try_wait` while the child stays in the registry. Moving the
    // child out and calling `wait()` here would make `stop_game` and duplicate
    // launch checks lose sight of a process for its entire lifetime.
    let app_for_wait = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut checkpoint_clock = std::time::Instant::now();
        loop {
            {
                // Serialize removal and database settlement with launches, stops
                // and updater readiness checks. An empty process map alone does
                // not mean the last play-session transaction has committed.
                let running = app_for_wait.state::<RunningGames>();
                let policy = app_for_wait.state::<super::timing::PlaytimePolicyState>();
                let _session_guard = running.1.lock().await;
                let state = app_for_wait
                    .state::<RunningGames>()
                    .poll_exit_with_policy(game_id, session_id, Some(&policy));
                if matches!(state, Ok(ProcessState::Gone)) { return; }
                if let Err(error) = &state {
                    crate::app_warn!("[launcher] process query game_id={game_id}: {error}");
                }
                if let Ok(ProcessState::Alive(elapsed)) = state
                    && checkpoint_clock.elapsed().as_secs() >= 30
                {
                    if let Err(error) = sessions::checkpoint(&db, session_id, elapsed).await {
                        crate::app_warn!("[launcher] checkpoint session_id={session_id}: {error}");
                    }
                    checkpoint_clock = std::time::Instant::now();
                }
                if let Ok(ProcessState::Exited(exit_code, elapsed)) = state {
                    if let Err(error) = finish_session(
                        &app_for_wait,
                        game_id,
                        session_id,
                        elapsed,
                        exit_code,
                    )
                    .await {
                        crate::app_warn!("[launcher] settlement session_id={session_id}: {error}");
                    }
                    // Settle time first. Snapshot I/O must never add to play time.
                    // Forced stops use the separate stop_game path, never this hook.
                    if exit_code == Some(0) {
                        if let Err(error) = automatic_save_backup(&app_for_wait, game_id,
                            crate::commands::save_backups::BackupReason::AfterExit).await {
                            crate::app_warn!("[save-backup] game_id={game_id}: {error}");
                        }
                    }
                    return;
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(750)).await;
        }
    });

    crate::logging::record("INFO", "launcher", &format!("游戏启动 game_id={game_id} session_id={session_id} pid={pid}"));
    Ok(LaunchResult { session_id, pid })
}
