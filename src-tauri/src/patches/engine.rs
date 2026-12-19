//! Transactional patch apply, atomic rollback on failure, standalone `.exe`
//! installer tracking, enable/disable toggle, and conflict-aware uninstall.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use tauri::AppHandle;

use crate::commands::error::{CmdError, CmdResult};
use crate::commands::resource_storage;

use super::delta;
use super::model::{
    PatchApplyRequest, PatchApplyResult, PatchConflictDetail,
    PatchInstallerRunRequest, PatchInstallerRunResult, PatchInstallMode, PatchStatus,
    PatchToggleResult, PatchUninstallRequest, PatchUninstallResult, UninstallStrategy,
};
use super::path_guard::{
    checked_install_dir, ensure_game_not_running, is_link, normalize_rel_path,
    patches_resource_root, remove_empty_parents, resolve_under_root, sha256_bytes, sha256_file,
    unique_id,
};
use super::staging::{discard_staging, load_staging_meta, resolve_staged_files};
use super::store::{self, NewPatchFile};

fn err(msg: impl std::fmt::Display) -> CmdError {
    CmdError(format!("补丁操作：{msg}"))
}

#[derive(Clone)]
struct PendingWrite {
    rel_path: String,
    source: PendingSource,
}

#[derive(Clone)]
enum PendingSource {
    File(PathBuf),
    Bytes(Vec<u8>),
}

struct AppliedBackup {
    dest_path: PathBuf,
    existed: bool,
    backup_path: Option<PathBuf>,
}

/// Core file-system transaction used by both `apply_overlay_or_delta` and tests.
///
/// 1. Backs up every overwritten target file into `backup_dir` before touching `install_dir`.
/// 2. Optionally stores a snapshot copy of the patch payload into `snapshot_dir`.
/// 3. Writes every file into `install_dir`; on any error, rolls back every applied
///    change in reverse order and removes backup/snapshot directories.
fn execute_file_transaction(
    install_dir: &Path,
    backup_dir: &Path,
    backup_rel_dir: &str,
    snapshot_dir: Option<(&Path, &str)>,
    writes: &[PendingWrite],
) -> CmdResult<(Vec<NewPatchFile>, i64, i64)> {
    let mut records = Vec::with_capacity(writes.len());
    let mut applied: Vec<AppliedBackup> = Vec::with_capacity(writes.len());
    let mut backup_bytes = 0i64;
    let mut snapshot_bytes = 0i64;

    let step: CmdResult<()> = (|| {
        for item in writes {
            let rel = normalize_rel_path(&item.rel_path)?;
            let dest = resolve_under_root(install_dir, &rel)?;

            let (patch_sha, patch_size) = match &item.source {
                PendingSource::File(p) => sha256_file(p)?,
                PendingSource::Bytes(b) => (sha256_bytes(b), b.len() as u64),
            };

            let (action, orig_sha, orig_size, backup_rel_path, backup_abs) = if dest.exists() {
                let meta = fs::symlink_metadata(&dest)
                    .map_err(|e| err(format!("读取目标文件状态失败 {rel}：{e}")))?;
                if is_link(&meta) || !meta.is_file() {
                    return Err(err(format!("目标路径不是可覆盖的普通文件：{rel}")));
                }
                let (osha, osize) = sha256_file(&dest)?;
                let b_path = resolve_under_root(backup_dir, &rel)?;
                if let Some(parent) = b_path.parent() {
                    fs::create_dir_all(parent)
                        .map_err(|e| err(format!("创建原文件备份目录失败：{e}")))?;
                }
                fs::copy(&dest, &b_path)
                    .map_err(|e| err(format!("备份原文件失败 {rel}：{e}")))?;
                backup_bytes += osize as i64;
                (
                    "overwritten".to_string(),
                    Some(osha),
                    Some(osize as i64),
                    Some(format!("{backup_rel_dir}/{rel}")),
                    Some(b_path),
                )
            } else {
                ("added".to_string(), None, None, None, None)
            };

            let snapshot_rel_path = if let Some((snap_dir, snap_rel_dir)) = snapshot_dir {
                let s_path = resolve_under_root(snap_dir, &rel)?;
                if let Some(parent) = s_path.parent() {
                    fs::create_dir_all(parent)
                        .map_err(|e| err(format!("创建补丁副本目录失败：{e}")))?;
                }
                match &item.source {
                    PendingSource::File(p) => {
                        fs::copy(p, &s_path)
                            .map_err(|e| err(format!("保存补丁副本失败 {rel}：{e}")))?;
                    }
                    PendingSource::Bytes(b) => {
                        fs::write(&s_path, b)
                            .map_err(|e| err(format!("保存补丁副本失败 {rel}：{e}")))?;
                    }
                }
                snapshot_bytes += patch_size as i64;
                Some(format!("{snap_rel_dir}/{rel}"))
            } else {
                None
            };

            // Track before writing so a mid-write error rolls back properly.
            if let Some(parent) = dest.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| err(format!("创建游戏子目录失败 {rel}：{e}")))?;
            }
            let existed = backup_abs.is_some();
            applied.push(AppliedBackup {
                dest_path: dest.clone(),
                existed,
                backup_path: backup_abs,
            });
            match &item.source {
                PendingSource::File(p) => {
                    fs::copy(p, &dest)
                        .map_err(|e| err(format!("写入补丁文件失败 {rel}：{e}")))?;
                }
                PendingSource::Bytes(b) => {
                    fs::write(&dest, b)
                        .map_err(|e| err(format!("写入补丁文件失败 {rel}：{e}")))?;
                }
            }

            records.push(NewPatchFile {
                rel_path: rel,
                action,
                orig_sha256: orig_sha,
                orig_size,
                patch_sha256: patch_sha,
                patch_size: patch_size as i64,
                backup_rel_path,
                snapshot_rel_path,
            });
        }
        Ok(())
    })();

    if let Err(error) = step {
        // Atomic rollback in reverse order.
        for item in applied.into_iter().rev() {
            if item.existed {
                if let Some(b) = item.backup_path {
                    let _ = fs::copy(&b, &item.dest_path);
                }
            } else {
                let _ = fs::remove_file(&item.dest_path);
                remove_empty_parents(&item.dest_path, install_dir);
            }
        }
        let _ = fs::remove_dir_all(backup_dir);
        if let Some((snap_dir, _)) = snapshot_dir {
            let _ = fs::remove_dir_all(snap_dir);
        }
        return Err(error);
    }

    Ok((records, backup_bytes, snapshot_bytes))
}

