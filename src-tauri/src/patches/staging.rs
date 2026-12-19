//! Patch staging, 7-Zip extraction (retaining originals), smart root stripping,
//! readme decoding, mode detection, and pre-install diff planning.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use crate::commands::error::{CmdError, CmdResult};
use crate::extract::{classify_output, first_volume, probe_archive, seven_zip_path, ExtractStatus, Probe};

use super::delta;
use super::model::{
    DeltaCandidate, InspectStatus, PatchCategory, PatchInspectRequest, PatchInspectResult,
    PatchInstallMode, PlannedPatchFile, ReadmePreview,
};
use super::path_guard::{
    checked_install_dir, is_link, normalize_rel_path, patches_temp_root, unique_id,
};

const MAX_STAGING_AGE_SECS: u64 = 24 * 3600;
const MAX_README_BYTES: u64 = 256 * 1024;
const MAX_README_CHARS: usize = 16_000;

#[derive(Debug, Serialize, Deserialize)]
pub struct StagingMeta {
    pub staging_id: String,
    pub game_id: i64,
    pub suggested_name: String,
    pub content_root: String,
    /// True when `staging_dir/raw` owns the files (extracted archive or copied loose files).
    pub owns_content: bool,
}

pub fn staging_dir(app: &AppHandle, staging_id: &str) -> CmdResult<PathBuf> {
    let norm = staging_id.trim();
    if norm.is_empty()
        || norm.contains('/')
        || norm.contains('\\')
        || norm.contains("..")
    {
        return Err(CmdError("无效的补丁暂存 ID".into()));
    }
    Ok(patches_temp_root(app)?.join("staging").join(norm))
}

pub fn discard_staging(app: &AppHandle, staging_id: &str) -> CmdResult<()> {
    let dir = staging_dir(app, staging_id)?;
    if dir.exists() {
        let _ = fs::remove_dir_all(&dir);
    }
    Ok(())
}

pub fn cleanup_stale_staging(app: &AppHandle) {
    let Ok(temp_root) = patches_temp_root(app) else { return };
    let staging_root = temp_root.join("staging");
    let Ok(entries) = fs::read_dir(&staging_root) else { return };
    let now = std::time::SystemTime::now();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let expired = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|m| now.duration_since(m).ok())
            .is_some_and(|age| age.as_secs() > MAX_STAGING_AGE_SECS);
        if expired {
            let _ = fs::remove_dir_all(path);
        }
    }
}

pub fn load_staging_meta(app: &AppHandle, staging_id: &str) -> CmdResult<StagingMeta> {
    let dir = staging_dir(app, staging_id)?;
    let meta_path = dir.join("meta.json");
    let text = fs::read_to_string(&meta_path)
        .map_err(|_| CmdError("补丁暂存会话已过期或不存在，请重新选择补丁".into()))?;
    serde_json::from_str(&text)
        .map_err(|e| CmdError(format!("补丁暂存元数据损坏：{e}")))
}

fn save_staging_meta(dir: &Path, meta: &StagingMeta) -> CmdResult<()> {
    let json = serde_json::to_string(meta)
        .map_err(|e| CmdError(format!("无法序列化暂存元数据：{e}")))?;
    fs::write(dir.join("meta.json"), json)
        .map_err(|e| CmdError(format!("无法写入暂存元数据：{e}")))?;
    Ok(())
}

fn is_archive_path(path: &Path) -> bool {
    first_volume(path).is_some()
}

fn clean_patch_display_name(raw: &str) -> String {
    let mut name = raw.trim().to_string();
    for suffix in [
        ".part1.rar",
        ".part01.rar",
        ".7z.001",
        ".zip.001",
        ".rar",
        ".zip",
        ".7z",
        ".exe",
        ".msi",
        ".xdelta3",
        ".xdelta",
        ".vcdiff",
        ".ips",
        ".bps",
    ] {
        if name.to_ascii_lowercase().ends_with(suffix) {
            name.truncate(name.len() - suffix.len());
            break;
        }
    }
    let trimmed = name.trim();
    if trimmed.is_empty() {
        "本地补丁".to_string()
    } else {
        trimmed.to_string()
    }
}

