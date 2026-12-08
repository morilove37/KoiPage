//! External CUE sheets used by local soundtracks.

use super::{Kind, checked_file, error, extension, tidy};
use crate::commands::error::CmdResult;
use encoding_rs::{Encoding, GB18030, SHIFT_JIS, WINDOWS_1252};
use std::{
    fs::{self, File},
    io::Read,
    path::{Component, Path, PathBuf},
};

const MAX_CUE_BYTES: u64 = 512 * 1024;
const REFERENCE_PREFIX: &str = "cue://";

pub(super) struct Reference<'a> {
    pub(super) path: &'a str,
    pub(super) track: u32,
}

impl<'a> Reference<'a> {
    pub(super) fn value(path: &str, track: u32) -> String {
        format!("{REFERENCE_PREFIX}{track}/{path}")
    }

    pub(super) fn parse(value: &'a str) -> Option<Self> {
        let (track, path) = value.strip_prefix(REFERENCE_PREFIX)?.split_once('/')?;
        Some(Self {
            path,
            track: track.parse().ok()?,
        })
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct Clip {
    pub(super) start: u32,
    pub(super) end: Option<u32>,
}

pub(super) struct Track {
    pub(super) number: u32,
    pub(super) title: Option<String>,
    pub(super) audio: PathBuf,
    pub(super) clip: Clip,
}

pub(super) struct Sheet {
    pub(super) title: Option<String>,
    pub(super) tracks: Vec<Track>,
}

impl Sheet {
    pub(super) fn track(self, number: u32) -> CmdResult<Track> {
        self.tracks
            .into_iter()
            .find(|track| track.number == number)
            .ok_or_else(|| error(format!("CUE 文件中没有第 {number:02} 首音轨。")))
    }
}

struct FileEntry<'a> {
    name: &'a str,
    tracks: Vec<TrackEntry>,
}

struct TrackEntry {
    number: u32,
    title: Option<String>,
    audio: bool,
    start: Option<u32>,
}

fn frames(time: &str) -> Option<u32> {
    let mut parts = time.split(':');
    let minutes: u32 = parts.next()?.parse().ok()?;
    let seconds: u32 = parts.next()?.parse().ok()?;
    let frame: u32 = parts.next()?.parse().ok()?;
    if parts.next().is_some() || seconds >= 60 || frame >= 75 {
        return None;
    }
    minutes.checked_mul(4500)?.checked_add(seconds * 75 + frame)
}

fn unquote(value: &str) -> &str {
    value
        .strip_prefix('"')
        .and_then(|value| value.strip_suffix('"'))
        .unwrap_or(value)
}

fn parse(text: &str) -> Option<(Option<String>, Vec<FileEntry<'_>>)> {
    let mut title = None;
    let mut files: Vec<FileEntry<'_>> = Vec::new();
    let mut last_number = 0;
    for line in text.split(['\r', '\n']).map(str::trim) {
        let Some((command, value)) = line.split_once(char::is_whitespace) else {
            continue;
        };
        let value = value.trim_start();
        match command.to_ascii_uppercase().as_str() {
            "FILE" => {
                let (name, _) = value.rsplit_once(char::is_whitespace)?;
                files.push(FileEntry {
                    name: unquote(name.trim_end()),
                    tracks: Vec::new(),
                });
            }
            "TRACK" => {
                let (number, kind) = value.split_once(char::is_whitespace)?;
                let number = number.parse().ok()?;
                if number <= last_number || number > 99 {
                    return None;
                }
                last_number = number;
                files.last_mut()?.tracks.push(TrackEntry {
                    number,
                    title: None,
                    audio: kind.trim().eq_ignore_ascii_case("AUDIO"),
                    start: None,
                });
            }
            "TITLE" => {
                let label = tidy(Some(unquote(value).to_owned()));
                if let Some(track) = files.last_mut().and_then(|file| file.tracks.last_mut()) {
                    track.title = label;
                } else if last_number == 0 {
                    title = label;
                }
            }
            "INDEX" => {
                let (index, time) = value.split_once(char::is_whitespace)?;
                if matches!(index, "01" | "1") {
                    files.last_mut()?.tracks.last_mut()?.start = Some(frames(time.trim())?);
                }
            }
            _ => {}
        }
    }
    Some((title, files))
}

fn checked_audio(path: &Path, cue_dir: &Path) -> Option<PathBuf> {
    let file = checked_file(path, Kind::Ost).ok()?;
    (file.starts_with(cue_dir) && !is_cue(&file)).then_some(file)
}

fn source(cue_dir: &Path, name: &str) -> CmdResult<PathBuf> {
    let name = name.replace('\\', "/");
    let relative = Path::new(&name);
    if !relative
        .components()
        .all(|part| matches!(part, Component::Normal(_) | Component::CurDir))
        || relative.file_name().is_none()
        || name.contains(':')
    {
        return Err(error(
            "CUE 引用的音频必须位于 CUE 文件所在目录或其子目录中。",
        ));
    }
    let path = cue_dir.join(relative);
    if let Some(file) = checked_audio(&path, cue_dir) {
        return Ok(file);
    }
    // Some CD rippers keep the original .wav name after compressing the image.
    if extension(&path) == "wav"
        && !path.exists()
        && let Some(parent) = path.parent()
        && let Ok(entries) = fs::read_dir(parent)
    {
        let mut matches = entries
            .flatten()
            .map(|entry| entry.path())
            .filter_map(|candidate| {
                (candidate
                    .file_stem()?
                    .eq_ignore_ascii_case(path.file_stem()?)
                    && matches!(
                        extension(&candidate).as_str(),
                        "flac" | "ape" | "wv" | "tta"
                    ))
                .then(|| checked_audio(&candidate, cue_dir))
                .flatten()
            });
        if let Some(file) = matches.next()
            && matches.next().is_none()
        {
            return Ok(file);
        }
    }
    Err(error(format!(
        "找不到 CUE 引用的音频「{name}」，请检查文件名和存放位置。"
    )))
}

fn load(text: &str, cue_dir: &Path) -> CmdResult<Sheet> {
    let invalid = || error("CUE 文件没有有效的音轨或时间索引。");
    let (title, files) = parse(text).ok_or_else(invalid)?;
    let mut tracks = Vec::new();
    for file in files {
        if !file.tracks.iter().any(|track| track.audio) {
            continue;
        }
        let audio = source(cue_dir, file.name)?;
        for (index, track) in file.tracks.iter().enumerate() {
            if !track.audio {
                continue;
            }
            let start = track.start.ok_or_else(invalid)?;
            let end = file.tracks.get(index + 1).and_then(|next| next.start);
            if end.is_some_and(|end| end <= start) {
                return Err(invalid());
            }
            tracks.push(Track {
                number: track.number,
                title: track.title.clone(),
                audio: audio.clone(),
                clip: Clip { start, end },
            });
        }
    }
    if tracks.is_empty() {
        return Err(invalid());
    }
    Ok(Sheet { title, tracks })
}

pub(super) fn is_cue(file: &Path) -> bool {
    extension(file) == "cue"
}

pub(super) fn read(file: &Path) -> CmdResult<Sheet> {
    let cue_dir = file
        .parent()
        .ok_or_else(|| error("无法读取 CUE 文件所在目录。"))?;
    let mut bytes = Vec::new();
    File::open(file)
        .and_then(|file| file.take(MAX_CUE_BYTES + 1).read_to_end(&mut bytes))
        .map_err(|_| error("无法读取 CUE 文件。"))?;
    if bytes.len() as u64 > MAX_CUE_BYTES {
        return Err(error("CUE 文件过大，无法读取。"));
    }
    if let Some((encoding, bom)) = Encoding::for_bom(&bytes) {
        let text = encoding
            .decode_without_bom_handling_and_without_replacement(&bytes[bom..])
            .ok_or_else(|| error("CUE 文件的文本编码无效。"))?;
        return load(&text, cue_dir);
    }
    if let Ok(text) = std::str::from_utf8(&bytes) {
        return load(text, cue_dir);
    }
    // When more than one legacy encoding can decode the text, prefer the one
    // whose FILE names resolve to actual audio files beside the sheet.
    let mut first_error = None;
    for encoding in [GB18030, SHIFT_JIS, WINDOWS_1252] {
        if let Some(text) = encoding.decode_without_bom_handling_and_without_replacement(&bytes) {
            match load(&text, cue_dir) {
                Ok(sheet) => return Ok(sheet),
                Err(cause) => {
                    first_error.get_or_insert(cause);
                }
            }
        }
    }
    Err(first_error.unwrap_or_else(|| error("无法识别 CUE 文件的文本编码。")))
}
