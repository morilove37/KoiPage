//! Game-owned media references. Only a validated file selected for playback is granted to the WebView.

use super::{
    error::{CmdError, CmdResult},
    games::pool,
};
use lofty::{config::ParseOptions, file::TaggedFileExt, probe::Probe, tag::Accessor};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use sqlx::{SqliteConnection, SqlitePool};
use std::{
    cmp::Ordering,
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

#[path = "game_media_compat.rs"]
mod compatibility;
#[path = "game_media_cue.rs"]
mod cue;
#[path = "game_media_lyrics.rs"]
mod lyrics;

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Pv,
    Ost,
}

impl Kind {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::Pv => "pv",
            Self::Ost => "ost",
        }
    }

    pub(super) fn from_db(value: &str) -> Self {
        if value == "pv" { Self::Pv } else { Self::Ost }
    }

    fn extensions(self) -> &'static [&'static str] {
        match self {
            Self::Pv => &[
                "mp4", "webm", "m4v", "wmv", "avi", "mpg", "mpeg", "mov", "mkv", "flv", "asf",
                "ts", "mts", "m2ts", "m2v", "vob", "ogv", "3gp", "3g2",
            ],
            Self::Ost => &[
                "mp3", "flac", "wav", "m4a", "aac", "ogg", "oga", "opus", "wma", "ape", "aif",
                "aiff", "aifc", "alac", "mka", "mp2", "ac3", "eac3", "wv", "tta", "amr", "cue",
            ],
        }
    }

    fn matches_extension(self, extension: &str) -> bool {
        self.extensions().contains(&extension)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PickMode {
    Files,
    Folder,
    Replace,
}

#[tauri::command]
pub async fn game_media_pick(
    app: AppHandle,
    kind: Kind,
    mode: PickMode,
) -> CmdResult<Option<Vec<String>>> {
    if matches!(mode, PickMode::Folder) && matches!(kind, Kind::Pv) {
        return Err(error("请选择要添加的 PV 文件。"));
    }
    tauri::async_runtime::spawn_blocking(move || {
        // The plugin's frontend dialog command recursively grants the selected
        // folder to the asset protocol. Use the builder without that side effect.
        let picker = app.dialog().file().add_filter(
            if matches!(kind, Kind::Pv) {
                "视频"
            } else {
                "音频和 CUE 曲目表"
            },
            kind.extensions(),
        );
        let selection = match mode {
            PickMode::Files => picker.set_title("选择影音文件").blocking_pick_files(),
            PickMode::Folder => picker
                .set_title("选择原声带目录")
                .blocking_pick_folder()
                .map(|path| vec![path]),
            PickMode::Replace => picker
                .set_title("重新定位影音文件")
                .blocking_pick_file()
                .map(|path| vec![path]),
        };
        selection
            .map(|paths| {
                paths
                    .into_iter()
                    .map(|path| {
                        path.into_path()
                            .map(|path| path.to_string_lossy().into_owned())
                            .map_err(|_| error("请选择本地影音文件。"))
                    })
                    .collect()
            })
            .transpose()
    })
    .await
    .map_err(|_| error("无法打开影音文件选择窗口。"))?
}

#[derive(Clone, Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Media {
    id: i64,
    game_id: i64,
    kind: String,
    source: String,
    title: String,
    album: Option<String>,
    value: String,
    web_url: Option<String>,
    #[serde(skip)]
    disc: Option<i64>,
    #[serde(skip)]
    track: Option<i64>,
}

pub(super) fn error(message: impl Into<String>) -> CmdError {
    CmdError(message.into())
}

async fn install_path(db: &SqlitePool, game_id: i64) -> CmdResult<PathBuf> {
    let path: String = sqlx::query_scalar("SELECT install_path FROM games WHERE id = ?")
        .bind(game_id)
        .fetch_optional(db)
        .await?
        .ok_or_else(|| error("找不到这款游戏。"))?;
    Ok(PathBuf::from(path))
}

async fn get(db: &SqlitePool, game_id: i64, media_id: i64) -> CmdResult<Media> {
    sqlx::query_as("SELECT id, game_id, kind, source, title, album, value, web_url, disc, track FROM game_media WHERE game_id = ? AND id = ?")
        .bind(game_id).bind(media_id).fetch_optional(db).await?
        .ok_or_else(|| error("找不到这条影音记录。"))
}

#[tauri::command]
pub async fn game_media_list(app: AppHandle, game_id: i64) -> CmdResult<Vec<Media>> {
    let db = pool(&app).await?;
    list(&db, game_id).await
}

