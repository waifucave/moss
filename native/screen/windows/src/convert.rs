//! Pictures in the shapes the encoders take: a captured BGRA picture, scaled by averaging to the size the stream asked for, and
//! then NV12 (BT.601, limited range), which Media Foundation's H.264 encoders accept.

/// A borrowed BGRA picture; `stride` is the bytes from one row to the next (at least `width * 4`).
#[derive(Clone, Copy)]
pub struct Bgra<'a> {
    pub width: u32,
    pub height: u32,
    pub stride: usize,
    pub data: &'a [u8],
}

impl Bgra<'_> {
    /// Whether `data` holds every row.
    pub fn valid(&self) -> bool {
        let row = self.width as usize * 4;
        self.width > 0 && self.height > 0 && self.stride >= row && self.data.len() >= self.stride * (self.height as usize - 1) + row
    }
}

/// The picture at `dw` by `dh` as tight RGB (three bytes a pixel). Each output pixel is the average of the source pixels it
/// covers; at the picture's own size it is a plain copy. Returns false when the picture is not whole.
pub fn scale_to_rgb(src: &Bgra, dw: u32, dh: u32, out: &mut Vec<u8>) -> bool {
    if !src.valid() || dw == 0 || dh == 0 {
        return false;
    }
    let (sw, sh) = (src.width as usize, src.height as usize);
    let (dw, dh) = (dw as usize, dh as usize);
    out.clear();
    out.resize(dw * dh * 3, 0);
    if dw == sw && dh == sh {
        for y in 0..dh {
            let row = &src.data[y * src.stride..y * src.stride + sw * 4];
            let o = &mut out[y * dw * 3..(y + 1) * dw * 3];
            for (px, d) in row.chunks_exact(4).zip(o.chunks_exact_mut(3)) {
                d[0] = px[2];
                d[1] = px[1];
                d[2] = px[0];
            }
        }
        return true;
    }
    let xs: Vec<(usize, usize)> = (0..dw)
        .map(|dx| {
            let x0 = (dx * sw / dw).min(sw - 1);
            let x1 = ((dx + 1) * sw).div_ceil(dw).clamp(x0 + 1, sw);
            (x0, x1)
        })
        .collect();
    for dy in 0..dh {
        let y0 = (dy * sh / dh).min(sh - 1);
        let y1 = ((dy + 1) * sh).div_ceil(dh).clamp(y0 + 1, sh);
        for (dx, &(x0, x1)) in xs.iter().enumerate() {
            let mut sum = [0u32; 3];
            for y in y0..y1 {
                let row = &src.data[y * src.stride + x0 * 4..y * src.stride + x1 * 4];
                for p in row.chunks_exact(4) {
                    sum[0] += u32::from(p[2]);
                    sum[1] += u32::from(p[1]);
                    sum[2] += u32::from(p[0]);
                }
            }
            let n = ((y1 - y0) * (x1 - x0)) as u32;
            let o = (dy * dw + dx) * 3;
            out[o] = ((sum[0] + n / 2) / n) as u8;
            out[o + 1] = ((sum[1] + n / 2) / n) as u8;
            out[o + 2] = ((sum[2] + n / 2) / n) as u8;
        }
    }
    true
}

/// NV12 from tight RGB: the Y plane, then the interleaved U and V plane at half size (each from the average of a 2 by 2 block).
/// `w` and `h` are even.
pub fn rgb_to_nv12(rgb: &[u8], w: usize, h: usize, out: &mut Vec<u8>) {
    out.clear();
    out.resize(w * h * 3 / 2, 0);
    let (luma, chroma) = out.split_at_mut(w * h);
    for y in 0..h {
        for x in 0..w {
            let i = (y * w + x) * 3;
            let (r, g, b) = (i32::from(rgb[i]), i32::from(rgb[i + 1]), i32::from(rgb[i + 2]));
            luma[y * w + x] = (((66 * r + 129 * g + 25 * b + 128) >> 8) + 16).clamp(0, 255) as u8;
        }
    }
    for cy in 0..h / 2 {
        for cx in 0..w / 2 {
            let mut sum = [0i32; 3];
            for (dy, dx) in [(0, 0), (0, 1), (1, 0), (1, 1)] {
                let i = ((cy * 2 + dy) * w + cx * 2 + dx) * 3;
                sum[0] += i32::from(rgb[i]);
                sum[1] += i32::from(rgb[i + 1]);
                sum[2] += i32::from(rgb[i + 2]);
            }
            let (r, g, b) = ((sum[0] + 2) / 4, (sum[1] + 2) / 4, (sum[2] + 2) / 4);
            chroma[cy * w + cx * 2] = (((-38 * r - 74 * g + 112 * b + 128) >> 8) + 128).clamp(0, 255) as u8;
            chroma[cy * w + cx * 2 + 1] = (((112 * r - 94 * g - 18 * b + 128) >> 8) + 128).clamp(0, 255) as u8;
        }
    }
}