pub async fn apply_patch(
    app: &AppHandle,
    db: &sqlx::Pool<sqlx::Sqlite>,
    req: PatchApplyRequest,
) -> CmdResult<PatchApplyResult> {
    let _guard = resource_storage::operation_guard()?;
    ensure_game_not_running(app, req.game_id)?;

    let name = req.name.trim();
    if name.is_empty() {
        return Err(err("补丁名称不能为空"));
    }

    let game = crate::commands::games::game_get(app.clone(), req.game_id).await?;
    let install_dir = checked_install_dir(&game.game.install_path)?;
    let meta = load_staging_meta(app, &req.staging_id)?;
    if meta.game_id != req.game_id {
        return Err(err("补丁暂存会话不属于当前游戏"));
    }
    let staged_files = resolve_staged_files(
        Path::new(&meta.content_root),
        req.subroot.as_deref(),
        req.strip_root,
    )?;

    let mut writes: Vec<PendingWrite> = Vec::new();
    match req.mode {
        PatchInstallMode::Overlay => {
            let selected: HashSet<String> = req
                .selected_rel_paths
                .iter()
                .map(|p| p.to_ascii_lowercase())
                .collect();
            for f in &staged_files {
                if selected.is_empty() || selected.contains(&f.rel_path.to_ascii_lowercase()) {
                    writes.push(PendingWrite {
                        rel_path: f.rel_path.clone(),
                        source: PendingSource::File(f.abs_path.clone()),
                    });
                }
            }
            if writes.is_empty() {
                return Err(err("请至少选择一个要安装的补丁文件"));
            }
        }
        PatchInstallMode::Delta => {
            if req.delta_mappings.is_empty() {
                return Err(err("请至少指定一个差分补丁对应的目标原文件"));
            }
            let settings = store::patch_settings_get(db).await?;
            let xdelta3_bin = settings.xdelta3_path.clone();
            let by_rel: HashMap<String, PathBuf> = staged_files
                .iter()
                .map(|f| (f.rel_path.to_ascii_lowercase(), f.abs_path.clone()))
                .collect();

            for mapping in &req.delta_mappings {
                let patch_rel = normalize_rel_path(&mapping.patch_rel_path)?;
                let target_rel = normalize_rel_path(&mapping.target_rel_path)?;
                let patch_abs = by_rel
                    .get(&patch_rel.to_ascii_lowercase())
                    .cloned()
                    .ok_or_else(|| err(format!("暂存区找不到差分文件：{patch_rel}")))?;
                let target_abs = resolve_under_root(&install_dir, &target_rel)?;
                if !target_abs.is_file() {
                    return Err(err(format!("游戏目录中找不到待打补丁的原文件：{target_rel}")));
                }
                let xdelta_owned = xdelta3_bin.clone();
                let output_bytes = tokio::task::spawn_blocking(move || {
                    delta::apply_delta_file(&target_abs, &patch_abs, xdelta_owned.as_deref())
                })
                .await
                .map_err(|e| err(format!("差分补丁任务中断：{e}")))?
                .map_err(err)?;
                writes.push(PendingWrite {
                    rel_path: target_rel,
                    source: PendingSource::Bytes(output_bytes),
                });
            }
        }
        PatchInstallMode::Installer => {
            return Err(err("独立安装程序请通过专用运行入口执行"));
        }
    }

    let patch_id = unique_id("patch");
    let patches_root = patches_resource_root(app)?;
    let backup_rel_dir = format!("backups/game_{}/{patch_id}", req.game_id);
    let backup_dir = patches_root.join(&backup_rel_dir);

    let snapshot_rel_dir = req
        .keep_toggle_copy
        .then(|| format!("snapshots/game_{}/{patch_id}", req.game_id));
    let snapshot_dir = snapshot_rel_dir
        .as_ref()
        .map(|rel| patches_root.join(rel));

    let install_for_work = install_dir.clone();
    let backup_for_work = backup_dir.clone();
    let snapshot_for_work = snapshot_dir.clone();
    let snapshot_rel_for_work = snapshot_rel_dir.clone();
    let backup_rel_for_work = backup_rel_dir.clone();

    let (records, backup_bytes, snapshot_bytes) = tokio::task::spawn_blocking(move || {
        execute_file_transaction(
            &install_for_work,
            &backup_for_work,
            &backup_rel_for_work,
            snapshot_for_work
                .as_deref()
                .zip(snapshot_rel_for_work.as_deref()),
            &writes,
        )
    })
    .await
    .map_err(|e| err(format!("补丁写入任务中断：{e}")))??;

    let new_launchers: Vec<String> = records
        .iter()
        .filter(|r| {
            let l = r.rel_path.to_ascii_lowercase();
            (l.ends_with(".exe") || l.ends_with(".bat") || l.ends_with(".cmd"))
                && !["unins", "uninstall", "setup", "install"]
                    .iter()
                    .any(|kw| l.contains(kw))
        })
        .map(|r| install_dir.join(&r.rel_path).to_string_lossy().into_owned())
        .collect();

    let effective_backup_rel = (backup_bytes > 0).then_some(backup_rel_dir.as_str());
    let effective_snapshot_rel = (snapshot_bytes > 0)
        .then_some(snapshot_rel_dir.as_deref())
        .flatten();

    let patch = store::insert_patch(
        db,
        &patch_id,
        req.game_id,
        name,
        req.category,
        req.version.as_deref().map(str::trim).filter(|s| !s.is_empty()),
        req.source
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("local"),
        req.source_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty()),
        req.mode,
        req.keep_toggle_copy,
        effective_backup_rel,
        effective_snapshot_rel,
        backup_bytes,
        snapshot_bytes,
        req.notes.as_deref().map(str::trim).filter(|s| !s.is_empty()),
        &records,
    )
    .await?;

    let _ = discard_staging(app, &req.staging_id);

    Ok(PatchApplyResult {
        patch,
        new_launchers,
    })
}