async fn list(db: &SqlitePool, game_id: i64) -> CmdResult<Vec<Media>> {
    let mut items: Vec<Media> = sqlx::query_as("SELECT id, game_id, kind, source, title, album, value, web_url, disc, track FROM game_media WHERE game_id = ? AND (source = 'file' OR (kind = 'pv' AND source IN ('steam', 'direct', 'link'))) ORDER BY position, id")
        .bind(game_id).fetch_all(db).await?;
    items.sort_by(|a, b| {
        a.kind.cmp(&b.kind).then_with(|| {
            if a.kind != "ost" {
                return Ordering::Equal;
            }
            a.album
                .cmp(&b.album)
                .then_with(|| a.disc.unwrap_or(1).cmp(&b.disc.unwrap_or(1)))
                .then_with(|| {
                    let a = cue::Reference::parse(&a.value);
                    let b = cue::Reference::parse(&b.value);
                    match (a, b) {
                        (Some(a), Some(b)) => natural_order(a.path, b.path),
                        (Some(_), None) => Ordering::Greater,
                        (None, Some(_)) => Ordering::Less,
                        (None, None) => Ordering::Equal,
                    }
                })
                .then_with(|| {
                    a.track
                        .unwrap_or(i64::MAX)
                        .cmp(&b.track.unwrap_or(i64::MAX))
                })
                .then_with(|| natural_order(&a.value, &b.value))
        })
    });
    Ok(items)
}

struct NewMedia {
    source: &'static str,
    title: String,
    album: Option<String>,
    value: String,
    web_url: Option<String>,
    disc: Option<u32>,
    track: Option<u32>,
}

async fn insert(db: &SqlitePool, game_id: i64, kind: Kind, items: Vec<NewMedia>) -> CmdResult<u64> {
    let mut tx = super::util::begin_write(db).await?;
    let count = insert_group(&mut tx, game_id, kind, items).await?;
    tx.commit().await?;
    Ok(count)
}

async fn insert_group(
    db: &mut SqliteConnection,
    game_id: i64,
    kind: Kind,
    items: Vec<NewMedia>,
) -> CmdResult<u64> {
    if items.is_empty() {
        return Ok(0);
    }
    let mut next_pos: i64 = sqlx::query_scalar(
        "SELECT COALESCE(MAX(position), 0) + 1 FROM game_media WHERE game_id = ?",
    )
    .bind(game_id)
    .fetch_one(&mut *db)
    .await?;
    let mut count = 0;
    for item in items {
        let affected = sqlx::query(
            "INSERT INTO game_media (game_id, kind, source, title, album, value, web_url, disc, track, position)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(game_id, kind, source, value) DO NOTHING",
        )
        .bind(game_id).bind(kind.as_str()).bind(item.source).bind(item.title).bind(item.album)
        .bind(item.value).bind(item.web_url).bind(item.disc.map(i64::from)).bind(item.track.map(i64::from))
        .bind(next_pos).execute(&mut *db).await?.rows_affected();
        if affected > 0 {
            next_pos += 1;
            count += affected;
        }
    }
    Ok(count)
}

fn extension(path: &Path) -> String {
    path.extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
}

fn checked_file(path: &Path, kind: Kind) -> CmdResult<PathBuf> {
    if !path.is_absolute() || !kind.matches_extension(&extension(path)) {
        return Err(error("请选择受支持的影音文件。"));
    }
    let file = path
        .canonicalize()
        .map_err(|_| error("找不到文件，请连接磁盘或重新定位。"))?;
    if !file.is_file() || !kind.matches_extension(&extension(&file)) {
        return Err(error("找不到受支持的影音文件，请重新定位。"));
    }
    Ok(file)
}

fn stored_path(file: &Path, install: Option<&Path>) -> String {
    if let Some(relative) = install.and_then(|root| file.strip_prefix(root).ok()) {
        return relative.to_string_lossy().into_owned();
    }
    file.to_string_lossy().into_owned()
}

fn local_path(value: &str, install: &Path) -> CmdResult<PathBuf> {
    let path = Path::new(value);
    if path.is_absolute() {
        return Ok(path.to_owned());
    }
    if !install.is_absolute()
        || !path
            .components()
            .all(|part| matches!(part, std::path::Component::Normal(_)))
    {
        return Err(error("安装目录不可用，请重新定位影音文件。"));
    }
    Ok(install.join(path))
}

const MAX_FILES: usize = 1000;
const MAX_SCANNED: usize = 30_000;

fn excluded_media_name(name: &str) -> bool {
    let name = name.to_lowercase();
    matches!(
        name.as_str(),
        "voice"
            | "voices"
            | "cv"
            | "se"
            | "sfx"
            | "soundeffects"
            | "sound effects"
            | "语音"
            | "音效"
            | "ボイス"
            | "効果音"
    ) || ["voice_", "voice-", "sfx_", "se_"]
        .iter()
        .any(|&prefix| name.starts_with(prefix))
        || name
            .strip_prefix("voice")
            .and_then(|rest| rest.chars().next())
            .is_some_and(|c| c.is_ascii_digit())
}

fn music_name(name: &str) -> bool {
    let name = name.to_lowercase();
    [
        "bgm",
        "ost",
        "music",
        "soundtrack",
        "original soundtrack",
        "原声",
        "配乐",
        "音楽",
        "サウンドトラック",
    ]
    .iter()
    .any(|&prefix| name.starts_with(prefix))
}