/// BGRA to NV12 at `dw` by `dh` (even sides). `scratch` holds the RGB in between and is reused from picture to picture.
pub fn bgra_to_nv12(src: &Bgra, dw: u32, dh: u32, scratch: &mut Vec<u8>, out: &mut Vec<u8>) -> bool {
    if !dw.is_multiple_of(2) || !dh.is_multiple_of(2) || !scale_to_rgb(src, dw, dh, scratch) {
        return false;
    }
    rgb_to_nv12(scratch, dw as usize, dh as usize, out);
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    fn solid(w: u32, h: u32, b: u8, g: u8, r: u8) -> Vec<u8> {
        (0..w * h).flat_map(|_| [b, g, r, 255]).collect()
    }

    #[test]
    fn white_and_black_have_the_limited_range_luma() {
        let (mut rgb, mut nv) = (Vec::new(), Vec::new());
        let white = solid(4, 4, 255, 255, 255);
        let img = Bgra { width: 4, height: 4, stride: 16, data: &white };
        assert!(bgra_to_nv12(&img, 4, 4, &mut rgb, &mut nv));
        assert_eq!(nv.len(), 24);
        assert!(nv[..16].iter().all(|y| *y == 235));
        assert!(nv[16..].iter().all(|c| *c == 128));
        let black = solid(4, 4, 0, 0, 0);
        let img = Bgra { width: 4, height: 4, stride: 16, data: &black };
        assert!(bgra_to_nv12(&img, 4, 4, &mut rgb, &mut nv));
        assert!(nv[..16].iter().all(|y| *y == 16));
    }

    #[test]
    fn red_has_a_high_v_and_a_low_u() {
        let (mut rgb, mut nv) = (Vec::new(), Vec::new());
        let red = solid(2, 2, 0, 0, 255);
        let img = Bgra { width: 2, height: 2, stride: 8, data: &red };
        assert!(bgra_to_nv12(&img, 2, 2, &mut rgb, &mut nv));
        assert!(nv[4] < 128 && nv[5] > 200, "u {} v {}", nv[4], nv[5]);
    }

    #[test]
    fn a_smaller_picture_is_the_average_of_what_it_covers() {
        // Left half black, right half white, scaled 4x2 to 2x2: each output pixel covers a uniform block.
        let mut data = Vec::new();
        for _ in 0..2 {
            data.extend_from_slice(&[0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255, 255, 255, 255, 255, 255]);
        }
        let img = Bgra { width: 4, height: 2, stride: 16, data: &data };
        let mut rgb = Vec::new();
        assert!(scale_to_rgb(&img, 2, 2, &mut rgb));
        assert_eq!(rgb, vec![0, 0, 0, 255, 255, 255, 0, 0, 0, 255, 255, 255]);
        // A 4x2 picture to 1x1 averages everything.
        assert!(scale_to_rgb(&img, 1, 1, &mut rgb));
        assert_eq!(rgb, vec![128, 128, 128]);
    }

    #[test]
    fn the_stride_may_be_longer_than_a_row() {
        let mut data = vec![0u8; 12 * 2];
        data[0..4].copy_from_slice(&[10, 20, 30, 255]);
        data[12..16].copy_from_slice(&[40, 50, 60, 255]);
        let img = Bgra { width: 1, height: 2, stride: 12, data: &data };
        let mut rgb = Vec::new();
        assert!(scale_to_rgb(&img, 1, 2, &mut rgb));
        assert_eq!(rgb, vec![30, 20, 10, 60, 50, 40]);
    }

    #[test]
    fn a_short_buffer_is_refused() {
        let data = vec![0u8; 10];
        let img = Bgra { width: 4, height: 4, stride: 16, data: &data };
        let mut rgb = Vec::new();
        assert!(!scale_to_rgb(&img, 4, 4, &mut rgb));
    }
}
