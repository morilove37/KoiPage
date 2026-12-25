//! In-game quick screenshot hotkey and per-game screenshot/CG gallery.
//!
//! Captures the active foreground window on Windows using GDI `BitBlt` from the
//! desktop DC (so DirectX/OpenGL games render properly rather than black frames),
//! stores PNGs under `<resource_storage_root>/screenshots/<game_id>/`, and records
//! metadata in `game_screenshots`.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

use serde::Serialize;
use sqlx::{Pool, Sqlite};
use tauri::{AppHandle, Emitter, Manager};

use super::error::{CmdError, CmdResult};
use super::games::pool;
use super::hotkey::{Hotkey, HotkeySettings, describe, parse};
use super::util::now_iso8601;

pub const SCREENSHOT_HOTKEY_ENABLED_KEY: &str = "screenshot_hotkey_enabled";
pub const SCREENSHOT_HOTKEY_SPEC_KEY: &str = "screenshot_hotkey_spec";
pub const DEFAULT_SCREENSHOT_SPEC: &str = "Alt+Shift+S";

static NEXT_FILE_SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Debug, Serialize, PartialEq, Eq, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct GameScreenshot {
    pub id: i64,
    pub game_id: i64,
    pub file_path: String,
    pub caption: String,
    pub spoiler: bool,
    pub created_at: String,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct GameScreenshotWithGame {
    pub id: i64,
    pub game_id: i64,
    pub game_title: String,
    pub file_path: String,
    pub caption: String,
    pub spoiler: bool,
    pub created_at: String,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScreenshotsFeed {
    pub total: i64,
    pub items: Vec<GameScreenshotWithGame>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ScreenshotCapturedEvent {
    game_id: i64,
    id: i64,
    file_path: String,
}

#[derive(Default)]
pub struct ScreenshotHotkeyState(Mutex<(Option<Registration>, Option<String>)>);

struct Registration {
    #[cfg(windows)]
    thread_id: u32,
}

impl Registration {
    fn stop(self) {
        #[cfg(windows)]
        {
            use windows_sys::Win32::UI::WindowsAndMessaging::{PostThreadMessageW, WM_QUIT};
            // SAFETY: posting a quit message to the thread owned by this registration.
            unsafe { PostThreadMessageW(self.thread_id, WM_QUIT, 0, 0) };
        }
    }
}

pub fn screenshots_root(app: &AppHandle) -> CmdResult<PathBuf> {
    Ok(super::resource_storage::root(app)?.join("screenshots"))
}

fn game_screenshots_dir(app: &AppHandle, game_id: i64) -> CmdResult<PathBuf> {
    Ok(screenshots_root(app)?.join(game_id.to_string()))
}

fn unique_png_path(dir: &Path) -> PathBuf {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let seq = NEXT_FILE_SEQ.fetch_add(1, Ordering::Relaxed);
    dir.join(format!("shot-{nanos}-{seq}.png"))
}

/// Convert GDI top-down 32-bit BGRA pixels into opaque RGBA pixels.
pub fn bgra_to_rgba(buf: &mut [u8]) {
    for px in buf.chunks_exact_mut(4) {
        px.swap(0, 2);
        px[3] = 255;
    }
}

struct CapturedFrame {
    thumbnail: image::RgbaImage,
    monitor_work: super::screenshot_toast::ScreenRect,
    dpi: u32,
}

struct CapturedScreenshot {
    shot: GameScreenshot,
    toast: super::screenshot_toast::ToastPayload,
}

#[cfg(windows)]
fn query_monitor_metrics(
    hwnd: windows_sys::Win32::Foundation::HWND,
) -> (super::screenshot_toast::ScreenRect, u32) {
    use windows_sys::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromWindow,
    };
    use windows_sys::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXSCREEN, SM_CYSCREEN};

    let hmon = unsafe { MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) };
    let mut work = None;
    if !hmon.is_null() {
        let mut mi: MONITORINFO = unsafe { std::mem::zeroed() };
        mi.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        if unsafe { GetMonitorInfoW(hmon, &mut mi) } != 0 {
            work = Some(super::screenshot_toast::ScreenRect {
                left: mi.rcWork.left,
                top: mi.rcWork.top,
                right: mi.rcWork.right,
                bottom: mi.rcWork.bottom,
            });
        }
    }
    let monitor_work = work.unwrap_or_else(|| {
        let w = unsafe { GetSystemMetrics(SM_CXSCREEN) }.max(640);
        let h = unsafe { GetSystemMetrics(SM_CYSCREEN) }.max(480);
        super::screenshot_toast::ScreenRect {
            left: 0,
            top: 0,
            right: w,
            bottom: h,
        }
    });

    let mut dpi = 96u32;
    if !hmon.is_null() {
        let mut dpi_x = 0u32;
        let mut dpi_y = 0u32;
        if unsafe { GetDpiForMonitor(hmon, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y) } == 0
            && (96..=480).contains(&dpi_x)
        {
            dpi = dpi_x;
        }
    }
    (monitor_work, dpi)
}

