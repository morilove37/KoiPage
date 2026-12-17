//! True Boss Key — hides KoiPage (and tracked game windows) and mutes
//! tracked game audio sessions on a global hotkey; second press restores.

use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use super::error::{CmdError, CmdResult};
use super::games::pool;
use super::hotkey::{Hotkey, describe, parse};
use super::settings::{settings_get_impl, settings_set_impl};

pub const BOSS_KEY_ENABLED_KEY: &str = "boss_key_enabled";
pub const BOSS_KEY_SPEC_KEY: &str = "boss_key_spec";
pub const BOSS_KEY_HIDE_GAME_KEY: &str = "boss_key_hide_game";
pub const BOSS_KEY_MUTE_AUDIO_KEY: &str = "boss_key_mute_audio";
pub const DEFAULT_BOSS_KEY_SPEC: &str = "Alt+Shift+B";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BossKeySettings {
    pub enabled: bool,
    pub spec: String,
    pub error: Option<String>,
    pub hide_game: bool,
    pub mute_audio: bool,
    pub active: bool,
}

#[derive(Default)]
struct BossKeyInner {
    registration: Option<Registration>,
    last_error: Option<String>,
    hide_game: bool,
    mute_audio: bool,
    active: bool,
    hid_main: bool,
    hid_overlay: bool,
    hidden_hwnds: Vec<isize>,
    muted_pids: Vec<u32>,
}

pub struct BossKeyState(Mutex<BossKeyInner>);

impl Default for BossKeyState {
    fn default() -> Self {
        Self(Mutex::new(BossKeyInner {
            hide_game: true,
            mute_audio: true,
            ..BossKeyInner::default()
        }))
    }
}

struct Registration {
    #[cfg(windows)]
    thread_id: u32,
}

impl Registration {
    fn stop(self) {
        #[cfg(windows)]
        {
            use windows_sys::Win32::UI::WindowsAndMessaging::{PostThreadMessageW, WM_QUIT};
            // SAFETY: posting WM_QUIT to our own hotkey message-pump thread.
            unsafe { PostThreadMessageW(self.thread_id, WM_QUIT, 0, 0) };
        }
    }
}

fn flag_bool(raw: Option<String>, default: bool) -> bool {
    match raw.as_deref().map(str::trim).map(str::to_ascii_lowercase).as_deref() {
        Some("1" | "true" | "yes" | "on") => true,
        Some("0" | "false" | "no" | "off") => false,
        _ => default,
    }
}

#[cfg(windows)]
mod win_boss {
    use std::ffi::c_void;
    use std::ptr;