/// Snapshot of `(size, modified_nanos)` keyed by normalized relative path.
fn snapshot_dir_tree(
    dir: &Path,
    root: &Path,
    out: &mut HashMap<String, (u64, u128)>,
) -> CmdResult<()> {
    let entries = fs::read_dir(dir)
        .map_err(|e| err(format!("扫描目录失败 {}：{e}", dir.display())))?;
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else { continue };
        if is_link(&meta) {
            continue;
        }
        if meta.is_dir() {
            snapshot_dir_tree(&path, root, out)?;
        } else if meta.is_file() {
            if let Ok(rel) = path.strip_prefix(root) {
                let norm = rel.to_string_lossy().replace('\\', "/");
                let mtime = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_nanos())
                    .unwrap_or(0);
                out.insert(norm, (meta.len(), mtime));
            }
        }
    }
    Ok(())
}

pub async fn run_installer_patch(
    app: &AppHandle,
    db: &sqlx::Pool<sqlx::Sqlite>,
    req: PatchInstallerRunRequest,
) -> CmdResult<PatchInstallerRunResult> {
    let _guard = resource_storage::operation_guard()?;
    ensure_game_not_running(app, req.game_id)?;

    let name = req.name.trim();
    if name.is_empty() {
        return Err(err("补丁名称不能为空"));
    }

    let installer = PathBuf::from(req.installer_path.trim());
    if !installer.is_file() {
        return Err(err("找不到要运行的补丁安装程序"));
    }
    let installer_meta = fs::symlink_metadata(&installer)
        .map_err(|e| err(format!("无法读取安装程序属性：{e}")))?;
    if is_link(&installer_meta) {
        return Err(err("出于安全考虑，不支持运行符号链接安装程序"));
    }

    let game = crate::commands::games::game_get(app.clone(), req.game_id).await?;
    let install_dir = checked_install_dir(&game.game.install_path)?;

    let install_for_before = install_dir.clone();
    let before_snap = tokio::task::spawn_blocking(move || -> CmdResult<_> {
        let mut snap = HashMap::new();
        snapshot_dir_tree(&install_for_before, &install_for_before, &mut snap)?;
        Ok(snap)
    })
    .await
    .map_err(|e| err(format!("安装前扫描目录中断：{e}")))??;

    let le_command = if req.use_locale_emulator {
        #[cfg(windows)]
        {
            crate::launcher::locale::validate_game(&installer)?;
            let le_exe = crate::launcher::locale::bundled_path(app)?;
            let args = crate::launcher::locale::arguments(&installer, &[], true);
            Some((le_exe, args))
        }
        #[cfg(not(windows))]
        {
            return Err(err("当前系统不支持 Locale Emulator 转区运行"));
        }
    } else {
        None
    };

    let installer_dir = installer
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| install_dir.clone());
    let installer_clone = installer.clone();

    let status = tokio::task::spawn_blocking(move || -> CmdResult<Option<i32>> {
        let mut cmd = if let Some((le_exe, args)) = le_command {
            let mut c = Command::new(le_exe);
            c.args(args);
            c
        } else {
            Command::new(&installer_clone)
        };
        cmd.current_dir(&installer_dir);
        let output_status = cmd
            .status()
            .map_err(|e| err(format!("启动补丁安装程序失败：{e}")))?;
        Ok(output_status.code())
    })
    .await
    .map_err(|e| err(format!("等待安装程序结束失败：{e}")))??;

    let install_for_after = install_dir.clone();
    let (records, new_launchers, added_count, modified_count) = tokio::task::spawn_blocking(move || -> CmdResult<_> {
        let mut after_snap = HashMap::new();
        snapshot_dir_tree(&install_for_after, &install_for_after, &mut after_snap)?;

        let mut records = Vec::new();
        let mut new_launchers = Vec::new();
        let mut added_count = 0usize;
        let mut modified_count = 0usize;

        let mut sorted_keys: Vec<String> = after_snap.keys().cloned().collect();
        sorted_keys.sort();
        for rel in sorted_keys {
            let (after_sz, after_mt) = after_snap[&rel];
            let action = match before_snap.get(&rel) {
                None => {
                    added_count += 1;
                    "added"
                }
                Some((b_sz, b_mt)) if *b_sz != after_sz || *b_mt != after_mt => {
                    modified_count += 1;
                    "overwritten"
                }
                Some(_) => continue,
            };
            let abs = install_for_after.join(&rel);
            let (patch_sha, patch_size) = sha256_file(&abs)?;
            if action == "added" {
                let lower = rel.to_ascii_lowercase();
                if (lower.ends_with(".exe") || lower.ends_with(".bat") || lower.ends_with(".cmd"))
                    && !["unins", "uninstall", "setup", "install"]
                        .iter()
                        .any(|kw| lower.contains(kw))
                {
                    new_launchers.push(abs.to_string_lossy().into_owned());
                }
            }
            records.push(NewPatchFile {
                rel_path: rel,
                action: action.to_string(),
                orig_sha256: None,
                orig_size: None,
                patch_sha256: patch_sha,
                patch_size: patch_size as i64,
                backup_rel_path: None,
                snapshot_rel_path: None,
            });
        }
        Ok((records, new_launchers, added_count, modified_count))
    })
    .await
    .map_err(|e| err(format!("安装后扫描目录中断：{e}")))??;

    let patch = if records.is_empty() {
        None
    } else {
        let patch_id = unique_id("patch");
        Some(
            store::insert_patch(
                db,
                &patch_id,
                req.game_id,
                name,
                req.category,
                req.version.as_deref().map(str::trim).filter(|s| !s.is_empty()),
                req.source
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("local"),
                req.source_url
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty()),
                PatchInstallMode::Installer,
                false,
                None,
                None,
                0,
                0,
                req.notes.as_deref().map(str::trim).filter(|s| !s.is_empty()),
                &records,
            )
            .await?,
        )
    };

    if let Some(sid) = req.staging_id.as_deref().filter(|s| !s.trim().is_empty()) {
        let _ = discard_staging(app, sid);
    }

    let message = if records.is_empty() {
        Some("安装程序已退出，但未检测到游戏安装目录中有新增或修改的文件。".into())
    } else {
        Some(format!(
            "安装程序已完成（新增 {added_count} 个文件，修改 {modified_count} 个文件）。"
        ))
    };

    Ok(PatchInstallerRunResult {
        exit_code: status,
        patch,
        added_count,
        modified_count,
        new_launchers,
        message,
    })
}