fn discovery_kind(relative: &Path) -> Option<Kind> {
    let extension = extension(relative);
    // Transport-stream files can still be picked explicitly. A game may
    // also contain TypeScript source files with this extension.
    if extension == "ts" {
        return None;
    }
    if Kind::Pv.matches_extension(&extension) {
        return Some(Kind::Pv);
    }
    if !Kind::Ost.matches_extension(&extension) {
        return None;
    }
    let parent = relative.parent()?;
    let file = relative.file_stem()?.to_string_lossy();
    let directories: Vec<_> = parent
        .components()
        .map(|part| part.as_os_str().to_string_lossy())
        .collect();
    if excluded_media_name(&file) || directories.iter().any(|name| excluded_media_name(name)) {
        return None;
    }
    (extension == "cue"
        || directories.is_empty()
        || music_name(&file)
        || directories.iter().any(|name| music_name(name)))
    .then_some(Kind::Ost)
}

#[derive(Default)]
struct DirectoryScan {
    limited: bool,
    skipped: bool,
}

fn collect_directory(
    root: &Path,
    kind: Option<Kind>,
    files: &mut Vec<PathBuf>,
) -> CmdResult<DirectoryScan> {
    let mut pending = vec![root.to_owned()];
    let mut scanned = 0;
    let mut status = DirectoryScan::default();
    while let Some(folder) = pending.pop() {
        let entries = match fs::read_dir(&folder) {
            Ok(entries) => entries,
            Err(_) if kind.is_none() && folder != root => {
                status.skipped = true;
                continue;
            }
            Err(_) => return Err(error("无法读取所选影音目录。")),
        };
        for entry in entries {
            let entry = match entry {
                Ok(entry) => entry,
                Err(_) if kind.is_none() => {
                    status.skipped = true;
                    continue;
                }
                Err(_) => return Err(error("无法读取影音目录中的项目。")),
            };
            scanned += 1;
            if scanned > MAX_SCANNED {
                status.limited = true;
                return Ok(status);
            }
            let Ok(ty) = entry.file_type() else {
                status.skipped = true;
                continue;
            };
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if entry
                    .metadata()
                    .map(|m| m.file_attributes() & 0x400 != 0)
                    .unwrap_or(true)
                {
                    continue;
                }
            }
            let path = entry.path();
            if ty.is_dir()
                && (kind.is_some() || !excluded_media_name(&entry.file_name().to_string_lossy()))
            {
                pending.push(path);
            } else if ty.is_file() {
                let accepted = match kind {
                    Some(kind) => kind.matches_extension(&extension(&path)),
                    None => path
                        .strip_prefix(root)
                        .ok()
                        .and_then(discovery_kind)
                        .is_some(),
                };
                if accepted {
                    if files.len() == MAX_FILES {
                        status.limited = true;
                        return Ok(status);
                    }
                    files.push(path);
                }
            }
        }
    }
    Ok(status)
}

fn filename(path: &Path) -> String {
    path.file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}

fn natural_order(a: &str, b: &str) -> Ordering {
    let chunks = |s: &str| -> Vec<String> {
        let lower = s.to_lowercase();
        let mut groups: Vec<String> = Vec::new();
        let mut previous = None;
        for c in lower.chars() {
            let digit = c.is_ascii_digit();
            if previous != Some(digit) {
                groups.push(String::new());
                previous = Some(digit);
            }
            if let Some(group) = groups.last_mut() {
                group.push(c);
            }
        }
        groups
    };
    let left = chunks(a);
    let right = chunks(b);
    for (a, b) in left.iter().zip(&right) {
        let order = match (a.parse::<u64>(), b.parse::<u64>()) {
            (Ok(a), Ok(b)) => a.cmp(&b),
            _ => a.cmp(b),
        };
        if order != Ordering::Equal {
            return order;
        }
    }
    left.len().cmp(&right.len())
}

fn read_tags(path: &Path) -> (Option<String>, Option<String>, Option<u32>, Option<u32>) {
    let options = ParseOptions::new()
        .read_properties(false)
        .read_cover_art(false);
    let tagged = Probe::open(path)
        .and_then(|probe| probe.options(options).read())
        .ok();
    let tag = tagged
        .as_ref()
        .and_then(|file| file.primary_tag().or_else(|| file.first_tag()));
    match tag {
        Some(tag) => (
            tag.title()
                .map(|value| value.trim().to_owned())
                .filter(|value| !value.is_empty()),
            tag.album()
                .map(|value| value.trim().to_owned())
                .filter(|value| !value.is_empty()),
            tag.disk(),
            tag.track(),
        ),
        None => (None, None, None, None),
    }
}

fn new_local_media(
    file: &Path,
    install: Option<&Path>,
    kind: Kind,
    album: Option<String>,
    default_album: Option<String>,
) -> NewMedia {
    let (title, tag_album, disc, track) = match kind {
        Kind::Pv => (None, None, None, None),
        Kind::Ost => read_tags(file),
    };
    NewMedia {
        source: "file",
        title: title.unwrap_or_else(|| filename(file)),
        album: album.or(tag_album).or(default_album),
        value: stored_path(file, install),
        web_url: None,
        disc,
        track,
    }
}

