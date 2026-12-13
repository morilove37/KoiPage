use reqwest::header::{CONTENT_DISPOSITION, CONTENT_LENGTH, RANGE};
use serde::Serialize;
use std::{
    collections::HashMap,
    fs::OpenOptions,
    io::{Read, Seek, SeekFrom, Write},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::Emitter;

const PROGRESS_EMIT_INTERVAL: Duration = Duration::from_millis(100);
const MAX_CHUNK_ATTEMPTS: usize = 3;
const RETRY_BACKOFFS_MS: [u64; 2] = [300, 800];

#[derive(Default)]
pub struct DownloadRegistry(Mutex<HashMap<String, Arc<AtomicBool>>>);

impl DownloadRegistry {
    pub fn register(&self, id: &str) -> Result<Arc<AtomicBool>, String> {
        let key = id.trim();
        if key.is_empty() {
            return Err("下载任务标识不能为空".into());
        }
        let mut map = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if map.contains_key(key) {
            return Err("已有相同下载任务正在进行".into());
        }
        let flag = Arc::new(AtomicBool::new(false));
        map.insert(key.to_string(), Arc::clone(&flag));
        Ok(flag)
    }

    pub fn cancel(&self, id: &str) -> bool {
        let map = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(flag) = map.get(id.trim()) {
            flag.store(true, Ordering::Relaxed);
            true
        } else {
            false
        }
    }

    pub fn remove(&self, id: &str) {
        let mut map = self.0.lock().unwrap_or_else(|e| e.into_inner());
        map.remove(id.trim());
    }
}

struct DownloadGuard<'a> {
    registry: &'a DownloadRegistry,
    id: String,
}

impl Drop for DownloadGuard<'_> {
    fn drop(&mut self) {
        self.registry.remove(&self.id);
    }
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct DownloadProgress {
    id: String,
    downloaded: u64,
    total: u64,
    speed_bytes_per_sec: u64,
}

struct ProgressThrottle {
    start: Instant,
    min_interval: Duration,
    state: Mutex<(Instant, u64)>,
}

impl ProgressThrottle {
    fn new(min_interval: Duration) -> Self {
        let now = Instant::now();
        Self {
            start: now,
            min_interval,
            state: Mutex::new((now, 0)),
        }
    }

    fn sample_if_due(&self, downloaded: u64, now: Instant) -> Option<u64> {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let (last_emit, last_bytes) = *guard;
        let elapsed = now.saturating_duration_since(last_emit);
        if elapsed < self.min_interval {
            return None;
        }
        let secs = elapsed.as_secs_f64();
        let delta = downloaded.saturating_sub(last_bytes);
        let speed = if secs > 0.0 {
            (delta as f64 / secs).round() as u64
        } else {
            0
        };
        *guard = (now, downloaded);
        Some(speed)
    }

    fn maybe_emit(&self, app: &tauri::AppHandle, id: &str, downloaded: u64, total: u64) {
        if let Some(speed_bytes_per_sec) = self.sample_if_due(downloaded, Instant::now()) {
            let _ = app.emit(
                "download-progress",
                DownloadProgress {
                    id: id.to_string(),
                    downloaded,
                    total,
                    speed_bytes_per_sec,
                },
            );
        }
    }

    fn emit_final(&self, app: &tauri::AppHandle, id: &str, downloaded: u64, total: u64) {
        let elapsed = self.start.elapsed().as_secs_f64();
        let speed_bytes_per_sec = if elapsed > 0.0 {
            (downloaded as f64 / elapsed).round() as u64
        } else {
            0
        };
        let _ = app.emit(
            "download-progress",
            DownloadProgress {
                id: id.to_string(),
                downloaded,
                total,
                speed_bytes_per_sec,
            },
        );
    }
}

fn filename_from_response(response: &reqwest::blocking::Response, url: &str) -> String {
    if let Some(value) = response
        .headers()
        .get(CONTENT_DISPOSITION)
        .and_then(|v| v.to_str().ok())
    {
        if let Some(name) = value.split("filename=").nth(1) {
            let name = name.trim().trim_matches('"').split(';').next().unwrap_or("");
            if !name.is_empty() {
                return sanitize_filename(name);
            }
        }
    }
    let path = reqwest::Url::parse(url)
        .ok()
        .and_then(|u| u.path_segments()?.next_back().map(str::to_owned))
        .unwrap_or_default();
    sanitize_filename(if path.is_empty() {
        "download.bin"
    } else {
        &path
    })
}