pub async fn toggle_patch(
    app: &AppHandle,
    db: &sqlx::Pool<sqlx::Sqlite>,
    patch_id: &str,
    enable: bool,
) -> CmdResult<PatchToggleResult> {
    let _guard = resource_storage::operation_guard()?;
    let patch_row = store::get_patch(db, patch_id)
        .await?
        .ok_or_else(|| err("找不到指定的补丁记录"))?;
    ensure_game_not_running(app, patch_row.game_id)?;

    if patch_row.keep_toggle_copy == 0 || patch_row.snapshot_rel_dir.is_none() {
        return Err(err("该补丁未保留启停副本，仅支持卸载恢复原版"));
    }

    let current_status = PatchStatus::from_db(&patch_row.status);
    if (enable && current_status == PatchStatus::Enabled)
        || (!enable && current_status == PatchStatus::Disabled)
    {
        return Ok(PatchToggleResult {
            patch: patch_row.into_public(),
            conflicts: Vec::new(),
            changed_files: 0,
            message: Some("补丁状态未变化".into()),
        });
    }

    let game = crate::commands::games::game_get(app.clone(), patch_row.game_id).await?;
    let install_dir = checked_install_dir(&game.game.install_path)?;
    let patches_root = patches_resource_root(app)?;
    let files = store::get_patch_files(db, patch_id).await?;

    // Check conflicts with other enabled patches.
    let other_owners = store::enabled_file_owners(db, patch_row.game_id, Some(patch_id)).await?;
    let mut owner_map: HashMap<String, (String, String)> = HashMap::new();
    for (rel_lower, pid, pname, _) in other_owners {
        owner_map.entry(rel_lower).or_insert((pid, pname));
    }

    let mut conflicts = Vec::new();
    for f in &files {
        if let Some((opid, opname)) = owner_map.get(&f.rel_path.to_ascii_lowercase()) {
            conflicts.push(PatchConflictDetail {
                rel_path: f.rel_path.clone(),
                reason: format!("文件同时被已启用的补丁「{opname}」占用"),
                owner_patch_id: Some(opid.clone()),
                owner_patch_name: Some(opname.clone()),
            });
        }
    }
    if !conflicts.is_empty() {
        return Ok(PatchToggleResult {
            patch: patch_row.into_public(),
            conflicts,
            changed_files: 0,
            message: Some("存在补丁文件冲突，请先停用或卸载冲突补丁后再切换".into()),
        });
    }

    let files_for_work = files;
    let install_for_work = install_dir;
    let patches_for_work = patches_root;
    let changed = tokio::task::spawn_blocking(move || -> CmdResult<usize> {
        let mut changed = 0usize;
        if enable {
            for f in &files_for_work {
                let snap_rel = f
                    .snapshot_rel_path
                    .as_deref()
                    .ok_or_else(|| err(format!("缺少补丁副本文件：{}", f.rel_path)))?;
                let snap_abs = patches_for_work.join(snap_rel);
                if !snap_abs.is_file() {
                    return Err(err(format!("补丁副本文件已丢失：{}", f.rel_path)));
                }
                let dest = resolve_under_root(&install_for_work, &f.rel_path)?;
                if let Some(parent) = dest.parent() {
                    fs::create_dir_all(parent)
                        .map_err(|e| err(format!("创建目标目录失败：{}：{e}", f.rel_path)))?;
                }
                fs::copy(&snap_abs, &dest)
                    .map_err(|e| err(format!("重新启用补丁失败 {}：{e}", f.rel_path)))?;
                changed += 1;
            }
        } else {
            for f in &files_for_work {
                let dest = resolve_under_root(&install_for_work, &f.rel_path)?;
                if f.action == "added" {
                    if dest.is_file() {
                        fs::remove_file(&dest)
                            .map_err(|e| err(format!("停用补丁移除文件失败 {}：{e}", f.rel_path)))?;
                        remove_empty_parents(&dest, &install_for_work);
                        changed += 1;
                    }
                } else if let Some(backup_rel) = f.backup_rel_path.as_deref() {
                    let backup_abs = patches_for_work.join(backup_rel);
                    if backup_abs.is_file() {
                        fs::copy(&backup_abs, &dest)
                            .map_err(|e| err(format!("停用补丁恢复原文件失败 {}：{e}", f.rel_path)))?;
                        changed += 1;
                    }
                }
            }
        }
        Ok(changed)
    })
    .await
    .map_err(|e| err(format!("切换补丁状态中断：{e}")))??;
    store::set_patch_status(
        db,
        patch_id,
        if enable { PatchStatus::Enabled } else { PatchStatus::Disabled },
    )
    .await?;

    let updated = store::get_patch(db, patch_id)
        .await?
        .ok_or_else(|| err("读取更新后的补丁状态失败"))?;
    Ok(PatchToggleResult {
        patch: updated.into_public(),
        conflicts: Vec::new(),
        changed_files: changed,
        message: Some(if enable { "补丁已重新启用" } else { "补丁已停用并恢复原文件" }.into()),
    })
}

