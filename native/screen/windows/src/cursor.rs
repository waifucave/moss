//! The pointer: its shape as a picture (never drawn into the video) and where it is. DXGI's duplication hands over the shape
//! in its own forms (`from_dxgi_shape`); the GDI fallback reads it from the cursor handle (`sample` and `image_of`).

use std::ffi::c_void;
use std::mem::size_of;
use windows::Win32::Graphics::Gdi::{
    DeleteObject, GetDC, GetDIBits, GetObjectW, ReleaseDC, BITMAP, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP, HGDIOBJ,
};
use windows::Win32::UI::WindowsAndMessaging::{GetCursorInfo, GetIconInfo, CURSORINFO, HICON, ICONINFO};

/// The most a cursor picture may be on a side.
pub const MAX_SIDE: u32 = 256;

/// A cursor as a tight BGRA picture and the pixel its position points at.
#[derive(Debug, Clone, PartialEq)]
pub struct CursorImage {
    pub width: u32,
    pub height: u32,
    pub bgra: Vec<u8>,
    pub hot_x: i32,
    pub hot_y: i32,
}

/// The four ways DXGI gives a pointer shape (`DXGI_OUTDUPL_POINTER_SHAPE_TYPE`).
pub const SHAPE_MONOCHROME: u32 = 1;
pub const SHAPE_COLOR: u32 = 2;
pub const SHAPE_MASKED_COLOR: u32 = 4;

/// A monochrome cursor from its AND mask and XOR mask (a set bit is true): AND 0 and XOR 0 is black, AND 0 and XOR 1 is white,
/// AND 1 and XOR 0 is see-through, AND 1 and XOR 1 inverts the screen, which a picture cannot, so it is drawn white.
pub fn mono_to_bgra(w: u32, h: u32, and: &dyn Fn(u32, u32) -> bool, xor: &dyn Fn(u32, u32) -> bool) -> Vec<u8> {
    let mut out = Vec::with_capacity(w as usize * h as usize * 4);
    for y in 0..h {
        for x in 0..w {
            let px: [u8; 4] = match (and(x, y), xor(x, y)) {
                (false, false) => [0, 0, 0, 255],
                (false, true) => [255, 255, 255, 255],
                (true, false) => [0, 0, 0, 0],
                (true, true) => [255, 255, 255, 255],
            };
            out.extend_from_slice(&px);
        }
    }
    out
}

/// A pointer shape as DXGI hands it over: its type, size, row pitch, hot spot and bytes.
pub fn from_dxgi_shape(kind: u32, width: u32, height: u32, pitch: usize, hot: (i32, i32), buf: &[u8]) -> Option<CursorImage> {
    if width == 0 || height == 0 || width > MAX_SIDE || height > MAX_SIDE * 2 {
        return None;
    }
    let (w, wz) = (width, width as usize);
    match kind {
        SHAPE_MONOCHROME => {
            // The AND mask and the XOR mask, one on top of the other: the reported height is both.
            let h = height / 2;
            if h == 0 || pitch < wz.div_ceil(8) || buf.len() < pitch * height as usize {
                return None;
            }
            let bit = |row: u32, x: u32| ((buf[row as usize * pitch + (x / 8) as usize] >> (7 - x % 8)) & 1) == 1;
            let bgra = mono_to_bgra(w, h, &|x, y| bit(y, x), &|x, y| bit(y + h, x));
            Some(CursorImage { width: w, height: h, bgra, hot_x: hot.0, hot_y: hot.1 })
        }
        SHAPE_COLOR | SHAPE_MASKED_COLOR => {
            let h = height;
            if pitch < wz * 4 || buf.len() < pitch * (h as usize - 1) + wz * 4 {
                return None;
            }
            let mut bgra = Vec::with_capacity(wz * h as usize * 4);
            for y in 0..h as usize {
                for p in buf[y * pitch..y * pitch + wz * 4].chunks_exact(4) {
                    if kind == SHAPE_COLOR {
                        bgra.extend_from_slice(p);
                    } else if p[3] == 0 {
                        // Masked: alpha 0 replaces the screen with this colour; anything else XORs it in, which a picture cannot show.
                        bgra.extend_from_slice(&[p[0], p[1], p[2], 255]);
                    } else {
                        bgra.extend_from_slice(&[0, 0, 0, 0]);
                    }
                }
            }
            Some(CursorImage { width: w, height: h, bgra, hot_x: hot.0, hot_y: hot.1 })
        }
        _ => None,
    }
}

/// Where the cursor is (in pixels of the virtual desktop) and which cursor handle it shows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CursorSample {
    pub x: i32,
    pub y: i32,
    pub handle: isize,
}