fn guess_category(name: &str, readme_text: &str) -> PatchCategory {
    let hay = format!("{name} {readme_text}").to_ascii_lowercase();
    if ["汉化", "漢化", "中文", "简中", "繁中", "chs", "cht", "zh-cn", "translation"]
        .iter()
        .any(|kw| hay.contains(kw))
    {
        PatchCategory::Translation
    } else if ["r18", "r-18", "18+", "uncensor", "反和谐", "去码", "成人", "h补丁", "hs"]
        .iter()
        .any(|kw| hay.contains(kw))
    {
        PatchCategory::R18
    } else if ["official", "update", "官方", "修正パッチ", "アップデート"]
        .iter()
        .any(|kw| hay.contains(kw))
    {
        PatchCategory::Official
    } else if ["fix", "crack", "nodvd", "compat", "win10", "win11", "修复", "兼容", "免dvd"]
        .iter()
        .any(|kw| hay.contains(kw))
    {
        PatchCategory::Fix
    } else {
        PatchCategory::Other
    }
}

fn extract_archive_for_patch(
    app: &AppHandle,
    archive: &Path,
    target_dir: &Path,
    password: Option<&str>,
) -> CmdResult<Result<(), (InspectStatus, String)>> {
    let Some(first) = first_volume(archive) else {
        return Ok(Err((InspectStatus::Failed, "不支持的压缩格式".into())));
    };
    if !first.is_file() {
        return Ok(Err((
            InspectStatus::Failed,
            format!("找不到分卷起始文件：{}", first.display()),
        )));
    }
    let seven_zip = seven_zip_path(app)?;
    let used_password = password.map(str::trim).is_some_and(|v| !v.is_empty());

    match probe_archive(&seven_zip, &first, password) {
        Probe::PasswordProblem => {
            return Ok(Err((
                if used_password {
                    InspectStatus::WrongPassword
                } else {
                    InspectStatus::PasswordRequired
                },
                "压缩包已加密，需要有效的密码。".into(),
            )));
        }
        Probe::Encrypted if !used_password => {
            return Ok(Err((
                InspectStatus::PasswordRequired,
                "该压缩包已加密，请输入密码。".into(),
            )));
        }
        _ => {}
    }

    fs::create_dir_all(target_dir)
        .map_err(|e| CmdError(format!("无法创建补丁暂存目录：{e}")))?;

    let mut command = Command::new(&seven_zip);
    command
        .arg("x")
        .arg(format!("-o{}", target_dir.display()))
        .arg("-y")
        .arg("-bso1")
        .arg("-bse1");
    if let Some(pw) = password.map(str::trim).filter(|v| !v.is_empty()) {
        command.arg(format!("-p{pw}"));
    }
    command
        .arg("--")
        .arg(&first)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }

    let output = command
        .output()
        .map_err(|e| CmdError(format!("无法启动内置 7-Zip：{e}")))?;
    if output.status.success() {
        return Ok(Ok(()));
    }
    let combined = format!(
        "{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    let status = match classify_output(&combined, used_password) {
        ExtractStatus::PasswordRequired => InspectStatus::PasswordRequired,
        ExtractStatus::WrongPassword => InspectStatus::WrongPassword,
        _ => InspectStatus::Failed,
    };
    let msg = combined
        .lines()
        .rev()
        .find(|l| !l.trim().is_empty())
        .map(str::trim)
        .unwrap_or("补丁压缩包解压失败")
        .chars()
        .take(400)
        .collect::<String>();
    Ok(Err((status, msg)))
}

#[derive(Debug, Clone)]
pub struct StagedFile {
    pub rel_path: String,
    pub abs_path: PathBuf,
    pub size: u64,
}

