//! Playtime guard: pause active play-time accumulation when AFK or when the
//! game is not the foreground window.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::commands::error::CmdResult;
use crate::commands::games::pool;
use crate::commands::settings::{settings_get_impl, settings_set_impl};

pub const AFK_MINUTES_KEY: &str = "playtime_afk_minutes";
pub const FOREGROUND_ONLY_KEY: &str = "playtime_foreground_only";

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PlaytimePolicy {
    pub afk_minutes: u64,
    pub foreground_only: bool,
}

impl Default for PlaytimePolicy {
    fn default() -> Self {
        Self {
            afk_minutes: 0,
            foreground_only: false,
        }
    }
}

#[derive(Default)]
pub struct PlaytimePolicyState {
    afk_minutes: AtomicU64,
    foreground_only: AtomicBool,
}

impl PlaytimePolicyState {
    pub fn snapshot(&self) -> PlaytimePolicy {
        PlaytimePolicy {
            afk_minutes: self.afk_minutes.load(Ordering::Relaxed),
            foreground_only: self.foreground_only.load(Ordering::Relaxed),
        }
    }

    pub fn apply(&self, policy: PlaytimePolicy) {
        self.afk_minutes
            .store(policy.afk_minutes.min(240), Ordering::Relaxed);
        self.foreground_only
            .store(policy.foreground_only, Ordering::Relaxed);
    }
}

pub fn should_pause_from_signals(
    policy: PlaytimePolicy,
    idle_ms: Option<u64>,
    foreground_matches_game: Option<bool>,
) -> bool {
    if policy.afk_minutes > 0
        && let Some(idle) = idle_ms
        && idle >= policy.afk_minutes.saturating_mul(60_000)
    {
        return true;
    }
    if policy.foreground_only
        && let Some(matches) = foreground_matches_game
        && !matches
    {
        return true;
    }
    false
}

#[cfg(windows)]
fn system_idle_ms() -> Option<u64> {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetTickCount() -> u32;
    }

    let mut info = LASTINPUTINFO {
        cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    // SAFETY: `info.cbSize` is initialized to the exact struct size.
    let ok = unsafe { GetLastInputInfo(&mut info) };
    if ok == 0 {
        return None;
    }
    // SAFETY: Win32 tick counter in ms; wrapping subtraction matches `dwTime`.
    let now_ticks = unsafe { GetTickCount() };
    Some(u64::from(now_ticks.wrapping_sub(info.dwTime)))
}

#[cfg(not(windows))]
fn system_idle_ms() -> Option<u64> {
    None
}

#[cfg(windows)]
fn is_magpie_pid(pid: u32) -> bool {
    use std::path::Path;
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
        QueryFullProcessImageNameW,
    };

    // SAFETY: requesting limited image-path query for a live PID.
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if handle.is_null() {
        return false;
    }
    let mut buf = [0u16; 512];
    let mut len = buf.len() as u32;
    let ok = unsafe { QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut len) };
    unsafe { CloseHandle(handle) };
    if ok == 0 || len == 0 {
        return false;
    }
    let path = String::from_utf16_lossy(&buf[..len as usize]);
    Path::new(&path)
        .file_name()
        .is_some_and(|name| name.to_string_lossy().eq_ignore_ascii_case("Magpie.exe"))
}

#[cfg(windows)]
fn foreground_matches_game(active_pids: &[u32]) -> Option<bool> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};

    // SAFETY: querying the current OS foreground window and its owning process id.
    let hwnd = unsafe { GetForegroundWindow() };
    if hwnd.is_null() {
        return Some(false);
    }
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
    if pid == 0 {
        return Some(false);
    }
    if active_pids.contains(&pid) {
        return Some(true);
    }
    // Scaling overlays (Magpie) take focus on top of the game window.
    Some(is_magpie_pid(pid))
}

#[cfg(not(windows))]
fn foreground_matches_game(_active_pids: &[u32]) -> Option<bool> {
    None
}

pub fn should_pause_timing(policy_state: &PlaytimePolicyState, active_pids: &[u32]) -> bool {
    let policy = policy_state.snapshot();
    if policy.afk_minutes == 0 && !policy.foreground_only {
        return false;
    }
    let idle = if policy.afk_minutes > 0 {
        system_idle_ms()
    } else {
        None
    };
    let fg = if policy.foreground_only {
        foreground_matches_game(active_pids)
    } else {
        None
    };
    should_pause_from_signals(policy, idle, fg)
}

async fn read_policy_from_db(db: &sqlx::Pool<sqlx::Sqlite>) -> CmdResult<PlaytimePolicy> {
    let afk_minutes = settings_get_impl(db, AFK_MINUTES_KEY)
        .await?
        .and_then(|v| v.trim().parse::<u64>().ok())
        .unwrap_or(0)
        .min(240);
    let foreground_only = settings_get_impl(db, FOREGROUND_ONLY_KEY)
        .await?
        .is_some_and(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes" | "on"));
    Ok(PlaytimePolicy {
        afk_minutes,
        foreground_only,
    })
}

#[tauri::command]
pub async fn playtime_policy_get(
    app: AppHandle,
    state: tauri::State<'_, PlaytimePolicyState>,
) -> CmdResult<PlaytimePolicy> {
    let db = pool(&app).await?;
    let policy = read_policy_from_db(&db).await?;
    state.apply(policy);
    Ok(policy)
}

#[tauri::command]
pub async fn playtime_policy_set(
    app: AppHandle,
    state: tauri::State<'_, PlaytimePolicyState>,
    afk_minutes: u64,
    foreground_only: bool,
) -> CmdResult<PlaytimePolicy> {
    let policy = PlaytimePolicy {
        afk_minutes: afk_minutes.min(240),
        foreground_only,
    };
    let db = pool(&app).await?;
    settings_set_impl(&db, AFK_MINUTES_KEY, Some(policy.afk_minutes.to_string())).await?;
    settings_set_impl(
        &db,
        FOREGROUND_ONLY_KEY,
        Some(if policy.foreground_only { "true" } else { "false" }.to_string()),
    )
    .await?;
    state.apply(policy);
    Ok(policy)
}

pub fn spawn_startup(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let Ok(db) = pool(&app).await else { return };
        if let Ok(policy) = read_policy_from_db(&db).await {
            app.state::<PlaytimePolicyState>().apply(policy);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pause_logic_respects_afk_threshold_and_foreground_flag() {
        let disabled = PlaytimePolicy::default();
        assert!(!should_pause_from_signals(disabled, Some(999_999), Some(false)));

        let afk_5 = PlaytimePolicy { afk_minutes: 5, foreground_only: false };
        assert!(!should_pause_from_signals(afk_5, Some(299_999), Some(false)));
        assert!(should_pause_from_signals(afk_5, Some(300_000), Some(true)));

        let fg_only = PlaytimePolicy { afk_minutes: 0, foreground_only: true };
        assert!(!should_pause_from_signals(fg_only, Some(0), Some(true)));
        assert!(should_pause_from_signals(fg_only, Some(0), Some(false)));
    }
}