    use windows_sys::Win32::Foundation::{HWND, LPARAM};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowThreadProcessId, IsWindow, IsWindowVisible, SW_HIDE, SW_SHOW,
        ShowWindow,
    };

    pub fn hide_windows_for_pids(pids: &[u32]) -> Vec<isize> {
        struct Search<'a> {
            pids: &'a [u32],
            hidden: Vec<isize>,
        }
        unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> i32 {
            let search = unsafe { &mut *(lparam as *mut Search<'_>) };
            if unsafe { IsWindowVisible(hwnd) } == 0 {
                return 1;
            }
            let mut pid = 0u32;
            unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
            if pid != 0 && search.pids.contains(&pid) {
                unsafe { ShowWindow(hwnd, SW_HIDE) };
                search.hidden.push(hwnd as isize);
            }
            1
        }
        if pids.is_empty() {
            return Vec::new();
        }
        let mut state = Search {
            pids,
            hidden: Vec::new(),
        };
        unsafe { EnumWindows(Some(enum_proc), (&mut state as *mut Search<'_>) as LPARAM) };
        state.hidden
    }

    pub fn restore_windows(hwnds: Vec<isize>) {
        for raw in hwnds {
            let hwnd = raw as HWND;
            if unsafe { IsWindow(hwnd) } != 0 {
                unsafe { ShowWindow(hwnd, SW_SHOW) };
            }
        }
    }

    #[repr(C)]
    #[allow(non_snake_case)]
    struct Guid {
        data1: u32,
        data2: u16,
        data3: u16,
        data4: [u8; 8],
    }

    const CLSID_MM_DEVICE_ENUMERATOR: Guid = Guid {
        data1: 0xBCDE0395,
        data2: 0xE52F,
        data3: 0x467C,
        data4: [0x8E, 0x3D, 0xC4, 0x57, 0x92, 0x91, 0x69, 0x2E],
    };
    const IID_IMM_DEVICE_ENUMERATOR: Guid = Guid {
        data1: 0xA95664D2,
        data2: 0x9614,
        data3: 0x4F35,
        data4: [0xA7, 0x46, 0xDE, 0x8D, 0xB6, 0x36, 0x17, 0xE6],
    };
    const IID_IAUDIO_SESSION_MANAGER2: Guid = Guid {
        data1: 0x77AA99A0,
        data2: 0x1BD6,
        data3: 0x484F,
        data4: [0x8B, 0xC7, 0x2C, 0x65, 0x4C, 0x9A, 0x9B, 0x6F],
    };
    const IID_IAUDIO_SESSION_CONTROL2: Guid = Guid {
        data1: 0xBFB7FF88,
        data2: 0x7239,
        data3: 0x4FC9,
        data4: [0x8F, 0xA2, 0x07, 0xC9, 0x50, 0xBE, 0x9C, 0x6D],
    };
    const IID_ISIMPLE_AUDIO_VOLUME: Guid = Guid {
        data1: 0x87CE5498,
        data2: 0x68D6,
        data3: 0x44E5,
        data4: [0x92, 0x15, 0x6D, 0xA4, 0x7E, 0xF8, 0x83, 0xD8],
    };

    const COINIT_APARTMENTTHREADED: u32 = 0x2;
    const CLSCTX_ALL: u32 = 23;
    const RPC_E_CHANGED_MODE: i32 = -2147417850; // 0x80010106

    #[link(name = "ole32")]
    unsafe extern "system" {
        fn CoInitializeEx(pv_reserved: *mut c_void, dw_co_init: u32) -> i32;
        fn CoUninitialize();
        fn CoCreateInstance(
            rclsid: *const Guid,
            p_unk_outer: *mut c_void,
            dw_cls_context: u32,
            riid: *const Guid,
            ppv: *mut *mut c_void,
        ) -> i32;
    }

    #[repr(C)]
    struct ComPtr(*mut *const *const c_void);

    impl ComPtr {
        unsafe fn method<T>(&self, index: usize) -> T {
            let vtable = unsafe { *self.0 };
            let fn_ptr = unsafe { *vtable.add(index) };
            unsafe { std::mem::transmute_copy(&fn_ptr) }
        }
        unsafe fn query_interface(&self, iid: &Guid) -> Option<ComPtr> {
            let qi: unsafe extern "system" fn(*mut c_void, *const Guid, *mut *mut c_void) -> i32 =
                unsafe { self.method(0) };
            let mut out: *mut c_void = ptr::null_mut();
            let hr = unsafe { qi(self.0.cast(), iid, &mut out) };
            if hr >= 0 && !out.is_null() {
                Some(ComPtr(out.cast()))
            } else {
                None
            }
        }
    }

    impl Drop for ComPtr {
        fn drop(&mut self) {
            if !self.0.is_null() {
                let release: unsafe extern "system" fn(*mut c_void) -> u32 =
                    unsafe { self.method(2) };
                unsafe { release(self.0.cast()) };
            }
        }
    }

    struct ComGuard(bool);
    impl Drop for ComGuard {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }

    pub fn set_pids_muted(pids: &[u32], mute: bool) -> Vec<u32> {
        let mut changed = Vec::new();
        if pids.is_empty() {
            return changed;
        }
        let hr_init = unsafe { CoInitializeEx(ptr::null_mut(), COINIT_APARTMENTTHREADED) };
        if hr_init < 0 && hr_init != RPC_E_CHANGED_MODE {
            return changed;
        }
        let _com_guard = ComGuard(hr_init >= 0);

        let mut enum_raw: *mut c_void = ptr::null_mut();
        let hr = unsafe {
            CoCreateInstance(
                &CLSID_MM_DEVICE_ENUMERATOR,
                ptr::null_mut(),
                CLSCTX_ALL,
                &IID_IMM_DEVICE_ENUMERATOR,
                &mut enum_raw,
            )
        };
        if hr < 0 || enum_raw.is_null() {
            return changed;
        }
        let enumerator = ComPtr(enum_raw.cast());

        let get_default: unsafe extern "system" fn(*mut c_void, u32, u32, *mut *mut c_void) -> i32 =
            unsafe { enumerator.method(4) };
        let mut device_raw: *mut c_void = ptr::null_mut();
        if unsafe { get_default(enumerator.0.cast(), 0, 0, &mut device_raw) } < 0
            || device_raw.is_null()
        {
            return changed;
        }
        let device = ComPtr(device_raw.cast());

        let activate: unsafe extern "system" fn(
            *mut c_void,
            *const Guid,
            u32,
            *mut c_void,
            *mut *mut c_void,
        ) -> i32 = unsafe { device.method(3) };
        let mut mgr_raw: *mut c_void = ptr::null_mut();
        if unsafe {
            activate(
                device.0.cast(),
                &IID_IAUDIO_SESSION_MANAGER2,
                CLSCTX_ALL,
                ptr::null_mut(),
                &mut mgr_raw,
            )
        } < 0
            || mgr_raw.is_null()
        {
            return changed;
        }
        let manager = ComPtr(mgr_raw.cast());

        let get_sessions: unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> i32 =
            unsafe { manager.method(5) };
        let mut sessions_raw: *mut c_void = ptr::null_mut();
        if unsafe { get_sessions(manager.0.cast(), &mut sessions_raw) } < 0
            || sessions_raw.is_null()
        {
            return changed;
        }
        let sessions = ComPtr(sessions_raw.cast());

        let get_count: unsafe extern "system" fn(*mut c_void, *mut i32) -> i32 =
            unsafe { sessions.method(3) };
        let get_session: unsafe extern "system" fn(*mut c_void, i32, *mut *mut c_void) -> i32 =
            unsafe { sessions.method(4) };
        let mut count = 0i32;
        if unsafe { get_count(sessions.0.cast(), &mut count) } < 0 {
            return changed;
        }

        for idx in 0..count {
            let mut ctrl_raw: *mut c_void = ptr::null_mut();
            if unsafe { get_session(sessions.0.cast(), idx, &mut ctrl_raw) } < 0 || ctrl_raw.is_null()
            {
                continue;
            }
            let ctrl = ComPtr(ctrl_raw.cast());
            let Some(ctrl2) = (unsafe { ctrl.query_interface(&IID_IAUDIO_SESSION_CONTROL2) }) else {
                continue;
            };
            let get_pid: unsafe extern "system" fn(*mut c_void, *mut u32) -> i32 =
                unsafe { ctrl2.method(14) };
            let mut session_pid = 0u32;
            if unsafe { get_pid(ctrl2.0.cast(), &mut session_pid) } < 0
                || !pids.contains(&session_pid)
            {
                continue;
            }
            let Some(vol) = (unsafe { ctrl.query_interface(&IID_ISIMPLE_AUDIO_VOLUME) }) else {
                continue;
            };
            let get_mute: unsafe extern "system" fn(*mut c_void, *mut i32) -> i32 =
                unsafe { vol.method(6) };
            let set_mute: unsafe extern "system" fn(*mut c_void, i32, *const Guid) -> i32 =
                unsafe { vol.method(5) };
            let mut current_mute = 0i32;
            if unsafe { get_mute(vol.0.cast(), &mut current_mute) } >= 0 {
                let want = if mute { 1 } else { 0 };
                if current_mute != want && unsafe { set_mute(vol.0.cast(), want, ptr::null()) } >= 0
                {
                    if !changed.contains(&session_pid) {
                        changed.push(session_pid);
                    }
                }
            }
        }
        changed
    }
}

pub fn toggle_now(app: &AppHandle) -> CmdResult<bool> {
    let state = app.state::<BossKeyState>();
    let (was_active, hide_game, mute_audio, hid_main, hid_overlay, hidden_hwnds, muted_pids) = {
        let mut guard = state
            .0
            .lock()
            .map_err(|_| CmdError("老板键状态不可用".into()))?;
        (
            guard.active,
            guard.hide_game,
            guard.mute_audio,
            guard.hid_main,
            guard.hid_overlay,
            std::mem::take(&mut guard.hidden_hwnds),
            std::mem::take(&mut guard.muted_pids),
        )
    };

    if !was_active {
        let pids = app
            .state::<crate::launcher::RunningGames>()
            .all_active_pids();
        let mut next_hid_main = false;
        if super::window::is_main_window_visible(app).unwrap_or(false)
            && let Some(main) = app.get_webview_window("main")
        {
            let _ = main.hide();
            next_hid_main = true;
        }
        let mut next_hid_overlay = false;
        if let Some(overlay) = app.get_webview_window("guide-overlay")
            && overlay.is_visible().unwrap_or(false)
        {
            let _ = overlay.hide();
            next_hid_overlay = true;
        }
        #[cfg(windows)]
        let next_hidden_hwnds = if hide_game {
            win_boss::hide_windows_for_pids(&pids)
        } else {
            Vec::new()
        };
        #[cfg(not(windows))]
        let next_hidden_hwnds = Vec::new();

        #[cfg(windows)]
        let next_muted_pids = if mute_audio {
            win_boss::set_pids_muted(&pids, true)
        } else {
            Vec::new()
        };
        #[cfg(not(windows))]
        let next_muted_pids = Vec::new();

        {
            let mut guard = state
                .0
                .lock()
                .map_err(|_| CmdError("老板键状态不可用".into()))?;
            guard.active = true;
            guard.hid_main = next_hid_main;
            guard.hid_overlay = next_hid_overlay;
            guard.hidden_hwnds = next_hidden_hwnds;
            guard.muted_pids = next_muted_pids;
        }
        let _ = app.emit("boss-key-changed", true);
        Ok(true)
    } else {
        #[cfg(windows)]
        {
            win_boss::restore_windows(hidden_hwnds);
            if !muted_pids.is_empty() {
                let _ = win_boss::set_pids_muted(&muted_pids, false);
            }
        }
        if hid_overlay && let Some(overlay) = app.get_webview_window("guide-overlay") {
            let _ = overlay.show();
        }
        if hid_main {
            super::window::show_main_window(app);
        }
        {
            let mut guard = state
                .0
                .lock()
                .map_err(|_| CmdError("老板键状态不可用".into()))?;
            guard.active = false;
            guard.hid_main = false;
            guard.hid_overlay = false;
        }
        let _ = app.emit("boss-key-changed", false);
        Ok(false)
    }
}

#[cfg(windows)]
fn start(app: AppHandle, hotkey: Hotkey) -> CmdResult<Registration> {
    use std::sync::mpsc;
    use windows_sys::Win32::System::Threading::GetCurrentThreadId;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{RegisterHotKey, UnregisterHotKey};
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetMessageW, MSG, WM_HOTKEY};

    const ID: i32 = 0x4B03;
    let (ready, wait) = mpsc::channel::<Result<u32, String>>();
    std::thread::Builder::new()
        .name("koipage-boss-key".into())
        .spawn(move || {
            let registered =
                unsafe { RegisterHotKey(std::ptr::null_mut(), ID, hotkey.modifiers, hotkey.key) };
            if registered == 0 {
                let _ = ready.send(Err("这个老板键组合已被其他程序占用，请换一个组合".to_string()));
                return;
            }
            let thread_id = unsafe { GetCurrentThreadId() };
            let _ = ready.send(Ok(thread_id));
            let mut message: MSG = unsafe { std::mem::zeroed() };
            loop {
                let result = unsafe { GetMessageW(&mut message, std::ptr::null_mut(), 0, 0) };
                if result <= 0 {
                    break;
                }
                if message.message == WM_HOTKEY {
                    if let Err(err) = toggle_now(&app) {
                        crate::app_warn!("[boss-key] toggle failed: {}", err.0);
                    }
                }
            }
            unsafe { UnregisterHotKey(std::ptr::null_mut(), ID) };
        })
        .map_err(|error| CmdError(format!("无法启动老板键线程：{error}")))?;

    match wait.recv_timeout(std::time::Duration::from_secs(5)) {
        Ok(Ok(thread_id)) => Ok(Registration { thread_id }),
        Ok(Err(message)) => Err(CmdError(message)),
        Err(_) => Err(CmdError("老板键注册超时".into())),
    }
}

#[cfg(not(windows))]
fn start(_app: AppHandle, _hotkey: Hotkey) -> CmdResult<Registration> {
    Err(CmdError("老板键目前只在 Windows 上可用".into()))
}

pub fn apply(
    app: &AppHandle,
    state: &BossKeyState,
    enabled: bool,
    spec: &str,
    hide_game: bool,
    mute_audio: bool,
) -> CmdResult<Option<String>> {
    if let Ok(mut guard) = state.0.lock() {
        if let Some(previous) = guard.registration.take() {
            previous.stop();
        }
        guard.last_error = None;
        guard.hide_game = hide_game;
        guard.mute_audio = mute_audio;
    }
    if !enabled {
        return Ok(None);
    }
    let hotkey = parse(spec)?;
    match start(app.clone(), hotkey) {
        Ok(registration) => {
            if let Ok(mut guard) = state.0.lock() {
                guard.registration = Some(registration);
            }
            crate::logging::record(
                "INFO",
                "boss-key",
                &format!("registered {}", describe(hotkey.modifiers, hotkey.display)),
            );
            Ok(None)
        }
        Err(error) => {
            crate::logging::record("WARN", "boss-key", &format!("register failed: {}", error.0));
            let message = error.0;
            if let Ok(mut guard) = state.0.lock() {
                guard.last_error = Some(message.clone());
            }
            Ok(Some(message))
        }
    }
}

#[tauri::command]
pub async fn boss_key_get(
    app: AppHandle,
    state: tauri::State<'_, BossKeyState>,
) -> CmdResult<BossKeySettings> {
    let db = pool(&app).await?;
    let enabled = flag_bool(settings_get_impl(&db, BOSS_KEY_ENABLED_KEY).await?, false);
    let spec = settings_get_impl(&db, BOSS_KEY_SPEC_KEY)
        .await?
        .filter(|value| !value.trim().is_empty())
        .map(super::hotkey::migrate_spec)
        .unwrap_or_else(|| DEFAULT_BOSS_KEY_SPEC.to_string());
    let hide_game = flag_bool(settings_get_impl(&db, BOSS_KEY_HIDE_GAME_KEY).await?, true);
    let mute_audio = flag_bool(settings_get_impl(&db, BOSS_KEY_MUTE_AUDIO_KEY).await?, true);
    let (error, active) = state
        .0
        .lock()
        .map(|guard| (guard.last_error.clone(), guard.active))
        .unwrap_or((None, false));
    Ok(BossKeySettings {
        enabled,
        spec,
        error,
        hide_game,
        mute_audio,
        active,
    })
}

#[tauri::command]
pub async fn boss_key_set(
    app: AppHandle,
    state: tauri::State<'_, BossKeyState>,
    enabled: bool,
    spec: String,
    hide_game: bool,
    mute_audio: bool,
) -> CmdResult<BossKeySettings> {
    let hotkey = if enabled { Some(parse(&spec)?) } else { None };
    let canonical = hotkey
        .map(|value| describe(value.modifiers, value.display))
        .unwrap_or_else(|| spec.trim().to_string());

    let db = pool(&app).await?;
    settings_set_impl(
        &db,
        BOSS_KEY_ENABLED_KEY,
        Some(if enabled { "true" } else { "false" }.into()),
    )
    .await?;
    settings_set_impl(&db, BOSS_KEY_SPEC_KEY, Some(canonical.clone())).await?;
    settings_set_impl(
        &db,
        BOSS_KEY_HIDE_GAME_KEY,
        Some(if hide_game { "true" } else { "false" }.into()),
    )
    .await?;
    settings_set_impl(
        &db,
        BOSS_KEY_MUTE_AUDIO_KEY,
        Some(if mute_audio { "true" } else { "false" }.into()),
    )
    .await?;

    let error = apply(&app, &state, enabled, &canonical, hide_game, mute_audio)?;
    let active = state.0.lock().map(|g| g.active).unwrap_or(false);
    Ok(BossKeySettings {
        enabled,
        spec: canonical,
        error,
        hide_game,
        mute_audio,
        active,
    })
}

#[tauri::command]
pub async fn boss_key_toggle(app: AppHandle) -> CmdResult<bool> {
    toggle_now(&app)
}

pub fn spawn_startup(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let Ok(db) = pool(&app).await else { return };
        let enabled = flag_bool(
            settings_get_impl(&db, BOSS_KEY_ENABLED_KEY).await.ok().flatten(),
            false,
        );
        let hide_game = flag_bool(
            settings_get_impl(&db, BOSS_KEY_HIDE_GAME_KEY).await.ok().flatten(),
            true,
        );
        let mute_audio = flag_bool(
            settings_get_impl(&db, BOSS_KEY_MUTE_AUDIO_KEY).await.ok().flatten(),
            true,
        );
        let spec = settings_get_impl(&db, BOSS_KEY_SPEC_KEY)
            .await
            .ok()
            .flatten()
            .filter(|v| !v.trim().is_empty())
            .map(super::hotkey::migrate_spec)
            .unwrap_or_else(|| DEFAULT_BOSS_KEY_SPEC.to_string());
        let state = app.state::<BossKeyState>();
        if let Err(error) = apply(&app, &state, enabled, &spec, hide_game, mute_audio) {
            crate::app_warn!("[boss-key] startup registration failed: {}", error.0);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_boss_key_spec_parses() {
        let parsed = parse(DEFAULT_BOSS_KEY_SPEC).unwrap();
        assert_eq!(describe(parsed.modifiers, parsed.display), "Alt+Shift+B");
    }

    #[test]
    fn boss_key_state_defaults_safely() {
        let state = BossKeyState::default();
        let guard = state.0.lock().unwrap();
        assert!(guard.hide_game);
        assert!(guard.mute_audio);
        assert!(!guard.active);
    }
}