fn collect_files_recursive(
    dir: &Path,
    base: &Path,
    out: &mut Vec<StagedFile>,
) -> CmdResult<()> {
    let entries = fs::read_dir(dir)
        .map_err(|e| CmdError(format!("读取补丁目录失败 {}：{e}", dir.display())))?;
    for entry in entries {
        let entry = entry.map_err(|e| CmdError(format!("遍历补丁文件失败：{e}")))?;
        let path = entry.path();
        let meta = fs::symlink_metadata(&path)
            .map_err(|e| CmdError(format!("读取补丁文件属性失败：{e}")))?;
        if is_link(&meta) {
            return Err(CmdError(format!(
                "处于安全考虑，补丁内容包含符号链接，已拒绝：{}",
                path.display()
            )));
        }
        if meta.is_dir() {
            collect_files_recursive(&path, base, out)?;
        } else if meta.is_file() {
            let rel = path
                .strip_prefix(base)
                .map_err(|_| CmdError("补丁相对路径异常".into()))?;
            let rel_norm = normalize_rel_path(&rel.to_string_lossy())?;
            out.push(StagedFile {
                rel_path: rel_norm,
                abs_path: path,
                size: meta.len(),
            });
        }
    }
    Ok(())
}

fn is_readme_name(rel_path: &str) -> bool {
    let name = Path::new(rel_path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if !(name.ends_with(".txt") || name.ends_with(".md") || name == "readme") {
        return false;
    }
    name.contains("readme")
        || name.contains("read_me")
        || name.contains("说明")
        || name.contains("説明")
        || name.contains("安装")
        || name.contains("注意")
        || name.contains("使用")
        || name.contains("update")
        || name.contains("changelog")
        || name.ends_with(".txt")
}

fn decode_text_auto(bytes: &[u8]) -> (String, String) {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return (
            String::from_utf8_lossy(&bytes[3..]).into_owned(),
            "UTF-8".into(),
        );
    }
    if let Ok(s) = std::str::from_utf8(bytes) {
        return (s.to_string(), "UTF-8".into());
    }
    // Score GB18030 vs Shift-JIS by replacement character count and CJK range heuristics.
    let (gb_cow, _, gb_err) = encoding_rs::GB18030.decode(bytes);
    let (sjis_cow, _, sjis_err) = encoding_rs::SHIFT_JIS.decode(bytes);
    let gb_str = gb_cow.into_owned();
    let sjis_str = sjis_cow.into_owned();

    let has_kana = |s: &str| {
        s.chars()
            .any(|c| ('\u{3040}'..='\u{30ff}').contains(&c))
    };
    if !sjis_err && (gb_err || has_kana(&sjis_str)) {
        return (sjis_str, "Shift-JIS".into());
    }
    if !gb_err {
        return (gb_str, "GB18030".into());
    }
    if !sjis_err {
        return (sjis_str, "Shift-JIS".into());
    }
    (gb_str, "GB18030".into())
}

fn read_readmes(files: &[StagedFile]) -> Vec<ReadmePreview> {
    let mut out = Vec::new();
    for file in files {
        if out.len() >= 4 {
            break;
        }
        if file.size == 0 || file.size > MAX_README_BYTES || !is_readme_name(&file.rel_path) {
            continue;
        }
        let Ok(bytes) = fs::read(&file.abs_path) else { continue };
        let (decoded, encoding) = decode_text_auto(&bytes);
        let truncated = decoded.chars().count() > MAX_README_CHARS;
        let content: String = decoded.chars().take(MAX_README_CHARS).collect();
        if !content.trim().is_empty() {
            out.push(ReadmePreview {
                rel_path: file.rel_path.clone(),
                encoding,
                content,
                truncated,
            });
        }
    }
    out
}

fn is_launcher_candidate(rel_path: &str) -> bool {
    let lower = rel_path.to_ascii_lowercase();
    if !(lower.ends_with(".exe") || lower.ends_with(".bat") || lower.ends_with(".cmd")) {
        return false;
    }
    let name = Path::new(&lower)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default();
    !["unins", "uninstall", "setup", "install", "config", "dxsetup", "vcredist"]
        .iter()
        .any(|bad| name.contains(bad))
}