/// The cursor now, from the system.
pub fn sample() -> Option<CursorSample> {
    let mut ci = CURSORINFO { cbSize: size_of::<CURSORINFO>() as u32, ..Default::default() };
    // SAFETY: `ci` is a CURSORINFO with its size set.
    unsafe { GetCursorInfo(&mut ci) }.ok()?;
    Some(CursorSample { x: ci.ptScreenPos.x, y: ci.ptScreenPos.y, handle: ci.hCursor.0 as isize })
}

/// The picture of a bitmap's pixels as top-down 32-bit BGRA.
fn read_bits(hbm: HBITMAP, w: u32, h: u32) -> Option<Vec<u8>> {
    let mut bmi = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: w as i32,
            biHeight: -(h as i32),
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    let mut buf = vec![0u8; w as usize * h as usize * 4];
    // SAFETY: `buf` holds w*h 32-bit pixels, as `bmi` says; the screen DC is released before returning.
    let lines = unsafe {
        let dc = GetDC(None);
        let n = GetDIBits(dc, hbm, 0, h, Some(buf.as_mut_ptr() as *mut c_void), &mut bmi, DIB_RGB_COLORS);
        ReleaseDC(None, dc);
        n
    };
    (lines > 0).then_some(buf)
}

fn bitmap_size(hbm: HBITMAP) -> Option<(u32, u32)> {
    let mut bm = BITMAP::default();
    // SAFETY: `bm` is a BITMAP, the size says so.
    let n = unsafe { GetObjectW(HGDIOBJ::from(hbm), size_of::<BITMAP>() as i32, Some(&mut bm as *mut BITMAP as *mut c_void)) };
    (n > 0 && bm.bmWidth > 0 && bm.bmHeight > 0).then_some((bm.bmWidth as u32, bm.bmHeight as u32))
}

/// The cursor's picture from the system's icon info (colour with or without alpha, or monochrome). The error names the step
/// that failed.
fn image_from_info(ii: &ICONINFO) -> Result<CursorImage, String> {
    let hot = (ii.xHotspot as i32, ii.yHotspot as i32);
    if ii.hbmColor.is_invalid() {
        // Monochrome: the mask bitmap holds the AND mask above the XOR mask.
        let (w, h2) = bitmap_size(ii.hbmMask).ok_or("monochrome: GetObject on the mask gave no size")?;
        let h = h2 / 2;
        if w > MAX_SIDE || h == 0 || h > MAX_SIDE {
            return Err(format!("monochrome: size {w}x{h2} out of range"));
        }
        let bits = read_bits(ii.hbmMask, w, h2).ok_or("monochrome: GetDIBits on the mask returned no lines")?;
        let white = |x: u32, y: u32| bits[(y as usize * w as usize + x as usize) * 4] != 0;
        let bgra = mono_to_bgra(w, h, &|x, y| white(x, y), &|x, y| white(x, y + h));
        return Ok(CursorImage { width: w, height: h, bgra, hot_x: hot.0, hot_y: hot.1 });
    }
    let (w, h) = bitmap_size(ii.hbmColor).ok_or("colour: GetObject on the colour bitmap gave no size")?;
    if w > MAX_SIDE || h > MAX_SIDE {
        return Err(format!("colour: size {w}x{h} out of range"));
    }
    let mut bgra = read_bits(ii.hbmColor, w, h).ok_or("colour: GetDIBits on the colour bitmap returned no lines")?;
    if bgra.chunks_exact(4).all(|p| p[3] == 0) {
        // A colour cursor without alpha: the mask says which pixels are see-through.
        let mask = if ii.hbmMask.is_invalid() { None } else { read_bits(ii.hbmMask, w, h) };
        for (i, p) in bgra.chunks_exact_mut(4).enumerate() {
            let see_through = mask.as_ref().is_some_and(|m| m[i * 4] != 0);
            p[3] = if see_through { 0 } else { 255 };
        }
    }
    Ok(CursorImage { width: w, height: h, bgra, hot_x: hot.0, hot_y: hot.1 })
}

/// The picture of the cursor behind a handle; the error names the step that failed and its code.
pub fn image_of_why(handle: isize) -> Result<CursorImage, String> {
    let mut ii = ICONINFO::default();
    // SAFETY: `ii` is an ICONINFO; the handle came from GetCursorInfo (a stale one makes the call fail).
    unsafe { GetIconInfo(HICON(handle as *mut c_void), &mut ii) }.map_err(|e| format!("GetIconInfo failed, code {:#010x}", e.code().0 as u32))?;
    let image = image_from_info(&ii);
    // SAFETY: GetIconInfo made these two bitmaps for the caller to delete.
    unsafe {
        if !ii.hbmMask.is_invalid() {
            let _ = DeleteObject(HGDIOBJ::from(ii.hbmMask));
        }
        if !ii.hbmColor.is_invalid() {
            let _ = DeleteObject(HGDIOBJ::from(ii.hbmColor));
        }
    }
    image
}

