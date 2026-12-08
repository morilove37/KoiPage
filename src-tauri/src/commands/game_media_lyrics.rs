//! Sidecar `.lrc` files for local soundtrack tracks.
//!
//! Lyrics are never stored in the database: an `.lrc` beside the audio is the
//! convention every player already honours, so the file stays the source of
//! truth and re-scanning the folder picks up edits for free.

use crate::commands::error::CmdResult;
use encoding_rs::{Encoding, GB18030, SHIFT_JIS, WINDOWS_1252};
use std::{
    fs,
    path::{Path, PathBuf},
};

/// A full lyric sheet is a few kilobytes; anything past this is not lyrics.
const MAX_BYTES: u64 = 512 * 1024;

/// Every candidate lyric file for `audio`, most specific first.
///
/// The `track` form covers CUE sheets: one `album.lrc` cannot describe a
/// multi-track image, so `<album>.track07.lrc` is tried before the shared one.
pub(super) fn candidates(audio: &Path, track: Option<u32>) -> Vec<PathBuf> {
    let stem = match audio.file_stem().and_then(|stem| stem.to_str()) {
        Some(stem) => stem,
        None => return Vec::new(),
    };
    let directory = audio.parent().unwrap_or_else(|| Path::new("."));
    let mut paths = Vec::with_capacity(2);
    if let Some(track) = track {
        paths.push(directory.join(format!("{stem}.track{track:02}.lrc")));
    }
    paths.push(directory.join(format!("{stem}.lrc")));
    paths
}

/// Decodes an `.lrc` that may have been written by anything from Notepad to a
/// Japanese tagging tool, so BOM first and then the usual legacy guesses.
fn decode(bytes: &[u8]) -> Option<String> {
    if let Some((encoding, bom)) = Encoding::for_bom(bytes) {
        let (text, _, _) = encoding.decode(&bytes[bom..]);
        return Some(text.into_owned());
    }
    if let Ok(text) = std::str::from_utf8(bytes) {
        return Some(text.to_owned());
    }
    // No BOM and not UTF-8: try each legacy encoding and keep the first that
    // decodes without replacement characters.
    for encoding in [GB18030, SHIFT_JIS, WINDOWS_1252] {
        let (text, _, malformed) = encoding.decode(bytes);
        if !malformed {
            return Some(text.into_owned());
        }
    }
    None
}

/// Reads the first candidate that exists, or `None` when the track has none.
///
/// A missing or unreadable sheet is not an error: the player just shows no
/// lyrics, and surfacing "lyrics unavailable" on every track would be noise.
pub(super) fn load(audio: &Path, track: Option<u32>) -> CmdResult<Option<String>> {
    for path in candidates(audio, track) {
        let Ok(metadata) = fs::metadata(&path) else {
            continue;
        };
        if !metadata.is_file() || metadata.len() > MAX_BYTES {
            continue;
        }
        let Ok(bytes) = fs::read(&path) else {
            continue;
        };
        if let Some(text) = decode(&bytes) {
            return Ok(Some(text));
        }
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cue_tracks_prefer_their_own_sheet() {
        let audio = Path::new("D:/game/ost/album.flac");
        let paths = candidates(audio, Some(7));
        assert_eq!(paths.len(), 2);
        assert!(paths[0].to_string_lossy().ends_with("album.track07.lrc"));
        assert!(paths[1].to_string_lossy().ends_with("album.lrc"));
    }

    #[test]
    fn plain_tracks_have_a_single_candidate() {
        let paths = candidates(Path::new("D:/game/ost/theme.mp3"), None);
        assert_eq!(paths.len(), 1);
        assert!(paths[0].to_string_lossy().ends_with("theme.lrc"));
    }

    #[test]
    fn utf8_and_bom_encoded_sheets_both_decode() {
        assert_eq!(decode("歌".as_bytes()).as_deref(), Some("歌"));
        let mut with_bom = vec![0xEF, 0xBB, 0xBF];
        with_bom.extend_from_slice("歌".as_bytes());
        assert_eq!(decode(&with_bom).as_deref(), Some("歌"));
        let utf16: Vec<u8> = [0xFF, 0xFE]
            .into_iter()
            .chain("歌".encode_utf16().flat_map(u16::to_le_bytes))
            .collect();
        assert_eq!(decode(&utf16).as_deref(), Some("歌"));
    }

    #[test]
    fn gb18030_text_is_not_mangled() {
        // "中文" in GB18030.
        assert_eq!(decode(&[0xD6, 0xD0, 0xCE, 0xC4]).as_deref(), Some("中文"));
    }
}