fn is_installer_exe(rel_path: &str) -> bool {
    let lower = rel_path.to_ascii_lowercase();
    if !(lower.ends_with(".exe") || lower.ends_with(".msi")) {
        return false;
    }
    let name = Path::new(&lower)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default();
    ["setup", "install", "patch", "update", "updater", "补丁", "安装"]
        .iter()
        .any(|kw| name.contains(kw))
}

/// Analyze top-level folders to propose `subroots` (e.g. `Steam版`, `日版`)
/// or `strip_root` (e.g. single wrapper directory `SomePatch_v1.2/`).
pub fn analyze_root_layout(
    raw_files: &[StagedFile],
    install_dir: &Path,
) -> (Vec<String>, bool) {
    let mut top_dirs: BTreeSet<String> = BTreeSet::new();
    let mut has_top_files = false;

    for f in raw_files {
        if let Some((first, _rest)) = f.rel_path.split_once('/') {
            top_dirs.insert(first.to_string());
        } else {
            has_top_files = true;
        }
    }

    if !has_top_files && top_dirs.len() == 1 {
        let only_dir = top_dirs.iter().next().unwrap();
        // If `install_dir/<only_dir>` does NOT already exist, it's almost certainly
        // a wrapper folder created when zipping the patch (Smart Strip Root).
        let strip_suggested = !install_dir.join(only_dir).is_dir();
        return (Vec::new(), strip_suggested);
    }

    if !has_top_files && top_dirs.len() > 1 {
        // Multiple top-level dirs: check if they are version subroots rather than
        // game data directories (i.e. none of them exist inside `install_dir`).
        let existing_in_game = top_dirs
            .iter()
            .filter(|d| install_dir.join(d).is_dir())
            .count();
        if existing_in_game == 0 {
            return (top_dirs.into_iter().collect(), false);
        }
    }

    (Vec::new(), false)
}

/// Resolve the effective relative paths inside `content_root` given `subroot` and `strip_root`.
pub fn resolve_staged_files(
    content_root: &Path,
    subroot: Option<&str>,
    strip_root: bool,
) -> CmdResult<Vec<StagedFile>> {
    let mut raw = Vec::new();
    collect_files_recursive(content_root, content_root, &mut raw)?;

    let mut out = Vec::with_capacity(raw.len());
    for file in raw {
        let mut rel = file.rel_path;
        if let Some(sub) = subroot.map(str::trim).filter(|s| !s.is_empty()) {
            let prefix = format!("{sub}/");
            if let Some(rest) = rel.strip_prefix(&prefix) {
                rel = rest.to_string();
            } else {
                continue;
            }
        } else if strip_root {
            if let Some((_, rest)) = rel.split_once('/') {
                rel = rest.to_string();
            }
        }
        if rel.is_empty() {
            continue;
        }
        out.push(StagedFile {
            rel_path: rel,
            abs_path: file.abs_path,
            size: file.size,
        });
    }
    out.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));
    Ok(out)
}

