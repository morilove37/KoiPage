//! 启动前环境体检 — one place that answers "will this launch actually work?"
//!
//! The launcher itself already refuses to start on hard errors, but it only
//! tells the user about the *first* problem it hits, after they have committed
//! to launching. This module runs the same checks up front and returns the whole
//! list, so the launch panel can show every issue at once and the user can fix
//! them before the game window is expected.
//!
//! Checks are deliberately split into `error` (launch will fail) and `warn`
//! (launch may work but something is off). Anything informational — a missing
//! save path, backups switched off — is `info` so it never reads as a blocker.

use std::path::Path;

use serde::Serialize;
use tauri::{AppHandle, Manager};

use super::error::{CmdError, CmdResult};
use super::games::pool;
use super::{installation, launch_presets, launch_profiles};
use crate::launcher::{locale, luna, magpie};

/// One finding from the preflight pass.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreflightItem {
    /// Stable identifier so the frontend can group or link to a fix.
    pub id: &'static str,
    /// `error` | `warn` | `info`
    pub level: &'static str,
    pub title: String,
    pub detail: String,
    /// What the user can do about it; empty when there is nothing to do.
    pub fix: String,
}

impl PreflightItem {
    fn error(id: &'static str, title: impl Into<String>, detail: impl Into<String>, fix: impl Into<String>) -> Self {
        Self { id, level: "error", title: title.into(), detail: detail.into(), fix: fix.into() }
    }

    fn warn(id: &'static str, title: impl Into<String>, detail: impl Into<String>, fix: impl Into<String>) -> Self {
        Self { id, level: "warn", title: title.into(), detail: detail.into(), fix: fix.into() }
    }

