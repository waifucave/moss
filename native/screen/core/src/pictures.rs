//! Pictures: a cursor shape as PNG with its hotspot (the `cursorShape` event), and a screen picture as JPEG at a given
//! quality and size (a stills stream). Pure Rust, no operating-system call. A captured buffer is 8 bits a channel with
//! four bytes a pixel, in the channel order the capture gives (Windows and X11 give BGRA) and with the row stride the
//! capture gives, which may be more than the width.

use crate::events::{CursorShape, Hotspot, SharpShape};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PixelFormat {
    Rgba,
    Bgra,
}

/// A borrowed picture.
#[derive(Debug, Clone, Copy)]
pub struct Image<'a> {
    pub width: u32,
    pub height: u32,
    /// Bytes from the start of one row to the start of the next (at least `width * 4`).
    pub stride: usize,
    pub format: PixelFormat,
    pub data: &'a [u8],
}

impl<'a> Image<'a> {
    /// A picture whose rows follow each other with no padding.
    pub fn tight(width: u32, height: u32, format: PixelFormat, data: &'a [u8]) -> Self {
        Image { width, height, stride: width as usize * 4, format, data }
    }

    fn check(&self) -> Result<(), String> {
        if self.width == 0 || self.height == 0 {
            return Err("the picture is empty".to_string());
        }
        let row = self.width as usize * 4;
        if self.stride < row {
            return Err("the stride is less than a row".to_string());
        }
        let needed = self.stride * (self.height as usize - 1) + row;
        if self.data.len() < needed {
            return Err(format!("the picture needs {needed} bytes and has {}", self.data.len()));
        }
        Ok(())
    }

    /// The pixel at (x, y) as red, green, blue, alpha.
    fn pixel(&self, x: usize, y: usize) -> [u8; 4] {
        let o = y * self.stride + x * 4;
        let p = &self.data[o..o + 4];
        match self.format {
            PixelFormat::Rgba => [p[0], p[1], p[2], p[3]],
            PixelFormat::Bgra => [p[2], p[1], p[0], p[3]],
        }
    }

    fn rgba_tight(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(self.width as usize * self.height as usize * 4);
        for y in 0..self.height as usize {
            for x in 0..self.width as usize {
                out.extend_from_slice(&self.pixel(x, y));
            }
        }
        out
    }

    /// The picture at `w` by `h` (not larger than it is) with its alpha, each output pixel the average of what it covers; a see-through pixel has no
    /// colour to add.
    fn rgba_scaled(&self, w: u32, h: u32) -> Vec<u8> {
        let (sx, sy) = (f64::from(self.width) / f64::from(w), f64::from(self.height) / f64::from(h));
        let covered = |from: f64, size: f64, i: usize| (from + size).min(i as f64 + 1.0) - from.max(i as f64);
        let mut out = Vec::with_capacity(w as usize * h as usize * 4);
        for y in 0..h {
            let (fy, ey) = (f64::from(y) * sy, (f64::from(y) + 1.0) * sy);
            for x in 0..w {
                let (fx, ex) = (f64::from(x) * sx, (f64::from(x) + 1.0) * sx);
                let (mut rgb, mut alpha, mut area) = ([0.0f64; 3], 0.0, 0.0);
                for py in fy.floor() as usize..(ey.ceil() as usize).min(self.height as usize) {
                    for px in fx.floor() as usize..(ex.ceil() as usize).min(self.width as usize) {
                        let part = covered(fx, sx, px).max(0.0) * covered(fy, sy, py).max(0.0);
                        let p = self.pixel(px, py);
                        let a = part * f64::from(p[3]);
                        for c in 0..3 {
                            rgb[c] += a * f64::from(p[c]);
                        }
                        alpha += a;
                        area += part;
                    }
                }
                for c in rgb {
                    out.push(if alpha > 0.0 { (c / alpha).round() as u8 } else { 0 });
                }
                out.push(if area > 0.0 { (alpha / area).round() as u8 } else { 0 });
            }
        }
        out
    }