pub async fn inspect_patch(
    app: &AppHandle,
    db: &sqlx::Pool<sqlx::Sqlite>,
    req: PatchInspectRequest,
) -> CmdResult<PatchInspectResult> {
    let app_for_cleanup = app.clone();
    let _ = tokio::task::spawn_blocking(move || cleanup_stale_staging(&app_for_cleanup)).await;

    let game = crate::commands::games::game_get(app.clone(), req.game_id).await?;
    let install_path = game.game.install_path.clone();
    let install_dir = tokio::task::spawn_blocking(move || checked_install_dir(&install_path))
        .await
        .map_err(|e| CmdError(format!("检查安装目录中断：{e}")))??;

    let app_for_stage = app.clone();
    let req_for_stage = req.clone();
    let staged = tokio::task::spawn_blocking(move || -> CmdResult<Result<(StagingMeta, String), PatchInspectResult>> {
        let (meta, staging_id) = if let Some(existing_id) = req_for_stage
            .staging_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let meta = load_staging_meta(&app_for_stage, existing_id)?;
            if meta.game_id != req_for_stage.game_id {
                return Err(CmdError("暂存会话不属于当前游戏".into()));
            }
            (meta, existing_id.to_string())
        } else {
            if req_for_stage.paths.is_empty() {
                return Err(CmdError("请先选择或拖入补丁文件/压缩包".into()));
            }
            let sid = unique_id("stage");
            let dir = staging_dir(&app_for_stage, &sid)?;
            let raw_dir = dir.join("raw");
            fs::create_dir_all(&dir)
                .map_err(|e| CmdError(format!("无法创建补丁暂存目录：{e}")))?;

            let first_path = PathBuf::from(req_for_stage.paths[0].trim());
            let suggested_name = clean_patch_display_name(
                first_path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("本地补丁"),
            );

            let meta = if req_for_stage.paths.len() == 1 && first_path.is_dir() {
                let meta_dir = fs::symlink_metadata(&first_path)
                    .map_err(|e| CmdError(format!("无法读取补丁文件夹：{e}")))?;
                if is_link(&meta_dir) {
                    return Err(CmdError("出于安全考虑，不支持符号链接补丁目录".into()));
                }
                StagingMeta {
                    staging_id: sid.clone(),
                    game_id: req_for_stage.game_id,
                    suggested_name,
                    content_root: first_path.to_string_lossy().into_owned(),
                    owns_content: false,
                }
            } else if req_for_stage.paths.iter().any(|p| is_archive_path(Path::new(p.trim()))) {
                let archive_path = req_for_stage
                    .paths
                    .iter()
                    .map(|p| PathBuf::from(p.trim()))
                    .find(|p| is_archive_path(p))
                    .unwrap();
                let extract_res = extract_archive_for_patch(
                    &app_for_stage,
                    &archive_path,
                    &raw_dir,
                    req_for_stage.password.as_deref(),
                )?;
                if let Err((status, message)) = extract_res {
                    let _ = fs::remove_dir_all(&dir);
                    return Ok(Err(PatchInspectResult {
                        status,
                        staging_id: String::new(),
                        message: Some(message),
                        detected_mode: PatchInstallMode::Overlay,
                        suggested_name,
                        suggested_category: PatchCategory::Other,
                        subroots: Vec::new(),
                        selected_subroot: None,
                        strip_root_suggested: false,
                        strip_root_applied: false,
                        readmes: Vec::new(),
                        planned_files: Vec::new(),
                        conflicts: Vec::new(),
                        detected_launchers: Vec::new(),
                        delta_candidates: Vec::new(),
                        installer_exe: None,
                        total_bytes: 0,
                    }));
                }
                StagingMeta {
                    staging_id: sid.clone(),
                    game_id: req_for_stage.game_id,
                    suggested_name,
                    content_root: raw_dir.to_string_lossy().into_owned(),
                    owns_content: true,
                }
            } else {
                fs::create_dir_all(&raw_dir)
                    .map_err(|e| CmdError(format!("无法创建补丁暂存目录：{e}")))?;
                for raw_p in &req_for_stage.paths {
                    let src = PathBuf::from(raw_p.trim());
                    let meta_src = fs::symlink_metadata(&src)
                        .map_err(|e| CmdError(format!("无法访问补丁文件 {}：{e}", src.display())))?;
                    if is_link(&meta_src) || !meta_src.is_file() {
                        return Err(CmdError(format!("不支持的补丁文件项：{}", src.display())));
                    }
                    let fname = src
                        .file_name()
                        .and_then(|n| n.to_str())
                        .ok_or_else(|| CmdError("补丁文件名无效".into()))?;
                    let safe_name = normalize_rel_path(fname)?;
                    fs::copy(&src, raw_dir.join(safe_name))
                        .map_err(|e| CmdError(format!("复制补丁文件失败：{e}")))?;
                }
                StagingMeta {
                    staging_id: sid.clone(),
                    game_id: req_for_stage.game_id,
                    suggested_name,
                    content_root: raw_dir.to_string_lossy().into_owned(),
                    owns_content: true,
                }
            };

            save_staging_meta(&dir, &meta)?;
            (meta, sid)
        };
        Ok(Ok((meta, staging_id)))
    })
    .await
    .map_err(|e| CmdError(format!("补丁检查线程中断：{e}")))??;

    let (meta, staging_id) = match staged {
        Ok(pair) => pair,
        Err(early) => return Ok(early),
    };

    let content_root = PathBuf::from(&meta.content_root);
    let install_for_scan = install_dir.clone();
    let req_subroot = req.subroot.clone();
    let req_strip = req.strip_root;
    let suggested_name_for_guess = meta.suggested_name.clone();
    let (
        subroots,
        selected_subroot,
        strip_root_suggested,
        strip_root_applied,
        effective_files,
        readmes,
        suggested_category,
    ) = tokio::task::spawn_blocking(move || -> CmdResult<_> {
        let mut raw_files = Vec::new();
        collect_files_recursive(&content_root, &content_root, &mut raw_files)?;
        raw_files.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));

        let (subroots, strip_root_suggested) = analyze_root_layout(&raw_files, &install_for_scan);
        let selected_subroot = req_subroot
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty() && subroots.iter().any(|r| r == s))
            .map(str::to_string)
            .or_else(|| subroots.first().cloned());

        let strip_root_applied = if selected_subroot.is_some() {
            false
        } else {
            req_strip.unwrap_or(strip_root_suggested)
        };

        let effective_files =
            resolve_staged_files(&content_root, selected_subroot.as_deref(), strip_root_applied)?;

        let readmes = read_readmes(&effective_files);
        let readme_blob = readmes
            .iter()
            .map(|r| r.content.as_str())
            .collect::<Vec<_>>()
            .join("\n");
        let suggested_category = guess_category(&suggested_name_for_guess, &readme_blob);
        Ok((
            subroots,
            selected_subroot,
            strip_root_suggested,
            strip_root_applied,
            effective_files,
            readmes,
            suggested_category,
        ))
    })
    .await
    .map_err(|e| CmdError(format!("扫描补丁文件中断：{e}")))??;

    // Query existing enabled patch file owners for conflict detection.
    let owners = super::store::enabled_file_owners(db, req.game_id, None).await?;
    let mut owner_map: HashMap<String, (String, String)> = HashMap::new();
    for (rel_lower, pid, pname, _) in owners {
        owner_map.entry(rel_lower).or_insert((pid, pname));
    }

    let mut delta_candidates = Vec::new();
    let mut installer_exe: Option<String> = None;

    for f in &effective_files {
        if let Some(fmt) = delta::detect_format(Path::new(&f.rel_path)) {
            let suggested_target = delta::suggest_delta_target(&install_dir, &f.rel_path);
            let target_exists = suggested_target
                .as_ref()
                .is_some_and(|rel| install_dir.join(rel).is_file());
            delta_candidates.push(DeltaCandidate {
                patch_rel_path: f.rel_path.clone(),
                format: fmt.as_str().to_string(),
                size: f.size,
                suggested_target_rel_path: suggested_target,
                target_exists,
            });
        }
    }

    // Detect standalone installer mode when there are no deltas and the non-readme
    // payload is a single installer executable that doesn't overwrite an existing exe.
    let non_readme_files: Vec<&StagedFile> = effective_files
        .iter()
        .filter(|f| !is_readme_name(&f.rel_path))
        .collect();
    if delta_candidates.is_empty() && !non_readme_files.is_empty() && non_readme_files.len() <= 3 {
        if let Some(exe) = non_readme_files.iter().find(|f| {
            let lower = f.rel_path.to_ascii_lowercase();
            (lower.ends_with(".exe") || lower.ends_with(".msi"))
                && !install_dir.join(&f.rel_path).exists()
                && (non_readme_files.len() == 1 || is_installer_exe(&f.rel_path))
        }) {
            installer_exe = Some(exe.abs_path.to_string_lossy().into_owned());
        }
    }

    let detected_mode = if !delta_candidates.is_empty()
        && delta_candidates.len() == non_readme_files.len()
    {
        PatchInstallMode::Delta
    } else if installer_exe.is_some() {
        PatchInstallMode::Installer
    } else {
        PatchInstallMode::Overlay
    };

    let mut planned_files = Vec::with_capacity(effective_files.len());
    let mut conflict_names: HashSet<String> = HashSet::new();
    let mut detected_launchers = Vec::new();
    let mut total_bytes = 0u64;

    for f in &effective_files {
        total_bytes += f.size;
        let dest = install_dir.join(&f.rel_path);
        let action = if dest.exists() { "overwritten" } else { "added" };
        let conflict = owner_map.get(&f.rel_path.to_ascii_lowercase());
        if let Some((_, pname)) = conflict {
            conflict_names.insert(pname.clone());
        }
        let is_launcher = is_launcher_candidate(&f.rel_path);
        if is_launcher {
            detected_launchers.push(f.rel_path.clone());
        }
        planned_files.push(PlannedPatchFile {
            rel_path: f.rel_path.clone(),
            action: action.to_string(),
            size: f.size,
            conflict_patch_id: conflict.map(|(id, _)| id.clone()),
            conflict_patch_name: conflict.map(|(_, name)| name.clone()),
            is_launcher,
        });
    }

    let mut conflicts: Vec<String> = conflict_names.into_iter().collect();
    conflicts.sort();

    Ok(PatchInspectResult {
        status: InspectStatus::Ok,
        staging_id,
        message: None,
        detected_mode,
        suggested_name: meta.suggested_name,
        suggested_category,
        subroots,
        selected_subroot,
        strip_root_suggested,
        strip_root_applied,
        readmes,
        planned_files,
        conflicts,
        detected_launchers,
        delta_candidates,
        installer_exe,
        total_bytes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn analyzes_single_wrapper_folder_and_multi_subroots() {
        let temp = std::env::temp_dir().join(format!(
            "koipage-patch-layout-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&temp);
        fs::create_dir_all(temp.join("Data")).unwrap();

        let single_wrap = vec![
            StagedFile { rel_path: "SomePatch_v1.0/Data/patch.xp3".into(), abs_path: PathBuf::new(), size: 10 },
            StagedFile { rel_path: "SomePatch_v1.0/readme.txt".into(), abs_path: PathBuf::new(), size: 5 },
        ];
        let (subs, strip) = analyze_root_layout(&single_wrap, &temp);
        assert!(subs.is_empty());
        assert!(strip);

        let multi_sub = vec![
            StagedFile { rel_path: "Steam版/patch.xp3".into(), abs_path: PathBuf::new(), size: 10 },
            StagedFile { rel_path: "日文原版/patch.xp3".into(), abs_path: PathBuf::new(), size: 10 },
        ];
        let (subs2, strip2) = analyze_root_layout(&multi_sub, &temp);
        assert_eq!(subs2, vec!["Steam版".to_string(), "日文原版".to_string()]);
        assert!(!strip2);

        let _ = fs::remove_dir_all(&temp);
    }

    #[test]
    fn decodes_utf8_gb18030_and_shift_jis_readmes() {
        let (u, enc_u) = decode_text_auto("中文说明".as_bytes());
        assert_eq!(u, "中文说明");
        assert_eq!(enc_u, "UTF-8");

        let (gb_bytes, _, _) = encoding_rs::GB18030.encode("请将补丁覆盖到游戏目录");
        let (g, enc_g) = decode_text_auto(&gb_bytes);
        assert!(g.contains("补丁覆盖"));
        assert_eq!(enc_g, "GB18030");

        let (sjis_bytes, _, _) = encoding_rs::SHIFT_JIS.encode("パッチの適用方法");
        let (s, enc_s) = decode_text_auto(&sjis_bytes);
        assert!(s.contains("パッチ"));
        assert_eq!(enc_s, "Shift-JIS");
    }
}