#[cfg(windows)]
fn capture_foreground_png(dest: &Path) -> CmdResult<CapturedFrame> {
    use windows_sys::Win32::Foundation::{HWND, RECT};
    use windows_sys::Win32::Graphics::Gdi::{
        BI_RGB, BITMAPINFO, BITMAPINFOHEADER, CAPTUREBLT, CreateCompatibleBitmap,
        CreateCompatibleDC, DIB_RGB_COLORS, DeleteDC, DeleteObject, GetDC, GetDIBits, HDC, HGDIOBJ,
        ReleaseDC, SRCCOPY, SelectObject, BitBlt,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowRect};

    super::screenshot_toast::prepare_for_capture();

    struct ScreenDc(HDC);
    impl Drop for ScreenDc {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { ReleaseDC(std::ptr::null_mut(), self.0) };
            }
        }
    }
    struct MemDc(HDC);
    impl Drop for MemDc {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { DeleteDC(self.0) };
            }
        }
    }
    struct BitmapHandle(HGDIOBJ);
    impl Drop for BitmapHandle {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { DeleteObject(self.0) };
            }
        }
    }

    // SAFETY: Win32 window query for foreground HWND and its bounding rect.
    let hwnd: HWND = unsafe { GetForegroundWindow() };
    if hwnd.is_null() {
        return Err(CmdError("未找到当前前台窗口".into()));
    }
    let (monitor_work, dpi) = query_monitor_metrics(hwnd);
    let mut rect: RECT = unsafe { std::mem::zeroed() };
    if unsafe { GetWindowRect(hwnd, &mut rect) } == 0 {
        return Err(CmdError("无法读取前台窗口区域".into()));
    }

    let width = rect.right - rect.left;
    let height = rect.bottom - rect.top;
    if width <= 0 || height <= 0 || width > 16384 || height > 16384 {
        return Err(CmdError("前台窗口尺寸无效，无法截图".into()));
    }

    let screen_dc = ScreenDc(unsafe { GetDC(std::ptr::null_mut()) });
    if screen_dc.0.is_null() {
        return Err(CmdError("无法获取屏幕绘制上下文".into()));
    }
    let mem_dc = MemDc(unsafe { CreateCompatibleDC(screen_dc.0) });
    if mem_dc.0.is_null() {
        return Err(CmdError("无法创建内存绘制上下文".into()));
    }
    let bitmap = BitmapHandle(unsafe { CreateCompatibleBitmap(screen_dc.0, width, height) });
    if bitmap.0.is_null() {
        return Err(CmdError("无法创建截图位图".into()));
    }

    let previous = unsafe { SelectObject(mem_dc.0, bitmap.0) };
    let blt_ok = unsafe {
        BitBlt(
            mem_dc.0,
            0,
            0,
            width,
            height,
            screen_dc.0,
            rect.left,
            rect.top,
            SRCCOPY | CAPTUREBLT,
        )
    };
    unsafe { SelectObject(mem_dc.0, previous) };
    if blt_ok == 0 {
        return Err(CmdError("截取前台画面失败".into()));
    }

    let mut bmi = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width,
            biHeight: -height, // top-down DIB
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB,
            biSizeImage: 0,
            biXPelsPerMeter: 0,
            biYPelsPerMeter: 0,
            biClrUsed: 0,
            biClrImportant: 0,
        },
        bmiColors: [unsafe { std::mem::zeroed() }],
    };

    let byte_len = (width as usize) * (height as usize) * 4;
    let mut pixels = vec![0u8; byte_len];
    let lines = unsafe {
        GetDIBits(
            mem_dc.0,
            bitmap.0,
            0,
            height as u32,
            pixels.as_mut_ptr().cast(),
            &mut bmi,
            DIB_RGB_COLORS,
        )
    };
    if lines == 0 {
        return Err(CmdError("读取截图像素数据失败".into()));
    }

    bgra_to_rgba(&mut pixels);

    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| CmdError(format!("无法创建截图目录：{e}")))?;
    }
    let image = image::RgbaImage::from_raw(width as u32, height as u32, pixels)
        .ok_or_else(|| CmdError("截图尺寸与像素缓冲不匹配".into()))?;
    image
        .save_with_format(dest, image::ImageFormat::Png)
        .map_err(|e| CmdError(format!("保存截图失败：{e}")))?;

    let layout = super::screenshot_toast::ToastLayout::for_dpi(dpi);
    let thumbnail = super::screenshot_toast::make_thumbnail(&image, layout.thumb_w, layout.thumb_h);
    Ok(CapturedFrame {
        thumbnail,
        monitor_work,
        dpi,
    })
}