fn collect_ost(
    files: Vec<PathBuf>,
    install: Option<&Path>,
    album: Option<String>,
    default_album: Option<String>,
    explicit: bool,
    scan: &mut DirectoryScan,
) -> CmdResult<Vec<NewMedia>> {
    let mut items = Vec::new();
    let mut represented = HashSet::new();
    let mut first_cue_error = None;
    for file in files.iter().filter(|file| cue::is_cue(file)) {
        let sheet = match cue::read(file) {
            Ok(sheet) => sheet,
            Err(cause) if explicit => return Err(cause),
            Err(cause) => {
                scan.skipped = true;
                first_cue_error.get_or_insert(cause);
                continue;
            }
        };
        if items.len() + sheet.tracks.len() > MAX_FILES {
            scan.limited = true;
            continue;
        }
        let path = stored_path(file, install);
        let album = album
            .clone()
            .or(sheet.title)
            .unwrap_or_else(|| filename(file));
        for track in sheet.tracks {
            represented.insert(track.audio);
            items.push(NewMedia {
                source: "file",
                title: track
                    .title
                    .unwrap_or_else(|| format!("音轨 {:02}", track.number)),
                album: Some(album.clone()),
                value: cue::Reference::value(&path, track.number),
                web_url: None,
                disc: None,
                track: Some(track.number),
            });
        }
    }
    for file in files
        .iter()
        .filter(|file| !cue::is_cue(file) && !represented.contains(*file))
    {
        if items.len() == MAX_FILES {
            scan.limited = true;
            break;
        }
        items.push(new_local_media(
            file,
            install,
            Kind::Ost,
            album.clone(),
            default_album.clone(),
        ));
    }
    if items.is_empty()
        && let Some(cause) = first_cue_error
    {
        return Err(cause);
    }
    Ok(items)
}

fn import_files(
    paths: Vec<String>,
    directory: Option<String>,
    install: &Path,
    kind: Kind,
    album: Option<String>,
) -> CmdResult<Vec<NewMedia>> {
    let mut files = paths.into_iter().map(PathBuf::from).collect::<Vec<_>>();
    let album = tidy(album);
    let mut directory_album = None;
    let mut directory_root = None;
    if let Some(directory) = directory {
        let root = PathBuf::from(directory);
        if !matches!(kind, Kind::Ost) || !root.is_absolute() || !root.is_dir() {
            return Err(error("请选择可访问的原声带目录。"));
        }
        if collect_directory(&root, Some(kind), &mut files)?.limited {
            return Err(error("目录中的项目过多，请选择更具体的原声带目录。"));
        }
        directory_album = tidy(
            root.file_name()
                .map(|name| name.to_string_lossy().into_owned()),
        );
        directory_root = Some(
            root.canonicalize()
                .map_err(|_| error("无法读取原声带目录。"))?,
        );
    }
    if files.is_empty() || files.len() > MAX_FILES {
        return Err(error("请选择 1 至 1000 个受支持的影音文件。"));
    }

    let install = install.canonicalize().ok();
    let mut checked = Vec::new();
    for path in files {
        let file = checked_file(&path, kind)?;
        if directory_root
            .as_ref()
            .is_some_and(|root| !file.starts_with(root))
        {
            continue;
        }
        checked.push(file);
    }
    let items = match kind {
        Kind::Pv => checked
            .iter()
            .map(|file| new_local_media(file, install.as_deref(), kind, album.clone(), None))
            .collect(),
        Kind::Ost => {
            let mut scan = DirectoryScan::default();
            let items = collect_ost(
                checked,
                install.as_deref(),
                album,
                directory_album,
                directory_root.is_none(),
                &mut scan,
            )?;
            if scan.limited {
                return Err(error("曲目数量超过 1000 首，请分批导入。"));
            }
            items
        }
    };
    if items.is_empty() {
        return Err(error("所选目录中没有可导入的原声带文件。"));
    }
    Ok(items)
}

fn tidy(input: Option<String>) -> Option<String> {
    input
        .map(|value| value.trim().chars().take(240).collect::<String>())
        .filter(|value| !value.is_empty())
}

#[tauri::command]
pub async fn game_media_import(
    app: AppHandle,
    game_id: i64,
    kind: Kind,
    paths: Vec<String>,
    directory: Option<String>,
    album: Option<String>,
) -> CmdResult<u64> {
    let _resources = super::resource_storage::operation_guard()?;
    let db = pool(&app).await?;
    let install = install_path(&db, game_id).await?;
    let items = tauri::async_runtime::spawn_blocking(move || {
        import_files(paths, directory, &install, kind, album)
    })
    .await
    .map_err(|_| error("无法读取影音文件。"))??;
    insert(&db, game_id, kind, items).await
}

#[derive(Serialize)]
pub struct LocalScan {
    pv: u64,
    ost: u64,
    found: usize,
    limited: bool,
    skipped: bool,
}

