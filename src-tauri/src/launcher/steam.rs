//! Steam game detection and Windows Steam runtime state probes.
//!
//! Steam games commonly exit immediately on direct launch (`SteamAPI_RestartAppIfNecessary`
//! or SteamStub DRM) so `steam.exe` can relaunch them outside our Job Object, sometimes
//! after a Steam Cloud sync delay or through a different executable inside the same game
//! folder. This module identifies Steam installations and reads Steam's per-AppID registry
//! state on Windows without adding external dependencies.

use std::collections::VecDeque;
use std::path::{Component, Path, PathBuf};

/// Static metadata inferred from a game's installation layout.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct SteamContext {
    /// Root folder of this specific Steam game (never widened to `steamapps\common`).
    pub game_dir: PathBuf,
    /// Steam AppID when found in `steam_appid.txt` or `steamapps\appmanifest_*.acf`.
    pub app_id: Option<u32>,
}

/// Live Steam runtime state for a known AppID.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(super) struct SteamAppState {
    pub steam_running: bool,
    pub app_running: bool,
    pub app_updating: bool,
}

/// Steam client processes that must never be mistaken for a game or killed when
/// stopping a game.
pub(super) fn is_steam_client_process_name(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "steam.exe"
            | "steamwebhelper.exe"
            | "steamservice.exe"
            | "gameoverlayui.exe"
            | "gameoverlayui64.exe"
            | "steamerrorreporter.exe"
            | "steamerrorreporter64.exe"
            | "streaming_client.exe"
    )
}

/// Process names that legitimately spawn relaunched Steam games.
pub(super) fn is_steam_launcher_parent_name(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "steam.exe" | "steamservice.exe"
    )
}

/// Windows system host / error-reporting child processes automatically attached
/// to console or crashing processes that must never be tracked as the game.
pub(super) fn is_ignored_system_child_name(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "conhost.exe"
            | "openconsole.exe"
            | "werfault.exe"
            | "wermgr.exe"
            | "dwwin.exe"
    )
}

/// Non-game helper executables inside a game folder (crash reporters,
/// redistributables, uninstallers) that should not be adopted as a fallback
/// game process. Never used to reject the user's explicitly configured `exe_path`.
pub(super) fn is_ignored_game_helper_exe(path: &Path) -> bool {
    let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
        return false;
    };
    let lower = stem.to_ascii_lowercase();
    const FRAGMENTS: &[&str] = &[
        "crashhandler",
        "crashreport",
        "bugreport",
        "bsndrpt",
        "player_crash",
        "vcredist",
        "vc_redist",
        "dxsetup",
        "dxwebsetup",
        "ue4prereq",
        "ueprereq",
        "dotnetfx",
    ];
    if FRAGMENTS.iter().any(|frag| lower.contains(frag)) {
        return true;
    }
    lower.starts_with("unins") || lower.starts_with("uninst")
}

/// Detect whether a launch target belongs to a Steam game.
pub(super) fn detect_steam_context(
    exe_path: &Path,
    install_path: Option<&Path>,
) -> Option<SteamContext> {
    if let Some((steamapps_dir, game_dir, folder_name)) =
        find_steamapps_common_root(exe_path).or_else(|| install_path.and_then(find_steamapps_common_root))
    {
        let exe_dir = exe_path.parent();
        let app_id = exe_dir
            .and_then(read_steam_appid_txt)
            .or_else(|| read_steam_appid_txt(&game_dir))
            .or_else(|| find_appid_from_manifests(&steamapps_dir, &folder_name));
        return Some(SteamContext { game_dir, app_id });
    }

    // Fallback for Steam games moved out of `steamapps\common` (or accessed via
    // a junction/symlink): look for `steam_appid.txt` or `steam_api*.dll`.
    let exe_dir = exe_path.parent()?;
    let game_dir = safe_game_dir(exe_dir, install_path);
    if let Some(app_id) = read_steam_appid_txt(exe_dir).or_else(|| read_steam_appid_txt(&game_dir))
    {
        return Some(SteamContext {
            game_dir,
            app_id: Some(app_id),
        });
    }
    if has_steamworks_marker(exe_dir) || (game_dir != exe_dir && has_steamworks_marker(&game_dir)) {
        return Some(SteamContext {
            game_dir,
            app_id: None,
        });
    }
    None
}

