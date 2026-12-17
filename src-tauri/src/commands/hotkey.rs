//! 全局快捷键 — show or hide the manager from anywhere in Windows.
//!
//! Implemented with `RegisterHotKey` rather than `tauri-plugin-global-shortcut`
//! on purpose: the plugin couples the Rust crate and npm package versions, and a
//! mismatch is only rejected at `tauri build` time (see the note in Cargo.toml).
//! `windows-sys` is already a dependency here, so one Win32 call plus a message
//! loop covers it with nothing new to keep in sync.
//!
//! ## Why a dedicated thread
//!
//! `RegisterHotKey` delivers `WM_HOTKEY` to the *thread* that registered it, and
//! that thread must pump messages. The Tauri main thread is owned by tao, so
//! posting into it is not an option; each registration therefore owns a short
//! lived thread that does nothing but `GetMessageW`. Changing the shortcut posts
//! `WM_QUIT` to that thread and starts a new one.

use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::commands::error::{CmdError, CmdResult};

/// Settings keys. `enabled` is separate from `spec` so turning the shortcut off
/// does not forget which combination the user picked.
pub const ENABLED_KEY: &str = "global_hotkey_enabled";
pub const SPEC_KEY: &str = "global_hotkey_spec";

/// `Alt+Shift+K` — unlikely to collide with a game's own hotkeys.
pub const DEFAULT_SPEC: &str = "Alt+Shift+K";

/// Modifier bits, mirroring the Win32 `MOD_*` constants so the parser stays
/// testable on any platform.
const MOD_ALT: u32 = 0x0001;
const MOD_SHIFT: u32 = 0x0004;
const MOD_WIN: u32 = 0x0008;
/// Held keys must not repeat, or holding the combination would flicker the window.
const MOD_NOREPEAT: u32 = 0x4000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Hotkey {
    pub modifiers: u32,
    /// Virtual-key code, e.g. `0x4B` for `K`.
    pub key: u32,
    /// Canonical spelling, used to echo the saved value back to the UI.
    pub display: &'static str,
}

/// Named keys that are not a single character. Kept as a table so the accepted
/// vocabulary is one readable list instead of a long match.
const NAMED: &[(&str, u32, &str)] = &[
    ("SPACE", 0x20, "Space"),
    ("ENTER", 0x0D, "Enter"),
    ("RETURN", 0x0D, "Enter"),
    ("TAB", 0x09, "Tab"),
    ("ESC", 0x1B, "Esc"),
    ("ESCAPE", 0x1B, "Esc"),
    ("BACKSPACE", 0x08, "Backspace"),
    ("INSERT", 0x2D, "Insert"),
    ("INS", 0x2D, "Insert"),
    ("DELETE", 0x2E, "Delete"),
    ("DEL", 0x2E, "Delete"),
    ("HOME", 0x24, "Home"),
    ("END", 0x23, "End"),
    ("PAGEUP", 0x21, "PageUp"),
    ("PAGEDOWN", 0x22, "PageDown"),
    ("UP", 0x26, "Up"),
    ("DOWN", 0x28, "Down"),
    ("LEFT", 0x25, "Left"),
    ("RIGHT", 0x27, "Right"),
];

/// Preserve the main key of older shortcuts without triggering game skip.
pub(super) fn migrate_spec(spec: String) -> String {
    let mut changed = false;
    let parts: Vec<_> = spec.split('+').map(|part| {
        if matches!(part.trim().to_ascii_uppercase().as_str(), "CTRL" | "CONTROL") {
            changed = true;
            "Alt+Shift"
        } else {
            part
        }
    }).collect();
    if changed {
        if let Ok(key) = parse(&parts.join("+")) {
            return describe(key.modifiers, key.display);
        }
    }
    spec
}

