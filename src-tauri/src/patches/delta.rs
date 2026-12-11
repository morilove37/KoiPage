//! Binary delta patch application: IPS, BPS, and RFC 3284 VCDIFF (.xdelta / .vcdiff).

use std::path::Path;
use std::process::Command;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeltaFormat {
    Ips,
    Bps,
    Vcdiff,
}

impl DeltaFormat {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ips => "ips",
            Self::Bps => "bps",
            Self::Vcdiff => "xdelta",
        }
    }
}

pub fn detect_format(path: &Path) -> Option<DeltaFormat> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())?;
    match ext.as_str() {
        "ips" => Some(DeltaFormat::Ips),
        "bps" => Some(DeltaFormat::Bps),
        "xdelta" | "xdelta3" | "vcdiff" => Some(DeltaFormat::Vcdiff),
        _ => None,
    }
}

/// Guess the original relative target file for a delta patch in `install_dir`.
pub fn suggest_delta_target(install_dir: &Path, patch_rel_path: &str) -> Option<String> {
    let norm = patch_rel_path.replace('\\', "/");
    let file_name = Path::new(&norm).file_name()?.to_str()?;
    let lower = file_name.to_ascii_lowercase();
    let stem = [
        ".xdelta3",
        ".xdelta",
        ".vcdiff",
        ".bps",
        ".ips",
    ]
    .iter()
    .find_map(|ext| lower.ends_with(ext).then(|| &file_name[..file_name.len() - ext.len()]))?;

    // 1. Same relative directory as the patch file (e.g. `data/script.xp3.xdelta` -> `data/script.xp3`)
    if let Some(parent) = Path::new(&norm).parent().filter(|p| !p.as_os_str().is_empty()) {
        let candidate = parent.join(stem);
        if install_dir.join(&candidate).is_file() {
            return Some(candidate.to_string_lossy().replace('\\', "/"));
        }
    }

    // 2. Root of install_dir (`script.xp3`)
    let root_candidate = install_dir.join(stem);
    if root_candidate.is_file() {
        return Some(stem.to_string());
    }

    // 3. Shallow recursive search by filename (up to depth 4)
    fn find_by_name(dir: &Path, root: &Path, target_name: &str, depth: usize) -> Option<String> {
        if depth > 4 {
            return None;
        }
        let entries = std::fs::read_dir(dir).ok()?;
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(meta) = std::fs::symlink_metadata(&path) else { continue };
            if crate::patches::path_guard::is_link(&meta) {
                continue;
            }
            if meta.is_file() {
                if path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.eq_ignore_ascii_case(target_name))
                {
                    if let Ok(rel) = path.strip_prefix(root) {
                        return Some(rel.to_string_lossy().replace('\\', "/"));
                    }
                }
            } else if meta.is_dir() {
                if let Some(found) = find_by_name(&path, root, target_name, depth + 1) {
                    return Some(found);
                }
            }
        }
        None
    }

    find_by_name(install_dir, install_dir, stem, 0)
}

pub fn apply_delta_file(
    source_path: &Path,
    patch_path: &Path,
    xdelta3_bin: Option<&str>,
) -> Result<Vec<u8>, String> {
    let format = detect_format(patch_path)
        .ok_or_else(|| format!("不支持的差分补丁格式：{}", patch_path.display()))?;
    let source = std::fs::read(source_path)
        .map_err(|e| format!("无法读取原文件 {}：{e}", source_path.display()))?;
    let patch = std::fs::read(patch_path)
        .map_err(|e| format!("无法读取差分补丁 {}：{e}", patch_path.display()))?;

    match format {
        DeltaFormat::Ips => apply_ips(&source, &patch),
        DeltaFormat::Bps => apply_bps(&source, &patch),
        DeltaFormat::Vcdiff => {
            match apply_vcdiff(&source, &patch) {
                Ok(out) => Ok(out),
                Err(err) if err.starts_with("SECONDARY_COMPRESSION:") => {
                    try_external_xdelta3(source_path, patch_path, xdelta3_bin)
                }
                Err(err) => Err(err),
            }
        }
    }
}

