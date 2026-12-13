//! Heuristic save-directory detection for visual novels / Galgames.
//!
//! Recognizes common VN engines from the game's install directory, inspects
//! local save folders (`savedata`, `save`, `UserData`, ...), and scans standard
//! Windows user-data roots (`AppData\Roaming`, `AppData\Local`,
//! `AppData\LocalLow`, `Documents`, `Saved Games`) for matching developer /
//! title folders.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use serde::Serialize;
use tauri::AppHandle;

use super::error::{CmdError, CmdResult};
use super::games::pool;

const MAX_SCAN_ENTRIES_PER_ROOT: usize = 400;
const MAX_CANDIDATES: usize = 8;

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SaveCandidate {
    pub path: String,
    pub reason: String,
    pub file_count: usize,
    pub latest_modified_at: Option<String>,
    pub confidence: u8,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SaveDetectResult {
    pub engine: Option<String>,
    pub candidates: Vec<SaveCandidate>,
}

fn format_system_time(time: SystemTime) -> Option<String> {
    let dt = time::OffsetDateTime::from(time);
    dt.format(&time::format_description::well_known::Rfc3339).ok()
}

/// Inspect up to depth 2 of `install_dir` to recognize common VN engines.
pub fn detect_engine(install_dir: &Path) -> Option<&'static str> {
    if !install_dir.is_dir() {
        return None;
    }

    let mut has_xp3 = false;
    let mut has_krkr_exe = false;
    let mut has_siglus = false;
    let mut has_bgi = false;
    let mut has_pfs = false;
    let mut has_ypf = false;
    let mut has_unity = false;
    let mut has_renpy = false;
    let mut has_rpgmaker = false;
    let mut has_qlie_pack = false;
    let mut has_catsystem = false;
    let mut has_majiro = false;

    let mut stack: Vec<(PathBuf, usize)> = vec![(install_dir.to_path_buf(), 0)];
    let mut visited = 0usize;

    while let Some((dir, depth)) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            visited += 1;
            if visited > 400 {
                break;
            }
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            let lower = name.to_ascii_lowercase();

            if path.is_dir() {
                if depth == 0 && lower == "renpy" {
                    has_renpy = true;
                }
                if depth == 0 && lower == "www" && path.join("save").is_dir() {
                    has_rpgmaker = true;
                }
                if depth < 2 {
                    stack.push((path, depth + 1));
                }
                continue;
            }

            if lower.ends_with(".xp3") {
                has_xp3 = true;
            } else if lower.starts_with("krkr") && lower.ends_with(".exe") {
                has_krkr_exe = true;
            } else if lower == "siglusengine.exe" || lower == "scene.pck" || lower == "gameexe.dat" {
                has_siglus = true;
            } else if lower == "bgi.exe" || lower == "sysgrp.arc" || lower == "data01000.arc" {
                has_bgi = true;
            } else if lower.ends_with(".pfs") {
                has_pfs = true;
            } else if lower.ends_with(".ypf") {
                has_ypf = true;
            } else if lower == "unityplayer.dll" {
                has_unity = true;
            } else if lower.ends_with(".rpa") {
                has_renpy = true;
            } else if lower.starts_with("game.rgss") {
                has_rpgmaker = true;
            } else if lower.ends_with(".pack") {
                has_qlie_pack = true;
            } else if lower.ends_with(".int") {
                has_catsystem = true;
            } else if lower.ends_with(".mjv") {
                has_majiro = true;
            }
        }
    }

    if has_xp3 || has_krkr_exe {
        Some("Kirikiri (吉里吉里)")
    } else if has_siglus {
        Some("SiglusEngine / RealLive")
    } else if has_bgi {
        Some("BGI / Ethornell")
    } else if has_pfs {
        Some("Artemis Engine")
    } else if has_ypf {
        Some("Yu-Ris")
    } else if has_unity {
        Some("Unity")
    } else if has_renpy {
        Some("Ren'Py")
    } else if has_rpgmaker {
        Some("RPG Maker")
    } else if has_qlie_pack {
        Some("QLIE")
    } else if has_catsystem {
        Some("CatSystem2")
    } else if has_majiro {
        Some("Majiro")
    } else {
        None
    }
}

fn normalize_token(raw: &str) -> String {
    raw.chars()
        .filter(|c| !c.is_whitespace() && !"_-・･:：/\\()[]（）【】「」『』*~!！?？.".contains(*c))
        .flat_map(|c| c.to_lowercase())
        .collect()
}