/// Extract `(steamapps_dir, steamapps/common/<GameFolder>, <GameFolder>)` when
/// `path` lies inside a standard Steam library layout.
fn find_steamapps_common_root(path: &Path) -> Option<(PathBuf, PathBuf, String)> {
    let components: Vec<Component<'_>> = path.components().collect();
    for idx in 0..components.len().saturating_sub(2) {
        let Component::Normal(steamapps) = components[idx] else {
            continue;
        };
        let Component::Normal(common) = components[idx + 1] else {
            continue;
        };
        let Component::Normal(game_folder) = components[idx + 2] else {
            continue;
        };
        if steamapps.eq_ignore_ascii_case("steamapps") && common.eq_ignore_ascii_case("common") {
            let mut steamapps_dir = PathBuf::new();
            for component in &components[..=idx] {
                steamapps_dir.push(component.as_os_str());
            }
            let game_dir = steamapps_dir.join(common).join(game_folder);
            return Some((
                steamapps_dir,
                game_dir,
                game_folder.to_string_lossy().into_owned(),
            ));
        }
    }
    None
}

fn safe_game_dir(exe_dir: &Path, install_path: Option<&Path>) -> PathBuf {
    let Some(install) = install_path.filter(|dir| dir.is_dir()) else {
        return exe_dir.to_path_buf();
    };
    // Guard against misconfigured collection roots (e.g. `C:\` or `...\common`).
    if install.parent().is_none() {
        return exe_dir.to_path_buf();
    }
    if let Some(name) = install.file_name().and_then(|n| n.to_str()) {
        if name.eq_ignore_ascii_case("common") || name.eq_ignore_ascii_case("steamapps") {
            return exe_dir.to_path_buf();
        }
    }
    let canon_exe = std::fs::canonicalize(exe_dir).ok();
    let canon_install = std::fs::canonicalize(install).ok();
    if let (Some(exe_c), Some(install_c)) = (canon_exe, canon_install) {
        if exe_c.starts_with(&install_c) {
            return install.to_path_buf();
        }
    } else if exe_dir.starts_with(install) {
        return install.to_path_buf();
    }
    exe_dir.to_path_buf()
}

fn read_steam_appid_txt(dir: &Path) -> Option<u32> {
    let text = std::fs::read_to_string(dir.join("steam_appid.txt")).ok()?;
    let first = text
        .trim_start_matches('\u{feff}')
        .split_whitespace()
        .next()?;
    let id: u32 = first.parse().ok()?;
    (id > 0).then_some(id)
}

fn find_appid_from_manifests(steamapps_dir: &Path, folder_name: &str) -> Option<u32> {
    let entries = std::fs::read_dir(steamapps_dir).ok()?;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        let lower = name_str.to_ascii_lowercase();
        if !lower.starts_with("appmanifest_") || !lower.ends_with(".acf") {
            continue;
        }
        let Ok(content) = std::fs::read_to_string(entry.path()) else {
            continue;
        };
        if let Some((installdir, app_id)) = parse_appmanifest(&content) {
            if installdir.eq_ignore_ascii_case(folder_name) {
                return Some(app_id);
            }
        }
    }
    None
}

/// Parse `"appid"` and `"installdir"` from a Steam `appmanifest_*.acf` VDF file.
pub(super) fn parse_appmanifest(content: &str) -> Option<(String, u32)> {
    let mut app_id: Option<u32> = None;
    let mut installdir: Option<String> = None;
    for line in content.lines() {
        let Some((key, value)) = parse_vdf_kv_line(line) else {
            continue;
        };
        if key.eq_ignore_ascii_case("appid") {
            if let Ok(id) = value.trim().parse::<u32>()
                && id > 0
            {
                app_id = Some(id);
            }
        } else if key.eq_ignore_ascii_case("installdir") && !value.trim().is_empty() {
            installdir = Some(value);
        }
        if app_id.is_some() && installdir.is_some() {
            break;
        }
    }
    Some((installdir?, app_id?))
}

fn parse_vdf_kv_line(line: &str) -> Option<(String, String)> {
    let mut chars = line.chars().peekable();
    let key = next_quoted_token(&mut chars)?;
    let value = next_quoted_token(&mut chars)?;
    Some((key, value))
}