fn try_external_xdelta3(
    source_path: &Path,
    patch_path: &Path,
    xdelta3_bin: Option<&str>,
) -> Result<Vec<u8>, String> {
    let bin = xdelta3_bin
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("xdelta3");
    let temp_out = std::env::temp_dir().join(format!(
        "koipage-xdelta-{}-{}.bin",
        std::process::id(),
        time::OffsetDateTime::now_utc().unix_timestamp_nanos()
    ));
    let mut cmd = Command::new(bin);
    cmd.arg("-d")
        .arg("-f")
        .arg("-s")
        .arg(source_path)
        .arg(patch_path)
        .arg(&temp_out);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let output = cmd.output().map_err(|_| {
        "该 xdelta 补丁使用了二次压缩（如 LZMA/DJW），内置解码器无法直接处理；请在「补丁源设置」中配置外部 xdelta3.exe 路径后重试。".to_string()
    })?;
    if !output.status.success() {
        let _ = std::fs::remove_file(&temp_out);
        let msg = String::from_utf8_lossy(&output.stderr);
        return Err(format!("外部 xdelta3 执行失败：{}", msg.trim()));
    }
    let result = std::fs::read(&temp_out)
        .map_err(|e| format!("读取 xdelta3 输出文件失败：{e}"));
    let _ = std::fs::remove_file(&temp_out);
    result
}

// ---------------------------------------------------------------------------
// IPS
// ---------------------------------------------------------------------------

pub fn apply_ips(source: &[u8], patch: &[u8]) -> Result<Vec<u8>, String> {
    if patch.len() < 8 || &patch[..5] != b"PATCH" {
        return Err("无效的 IPS 补丁头".into());
    }
    let mut out = source.to_vec();
    let mut pos = 5usize;
    loop {
        if pos + 3 > patch.len() {
            return Err("IPS 补丁意外截断".into());
        }
        if &patch[pos..pos + 3] == b"EOF" {
            pos += 3;
            if pos + 3 == patch.len() {
                let target_len = ((patch[pos] as usize) << 16)
                    | ((patch[pos + 1] as usize) << 8)
                    | (patch[pos + 2] as usize);
                out.resize(target_len, 0);
            }
            return Ok(out);
        }
        let offset = ((patch[pos] as usize) << 16)
            | ((patch[pos + 1] as usize) << 8)
            | (patch[pos + 2] as usize);
        pos += 3;
        if pos + 2 > patch.len() {
            return Err("IPS 块长度缺失".into());
        }
        let size = ((patch[pos] as usize) << 8) | (patch[pos + 1] as usize);
        pos += 2;
        if size == 0 {
            if pos + 3 > patch.len() {
                return Err("IPS RLE 记录缺失".into());
            }
            let rle_len = ((patch[pos] as usize) << 8) | (patch[pos + 1] as usize);
            let value = patch[pos + 2];
            pos += 3;
            let end = offset.checked_add(rle_len).ok_or("IPS 偏移溢出")?;
            if out.len() < end {
                out.resize(end, 0);
            }
            out[offset..end].fill(value);
        } else {
            if pos + size > patch.len() {
                return Err("IPS 数据块越界".into());
            }
            let end = offset.checked_add(size).ok_or("IPS 偏移溢出")?;
            if out.len() < end {
                out.resize(end, 0);
            }
            out[offset..end].copy_from_slice(&patch[pos..pos + size]);
            pos += size;
        }
    }
}

// ---------------------------------------------------------------------------
// BPS
// ---------------------------------------------------------------------------