    /// Red, green and blue at `w` by `h`, each output pixel the average of the source pixels it covers (alpha is dropped).
    fn rgb_scaled(&self, w: u32, h: u32) -> Vec<u8> {
        let (sw, sh) = (self.width as u64, self.height as u64);
        let (dw, dh) = (u64::from(w), u64::from(h));
        let mut out = Vec::with_capacity(w as usize * h as usize * 3);
        for dy in 0..dh {
            let y0 = dy * sh / dh;
            let y1 = ((dy + 1) * sh).div_ceil(dh).clamp(y0 + 1, sh);
            for dx in 0..dw {
                let x0 = dx * sw / dw;
                let x1 = ((dx + 1) * sw).div_ceil(dw).clamp(x0 + 1, sw);
                let mut sum = [0u64; 3];
                for y in y0..y1 {
                    for x in x0..x1 {
                        let p = self.pixel(x as usize, y as usize);
                        sum[0] += u64::from(p[0]);
                        sum[1] += u64::from(p[1]);
                        sum[2] += u64::from(p[2]);
                    }
                }
                let n = (y1 - y0) * (x1 - x0);
                for s in sum {
                    out.push(((s + n / 2) / n) as u8);
                }
            }
        }
        out
    }
}

/// A PNG of the picture, with its alpha.
pub fn png_encode(img: &Image) -> Result<Vec<u8>, String> {
    img.check()?;
    let rgba = img.rgba_tight();
    let mut out = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut out, img.width, img.height);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        let mut writer = enc.write_header().map_err(|e| format!("png: {e}"))?;
        writer.write_image_data(&rgba).map_err(|e| format!("png: {e}"))?;
        writer.finish().map_err(|e| format!("png: {e}"))?;
    }
    Ok(out)
}

/// A PNG's pixels as tight RGBA, 8 bits a channel, with its size. `None` when it can't be read or is larger than a screen could be.
pub fn png_decode(data: &[u8]) -> Option<(u32, u32, Vec<u8>)> {
    let mut decoder = png::Decoder::new_with_limits(std::io::Cursor::new(data), png::Limits { bytes: 512 * 1024 * 1024 });
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder.read_info().ok()?;
    let mut buf = vec![0; reader.output_buffer_size()];
    let info = reader.next_frame(&mut buf).ok()?;
    buf.truncate(info.buffer_size());
    let rgba = match info.color_type {
        png::ColorType::Rgba => buf,
        png::ColorType::Rgb => buf.as_chunks::<3>().0.iter().flat_map(|p| [p[0], p[1], p[2], 255]).collect(),
        png::ColorType::GrayscaleAlpha => buf.as_chunks::<2>().0.iter().flat_map(|p| [p[0], p[0], p[0], p[1]]).collect(),
        png::ColorType::Grayscale => buf.iter().flat_map(|p| [*p, *p, *p, 255]).collect(),
        png::ColorType::Indexed => return None,
    };
    Some((info.width, info.height, rgba))
}

/// The most a `cursorShape` event's base64 PNG may be (the protocol's).
pub const CURSOR_PNG_BASE64_MAX: usize = 2 * 1024 * 1024;
/// The most a shape id may be, in UTF-16 code units (the protocol's).
pub const SHAPE_ID_MAX_UNITS: usize = 128;