#[cfg(not(windows))]
fn capture_foreground_png(_dest: &Path) -> CmdResult<CapturedFrame> {
    Err(CmdError("窗口截图目前仅支持 Windows 平台".into()))
}

#[cfg(windows)]
fn start_hotkey_thread(app: AppHandle, hotkey: Hotkey) -> CmdResult<Registration> {
    use std::sync::mpsc;
    use windows_sys::Win32::System::Threading::GetCurrentThreadId;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{RegisterHotKey, UnregisterHotKey};
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetMessageW, MSG, WM_HOTKEY};

    const ID: i32 = 0x4B02;
    let (ready, wait) = mpsc::channel::<Result<u32, String>>();
    std::thread::Builder::new()
        .name("koipage-screenshot-hotkey".into())
        .spawn(move || {
            let registered = unsafe {
                RegisterHotKey(std::ptr::null_mut(), ID, hotkey.modifiers, hotkey.key)
            };
            if registered == 0 {
                let _ = ready.send(Err("这个截图快捷键已被其他程序占用，请换一个组合".into()));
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
                    let handle = app.clone();
                    tauri::async_runtime::spawn(async move {
                        match capture_into_game(&handle, None).await {
                            Ok(captured) => {
                                super::screenshot_toast::show_saved(captured.toast);
                                let _ = handle.emit(
                                    "screenshot-captured",
                                    ScreenshotCapturedEvent {
                                        game_id: captured.shot.game_id,
                                        id: captured.shot.id,
                                        file_path: captured.shot.file_path,
                                    },
                                );
                            }
                            Err(err) => {
                                crate::app_warn!("[screenshot] hotkey capture failed: {}", err.0);
                                let _ = handle.emit("screenshot-capture-failed", err.0);
                            }
                        }
                    });
                }
            }
            unsafe { UnregisterHotKey(std::ptr::null_mut(), ID) };
        })
        .map_err(|error| CmdError(format!("无法启动截图快捷键线程：{error}")))?;

    match wait.recv_timeout(std::time::Duration::from_secs(5)) {
        Ok(Ok(thread_id)) => Ok(Registration { thread_id }),
        Ok(Err(message)) => Err(CmdError(message)),
        Err(_) => Err(CmdError("截图快捷键注册超时".into())),
    }
}

#[cfg(not(windows))]
fn start_hotkey_thread(_app: AppHandle, _hotkey: Hotkey) -> CmdResult<Registration> {
    Err(CmdError("全局截图快捷键目前仅支持 Windows 平台".into()))
}

