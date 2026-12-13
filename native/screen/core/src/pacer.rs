//! The sender's side of the viewer's acknowledgements, as in the browser stream: at most `window` frames are out and
//! unacknowledged; with the window full, a frame is dropped and so are the deltas after it until a keyframe; a window
//! that stays full for longer than a measured round trip lowers the bitrate, and a calm stretch raises it again,
//! slowly, never past the ceiling. The window is enforced only once the first ack has come, and acks that stop for
//! `ack_timeout_ms` let the stream go on from a keyframe. Time is passed in (milliseconds), so it can be tested.

use crate::events::Stats;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PacerAction {
    /// Whether this frame goes out.
    pub send: bool,
    /// The encoder should make a keyframe next.
    pub request_keyframe: bool,
    /// The bitrate the encoder should now run at, when it changes.
    pub new_kbps: Option<u32>,
}

impl Default for PacerAction {
    fn default() -> Self {
        PacerAction { send: true, request_keyframe: false, new_kbps: None }
    }
}

/// The counters of a running stream that the `stats` event reports beside the pacer's own.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct StreamCounters {
    pub sent: u64,
    pub bytes: u64,
    pub keyframes: u64,
    /// Frames the encoder or the picture maker could not take.
    pub busy: u64,
    /// Pictures the capture delivered.
    pub captured: u64,
    /// Capture callbacks that carried no picture.
    pub skipped_empty: u64,
}

impl StreamCounters {
    /// A frame went out.
    pub fn record_sent(&mut self, bytes: usize, key: bool) {
        self.sent += 1;
        self.bytes += bytes as u64;
        if key {
            self.keyframes += 1;
        }
    }
}

#[derive(Debug)]
pub struct Pacer {
    window: usize,
    min_kbps: u32,
    max_kbps: u32,
    kbps: u32,
    rtt_ms: f64,
    dropped: u64,
    lowered: u64,
    raised: u64,
    pub ack_timeout_ms: f64,
    pub calm_ms: f64,
    pub key_retry_ms: f64,
    unacked: Vec<(i64, f64)>,
    acks_seen: bool,
    need_key: bool,
    last_ack_ms: f64,
    last_lower_ms: f64,
    last_trouble_ms: f64,
    last_raise_ms: f64,
    last_key_ask_ms: f64,
}

impl Pacer {
    /// The usual pacer: a floor of 300 kbps, starting at the ceiling.
    pub fn new(window: i64, max_kbps: u32, now_ms: f64) -> Self {
        Self::with_options(window, max_kbps, 300, None, now_ms)
    }

    pub fn with_options(window: i64, max_kbps: u32, min_kbps: u32, start_kbps: Option<u32>, now_ms: f64) -> Self {
        let min_kbps = min_kbps.min(max_kbps);
        Pacer {
            window: window.clamp(1, 8) as usize,
            min_kbps,
            max_kbps,
            kbps: start_kbps.unwrap_or(max_kbps).clamp(min_kbps, max_kbps),
            rtt_ms: 0.0,
            dropped: 0,
            lowered: 0,
            raised: 0,
            ack_timeout_ms: 5000.0,
            calm_ms: 3000.0,
            key_retry_ms: 1000.0,
            unacked: Vec::new(),
            acks_seen: false,
            need_key: false,
            last_ack_ms: now_ms,
            last_lower_ms: -1e12,
            last_trouble_ms: now_ms,
            last_raise_ms: 0.0,
            last_key_ask_ms: -1e12,
        }
    }

    pub fn window(&self) -> usize {
        self.window
    }
    pub fn min_kbps(&self) -> u32 {
        self.min_kbps
    }
    pub fn max_kbps(&self) -> u32 {
        self.max_kbps
    }
    pub fn kbps(&self) -> u32 {
        self.kbps
    }
    pub fn rtt_ms(&self) -> f64 {
        self.rtt_ms
    }
    pub fn dropped(&self) -> u64 {
        self.dropped
    }
    pub fn lowered(&self) -> u64 {
        self.lowered
    }
    pub fn raised(&self) -> u64 {
        self.raised
    }

    /// A window full for longer than this has waited more than one round trip.
    pub fn slow_ms(&self) -> f64 {
        (self.rtt_ms * 2.0).max(100.0)
    }

    pub fn outstanding(&self) -> usize {
        self.unacked.len()
    }

    /// Whether the viewer's window has room for another frame (always, until its first ack).
    pub fn has_room(&self) -> bool {
        !self.acks_seen || self.unacked.len() < self.window
    }

