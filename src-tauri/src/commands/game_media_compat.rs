//! Compatibility copies for local files that the WebView cannot decode directly.

use super::{Kind, cue::Clip, error};
use crate::commands::error::CmdResult;
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        Mutex,
        atomic::{AtomicU64, Ordering},
    },
    time::{Duration, Instant, UNIX_EPOCH},
};

static REQUESTS: [AtomicU64; 2] = [const { AtomicU64::new(0) }; 2];
static CONVERSIONS: [Mutex<()>; 2] = [const { Mutex::new(()) }; 2];
static CURRENT_COPIES: Mutex<[Option<PathBuf>; 2]> = Mutex::new([None, None]);
const MAX_CACHE_BYTES: u64 = 1024 * 1024 * 1024;

fn slot(kind: Kind) -> usize {
    match kind {
        Kind::Pv => 0,
        Kind::Ost => 1,
    }
}

pub(super) fn new_request(kind: Kind) -> u64 {
    REQUESTS[slot(kind)]
        .fetch_add(1, Ordering::Relaxed)
        .wrapping_add(1)
}

fn is_current(kind: Kind, request: u64) -> bool {
    REQUESTS[slot(kind)].load(Ordering::Relaxed) == request
}

fn ffmpeg_on_path() -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    let name = if cfg!(windows) {
        "ffmpeg.exe"
    } else {
        "ffmpeg"
    };
    std::env::split_paths(&path)
        .filter(|directory| directory.is_absolute())
        .map(|directory| directory.join(name))
        .find(|file| file.is_file())
}

fn cache_key(source: &Path, metadata: &fs::Metadata, clip: Option<Clip>) -> String {
    let mut hash = Sha256::new();
    hash.update(b"media-v1");
    hash.update(source.as_os_str().as_encoded_bytes());
    hash.update(metadata.len().to_le_bytes());
    if let Ok(time) = metadata.modified()
        && let Ok(age) = time.duration_since(UNIX_EPOCH)
    {
        hash.update(age.as_nanos().to_le_bytes());
    }
    if let Some(clip) = clip {
        hash.update(b"cue-clip-v1");
        hash.update(clip.start.to_le_bytes());
        hash.update(clip.end.unwrap_or_default().to_le_bytes());
    }
    format!("{hash:x}", hash = hash.finalize())
}

fn trim_cache(cache: &Path, current: &[Option<PathBuf>; 2]) {
    let Ok(entries) = fs::read_dir(cache) else {
        return;
    };
    let mut copies = Vec::new();
    let mut size = 0u64;
    for entry in entries.flatten() {
        let path = entry.path();
        if !matches!(
            path.extension().and_then(|value| value.to_str()),
            Some("mp4" | "m4a")
        ) || !path
            .file_stem()
            .and_then(|value| value.to_str())
            .is_some_and(|stem| stem.len() == 64 && stem.bytes().all(|c| c.is_ascii_hexdigit()))
        {
            continue;
        }
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        if !metadata.is_file() {
            continue;
        }
        size = size.saturating_add(metadata.len());
        if !current.iter().flatten().any(|entry| *entry == path) {
            copies.push((metadata.modified().ok(), metadata.len(), path));
        }
    }
    copies.sort_by_key(|(modified, _, _)| *modified);
    for (_, len, path) in copies {
        if size <= MAX_CACHE_BYTES {
            break;
        }
        if fs::remove_file(path).is_ok() {
            size = size.saturating_sub(len);
        }
    }
}

fn transcode(
    ffmpeg: &Path,
    source: &Path,
    output: &Path,
    kind: Kind,
    request: u64,
    clip: Option<Clip>,
) -> CmdResult<()> {
    let mut command = Command::new(ffmpeg);
    command.args(["-nostdin", "-hide_banner", "-v", "error", "-y"]);
    let seconds = |frames: u32| format!("{:.6}", f64::from(frames) / 75.0);
    if let Some(clip) = clip {
        command.args(["-abort_on", "empty_output", "-ss", &seconds(clip.start)]);
    }
    command
        .args(["-protocol_whitelist", "file,pipe", "-i"])
        .arg(source);
    if let Some(clip) = clip {
        // Some audio decoders retain a timestamp offset after seeking.
        command.args(["-af", "asetpts=PTS-STARTPTS"]);
        if let Some(end) = clip.end {
            command.args(["-t", &seconds(end - clip.start)]);
        }
    }
    match kind {
        Kind::Pv => command.args([
            "-map",
            "0:v:0",
            "-map",
            "0:a:0?",
            "-vf",
            "scale=trunc(iw/2)*2:trunc(ih/2)*2",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "22",
            "-pix_fmt",
            "yuv420p",
        ]),
        Kind::Ost => command.args(["-map", "0:a:0", "-vn"]),
    };
    command
        .args([
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-ac",
            "2",
            "-movflags",
            "+faststart",
        ])
        .arg(output)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = command
        .spawn()
        .map_err(|_| error("无法启动 FFmpeg 兼容解码。"))?;
    let deadline = Instant::now() + Duration::from_secs(180);
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return Ok(()),
            Ok(Some(_)) => return Err(error("FFmpeg 无法转换这个文件，可尝试用系统播放器打开。")),
            Ok(None) if is_current(kind, request) && Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(100));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(error("兼容转换未能完成，可用系统播放器打开。"));
            }
        }
    }
}