pub fn apply(
    app: &AppHandle,
    state: &ScreenshotHotkeyState,
    enabled: bool,
    spec: &str,
) -> CmdResult<Option<String>> {
    if let Ok(mut slot) = state.0.lock() {
        if let Some(prev) = slot.0.take() {
            prev.stop();
        }
        slot.1 = None;
    }
    if !enabled {
        return Ok(None);
    }
    let hotkey = parse(spec)?;
    match start_hotkey_thread(app.clone(), hotkey) {
        Ok(reg) => {
            if let Ok(mut slot) = state.0.lock() {
                slot.0 = Some(reg);
            }
            crate::logging::record(
                "INFO",
                "screenshot",
                &format!(
                    "registered {}",
                    describe(hotkey.modifiers, hotkey.display)
                ),
            );
            Ok(None)
        }
        Err(err) => {
            crate::logging::record("WARN", "screenshot", &format!("register failed: {}", err.0));
            let msg = err.0;
            if let Ok(mut slot) = state.0.lock() {
                slot.1 = Some(msg.clone());
            }
            Ok(Some(msg))
        }
    }
}

pub fn spawn_startup(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let Ok(db) = pool(&app).await else { return };
        let enabled = super::settings::settings_get_impl(&db, SCREENSHOT_HOTKEY_ENABLED_KEY)
            .await
            .ok()
            .flatten()
            .map(|v| v == "true")
            .unwrap_or(false);
        if !enabled {
            return;
        }
        let spec = super::settings::settings_get_impl(&db, SCREENSHOT_HOTKEY_SPEC_KEY)
            .await
            .ok()
            .flatten()
            .filter(|v| !v.trim().is_empty())
            .map(super::hotkey::migrate_spec)
            .unwrap_or_else(|| DEFAULT_SCREENSHOT_SPEC.to_string());
        let state = app.state::<ScreenshotHotkeyState>();
        if let Err(err) = apply(&app, &state, true, &spec) {
            crate::app_warn!("[screenshot] startup registration failed: {}", err.0);
        }
    });
}

fn resolve_target_game_id(app: &AppHandle, requested: Option<i64>) -> CmdResult<i64> {
    if let Some(id) = requested {
        return Ok(id);
    }
    let running = app.state::<crate::launcher::RunningGames>();
    let mut snapshot = running.presence_snapshot()?;
    snapshot.sort_by(|a, b| b.2.cmp(&a.2));
    snapshot
        .first()
        .map(|(game_id, _, _, _)| *game_id)
        .ok_or_else(|| CmdError("当前没有通过恋页启动的运行中游戏".into()))
}

pub(crate) async fn insert_screenshot_row(
    db: &Pool<Sqlite>,
    game_id: i64,
    file_path: &str,
    caption: &str,
    spoiler: bool,
) -> CmdResult<GameScreenshot> {
    let created_at = now_iso8601();
    let res = sqlx::query(
        "INSERT INTO game_screenshots (game_id, file_path, caption, spoiler, created_at)
         VALUES (?, ?, ?, ?, ?)",
    )
    .bind(game_id)
    .bind(file_path)
    .bind(caption)
    .bind(if spoiler { 1 } else { 0 })
    .bind(&created_at)
    .execute(db)
    .await?;

    let id = res.last_insert_rowid();
    Ok(GameScreenshot {
        id,
        game_id,
        file_path: file_path.to_string(),
        caption: caption.to_string(),
        spoiler,
        created_at,
    })
}

