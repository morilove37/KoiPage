//! Translucent always-on-top floating window for reading guides, checking off
//! routes, taking quick notes, and creating save snapshots while playing.

use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use super::error::{CmdError, CmdResult};

pub const OVERLAY_LABEL: &str = "guide-overlay";

fn sanitize_tab(tab: Option<&str>) -> &'static str {
    match tab.map(str::trim).unwrap_or("guide") {
        "routes" => "routes",
        "notes" => "notes",
        _ => "guide",
    }
}

#[cfg(windows)]
fn apply_window_opacity(window: &WebviewWindow, opacity: f64) -> CmdResult<()> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GA_ROOT, GWL_EXSTYLE, GetAncestor, GetWindowLongPtrW, LWA_ALPHA, SetLayeredWindowAttributes,
        SetWindowLongPtrW, WS_EX_LAYERED,
    };

    let clamped = opacity.clamp(0.35, 1.0);
    let alpha = (clamped * 255.0).round().clamp(90.0, 255.0) as u8;
    let hwnd = window
        .hwnd()
        .map_err(|error| CmdError(format!("无法获取悬浮窗句柄：{error}")))?;
    let root = unsafe { GetAncestor(hwnd.0 as _, GA_ROOT) };
    let target = if root.is_null() { hwnd.0 as _ } else { root };
    // SAFETY: `target` is this process' own top-level overlay window.
    unsafe {
        let style = GetWindowLongPtrW(target, GWL_EXSTYLE);
        if (style & (WS_EX_LAYERED as isize)) == 0 {
            SetWindowLongPtrW(target, GWL_EXSTYLE, style | (WS_EX_LAYERED as isize));
        }
        if SetLayeredWindowAttributes(target, 0, alpha, LWA_ALPHA) == 0 {
            return Err(CmdError("设置悬浮窗透明度失败".into()));
        }
    }
    Ok(())
}

#[cfg(not(windows))]
fn apply_window_opacity(_window: &WebviewWindow, _opacity: f64) -> CmdResult<()> {
    Ok(())
}

#[tauri::command]
pub async fn overlay_open(
    app: AppHandle,
    game_id: i64,
    tab: Option<String>,
    opacity: Option<f64>,
) -> CmdResult<()> {
    let clean_tab = sanitize_tab(tab.as_deref());
    let target_opacity = opacity.unwrap_or(0.92).clamp(0.35, 1.0);
    let route = format!("overlay/{game_id}?tab={clean_tab}");

    if let Some(existing) = app.get_webview_window(OVERLAY_LABEL) {
        let _ = existing.show();
        let _ = existing.unminimize();
        let _ = existing.set_always_on_top(true);
        let _ = apply_window_opacity(&existing, target_opacity);
        let _ = existing.emit(
            "overlay-navigate",
            serde_json::json!({ "gameId": game_id, "tab": clean_tab }),
        );
        let _ = existing.set_focus();
        return Ok(());
    }

    let window = WebviewWindowBuilder::new(&app, OVERLAY_LABEL, WebviewUrl::App(route.into()))
        .title("恋页 · 悬浮攻略窗")
        .inner_size(400.0, 580.0)
        .min_inner_size(320.0, 380.0)
        .always_on_top(true)
        .decorations(false)
        .resizable(true)
        .skip_taskbar(false)
        .build()
        .map_err(|error| CmdError(format!("无法打开悬浮小窗：{error}")))?;

    let _ = apply_window_opacity(&window, target_opacity);
    let _ = window.set_focus();
    Ok(())
}

#[tauri::command]
pub async fn overlay_set_opacity(app: AppHandle, opacity: f64) -> CmdResult<()> {
    let window = app
        .get_webview_window(OVERLAY_LABEL)
        .ok_or_else(|| CmdError("悬浮小窗未打开".into()))?;
    apply_window_opacity(&window, opacity)
}

#[tauri::command]
pub async fn overlay_set_always_on_top(app: AppHandle, always_on_top: bool) -> CmdResult<()> {
    let window = app
        .get_webview_window(OVERLAY_LABEL)
        .ok_or_else(|| CmdError("悬浮小窗未打开".into()))?;
    window
        .set_always_on_top(always_on_top)
        .map_err(|error| CmdError(format!("切换置顶状态失败：{error}")))
}

#[tauri::command]
pub async fn overlay_close(app: AppHandle) -> CmdResult<()> {
    if let Some(window) = app.get_webview_window(OVERLAY_LABEL) {
        window
            .close()
            .map_err(|error| CmdError(format!("关闭悬浮小窗失败：{error}")))?;
    }
    Ok(())
}
