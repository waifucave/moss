//! A screen that stands still gives no more pictures, and the last one may have been encoded for a narrow link while everything
//! moved: a page of text at 600 kbit/s is unreadable in its first picture. So the last picture is encoded again until it is
//! sharp, whenever nothing else is on its way: at a higher bitrate for that while, and within what the bitrate allows on
//! average. The macOS helper has the same rule (`Refiner.swift`). Time is passed in.

/// The screen has stood still this long.
pub const STILL_MS: f64 = 200.0;
/// The bitrate the encoder gets meanwhile.
pub const REFINE_KBPS: u32 = 4000;
/// The bytes that make a picture sharp, for each of its pixels.
const BYTES_A_PIXEL: f64 = 0.25;
/// Pictures in a row this small say nothing more is to be gained.
const NOTHING_BYTES: usize = 400;
const NOTHING_RUN: u32 = 20;
/// The time between two tries.
const GAP_MS: f64 = 50.0;

#[derive(Debug, Clone)]
pub struct Refiner {
    pixels: f64,
    picture_ms: Option<f64>,
    tried_ms: f64,
    left: f64,
    small: u32,
    credit: f64,
    credit_ms: Option<f64>,
    on: bool,
}

impl Refiner {
    pub fn new(width: u32, height: u32) -> Self {
        Refiner { pixels: f64::from(width) * f64::from(height), picture_ms: None, tried_ms: 0.0, left: 0.0, small: 0, credit: 0.0, credit_ms: None, on: false }
    }

    /// The screen changed. True when the encoder must have its own bitrate back.
    pub fn on_picture(&mut self, now_ms: f64) -> bool {
        self.picture_ms = Some(now_ms);
        self.left = self.pixels * BYTES_A_PIXEL;
        self.small = 0;
        std::mem::take(&mut self.on)
    }

    /// An encoded picture went out, at a stream that may take `kbps` on average.
    pub fn on_sent(&mut self, bytes: usize, kbps: u32, now_ms: f64) {
        self.fill(kbps, now_ms);
        self.credit -= bytes as f64;
        self.left -= bytes as f64;
        self.small = if bytes < NOTHING_BYTES { self.small + 1 } else { 0 };
    }

    fn done(&self) -> bool {
        self.left <= 0.0 || self.small >= NOTHING_RUN
    }

    /// Whether the last picture is to be encoded again now (`idle`: nothing is on its way to the viewer), and the bitrate the encoder
    /// is to have from now on, when that changes. `kbps` is the stream's own.
    pub fn tick(&mut self, idle: bool, kbps: u32, now_ms: f64) -> (bool, Option<u32>) {
        self.fill(kbps, now_ms);
        if self.on && self.done() {
            self.on = false;
            return (false, Some(kbps));
        }
        let still = self.picture_ms.is_some_and(|t| now_ms - t >= STILL_MS);
        if !idle || !still || self.done() || self.credit <= 0.0 || now_ms - self.tried_ms < GAP_MS {
            return (false, None);
        }
        self.tried_ms = now_ms;
        let begins = !std::mem::replace(&mut self.on, true);
        (true, (begins && kbps < REFINE_KBPS).then_some(REFINE_KBPS))
    }

    fn fill(&mut self, kbps: u32, now_ms: f64) {
        let second = f64::from(kbps) * 1000.0 / 8.0;
        self.credit = match self.credit_ms {
            None => second,
            Some(t) => (self.credit + (now_ms - t).max(0.0) / 1000.0 * second).min(second * 2.0),
        };
        self.credit_ms = Some(now_ms);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Ten seconds of a still screen after one picture, each encoded picture of `bytes`: how many were made again, their bytes, and
    /// when the last was.
    fn still(bytes: usize, kbps: u32) -> (u32, usize, f64) {
        let mut r = Refiner::new(1280, 800);
        let (mut made, mut sum, mut last) = (0, 0, 0.0);
        r.on_picture(1000.0);
        r.on_sent(bytes, kbps, 1000.0);
        let mut t = 1000.0;
        while t < 11_000.0 {
            t += 5.0;
            if r.tick(true, kbps, t).0 {
                (made, sum, last) = (made + 1, sum + bytes, t);
                r.on_sent(bytes, kbps, t);
            }
        }
        (made, sum, last)
    }

    #[test]
    fn a_still_page_is_made_sharp_within_the_bitrate_and_then_costs_nothing() {
        let (_, sum, last) = still(30_000, 600);
        assert!((200_000..300_000).contains(&sum), "{sum}");
        assert!(last < 5500.0 && sum as f64 * 8.0 / (last - 1000.0) < 900.0, "{last}");
    }

    #[test]
    fn a_picture_that_is_sharp_already_stops_at_once() {
        assert_eq!(still(60, 20_000).0, NOTHING_RUN - 1);
    }

    #[test]
    fn a_moving_screen_is_left_alone_and_a_change_gives_the_encoder_its_bitrate_back() {
        let mut r = Refiner::new(1000, 1000);
        let mut t = 1000.0;
        for _ in 0..100 {
            t += 100.0;
            assert!(!r.on_picture(t));
            r.on_sent(5000, 600, t);
            assert_eq!(r.tick(true, 600, t + 50.0), (false, None));
        }
        assert_eq!(r.tick(false, 600, t + 250.0), (false, None));
        assert_eq!(r.tick(true, 600, t + 250.0), (true, Some(REFINE_KBPS)));
        assert!(r.on_picture(t + 300.0));
    }
}