async fn capture_into_game(
    app: &AppHandle,
    requested_game_id: Option<i64>,
) -> CmdResult<CapturedScreenshot> {
    let _resources = super::resource_storage::operation_guard()?;
    let game_id = resolve_target_game_id(app, requested_game_id)?;
    let db = pool(app).await?;
    let game_title: Option<String> = sqlx::query_scalar("SELECT title FROM games WHERE id = ?")
        .bind(game_id)
        .fetch_optional(&db)
        .await?;
    let Some(game_title) = game_title else {
        return Err(CmdError("游戏不存在".into()));
    };
    let is_english = super::settings::settings_get_impl(&db, "ui_locale")
        .await
        .ok()
        .flatten()
        .is_some_and(|v| v.trim() == "en");

    let dir = game_screenshots_dir(app, game_id)?;
    let dest = unique_png_path(&dir);
    let dest_for_thread = dest.clone();

    let frame = tauri::async_runtime::spawn_blocking(move || {
        capture_foreground_png(&dest_for_thread)
    })
    .await
    .map_err(|e| CmdError(format!("截图线程异常：{e}")))??;

    let path_str = dest.to_string_lossy().into_owned();
    crate::allow_asset_file(app, &path_str);
    let shot = insert_screenshot_row(&db, game_id, &path_str, "", false).await?;
    Ok(CapturedScreenshot {
        toast: super::screenshot_toast::ToastPayload {
            game_id,
            game_title,
            is_english,
            thumbnail: Some(frame.thumbnail),
            monitor_work: frame.monitor_work,
            dpi: frame.dpi,
        },
        shot,
    })
}

#[tauri::command]
pub async fn screenshot_hotkey_get(
    app: AppHandle,
    state: tauri::State<'_, ScreenshotHotkeyState>,
) -> CmdResult<HotkeySettings> {
    let db = pool(&app).await?;
    let enabled = super::settings::settings_get_impl(&db, SCREENSHOT_HOTKEY_ENABLED_KEY)
        .await?
        .map(|v| v == "true")
        .unwrap_or(false);
    let spec = super::settings::settings_get_impl(&db, SCREENSHOT_HOTKEY_SPEC_KEY)
        .await?
        .filter(|v| !v.trim().is_empty())
        .map(super::hotkey::migrate_spec)
        .unwrap_or_else(|| DEFAULT_SCREENSHOT_SPEC.to_string());
    let error = state.0.lock().ok().and_then(|slot| slot.1.clone());
    Ok(HotkeySettings {
        enabled,
        spec,
        error,
    })
}

#[tauri::command]
pub async fn screenshot_hotkey_set(
    app: AppHandle,
    state: tauri::State<'_, ScreenshotHotkeyState>,
    enabled: bool,
    spec: String,
) -> CmdResult<HotkeySettings> {
    let hotkey = if enabled { Some(parse(&spec)?) } else { None };
    let canonical = hotkey
        .map(|v| describe(v.modifiers, v.display))
        .unwrap_or_else(|| spec.trim().to_string());

    let db = pool(&app).await?;
    super::settings::settings_set_impl(
        &db,
        SCREENSHOT_HOTKEY_ENABLED_KEY,
        Some(if enabled { "true".into() } else { "false".into() }),
    )
    .await?;
    super::settings::settings_set_impl(&db, SCREENSHOT_HOTKEY_SPEC_KEY, Some(canonical.clone()))
        .await?;

    let error = apply(&app, &state, enabled, &canonical)?;
    Ok(HotkeySettings {
        enabled,
        spec: canonical,
        error,
    })
}

#[tauri::command]
pub async fn screenshots_list(app: AppHandle, game_id: i64) -> CmdResult<Vec<GameScreenshot>> {
    let db = pool(&app).await?;
    let rows: Vec<GameScreenshot> = sqlx::query_as(
        "SELECT id, game_id, file_path, caption, spoiler, created_at
         FROM game_screenshots
         WHERE game_id = ?
         ORDER BY created_at DESC, id DESC",
    )
    .bind(game_id)
    .fetch_all(&db)
    .await?;

    if let Ok(root) = screenshots_root(&app) {
        let _ = app.asset_protocol_scope().allow_directory(&root, true);
    }
    Ok(rows)
}