/// The `cursorShape` event for a cursor picture as it is on the display, `scale` pixels to a point: a PNG at the pointer's own size (one pixel a
/// point) and, on a display with more, the picture as it is beside it. The hot spot is given in the picture's pixels and sent in points; it is in
/// the event, not in the PNG.
pub fn cursor_shape(shape_id: &str, img: &Image, hotspot_x: f64, hotspot_y: f64, scale: f64) -> Result<CursorShape, String> {
    if shape_id.is_empty() || shape_id.encode_utf16().count() > SHAPE_ID_MAX_UNITS {
        return Err("the shape id is empty or too long".to_string());
    }
    if !hotspot_x.is_finite() || !hotspot_y.is_finite() {
        return Err("the hotspot is not a point".to_string());
    }
    let encoded = |img: &Image| -> Result<String, String> {
        let png = base64_encode(&png_encode(img)?);
        if png.len() > CURSOR_PNG_BASE64_MAX {
            return Err("the cursor picture is too large".to_string());
        }
        Ok(png)
    };
    let k = if scale.is_finite() { scale.clamp(1.0, 8.0) } else { 1.0 };
    let hotspot = Hotspot { x: hotspot_x / k, y: hotspot_y / k };
    if k < 1.01 {
        return Ok(CursorShape { shape_id: shape_id.to_string(), png: encoded(img)?, hotspot, sharp: None });
    }
    img.check()?;
    let side = |px: u32| ((f64::from(px) / k).round() as u32).clamp(1, px);
    let (w, h) = (side(img.width), side(img.height));
    let small = img.rgba_scaled(w, h);
    Ok(CursorShape {
        shape_id: shape_id.to_string(),
        png: encoded(&Image::tight(w, h, PixelFormat::Rgba, &small))?,
        hotspot,
        sharp: Some(SharpShape { png: encoded(img)?, scale: k }),
    })
}