    pub fn on_frame(&mut self, timestamp_us: i64, key: bool, now_ms: f64) -> PacerAction {
        let mut a = PacerAction::default();
        if self.acks_seen && !self.unacked.is_empty() && now_ms - self.last_ack_ms > self.ack_timeout_ms {
            self.unacked.clear();
            self.need_key = true;
            self.last_ack_ms = now_ms;
            self.last_trouble_ms = now_ms;
            self.ask_key(&mut a, now_ms);
        }
        if self.acks_seen && self.unacked.len() >= self.window {
            self.dropped += 1;
            self.need_key = true;
            self.last_trouble_ms = now_ms;
            if let Some(&(_, sent_ms)) = self.unacked.first() {
                if sent_ms > self.last_lower_ms && now_ms - sent_ms > self.slow_ms() {
                    self.kbps = self.min_kbps.max((f64::from(self.kbps) * 0.7) as u32);
                    self.last_lower_ms = now_ms;
                    self.lowered += 1;
                    a.new_kbps = Some(self.kbps);
                }
            }
            self.ask_key(&mut a, now_ms);
            a.send = false;
        } else if self.need_key && !key {
            self.dropped += 1;
            self.ask_key(&mut a, now_ms);
            a.send = false;
        } else {
            if key {
                self.need_key = false;
            }
            self.unacked.push((timestamp_us, now_ms));
            if !self.need_key && self.kbps < self.max_kbps && now_ms - self.last_trouble_ms > self.calm_ms && now_ms - self.last_raise_ms > 1000.0 {
                let step = 50u64.max(u64::from(self.kbps) * 15 / 100);
                self.kbps = u64::from(self.max_kbps).min(u64::from(self.kbps) + step) as u32;
                self.last_raise_ms = now_ms;
                self.raised += 1;
                a.new_kbps = Some(self.kbps);
            }
        }
        a
    }

    pub fn on_ack(&mut self, timestamp_us: i64, need_keyframe: bool, now_ms: f64) -> PacerAction {
        let mut a = PacerAction { send: false, ..PacerAction::default() };
        self.acks_seen = true;
        self.last_ack_ms = now_ms;
        if let Some(i) = self.unacked.iter().position(|u| u.0 == timestamp_us) {
            let sample = now_ms - self.unacked[i].1;
            self.rtt_ms = if self.rtt_ms == 0.0 { sample } else { self.rtt_ms * 0.8 + sample * 0.2 };
            self.unacked.drain(..=i);
        }
        if need_keyframe {
            self.need_key = true;
            a.request_keyframe = true;
            self.last_key_ask_ms = now_ms;
        } else if self.need_key && self.unacked.is_empty() {
            a.request_keyframe = true;
            self.last_key_ask_ms = now_ms;
        }
        a
    }

    /// A new ceiling from the engine.
    pub fn set_max(&mut self, new_max_kbps: u32) -> PacerAction {
        let mut a = PacerAction { send: false, ..PacerAction::default() };
        self.max_kbps = self.min_kbps.max(new_max_kbps);
        if self.kbps > self.max_kbps {
            self.kbps = self.max_kbps;
            a.new_kbps = Some(self.kbps);
        }
        a
    }

    /// The `stats` event: the pacer's numbers and the stream's counters.
    pub fn stats(&self, counters: &StreamCounters) -> Stats {
        Stats {
            kbps: self.kbps,
            max_kbps: self.max_kbps,
            sent: counters.sent,
            bytes: counters.bytes,
            keyframes: counters.keyframes,
            dropped: self.dropped,
            lowered: self.lowered,
            raised: self.raised,
            rtt_ms: self.rtt_ms,
            outstanding: self.unacked.len() as u32,
            busy: counters.busy,
            captured: counters.captured,
            skipped_empty: counters.skipped_empty,
        }
    }

