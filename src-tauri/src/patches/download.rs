//! Cancellable proxy-aware patch direct downloader with optional SHA-256 verification.

use std::collections::HashMap;
use std::fs::OpenOptions;
use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use reqwest::header::CONTENT_DISPOSITION;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter};

use crate::commands::error::{CmdError, CmdResult};

use super::model::{PatchDownloadProgress, PatchDownloadResult};
use super::path_guard::patches_temp_root;

pub const PATCH_DOWNLOAD_PROGRESS_EVENT: &str = "patch-download-progress";

#[derive(Default)]
pub struct DownloadRegistry {
    tokens: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl DownloadRegistry {
    fn register(&self, id: &str) -> Arc<AtomicBool> {
        let token = Arc::new(AtomicBool::new(false));
        if let Ok(mut map) = self.tokens.lock() {
            map.insert(id.to_string(), token.clone());
        }
        token
    }

    fn remove(&self, id: &str) {
        if let Ok(mut map) = self.tokens.lock() {
            map.remove(id);
        }
    }

    pub fn cancel(&self, id: &str) -> bool {
        if let Ok(map) = self.tokens.lock() {
            if let Some(token) = map.get(id) {
                token.store(true, Ordering::Relaxed);
                return true;
            }
        }
        false
    }
}

fn sanitize_filename(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_control() || "><:\"/\\|?*".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches([' ', '.']);
    if trimmed.is_empty() {
        "patch.bin".to_string()
    } else {
        trimmed.chars().take(120).collect()
    }
}

fn filename_from_headers_or_url(
    headers: &reqwest::header::HeaderMap,
    url: &str,
    fallback: Option<&str>,
) -> String {
    if let Some(raw) = headers
        .get(CONTENT_DISPOSITION)
        .and_then(|v| v.to_str().ok())
    {
        if let Some(part) = raw.split("filename=").nth(1) {
            let candidate = part.trim().trim_matches('"').split(';').next().unwrap_or("");
            if !candidate.is_empty() {
                return sanitize_filename(candidate);
            }
        }
    }
    if let Some(fb) = fallback.map(str::trim).filter(|s| !s.is_empty()) {
        return sanitize_filename(fb);
    }
    let segment = reqwest::Url::parse(url)
        .ok()
        .and_then(|u| u.path_segments()?.next_back().map(str::to_owned))
        .unwrap_or_default();
    sanitize_filename(if segment.is_empty() { "patch.bin" } else { &segment })
}

pub async fn download_patch(
    app: &AppHandle,
    registry: &DownloadRegistry,
    download_id: String,
    url: String,
    expected_sha256: Option<String>,
    filename: Option<String>,
) -> CmdResult<PatchDownloadResult> {
    let parsed = reqwest::Url::parse(url.trim())
        .map_err(|_| CmdError("请输入有效的 HTTP/HTTPS 下载链接".into()))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(CmdError("仅支持 HTTP 或 HTTPS 补丁下载链接".into()));
    }

    let safe_id = sanitize_filename(&download_id);
    let dest_dir = patches_temp_root(app)?.join("downloads").join(&safe_id);
    std::fs::create_dir_all(&dest_dir)
        .map_err(|e| CmdError(format!("无法创建补丁下载目录：{e}")))?;

    let token = registry.register(&download_id);
    let result = download_inner(
        app,
        &token,
        &download_id,
        parsed,
        &dest_dir,
        expected_sha256.as_deref(),
        filename.as_deref(),
    )
    .await;
    registry.remove(&download_id);
    result
}

async fn download_inner(
    app: &AppHandle,
    cancel: &AtomicBool,
    download_id: &str,
    url: reqwest::Url,
    dest_dir: &std::path::Path,
    expected_sha256: Option<&str>,
    fallback_name: Option<&str>,
) -> CmdResult<PatchDownloadResult> {
    let client = crate::net::proxy::shared(crate::net::proxy::Profile::Plain)
        .map_err(|e| CmdError(format!("创建下载客户端失败：{}", e.0)))?;

    let mut response = client
        .get(url.clone())
        .header(reqwest::header::USER_AGENT, "KoiPage PatchDownloader/1.0")
        .timeout(std::time::Duration::from_secs(300))
        .send()
        .await
        .map_err(|e| CmdError(format!("下载连接失败：{e}{}", crate::net::proxy::failure_hint())))?
        .error_for_status()
        .map_err(|e| CmdError(format!("服务器返回下载错误：{e}")))?;

    let file_name = filename_from_headers_or_url(response.headers(), url.as_str(), fallback_name);
    let dest_path = dest_dir.join(&file_name);
    let total = response.content_length().unwrap_or(0);

    let mut file = OpenOptions::new()
        .create(true)
        .truncate(true)
        .write(true)
        .open(&dest_path)
        .map_err(|e| CmdError(format!("创建下载文件失败：{e}")))?;

    let mut hasher = Sha256::new();
    let mut downloaded = 0u64;
    let mut last_emit_at = std::time::Instant::now()
        .checked_sub(std::time::Duration::from_millis(100))
        .unwrap_or_else(std::time::Instant::now);

    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| CmdError(format!("读取下载流失败：{e}")))?
    {
        if cancel.load(Ordering::Relaxed) {
            drop(file);
            let _ = std::fs::remove_file(&dest_path);
            return Err(CmdError("补丁下载已取消".into()));
        }
        file.write_all(&chunk)
            .map_err(|e| CmdError(format!("写入下载文件失败：{e}")))?;
        hasher.update(&chunk);
        downloaded += chunk.len() as u64;

        if last_emit_at.elapsed() >= std::time::Duration::from_millis(100)
            || (total > 0 && downloaded >= total)
        {
            last_emit_at = std::time::Instant::now();
            let _ = app.emit(
                PATCH_DOWNLOAD_PROGRESS_EVENT,
                PatchDownloadProgress {
                    download_id: download_id.to_string(),
                    downloaded,
                    total,
                },
            );
        }
    }
    file.flush()
        .map_err(|e| CmdError(format!("刷新下载文件失败：{e}")))?;

    let _ = app.emit(
        PATCH_DOWNLOAD_PROGRESS_EVENT,
        PatchDownloadProgress {
            download_id: download_id.to_string(),
            downloaded,
            total: total.max(downloaded),
        },
    );

    let digest = hasher.finalize();
    let mut sha_hex = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(&mut sha_hex, "{b:02x}");
    }

    if let Some(expected) = expected_sha256
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if !sha_hex.eq_ignore_ascii_case(expected) {
            let _ = std::fs::remove_file(&dest_path);
            return Err(CmdError(format!(
                "补丁文件 SHA-256 校验失败：期望 {expected}，实际 {sha_hex}"
            )));
        }
    }

    Ok(PatchDownloadResult {
        download_id: download_id.to_string(),
        file_path: dest_path.to_string_lossy().into_owned(),
        file_name,
        bytes: downloaded,
        sha256: sha_hex,
    })
}