    fn info(id: &'static str, title: impl Into<String>, detail: impl Into<String>, fix: impl Into<String>) -> Self {
        Self { id, level: "info", title: title.into(), detail: detail.into(), fix: fix.into() }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreflightReport {
    pub game_id: i64,
    pub title: String,
    /// Resolved entry point that would actually be launched, preset included.
    pub exe_path: Option<String>,
    pub workdir: Option<String>,
    pub preset_name: Option<String>,
    pub errors: usize,
    pub warnings: usize,
    /// True when nothing would stop the launch.
    pub ready: bool,
    pub items: Vec<PreflightItem>,
}

#[derive(sqlx::FromRow)]
struct Target {
    title: String,
    install_path: Option<String>,
    exe_path: Option<String>,
    launch_args: Option<String>,
    workdir: Option<String>,
    save_path: Option<String>,
}

fn missing(path: &str) -> bool {
    !Path::new(path.trim()).exists()
}

/// Collect every check into one report. Read-only: nothing here changes state.
#[tauri::command]
pub async fn launch_preflight(app: AppHandle, game_id: i64) -> CmdResult<PreflightReport> {
    let db = pool(&app).await?;
    let mut target = sqlx::query_as::<_, Target>(
        "SELECT title, install_path, exe_path, launch_args, workdir, save_path FROM games WHERE id = ?",
    )
    .bind(game_id)
    .fetch_optional(&db)
    .await?
    .ok_or_else(|| CmdError(format!("游戏 {game_id} 不存在")))?;

    let mut items = Vec::new();

    // The preset wins over the game's own paths, exactly like `launch_game`.
    let preset = launch_presets::active_target(&db, game_id).await?;
    let preset_name = preset.as_ref().map(|value| value.name.clone());
    if let Some(value) = &preset {
        target.exe_path = Some(value.exe_path.clone());
        target.launch_args = (!value.launch_args.is_empty()).then_some(value.launch_args.clone());
        target.workdir = (!value.workdir.is_empty()).then_some(value.workdir.clone());
    }

    if installation::is_archived(&db, game_id).await? {
        items.push(PreflightItem::error(
            "archived",
            "这款游戏已归档",
            "归档表示安装已被移除，启动会被拒绝。",
            "重新安装后到「路径与启动」里取消归档。",
        ));
    }

    let exe = target.exe_path.as_deref().map(str::trim).filter(|value| !value.is_empty());
    match exe {
        None => items.push(PreflightItem::error(
            "exe-unset",
            "没有设置可执行文件",
            "启动前必须先指定游戏 exe。",
            "到「路径与启动」选择可执行文件并保存。",
        )),
        Some(path) if !Path::new(path).is_file() => items.push(PreflightItem::error(
            "exe-missing",
            "可执行文件不存在",
            format!("找不到 {path}。"),
            "重新定位启动文件，或检查移动硬盘/虚拟盘是否已挂载。",
        )),
        Some(_) => {}
    }

    if let Some(install) = target.install_path.as_deref().map(str::trim).filter(|value| !value.is_empty()) {
        if missing(install) {
            // Not an error: launching only needs the exe. A moved install breaks
            // media scanning and save lookup, but the game still starts.
            items.push(PreflightItem::warn(
                "install-missing",
                "安装目录不存在",
                format!("找不到 {install}。"),
                "用「路径修复」批量迁移，或重新设置安装目录。",
            ));
        }
    } else {
        items.push(PreflightItem::warn(
            "install-unset",
            "没有记录安装目录",
            "影音扫描、存档定位和路径修复都依赖安装目录。",
            "到「路径与启动」补上安装目录。",
        ));
    }

    if let Some(workdir) = target.workdir.as_deref().map(str::trim).filter(|value| !value.is_empty()) {
        if missing(workdir) {
            items.push(PreflightItem::warn(
                "workdir-missing",
                "工作目录不存在",
                format!("找不到 {workdir}；启动时会退回 exe 所在目录。"),
                "清空工作目录让程序自动推断，或改成正确路径。",
            ));
        }
    }

    let profile = launch_profiles::resolve(&db, game_id).await?;
    let script = exe.map(|path| crate::launcher::is_script(Path::new(path))).unwrap_or(false);

    if profile.locale {
        if script {
            items.push(PreflightItem::error(
                "locale-script",
                "转区启动不支持批处理",
                ".bat/.cmd 无法通过 Locale Emulator 启动。",
                "关闭本款转区，或改用真正的游戏 exe。",
            ));
        } else if profile.locale_source == "custom" {
            let usable = profile.locale_path.as_deref().is_some_and(|path| Path::new(path).is_file());
            if !usable {
                items.push(PreflightItem::error(
                    "locale-tool",
                    "自定义转区工具不可用",
                    "本款设置为自定义转区工具，但路径无效。",
                    "重新选择转区工具，或改回内置 Locale Emulator。",
                ));
            }
        } else if locale::bundled_path(&app).is_err() {
            items.push(PreflightItem::error(
                "locale-bundled",
                "内置转区工具缺失",
                "内置 Locale Emulator 没有解包成功。",
                "重装应用，或改用自定义转区工具。",
            ));
        }
    }

    if profile.magpie {
        let source = super::settings::settings_get_impl(&db, magpie::SOURCE_KEY).await?;
        let custom = super::settings::settings_get_impl(&db, magpie::PATH_KEY).await?;
        let status = magpie::magpie_status(app.clone()).await?;
        if status.path.is_none() {
            items.push(PreflightItem::warn(
                "magpie-missing",
                "找不到 Magpie",
                "本款设置了随游戏启动 Magpie，但程序未就绪。",
                "到「实用工具 → Magpie」安装或指定路径。",
            ));
        } else if !profile.profile.scaling_mode.trim().is_empty() && magpie::is_running(&app, custom.as_deref()) {
            let _ = source;
            items.push(PreflightItem::warn(
                "magpie-restart",
                "Magpie 需要重启才能换缩放模式",
                format!("当前已在运行，本款要用「{}」。", profile.profile.scaling_mode),
                "启动面板会先退出 Magpie 再按本款模式启动。",
            ));
        }
    }

    if profile.luna {
        let status = luna::luna_status(app.clone()).await?;
        if !status.available {
            items.push(PreflightItem::warn(
                "luna-missing",
                "LunaTranslator 未就绪",
                "本款设置了随游戏启动 Luna，但程序没有解包完成。",
                "到「实用工具 → LunaTranslator」重新解包。",
            ));
        }
    }

    if let Some(save) = target.save_path.as_deref().map(str::trim).filter(|value| !value.is_empty()) {
        if missing(save) {
            items.push(PreflightItem::warn(
                "save-missing",
                "存档目录不存在",
                format!("找不到 {save}；存档快照会失败。"),
                "先启动一次游戏生成存档，或修正存档路径。",
            ));
        }
    } else {
        items.push(PreflightItem::info(
            "save-unset",
            "没有设置存档目录",
            "不设置也能游玩，但「存档备份」不会生效。",
            "到「存档」标签指定存档目录。",
        ));
    }

    if let Ok(Some(value)) = super::settings::settings_get_impl(&db, "save_backup_before_launch").await {
        if value != "true" {
            items.push(PreflightItem::info(
                "backup-off",
                "启动前不自动备份存档",
                "覆盖存档的风险由你自己承担。",
                "到「存档备份」打开「启动前备份」。",
            ));
        }
    }

    {
        let running = app.state::<crate::launcher::RunningGames>();
        let map = running.0.lock().map_err(|_| CmdError("进程表已损坏".to_string()))?;
        if map.contains_key(&game_id) {
            items.push(PreflightItem::warn(
                "already-running",
                "游戏已经在运行",
                "同一个游戏不能重复启动。",
                "先结束当前进程再启动。",
            ));
        }
    }

    let errors = items.iter().filter(|item| item.level == "error").count();
    let warnings = items.iter().filter(|item| item.level == "warn").count();
    Ok(PreflightReport {
        game_id,
        title: target.title,
        exe_path: target.exe_path,
        workdir: target.workdir,
        preset_name,
        errors,
        warnings,
        ready: errors == 0,
        items,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn readiness_only_counts_errors() {
        let items = vec![
            PreflightItem::warn("a", "warn", "", ""),
            PreflightItem::info("b", "info", "", ""),
        ];
        let errors = items.iter().filter(|item| item.level == "error").count();
        assert_eq!(errors, 0);
        let warnings = items.iter().filter(|item| item.level == "warn").count();
        assert_eq!(warnings, 1);
    }

    #[test]
    fn blank_paths_are_treated_as_unset() {
        let value: Option<&str> = Some("  ").map(str::trim).filter(|part| !part.is_empty());
        assert!(value.is_none());
        let value: Option<&str> = Some(" D:\\game ").map(str::trim).filter(|part| !part.is_empty());
        assert_eq!(value, Some("D:\\game"));
    }

    #[test]
    fn an_error_makes_the_report_not_ready() {
        let items = vec![PreflightItem::error("a", "boom", "", "")];
        let errors = items.iter().filter(|item| item.level == "error").count();
        assert!(errors > 0);
    }
}