#[tauri::command]
pub async fn game_media_scan_local(app: AppHandle, game_id: i64) -> CmdResult<LocalScan> {
    let _resources = super::resource_storage::operation_guard()?;
    let db = pool(&app).await?;
    let install = install_path(&db, game_id).await?;
    let (pv, ost, scan) = tauri::async_runtime::spawn_blocking(move || {
        if !install.is_absolute() || !install.is_dir() {
            return Err(error(
                "找不到游戏安装目录。请先在「路径与启动」中检查路径。",
            ));
        }
        let root = install
            .canonicalize()
            .map_err(|_| error("无法读取游戏安装目录。"))?;
        if root.parent().is_none() {
            return Err(error("请先指定具体的游戏安装目录，再扫描影音。"));
        }
        let mut files = Vec::new();
        let mut scan = collect_directory(&root, None, &mut files)?;
        files.sort_by(|a, b| natural_order(&a.to_string_lossy(), &b.to_string_lossy()));
        let mut pv = Vec::new();
        let mut audio = Vec::new();
        for path in files {
            let Some(kind) = path.strip_prefix(&root).ok().and_then(discovery_kind) else {
                continue;
            };
            let Ok(file) = checked_file(&path, kind) else {
                scan.skipped = true;
                continue;
            };
            if !file.starts_with(&root) {
                continue;
            }
            match kind {
                Kind::Pv => pv.push(new_local_media(&file, Some(&root), kind, None, None)),
                Kind::Ost => audio.push(file),
            }
        }
        let ost = collect_ost(
            audio,
            Some(&root),
            None,
            Some("游戏目录".into()),
            false,
            &mut scan,
        )
        .unwrap_or_default();
        Ok((pv, ost, scan))
    })
    .await
    .map_err(|_| error("扫描游戏目录失败。"))??;
    let found = pv.len() + ost.len();
    let mut tx = super::util::begin_write(&db).await?;
    let pv = insert_group(&mut tx, game_id, Kind::Pv, pv).await?;
    let ost = insert_group(&mut tx, game_id, Kind::Ost, ost).await?;
    tx.commit().await?;
    Ok(LocalScan {
        pv,
        ost,
        found,
        limited: scan.limited,
        skipped: scan.skipped,
    })
}

#[tauri::command]
pub async fn game_media_remove(app: AppHandle, game_id: i64, media_id: i64) -> CmdResult<()> {
    let _resources = super::resource_storage::operation_guard()?;
    let db = pool(&app).await?;
    sqlx::query("DELETE FROM game_media WHERE id = ? AND game_id = ?")
        .bind(media_id)
        .bind(game_id)
        .execute(&db)
        .await?;
    Ok(())
}

#[tauri::command]
pub async fn game_media_relink(
    app: AppHandle,
    game_id: i64,
    media_id: i64,
    path: String,
) -> CmdResult<()> {
    let _resources = super::resource_storage::operation_guard()?;
    let db = pool(&app).await?;
    let item = get(&db, game_id, media_id).await?;
    if item.source != "file" {
        return Err(error("只有本地文件可以重新定位。"));
    }
    let install = install_path(&db, game_id).await?.canonicalize().ok();
    let kind = Kind::from_db(&item.kind);
    let cue_track = cue::Reference::parse(&item.value).map(|reference| reference.track);
    let value = tauri::async_runtime::spawn_blocking(move || {
        let file = checked_file(Path::new(&path), kind)?;
        let value = stored_path(&file, install.as_deref());
        match cue_track {
            Some(number) if cue::is_cue(&file) => {
                cue::read(&file)?.track(number)?;
                Ok(cue::Reference::value(&value, number))
            }
            Some(_) => Err(error("请选择包含这首音轨的 CUE 文件。")),
            None if cue::is_cue(&file) => Err(error("请在「添加曲目」中导入 CUE 文件。")),
            None => Ok(value),
        }
    })
    .await
    .map_err(|_| error("无法读取替换文件。"))??;
    let result = sqlx::query(
        "UPDATE OR IGNORE game_media SET value = ? WHERE id = ? AND game_id = ? AND source = 'file'",
    )
    .bind(value).bind(media_id).bind(game_id).execute(&db).await?;
    if result.rows_affected() == 0 {
        return Err(error("所选文件已添加，或这条影音记录已被移除。"));
    }
    Ok(())
}

async fn find_file(
    db: &SqlitePool,
    game_id: i64,
    media_id: i64,
) -> CmdResult<(PathBuf, Kind, Option<u32>)> {
    let item = get(db, game_id, media_id).await?;
    if item.source != "file" {
        return Err(error("这条影音记录没有本地文件。"));
    }
    let install = install_path(db, game_id).await?;
    let kind = Kind::from_db(&item.kind);
    let reference = cue::Reference::parse(&item.value);
    let path = reference
        .as_ref()
        .map_or(item.value.as_str(), |reference| reference.path);
    let file = checked_file(&local_path(path, &install)?, kind)?;
    if !Path::new(path).is_absolute() {
        let root = install
            .canonicalize()
            .map_err(|_| error("安装目录不可用，请重新定位影音文件。"))?;
        if !file.starts_with(root) {
            return Err(error("影音文件已移出游戏安装目录，请重新定位。"));
        }
    }
    let track = reference.map(|reference| reference.track);
    if track.is_some() != cue::is_cue(&file) {
        return Err(error("请重新导入 CUE 文件以读取其中的音轨。"));
    }
    Ok((file, kind, track))
}