fn cached_copy(output: &Path, kind: Kind) -> CmdResult<bool> {
    let mut current = CURRENT_COPIES
        .lock()
        .map_err(|_| error("兼容播放缓存暂时无法使用。"))?;
    let exists = output
        .metadata()
        .is_ok_and(|file| file.is_file() && file.len() > 0);
    if exists {
        current[slot(kind)] = Some(output.to_owned());
    }
    Ok(exists)
}

pub(super) fn compatible_copy(
    source: &Path,
    kind: Kind,
    cache: &Path,
    request: u64,
    clip: Option<Clip>,
) -> CmdResult<PathBuf> {
    if !is_current(kind, request) {
        return Err(error("已切换到其他影音。"));
    }
    let metadata = fs::metadata(source).map_err(|_| error("找不到影音原文件，请重新定位。"))?;
    let extension = if matches!(kind, Kind::Pv) {
        "mp4"
    } else {
        "m4a"
    };
    let key = cache_key(source, &metadata, clip);
    let output = cache.join(format!("{key}.{extension}"));
    if cached_copy(&output, kind)? {
        return Ok(output);
    }
    let _conversion = CONVERSIONS[slot(kind)]
        .lock()
        .map_err(|_| error("兼容播放器暂时无法使用。"))?;
    if !is_current(kind, request) {
        return Err(error("已切换到其他影音。"));
    }
    if cached_copy(&output, kind)? {
        return Ok(output);
    }
    let ffmpeg = ffmpeg_on_path()
        .ok_or_else(|| error("这个格式需要本机 FFmpeg 才能内播，也可用系统播放器打开。"))?;
    fs::create_dir_all(cache).map_err(|_| error("无法创建兼容播放缓存。"))?;
    let partial = cache.join(format!("{key}.{}.part.{extension}", std::process::id()));
    let result = transcode(&ffmpeg, source, &partial, kind, request, clip)
        .and_then(|()| fs::rename(&partial, &output).map_err(|_| error("无法保存兼容播放缓存。")));
    if result.is_err() {
        let _ = fs::remove_file(&partial);
    }
    result?;
    let mut current = CURRENT_COPIES
        .lock()
        .map_err(|_| error("兼容播放缓存暂时无法使用。"))?;
    current[slot(kind)] = Some(output.clone());
    trim_cache(cache, &current);
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct FixtureDirectory(PathBuf);

    impl Drop for FixtureDirectory {
        fn drop(&mut self) {
            if let Ok(entries) = fs::read_dir(&self.0) {
                for file in entries.flatten() {
                    let _ = fs::remove_file(file.path());
                }
            }
            let _ = fs::remove_dir(&self.0);
        }
    }

    #[test]
    #[ignore = "requires FFmpeg on PATH and generates synthetic test media"]
    fn game_media_compatibility_converts_video_audio_and_cue_segments() {
        let ffmpeg = ffmpeg_on_path().expect("FFmpeg");
        let timestamp = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!("koipage-media-codecs-{timestamp}"));
        fs::create_dir(&path).unwrap();
        let root = FixtureDirectory(path);
        for (name, input, encoder, kind, suffix) in [
            (
                "legacy.avi",
                "testsrc2=size=160x90:rate=8",
                "mpeg4",
                Kind::Pv,
                "mp4",
            ),
            (
                "legacy.wma",
                "sine=frequency=440",
                "wmav2",
                Kind::Ost,
                "m4a",
            ),
        ] {
            let source = root.0.join(name);
            assert!(
                Command::new(&ffmpeg)
                    .args([
                        "-nostdin", "-v", "error", "-f", "lavfi", "-i", input, "-t", "0.5", "-c",
                        encoder
                    ])
                    .arg(&source)
                    .status()
                    .unwrap()
                    .success()
            );
            let original = fs::read(&source).unwrap();
            let copy = compatible_copy(&source, kind, &root.0, new_request(kind), None).unwrap();
            assert_eq!(copy.extension().unwrap(), suffix);
            assert!(
                Command::new(&ffmpeg)
                    .args(["-nostdin", "-v", "error", "-i"])
                    .arg(&copy)
                    .args(["-f", "null", "-"])
                    .status()
                    .unwrap()
                    .success()
            );
            assert_eq!(fs::read(&source).unwrap(), original);
            assert_eq!(
                compatible_copy(&source, kind, &root.0, new_request(kind), None).unwrap(),
                copy
            );
            if matches!(kind, Kind::Ost) {
                let first = compatible_copy(
                    &source,
                    kind,
                    &root.0,
                    new_request(kind),
                    Some(Clip {
                        start: 0,
                        end: Some(15),
                    }),
                )
                .unwrap();
                let last = compatible_copy(
                    &source,
                    kind,
                    &root.0,
                    new_request(kind),
                    Some(Clip {
                        start: 30,
                        end: None,
                    }),
                )
                .unwrap();
                assert_ne!(first, copy);
                assert_ne!(first, last);
                let seconds = |path: &Path| {
                    let output = Command::new(&ffmpeg)
                        .args(["-nostdin", "-v", "error", "-i"])
                        .arg(path)
                        .args(["-ac", "1", "-ar", "8000", "-f", "s16le", "-"])
                        .output()
                        .unwrap();
                    assert!(output.status.success());
                    output.stdout.len() as f64 / 16_000.0
                };
                assert!((0.19..0.24).contains(&seconds(&first)));
                assert!((0.08..0.16).contains(&seconds(&last)));
                assert_eq!(fs::read(&source).unwrap(), original);
            }
        }
    }
}