pub async fn uninstall_patch(
    app: &AppHandle,
    db: &sqlx::Pool<sqlx::Sqlite>,
    req: PatchUninstallRequest,
) -> CmdResult<PatchUninstallResult> {
    let _guard = resource_storage::operation_guard()?;
    let patch_row = store::get_patch(db, &req.patch_id)
        .await?
        .ok_or_else(|| err("找不到指定的补丁记录"))?;
    ensure_game_not_running(app, patch_row.game_id)?;

    let game = crate::commands::games::game_get(app.clone(), patch_row.game_id).await?;
    let install_dir = checked_install_dir(&game.game.install_path)?;
    let patches_root = patches_resource_root(app)?;
    let files = store::get_patch_files(db, &req.patch_id).await?;
    let is_enabled = PatchStatus::from_db(&patch_row.status) == PatchStatus::Enabled;

    let other_owners =
        store::enabled_file_owners(db, patch_row.game_id, Some(&req.patch_id)).await?;
    let mut owner_map: HashMap<String, (String, String)> = HashMap::new();
    for (rel_lower, pid, pname, _) in other_owners {
        owner_map.entry(rel_lower).or_insert((pid, pname));
    }

    let strategy = req.strategy.unwrap_or(UninstallStrategy::AbortOnConflict);
    let files_for_check = files.clone();
    let install_for_check = install_dir.clone();
    let (conflicts, conflict_paths) = tokio::task::spawn_blocking(move || {
        let mut conflicts = Vec::new();
        let mut conflict_paths: HashSet<String> = HashSet::new();
        if is_enabled {
            for f in &files_for_check {
                if let Some((opid, opname)) = owner_map.get(&f.rel_path.to_ascii_lowercase()) {
                    conflict_paths.insert(f.rel_path.to_ascii_lowercase());
                    conflicts.push(PatchConflictDetail {
                        rel_path: f.rel_path.clone(),
                        reason: format!("已被较新的已启用补丁「{opname}」覆盖"),
                        owner_patch_id: Some(opid.clone()),
                        owner_patch_name: Some(opname.clone()),
                    });
                    continue;
                }
                let dest = install_for_check.join(&f.rel_path);
                if dest.is_file() {
                    if let Ok((disk_sha, _)) = sha256_file(&dest) {
                        if disk_sha != f.patch_sha256 {
                            conflict_paths.insert(f.rel_path.to_ascii_lowercase());
                            conflicts.push(PatchConflictDetail {
                                rel_path: f.rel_path.clone(),
                                reason: "磁盘上的文件在打补丁后曾被手动或外部程序修改".into(),
                                owner_patch_id: None,
                                owner_patch_name: None,
                            });
                        }
                    }
                }
            }
        }
        (conflicts, conflict_paths)
    })
    .await
    .map_err(|e| err(format!("检查补丁冲突中断：{e}")))?;

    if !conflicts.is_empty() && strategy == UninstallStrategy::AbortOnConflict {
        return Ok(PatchUninstallResult {
            removed: false,
            conflicts,
            restored_files: 0,
            deleted_files: 0,
            skipped_files: 0,
            message: Some("检测到文件冲突或外部修改，请选择卸载策略后继续".into()),
        });
    }

    let backup_rel_dir_owned = patch_row.backup_rel_dir.clone();
    let snapshot_rel_dir_owned = patch_row.snapshot_rel_dir.clone();
    let (restored_files, deleted_files, skipped_files) = tokio::task::spawn_blocking(move || -> CmdResult<_> {
        let mut restored_files = 0usize;
        let mut deleted_files = 0usize;
        let mut skipped_files = 0usize;

        if is_enabled {
            for f in &files {
                if conflict_paths.contains(&f.rel_path.to_ascii_lowercase())
                    && strategy == UninstallStrategy::SkipConflicts
                {
                    skipped_files += 1;
                    continue;
                }
                let dest = resolve_under_root(&install_dir, &f.rel_path)?;
                if f.action == "added" {
                    if dest.is_file() {
                        fs::remove_file(&dest)
                            .map_err(|e| err(format!("删除补丁新增文件失败 {}：{e}", f.rel_path)))?;
                        remove_empty_parents(&dest, &install_dir);
                        deleted_files += 1;
                    }
                } else if let Some(backup_rel) = f.backup_rel_path.as_deref() {
                    let backup_abs = patches_root.join(backup_rel);
                    if backup_abs.is_file() {
                        if let Some(parent) = dest.parent() {
                            let _ = fs::create_dir_all(parent);
                        }
                        fs::copy(&backup_abs, &dest)
                            .map_err(|e| err(format!("恢复原文件失败 {}：{e}", f.rel_path)))?;
                        restored_files += 1;
                    } else {
                        skipped_files += 1;
                    }
                } else {
                    skipped_files += 1;
                }
            }
        }

        if let Some(b_rel) = backup_rel_dir_owned.as_deref() {
            let dir = patches_root.join(b_rel);
            if dir.exists() {
                let _ = fs::remove_dir_all(dir);
            }
        }
        if let Some(s_rel) = snapshot_rel_dir_owned.as_deref() {
            let dir = patches_root.join(s_rel);
            if dir.exists() {
                let _ = fs::remove_dir_all(dir);
            }
        }
        Ok((restored_files, deleted_files, skipped_files))
    })
    .await
    .map_err(|e| err(format!("卸载补丁中断：{e}")))??;

    store::delete_patch(db, &req.patch_id).await?;

    Ok(PatchUninstallResult {
        removed: true,
        conflicts,
        restored_files,
        deleted_files,
        skipped_files,
        message: Some("补丁已卸载".into()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transactional_apply_creates_backup_and_rolls_back_on_error() {
        let root = std::env::temp_dir().join(format!(
            "koipage-patch-tx-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        let install = root.join("game");
        let backup = root.join("patches/backups/p1");
        let snap = root.join("patches/snapshots/p1");
        let src_dir = root.join("src");
        fs::create_dir_all(&install).unwrap();
        fs::create_dir_all(&src_dir).unwrap();

        fs::write(install.join("script.xp3"), b"ORIGINAL_DATA").unwrap();
        fs::write(src_dir.join("script.xp3"), b"PATCHED_DATA").unwrap();
        fs::write(src_dir.join("new.dll"), b"NEW_DLL").unwrap();

        let writes = vec![
            PendingWrite {
                rel_path: "script.xp3".into(),
                source: PendingSource::File(src_dir.join("script.xp3")),
            },
            PendingWrite {
                rel_path: "sub/new.dll".into(),
                source: PendingSource::File(src_dir.join("new.dll")),
            },
        ];

        let (records, b_bytes, s_bytes) = execute_file_transaction(
            &install,
            &backup,
            "backups/p1",
            Some((&snap, "snapshots/p1")),
            &writes,
        )
        .unwrap();

        assert_eq!(records.len(), 2);
        assert_eq!(b_bytes, b"ORIGINAL_DATA".len() as i64);
        assert_eq!(s_bytes, (b"PATCHED_DATA".len() + b"NEW_DLL".len()) as i64);
        assert_eq!(fs::read(install.join("script.xp3")).unwrap(), b"PATCHED_DATA");
        assert_eq!(fs::read(install.join("sub/new.dll")).unwrap(), b"NEW_DLL");
        assert_eq!(fs::read(backup.join("script.xp3")).unwrap(), b"ORIGINAL_DATA");
        assert_eq!(fs::read(snap.join("sub/new.dll")).unwrap(), b"NEW_DLL");

        // Now test rollback when a second write fails (target is a missing file path).
        let backup2 = root.join("patches/backups/p2");
        let writes_fail = vec![
            PendingWrite {
                rel_path: "script.xp3".into(),
                source: PendingSource::Bytes(b"HALF_WRITTEN".to_vec()),
            },
            PendingWrite {
                rel_path: "extra.txt".into(),
                source: PendingSource::File(src_dir.join("does_not_exist.bin")),
            },
        ];
        assert!(execute_file_transaction(&install, &backup2, "backups/p2", None, &writes_fail).is_err());
        // Original patched content from p1 must be restored cleanly.
        assert_eq!(fs::read(install.join("script.xp3")).unwrap(), b"PATCHED_DATA");
        assert!(!backup2.exists());

        let _ = fs::remove_dir_all(&root);
    }
}