fn next_quoted_token(chars: &mut std::iter::Peekable<std::str::Chars<'_>>) -> Option<String> {
    while let Some(&ch) = chars.peek() {
        if ch == '"' {
            chars.next();
            break;
        }
        if !ch.is_whitespace() {
            return None;
        }
        chars.next();
    }
    let mut out = String::new();
    let mut closed = false;
    while let Some(ch) = chars.next() {
        if ch == '\\' {
            if let Some(escaped) = chars.next() {
                out.push(escaped);
            }
            continue;
        }
        if ch == '"' {
            closed = true;
            break;
        }
        out.push(ch);
    }
    closed.then_some(out)
}

/// Bounded scan for `steam_api.dll` / `steam_api64.dll` in `root` and shallow
/// engine plugin subdirectories (Unity `*_Data/Plugins`, Unreal `Binaries`, `bin`, etc.).
fn has_steamworks_marker(root: &Path) -> bool {
    const MAX_DEPTH: usize = 3;
    const MAX_ENTRIES: usize = 300;
    let mut queue = VecDeque::new();
    queue.push_back((root.to_path_buf(), 0usize));
    let mut visited = 0usize;
    while let Some((dir, depth)) = queue.pop_front() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            visited += 1;
            if visited > MAX_ENTRIES {
                return false;
            }
            let name = entry.file_name();
            let lower = name.to_string_lossy().to_ascii_lowercase();
            if matches!(
                lower.as_str(),
                "steam_api.dll" | "steam_api64.dll" | "steam_appid.txt"
            ) {
                return true;
            }
            if depth < MAX_DEPTH
                && entry.file_type().is_ok_and(|ft| ft.is_dir())
                && is_plausible_steam_subdir(&lower)
            {
                queue.push_back((entry.path(), depth + 1));
            }
        }
    }
    false
}

fn is_plausible_steam_subdir(lower_name: &str) -> bool {
    lower_name.ends_with("_data")
        || matches!(
            lower_name,
            "bin"
                | "binaries"
                | "engine"
                | "plugins"
                | "win32"
                | "win64"
                | "x86"
                | "x64"
                | "x86_64"
                | "thirdparty"
                | "steamworks"
                | "lib"
                | "libs"
                | "game"
        )
}

