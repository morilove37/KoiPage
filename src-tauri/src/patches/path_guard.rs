//! Safe path canonicalization, link/traversal rejection, SHA-256 hashing, and runtime guards.

use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};

use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};

use crate::commands::error::{CmdError, CmdResult};
use crate::launcher::RunningGames;

fn err(message: impl std::fmt::Display) -> CmdError {
    CmdError(format!("补丁管理：{message}"))
}

pub fn is_link(meta: &fs::Metadata) -> bool {
    if meta.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    false
}

/// Inspect every ancestor (including junctions/reparse points) and verify the
/// directory exists and is a real directory.
pub fn checked_install_dir(raw: &str) -> CmdResult<PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(err("游戏安装路径为空，请先在「路径与启动」中设置"));
    }
    let path = Path::new(trimmed);
    if !path.is_absolute()
        || path
            .components()
            .any(|c| matches!(c, Component::ParentDir | Component::CurDir))
    {
        return Err(err("游戏安装路径必须是不含相对跳转的绝对路径"));
    }

    let mut current = PathBuf::new();
    for part in path.components() {
        current.push(part);
        if matches!(part, Component::Prefix(_)) {
            continue;
        }
        let meta = fs::symlink_metadata(&current)
            .map_err(|_| err(format!("游戏安装路径不存在或无法访问：{}", path.display())))?;
        if is_link(&meta) {
            return Err(err("出于安全考虑，不支持含符号链接或目录联接的游戏安装目录"));
        }
    }

    let canonical = fs::canonicalize(path).map_err(|e| err(format!("无法访问游戏安装路径：{e}")))?;
    if !canonical.is_dir() {
        return Err(err("游戏安装路径不是有效的文件夹"));
    }
    Ok(canonical)
}

/// Validate a user/archive-supplied relative path and normalize separators to `/`.
pub fn normalize_rel_path(raw: &str) -> CmdResult<String> {
    let replaced = raw.trim().replace('\\', "/");
    let trimmed = replaced.trim_start_matches('/');
    if trimmed.is_empty() {
        return Err(err("补丁相对路径不能为空"));
    }
    let mut parts: Vec<&str> = Vec::new();
    for seg in trimmed.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            return Err(err(format!("检测到非法路径穿越：{raw}")));
        }
        if seg.contains(':')
            || seg.chars().any(|c| c.is_control() || "<>:\"|?*".contains(c))
        {
            return Err(err(format!("补丁文件名包含非法字符：{raw}")));
        }
        parts.push(seg);
    }
    if parts.is_empty() {
        return Err(err(format!("无效的补丁相对路径：{raw}")));
    }
    Ok(parts.join("/"))
}

/// Join a validated relative path onto an existing base directory, ensuring no
/// existing intermediate component is a symlink/junction.
pub fn resolve_under_root(root: &Path, rel_path: &str) -> CmdResult<PathBuf> {
    let norm = normalize_rel_path(rel_path)?;
    let mut current = root.to_path_buf();
    for seg in norm.split('/') {
        current.push(seg);
        if let Ok(meta) = fs::symlink_metadata(&current) {
            if is_link(&meta) {
                return Err(err(format!("目标路径包含符号链接或重解析点：{norm}")));
            }
        }
    }
    Ok(current)
}

/// Block patch mutation while the target game is tracked as running.
pub fn ensure_game_not_running(app: &AppHandle, game_id: i64) -> CmdResult<()> {
    let running = app.state::<RunningGames>();
    let map = running
        .0
        .lock()
        .map_err(|_| err("无法读取运行状态，请稍后再试"))?;
    if map.contains_key(&game_id) {
        return Err(err("游戏正在运行中，请先退出游戏再安装、切换或卸载补丁"));
    }
    Ok(())
}

/// Compute SHA-256 hex digest and byte length of a regular file.
pub fn sha256_file(path: &Path) -> CmdResult<(String, u64)> {
    let mut file = fs::File::open(path).map_err(|e| err(format!("读取文件失败 {}：{e}", path.display())))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    let mut total = 0u64;
    loop {
        let n = file.read(&mut buf).map_err(|e| err(format!("读取文件失败：{e}")))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        total += n as u64;
    }
    let digest = hasher.finalize();
    Ok((hex_encode(&digest), total))
}

pub fn sha256_bytes(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    hex_encode(&digest)
}

fn hex_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

/// Remove empty directories upward starting from `file`'s parent until `stop_at` (not removed).
pub fn remove_empty_parents(file: &Path, stop_at: &Path) {
    let mut cur = file.parent();
    while let Some(dir) = cur {
        if dir == stop_at || !dir.starts_with(stop_at) {
            break;
        }
        match fs::read_dir(dir) {
            Ok(mut entries) => {
                if entries.next().is_some() {
                    break;
                }
                if fs::remove_dir(dir).is_err() {
                    break;
                }
            }
            Err(_) => break,
        }
        cur = dir.parent();
    }
}

pub fn unique_id(prefix: &str) -> String {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    format!(
        "{prefix}-{}-{}-{}",
        time::OffsetDateTime::now_utc().unix_timestamp_nanos(),
        std::process::id(),
        NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    )
}

pub fn patches_resource_root(app: &AppHandle) -> CmdResult<PathBuf> {
    let root = crate::commands::resource_storage::root(app)?;
    Ok(root.join("patches"))
}

pub fn patches_temp_root(app: &AppHandle) -> CmdResult<PathBuf> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| err(e.to_string()))?
        .join("patches-temp");
    Ok(dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_rel_path_rejects_traversal_and_illegal_chars() {
        assert_eq!(normalize_rel_path(r"\Data\patch.xp3").unwrap(), "Data/patch.xp3");
        assert_eq!(normalize_rel_path("./sub//a.txt").unwrap(), "sub/a.txt");
        assert!(normalize_rel_path("../secret.txt").is_err());
        assert!(normalize_rel_path("a/../../b").is_err());
        assert!(normalize_rel_path("C:/Windows/System32").is_err());
        assert!(normalize_rel_path("bad*name.txt").is_err());
        assert!(normalize_rel_path("   ").is_err());
    }
}
