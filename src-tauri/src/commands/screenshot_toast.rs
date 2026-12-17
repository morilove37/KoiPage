//! Non-intrusive bottom-right overlay toast for in-game screenshot feedback.
//!
//! Renders a premultiplied-ARGB dark glass card directly via Win32
//! `UpdateLayeredWindow` (`WS_EX_LAYERED | WS_EX_TOPMOST | WS_EX_TOOLWINDOW |
//! WS_EX_NOACTIVATE | WS_EX_TRANSPARENT`) so:
//! - Windows Focus Assist / DND cannot suppress it during fullscreen games,
//! - it never steals focus or intercepts clicks from the running game,
//! - it uses no extra WebView2 process, and
//! - `WDA_EXCLUDEFROMCAPTURE` hides it from subsequent `BitBlt` captures.

use image::RgbaImage;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScreenRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

#[derive(Debug, Clone)]
pub struct ToastPayload {
    pub game_id: i64,
    pub game_title: String,
    pub is_english: bool,
    pub thumbnail: Option<RgbaImage>,
    pub monitor_work: ScreenRect,
    pub dpi: u32,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ToastLayout {
    pub scale: f32,
    pub pad: u32,
    pub card_w: u32,
    pub card_h: u32,
    pub win_w: u32,
    pub win_h: u32,
    pub radius: f32,
    pub margin: i32,
    pub thumb_x: u32,
    pub thumb_y: u32,
    pub thumb_w: u32,
    pub thumb_h: u32,
    pub thumb_radius: f32,
    pub badge_cx: f32,
    pub badge_cy: f32,
    pub badge_ring_r: f32,
    pub badge_fill_r: f32,
    pub text_x: u32,
    pub text_w: u32,
    pub title_y: u32,
    pub title_h: u32,
    pub title_font_px: i32,
    pub sub_y: u32,
    pub sub_h: u32,
    pub sub_font_px: i32,
}

impl ToastLayout {
    pub fn for_dpi(dpi: u32) -> Self {
        let effective_dpi = if dpi == 0 { 96 } else { dpi };
        let scale = (effective_dpi as f32 / 96.0).clamp(1.0, 3.0);
        let s = |logical: f32| -> u32 { (logical * scale).round().max(1.0) as u32 };

        let pad = s(12.0);
        let card_w = s(308.0);
        let card_h = s(72.0);
        let text_x = s(111.0);
        let right_inset = s(12.0);

        Self {
            scale,
            pad,
            card_w,
            card_h,
            win_w: card_w + 2 * pad,
            win_h: card_h + 2 * pad,
            radius: 13.0 * scale,
            margin: s(20.0) as i32,
            thumb_x: s(11.0),
            thumb_y: s(11.0),
            thumb_w: s(88.0),
            thumb_h: s(50.0),
            thumb_radius: 7.0 * scale,
            badge_cx: 95.0 * scale,
            badge_cy: 57.0 * scale,
            badge_ring_r: 10.5 * scale,
            badge_fill_r: 8.5 * scale,
            text_x,
            text_w: card_w.saturating_sub(text_x + right_inset).max(1),
            title_y: s(15.0),
            title_h: s(23.0),
            title_font_px: (14.5 * scale).round() as i32,
            sub_y: s(38.0),
            sub_h: s(20.0),
            sub_font_px: (12.0 * scale).round() as i32,
        }
    }
}

pub fn format_toast_copy(is_english: bool, game_title: &str, burst_count: u32) -> (String, String) {
    let trimmed = game_title.trim();
    if is_english {
        let heading = if burst_count <= 1 {
            "Screenshot saved".to_string()
        } else {
            format!("Screenshot saved (×{burst_count})")
        };
        let subtitle = if trimmed.is_empty() {
            "Saved to KoiPage".to_string()
        } else {
            trimmed.to_string()
        };
        (heading, subtitle)
    } else {
        let heading = if burst_count <= 1 {
            "已保存截图".to_string()
        } else {
            format!("已保存截图 (×{burst_count})")
        };
        let subtitle = if trimmed.is_empty() {
            "已存入恋页相册".to_string()
        } else {
            trimmed.to_string()
        };
        (heading, subtitle)
    }
}

/// Center-crop ("object-cover") and resize an RGBA frame into the toast thumbnail slot.
pub fn make_thumbnail(source: &RgbaImage, target_w: u32, target_h: u32) -> RgbaImage {
    let tw = target_w.max(1);
    let th = target_h.max(1);
    let sw = source.width();
    let sh = source.height();
    if sw == 0 || sh == 0 {
        return RgbaImage::new(tw, th);
    }

    let src_wide = (sw as u64) * (th as u64) > (tw as u64) * (sh as u64);
    let (crop_w, crop_h) = if src_wide {
        let cw = ((sh as u64 * tw as u64) / th as u64)
            .max(1)
            .min(sw as u64) as u32;
        (cw, sh)
    } else {
        let ch = ((sw as u64 * th as u64) / tw as u64)
            .max(1)
            .min(sh as u64) as u32;
        (sw, ch)
    };

    let x0 = (sw - crop_w) / 2;
    let y0 = (sh - crop_h) / 2;
    let cropped = image::imageops::crop_imm(source, x0, y0, crop_w, crop_h).to_image();
    image::imageops::resize(&cropped, tw, th, image::imageops::FilterType::Triangle)
}

/// Place the visible card at the bottom-right corner of `work`, accounting for shadow padding.
pub fn anchor_bottom_right(work: ScreenRect, layout: &ToastLayout) -> (i32, i32) {
    let x = work.right - layout.margin - layout.card_w as i32 - layout.pad as i32;
    let y = work.bottom - layout.margin - layout.card_h as i32 - layout.pad as i32;
    let max_x = (work.right - layout.win_w as i32).max(work.left);
    let max_y = (work.bottom - layout.win_h as i32).max(work.top);
    (x.clamp(work.left, max_x), y.clamp(work.top, max_y))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AnimationFrame {
    pub y_offset: i32,
    pub alpha: u8,
    pub next_tick_ms: Option<u32>,
}

/// Timeline for slide/fade entrance, zero-CPU hold, and fade-out exit.
pub fn animation_frame(elapsed_ms: u64, is_burst_update: bool, scale: f32) -> AnimationFrame {
    let scale = scale.max(1.0);
    if is_burst_update {
        if elapsed_ms < 120 {
            let t = elapsed_ms as f32 / 120.0;
            let e = 1.0 - (1.0 - t).powi(3);
            AnimationFrame {
                y_offset: ((1.0 - e) * 5.0 * scale).round() as i32,
                alpha: 255,
                next_tick_ms: Some(16),
            }
        } else if elapsed_ms < 2320 {
            AnimationFrame {
                y_offset: 0,
                alpha: 255,
                next_tick_ms: Some(((2320 - elapsed_ms) as u32).max(16)),
            }
        } else if elapsed_ms < 2600 {
            let t = (elapsed_ms - 2320) as f32 / 280.0;
            let e = t * t;
            AnimationFrame {
                y_offset: (e * 6.0 * scale).round() as i32,
                alpha: ((1.0 - e) * 255.0).round().clamp(0.0, 255.0) as u8,
                next_tick_ms: Some(16),
            }
        } else {
            AnimationFrame {
                y_offset: (6.0 * scale).round() as i32,
                alpha: 0,
                next_tick_ms: None,
            }
        }
    } else if elapsed_ms < 200 {
        let t = elapsed_ms as f32 / 200.0;
        let e = 1.0 - (1.0 - t).powi(3);
        AnimationFrame {
            y_offset: ((1.0 - e) * 14.0 * scale).round() as i32,
            alpha: (e * 255.0).round().clamp(0.0, 255.0) as u8,
            next_tick_ms: Some(16),
        }
    } else if elapsed_ms < 2400 {
        AnimationFrame {
            y_offset: 0,
            alpha: 255,
            next_tick_ms: Some(((2400 - elapsed_ms) as u32).max(16)),
        }
    } else if elapsed_ms < 2680 {
        let t = (elapsed_ms - 2400) as f32 / 280.0;
        let e = t * t;
        AnimationFrame {
            y_offset: (e * 6.0 * scale).round() as i32,
            alpha: ((1.0 - e) * 255.0).round().clamp(0.0, 255.0) as u8,
            next_tick_ms: Some(16),
        }
    } else {
        AnimationFrame {
            y_offset: (6.0 * scale).round() as i32,
            alpha: 0,
            next_tick_ms: None,
        }
    }
}

/// Premultiplied `[R, G, B, A]` software canvas preserving `R,G,B <= A`.
pub struct PremulCanvas {
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
}

impl PremulCanvas {
    pub fn new(width: u32, height: u32) -> Self {
        let len = (width as usize) * (height as usize) * 4;
        Self {
            width,
            height,
            data: vec![0; len],
        }
    }

    #[inline]
    pub fn blend_pixel(&mut self, x: i32, y: i32, sr: u8, sg: u8, sb: u8, sa: u8) {
        if sa == 0 || x < 0 || y < 0 {
            return;
        }
        let (xu, yu) = (x as u32, y as u32);
        if xu >= self.width || yu >= self.height {
            return;
        }

        let idx = ((yu as usize) * (self.width as usize) + (xu as usize)) * 4;
        let sa32 = u32::from(sa);
        let sr_p = (u32::from(sr) * sa32 + 127) / 255;
        let sg_p = (u32::from(sg) * sa32 + 127) / 255;
        let sb_p = (u32::from(sb) * sa32 + 127) / 255;

        let dr_p = u32::from(self.data[idx]);
        let dg_p = u32::from(self.data[idx + 1]);
        let db_p = u32::from(self.data[idx + 2]);
        let da = u32::from(self.data[idx + 3]);

        let inv = 255 - sa32;
        let out_a = (sa32 + (da * inv + 127) / 255).min(255);
        let out_r = (sr_p + (dr_p * inv + 127) / 255).min(out_a);
        let out_g = (sg_p + (dg_p * inv + 127) / 255).min(out_a);
        let out_b = (sb_p + (db_p * inv + 127) / 255).min(out_a);

        self.data[idx] = out_r as u8;
        self.data[idx + 1] = out_g as u8;
        self.data[idx + 2] = out_b as u8;
        self.data[idx + 3] = out_a as u8;
    }

    pub fn composite_alpha_mask(
        &mut self,
        dst_x: i32,
        dst_y: i32,
        mask_w: u32,
        mask_h: u32,
        mask: &[u8],
        r: u8,
        g: u8,
        b: u8,
        alpha: u8,
    ) {
        if alpha == 0 || mask_w == 0 || mask_h == 0 {
            return;
        }
        let expected = (mask_w as usize) * (mask_h as usize);
        if mask.len() < expected {
            return;
        }
        for my in 0..mask_h {
            let row = (my as usize) * (mask_w as usize);
            for mx in 0..mask_w {
                let cov = mask[row + (mx as usize)];
                if cov == 0 {
                    continue;
                }
                let sa = ((u32::from(cov) * u32::from(alpha) + 127) / 255) as u8;
                self.blend_pixel(dst_x + mx as i32, dst_y + my as i32, r, g, b, sa);
            }
        }
    }

    pub fn to_bgra_bytes(&self) -> Vec<u8> {
        let mut out = self.data.clone();
        for px in out.chunks_exact_mut(4) {
            px.swap(0, 2);
        }
        out
    }
}

#[inline]
fn rounded_rect_sdf(px: f32, py: f32, cx: f32, cy: f32, half_w: f32, half_h: f32, radius: f32) -> f32 {
    let r = radius.min(half_w).min(half_h).max(0.0);
    let qx = (px - cx).abs() - (half_w - r);
    let qy = (py - cy).abs() - (half_h - r);
    qx.max(0.0).hypot(qy.max(0.0)) + qx.max(qy).min(0.0) - r
}

#[inline]
fn segment_distance(px: f32, py: f32, ax: f32, ay: f32, bx: f32, by: f32) -> f32 {
    let dx = bx - ax;
    let dy = by - ay;
    let len_sq = dx * dx + dy * dy;
    if len_sq <= f32::EPSILON {
        return (px - ax).hypot(py - ay);
    }
    let t = (((px - ax) * dx + (py - ay) * dy) / len_sq).clamp(0.0, 1.0);
    (px - (ax + t * dx)).hypot(py - (ay + t * dy))
}

/// Render drop shadow, glass card, violet border, thumbnail, and emerald check badge.
pub fn render_toast_card_base(layout: &ToastLayout, thumbnail: Option<&RgbaImage>) -> PremulCanvas {
    let mut canvas = PremulCanvas::new(layout.win_w, layout.win_h);
    let scale = layout.scale;
    let pad_f = layout.pad as f32;
    let card_hw = layout.card_w as f32 * 0.5;
    let card_hh = layout.card_h as f32 * 0.5;
    let card_cx = pad_f + card_hw;
    let card_cy = pad_f + card_hh;
    let shadow_cy = card_cy + 3.5 * scale;
    let shadow_pad = pad_f.max(1.0);

    for y in 0..layout.win_h {
        let py = y as f32 + 0.5;
        let gy = ((py - pad_f) / layout.card_h as f32).clamp(0.0, 1.0);
        let fill_r = (28.0 + (18.0 - 28.0) * gy).round() as u8;
        let fill_g = (23.0 + (15.0 - 23.0) * gy).round() as u8;
        let fill_b = (46.0 + (31.0 - 46.0) * gy).round() as u8;

        for x in 0..layout.win_w {
            let px = x as f32 + 0.5;
            let xi = x as i32;
            let yi = y as i32;

            let sd = rounded_rect_sdf(px, py, card_cx, shadow_cy, card_hw, card_hh, layout.radius);
            if sd > -1.0 && sd < shadow_pad {
                let u = sd.max(0.0) / shadow_pad;
                let falloff = (1.0 - u) * (-3.0 * u * u).exp();
                let sa = (falloff * 115.0).round().clamp(0.0, 115.0) as u8;
                canvas.blend_pixel(xi, yi, 8, 5, 18, sa);
            }

            let d = rounded_rect_sdf(px, py, card_cx, card_cy, card_hw, card_hh, layout.radius);
            let fill_cov = (0.5 - d).clamp(0.0, 1.0);
            if fill_cov > 0.0 {
                let fa = (238.0 * fill_cov).round() as u8;
                canvas.blend_pixel(xi, yi, fill_r, fill_g, fill_b, fa);

                if d >= -1.8 * scale && py < pad_f + layout.radius.max(8.0 * scale) {
                    let band = (1.0 - (d + 0.85 * scale).abs() / (0.85 * scale)).clamp(0.0, 1.0);
                    let arc = (1.0 - (py - pad_f) / layout.radius.max(1.0)).clamp(0.0, 1.0);
                    let ha = (22.0 * band * arc * fill_cov).round() as u8;
                    canvas.blend_pixel(xi, yi, 255, 255, 255, ha);
                }
            }

            let ring_dist = (d + 0.5 * scale).abs() - 0.5 * scale;
            let ring_cov = (0.5 - ring_dist).clamp(0.0, 1.0);
            if ring_cov > 0.0 {
                let ba = (118.0 * ring_cov).round() as u8;
                canvas.blend_pixel(xi, yi, 167, 139, 250, ba);
            }
        }
    }

    let resized_thumb;
    let thumb_ref = match thumbnail {
        Some(img) if img.width() == layout.thumb_w && img.height() == layout.thumb_h => Some(img),
        Some(img) => {
            resized_thumb = make_thumbnail(img, layout.thumb_w, layout.thumb_h);
            Some(&resized_thumb)
        }
        None => None,
    };

    let tx0 = layout.pad + layout.thumb_x;
    let ty0 = layout.pad + layout.thumb_y;
    let thw = layout.thumb_w as f32 * 0.5;
    let thh = layout.thumb_h as f32 * 0.5;
    let tcx = tx0 as f32 + thw;
    let tcy = ty0 as f32 + thh;

    for sy in 0..layout.thumb_h {
        let y = ty0 + sy;
        let py = y as f32 + 0.5;
        for sx in 0..layout.thumb_w {
            let x = tx0 + sx;
            let px = x as f32 + 0.5;
            let td = rounded_rect_sdf(px, py, tcx, tcy, thw, thh, layout.thumb_radius);
            let tcov = (0.5 - td).clamp(0.0, 1.0);
            if tcov > 0.0 {
                if let Some(img) = thumb_ref {
                    let p = img.get_pixel(sx, sy);
                    let sa = (f32::from(p[3]) * tcov).round().clamp(0.0, 255.0) as u8;
                    canvas.blend_pixel(x as i32, y as i32, p[0], p[1], p[2], sa);
                } else {
                    let sa = (255.0 * tcov).round() as u8;
                    canvas.blend_pixel(x as i32, y as i32, 38, 31, 62, sa);
                }
            }

            let tring = (0.5 - ((td + 0.5).abs() - 0.5)).clamp(0.0, 1.0);
            if tring > 0.0 {
                canvas.blend_pixel(x as i32, y as i32, 255, 255, 255, (44.0 * tring).round() as u8);
            }
        }
    }

    let bcx = pad_f + layout.badge_cx;
    let bcy = pad_f + layout.badge_cy;
    let r = layout.badge_fill_r;
    let p0 = (bcx - 0.42 * r, bcy + 0.02 * r);
    let p1 = (bcx - 0.10 * r, bcy + 0.34 * r);
    let p2 = (bcx + 0.46 * r, bcy - 0.30 * r);
    let stroke_hw = (0.145 * r).max(1.05);

    let bx_min = (bcx - layout.badge_ring_r - 2.0).floor().max(0.0) as u32;
    let bx_max = (bcx + layout.badge_ring_r + 2.0)
        .ceil()
        .min((layout.win_w - 1) as f32) as u32;
    let by_min = (bcy - layout.badge_ring_r - 2.0).floor().max(0.0) as u32;
    let by_max = (bcy + layout.badge_ring_r + 2.0)
        .ceil()
        .min((layout.win_h - 1) as f32) as u32;

    for y in by_min..=by_max {
        let py = y as f32 + 0.5;
        for x in bx_min..=bx_max {
            let px = x as f32 + 0.5;
            let dist_center = (px - bcx).hypot(py - bcy);

            let ring_cov = (0.5 - (dist_center - layout.badge_ring_r)).clamp(0.0, 1.0);
            if ring_cov > 0.0 {
                canvas.blend_pixel(x as i32, y as i32, 20, 17, 34, (245.0 * ring_cov).round() as u8);
            }

            let fill_cov = (0.5 - (dist_center - layout.badge_fill_r)).clamp(0.0, 1.0);
            if fill_cov > 0.0 {
                canvas.blend_pixel(x as i32, y as i32, 34, 197, 94, (255.0 * fill_cov).round() as u8);
            }

            let d1 = segment_distance(px, py, p0.0, p0.1, p1.0, p1.1);
            let d2 = segment_distance(px, py, p1.0, p1.1, p2.0, p2.1);
            let check_cov = (0.5 - (d1.min(d2) - stroke_hw)).clamp(0.0, 1.0);
            if check_cov > 0.0 {
                canvas.blend_pixel(x as i32, y as i32, 255, 255, 255, (255.0 * check_cov).round() as u8);
            }
        }
    }

    canvas
}

#[cfg(windows)]
pub fn show_saved(payload: ToastPayload) {
    win::show_saved(payload);
}

#[cfg(not(windows))]
pub fn show_saved(_payload: ToastPayload) {}

#[cfg(windows)]
pub fn prepare_for_capture() {
    win::prepare_for_capture();
}

#[cfg(not(windows))]
pub fn prepare_for_capture() {}

#[cfg(windows)]
mod win {
    use std::cell::RefCell;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex, OnceLock, mpsc};
    use std::time::Instant;

    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, SIZE, WPARAM};
    use windows_sys::Win32::Graphics::Gdi::{
        AC_SRC_ALPHA, AC_SRC_OVER, ANTIALIASED_QUALITY, BI_RGB, BITMAPINFO, BITMAPINFOHEADER,
        BLENDFUNCTION, CLIP_DEFAULT_PRECIS, CreateCompatibleDC, CreateDIBSection, CreateFontW,
        DEFAULT_CHARSET, DEFAULT_PITCH, DIB_RGB_COLORS, DT_END_ELLIPSIS, DT_LEFT, DT_NOPREFIX,
        DT_SINGLELINE, DT_VCENTER, DeleteDC, DeleteObject, DrawTextW, FF_DONTCARE, FW_NORMAL,
        FW_SEMIBOLD, GdiFlush, GetDC, HBITMAP, HDC, HFONT, HGDIOBJ, OUT_TT_PRECIS, ReleaseDC,
        SelectObject, SetBkMode, SetTextColor, TRANSPARENT,
    };
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, HTTRANSPARENT,
        HWND_TOPMOST, KillTimer, MA_NOACTIVATE, MSG, PostMessageW, RegisterClassExW, SW_HIDE,
        SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW, SendMessageW, SetTimer,
        SetWindowDisplayAffinity, SetWindowPos, ShowWindow, TranslateMessage, ULW_ALPHA,
        UpdateLayeredWindow, WDA_EXCLUDEFROMCAPTURE, WM_APP, WM_DESTROY, WM_MOUSEACTIVATE,
        WM_NCHITTEST, WM_TIMER, WNDCLASSEXW, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
        WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
    };

    use super::{
        ToastLayout, ToastPayload, anchor_bottom_right, animation_frame, format_toast_copy,
        render_toast_card_base,
    };

    const WM_APP_SHOW: u32 = WM_APP + 1;
    const WM_APP_HIDE: u32 = WM_APP + 2;
    const TIMER_ID: usize = 1;

    struct ScreenDc(HDC);
    impl Drop for ScreenDc {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { ReleaseDC(std::ptr::null_mut(), self.0) };
            }
        }
    }

    struct MemDc(HDC);
    impl Drop for MemDc {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { DeleteDC(self.0) };
            }
        }
    }

    struct SelectedObject {
        dc: HDC,
        previous: HGDIOBJ,
    }
    impl Drop for SelectedObject {
        fn drop(&mut self) {
            if !self.dc.is_null() && !self.previous.is_null() {
                unsafe { SelectObject(self.dc, self.previous) };
            }
        }
    }

    struct GdiBitmap(HBITMAP);
    impl Drop for GdiBitmap {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { DeleteObject(self.0 as HGDIOBJ) };
            }
        }
    }

    struct GdiFont(HFONT);
    impl Drop for GdiFont {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { DeleteObject(self.0 as HGDIOBJ) };
            }
        }
    }

    /// Render antialiased single-line grayscale coverage (`width * height` bytes) via GDI.
    pub(super) fn render_text_mask(
        text: &str,
        width: u32,
        height: u32,
        font_px: i32,
        semibold: bool,
    ) -> Vec<u8> {
        let len = (width as usize) * (height as usize);
        if width == 0 || height == 0 || text.is_empty() {
            return vec![0; len];
        }

        let screen_dc = ScreenDc(unsafe { GetDC(std::ptr::null_mut()) });
        if screen_dc.0.is_null() {
            return vec![0; len];
        }
        let mem_dc = MemDc(unsafe { CreateCompatibleDC(screen_dc.0) });
        if mem_dc.0.is_null() {
            return vec![0; len];
        }

        let bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width as i32,
                biHeight: -(height as i32),
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB,
                biSizeImage: 0,
                biXPelsPerMeter: 0,
                biYPelsPerMeter: 0,
                biClrUsed: 0,
                biClrImportant: 0,
            },
            bmiColors: [unsafe { std::mem::zeroed() }],
        };

        let mut bits: *mut core::ffi::c_void = std::ptr::null_mut();
        let dib = GdiBitmap(unsafe {
            CreateDIBSection(mem_dc.0, &bmi, DIB_RGB_COLORS, &mut bits, std::ptr::null_mut(), 0)
        });
        if dib.0.is_null() || bits.is_null() {
            return vec![0; len];
        }

        let byte_len = len * 4;
        unsafe { std::ptr::write_bytes(bits.cast::<u8>(), 0, byte_len) };

        let _sel_bmp = SelectedObject {
            dc: mem_dc.0,
            previous: unsafe { SelectObject(mem_dc.0, dib.0 as HGDIOBJ) },
        };

        let face: Vec<u16> = "Microsoft YaHei UI\0".encode_utf16().collect();
        let font = GdiFont(unsafe {
            CreateFontW(
                -(font_px.max(8)),
                0,
                0,
                0,
                if semibold {
                    FW_SEMIBOLD as i32
                } else {
                    FW_NORMAL as i32
                },
                0,
                0,
                0,
                u32::from(DEFAULT_CHARSET),
                u32::from(OUT_TT_PRECIS),
                u32::from(CLIP_DEFAULT_PRECIS),
                u32::from(ANTIALIASED_QUALITY),
                u32::from(DEFAULT_PITCH | FF_DONTCARE),
                face.as_ptr(),
            )
        });
        let _sel_font = if !font.0.is_null() {
            Some(SelectedObject {
                dc: mem_dc.0,
                previous: unsafe { SelectObject(mem_dc.0, font.0 as HGDIOBJ) },
            })
        } else {
            None
        };

        unsafe {
            SetBkMode(mem_dc.0, TRANSPARENT as i32);
            SetTextColor(mem_dc.0, 0x00FF_FFFF);
        }

        let utf16: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
        let mut rect = RECT {
            left: 0,
            top: 0,
            right: width as i32,
            bottom: height as i32,
        };
        unsafe {
            DrawTextW(
                mem_dc.0,
                utf16.as_ptr(),
                -1,
                &mut rect,
                DT_LEFT | DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS | DT_NOPREFIX,
            );
            GdiFlush();
        }

        let raw = unsafe { std::slice::from_raw_parts(bits.cast::<u8>(), byte_len) };
        raw.chunks_exact(4)
            .map(|px| px[0].max(px[1]).max(px[2]))
            .collect()
    }

    struct LayeredSurface {
        mem_dc: HDC,
        bitmap: HBITMAP,
        prev_obj: HGDIOBJ,
        width: i32,
        height: i32,
    }

    impl LayeredSurface {
        fn from_bgra(bgra: &[u8], width: u32, height: u32) -> Option<Self> {
            let expected = (width as usize) * (height as usize) * 4;
            if width == 0 || height == 0 || bgra.len() < expected {
                return None;
            }
            let screen_dc = ScreenDc(unsafe { GetDC(std::ptr::null_mut()) });
            if screen_dc.0.is_null() {
                return None;
            }
            let mem_dc = unsafe { CreateCompatibleDC(screen_dc.0) };
            if mem_dc.is_null() {
                return None;
            }

            let bmi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: width as i32,
                    biHeight: -(height as i32),
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB,
                    biSizeImage: 0,
                    biXPelsPerMeter: 0,
                    biYPelsPerMeter: 0,
                    biClrUsed: 0,
                    biClrImportant: 0,
                },
                bmiColors: [unsafe { std::mem::zeroed() }],
            };

            let mut bits: *mut core::ffi::c_void = std::ptr::null_mut();
            let bitmap = unsafe {
                CreateDIBSection(mem_dc, &bmi, DIB_RGB_COLORS, &mut bits, std::ptr::null_mut(), 0)
            };
            if bitmap.is_null() || bits.is_null() {
                unsafe { DeleteDC(mem_dc) };
                return None;
            }

            unsafe { std::ptr::copy_nonoverlapping(bgra.as_ptr(), bits.cast::<u8>(), expected) };
            let prev_obj = unsafe { SelectObject(mem_dc, bitmap as HGDIOBJ) };
            Some(Self {
                mem_dc,
                bitmap,
                prev_obj,
                width: width as i32,
                height: height as i32,
            })
        }
    }

    impl Drop for LayeredSurface {
        fn drop(&mut self) {
            unsafe {
                if !self.prev_obj.is_null() {
                    SelectObject(self.mem_dc, self.prev_obj);
                }
                if !self.bitmap.is_null() {
                    DeleteObject(self.bitmap as HGDIOBJ);
                }
                if !self.mem_dc.is_null() {
                    DeleteDC(self.mem_dc);
                }
            }
        }
    }

    struct OverlayState {
        pending: Arc<Mutex<Option<ToastPayload>>>,
        visible: Arc<AtomicBool>,
        surface: Option<LayeredSurface>,
        anchor_x: i32,
        anchor_y: i32,
        scale: f32,
        started_at: Instant,
        is_burst: bool,
        active_game_id: Option<i64>,
        burst_count: u32,
        current_timer_ms: u32,
    }

    impl OverlayState {
        fn new(pending: Arc<Mutex<Option<ToastPayload>>>, visible: Arc<AtomicBool>) -> Self {
            Self {
                pending,
                visible,
                surface: None,
                anchor_x: 0,
                anchor_y: 0,
                scale: 1.0,
                started_at: Instant::now(),
                is_burst: false,
                active_game_id: None,
                burst_count: 0,
                current_timer_ms: 0,
            }
        }

        fn push_layered(&self, hwnd: HWND, y_offset: i32, alpha: u8) {
            let Some(surface) = self.surface.as_ref() else {
                return;
            };
            let dst = POINT {
                x: self.anchor_x,
                y: self.anchor_y + y_offset,
            };
            let size = SIZE {
                cx: surface.width,
                cy: surface.height,
            };
            let src = POINT { x: 0, y: 0 };
            let blend = BLENDFUNCTION {
                BlendOp: AC_SRC_OVER as u8,
                BlendFlags: 0,
                SourceConstantAlpha: alpha,
                AlphaFormat: AC_SRC_ALPHA as u8,
            };
            unsafe {
                UpdateLayeredWindow(
                    hwnd,
                    std::ptr::null_mut(),
                    &dst,
                    &size,
                    surface.mem_dc,
                    &src,
                    0,
                    &blend,
                    ULW_ALPHA,
                );
            }
        }

        fn handle_show(&mut self, hwnd: HWND) {
            let payload = self
                .pending
                .lock()
                .ok()
                .and_then(|mut slot| slot.take());
            let Some(payload) = payload else {
                return;
            };

            let currently_visible = self.visible.load(Ordering::Acquire);
            if currently_visible && self.active_game_id == Some(payload.game_id) {
                self.burst_count = self.burst_count.saturating_add(1);
                self.is_burst = true;
            } else {
                self.burst_count = 1;
                self.is_burst = false;
            }

            let layout = ToastLayout::for_dpi(payload.dpi);
            let (heading, subtitle) =
                format_toast_copy(payload.is_english, &payload.game_title, self.burst_count);

            let mut canvas = render_toast_card_base(&layout, payload.thumbnail.as_ref());
            let title_mask = render_text_mask(
                &heading,
                layout.text_w,
                layout.title_h,
                layout.title_font_px,
                true,
            );
            let sub_mask = render_text_mask(
                &subtitle,
                layout.text_w,
                layout.sub_h,
                layout.sub_font_px,
                false,
            );
            canvas.composite_alpha_mask(
                (layout.pad + layout.text_x) as i32,
                (layout.pad + layout.title_y) as i32,
                layout.text_w,
                layout.title_h,
                &title_mask,
                248,
                247,
                255,
                255,
            );
            canvas.composite_alpha_mask(
                (layout.pad + layout.text_x) as i32,
                (layout.pad + layout.sub_y) as i32,
                layout.text_w,
                layout.sub_h,
                &sub_mask,
                186,
                178,
                214,
                255,
            );

            let bgra = canvas.to_bgra_bytes();
            let Some(surface) = LayeredSurface::from_bgra(&bgra, layout.win_w, layout.win_h) else {
                return;
            };

            let (ax, ay) = anchor_bottom_right(payload.monitor_work, &layout);
            self.surface = Some(surface);
            self.anchor_x = ax;
            self.anchor_y = ay;
            self.scale = layout.scale;
            self.started_at = Instant::now();
            self.active_game_id = Some(payload.game_id);
            self.visible.store(true, Ordering::Release);

            let frame = animation_frame(0, self.is_burst, self.scale);
            self.push_layered(hwnd, frame.y_offset, frame.alpha);
            unsafe {
                SetWindowPos(
                    hwnd,
                    HWND_TOPMOST,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
                );
                SetTimer(hwnd, TIMER_ID, 16, None);
            }
            self.current_timer_ms = 16;
        }

        fn handle_timer(&mut self, hwnd: HWND) {
            if !self.visible.load(Ordering::Acquire) {
                return;
            }
            let elapsed_ms = self.started_at.elapsed().as_millis() as u64;
            let frame = animation_frame(elapsed_ms, self.is_burst, self.scale);
            let Some(next_ms) = frame.next_tick_ms else {
                self.hide_now(hwnd);
                return;
            };

            self.push_layered(hwnd, frame.y_offset, frame.alpha);
            if next_ms != self.current_timer_ms {
                unsafe { SetTimer(hwnd, TIMER_ID, next_ms, None) };
                self.current_timer_ms = next_ms;
            }
        }

        fn hide_now(&mut self, hwnd: HWND) {
            unsafe {
                KillTimer(hwnd, TIMER_ID);
                ShowWindow(hwnd, SW_HIDE);
            }
            self.surface = None;
            self.active_game_id = None;
            self.burst_count = 0;
            self.current_timer_ms = 0;
            self.visible.store(false, Ordering::Release);
        }
    }

    thread_local! {
        static STATE: RefCell<Option<OverlayState>> = const { RefCell::new(None) };
    }

    unsafe extern "system" fn wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            WM_APP_SHOW => {
                STATE.with(|cell| {
                    if let Ok(mut slot) = cell.try_borrow_mut() {
                        if let Some(state) = slot.as_mut() {
                            state.handle_show(hwnd);
                        }
                    }
                });
                0
            }
            WM_APP_HIDE => {
                STATE.with(|cell| {
                    if let Ok(mut slot) = cell.try_borrow_mut() {
                        if let Some(state) = slot.as_mut() {
                            state.hide_now(hwnd);
                        }
                    }
                });
                0
            }
            WM_TIMER if wparam == TIMER_ID => {
                STATE.with(|cell| {
                    if let Ok(mut slot) = cell.try_borrow_mut() {
                        if let Some(state) = slot.as_mut() {
                            state.handle_timer(hwnd);
                        }
                    }
                });
                0
            }
            WM_MOUSEACTIVATE => MA_NOACTIVATE as LRESULT,
            WM_NCHITTEST => HTTRANSPARENT as LRESULT,
            WM_DESTROY => {
                STATE.with(|cell| {
                    if let Ok(mut slot) = cell.try_borrow_mut() {
                        *slot = None;
                    }
                });
                0
            }
            _ => unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) },
        }
    }

    struct OverlayHost {
        hwnd: isize,
        pending: Arc<Mutex<Option<ToastPayload>>>,
        exclude_from_capture: Arc<AtomicBool>,
        visible: Arc<AtomicBool>,
    }

    static HOST: OnceLock<Option<OverlayHost>> = OnceLock::new();

    fn start_host() -> Result<OverlayHost, String> {
        let pending = Arc::new(Mutex::new(None));
        let exclude_from_capture = Arc::new(AtomicBool::new(false));
        let visible = Arc::new(AtomicBool::new(false));

        let pending_thread = Arc::clone(&pending);
        let exclude_thread = Arc::clone(&exclude_from_capture);
        let visible_thread = Arc::clone(&visible);
        let (ready_tx, ready_rx) = mpsc::channel::<Result<isize, String>>();

        std::thread::Builder::new()
            .name("koipage-screenshot-toast".into())
            .spawn(move || {
                let hinstance = unsafe { GetModuleHandleW(std::ptr::null()) };
                let class_name: Vec<u16> =
                    "KoiPageScreenshotToastClass\0".encode_utf16().collect();
                let window_title: Vec<u16> =
                    "KoiPageScreenshotToast\0".encode_utf16().collect();

                let wc = WNDCLASSEXW {
                    cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
                    lpfnWndProc: Some(wnd_proc),
                    hInstance: hinstance,
                    lpszClassName: class_name.as_ptr(),
                    ..Default::default()
                };
                unsafe { RegisterClassExW(&wc) };

                let ex_style = WS_EX_LAYERED
                    | WS_EX_TOPMOST
                    | WS_EX_TOOLWINDOW
                    | WS_EX_NOACTIVATE
                    | WS_EX_TRANSPARENT;
                let hwnd = unsafe {
                    CreateWindowExW(
                        ex_style,
                        class_name.as_ptr(),
                        window_title.as_ptr(),
                        WS_POPUP,
                        0,
                        0,
                        1,
                        1,
                        std::ptr::null_mut(),
                        std::ptr::null_mut(),
                        hinstance,
                        std::ptr::null(),
                    )
                };
                if hwnd.is_null() {
                    let _ = ready_tx.send(Err("无法创建截图提示浮窗".into()));
                    return;
                }

                let excluded = unsafe { SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE) } != 0;
                exclude_thread.store(excluded, Ordering::Release);

                STATE.with(|cell| {
                    *cell.borrow_mut() = Some(OverlayState::new(pending_thread, visible_thread));
                });

                let _ = ready_tx.send(Ok(hwnd as isize));

                let mut msg: MSG = unsafe { std::mem::zeroed() };
                while unsafe { GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) } > 0 {
                    unsafe {
                        TranslateMessage(&msg);
                        DispatchMessageW(&msg);
                    }
                }
            })
            .map_err(|e| format!("无法启动截图提示线程：{e}"))?;

        let hwnd = ready_rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .map_err(|_| "截图提示窗口初始化超时".to_string())??;

        Ok(OverlayHost {
            hwnd,
            pending,
            exclude_from_capture,
            visible,
        })
    }

    pub fn show_saved(payload: ToastPayload) {
        let host = HOST.get_or_init(|| match start_host() {
            Ok(host) => Some(host),
            Err(err) => {
                crate::app_warn!("[screenshot-toast] {err}");
                None
            }
        });
        let Some(host) = host.as_ref() else {
            return;
        };
        if let Ok(mut slot) = host.pending.lock() {
            *slot = Some(payload);
        }
        unsafe {
            PostMessageW(host.hwnd as HWND, WM_APP_SHOW, 0, 0);
        }
    }

    pub fn prepare_for_capture() {
        let Some(Some(host)) = HOST.get() else {
            return;
        };
        if !host.exclude_from_capture.load(Ordering::Acquire)
            && host.visible.load(Ordering::Acquire)
        {
            unsafe {
                SendMessageW(host.hwnd as HWND, WM_APP_HIDE, 0, 0);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgba;

    #[test]
    fn layout_scales_with_dpi_and_clamps_bounds() {
        let l96 = ToastLayout::for_dpi(96);
        assert_eq!(l96.scale, 1.0);
        assert_eq!(l96.card_w, 308);
        assert_eq!(l96.card_h, 72);
        assert_eq!(l96.pad, 12);
        assert_eq!(l96.win_w, 332);
        assert_eq!(l96.win_h, 96);
        assert_eq!(l96.thumb_w, 88);
        assert_eq!(l96.thumb_h, 50);

        let l144 = ToastLayout::for_dpi(144);
        assert!((l144.scale - 1.5).abs() < 0.001);
        assert_eq!(l144.card_w, 462);
        assert_eq!(l144.card_h, 108);
        assert_eq!(l144.thumb_w, 132);
        assert_eq!(l144.thumb_h, 75);

        let l192 = ToastLayout::for_dpi(192);
        assert_eq!(l192.scale, 2.0);
        assert_eq!(l192.card_w, 616);

        let l0 = ToastLayout::for_dpi(0);
        assert_eq!(l0, l96);

        let l999 = ToastLayout::for_dpi(999);
        assert_eq!(l999.scale, 3.0);
        assert_eq!(l999.card_w, 924);
    }

    #[test]
    fn anchor_bottom_right_positions_card_on_primary_and_secondary_monitors() {
        let layout = ToastLayout::for_dpi(96);

        let primary = ScreenRect {
            left: 0,
            top: 0,
            right: 1920,
            bottom: 1040,
        };
        let (x, y) = anchor_bottom_right(primary, &layout);
        // Card right edge at 1920 - 20 = 1900 -> win_x + pad + card_w = 1900 -> x = 1580
        assert_eq!(x, 1920 - 20 - 308 - 12);
        assert_eq!(y, 1040 - 20 - 72 - 12);

        let secondary_left = ScreenRect {
            left: -1920,
            top: 100,
            right: 0,
            bottom: 1180,
        };
        let (sx, sy) = anchor_bottom_right(secondary_left, &layout);
        assert_eq!(sx, 0 - 20 - 308 - 12);
        assert_eq!(sy, 1180 - 20 - 72 - 12);

        let tiny = ScreenRect {
            left: 100,
            top: 200,
            right: 200,
            bottom: 240,
        };
        let (tx, ty) = anchor_bottom_right(tiny, &layout);
        assert_eq!((tx, ty), (100, 200));
    }

    #[test]
    fn animation_frame_covers_enter_hold_exit_and_burst_modes() {
        let start = animation_frame(0, false, 1.0);
        assert_eq!(start.alpha, 0);
        assert_eq!(start.y_offset, 14);
        assert_eq!(start.next_tick_ms, Some(16));

        let mid_in = animation_frame(100, false, 1.0);
        assert!(mid_in.alpha > 150 && mid_in.alpha < 255);
        assert!(mid_in.y_offset > 0 && mid_in.y_offset < 14);

        let hold = animation_frame(200, false, 1.0);
        assert_eq!(hold.alpha, 255);
        assert_eq!(hold.y_offset, 0);
        assert_eq!(hold.next_tick_ms, Some(2200));

        let mid_out = animation_frame(2540, false, 1.0);
        assert!(mid_out.alpha < 255 && mid_out.alpha > 100);
        assert!(mid_out.y_offset >= 1);
        assert_eq!(mid_out.next_tick_ms, Some(16));

        let done = animation_frame(2680, false, 1.0);
        assert_eq!(done.alpha, 0);
        assert_eq!(done.next_tick_ms, None);

        let burst0 = animation_frame(0, true, 1.0);
        assert_eq!(burst0.alpha, 255);
        assert_eq!(burst0.y_offset, 5);
        assert_eq!(burst0.next_tick_ms, Some(16));

        let burst_hold = animation_frame(120, true, 1.0);
        assert_eq!(burst_hold.alpha, 255);
        assert_eq!(burst_hold.y_offset, 0);
        assert_eq!(burst_hold.next_tick_ms, Some(2200));

        let burst_done = animation_frame(2600, true, 1.0);
        assert_eq!(burst_done.alpha, 0);
        assert_eq!(burst_done.next_tick_ms, None);
    }

    #[test]
    fn make_thumbnail_center_crops_without_stretching() {
        // 4:3 frame (400x300) -> 88x50 crops to 400x227 at y0 = 36 (rows 36..263)
        let mut img_4_3 = RgbaImage::from_pixel(400, 300, Rgba([0, 0, 255, 255]));
        for y in 36..264 {
            for x in 0..400 {
                img_4_3.put_pixel(x, y, Rgba([220, 40, 40, 255]));
            }
        }
        let thumb_4_3 = make_thumbnail(&img_4_3, 88, 50);
        assert_eq!(thumb_4_3.dimensions(), (88, 50));
        let top_px = thumb_4_3.get_pixel(44, 0);
        let bottom_px = thumb_4_3.get_pixel(44, 49);
        assert!(top_px[0] > 180 && top_px[2] < 80, "expected cropped red top, got {top_px:?}");
        assert!(bottom_px[0] > 180 && bottom_px[2] < 80, "expected cropped red bottom, got {bottom_px:?}");

        // 21:9 frame (840x360) -> 88x50 crops to 633x360 at x0 = 103 (cols 103..736)
        let mut img_21_9 = RgbaImage::from_pixel(840, 360, Rgba([255, 255, 0, 255]));
        for y in 0..360 {
            for x in 103..736 {
                img_21_9.put_pixel(x, y, Rgba([30, 210, 80, 255]));
            }
        }
        let thumb_21_9 = make_thumbnail(&img_21_9, 88, 50);
        assert_eq!(thumb_21_9.dimensions(), (88, 50));
        let left_px = thumb_21_9.get_pixel(0, 25);
        let right_px = thumb_21_9.get_pixel(87, 25);
        assert!(left_px[1] > 170 && left_px[0] < 80, "expected cropped green left, got {left_px:?}");
        assert!(right_px[1] > 170 && right_px[0] < 80, "expected cropped green right, got {right_px:?}");
    }

    #[test]
    fn format_toast_copy_handles_locales_bursts_and_empty_titles() {
        assert_eq!(
            format_toast_copy(false, "  千恋＊万花  ", 1),
            ("已保存截图".to_string(), "千恋＊万花".to_string())
        );
        assert_eq!(
            format_toast_copy(false, "千恋＊万花", 3),
            ("已保存截图 (×3)".to_string(), "千恋＊万花".to_string())
        );
        assert_eq!(
            format_toast_copy(false, "   ", 1),
            ("已保存截图".to_string(), "已存入恋页相册".to_string())
        );
        assert_eq!(
            format_toast_copy(true, "Senren * Banka", 1),
            ("Screenshot saved".to_string(), "Senren * Banka".to_string())
        );
        assert_eq!(
            format_toast_copy(true, "Senren * Banka", 2),
            ("Screenshot saved (×2)".to_string(), "Senren * Banka".to_string())
        );
        assert_eq!(
            format_toast_copy(true, "", 1),
            ("Screenshot saved".to_string(), "Saved to KoiPage".to_string())
        );
    }

    #[test]
    fn render_toast_card_base_obeys_premultiplied_alpha_and_paints_card_thumb_and_badge() {
        let layout = ToastLayout::for_dpi(96);
        let thumb = RgbaImage::from_pixel(layout.thumb_w, layout.thumb_h, Rgba([240, 120, 40, 255]));
        let canvas = render_toast_card_base(&layout, Some(&thumb));

        assert_eq!(canvas.width, layout.win_w);
        assert_eq!(canvas.height, layout.win_h);

        for px in canvas.data.chunks_exact(4) {
            let (r, g, b, a) = (px[0], px[1], px[2], px[3]);
            assert!(r <= a && g <= a && b <= a, "invalid premul pixel: {px:?}");
        }

        // Far outer top-left corner should remain transparent
        assert_eq!(canvas.data[3], 0);

        // Inside dark glass card body (text region center) should be opaque/translucent dark
        let text_cx = (layout.pad + layout.text_x + 40) as usize;
        let text_cy = (layout.pad + layout.title_y + 10) as usize;
        let card_idx = (text_cy * layout.win_w as usize + text_cx) * 4;
        assert!(canvas.data[card_idx + 3] > 200);
        assert!(canvas.data[card_idx] < 60);

        // Center of thumbnail should reflect the orange source thumbnail
        let thumb_cx = (layout.pad + layout.thumb_x + layout.thumb_w / 2) as usize;
        let thumb_cy = (layout.pad + layout.thumb_y + layout.thumb_h / 2) as usize;
        let thumb_idx = (thumb_cy * layout.win_w as usize + thumb_cx) * 4;
        assert!(canvas.data[thumb_idx] > 200);
        assert!(canvas.data[thumb_idx + 2] < 60);

        // Edge of emerald check badge (avoiding the center white checkmark stroke)
        let bx = (layout.pad as f32 + layout.badge_cx - layout.badge_fill_r * 0.55).round() as usize;
        let by = (layout.pad as f32 + layout.badge_cy - layout.badge_fill_r * 0.55).round() as usize;
        let badge_idx = (by * layout.win_w as usize + bx) * 4;
        assert!(
            canvas.data[badge_idx + 1] > 170 && canvas.data[badge_idx] < 60,
            "expected emerald badge pixel, got {:?}",
            &canvas.data[badge_idx..badge_idx + 4]
        );
    }

    #[cfg(windows)]
    #[test]
    fn win_text_mask_renders_cjk_and_ascii_glyphs() {
        let layout = ToastLayout::for_dpi(96);
        for (text, bold) in [
            ("已保存截图", true),
            ("千恋＊万花", false),
            ("Screenshot saved", true),
        ] {
            let mask = win::render_text_mask(text, layout.text_w, layout.title_h, layout.title_font_px, bold);
            assert_eq!(mask.len(), (layout.text_w * layout.title_h) as usize);
            let nonzero = mask.iter().filter(|&&v| v > 0).count();
            assert!(nonzero > 20, "expected visible glyphs for {text:?}, got {nonzero} nonzero px");
        }
    }
}