#[cfg(windows)]
pub(super) fn query_app_state(app_id: u32, steam_running: bool) -> SteamAppState {
    if !steam_running {
        return SteamAppState::default();
    }
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::ptr::null_mut;
    use windows_sys::Win32::Foundation::ERROR_SUCCESS;
    use windows_sys::Win32::System::Registry::{
        HKEY, HKEY_CURRENT_USER, KEY_READ, REG_DWORD, RegCloseKey, RegOpenKeyExW, RegQueryValueExW,
    };

    fn wide(value: &str) -> Vec<u16> {
        OsStr::new(value)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    fn read_dword(key: HKEY, name: &str) -> Option<u32> {
        let wide_name = wide(name);
        let mut kind = 0u32;
        let mut data = 0u32;
        let mut size = std::mem::size_of::<u32>() as u32;
        let status = unsafe {
            RegQueryValueExW(
                key,
                wide_name.as_ptr(),
                null_mut(),
                &mut kind,
                (&mut data as *mut u32).cast(),
                &mut size,
            )
        };
        (status == ERROR_SUCCESS && kind == REG_DWORD && size == 4).then_some(data)
    }

    let subkey = wide(&format!(r"Software\Valve\Steam\Apps\{app_id}"));
    let mut key: HKEY = null_mut();
    let status = unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, subkey.as_ptr(), 0, KEY_READ, &mut key) };
    if status != ERROR_SUCCESS || key.is_null() {
        return SteamAppState {
            steam_running,
            app_running: false,
            app_updating: false,
        };
    }
    let app_running = read_dword(key, "Running").is_some_and(|v| v != 0);
    let app_updating = read_dword(key, "Updating").is_some_and(|v| v != 0);
    unsafe { RegCloseKey(key) };
    SteamAppState {
        steam_running,
        app_running,
        app_updating,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_steamapps_common_and_extracts_appid_from_manifest() {
        let root = tempfile::tempdir().unwrap();
        let steamapps = root.path().join("SteamLibrary").join("steamapps");
        let game_dir = steamapps.join("common").join("ATRI -My Dear Moments-");
        let nested = game_dir.join("bin");
        std::fs::create_dir_all(&nested).unwrap();
        let exe = nested.join("ATRI.exe");
        std::fs::write(&exe, b"stub").unwrap();
        std::fs::write(
            steamapps.join("appmanifest_111111.acf"),
            "\"AppState\"\n{\n\t\"appid\"\t\t\"111111\"\n\t\"installdir\"\t\t\"OtherGame\"\n}\n",
        )
        .unwrap();
        std::fs::write(
            steamapps.join("appmanifest_1230140.acf"),
            "\"AppState\"\n{\n\t\"appid\"\t\t\"1230140\"\n\t\"name\"\t\t\"ATRI\"\n\t\"installdir\"\t\t\"atri -my dear moments-\"\n}\n",
        )
        .unwrap();

        let detected = detect_steam_context(&exe, Some(&game_dir)).unwrap();
        assert_eq!(detected.game_dir, game_dir);
        assert_eq!(detected.app_id, Some(1230140));
    }

    #[test]
    fn steam_appid_txt_takes_priority_and_detects_moved_steam_games() {
        let root = tempfile::tempdir().unwrap();
        let game_dir = root.path().join("Games").join("MovedVN");
        std::fs::create_dir_all(&game_dir).unwrap();
        let exe = game_dir.join("game.exe");
        std::fs::write(&exe, b"stub").unwrap();
        std::fs::write(game_dir.join("steam_appid.txt"), "\u{feff}480\r\n").unwrap();

        let detected = detect_steam_context(&exe, Some(&game_dir)).unwrap();
        assert_eq!(detected.game_dir, game_dir);
        assert_eq!(detected.app_id, Some(480));
    }

    #[test]
    fn detects_nested_unity_steam_api_dll_and_ignores_non_steam_games() {
        let root = tempfile::tempdir().unwrap();
        let unity_dir = root.path().join("UnityVN");
        let plugins = unity_dir.join("UnityVN_Data").join("Plugins").join("x86_64");
        std::fs::create_dir_all(&plugins).unwrap();
        let unity_exe = unity_dir.join("UnityVN.exe");
        std::fs::write(&unity_exe, b"stub").unwrap();
        std::fs::write(plugins.join("steam_api64.dll"), b"dll").unwrap();

        let detected = detect_steam_context(&unity_exe, Some(&unity_dir)).unwrap();
        assert_eq!(detected.game_dir, unity_dir);
        assert_eq!(detected.app_id, None);

        let regular_dir = root.path().join("RegularGalgame");
        std::fs::create_dir_all(&regular_dir).unwrap();
        let regular_exe = regular_dir.join("game.exe");
        std::fs::write(&regular_exe, b"stub").unwrap();
        assert!(detect_steam_context(&regular_exe, Some(&regular_dir)).is_none());
    }

    #[test]
    fn helper_exe_filter_skips_crash_handlers_but_keeps_games() {
        assert!(is_ignored_game_helper_exe(Path::new("UnityCrashHandler64.exe")));
        assert!(is_ignored_game_helper_exe(Path::new("CrashReportClient.exe")));
        assert!(is_ignored_game_helper_exe(Path::new("unins000.exe")));
        assert!(is_ignored_game_helper_exe(Path::new("vc_redist.x64.exe")));
        assert!(!is_ignored_game_helper_exe(Path::new("Launcher.exe")));
        assert!(!is_ignored_game_helper_exe(Path::new("ATRI.exe")));
        assert!(!is_ignored_game_helper_exe(Path::new("SiglusEngine.exe")));
    }

    #[test]
    fn steam_client_and_launcher_name_classification() {
        assert!(is_steam_client_process_name("steam.exe"));
        assert!(is_steam_client_process_name("SteamWebHelper.exe"));
        assert!(is_steam_client_process_name("GameOverlayUI.exe"));
        assert!(!is_steam_client_process_name("game.exe"));
        assert!(is_steam_launcher_parent_name("steam.exe"));
        assert!(is_steam_launcher_parent_name("SteamService.exe"));
        assert!(!is_steam_launcher_parent_name("steamwebhelper.exe"));
    }
}