fn playback_source(file: PathBuf, number: Option<u32>) -> CmdResult<(PathBuf, Option<cue::Clip>)> {
    match number {
        Some(number) => {
            let track = cue::read(&file)?.track(number)?;
            Ok((desktop_path(track.audio), Some(track.clip)))
        }
        None => Ok((desktop_path(file), None)),
    }
}

fn desktop_path(file: PathBuf) -> PathBuf {
    // Tauri's Windows URL parser expects drive paths without the extended-length prefix.
    if cfg!(windows) {
        use std::path::Prefix;
        match file.components().next() {
            Some(std::path::Component::Prefix(prefix)) => match prefix.kind() {
                Prefix::VerbatimDisk(_) | Prefix::VerbatimUNC(_, _) => {
                    let value = file.to_string_lossy();
                    if let Some(unc) = value.strip_prefix(r"\\?\UNC\") {
                        PathBuf::from(format!(r"\\{unc}"))
                    } else {
                        PathBuf::from(value.strip_prefix(r"\\?\").unwrap_or(&value))
                    }
                }
                _ => file,
            },
            _ => file,
        }
    } else {
        file
    }
}

#[tauri::command]
pub async fn game_media_resolve(
    app: AppHandle,
    game_id: i64,
    media_id: i64,
    compatible: Option<bool>,
) -> CmdResult<String> {
    let db = pool(&app).await?;
    let (file, kind, track) = find_file(&db, game_id, media_id).await?;
    let request = compatibility::new_request(kind);
    let file = if compatible.unwrap_or(false) || track.is_some() {
        let cache = app.path().app_cache_dir()?.join("media-compat");
        tauri::async_runtime::spawn_blocking(move || {
            let (file, clip) = playback_source(file, track)?;
            compatibility::compatible_copy(&file, kind, &cache, request, clip)
        })
        .await
        .map_err(|_| error("兼容播放转换失败。"))??
    } else {
        desktop_path(file)
    };
    app.asset_protocol_scope()
        .allow_file(&file)
        .map_err(|_| error("无法授权读取这个影音文件。"))?;
    Ok(file.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn game_media_open(app: AppHandle, game_id: i64, media_id: i64) -> CmdResult<()> {
    let db = pool(&app).await?;
    let (file, _, track) = find_file(&db, game_id, media_id).await?;
    let (file, _) = tauri::async_runtime::spawn_blocking(move || playback_source(file, track))
        .await
        .map_err(|_| error("无法读取影音文件。"))??;
    app.opener()
        .open_path(file.to_string_lossy().into_owned(), None::<&str>)
        .map_err(|_| error("系统播放器无法打开这个文件。"))
}

/// Raw text of the `.lrc` beside a local track, or `None` when there is none.
///
/// The frontend parses it: LRC timing is a display concern, and keeping the
/// parser in TypeScript means it can be unit-tested without an audio device.
#[tauri::command]
pub async fn game_media_lyrics(
    app: AppHandle,
    game_id: i64,
    media_id: i64,
) -> CmdResult<Option<String>> {
    let db = pool(&app).await?;
    let (file, kind, track) = find_file(&db, game_id, media_id).await?;
    if !matches!(kind, Kind::Ost) {
        return Ok(None);
    }
    let text = tauri::async_runtime::spawn_blocking(move || lyrics::load(&file, track))
        .await
        .map_err(|_| error("读取歌词失败。"))??;
    Ok(text)
}

pub(super) fn public_https(input: &str) -> CmdResult<Url> {
    let url = Url::parse(input.trim()).map_err(|_| error("请输入有效的 HTTPS 链接。"))?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || !url.domain().is_some_and(|host| {
            let host = host.trim_end_matches('.');
            host.contains('.') && !host.ends_with(".localhost") && !host.ends_with(".local")
        })
    {
        return Err(error("请输入公开来源的 HTTPS 链接。"));
    }
    Ok(url)
}

fn pv_link_source(url: &Url) -> &'static str {
    match extension(Path::new(url.path())).as_str() {
        "mp4" | "webm" | "m4v" | "ogv" => "direct",
        _ => "link",
    }
}

#[tauri::command]
pub async fn game_media_add_pv_link(
    app: AppHandle,
    game_id: i64,
    url: String,
    title: Option<String>,
) -> CmdResult<u64> {
    let _resources = super::resource_storage::operation_guard()?;
    let url = public_https(&url)?;
    let source = pv_link_source(&url);
    let title = tidy(title).unwrap_or_else(|| url.host_str().unwrap_or("PV 链接").to_owned());
    let link = url.to_string();
    let db = pool(&app).await?;
    insert(
        &db,
        game_id,
        Kind::Pv,
        vec![NewMedia {
            source,
            title,
            album: None,
            value: link.clone(),
            web_url: Some(link),
            disc: None,
            track: None,
        }],
    )
    .await
}

pub(super) fn steam_stream(url: &Url) -> bool {
    matches!(
        url.host_str(),
        Some(
            "video.akamai.steamstatic.com"
                | "video.fastly.steamstatic.com"
                | "shared.akamai.steamstatic.com"
                | "cdn.akamai.steamstatic.com"
                | "cdn.cloudflare.steamstatic.com"
        )
    ) && matches!(
        extension(Path::new(url.path())).as_str(),
        "mp4" | "m3u8" | "webm"
    )
}

#[tauri::command]
pub async fn game_media_add_candidate(
    app: AppHandle,
    game_id: i64,
    candidate_value: String,
) -> CmdResult<u64> {
    let _resources = super::resource_storage::operation_guard()?;
    let db = pool(&app).await?;
    let mut tx = super::util::begin_write(&db).await?;
    let id: Option<String> = sqlx::query_scalar("SELECT vndb_id FROM games WHERE id = ?")
        .bind(game_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| error("找不到这款游戏。"))?;
    let candidate = id
        .as_deref()
        .and_then(|id| {
            super::game_media_search::verified_candidate(game_id, id.trim(), &candidate_value)
        })
        .ok_or_else(|| error("请重新搜索当前 VNDB 条目的官方 PV。"))?;
    let app_id = crate::metadata::vndb::app_id_from_steam_url(&candidate.web_url)
        .ok_or_else(|| error("这个 Steam 来源链接不可用。"))?;
    let stream = public_https(&candidate.value)?;
    if !steam_stream(&stream) {
        return Err(error("这个 Steam 视频链接不可用。"));
    }
    let added = insert_group(
        &mut tx,
        game_id,
        Kind::Pv,
        vec![NewMedia {
            source: "steam",
            value: stream.to_string(),
            web_url: Some(format!("https://store.steampowered.com/app/{app_id}/")),
            title: tidy(Some(candidate.title)).unwrap_or_else(|| "官方预告片".into()),
            album: None,
            disc: None,
            track: None,
        }],
    )
    .await?;
    tx.commit().await?;
    Ok(added)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn cue_folder_import_uses_sheet_titles_without_adding_the_audio_image_twice() {
        let root = std::env::temp_dir().join(format!(
            "koipage-cue-import-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&root).unwrap();
        let cue = root.join("Album.cue");
        let audio = root.join("Album.flac");
        fs::write(&audio, []).unwrap();
        fs::write(&cue, concat!(
            "\u{feff}TITLE \"原声带\"\nFILE \"Album.flac\" WAVE\n",
            "  TRACK 01 AUDIO\n    TITLE \"开场\"\n    INDEX 01 00:00:00\n",
            "  TRACK 02 AUDIO\n    TITLE \"回忆\"\n    INDEX 00 00:12:00\n    INDEX 01 00:12:25\n",
        )).unwrap();
        let result = import_files(
            vec![],
            Some(root.to_string_lossy().into_owned()),
            &root,
            Kind::Ost,
            None,
        );
        let first = playback_source(cue.canonicalize().unwrap(), Some(1));
        let second = playback_source(cue.canonicalize().unwrap(), Some(2));
        fs::remove_file(cue).unwrap();
        fs::remove_file(audio).unwrap();
        fs::remove_dir(root).unwrap();

        let rows = result.unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].album.as_deref(), Some("原声带"));
        assert_eq!(rows[0].title, "开场");
        assert_eq!(rows[1].title, "回忆");
        assert_eq!(rows[1].track, Some(2));
        assert_ne!(rows[0].value, rows[1].value);
        assert_eq!(
            first.unwrap().1,
            Some(cue::Clip {
                start: 0,
                end: Some(925)
            })
        );
        assert_eq!(
            second.unwrap().1,
            Some(cue::Clip {
                start: 925,
                end: None
            })
        );

        let db = SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::raw_sql("CREATE TABLE games (id INTEGER PRIMARY KEY); INSERT INTO games VALUES (1);")
            .execute(&db)
            .await
            .unwrap();
        sqlx::raw_sql(include_str!("../../migrations/0008_game_media.sql"))
            .execute(&db)
            .await
            .unwrap();
        assert_eq!(insert(&db, 1, Kind::Ost, rows).await.unwrap(), 2);
        let titles: Vec<_> = list(&db, 1)
            .await
            .unwrap()
            .into_iter()
            .map(|row| row.title)
            .collect();
        assert_eq!(titles, ["开场", "回忆"]);
    }

    #[test]
    fn manual_pv_links_distinguish_video_files_from_watch_pages() {
        let video =
            public_https("  https://media.example.com/Opening.MP4?token=preview  ").unwrap();
        assert_eq!(pv_link_source(&video), "direct");
        let page = public_https("https://videos.example.com/watch?v=opening.mp4").unwrap();
        assert_eq!(pv_link_source(&page), "link");
        assert_eq!(
            pv_link_source(&public_https("https://media.example.com/stream.m3u8").unwrap()),
            "link"
        );
        assert!(public_https("javascript:alert(1)").is_err());
    }

    #[test]
    fn discovery_finds_loose_pvs_and_music_but_ignores_voice_and_game_archives() {
        assert_eq!(
            discovery_kind(Path::new("movie/Opening.MP4")).map(Kind::as_str),
            Some("pv")
        );
        assert_eq!(
            discovery_kind(Path::new("data/audio/BGM/01 Theme.ogg")).map(Kind::as_str),
            Some("ost")
        );
        assert_eq!(
            discovery_kind(Path::new("data/OST/Disc 2/01.ogg")).map(Kind::as_str),
            Some("ost")
        );
        assert_eq!(
            discovery_kind(Path::new("bgm01.ogg")).map(Kind::as_str),
            Some("ost")
        );
        assert_eq!(
            discovery_kind(Path::new("Extras/Album.CUE")).map(Kind::as_str),
            Some("ost")
        );
        assert!(discovery_kind(Path::new("data/voice/Album.cue")).is_none());
        assert!(discovery_kind(Path::new("data/voice/bgm01.ogg")).is_none());
        assert!(discovery_kind(Path::new("data/Music/SFX/theme.wav")).is_none());
        assert!(discovery_kind(Path::new("data/Music/voice001.wav")).is_none());
        assert!(discovery_kind(Path::new("data/voice.pak")).is_none());
    }

    #[test]
    fn expanded_local_formats_and_steam_url_rules() {
        for extension in ["flv", "m2ts", "vob", "ogv", "avi"] {
            assert!(Kind::Pv.matches_extension(extension));
        }
        for extension in ["wma", "ape", "aiff", "mka", "wv"] {
            assert!(Kind::Ost.matches_extension(extension));
        }
        assert!(Kind::Pv.matches_extension("ts"));
        assert!(discovery_kind(Path::new("src/bootstrap.ts")).is_none());
        assert!(steam_stream(
            &public_https("https://video.akamai.steamstatic.com/store/trailer.m3u8").unwrap()
        ));
        assert!(!steam_stream(
            &public_https("https://other.example.com/trailer.mp4").unwrap()
        ));
        assert!(public_https("file:///C:/foo.mp4").is_err());
    }

    #[test]
    fn only_media_inside_the_install_root_is_stored_as_relative() {
        let base = if cfg!(windows) {
            Path::new(r"E:\Games\Work")
        } else {
            Path::new("/Games/Work")
        };
        let movie = base.join("Movie").join("OP.mp4");
        let stored = stored_path(&movie, Some(base));
        assert_eq!(local_path(&stored, base).unwrap(), movie);
        assert!(local_path("../escape.mp4", base).is_err());
        assert_eq!(natural_order("2 song", "10 song"), Ordering::Less);
    }

    #[tokio::test]
    async fn migration_preserves_games_and_removes_only_their_media_references() {
        let db = SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::raw_sql(include_str!("../../migrations/0001_init.sql"))
            .execute(&db)
            .await
            .unwrap();
        sqlx::query("INSERT INTO games(id,title,install_path,created_at,updated_at) VALUES (1,'A','E:/A','0','0'),(2,'B','E:/B','0','0')")
            .execute(&db).await.unwrap();
        sqlx::raw_sql(include_str!("../../migrations/0008_game_media.sql"))
            .execute(&db)
            .await
            .unwrap();
        let item = || NewMedia {
            source: "file",
            title: "OP".into(),
            album: None,
            value: "OP.mp4".into(),
            web_url: None,
            disc: None,
            track: None,
        };
        assert_eq!(
            insert(&db, 1, Kind::Pv, vec![item(), item()])
                .await
                .unwrap(),
            1
        );
        assert_eq!(insert(&db, 2, Kind::Pv, vec![item()]).await.unwrap(), 1);
        sqlx::query("DELETE FROM games WHERE id = 1")
            .execute(&db)
            .await
            .unwrap();
        let ids: Vec<i64> = sqlx::query_scalar("SELECT game_id FROM game_media")
            .fetch_all(&db)
            .await
            .unwrap();
        assert_eq!(ids, vec![2]);
    }

    #[tokio::test]
    async fn tracks_imported_later_slot_into_their_tagged_album_order() {
        let db = SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::raw_sql("CREATE TABLE games (id INTEGER PRIMARY KEY); INSERT INTO games VALUES (1);")
            .execute(&db)
            .await
            .unwrap();
        sqlx::raw_sql(include_str!("../../migrations/0008_game_media.sql"))
            .execute(&db)
            .await
            .unwrap();
        for track in [10, 2, 1] {
            let item = NewMedia {
                source: "file",
                title: format!("Track {track}"),
                album: Some("Album".into()),
                value: format!("song-{track}.mp3"),
                web_url: None,
                disc: Some(1),
                track: Some(track),
            };
            insert(&db, 1, Kind::Ost, vec![item]).await.unwrap();
        }
        let tracks: Vec<_> = list(&db, 1)
            .await
            .unwrap()
            .into_iter()
            .map(|item| item.track.unwrap())
            .collect();
        assert_eq!(tracks, vec![1, 2, 10]);
    }
}
