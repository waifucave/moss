//! A captured picture (BGRA, four bytes a pixel, as the X server gives it) to the planar I420 an H.264 encoder takes,
//! at the size asked for (each output pixel averages the corners of the source cell it covers).

/// `out` holds Y (dw x dh), then U and V (dw/2 x dh/2 each). `dw` and `dh` must be even and at least 2.
pub fn bgra_to_i420(src: &[u8], sw: usize, sh: usize, stride: usize, dw: usize, dh: usize, out: &mut Vec<u8>) {
    out.clear();
    out.resize(dw * dh * 3 / 2, 0);
    if sw == 0 || sh == 0 || dw < 2 || dh < 2 || stride < sw * 4 || src.len() < stride * (sh - 1) + sw * 4 {
        return;
    }
    let (y_plane, rest) = out.split_at_mut(dw * dh);
    let (u_plane, v_plane) = rest.split_at_mut(dw * dh / 4);
    let cell = |x: usize, y: usize| -> (i32, i32, i32) {
        let x0 = x * sw / dw;
        let x1 = (((x + 1) * sw) / dw).saturating_sub(1).clamp(x0, sw - 1);
        let y0 = y * sh / dh;
        let y1 = (((y + 1) * sh) / dh).saturating_sub(1).clamp(y0, sh - 1);
        let (mut r, mut g, mut b) = (0i32, 0i32, 0i32);
        for (px, py) in [(x0, y0), (x1, y0), (x0, y1), (x1, y1)] {
            let o = py * stride + px * 4;
            b += i32::from(src[o]);
            g += i32::from(src[o + 1]);
            r += i32::from(src[o + 2]);
        }
        (r / 4, g / 4, b / 4)
    };
    for cy in 0..dh / 2 {
        for cx in 0..dw / 2 {
            let (mut sr, mut sg, mut sb) = (0i32, 0i32, 0i32);
            for dy in 0..2 {
                for dx in 0..2 {
                    let (x, y) = (cx * 2 + dx, cy * 2 + dy);
                    let (r, g, b) = cell(x, y);
                    y_plane[y * dw + x] = (((66 * r + 129 * g + 25 * b + 128) >> 8) + 16).clamp(16, 235) as u8;
                    sr += r;
                    sg += g;
                    sb += b;
                }
            }
            let (r, g, b) = (sr / 4, sg / 4, sb / 4);
            u_plane[cy * (dw / 2) + cx] = (((-38 * r - 74 * g + 112 * b + 128) >> 8) + 128).clamp(16, 240) as u8;
            v_plane[cy * (dw / 2) + cx] = (((112 * r - 94 * g - 18 * b + 128) >> 8) + 128).clamp(16, 240) as u8;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn solid(w: usize, h: usize, b: u8, g: u8, r: u8) -> Vec<u8> {
        let mut v = Vec::with_capacity(w * h * 4);
        for _ in 0..w * h {
            v.extend_from_slice(&[b, g, r, 0]);
        }
        v
    }

    #[test]
    fn black_is_luma_16_and_white_is_235() {
        let mut out = Vec::new();
        bgra_to_i420(&solid(8, 8, 0, 0, 0), 8, 8, 32, 8, 8, &mut out);
        assert_eq!(out.len(), 8 * 8 * 3 / 2);
        assert!(out[..64].iter().all(|&y| y == 16));
        assert!(out[64..].iter().all(|&c| c == 128));
        bgra_to_i420(&solid(8, 8, 255, 255, 255), 8, 8, 32, 8, 8, &mut out);
        assert!(out[..64].iter().all(|&y| y == 235));
    }

    #[test]
    fn a_smaller_output_keeps_the_colour() {
        let mut out = Vec::new();
        bgra_to_i420(&solid(64, 64, 153, 102, 51), 64, 64, 256, 32, 32, &mut out);
        assert_eq!(out.len(), 32 * 32 * 3 / 2);
        let y = out[0];
        assert!((85..=100).contains(&y), "luma {y}");
        assert!(out[..32 * 32].iter().all(|&p| p == y));
    }

    #[test]
    fn a_short_source_leaves_a_blank_picture_not_a_panic() {
        let mut out = Vec::new();
        bgra_to_i420(&[0u8; 16], 8, 8, 32, 8, 8, &mut out);
        assert_eq!(out.len(), 96);
        assert!(out.iter().all(|&b| b == 0));
    }
}