fn crc32(data: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &b in data {
        crc ^= b as u32;
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    !crc
}

fn read_bps_varint(data: &[u8], pos: &mut usize) -> Result<usize, String> {
    let mut result = 0usize;
    let mut shift = 0u32;
    loop {
        if *pos >= data.len() {
            return Err("BPS varint 越界".into());
        }
        let byte = data[*pos];
        *pos += 1;
        result = result
            .checked_add(((byte & 0x7f) as usize) << shift)
            .ok_or("BPS varint 溢出")?;
        if (byte & 0x80) != 0 {
            return Ok(result);
        }
        shift += 7;
        if shift >= usize::BITS {
            return Err("BPS varint 过长".into());
        }
        result = result.checked_add(1usize << shift).ok_or("BPS varint 溢出")?;
    }
}

pub fn apply_bps(source: &[u8], patch: &[u8]) -> Result<Vec<u8>, String> {
    if patch.len() < 16 || &patch[..4] != b"BPS1" {
        return Err("无效的 BPS 补丁头".into());
    }
    let footer_start = patch.len() - 12;
    let expected_src_crc = u32::from_le_bytes(patch[footer_start..footer_start + 4].try_into().unwrap());
    let expected_dst_crc = u32::from_le_bytes(patch[footer_start + 4..footer_start + 8].try_into().unwrap());
    let expected_patch_crc = u32::from_le_bytes(patch[footer_start + 8..footer_start + 12].try_into().unwrap());

    if crc32(&patch[..patch.len() - 4]) != expected_patch_crc {
        return Err("BPS 补丁自身 CRC32 校验失败".into());
    }
    if crc32(source) != expected_src_crc {
        return Err("目标原文件 CRC32 与 BPS 补丁要求不匹配".into());
    }

    let mut pos = 4usize;
    let src_size = read_bps_varint(patch, &mut pos)?;
    if src_size != source.len() {
        return Err(format!("目标原文件大小不匹配（需要 {src_size} 字节，实际 {} 字节）", source.len()));
    }
    let dst_size = read_bps_varint(patch, &mut pos)?;
    let meta_size = read_bps_varint(patch, &mut pos)?;
    pos = pos.checked_add(meta_size).ok_or("BPS 元数据长度溢出")?;
    if pos > footer_start {
        return Err("BPS 元数据越界".into());
    }

    let mut target = Vec::with_capacity(dst_size);
    let mut src_rel = 0isize;
    let mut dst_rel = 0isize;

    while pos < footer_start {
        let data = read_bps_varint(patch, &mut pos)?;
        let mode = data & 3;
        let len = (data >> 2) + 1;
        match mode {
            0 => {
                // SourceRead
                let start = target.len();
                let end = start + len;
                if end > source.len() {
                    return Err("BPS SourceRead 越界".into());
                }
                target.extend_from_slice(&source[start..end]);
            }
            1 => {
                // TargetRead
                if pos + len > footer_start {
                    return Err("BPS TargetRead 越界".into());
                }
                target.extend_from_slice(&patch[pos..pos + len]);
                pos += len;
            }
            2 => {
                // SourceCopy
                let offset = read_bps_varint(patch, &mut pos)?;
                let delta = if (offset & 1) != 0 {
                    -((offset >> 1) as isize)
                } else {
                    (offset >> 1) as isize
                };
                src_rel += delta;
                if src_rel < 0 || (src_rel as usize) + len > source.len() {
                    return Err("BPS SourceCopy 越界".into());
                }
                let s = src_rel as usize;
                target.extend_from_slice(&source[s..s + len]);
                src_rel += len as isize;
            }
            3 => {
                // TargetCopy
                let offset = read_bps_varint(patch, &mut pos)?;
                let delta = if (offset & 1) != 0 {
                    -((offset >> 1) as isize)
                } else {
                    (offset >> 1) as isize
                };
                dst_rel += delta;
                if dst_rel < 0 {
                    return Err("BPS TargetCopy 负偏移".into());
                }
                for _ in 0..len {
                    let idx = dst_rel as usize;
                    if idx >= target.len() {
                        return Err("BPS TargetCopy 越界".into());
                    }
                    let b = target[idx];
                    target.push(b);
                    dst_rel += 1;
                }
            }
            _ => unreachable!(),
        }
    }

    if target.len() != dst_size {
        return Err("BPS 输出文件长度不一致".into());
    }
    if crc32(&target) != expected_dst_crc {
        return Err("BPS 输出文件 CRC32 校验失败".into());
    }
    Ok(target)
}

// ---------------------------------------------------------------------------
// RFC 3284 VCDIFF (.xdelta / .vcdiff)
// ---------------------------------------------------------------------------

const VCD_SOURCE: u8 = 1 << 0;
const VCD_TARGET: u8 = 1 << 1;
const VCD_ADLER32: u8 = 1 << 2;

const VCD_DECOMPRESS: u8 = 1 << 0;
const VCD_CODETABLE: u8 = 1 << 1;
const VCD_APPHEADER: u8 = 1 << 2;

fn adler32(data: &[u8]) -> u32 {
    const MOD_ADLER: u32 = 65521;
    let mut a = 1u32;
    let mut b = 0u32;
    for &byte in data {
        a = (a + byte as u32) % MOD_ADLER;
        b = (b + a) % MOD_ADLER;
    }
    (b << 16) | a
}

fn read_vcd_int(data: &[u8], pos: &mut usize) -> Result<usize, String> {
    let mut val = 0usize;
    for _ in 0..10 {
        if *pos >= data.len() {
            return Err("VCDIFF 变长整数越界".into());
        }
        let b = data[*pos];
        *pos += 1;
        val = (val << 7) | ((b & 0x7f) as usize);
        if (b & 0x80) == 0 {
            return Ok(val);
        }
    }
    Err("VCDIFF 整数溢出".into())
}

fn read_u32_be(data: &[u8], pos: &mut usize) -> Result<u32, String> {
    if *pos + 4 > data.len() {
        return Err("VCDIFF 32位整数越界".into());
    }
    let v = u32::from_be_bytes(data[*pos..*pos + 4].try_into().unwrap());
    *pos += 4;
    Ok(v)
}

#[derive(Clone, Copy)]
enum InstKind {
    Noop,
    Add(u8),
    Run(u8),
    Copy(u8, u8), // size (0 means read int), mode
}

fn default_code_table() -> [(InstKind, InstKind); 256] {
    let mut table = [(InstKind::Noop, InstKind::Noop); 256];
    let mut idx = 0usize;

    // 0: RUN size 0
    table[idx] = (InstKind::Run(0), InstKind::Noop);
    idx += 1;
    // 1..=18: ADD size 0..=17
    for s in 0..=17u8 {
        table[idx] = (InstKind::Add(s), InstKind::Noop);
        idx += 1;
    }
    // 19..=162: COPY mode 0..=8, size 0, 4..=18
    for mode in 0..=8u8 {
        table[idx] = (InstKind::Copy(0, mode), InstKind::Noop);
        idx += 1;
        for s in 4..=18u8 {
            table[idx] = (InstKind::Copy(s, mode), InstKind::Noop);
            idx += 1;
        }
    }
    // 163..=234: ADD (1..=4) + COPY mode 0..=5 (size 4..=6)
    for mode in 0..=5u8 {
        for add_sz in 1..=4u8 {
            for copy_sz in 4..=6u8 {
                table[idx] = (InstKind::Add(add_sz), InstKind::Copy(copy_sz, mode));
                idx += 1;
            }
        }
    }
    // 235..=246: ADD (1..=4) + COPY mode 6..=8 (size 4)
    for mode in 6..=8u8 {
        for add_sz in 1..=4u8 {
            table[idx] = (InstKind::Add(add_sz), InstKind::Copy(4, mode));
            idx += 1;
        }
    }
    // 247..=255: COPY (4, mode 0..=8) + ADD (1)
    for mode in 0..=8u8 {
        table[idx] = (InstKind::Copy(4, mode), InstKind::Add(1));
        idx += 1;
    }
    debug_assert_eq!(idx, 256);
    table
}

struct AddrCache {
    near: [usize; 4],
    same: [usize; 3 * 256],
    next_slot: usize,
}

impl AddrCache {
    fn new() -> Self {
        Self {
            near: [0; 4],
            same: [0; 3 * 256],
            next_slot: 0,
        }
    }

    fn update(&mut self, addr: usize) {
        self.near[self.next_slot] = addr;
        self.next_slot = (self.next_slot + 1) % 4;
        self.same[addr % (3 * 256)] = addr;
    }

    fn decode(&mut self, addr_stream: &[u8], ap: &mut usize, here: usize, mode: u8) -> Result<usize, String> {
        let addr = match mode {
            0 => read_vcd_int(addr_stream, ap)?,
            1 => {
                let d = read_vcd_int(addr_stream, ap)?;
                here.checked_sub(d).ok_or("VCDIFF HERE 地址下溢")?
            }
            2..=5 => {
                let d = read_vcd_int(addr_stream, ap)?;
                self.near[(mode - 2) as usize]
                    .checked_add(d)
                    .ok_or("VCDIFF NEAR 地址溢出")?
            }
            6..=8 => {
                if *ap >= addr_stream.len() {
                    return Err("VCDIFF SAME 地址越界".into());
                }
                let b = addr_stream[*ap] as usize;
                *ap += 1;
                self.same[((mode - 6) as usize) * 256 + b]
            }
            _ => return Err(format!("无效 VCDIFF 地址模式：{mode}")),
        };
        self.update(addr);
        Ok(addr)
    }
}

pub fn apply_vcdiff(source: &[u8], patch: &[u8]) -> Result<Vec<u8>, String> {
    if patch.len() < 5 || patch[..3] != [0xD6, 0xC3, 0xC4] {
        return Err("无效的 VCDIFF/xdelta 补丁头".into());
    }
    let mut pos = 4usize; // skip version byte (0)
    let hdr_ind = patch[pos];
    pos += 1;

    if (hdr_ind & VCD_DECOMPRESS) != 0 {
        return Err("SECONDARY_COMPRESSION:二次压缩".into());
    }
    if (hdr_ind & VCD_CODETABLE) != 0 {
        return Err("SECONDARY_COMPRESSION:自定义编码表".into());
    }
    if (hdr_ind & VCD_APPHEADER) != 0 {
        let app_len = read_vcd_int(patch, &mut pos)?;
        pos = pos.checked_add(app_len).ok_or("VCDIFF AppHeader 越界")?;
        if pos > patch.len() {
            return Err("VCDIFF AppHeader 越界".into());
        }
    }

    let table = default_code_table();
    let mut output = Vec::new();

    while pos < patch.len() {
        let win_ind = patch[pos];
        pos += 1;

        let mut src_seg_len = 0usize;
        let mut src_seg_off = 0usize;
        if (win_ind & (VCD_SOURCE | VCD_TARGET)) != 0 {
            src_seg_len = read_vcd_int(patch, &mut pos)?;
            src_seg_off = read_vcd_int(patch, &mut pos)?;
        }

        let _delta_len = read_vcd_int(patch, &mut pos)?;
        let target_win_len = read_vcd_int(patch, &mut pos)?;
        let delta_ind = *patch.get(pos).ok_or("VCDIFF 窗口头截断")?;
        pos += 1;
        if delta_ind != 0 {
            return Err("SECONDARY_COMPRESSION:窗口级二次压缩".into());
        }

        let data_len = read_vcd_int(patch, &mut pos)?;
        let inst_len = read_vcd_int(patch, &mut pos)?;
        let addr_len = read_vcd_int(patch, &mut pos)?;
        let expected_adler = if (win_ind & VCD_ADLER32) != 0 {
            Some(read_u32_be(patch, &mut pos)?)
        } else {
            None
        };

        if pos + data_len + inst_len + addr_len > patch.len() {
            return Err("VCDIFF 窗口区段越界".into());
        }
        let data_sec = &patch[pos..pos + data_len];
        pos += data_len;
        let inst_sec = &patch[pos..pos + inst_len];
        pos += inst_len;
        let addr_sec = &patch[pos..pos + addr_len];
        pos += addr_len;

        let seg_slice: &[u8] = if (win_ind & VCD_SOURCE) != 0 {
            let end = src_seg_off.checked_add(src_seg_len).ok_or("VCDIFF 源段溢出")?;
            if end > source.len() {
                return Err("VCDIFF 源段超出原文件长度".into());
            }
            &source[src_seg_off..end]
        } else if (win_ind & VCD_TARGET) != 0 {
            let end = src_seg_off.checked_add(src_seg_len).ok_or("VCDIFF 目标段溢出")?;
            if end > output.len() {
                return Err("VCDIFF 目标段越界".into());
            }
            &output[src_seg_off..end]
        } else {
            &[]
        };

        let mut win_out = Vec::with_capacity(target_win_len);
        let mut dp = 0usize;
        let mut ip = 0usize;
        let mut ap = 0usize;
        let mut cache = AddrCache::new();

        while ip < inst_sec.len() {
            let opcode = inst_sec[ip];
            ip += 1;
            let (first, second) = table[opcode as usize];
            for inst in [first, second] {
                match inst {
                    InstKind::Noop => {}
                    InstKind::Add(sz) => {
                        let len = if sz == 0 {
                            read_vcd_int(inst_sec, &mut ip)?
                        } else {
                            sz as usize
                        };
                        if dp + len > data_sec.len() {
                            return Err("VCDIFF ADD 数据越界".into());
                        }
                        win_out.extend_from_slice(&data_sec[dp..dp + len]);
                        dp += len;
                    }
                    InstKind::Run(sz) => {
                        let len = if sz == 0 {
                            read_vcd_int(inst_sec, &mut ip)?
                        } else {
                            sz as usize
                        };
                        if dp >= data_sec.len() {
                            return Err("VCDIFF RUN 数据越界".into());
                        }
                        let byte = data_sec[dp];
                        dp += 1;
                        win_out.resize(win_out.len() + len, byte);
                    }
                    InstKind::Copy(sz, mode) => {
                        let len = if sz == 0 {
                            read_vcd_int(inst_sec, &mut ip)?
                        } else {
                            sz as usize
                        };
                        let here = src_seg_len + win_out.len();
                        let addr = cache.decode(addr_sec, &mut ap, here, mode)?;
                        for offset in 0..len {
                            let cur = addr + offset;
                            let b = if cur < src_seg_len {
                                seg_slice[cur]
                            } else {
                                let w_idx = cur - src_seg_len;
                                *win_out.get(w_idx).ok_or("VCDIFF COPY 地址越界")?
                            };
                            win_out.push(b);
                        }
                    }
                }
            }
        }

        if win_out.len() != target_win_len {
            return Err("VCDIFF 窗口解码长度不匹配".into());
        }
        if let Some(expected) = expected_adler {
            if adler32(&win_out) != expected {
                return Err("VCDIFF 窗口 Adler32 校验失败".into());
            }
        }
        output.extend_from_slice(&win_out);
    }

    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn push_bps_varint(buf: &mut Vec<u8>, mut value: usize) {
        loop {
            let x = (value & 0x7f) as u8;
            value >>= 7;
            if value == 0 {
                buf.push(x | 0x80);
                break;
            }
            buf.push(x);
            value -= 1;
        }
    }

    #[test]
    fn ips_applies_direct_and_rle_records_and_truncates() {
        let src = b"HELLO WORLD!!";
        let mut patch = Vec::new();
        patch.extend_from_slice(b"PATCH");
        // Replace "WORLD" at offset 6 with "KOIPG"
        patch.extend_from_slice(&[0x00, 0x00, 0x06, 0x00, 0x05]);
        patch.extend_from_slice(b"KOIPG");
        // RLE: 3 '!' at offset 11
        patch.extend_from_slice(&[0x00, 0x00, 0x0B, 0x00, 0x00, 0x00, 0x03, b'!']);
        patch.extend_from_slice(b"EOF");
        // Truncate to 14 bytes
        patch.extend_from_slice(&[0x00, 0x00, 0x0E]);
        assert_eq!(apply_ips(src, &patch).unwrap(), b"HELLO KOIPG!!!");
    }

    #[test]
    fn bps_applies_source_read_target_read_and_copy_with_crc() {
        let src = b"ABCDEFGHIJ";
        let expected = b"ABCD1234EFGH";
        let mut patch = Vec::new();
        patch.extend_from_slice(b"BPS1");
        push_bps_varint(&mut patch, src.len());
        push_bps_varint(&mut patch, expected.len());
        push_bps_varint(&mut patch, 0); // metadata
        // SourceRead len=4 -> ((4 - 1) << 2) | 0 = 12
        push_bps_varint(&mut patch, ((4 - 1) << 2) | 0);
        // TargetRead len=4 -> ((4 - 1) << 2) | 1 = 13
        push_bps_varint(&mut patch, ((4 - 1) << 2) | 1);
        patch.extend_from_slice(b"1234");
        // SourceCopy len=4 from offset 4 (src_rel was 0 -> delta = +4 -> encoded 8)
        push_bps_varint(&mut patch, ((4 - 1) << 2) | 2);
        push_bps_varint(&mut patch, 4 << 1);

        patch.extend_from_slice(&crc32(src).to_le_bytes());
        patch.extend_from_slice(&crc32(expected).to_le_bytes());
        let p_crc = crc32(&patch);
        patch.extend_from_slice(&p_crc.to_le_bytes());

        assert_eq!(apply_bps(src, &patch).unwrap(), expected);
        // Corrupt source triggers CRC error
        assert!(apply_bps(b"XXXXXXXXXX", &patch).is_err());
    }

    #[test]
    fn vcdiff_applies_copy_add_run_with_adler32() {
        let src = b"Hello World!";
        let expected = b"Hello KoiPage!!!";
        // Window: copy 6 bytes from src[0..6] ("Hello "), ADD 7 bytes ("KoiPage"), RUN 3 bytes ('!')
        let data_sec = b"KoiPage!";
        // opcodes:
        // COPY(6, mode 0) -> base = 19, size 6 => 19 + (6 - 4 + 1) = 22
        // ADD(7) -> 1 + 7 = 8
        // RUN(0), len=3 -> 0, 3
        let inst_sec = [22u8, 8u8, 0u8, 3u8];
        let addr_sec = [0u8]; // addr 0 for COPY mode 0

        let mut win_body = Vec::new();
        win_body.push(expected.len() as u8); // target_win_len = 16
        win_body.push(0); // delta_ind
        win_body.push(data_sec.len() as u8);
        win_body.push(inst_sec.len() as u8);
        win_body.push(addr_sec.len() as u8);
        win_body.extend_from_slice(&adler32(expected).to_be_bytes());
        win_body.extend_from_slice(data_sec);
        win_body.extend_from_slice(&inst_sec);
        win_body.extend_from_slice(&addr_sec);

        let mut patch = Vec::new();
        patch.extend_from_slice(&[0xD6, 0xC3, 0xC4, 0x00, 0x00]); // header + hdr_ind=0
        patch.push(VCD_SOURCE | VCD_ADLER32);
        patch.push(src.len() as u8); // src_seg_len
        patch.push(0); // src_seg_off
        patch.push((win_body.len() - 1) as u8); // delta_len (everything after target_win_len? actually delta_len covers from target_win_len..end)
        patch.extend_from_slice(&win_body);

        assert_eq!(apply_vcdiff(src, &patch).unwrap(), expected);
        assert!(apply_vcdiff(src, &patch[..4]).is_err());
    }
}
