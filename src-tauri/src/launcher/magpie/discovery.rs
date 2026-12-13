use super::*;

// ---------------------------------------------------------------------------
// Path discovery
// ---------------------------------------------------------------------------

/// A user-chosen path is only trusted when it still points at a file.
pub(super) fn custom_path(custom: Option<&str>) -> Option<PathBuf> {
    custom
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .filter(|path| path.is_file())
}

/// Normalise an executable path for identity comparison.
///
/// Windows paths are case-insensitive, and `QueryFullProcessImageNameW` may hand
/// back the `\\?\` extended-length form, so both sides are compared as lowercase
/// text with that prefix removed (it marks the spelling, not the file).
pub(super) fn normalize_exe_path(path: &Path) -> String {
    let mut text = path.to_string_lossy().into_owned();
    for prefix in [r"\\?\", r"\??\"] {
        if let Some(stripped) = text.strip_prefix(prefix) {
            text = stripped.to_string();
            break;
        }
    }
    text.replace('/', r"\").to_ascii_lowercase()
}

/// Append `path` unless an equivalent spelling is already listed.
pub(super) fn push_unique(paths: &mut Vec<PathBuf>, path: PathBuf) {
    if !paths
        .iter()
        .any(|existing| normalize_exe_path(existing) == normalize_exe_path(&path))
    {
        paths.push(path);
    }
}

/// Every well-known install location that holds a real `Magpie.exe`.
///
/// [`detect`] only needs the first hit, but the process-identity check needs the
/// whole set: a Magpie started from a different known install is still ours.
pub(super) fn detect_all() -> Vec<PathBuf> {
    let mut found = Vec::new();
    if let Some(value) = std::env::var_os("MAGPIE_PATH") {
        let value = PathBuf::from(value);
        if value.is_file() {
            push_unique(&mut found, value.clone());
        }
        let nested = value.join(EXE_NAME);
        if nested.is_file() {
            push_unique(&mut found, nested);
        }
    }

    let mut candidates = Vec::new();
    if let Some(root) = std::env::var_os("LOCALAPPDATA") {
        candidates.push(PathBuf::from(&root).join("Programs").join("Magpie").join(EXE_NAME));
        candidates.push(PathBuf::from(&root).join("Magpie").join(EXE_NAME));
    }
    if let Some(root) = std::env::var_os("ProgramFiles") {
        candidates.push(PathBuf::from(root).join("Magpie").join(EXE_NAME));
    }
    if let Some(root) = std::env::var_os("ProgramFiles(x86)") {
        candidates.push(PathBuf::from(root).join("Magpie").join(EXE_NAME));
    }
    if let Some(root) = std::env::var_os("APPDATA") {
        candidates.push(PathBuf::from(root).join("Magpie").join(EXE_NAME));
    }
    for candidate in candidates {
        if candidate.is_file() {
            push_unique(&mut found, candidate);
        }
    }
    found
}

/// Well-known install locations, in priority order.
///
/// Portable copies extracted anywhere else are covered by the running-process
/// lookup: a portable Magpie that is already running reports its own path, and
/// the frontend persists that value so the next cold start knows where it is.
pub(super) fn detect() -> Option<PathBuf> {
    detect_all().into_iter().next()
}

/// Paths this app legitimately manages or knows as a real Magpie install.
///
/// The executable *name* alone is ambiguous — other software also ships a
/// `Magpie.exe` (an agent manager, for instance). A running process therefore
/// only counts as this app's Magpie when its image path is one of these, so an
/// unrelated `Magpie.exe` is neither reported as running, nor started over, nor
/// terminated by `magpie_quit`.
pub(super) fn managed_magpie_paths(app: Option<&AppHandle>, custom: Option<&str>) -> Vec<PathBuf> {
    let mut managed = Vec::new();
    // Only an already-unpacked bundled copy can be running, so probing the file
    // keeps this check free of the extraction side effect.
    if let Some(path) = app.and_then(bundled_exe_if_present) {
        push_unique(&mut managed, path);
    }
    if let Some(path) = custom_path(custom) {
        push_unique(&mut managed, path);
    }
    for path in detect_all() {
        push_unique(&mut managed, path);
    }
    managed
}

/// Does this `Magpie.exe` process belong to this app?
///
/// A readable image path decides it: matching one of `managed` means ours, any
/// other path is someone else's same-named program. An unreadable path (an
/// elevated Magpie refuses the query) is treated as ours on purpose — assuming
/// "running" is the safe side, because it prevents a duplicate start and still
/// lets `magpie_quit` try.
pub(super) fn is_ours(process: &RunningProcess, managed: &[PathBuf]) -> bool {
    let Some(path) = process.path.as_deref() else {
        return true;
    };
    let identity = normalize_exe_path(path);
    managed
        .iter()
        .any(|candidate| normalize_exe_path(candidate) == identity)
}

/// Drop same-named processes that are not this app's Magpie.
pub(super) fn our_processes(running: Vec<RunningProcess>, managed: &[PathBuf]) -> Vec<RunningProcess> {
    running
        .into_iter()
        .filter(|process| is_ours(process, managed))
        .collect()
}

/// Is the user asking for their own `Magpie.exe` instead of the bundled copy?
///
/// Anything that is not explicitly `"custom"` resolves to the bundled release,
/// so a fresh install and a corrupted settings row both behave predictably.
pub(super) fn is_custom_source(source: Option<&str>) -> bool {
    source
        .map(str::trim)
        .is_some_and(|value| value.eq_ignore_ascii_case("custom"))
}

// ---------------------------------------------------------------------------
// Bundled release
// ---------------------------------------------------------------------------

/// Unpack the embedded Magpie release into `directory` and return `Magpie.exe`.
///
/// Files that already exist are left alone — that keeps a user-replaced effect
/// or a Magpie self-update intact, and makes repeated calls cheap. The only
/// exception is a missing file (e.g. after an interrupted first extraction),
/// which is written again on the next call.
pub(super) fn extract_to(directory: &Path) -> CmdResult<PathBuf> {
    let _guard = EXTRACTION
        .lock()
        .map_err(|_| CmdError("内置 Magpie 初始化锁不可用".into()))?;
    std::fs::create_dir_all(directory)
        .map_err(|error| CmdError(format!("无法准备内置 Magpie：{error}")))?;
    for (relative, bytes) in BUNDLED_FILES {
        let path = directory.join(relative);
        if path.is_file() {
            continue;
        }
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|error| CmdError(format!("无法准备内置 Magpie 目录：{error}")))?;
        }
        std::fs::write(&path, bytes)
            .map_err(|error| CmdError(format!("内置 Magpie 文件准备失败 {relative}：{error}")))?;
    }
    Ok(directory.join(EXE_NAME))
}

/// Directory the bundled release unpacks into.
fn bundled_directory(app: &AppHandle) -> CmdResult<PathBuf> {
    Ok(app
        .path()
        .app_local_data_dir()
        .map_err(|error| CmdError(error.to_string()))?
        .join("tools")
        .join("magpie")
        .join(BUNDLED_VERSION))
}

/// Path of the bundled `Magpie.exe`, extracting the release on first use.
///
/// Lives under the app-local data directory rather than next to the executable:
/// Magpie writes its cache and logs beside itself, and an installed app's own
/// directory may be read-only for a standard user.
pub fn bundled_path(app: &AppHandle) -> CmdResult<PathBuf> {
    extract_to(&bundled_directory(app)?)
}

/// Bundled `Magpie.exe` when it is already unpacked, without extracting.
///
/// Process identity checks must stay cheap and free of side effects: a bundled
/// process can only exist after some earlier launch unpacked the release.
fn bundled_exe_if_present(app: &AppHandle) -> Option<PathBuf> {
    let exe = bundled_directory(app).ok()?.join(EXE_NAME);
    exe.is_file().then_some(exe)
}
