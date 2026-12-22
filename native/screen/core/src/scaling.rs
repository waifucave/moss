//! The size of the picture the helper captures and encodes when the engine asks for less than the display's own pixels
//! (a narrow link: `scale`, a factor from 0.25 to 1, and/or `maxWidth`, in pixels). The aspect ratio is kept, both sides
//! are even and at least 64, and a picture is never made larger than the display's.

pub fn fit(pixel_width: u32, pixel_height: u32, scale: Option<f64>, max_width: Option<u32>) -> (u32, u32) {
    let pw = i64::from(pixel_width);
    let ph = i64::from(pixel_height);
    let mut factor = scale.unwrap_or(1.0).clamp(0.25, 1.0);
    if let Some(m) = max_width {
        if m > 0 && pw > 0 {
            factor = factor.min(f64::from(m) / pw as f64);
        }
    }
    let factor = factor.max(0.0);
    let mut w = ((pw as f64 * factor).floor() as i64) & !1;
    let mut h = ((ph as f64 * factor).floor() as i64) & !1;
    // Not below 64 on a side (an encoder's floor), and never above the display's own even size.
    let max_w = pw & !1;
    let max_h = ph & !1;
    if w < 64 || h < 64 {
        let up = 64.0 / pw.min(ph).max(1) as f64;
        w = ((pw as f64 * up).ceil() as i64) & !1;
        h = ((ph as f64 * up).ceil() as i64) & !1;
    }
    (w.min(max_w) as u32, h.min(max_h) as u32)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_half_scale_picture_keeps_the_aspect_ratio_and_even_sides() {
        assert_eq!(fit(2880, 1800, Some(0.5), None), (1440, 900));
        let odd = fit(1366, 768, Some(0.5), None);
        assert_eq!(odd.0 & 1, 0);
        assert_eq!(odd.1 & 1, 0);
        assert_eq!(odd.0, 682);
    }

    #[test]
    fn no_scale_is_the_displays_own_size_made_even() {
        assert_eq!(fit(1025, 769, None, None), (1024, 768));
    }

    #[test]
    fn a_max_width_lowers_the_scale_and_never_raises_it() {
        assert_eq!(fit(2880, 1800, None, Some(960)), (960, 600));
        assert_eq!(fit(2880, 1800, Some(0.25), Some(4000)).0, 720);
        assert_eq!(fit(1000, 800, None, Some(4000)).0, 1000);
    }

    #[test]
    fn the_scale_is_clamped_to_a_quarter_and_to_one() {
        assert_eq!(fit(2000, 1000, Some(0.01), None).0, 500);
        assert_eq!(fit(2000, 1000, Some(5.0), None).0, 2000);
    }

    #[test]
    fn the_picture_is_never_below_64_on_a_side() {
        let s = fit(200, 100, Some(0.25), None);
        assert!(s.0 >= 64);
        assert!(s.1 >= 64);
        assert!(s.0 <= 200);
    }
}