/// Parse `Alt+Shift+K` into modifier bits and a virtual-key code.
///
/// A modifier is mandatory: a bare key would swallow that key everywhere in
/// Windows, including inside games.
pub fn parse(spec: &str) -> CmdResult<Hotkey> {
    let raw = spec.trim();
    if raw.is_empty() {
        return Err(CmdError("快捷键不能为空".into()));
    }
    let mut modifiers = 0u32;
    let mut key: Option<(u32, &'static str)> = None;
    let mut seen = 0usize;
    for part in raw.split('+') {
        let part = part.trim();
        if part.is_empty() {
            return Err(CmdError(format!("「{raw}」不是有效的快捷键")));
        }
        seen += 1;
        let upper = part.to_ascii_uppercase();
        match upper.as_str() {
            "CTRL" | "CONTROL" => return Err(CmdError("请使用 Alt、Shift 或 Win，避免 Ctrl 触发游戏快进".into())),
            "ALT" => { modifiers |= MOD_ALT; continue; }
            "SHIFT" => { modifiers |= MOD_SHIFT; continue; }
            "WIN" | "META" | "SUPER" | "CMD" => { modifiers |= MOD_WIN; continue; }
            _ => {}
        }
        if key.is_some() {
            return Err(CmdError(format!("「{raw}」只能有一个主键")));
        }
        key = Some(match_key(&upper, raw)?);
    }
    if seen == 0 {
        return Err(CmdError("快捷键不能为空".into()));
    }
    if modifiers == 0 {
        return Err(CmdError("全局快捷键至少需要一个修饰键（Alt、Shift 或 Win）".into()));
    }
    let (key, display) = key.ok_or_else(|| CmdError(format!("「{raw}」缺少主键")))?;
    Ok(Hotkey { modifiers: modifiers | MOD_NOREPEAT, key, display })
}

fn match_key(upper: &str, raw: &str) -> CmdResult<(u32, &'static str)> {
    if upper.chars().count() == 1 {
        let ch = upper.chars().next().unwrap_or('A');
        if ch.is_ascii_uppercase() || ch.is_ascii_digit() {
            // Letters and digits share their virtual-key code with the ASCII
            // value; `display` has to be a `'static` str, so leak nothing and
            // keep the canonical spelling per key class instead.
            let display: &'static str = if ch.is_ascii_uppercase() {
                LETTERS.iter().find(|(name, _)| name.starts_with(ch)).map(|(name, _)| *name).unwrap_or("A")
            } else {
                DIGITS.iter().find(|(name, _)| name.starts_with(ch)).map(|(name, _)| *name).unwrap_or("0")
            };
            return Ok((ch as u32, display));
        }
        return Err(CmdError(format!("「{raw}」的主键不受支持，请用字母、数字、F1–F24 或常见功能键")));
    }
    if let Some(rest) = upper.strip_prefix('F') {
        if let Ok(number) = rest.parse::<u32>() {
            if (1..=24).contains(&number) {
                return Ok((0x70 + number - 1, FKEYS[(number - 1) as usize]));
            }
        }
    }
    for (name, code, display) in NAMED {
        if *name == upper {
            return Ok((*code, display));
        }
    }
    Err(CmdError(format!("「{raw}」的主键不受支持，请用字母、数字、F1–F24 或常见功能键")))
}

/// Canonical names, indexed by the letter they start with.
const LETTERS: &[(&str, u32)] = &[
    ("A", 0x41), ("B", 0x42), ("C", 0x43), ("D", 0x44), ("E", 0x45), ("F", 0x46),
    ("G", 0x47), ("H", 0x48), ("I", 0x49), ("J", 0x4A), ("K", 0x4B), ("L", 0x4C),
    ("M", 0x4D), ("N", 0x4E), ("O", 0x4F), ("P", 0x50), ("Q", 0x51), ("R", 0x52),
    ("S", 0x53), ("T", 0x54), ("U", 0x55), ("V", 0x56), ("W", 0x57), ("X", 0x58),
    ("Y", 0x59), ("Z", 0x5A),
];
const DIGITS: &[(&str, u32)] = &[
    ("0", 0x30), ("1", 0x31), ("2", 0x32), ("3", 0x33), ("4", 0x34),
    ("5", 0x35), ("6", 0x36), ("7", 0x37), ("8", 0x38), ("9", 0x39),
];
const FKEYS: &[&str] = &[
    "F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "F10", "F11", "F12",
    "F13", "F14", "F15", "F16", "F17", "F18", "F19", "F20", "F21", "F22", "F23", "F24",
];