fn build_tokens(title: &str, original_title: Option<&str>, developer: Option<&str>) -> (Vec<String>, Vec<String>) {
    const GENERIC: &[&str] = &["game", "data", "save", "savedata", "saves", "userdata", "steam", "windows"];
    let mut title_tokens = Vec::new();
    let mut dev_tokens = Vec::new();

    for source in [Some(title), original_title.filter(|s| !s.trim().is_empty())].into_iter().flatten() {
        let full = normalize_token(source);
        if full.chars().count() >= 2 && !GENERIC.contains(&full.as_str()) {
            title_tokens.push(full);
        }
        // Also split on common separators (`:`, `-`, `/`, whitespace) for sub-phrases.
        for part in source.split([':', '：', '-', '/', '(', '（', '[', '【', ' ']) {
            let norm = normalize_token(part);
            if norm.chars().count() >= 3 && !GENERIC.contains(&norm.as_str()) && !title_tokens.contains(&norm) {
                title_tokens.push(norm);
            }
        }
    }

    if let Some(dev) = developer.map(str::trim).filter(|s| !s.is_empty()) {
        let norm = normalize_token(dev);
        if norm.chars().count() >= 2 && !GENERIC.contains(&norm.as_str()) {
            dev_tokens.push(norm);
        }
        for part in dev.split(['/', '&', '・', ' ']) {
            let sub = normalize_token(part);
            if sub.chars().count() >= 3 && !GENERIC.contains(&sub.as_str()) && !dev_tokens.contains(&sub) {
                dev_tokens.push(sub);
            }
        }
    }

    (title_tokens, dev_tokens)
}