fn sanitize_filename(value: &str) -> String {
    let name: String = value
        .chars()
        .map(|c| {
            if c.is_control() || "><:\"/\\|?*".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let name = name.trim_matches([' ', '.']);
    if name.is_empty() {
        "download.bin".into()
    } else {
        name.to_owned()
    }
}

fn sleep_with_cancel(cancel: &AtomicBool, total_ms: u64) -> bool {
    let mut waited = 0u64;
    while waited < total_ms {
        if cancel.load(Ordering::Relaxed) {
            return true;
        }
        let step = (total_ms - waited).min(50);
        std::thread::sleep(Duration::from_millis(step));
        waited += step;
    }
    cancel.load(Ordering::Relaxed)
}

#[tauri::command]
pub fn download_cancel(
    state: tauri::State<'_, DownloadRegistry>,
    download_id: String,
) -> bool {
    state.cancel(&download_id)
}

#[tauri::command]
pub async fn download_file(
    app: tauri::AppHandle,
    state: tauri::State<'_, DownloadRegistry>,
    url: String,
    destination: String,
    connections: u8,
    download_id: String,
) -> Result<String, String> {
    let parsed =
        reqwest::Url::parse(&url).map_err(|_| "请输入有效的 HTTP 或 HTTPS 下载网址".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("仅支持 HTTP 或 HTTPS 下载网址".into());
    }
    let destination = PathBuf::from(destination);
    if destination.file_name().is_none() {
        return Err("请选择包含文件名的保存路径".into());
    }
    let connections = connections.clamp(1, 16) as usize;
    let cancel = state.register(&download_id)?;
    let _guard = DownloadGuard {
        registry: &state,
        id: download_id.clone(),
    };

    tauri::async_runtime::spawn_blocking(move || {
        download_impl(app, parsed.to_string(), destination, connections, download_id, cancel)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn download_impl(
    app: tauri::AppHandle,
    url: String,
    destination: PathBuf,
    connections: usize,
    download_id: String,
    cancel: Arc<AtomicBool>,
) -> Result<String, String> {
    if cancel.load(Ordering::Relaxed) {
        return Err("下载已取消".into());
    }

    let mut builder = reqwest::blocking::Client::builder().user_agent("KoiPage Downloader/1.0");
    if let Some(proxy) = crate::net::proxy::current() {
        builder = builder.proxy(proxy);
    }
    let client = builder.build().map_err(|e| e.to_string())?;
    let probe = client.head(&url).send().map_err(|e| format!("连接失败：{e}"))?;
    if !probe.status().is_success() {
        return Err(format!("服务器返回错误：{}", probe.status()));
    }
    if cancel.load(Ordering::Relaxed) {
        return Err("下载已取消".into());
    }

    let total = probe
        .headers()
        .get(CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(0);
    let filename = filename_from_response(&probe, &url);
    let destination = if destination.is_dir() {
        destination.join(filename)
    } else {
        destination
    };
    let parent = destination.parent().ok_or("无效的保存路径")?;
    std::fs::create_dir_all(parent).map_err(|e| format!("无法创建保存目录：{e}"))?;

    let range_probe = client
        .get(&url)
        .header(RANGE, "bytes=0-0")
        .send()
        .map_err(|e| format!("连接失败：{e}"))?;
    let supports_ranges = range_probe.status().as_u16() == 206;
    drop(range_probe);

    if cancel.load(Ordering::Relaxed) {
        return Err("下载已取消".into());
    }

    let throttle = ProgressThrottle::new(PROGRESS_EMIT_INTERVAL);

    if total == 0 || !supports_ranges || connections < 2 {
        let result = (|| -> Result<(), String> {
            let mut response = client
                .get(&url)
                .send()
                .map_err(|e| e.to_string())?
                .error_for_status()
                .map_err(|e| e.to_string())?;
            let total = response.content_length().unwrap_or(total);
            let mut output = OpenOptions::new()
                .create(true)
                .truncate(true)
                .write(true)
                .open(&destination)
                .map_err(|e| e.to_string())?;
            let mut downloaded = 0u64;
            let mut buffer = [0u8; 64 * 1024];
            loop {
                if cancel.load(Ordering::Relaxed) {
                    return Err("下载已取消".into());
                }
                let count = response.read(&mut buffer).map_err(|e| e.to_string())?;
                if count == 0 {
                    break;
                }
                output.write_all(&buffer[..count]).map_err(|e| e.to_string())?;
                downloaded += count as u64;
                throttle.maybe_emit(&app, &download_id, downloaded, total);
            }
            throttle.emit_final(&app, &download_id, downloaded, total);
            Ok(())
        })();
        if result.is_err() {
            let _ = std::fs::remove_file(&destination);
        }
        return result.map(|()| destination.to_string_lossy().into_owned());
    }

    let file = OpenOptions::new()
        .create(true)
        .truncate(true)
        .read(true)
        .write(true)
        .open(&destination)
        .map_err(|e| e.to_string())?;
    file.set_len(total).map_err(|e| e.to_string())?;
    drop(file);

    let completed = Arc::new(AtomicU64::new(0));
    let chunk_size = total.div_ceil(connections as u64);
    let result = std::thread::scope(|scope| {
        let mut handles = Vec::new();
        for index in 0..connections {
            let start = index as u64 * chunk_size;
            if start >= total {
                break;
            }
            let end = (start + chunk_size - 1).min(total - 1);
            let client = client.clone();
            let path = destination.clone();
            let url = url.clone();
            let app = app.clone();
            let id = download_id.clone();
            let completed = Arc::clone(&completed);
            let cancel = Arc::clone(&cancel);
            let throttle = &throttle;
            handles.push(scope.spawn(move || -> Result<(), String> {
                let mut current_offset = start;
                let mut last_err = String::new();

                for attempt in 0..MAX_CHUNK_ATTEMPTS {
                    if cancel.load(Ordering::Relaxed) {
                        return Err("下载已取消".into());
                    }
                    if current_offset > end {
                        return Ok(());
                    }
                    match download_chunk_attempt(
                        &client,
                        &url,
                        &path,
                        current_offset,
                        end,
                        &mut current_offset,
                        total,
                        &completed,
                        &cancel,
                        throttle,
                        &app,
                        &id,
                    ) {
                        Ok(()) => return Ok(()),
                        Err(err) => {
                            if cancel.load(Ordering::Relaxed) || err == "下载已取消" {
                                return Err("下载已取消".into());
                            }
                            last_err = err;
                            if attempt + 1 < MAX_CHUNK_ATTEMPTS {
                                let backoff = RETRY_BACKOFFS_MS
                                    .get(attempt)
                                    .copied()
                                    .unwrap_or(800);
                                if sleep_with_cancel(&cancel, backoff) {
                                    return Err("下载已取消".into());
                                }
                            }
                        }
                    }
                }
                Err(last_err)
            }));
        }
        for handle in handles {
            handle.join().map_err(|_| "下载线程异常退出".to_string())??;
        }
        Ok(())
    });
    if result.is_err() {
        let _ = std::fs::remove_file(&destination);
        return Err(result.unwrap_err());
    }
    throttle.emit_final(
        &app,
        &download_id,
        completed.load(Ordering::Relaxed),
        total,
    );
    Ok(destination.to_string_lossy().into_owned())
}

#[allow(clippy::too_many_arguments)]
fn download_chunk_attempt(
    client: &reqwest::blocking::Client,
    url: &str,
    path: &PathBuf,
    start_offset: u64,
    end: u64,
    current_offset: &mut u64,
    total: u64,
    completed: &AtomicU64,
    cancel: &AtomicBool,
    throttle: &ProgressThrottle,
    app: &tauri::AppHandle,
    id: &str,
) -> Result<(), String> {
    let mut response = client
        .get(url)
        .header(RANGE, format!("bytes={start_offset}-{end}"))
        .send()
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?;
    if response.status().as_u16() != 206 {
        return Err("服务器不支持分段下载".into());
    }
    let mut file = OpenOptions::new()
        .write(true)
        .open(path)
        .map_err(|e| e.to_string())?;
    file.seek(SeekFrom::Start(start_offset))
        .map_err(|e| e.to_string())?;
    let mut buffer = [0u8; 64 * 1024];
    let expected_end = end + 1;
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err("下载已取消".into());
        }
        let count = response.read(&mut buffer).map_err(|e| e.to_string())?;
        if count == 0 {
            break;
        }
        let remaining = expected_end.saturating_sub(*current_offset) as usize;
        if remaining == 0 {
            break;
        }
        let to_write = count.min(remaining);
        file.write_all(&buffer[..to_write])
            .map_err(|e| e.to_string())?;
        *current_offset += to_write as u64;
        let downloaded = completed.fetch_add(to_write as u64, Ordering::Relaxed) + to_write as u64;
        throttle.maybe_emit(app, id, downloaded, total);
        if *current_offset >= expected_end {
            break;
        }
    }
    if *current_offset < expected_end {
        return Err("分片提前结束".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_filename_strips_invalid_chars_and_falls_back() {
        assert_eq!(sanitize_filename("game:v1?.zip"), "game_v1_.zip");
        assert_eq!(sanitize_filename("  ...  "), "download.bin");
        assert_eq!(sanitize_filename("ok_archive.7z"), "ok_archive.7z");
    }

    #[test]
    fn registry_tracks_duplicates_and_cancellation() {
        let registry = DownloadRegistry::default();
        let flag = registry.register("job-1").expect("first register");
        assert!(!flag.load(Ordering::Relaxed));
        assert!(registry.register("job-1").is_err());

        assert!(registry.cancel("job-1"));
        assert!(flag.load(Ordering::Relaxed));
        assert!(!registry.cancel("missing"));

        registry.remove("job-1");
        assert!(registry.register("job-1").is_ok());
    }

    #[test]
    fn progress_throttle_limits_rate_and_computes_speed() {
        let throttle = ProgressThrottle::new(Duration::from_millis(100));
        let start = throttle.start;
        assert_eq!(
            throttle.sample_if_due(1024, start + Duration::from_millis(30)),
            None
        );
        let speed = throttle
            .sample_if_due(100_000, start + Duration::from_millis(200))
            .expect("should emit after interval");
        assert_eq!(speed, 500_000);
        // Immediately after emitting, another sample within interval is throttled.
        assert_eq!(
            throttle.sample_if_due(120_000, start + Duration::from_millis(220)),
            None
        );
    }
}