/// Human-readable modifier order for the canonical string.
pub fn describe(modifiers: u32, key: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    if modifiers & MOD_ALT != 0 { parts.push("Alt"); }
    if modifiers & MOD_SHIFT != 0 { parts.push("Shift"); }
    if modifiers & MOD_WIN != 0 { parts.push("Win"); }
    parts.push(key);
    parts.join("+")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HotkeySettings {
    pub enabled: bool,
    pub spec: String,
    /// `None` when the combination registered successfully.
    pub error: Option<String>,
}

/// Live registration, so a change can unregister the old one first.
///
/// The last failure is kept alongside it because "the combination is taken" is
/// something the settings page must be able to show on the next open, long after
/// the save call returned.
#[derive(Default)]
pub struct HotkeyState(Mutex<(Option<Registration>, Option<String>)>);

struct Registration {
    #[cfg(windows)]
    thread_id: u32,
}

impl Registration {
    fn stop(self) {
        #[cfg(windows)]
        {
            use windows_sys::Win32::UI::WindowsAndMessaging::{PostThreadMessageW, WM_QUIT};
            // SAFETY: posting a quit message to a thread this process owns.
            unsafe { PostThreadMessageW(self.thread_id, WM_QUIT, 0, 0) };
        }
    }
}

#[cfg(windows)]
fn start(app: AppHandle, hotkey: Hotkey) -> CmdResult<Registration> {
    use std::sync::mpsc;
    use windows_sys::Win32::System::Threading::GetCurrentThreadId;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{RegisterHotKey, UnregisterHotKey};
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetMessageW, MSG, WM_HOTKEY};

    const ID: i32 = 0x4B01;
    let (ready, wait) = mpsc::channel::<Result<u32, String>>();
    std::thread::Builder::new()
        .name("koipage-hotkey".into())
        .spawn(move || {
            // SAFETY: registering a system-wide hotkey for this thread's queue.
            let registered = unsafe { RegisterHotKey(std::ptr::null_mut(), ID, hotkey.modifiers, hotkey.key) };
            if registered == 0 {
                let _ = ready.send(Err("这个快捷键已被其他程序占用，请换一个组合".to_string()));
                return;
            }
            // SAFETY: called from the thread that registered the hotkey.
            let thread_id = unsafe { GetCurrentThreadId() };
            let _ = ready.send(Ok(thread_id));
            let mut message: MSG = unsafe { std::mem::zeroed() };
            loop {
                // SAFETY: standard message pump; `message` is a valid out-param.
                let result = unsafe { GetMessageW(&mut message, std::ptr::null_mut(), 0, 0) };
                if result <= 0 { break; }
                if message.message == WM_HOTKEY {
                    toggle_window(&app);
                }
            }
            // SAFETY: this thread registered the hotkey, so it may release it.
            unsafe { UnregisterHotKey(std::ptr::null_mut(), ID) };
        })
        .map_err(|error| CmdError(format!("无法启动快捷键线程：{error}")))?;

    match wait.recv_timeout(std::time::Duration::from_secs(5)) {
        Ok(Ok(thread_id)) => Ok(Registration { thread_id }),
        Ok(Err(message)) => Err(CmdError(message)),
        Err(_) => Err(CmdError("快捷键注册超时".into())),
    }
}

/// Hide when the window is already on screen, otherwise bring it forward.
#[cfg(windows)]
fn toggle_window(app: &AppHandle) {
    use tauri::Manager;
    let visible = crate::commands::window::is_main_window_visible(app).unwrap_or(false);
    if visible {
        if let Some(window) = app.get_webview_window("main") {
            // Hiding to the tray keeps the process (and any running session) alive.
            let _ = window.hide();
        }
    } else {
        crate::commands::window::show_main_window(app);
    }
}

#[cfg(not(windows))]
fn start(_app: AppHandle, _hotkey: Hotkey) -> CmdResult<Registration> {
    Err(CmdError("全局快捷键目前只在 Windows 上可用".into()))
}

/// Read the stored preference and (re)apply it. Called at startup and on save.
pub fn apply(app: &AppHandle, state: &HotkeyState, enabled: bool, spec: &str) -> CmdResult<Option<String>> {
    if let Ok(mut slot) = state.0.lock() {
        if let Some(previous) = slot.0.take() { previous.stop(); }
        slot.1 = None;
    }
    if !enabled { return Ok(None); }
    let hotkey = parse(spec)?;
    match start(app.clone(), hotkey) {
        Ok(registration) => {
            if let Ok(mut slot) = state.0.lock() { slot.0 = Some(registration); }
            crate::logging::record("INFO", "hotkey", &format!("registered {}", describe(hotkey.modifiers, hotkey.display)));
            Ok(None)
        }
        Err(error) => {
            // A taken combination is a normal condition, not a crash: report it
            // so the settings page can say which part failed.
            crate::logging::record("WARN", "hotkey", &format!("register failed: {}", error.0));
            let message = error.0;
            if let Ok(mut slot) = state.0.lock() { slot.1 = Some(message.clone()); }
            Ok(Some(message))
        }
    }
}