pub(crate) async fn fetch_screenshots_feed(
    db: &Pool<Sqlite>,
    limit: Option<i64>,
    mode: Option<&str>,
) -> CmdResult<ScreenshotsFeed> {
    let limit = limit.unwrap_or(12).clamp(1, 60);
    let random = mode.is_some_and(|m| m.eq_ignore_ascii_case("random"));

    let total: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)
         FROM game_screenshots s
         INNER JOIN games g ON g.id = s.game_id",
    )
    .fetch_one(db)
    .await?;

    if total == 0 {
        return Ok(ScreenshotsFeed {
            total: 0,
            items: Vec::new(),
        });
    }

    let sql = if random {
        "SELECT s.id, s.game_id, g.title AS game_title, s.file_path, s.caption, s.spoiler, s.created_at
         FROM game_screenshots s
         INNER JOIN games g ON g.id = s.game_id
         ORDER BY RANDOM()
         LIMIT ?"
    } else {
        "SELECT s.id, s.game_id, g.title AS game_title, s.file_path, s.caption, s.spoiler, s.created_at
         FROM game_screenshots s
         INNER JOIN games g ON g.id = s.game_id
         ORDER BY s.created_at DESC, s.id DESC
         LIMIT ?"
    };

    let items: Vec<GameScreenshotWithGame> = sqlx::query_as(sql)
        .bind(limit)
        .fetch_all(db)
        .await?;

    Ok(ScreenshotsFeed { total, items })
}

#[tauri::command]
pub async fn screenshots_recent(
    app: AppHandle,
    limit: Option<i64>,
    mode: Option<String>,
) -> CmdResult<ScreenshotsFeed> {
    let db = pool(&app).await?;
    let feed = fetch_screenshots_feed(&db, limit, mode.as_deref()).await?;
    if let Ok(root) = screenshots_root(&app) {
        let _ = app.asset_protocol_scope().allow_directory(&root, true);
    }
    Ok(feed)
}

#[tauri::command]
pub async fn screenshot_capture_now(
    app: AppHandle,
    game_id: Option<i64>,
) -> CmdResult<GameScreenshot> {
    let shot = capture_into_game(&app, game_id).await?.shot;
    let _ = app.emit(
        "screenshot-captured",
        ScreenshotCapturedEvent {
            game_id: shot.game_id,
            id: shot.id,
            file_path: shot.file_path.clone(),
        },
    );
    Ok(shot)
}

pub(crate) fn copy_valid_image_to_png(source: &Path, dest: &Path) -> CmdResult<()> {
    let reader = image::ImageReader::open(source)
        .map_err(|e| CmdError(format!("无法读取图片文件：{e}")))?
        .with_guessed_format()
        .map_err(|e| CmdError(format!("无法识别图片格式：{e}")))?;
    let decoded = reader
        .decode()
        .map_err(|e| CmdError(format!("图片解码失败：{e}")))?;
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| CmdError(format!("无法创建截图目录：{e}")))?;
    }
    decoded
        .save_with_format(dest, image::ImageFormat::Png)
        .map_err(|e| CmdError(format!("保存截图失败：{e}")))?;
    Ok(())
}

#[tauri::command]
pub async fn screenshot_import(
    app: AppHandle,
    game_id: i64,
    paths: Vec<String>,
) -> CmdResult<Vec<GameScreenshot>> {
    let _resources = super::resource_storage::operation_guard()?;
    let db = pool(&app).await?;
    let exists: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM games WHERE id = ?")
        .bind(game_id)
        .fetch_one(&db)
        .await?;
    if exists == 0 {
        return Err(CmdError("游戏不存在".into()));
    }

    let dir = game_screenshots_dir(&app, game_id)?;
    let mut imported_paths = Vec::new();
    for raw in paths {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let src = PathBuf::from(trimmed);
        let dest = unique_png_path(&dir);
        let dest_clone = dest.clone();
        tauri::async_runtime::spawn_blocking(move || copy_valid_image_to_png(&src, &dest_clone))
            .await
            .map_err(|e| CmdError(format!("导入图片线程异常：{e}")))??;

        let path_str = dest.to_string_lossy().into_owned();
        imported_paths.push(path_str);
    }
    let mut tx = super::util::begin_write(&db).await?;
    let mut created = Vec::with_capacity(imported_paths.len());
    let created_at = now_iso8601();
    for path_str in imported_paths {
        let res = sqlx::query(
            "INSERT INTO game_screenshots (game_id, file_path, caption, spoiler, created_at)
             VALUES (?, ?, '', 0, ?)",
        )
        .bind(game_id)
        .bind(&path_str)
        .bind(&created_at)
        .execute(&mut *tx)
        .await?;
        let id = res.last_insert_rowid();
        created.push(GameScreenshot {
            id,
            game_id,
            file_path: path_str,
            caption: String::new(),
            spoiler: false,
            created_at: created_at.clone(),
        });
    }
    tx.commit().await?;
    if let Ok(root) = screenshots_root(&app) {
        let _ = app.asset_protocol_scope().allow_directory(&root, true);
    }
    Ok(created)
}