/// The picture of the cursor behind a handle.
pub fn image_of(handle: isize) -> Option<CursorImage> {
    image_of_why(handle).ok()
}

/// A plain arrow, for a cursor whose own picture the system will not give (the hot spot is its tip).
pub fn fallback_arrow() -> CursorImage {
    let (w, h) = (12u32, 19u32);
    let mut bgra = vec![0u8; (w * h * 4) as usize];
    for y in 0..h {
        for x in 0..w {
            let edge_x = y * 11 / 18;
            if x > edge_x {
                continue;
            }
            let border = x == 0 || x == edge_x || y == h - 1;
            let v = if border { 0 } else { 255 };
            let i = ((y * w + x) * 4) as usize;
            bgra[i..i + 4].copy_from_slice(&[v, v, v, 255]);
        }
    }
    CursorImage { width: w, height: h, bgra, hot_x: 0, hot_y: 0 }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_fallback_arrow_has_a_tip_and_an_inside() {
        let a = fallback_arrow();
        assert_eq!(a.bgra.len(), (a.width * a.height * 4) as usize);
        assert_eq!(&a.bgra[0..4], &[0, 0, 0, 255]);
        let mid = ((10 * a.width + 3) * 4) as usize;
        assert_eq!(&a.bgra[mid..mid + 4], &[255, 255, 255, 255]);
        assert_eq!(&a.bgra[(a.width as usize - 1) * 4 + 3..(a.width as usize) * 4], &[0]);
    }

    #[test]
    fn monochrome_masks_make_black_white_and_see_through() {
        let and = |x: u32, _y: u32| x >= 2;
        let xor = |x: u32, _y: u32| x == 1 || x == 3;
        let b = mono_to_bgra(4, 1, &and, &xor);
        assert_eq!(b, vec![0, 0, 0, 255, 255, 255, 255, 255, 0, 0, 0, 0, 255, 255, 255, 255]);
    }

    #[test]
    fn a_dxgi_monochrome_shape_is_cut_from_its_two_masks() {
        // 8 wide, reported height 4 (two rows of AND, two of XOR), pitch 1.
        let buf = [0b1000_0000u8, 0b0000_0000, 0b0000_0000, 0b1000_0000];
        let img = from_dxgi_shape(SHAPE_MONOCHROME, 8, 4, 1, (1, 0), &buf).unwrap();
        assert_eq!((img.width, img.height, img.hot_x), (8, 2, 1));
        // Row 0: AND set at x=0 only, XOR clear: x=0 is see-through, the rest black.
        assert_eq!(&img.bgra[0..4], &[0, 0, 0, 0]);
        assert_eq!(&img.bgra[4..8], &[0, 0, 0, 255]);
        // Row 1: AND clear, XOR set at x=0: x=0 is white.
        assert_eq!(&img.bgra[8 * 4..8 * 4 + 4], &[255, 255, 255, 255]);
    }

    #[test]
    fn a_dxgi_colour_shape_keeps_its_pixels_and_drops_the_pitch_padding() {
        let mut buf = vec![0u8; 12 * 2];
        buf[0..4].copy_from_slice(&[1, 2, 3, 4]);
        buf[12..16].copy_from_slice(&[5, 6, 7, 8]);
        let img = from_dxgi_shape(SHAPE_COLOR, 2, 2, 12, (0, 0), &buf).unwrap();
        assert_eq!(img.bgra.len(), 16);
        assert_eq!(&img.bgra[0..4], &[1, 2, 3, 4]);
        assert_eq!(&img.bgra[8..12], &[5, 6, 7, 8]);
    }

    #[test]
    fn a_masked_colour_shape_shows_replaced_pixels_only() {
        let buf = [9u8, 8, 7, 0, 1, 2, 3, 255];
        let img = from_dxgi_shape(SHAPE_MASKED_COLOR, 2, 1, 8, (0, 0), &buf).unwrap();
        assert_eq!(img.bgra, vec![9, 8, 7, 255, 0, 0, 0, 0]);
    }

    #[test]
    fn shapes_that_do_not_fit_are_refused() {
        assert!(from_dxgi_shape(SHAPE_COLOR, 2, 2, 8, (0, 0), &[0u8; 8]).is_none());
        assert!(from_dxgi_shape(3, 2, 2, 8, (0, 0), &[0u8; 16]).is_none());
        assert!(from_dxgi_shape(SHAPE_COLOR, 0, 2, 8, (0, 0), &[0u8; 16]).is_none());
        assert!(from_dxgi_shape(SHAPE_COLOR, 1000, 2, 4000, (0, 0), &[0u8; 8000]).is_none());
    }
}