#[tauri::command]
pub async fn hotkey_get(app: AppHandle, state: tauri::State<'_, HotkeyState>) -> CmdResult<HotkeySettings> {
    let db = super::games::pool(&app).await?;
    let enabled = super::settings::settings_get_impl(&db, ENABLED_KEY).await?
        .map(|value| value == "true").unwrap_or(false);
    let spec = super::settings::settings_get_impl(&db, SPEC_KEY).await?
        .filter(|value| !value.trim().is_empty())
        .map(super::hotkey::migrate_spec)
        .unwrap_or_else(|| DEFAULT_SPEC.to_string());
    let error = state.0.lock().ok().and_then(|slot| slot.1.clone());
    Ok(HotkeySettings { enabled, spec, error })
}

#[tauri::command]
pub async fn hotkey_set(
    app: AppHandle,
    state: tauri::State<'_, HotkeyState>,
    enabled: bool,
    spec: String,
) -> CmdResult<HotkeySettings> {
    // Validate before writing, so a typo cannot disable a working shortcut.
    let hotkey = if enabled { Some(parse(&spec)?) } else { None };
    let canonical = hotkey.map(|value| describe(value.modifiers, value.display))
        .unwrap_or_else(|| spec.trim().to_string());

    let db = super::games::pool(&app).await?;
    super::settings::settings_set_impl(&db, ENABLED_KEY, Some(if enabled { "true".into() } else { "false".into() })).await?;
    super::settings::settings_set_impl(&db, SPEC_KEY, Some(canonical.clone())).await?;

    let error = apply(&app, &state, enabled, &canonical)?;
    Ok(HotkeySettings { enabled, spec: canonical, error })
}

/// Apply the saved shortcut once at startup.
pub fn spawn_startup(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let Ok(db) = super::games::pool(&app).await else { return };
        let enabled = super::settings::settings_get_impl(&db, ENABLED_KEY).await.ok().flatten()
            .map(|value| value == "true").unwrap_or(false);
        if !enabled { return; }
        let spec = super::settings::settings_get_impl(&db, SPEC_KEY).await.ok().flatten()
            .map(super::hotkey::migrate_spec)
            .unwrap_or_else(|| DEFAULT_SPEC.to_string());
        let state = app.state::<HotkeyState>();
        if let Err(error) = apply(&app, &state, true, &spec) {
            crate::app_warn!("[hotkey] startup registration failed: {}", error.0);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrate_old_shortcuts() {
        assert_eq!(migrate_spec("Ctrl+Alt+K".into()), DEFAULT_SPEC);
        assert_eq!(migrate_spec("Control + F6".into()), "Alt+Shift+F6");
        assert_eq!(migrate_spec("Win+B".into()), "Win+B");
        assert!(parse("Ctrl+K").is_err());
    }

    #[test]
    fn a_full_combination_parses_to_bits_and_a_key() {
        let hotkey = parse("Alt+Shift+K").unwrap();
        assert_eq!(hotkey.key, 0x4B);
        assert_eq!(hotkey.modifiers & MOD_SHIFT, MOD_SHIFT);
        assert_eq!(hotkey.modifiers & MOD_ALT, MOD_ALT);
        assert_eq!(hotkey.modifiers & MOD_NOREPEAT, MOD_NOREPEAT);
        assert_eq!(describe(hotkey.modifiers, hotkey.display), "Alt+Shift+K");
    }

    #[test]
    fn modifiers_are_case_insensitive_and_order_free() {
        assert_eq!(parse("alt+shift+f5").unwrap().key, 0x74);
        assert_eq!(parse("SHIFT+WIN+M").unwrap().key, 0x4D);
        assert_eq!(parse(" Win + Space ").unwrap().key, 0x20);
    }

    #[test]
    fn a_bare_key_is_refused() {
        let error = parse("K").unwrap_err();
        assert!(error.0.contains("修饰键"));
    }

    #[test]
    fn two_main_keys_are_refused() {
        assert!(parse("Alt+K+L").is_err());
    }

    #[test]
    fn unknown_keys_are_refused_with_a_hint() {
        let error = parse("Alt+F25").unwrap_err();
        assert!(error.0.contains("不受支持"));
    }

    #[test]
    fn function_keys_cover_the_whole_row() {
        assert_eq!(parse("Alt+F1").unwrap().key, 0x70);
        assert_eq!(parse("Alt+F24").unwrap().key, 0x87);
    }

    #[test]
    fn describe_orders_modifiers_consistently() {
        let bits = MOD_SHIFT | MOD_ALT | MOD_WIN;
        assert_eq!(describe(bits, "K"), "Alt+Shift+Win+K");
    }
}