fn inspect_save_dir(dir: &Path) -> (usize, Option<SystemTime>, Option<String>) {
    let mut count = 0usize;
    let mut latest: Option<SystemTime> = None;

    let Ok(entries) = fs::read_dir(dir) else {
        return (0, None, None);
    };
    for entry in entries.flatten().take(256) {
        let path = entry.path();
        if path.is_file() {
            count += 1;
            if let Ok(meta) = entry.metadata() {
                if let Ok(modified) = meta.modified() {
                    if latest.is_none_or(|cur| modified > cur) {
                        latest = Some(modified);
                    }
                }
            }
        } else if path.is_dir() {
            // Count one level deeper (e.g. `UserData/save` or slot folders) without heavy recursion.
            if let Ok(sub) = fs::read_dir(&path) {
                for sub_entry in sub.flatten().take(64) {
                    if sub_entry.path().is_file() {
                        count += 1;
                        if let Ok(meta) = sub_entry.metadata() {
                            if let Ok(modified) = meta.modified() {
                                if latest.is_none_or(|cur| modified > cur) {
                                    latest = Some(modified);
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    let formatted = latest.and_then(format_system_time);
    (count, latest, formatted)
}

fn token_matches(dir_norm: &str, token: &str) -> bool {
    if dir_norm.is_empty() || token.is_empty() {
        return false;
    }
    dir_norm == token || dir_norm.contains(token) || (dir_norm.chars().count() >= 4 && token.contains(dir_norm))
}

fn record_candidate(
    map: &mut HashMap<PathBuf, (SaveCandidate, Option<SystemTime>)>,
    path: &Path,
    reason: String,
    base_confidence: u8,
) {
    if !path.is_dir() {
        return;
    }
    let key = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    let (file_count, latest, latest_modified_at) = inspect_save_dir(path);
    let confidence = if file_count > 0 {
        base_confidence.saturating_add(5).min(100)
    } else {
        base_confidence.saturating_sub(15)
    };
    let display_path = path.to_string_lossy().into_owned();

    match map.get_mut(&key) {
        Some((existing, existing_time)) => {
            if confidence > existing.confidence {
                existing.confidence = confidence;
                existing.reason = reason;
                existing.path = display_path;
            }
            if file_count > existing.file_count {
                existing.file_count = file_count;
            }
            if latest > *existing_time {
                *existing_time = latest;
                existing.latest_modified_at = latest_modified_at;
            }
        }
        None => {
            map.insert(
                key,
                (
                    SaveCandidate {
                        path: display_path,
                        reason,
                        file_count,
                        latest_modified_at,
                        confidence,
                    },
                    latest,
                ),
            );
        }
    }
}

pub fn detect_candidates_in_roots(
    install_dir: Option<&Path>,
    title: &str,
    original_title: Option<&str>,
    developer: Option<&str>,
    extra_roots: &[(&str, PathBuf)],
) -> SaveDetectResult {
    let engine = install_dir.and_then(detect_engine).map(str::to_string);
    let mut found: HashMap<PathBuf, (SaveCandidate, Option<SystemTime>)> = HashMap::new();

    // 1. Direct local save directories inside the game's install path.
    if let Some(install) = install_dir.filter(|p| p.is_dir()) {
        const LOCAL_SAVE_DIRS: &[&str] = &[
            "savedata",
            "save",
            "saves",
            "SaveData",
            "UserData",
            "userdata",
            "www/save",
            "game/saves",
        ];
        for rel in LOCAL_SAVE_DIRS {
            let candidate = install.join(rel);
            if candidate.is_dir() {
                record_candidate(
                    &mut found,
                    &candidate,
                    format!("游戏安装目录下发现「{rel}」"),
                    88,
                );
            }
        }
    }

    // 2. External Windows user-data roots (AppData / Documents / Saved Games).
    let (title_tokens, dev_tokens) = build_tokens(title, original_title, developer);
    if !title_tokens.is_empty() || !dev_tokens.is_empty() {
        for (root_label, root_path) in extra_roots {
            if !root_path.is_dir() {
                continue;
            }
            let Ok(level1) = fs::read_dir(root_path) else {
                continue;
            };
            let mut scanned = 0usize;
            for entry1 in level1.flatten() {
                if scanned >= MAX_SCAN_ENTRIES_PER_ROOT {
                    break;
                }
                scanned += 1;
                let path1 = entry1.path();
                if !path1.is_dir() {
                    continue;
                }
                let name1 = entry1.file_name().to_string_lossy().to_string();
                let norm1 = normalize_token(&name1);

                let matched_title1 = title_tokens.iter().any(|t| token_matches(&norm1, t));
                let matched_dev1 = dev_tokens.iter().any(|d| token_matches(&norm1, d));

                if matched_title1 {
                    let score = if engine.as_deref() == Some("Unity") && *root_label == "AppData\\LocalLow" {
                        84
                    } else {
                        80
                    };
                    record_candidate(
                        &mut found,
                        &path1,
                        format!("{root_label} 中匹配作品名称「{name1}」"),
                        score,
                    );
                }

                // Special Ren'Py folder inside %APPDATA%\RenPy\<game_name>
                let check_children = matched_dev1 || matched_title1 || norm1 == "renpy";
                if !check_children {
                    continue;
                }

                let Ok(level2) = fs::read_dir(&path1) else {
                    continue;
                };
                for entry2 in level2.flatten().take(120) {
                    if scanned >= MAX_SCAN_ENTRIES_PER_ROOT {
                        break;
                    }
                    scanned += 1;
                    let path2 = entry2.path();
                    if !path2.is_dir() {
                        continue;
                    }
                    let name2 = entry2.file_name().to_string_lossy().to_string();
                    let norm2 = normalize_token(&name2);

                    let matched_title2 = title_tokens.iter().any(|t| token_matches(&norm2, t));
                    if matched_dev1 && matched_title2 {
                        record_candidate(
                            &mut found,
                            &path2,
                            format!("{root_label}\\{name1} 中同时匹配厂商与作品「{name2}」"),
                            92,
                        );
                    } else if norm1 == "renpy" && matched_title2 {
                        record_candidate(
                            &mut found,
                            &path2,
                            format!("{root_label}\\RenPy 中匹配作品「{name2}」"),
                            90,
                        );
                    } else if matched_title1 && ["save", "savedata", "saves", "userdata"].contains(&norm2.as_str()) {
                        record_candidate(
                            &mut found,
                            &path2,
                            format!("{root_label}\\{name1} 下的存档目录「{name2}」"),
                            90,
                        );
                    } else if matched_dev1 && title_tokens.is_empty() {
                        record_candidate(
                            &mut found,
                            &path2,
                            format!("{root_label} 中匹配开发商目录「{name1}\\{name2}」"),
                            68,
                        );
                    }
                }
            }
        }
    }

    let mut ranked: Vec<(SaveCandidate, Option<SystemTime>)> = found.into_values().collect();
    ranked.sort_by(|(a, ta), (b, tb)| {
        b.confidence
            .cmp(&a.confidence)
            .then_with(|| tb.cmp(ta))
            .then_with(|| b.file_count.cmp(&a.file_count))
            .then_with(|| a.path.cmp(&b.path))
    });

    let mut seen_paths = HashSet::new();
    let candidates = ranked
        .into_iter()
        .filter_map(|(c, _)| {
            if seen_paths.insert(c.path.clone()) {
                Some(c)
            } else {
                None
            }
        })
        .take(MAX_CANDIDATES)
        .collect();

    SaveDetectResult { engine, candidates }
}

fn default_windows_save_roots() -> Vec<(&'static str, PathBuf)> {
    let mut roots = Vec::new();
    if let Some(appdata) = std::env::var_os("APPDATA") {
        roots.push(("AppData\\Roaming", PathBuf::from(appdata)));
    }
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        let local_path = PathBuf::from(&local);
        roots.push(("AppData\\Local", local_path.clone()));
        if let Some(locallow) = local_path.parent().map(|p| p.join("LocalLow")) {
            roots.push(("AppData\\LocalLow", locallow));
        }
    }
    if let Some(profile) = std::env::var_os("USERPROFILE") {
        let home = PathBuf::from(profile);
        roots.push(("文档", home.join("Documents")));
        roots.push(("保存的游戏", home.join("Saved Games")));
    }
    roots
}

#[tauri::command]
pub async fn save_path_detect(app: AppHandle, game_id: i64) -> CmdResult<SaveDetectResult> {
    let db = pool(&app).await?;
    let row: Option<(String, Option<String>, Option<String>, String)> = sqlx::query_as(
        "SELECT title, original_title, developer, install_path FROM games WHERE id = ?",
    )
    .bind(game_id)
    .fetch_optional(&db)
    .await?;

    let (title, original_title, developer, install_path) =
        row.ok_or_else(|| CmdError("游戏不存在".into()))?;

    tauri::async_runtime::spawn_blocking(move || {
        let install_dir = (!install_path.trim().is_empty()).then(|| PathBuf::from(&install_path));
        let roots = default_windows_save_roots();
        detect_candidates_in_roots(
            install_dir.as_deref(),
            &title,
            original_title.as_deref(),
            developer.as_deref(),
            &roots,
        )
    })
    .await
    .map_err(|e| CmdError(format!("自动探测存档失败：{e}")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("koipage-save-detect-{label}-{}-{nanos}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn detect_engine_identifies_kirikiri_and_unity() {
        let krkr = temp_dir("krkr");
        fs::write(krkr.join("data.xp3"), b"xp3").unwrap();
        assert_eq!(detect_engine(&krkr), Some("Kirikiri (吉里吉里)"));
        let _ = fs::remove_dir_all(&krkr);

        let unity = temp_dir("unity");
        fs::write(unity.join("UnityPlayer.dll"), b"dll").unwrap();
        assert_eq!(detect_engine(&unity), Some("Unity"));
        let _ = fs::remove_dir_all(&unity);
    }

    #[test]
    fn detects_local_and_external_save_candidates() {
        let root = temp_dir("combo");
        let install = root.join("install");
        let docs = root.join("Documents");
        let local_save = install.join("savedata");
        let ext_save = docs.join("Yuzusoft").join("SenrenBanka");
        fs::create_dir_all(&local_save).unwrap();
        fs::create_dir_all(&ext_save).unwrap();
        fs::write(install.join("data.xp3"), b"xp3").unwrap();
        fs::write(local_save.join("save01.bmp"), b"save").unwrap();
        fs::write(ext_save.join("data01.ksd"), b"save").unwrap();

        let result = detect_candidates_in_roots(
            Some(&install),
            "千恋万花",
            Some("Senren * Banka"),
            Some("Yuzusoft"),
            &[("文档", docs)],
        );

        assert_eq!(result.engine.as_deref(), Some("Kirikiri (吉里吉里)"));
        assert!(result.candidates.len() >= 2);
        assert!(result.candidates.iter().any(|c| c.path == ext_save.to_string_lossy()));
        assert!(result.candidates.iter().any(|c| c.path == local_save.to_string_lossy()));
        assert_eq!(result.candidates[0].confidence >= result.candidates[1].confidence, true);

        let _ = fs::remove_dir_all(&root);
    }
}