    fn ask_key(&mut self, a: &mut PacerAction, now_ms: f64) {
        if now_ms - self.last_key_ask_ms >= self.key_retry_ms {
            a.request_keyframe = true;
            self.last_key_ask_ms = now_ms;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nothing_is_dropped_before_the_first_ack() {
        let mut p = Pacer::new(2, 6000, 0.0);
        for i in 0..6 {
            assert!(p.on_frame(i, i == 0, i as f64 * 16.0).send);
        }
        assert_eq!(p.dropped(), 0);
    }

    #[test]
    fn a_full_window_drops_and_asks_for_a_keyframe() {
        let mut p = Pacer::new(2, 6000, 0.0);
        assert!(p.on_frame(1, true, 0.0).send);
        assert!(p.on_frame(2, false, 16.0).send);
        p.on_ack(1, false, 20.0);
        assert!(p.on_frame(3, false, 33.0).send);
        let a = p.on_frame(4, false, 50.0);
        assert!(!a.send);
        assert!(a.request_keyframe);
        assert_eq!(p.dropped(), 1);
    }

    #[test]
    fn deltas_wait_for_a_keyframe_after_a_drop() {
        let mut p = Pacer::new(2, 6000, 0.0);
        p.on_frame(1, true, 0.0);
        p.on_ack(1, false, 5.0);
        p.on_frame(2, false, 10.0);
        p.on_frame(3, false, 20.0);
        assert!(!p.on_frame(4, false, 30.0).send);
        p.on_ack(2, false, 40.0);
        let caught_up = p.on_ack(3, false, 41.0);
        assert!(caught_up.request_keyframe);
        assert!(!p.on_frame(5, false, 50.0).send);
        assert!(p.on_frame(6, true, 60.0).send);
        assert!(p.on_frame(7, false, 70.0).send);
    }

    #[test]
    fn a_window_full_for_more_than_a_round_trip_lowers_the_bitrate_once() {
        let mut p = Pacer::new(2, 6000, 0.0);
        p.on_frame(1, true, 0.0);
        p.on_ack(1, false, 10.0);
        p.on_frame(2, false, 20.0);
        p.on_frame(3, false, 30.0);
        assert_eq!(p.on_frame(4, false, 60.0).new_kbps, None);
        let a = p.on_frame(5, false, 200.0);
        assert_eq!(a.new_kbps, Some(4200));
        assert_eq!(p.on_frame(6, false, 210.0).new_kbps, None);
        assert_eq!(p.lowered(), 1);
    }

    #[test]
    fn the_bitrate_never_goes_below_the_floor() {
        let mut p = Pacer::with_options(1, 1000, 800, None, 0.0);
        p.on_frame(1, true, 0.0);
        p.on_ack(1, false, 10.0);
        p.on_frame(2, false, 20.0);
        let mut t = 200.0;
        for i in 3..40 {
            p.on_frame(i, false, t);
            t += 500.0;
        }
        assert_eq!(p.kbps(), 800);
    }

    #[test]
    fn a_calm_stretch_raises_it_slowly_up_to_the_ceiling() {
        let mut p = Pacer::with_options(2, 6000, 300, Some(3000), 0.0);
        p.on_frame(1, true, 0.0);
        p.on_ack(1, false, 5.0);
        assert_eq!(p.on_frame(2, false, 1000.0).new_kbps, None);
        p.on_ack(2, false, 1001.0);
        assert_eq!(p.on_frame(3, false, 3500.0).new_kbps, Some(3450));
        p.on_ack(3, false, 3501.0);
        assert_eq!(p.on_frame(4, false, 3600.0).new_kbps, None);
        let mut last = p.kbps();
        let mut t = 3600.0;
        for i in 5..200 {
            p.on_ack(i - 1, false, t);
            p.on_frame(i, false, t + 1100.0);
            t += 1200.0;
            assert!(p.kbps() >= last);
            last = p.kbps();
        }
        assert_eq!(p.kbps(), 6000);
    }

    #[test]
    fn acks_that_stop_let_the_stream_go_on_from_a_keyframe() {
        let mut p = Pacer::new(2, 6000, 0.0);
        p.on_frame(1, true, 0.0);
        p.on_ack(1, false, 10.0);
        p.on_frame(2, false, 20.0);
        p.on_frame(3, false, 30.0);
        let a = p.on_frame(4, false, 6000.0);
        assert!(!a.send);
        assert!(a.request_keyframe);
        assert!(p.on_frame(5, true, 6016.0).send);
    }

    #[test]
    fn a_viewer_can_ask_for_a_keyframe() {
        let mut p = Pacer::new(2, 6000, 0.0);
        p.on_frame(1, true, 0.0);
        let a = p.on_ack(1, true, 5.0);
        assert!(a.request_keyframe);
        assert!(!p.on_frame(2, false, 20.0).send);
        assert!(p.on_frame(3, true, 40.0).send);
    }

    #[test]
    fn the_window_is_clamped_and_the_ceiling_can_be_lowered() {
        assert_eq!(Pacer::new(99, 1000, 0.0).window(), 8);
        assert_eq!(Pacer::new(0, 1000, 0.0).window(), 1);
        let mut p = Pacer::new(2, 6000, 0.0);
        assert_eq!(p.set_max(2000).new_kbps, Some(2000));
        assert_eq!(p.kbps(), 2000);
    }

    #[test]
    fn the_pacer_has_room_until_its_window_is_full_of_unacknowledged_pictures() {
        let mut p = Pacer::new(1, 450, 0.0);
        assert!(p.has_room());
        p.on_frame(1, true, 0.0);
        assert!(p.has_room()); // before the first ack nothing is held back
        p.on_ack(1, false, 10.0);
        assert!(p.has_room());
        p.on_frame(2, true, 1000.0);
        assert!(!p.has_room());
        p.on_ack(2, false, 1100.0);
        assert!(p.has_room());
    }

    #[test]
    fn the_stats_event_carries_the_counters() {
        let mut p = Pacer::new(2, 6000, 0.0);
        let mut c = StreamCounters::default();
        let a = p.on_frame(1, true, 0.0);
        assert!(a.send);
        c.record_sent(100, true);
        c.record_sent(50, false);
        c.busy = 3;
        c.captured = 9;
        c.skipped_empty = 4;
        let s = p.stats(&c);
        assert_eq!((s.kbps, s.max_kbps, s.sent, s.bytes, s.keyframes), (6000, 6000, 2, 150, 1));
        assert_eq!((s.dropped, s.lowered, s.raised, s.outstanding), (0, 0, 0, 1));
        assert_eq!((s.busy, s.captured, s.skipped_empty), (3, 9, 4));
    }
}