#[tauri::command]
pub async fn screenshot_update(
    app: AppHandle,
    id: i64,
    caption: Option<String>,
    spoiler: Option<bool>,
) -> CmdResult<GameScreenshot> {
    let db = pool(&app).await?;
    let existing: Option<GameScreenshot> = sqlx::query_as(
        "SELECT id, game_id, file_path, caption, spoiler, created_at
         FROM game_screenshots WHERE id = ?",
    )
    .bind(id)
    .fetch_optional(&db)
    .await?;

    let mut row = existing.ok_or_else(|| CmdError("截图记录不存在".into()))?;
    if let Some(c) = caption {
        row.caption = c.trim().to_string();
    }
    if let Some(s) = spoiler {
        row.spoiler = s;
    }

    sqlx::query("UPDATE game_screenshots SET caption = ?, spoiler = ? WHERE id = ?")
        .bind(&row.caption)
        .bind(if row.spoiler { 1 } else { 0 })
        .bind(id)
        .execute(&db)
        .await?;

    Ok(row)
}

#[tauri::command]
pub async fn screenshot_delete(app: AppHandle, id: i64) -> CmdResult<bool> {
    let db = pool(&app).await?;
    let file_path: Option<String> =
        sqlx::query_scalar("SELECT file_path FROM game_screenshots WHERE id = ?")
            .bind(id)
            .fetch_optional(&db)
            .await?;

    let Some(file_path) = file_path else {
        return Ok(false);
    };

    sqlx::query("DELETE FROM game_screenshots WHERE id = ?")
        .bind(id)
        .execute(&db)
        .await?;

    if let Ok(root) = screenshots_root(&app) {
        if let (Ok(canon_root), Ok(canon_file)) =
            (root.canonicalize(), Path::new(&file_path).canonicalize())
        {
            if canon_file.starts_with(canon_root) {
                let _ = fs::remove_file(canon_file);
            }
        }
    }

    Ok(true)
}