/// A JPEG of the picture. `quality` is 0.05 to 1 (the stills stream's, brought to that range). `size` is the size to
/// encode at, `(width, height)` in pixels: the picture is scaled down to it by averaging (never up, so each side is at most
/// the picture's); None encodes at the picture's own size.
pub fn jpeg_encode(img: &Image, quality: f64, size: Option<(u32, u32)>) -> Result<Vec<u8>, String> {
    img.check()?;
    let (w, h) = size.unwrap_or((img.width, img.height));
    if w == 0 || h == 0 || w > img.width || h > img.height {
        return Err("the size is empty or larger than the picture".to_string());
    }
    let width = u16::try_from(w).map_err(|_| "the picture is too wide for a JPEG".to_string())?;
    let height = u16::try_from(h).map_err(|_| "the picture is too tall for a JPEG".to_string())?;
    let quality = if quality.is_finite() { quality.clamp(0.05, 1.0) } else { 0.6 };
    let q = (quality * 100.0).round() as u8;
    let rgb = img.rgb_scaled(w, h);
    let mut out = Vec::new();
    jpeg_encoder::Encoder::new(&mut out, q).encode(&rgb, width, height, jpeg_encoder::ColorType::Rgb).map_err(|e| format!("jpeg: {e}"))?;
    Ok(out)
}

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Standard base64 (RFC 4648) with padding.
pub fn base64_encode(data: &[u8]) -> String {
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b = [chunk[0], chunk.get(1).copied().unwrap_or(0), chunk.get(2).copied().unwrap_or(0)];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        out.push(B64[(n >> 18) as usize & 63] as char);
        out.push(B64[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { B64[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { B64[n as usize & 63] as char } else { '=' });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn noise(w: u32, h: u32) -> Vec<u8> {
        let mut seed: u32 = 12345;
        (0..w * h * 4)
            .map(|_| {
                seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                (seed >> 24) as u8
            })
            .collect()
    }

    fn gradient(w: u32, h: u32) -> Vec<u8> {
        let mut v = Vec::new();
        for y in 0..h {
            for x in 0..w {
                v.extend_from_slice(&[(x % 256) as u8, (y % 256) as u8, 128, 255]);
            }
        }
        v
    }

    /// The width and height from a JPEG's start-of-frame segment.
    fn jpeg_size(b: &[u8]) -> Option<(u32, u32)> {
        let mut i = 2;
        while i + 4 <= b.len() {
            if b[i] != 0xff {
                return None;
            }
            let marker = b[i + 1];
            let len = u16::from_be_bytes([b[i + 2], b[i + 3]]) as usize;
            if (0xc0..=0xcf).contains(&marker) && !matches!(marker, 0xc4 | 0xc8 | 0xcc) {
                let h = u16::from_be_bytes([b[i + 5], b[i + 6]]);
                let w = u16::from_be_bytes([b[i + 7], b[i + 8]]);
                return Some((u32::from(w), u32::from(h)));
            }
            i += 2 + len;
        }
        None
    }

    #[test]
    fn base64_matches_rfc_4648() {
        for (plain, coded) in [("", ""), ("f", "Zg=="), ("fo", "Zm8="), ("foo", "Zm9v"), ("foob", "Zm9vYg=="), ("fooba", "Zm9vYmE="), ("foobar", "Zm9vYmFy")] {
            assert_eq!(base64_encode(plain.as_bytes()), coded);
        }
        assert_eq!(base64_encode(&[0xfb, 0xff, 0xbf]), "+/+/");
    }

    #[test]
    fn a_picture_becomes_a_whole_jpeg_of_its_own_size() {
        let data = gradient(320, 200);
        let bytes = jpeg_encode(&Image::tight(320, 200, PixelFormat::Rgba, &data), 0.6, None).unwrap();
        assert_eq!(bytes[..3], [0xff, 0xd8, 0xff]);
        assert_eq!(bytes[bytes.len() - 2..], [0xff, 0xd9]);
        assert_eq!(jpeg_size(&bytes), Some((320, 200)));
    }

    #[test]
    fn a_lower_quality_makes_a_smaller_picture() {
        let data = noise(320, 200);
        let img = Image::tight(320, 200, PixelFormat::Rgba, &data);
        let low = jpeg_encode(&img, 0.2, None).unwrap().len();
        let high = jpeg_encode(&img, 0.9, None).unwrap().len();
        assert!(low < high, "{low} < {high}");
    }

    #[test]
    fn a_given_size_scales_the_picture_down_and_never_up() {
        let data = gradient(320, 200);
        let img = Image::tight(320, 200, PixelFormat::Bgra, &data);
        let bytes = jpeg_encode(&img, 0.6, Some((160, 100))).unwrap();
        assert_eq!(jpeg_size(&bytes), Some((160, 100)));
        assert!(jpeg_encode(&img, 0.6, Some((321, 200))).is_err());
        assert!(jpeg_encode(&img, 0.6, Some((0, 100))).is_err());
    }

    #[test]
    fn scaling_averages_the_pixels_it_covers() {
        // Four pixels, red green blue white, in a 2 by 2 picture, down to 1 by 1.
        let rgba = [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255];
        let img = Image::tight(2, 2, PixelFormat::Rgba, &rgba);
        assert_eq!(img.rgb_scaled(1, 1), vec![128, 128, 128]);
        assert_eq!(img.rgb_scaled(2, 2), vec![255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255]);
        // 3 wide down to 2: every source column lands in at least one output pixel.
        let row: Vec<u8> = [10u8, 20, 30].iter().flat_map(|v| [*v, *v, *v, 255]).collect();
        let three = Image::tight(3, 1, PixelFormat::Rgba, &row);
        assert_eq!(three.rgb_scaled(2, 1), vec![15, 15, 15, 25, 25, 25]);
    }

    #[test]
    fn bgra_and_a_wider_stride_are_read_as_they_are() {
        // 2 by 1, BGRA, a stride of 12 bytes with 4 bytes of padding.
        let data = [0, 0, 255, 255, 255, 0, 0, 255, 9, 9, 9, 9];
        let img = Image { width: 2, height: 1, stride: 12, format: PixelFormat::Bgra, data: &data };
        assert_eq!(img.rgba_tight(), vec![255, 0, 0, 255, 0, 0, 255, 255]);
        // The last row needs only its own bytes, not the padding.
        let short = Image { width: 2, height: 1, stride: 12, format: PixelFormat::Bgra, data: &data[..8] };
        assert!(short.check().is_ok());
        let too_short = Image { width: 2, height: 1, stride: 12, format: PixelFormat::Bgra, data: &data[..7] };
        assert!(too_short.check().is_err());
        let narrow = Image { width: 2, height: 1, stride: 4, format: PixelFormat::Rgba, data: &data };
        assert!(narrow.check().is_err());
        assert!(jpeg_encode(&Image::tight(0, 0, PixelFormat::Rgba, &[]), 0.5, None).is_err());
    }

    #[test]
    fn a_cursor_becomes_a_png_with_its_hotspot() {
        let mut rgba = Vec::new();
        for i in 0..(4 * 3) {
            rgba.extend_from_slice(&[i as u8, 2, 3, if i == 0 { 0 } else { 255 }]);
        }
        let img = Image::tight(4, 3, PixelFormat::Rgba, &rgba);
        let shape = cursor_shape("arrow", &img, 1.0, 2.0, 1.0).unwrap();
        assert_eq!(shape.shape_id, "arrow");
        assert_eq!(shape.hotspot, Hotspot { x: 1.0, y: 2.0 });
        assert!(shape.png.starts_with("iVBORw0KGgo"), "a PNG signature in base64");
        // The PNG decodes back to the same pixels.
        let bytes = png_encode(&img).unwrap();
        let decoder = png::Decoder::new(std::io::Cursor::new(&bytes));
        let mut reader = decoder.read_info().unwrap();
        let mut buf = vec![0; reader.output_buffer_size()];
        let info = reader.next_frame(&mut buf).unwrap();
        assert_eq!((info.width, info.height), (4, 3));
        assert_eq!(info.color_type, png::ColorType::Rgba);
        assert_eq!(buf[..info.buffer_size()], rgba[..]);
        assert!(cursor_shape("", &img, 0.0, 0.0, 1.0).is_err());
        assert!(cursor_shape(&"x".repeat(129), &img, 0.0, 0.0, 1.0).is_err());
        assert!(cursor_shape("a", &img, f64::NAN, 0.0, 1.0).is_err());
    }

    #[test]
    fn a_bgra_cursor_comes_out_with_its_channels_in_order() {
        let bgra = [30, 20, 10, 255];
        let img = Image::tight(1, 1, PixelFormat::Bgra, &bgra);
        let bytes = png_encode(&img).unwrap();
        assert_eq!(png_decode(&bytes).map(|(w, h, d)| (w, h, d.len())), Some((img.width, img.height, (img.width * img.height * 4) as usize)));
        assert_eq!(png_decode(b"not one"), None);
        let mut reader = png::Decoder::new(std::io::Cursor::new(&bytes)).read_info().unwrap();
        let mut buf = vec![0; reader.output_buffer_size()];
        reader.next_frame(&mut buf).unwrap();
        assert_eq!(buf[..4], [10, 20, 30, 255]);
    }

    #[test]
    fn on_a_display_with_more_pixels_to_a_point_the_pointer_goes_at_its_own_size_and_a_sharp_one_beside_it() {
        // 48 by 48 pixels at one and a half pixels a point: 32 by 32 points. The left half red, the right see-through with a colour that must not show.
        let data: Vec<u8> = (0..48 * 48).flat_map(|i| if i % 48 < 24 { [255, 0, 0, 255] } else { [0, 255, 0, 0] }).collect();
        let img = Image::tight(48, 48, PixelFormat::Rgba, &data);
        let shape = cursor_shape("arrow", &img, 6.0, 9.0, 1.5).unwrap();
        assert_eq!((shape.hotspot.x, shape.hotspot.y), (4.0, 6.0));
        assert_eq!(shape.sharp.as_ref().map(|s| s.scale), Some(1.5));
        assert_ne!(shape.png, shape.sharp.unwrap().png);
        let small = img.rgba_scaled(32, 32);
        assert_eq!((&small[0..4], &small[15 * 4..16 * 4], &small[16 * 4..17 * 4]), (&[255, 0, 0, 255][..], &[255, 0, 0, 255][..], &[0, 0, 0, 0][..]));
        assert_eq!(cursor_shape("arrow", &img, 6.0, 9.0, 1.0).unwrap().sharp, None);
    }
}
