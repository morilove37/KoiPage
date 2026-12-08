//! Named launch presets: one game can ship several entry points (a patched exe,
//! a windowed build, a `start.bat`), and switching between them should not mean
//! retyping the paths every time.
//!
//! Presets only override the executable, arguments and working directory. The
//! locale / Magpie / Luna switches stay on the per-game launch profile so the
//! two features never fight over the same setting.

use serde::{Deserialize, Serialize};
use sqlx::{Pool, Sqlite};
use tauri::AppHandle;

use super::error::{CmdError, CmdResult};
use super::games::pool;

/// Presets are a convenience list, not a database — this bound only stops a
/// pathological payload from being written into the settings table.
const MAX_PRESETS: usize = 24;
const MAX_NAME: usize = 40;

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LaunchPreset {
    pub name: String,
    #[serde(default)]
    pub exe_path: String,
    #[serde(default)]
    pub launch_args: String,
    #[serde(default)]
    pub workdir: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PresetSet {
    /// Index into `presets`; out-of-range values fall back to "no preset".
    #[serde(default)]
    pub active: Option<usize>,
    #[serde(default)]
    pub presets: Vec<LaunchPreset>,
}

fn key(game_id: i64) -> String {
    format!("game_launch_presets_{game_id}")
}

fn normalise(mut set: PresetSet) -> CmdResult<PresetSet> {
    if set.presets.len() > MAX_PRESETS {
        return Err(CmdError(format!("启动配置最多 {MAX_PRESETS} 套")));
    }
    for preset in &mut set.presets {
        preset.name = preset.name.trim().to_owned();
        preset.exe_path = preset.exe_path.trim().to_owned();
        preset.launch_args = preset.launch_args.trim().to_owned();
        preset.workdir = preset.workdir.trim().to_owned();
        if preset.name.is_empty() {
            return Err(CmdError("启动配置需要名称".into()));
        }
        if preset.name.chars().count() > MAX_NAME {
            return Err(CmdError(format!("启动配置名称不能超过 {MAX_NAME} 个字")));
        }
        if preset.exe_path.chars().any(|c| c == '\0' || c == '\n' || c == '\r') {
            return Err(CmdError("可执行文件路径包含无效字符".into()));
        }
    }
    let duplicate = set.presets.iter().enumerate().any(|(index, preset)| {
        set.presets[index + 1..]
            .iter()
            .any(|other| other.name.eq_ignore_ascii_case(&preset.name))
    });
    if duplicate {
        return Err(CmdError("启动配置名称不能重复".into()));
    }
    if set.active.is_some_and(|index| index >= set.presets.len()) {
        set.active = None;
    }
    Ok(set)
}

async fn read(db: &Pool<Sqlite>, game_id: i64) -> CmdResult<PresetSet> {
    let stored: Option<String> = sqlx::query_scalar("SELECT value FROM settings WHERE key = ?")
        .bind(key(game_id))
        .fetch_optional(db)
        .await?;
    let Some(stored) = stored else { return Ok(PresetSet::default()) };
    // A corrupted row must not make the game unlaunchable; fall back to "no
    // presets" and let the user re-save.
    Ok(serde_json::from_str(&stored).unwrap_or_default())
}

/// The executable/arguments/workdir the next launch should use.
///
/// Returns `None` when no preset is active, so the caller keeps whatever the
/// game row says.
pub(crate) async fn active_target(
    db: &Pool<Sqlite>,
    game_id: i64,
) -> CmdResult<Option<LaunchPreset>> {
    let set = read(db, game_id).await?;
    let Some(preset) = set.active.and_then(|index| set.presets.get(index)) else {
        return Ok(None);
    };
    if preset.exe_path.is_empty() {
        return Ok(None);
    }
    Ok(Some(preset.clone()))
}

#[tauri::command]
pub async fn launch_presets_get(app: AppHandle, game_id: i64) -> CmdResult<PresetSet> {
    let db = pool(&app).await?;
    read(&db, game_id).await
}

#[tauri::command]
pub async fn launch_presets_save(app: AppHandle, game_id: i64, set: PresetSet) -> CmdResult<PresetSet> {
    let set = normalise(set)?;
    let db = pool(&app).await?;
    let exists: Option<i64> = sqlx::query_scalar("SELECT id FROM games WHERE id = ?")
        .bind(game_id)
        .fetch_optional(&db)
        .await?;
    if exists.is_none() {
        return Err(super::util::not_found("game", game_id));
    }
    if set.presets.is_empty() {
        sqlx::query("DELETE FROM settings WHERE key = ?")
            .bind(key(game_id))
            .execute(&db)
            .await?;
        return Ok(set);
    }
    let json = serde_json::to_string(&set).map_err(|_| CmdError("启动配置保存失败".into()))?;
    sqlx::query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .bind(key(game_id))
        .bind(json)
        .execute(&db)
        .await?;
    Ok(set)
}

#[tauri::command]
pub async fn launch_preset_activate(app: AppHandle, game_id: i64, index: Option<usize>) -> CmdResult<PresetSet> {
    let db = pool(&app).await?;
    let mut set = read(&db, game_id).await?;
    if index.is_some_and(|index| index >= set.presets.len()) {
        return Err(CmdError("这套启动配置已经不存在".into()));
    }
    set.active = index;
    let json = serde_json::to_string(&set).map_err(|_| CmdError("启动配置保存失败".into()))?;
    sqlx::query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .bind(key(game_id))
        .bind(json)
        .execute(&db)
        .await?;
    Ok(set)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn preset(name: &str, exe: &str) -> LaunchPreset {
        LaunchPreset { name: name.into(), exe_path: exe.into(), launch_args: String::new(), workdir: String::new() }
    }

    #[test]
    fn names_are_trimmed_and_duplicates_are_rejected() {
        let set = PresetSet { active: None, presets: vec![preset("  窗口版 ", "a.exe"), preset("窗口版", "b.exe")] };
        assert!(normalise(set).is_err(), "case- and space-insensitive duplicates must collide");
    }

    #[test]
    fn an_out_of_range_active_index_degrades_to_no_preset() {
        let set = PresetSet { active: Some(9), presets: vec![preset("默认", "a.exe")] };
        let set = normalise(set).unwrap();
        assert_eq!(set.active, None, "a stale index must not point past the list");
    }

    #[test]
    fn empty_names_and_too_many_presets_are_refused() {
        assert!(normalise(PresetSet { active: None, presets: vec![preset("   ", "a.exe")] }).is_err());
        let many = PresetSet { active: None, presets: (0..MAX_PRESETS + 1).map(|i| preset(&format!("p{i}"), "a.exe")).collect() };
        assert!(normalise(many).is_err());
    }

    #[test]
    fn a_preset_without_an_executable_is_not_a_launch_target() {
        let set = PresetSet { active: Some(0), presets: vec![preset("空", "")] };
        let set = normalise(set).unwrap();
        assert_eq!(set.active, Some(0), "the preset itself is still valid");
    }
}