#[tauri::command]
pub async fn screenshot_set_as_cover(app: AppHandle, id: i64) -> CmdResult<String> {
    let db = pool(&app).await?;
    let row: Option<(i64, String)> =
        sqlx::query_as("SELECT game_id, file_path FROM game_screenshots WHERE id = ?")
            .bind(id)
            .fetch_optional(&db)
            .await?;
    let (game_id, file_path) = row.ok_or_else(|| CmdError("截图记录不存在".into()))?;
    let imported = super::covers::game_cover_import(app.clone(), game_id, file_path).await?;
    sqlx::query(
        "UPDATE games SET cover_path = ?, updated_at = ?
         WHERE id = ? AND (cover_path IS NULL OR trim(cover_path) = '')",
    )
    .bind(&imported)
    .bind(now_iso8601())
    .bind(game_id)
    .execute(&db)
    .await?;
    Ok(imported)
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    async fn test_db() -> Pool<Sqlite> {
        let pool = SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::raw_sql(include_str!("../../migrations/0001_init.sql"))
            .execute(&pool)
            .await
            .unwrap();
        sqlx::raw_sql(include_str!("../../migrations/0013_game_screenshots.sql"))
            .execute(&pool)
            .await
            .unwrap();
        pool
    }

    #[test]
    fn bgra_to_rgba_swaps_red_blue_and_forces_opaque_alpha() {
        let mut pixels = vec![10, 20, 30, 0, 255, 128, 0, 12];
        bgra_to_rgba(&mut pixels);
        assert_eq!(pixels, vec![30, 20, 10, 255, 0, 128, 255, 255]);
    }

    #[test]
    fn copy_valid_image_rejects_corrupt_files() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("koipage-shot-test-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let bad = dir.join("not_an_image.png");
        let dest = dir.join("out.png");
        fs::write(&bad, b"hello world").unwrap();
        assert!(copy_valid_image_to_png(&bad, &dest).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn screenshot_rows_insert_query_and_update() {
        let db = test_db().await;
        sqlx::query(
            "INSERT INTO games (id, title, install_path, created_at, updated_at)
             VALUES (1, 'Test', 'E:\\Games\\Test', '2026-01-01', '2026-01-01')",
        )
        .execute(&db)
        .await
        .unwrap();

        let inserted = insert_screenshot_row(&db, 1, "E:\\shots\\a.png", "初遇名场面", true)
            .await
            .unwrap();
        assert_eq!(inserted.game_id, 1);
        assert_eq!(inserted.caption, "初遇名场面");
        assert!(inserted.spoiler);

        let list: Vec<GameScreenshot> = sqlx::query_as(
            "SELECT id, game_id, file_path, caption, spoiler, created_at FROM game_screenshots WHERE game_id = 1",
        )
        .fetch_all(&db)
        .await
        .unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, inserted.id);
    }

    #[tokio::test]
    async fn fetch_screenshots_feed_returns_empty_for_empty_db() {
        let db = test_db().await;
        let feed = fetch_screenshots_feed(&db, Some(12), Some("recent"))
            .await
            .unwrap();
        assert_eq!(feed.total, 0);
        assert!(feed.items.is_empty());
    }

    #[tokio::test]
    async fn fetch_screenshots_feed_orders_recent_and_clamps_limit() {
        let db = test_db().await;
        sqlx::query(
            "INSERT INTO games (id, title, install_path, created_at, updated_at)
             VALUES
               (1, 'First Game', 'E:\\Games\\First', '2026-01-01', '2026-01-01'),
               (2, 'Second Game', 'E:\\Games\\Second', '2026-01-02', '2026-01-02')",
        )
        .execute(&db)
        .await
        .unwrap();

        sqlx::query(
            "INSERT INTO game_screenshots (id, game_id, file_path, caption, spoiler, created_at)
             VALUES
               (10, 1, 'E:\\shots\\1.png', 'old', 0, '2026-01-01T10:00:00Z'),
               (11, 2, 'E:\\shots\\2.png', 'mid', 1, '2026-01-02T10:00:00Z'),
               (12, 1, 'E:\\shots\\3.png', 'new', 0, '2026-01-03T10:00:00Z')",
        )
        .execute(&db)
        .await
        .unwrap();

        let recent = fetch_screenshots_feed(&db, Some(2), Some("recent"))
            .await
            .unwrap();
        assert_eq!(recent.total, 3);
        assert_eq!(recent.items.len(), 2);
        assert_eq!(recent.items[0].id, 12);
        assert_eq!(recent.items[0].game_title, "First Game");
        assert_eq!(recent.items[1].id, 11);
        assert_eq!(recent.items[1].game_title, "Second Game");
        assert!(recent.items[1].spoiler);

        let random = fetch_screenshots_feed(&db, Some(2), Some("random"))
            .await
            .unwrap();
        assert_eq!(random.total, 3);
        assert_eq!(random.items.len(), 2);
        for item in &random.items {
            assert!([10, 11, 12].contains(&item.id));
        }

        let clamped_min = fetch_screenshots_feed(&db, Some(0), None)
            .await
            .unwrap();
        assert_eq!(clamped_min.total, 3);
        assert_eq!(clamped_min.items.len(), 1);
        assert_eq!(clamped_min.items[0].id, 12);
    }
}
