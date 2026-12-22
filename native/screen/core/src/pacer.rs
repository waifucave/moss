//! The sender's side of the viewer's acknowledgements, as in the browser stream: at most `window` frames are out and
//! unacknowledged; with the window full, a frame is dropped and so are the deltas after it until a keyframe; a window
//! that stays full for longer than a measured round trip lowers the bitrate, and a calm stretch raises it again,
//! slowly, never past the ceiling. The window is enforced only once the first ack has come, and acks that stop for
//! `ack_timeout_ms` let the stream go on from a keyframe.
//!
//! `gate` is asked before a picture is encoded: with as many out as the link takes, the picture is not encoded at all, the newest
//! one is encoded when an ack makes room, and nothing has to be thrown away or start again from a keyframe. How many may be
//! out (`limit`, from 2 up to the window) grows while pictures are held back and the acks are as quick as they have been. When
//! they come late, the way is let run empty and one picture sent alone: a quick ack then means pictures were queueing, and fewer
//! go out, at the bitrate the link was seen to carry; one that is still late means a longer way, which becomes the measure.
//! Time is passed in (milliseconds), so it can be tested.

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

/// A picture sent and not yet acknowledged. `bulky`: a keyframe, or a picture sent behind one: its ack says nothing of a queue.
#[derive(Debug, Clone, Copy)]
struct Sent {
    ts_us: i64,
    at_ms: f64,
    key: bool,
    bulky: bool,
    bytes: usize,
}

/// The way let run empty after late acks (which took `late`); `alone` is the picture sent on it.
#[derive(Debug, Clone, Copy)]
struct Drain {
    late: f64,
    alone: Option<i64>,
}

/// A picture of at least this many bytes says what the link carries.
const TELLING_BYTES: usize = 3000;
const CARRIED_MS: f64 = 3000.0;

/// The bitrate a stream starts at when its ceiling is higher: it grows from there as the acks allow.
pub const START_KBPS: u32 = 6000;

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
    /// An ack this much later than the quickest is a queue.
    pub queue_ms: f64,
    /// How long the quickest ack stands before a newer one replaces it.
    pub floor_ms: f64,
    limit: usize,
    held: bool,
    late: u32,
    /// The quickest ack now, the quickest since `since`, and when that was.
    floor: Option<(f64, f64, f64)>,
    /// The pictures since a moment (their bytes and number), and the mean bytes of a picture in the second before it.
    used: Option<(f64, usize, usize, Option<f64>)>,
    /// Pictures acknowledged one behind the other: since when, and their bytes.
    run: Option<(f64, usize)>,
    next_bytes: usize,
    drain: Option<Drain>,
    last_drain_ms: f64,
    /// What the link carried lately (when, and the kilobits a second): the time between two acks is what the second picture took,
    /// when it was behind the first.
    carried: Vec<(f64, f64)>,
    unacked: Vec<Sent>,
    acks_seen: bool,
    need_key: bool,
    last_ack_ms: f64,
    last_lower_ms: f64,
    last_trouble_ms: f64,
    last_raise_ms: f64,
    last_key_ask_ms: f64,
}

impl Pacer {
    /// The usual pacer: a floor of 300 kbps, starting at `START_KBPS` or at a lower ceiling.
    pub fn new(window: i64, max_kbps: u32, now_ms: f64) -> Self {
        Self::with_options(window, max_kbps, 300, Some(START_KBPS), now_ms)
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
            queue_ms: 50.0,
            floor_ms: 10_000.0,
            limit: window.clamp(1, 2) as usize,
            held: false,
            late: 0,
            floor: None,
            used: None,
            run: None,
            next_bytes: 0,
            drain: None,
            last_drain_ms: -1e12,
            carried: Vec::new(),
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

    /// How many pictures may be out now.
    pub fn limit(&self) -> usize {
        self.limit
    }

    /// Whether a picture may be encoded now (`send`), with `in_encoder` still on their way out of the encoder. A picture held
    /// back is offered again after the next ack.
    pub fn gate(&mut self, in_encoder: usize, now_ms: f64) -> PacerAction {
        let mut a = PacerAction::default();
        if !self.unacked.is_empty() && now_ms - self.last_ack_ms > self.ack_timeout_ms {
            self.unacked.clear();
            self.drain = None;
            self.need_key = true;
            self.last_ack_ms = now_ms;
            self.last_trouble_ms = now_ms;
            self.last_key_ask_ms = now_ms;
            a.request_keyframe = true;
            return a;
        }
        // Before the first ack the whole window may go out: the viewer is still opening. On a way let run empty, one.
        let most = if self.drain.is_some() {
            1
        } else if self.acks_seen {
            self.limit
        } else {
            self.window
        };
        if self.unacked.len() + in_encoder < most {
            return a;
        }
        self.held = true;
        a.send = false;
        // Nothing has come back for long: the link may be gone or down to little.
        if let Some(&o) = self.unacked.first() {
            if self.acks_seen && self.in_use() && !o.bulky && o.at_ms > self.last_lower_ms && now_ms - o.at_ms > (self.rtt_ms * 4.0).max(500.0) {
                self.lower(&mut a, f64::from(self.kbps) * 0.7, now_ms);
            }
        }
        a
    }

    fn lower(&mut self, a: &mut PacerAction, target: f64, now_ms: f64) {
        self.kbps = self.min_kbps.max(self.kbps.min(target as u32));
        self.last_lower_ms = now_ms;
        self.last_trouble_ms = now_ms;
        self.lowered += 1;
        a.new_kbps = Some(self.kbps);
    }

    /// The bytes of a picture about to go out: a bitrate that is not being used is not raised.
    pub fn on_bytes(&mut self, bytes: usize, now_ms: f64) {
        self.next_bytes = bytes;
        self.used = Some(match self.used {
            None => (now_ms, bytes, 1, None),
            Some((since, sum, n, _)) if now_ms - since >= 1000.0 => (now_ms, bytes, 1, Some(sum as f64 / n as f64)),
            Some((since, sum, n, mean)) => (since, sum + bytes, n + 1, mean),
        });
    }

    /// Whether the pictures are as big as the bitrate lets them be, half of it at 60 a second or more (always, when their bytes are
    /// not told): smaller ones are not made better by a higher bitrate, nor quicker by a lower one.
    fn in_use(&self) -> bool {
        self.used.is_none_or(|(_, _, _, mean)| mean.unwrap_or(0.0) * 8.0 * 60.0 / 1000.0 * 2.0 >= f64::from(self.kbps))
    }

    /// The limit and the bitrate after an ack that took `sample`.
    fn follow(&mut self, a: &mut PacerAction, sample: f64, of: Sent, now_ms: f64) {
        let held = std::mem::take(&mut self.held);
        if let Some(d) = self.drain {
            if d.alone != Some(of.ts_us) {
                return;
            }
            self.drain = None;
            if sample > d.late * 0.7 {
                // Alone and still late: the way is longer.
                self.floor = Some((sample, sample, now_ms));
                return;
            }
            self.limit = (self.limit / 2).max(self.window.min(2));
            self.last_trouble_ms = now_ms;
            if self.in_use() {
                let link = self.carried.iter().map(|c| c.1).reduce(f64::max);
                if let Some(target) = link.map(|l| l * 0.85).filter(|t| *t < f64::from(self.kbps)) {
                    self.lower(a, target, now_ms);
                }
            }
            return;
        }
        if of.bulky {
            return;
        }
        let (mut quick, mut next, mut since) = self.floor.unwrap_or((sample, sample, now_ms));
        if now_ms - since > self.floor_ms {
            (quick, next, since) = (next, sample, now_ms);
        }
        quick = quick.min(sample);
        next = next.min(sample);
        self.floor = Some((quick, next, since));
        if sample - quick > self.queue_ms.max(quick / 2.0) {
            self.late += 1;
            // One late ack is a hiccup, two in a row are more; one alone on the way with none waiting behind it is late by itself.
            if self.late > 1 && (held || self.unacked.len() > 1) && now_ms - self.last_drain_ms > 1000.0 {
                self.late = 0;
                self.last_drain_ms = now_ms;
                self.drain = Some(Drain { late: sample, alone: None });
            }
            return;
        }
        self.late = 0;
        if held {
            // As many as the way there and back holds at 60 a second, and one or two for the ends: more would only wait in a row.
            self.limit = self.window.min(self.limit + 1).min(2 + (quick / 16.7) as usize);
        }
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
            if let Some(&Sent { at_ms: sent_ms, .. }) = self.unacked.first() {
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
            if let Some(d) = self.drain.as_mut().filter(|d| d.alone.is_none() && self.unacked.is_empty()) {
                d.alone = Some(timestamp_us);
            }
            let bulky = key || self.unacked.iter().any(|u| u.key);
            self.unacked.push(Sent { ts_us: timestamp_us, at_ms: now_ms, key, bulky, bytes: self.next_bytes });
            if !self.need_key && self.kbps < self.max_kbps && self.in_use() && now_ms - self.last_trouble_ms > self.calm_ms && now_ms - self.last_raise_ms > 1000.0 {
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
        let before = self.last_ack_ms;
        self.last_ack_ms = now_ms;
        if let Some(i) = self.unacked.iter().position(|u| u.ts_us == timestamp_us) {
            let of = self.unacked[i];
            let sample = now_ms - of.at_ms;
            self.rtt_ms = if self.rtt_ms == 0.0 { sample } else { self.rtt_ms * 0.8 + sample * 0.2 };
            let bytes: usize = self.unacked[..=i].iter().map(|u| u.bytes).sum();
            self.carried.retain(|c| now_ms - c.0 <= CARRIED_MS);
            self.run = if before >= self.unacked[0].at_ms {
                let (since, sum) = self.run.unwrap_or((before, 0));
                Some((since, sum + bytes))
            } else {
                None
            };
            if let Some((since, sum)) = self.run.filter(|r| r.1 >= TELLING_BYTES && now_ms > r.0) {
                self.carried.push((now_ms, sum as f64 * 8.0 / (now_ms - since)));
                self.run = None;
            }
            self.follow(&mut a, sample, of, now_ms);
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

    #[test]
    fn a_picture_is_held_before_it_is_encoded_and_nothing_is_thrown_away() {
        let mut p = Pacer::new(8, 6000, 0.0);
        assert!(p.gate(0, 0.0).send);
        p.on_frame(1, true, 0.0);
        p.on_ack(1, false, 10.0);
        assert!(p.gate(0, 16.0).send);
        p.on_frame(2, false, 16.0);
        assert!(p.gate(0, 20.0).send);
        assert!(!p.gate(1, 20.0).send);
        p.on_frame(3, false, 32.0);
        assert!(!p.gate(0, 33.0).send);
        p.on_ack(2, false, 34.0);
        assert!(p.gate(0, 34.0).send);
        assert!(p.on_frame(4, false, 34.0).send);
        assert_eq!(p.dropped(), 0);
    }

    #[test]
    fn more_go_out_at_once_while_the_acks_stay_quick() {
        let mut p = Pacer::new(8, 6000, 0.0);
        p.on_frame(0, true, 0.0);
        p.on_ack(0, false, 100.0);
        let mut out: std::collections::VecDeque<(i64, f64)> = Default::default();
        let (mut t, mut ts) = (100.0, 1);
        let mut run = |p: &mut Pacer, until: f64, round: f64| {
            while t < until {
                while out.front().is_some_and(|f| t - f.1 >= round) {
                    p.on_ack(out.pop_front().unwrap().0, false, t);
                }
                if p.gate(0, t).send {
                    p.on_frame(ts, false, t);
                    out.push_back((ts, t));
                    ts += 1;
                }
                t += 16.0;
            }
        };
        run(&mut p, 2000.0, 100.0);
        assert!(p.limit() >= 6);
        assert_eq!(p.lowered(), 0);
        assert_eq!(p.dropped(), 0);
    }

    #[test]
    fn a_keyframes_slow_ack_is_no_queue() {
        let mut p = Pacer::new(8, 6000, 0.0);
        p.on_frame(1, true, 0.0);
        p.on_ack(1, false, 10.0);
        p.on_frame(2, false, 20.0);
        p.on_ack(2, false, 30.0);
        p.on_frame(3, true, 40.0);
        p.on_frame(4, false, 56.0);
        p.on_ack(3, false, 240.0);
        p.on_ack(4, false, 245.0);
        assert_eq!(p.lowered(), 0);
    }

    #[test]
    fn a_held_picture_goes_on_from_a_keyframe_when_the_acks_stop() {
        let mut p = Pacer::new(2, 6000, 0.0);
        p.on_frame(1, true, 0.0);
        p.on_ack(1, false, 10.0);
        p.on_frame(2, false, 20.0);
        p.on_frame(3, false, 30.0);
        assert!(!p.gate(0, 1000.0).send);
        let a = p.gate(0, 6000.0);
        assert!(a.send && a.request_keyframe);
        assert!(p.on_frame(4, true, 6001.0).send);
    }

    #[test]
    fn a_bitrate_that_is_not_used_is_not_raised() {
        let mut p = Pacer::with_options(2, 6000, 300, Some(3000), 0.0);
        let mut t = 0.0;
        for i in 0..200 {
            p.on_bytes(if i < 100 { 1000 } else { 30_000 }, t);
            p.on_frame(i, i == 0, t);
            p.on_ack(i, false, t + 5.0);
            t += 100.0;
            if i == 99 {
                assert_eq!(p.kbps(), 3000);
            }
        }
        assert!(p.kbps() > 3000);
    }

    /// A stream at 60 pictures a second over a link of `link_kbps` and `way_ms` there and back, for `seconds`: the pictures sent and the
    /// slowest ack after the first 3 s.
    fn over_a_link(p: &mut Pacer, link_kbps: f64, way_ms: f64, seconds: f64, start: f64, first: i64) -> (usize, f64) {
        let mut out: std::collections::VecDeque<(i64, f64, f64)> = Default::default();
        let (mut free, mut t, mut ts, mut sent, mut worst) = (start, start, first, 0, 0.0f64);
        while t < start + seconds * 1000.0 {
            while let Some(&(id, at, back)) = out.front().filter(|f| f.2 <= t) {
                p.on_ack(id, false, back);
                if t > start + 3000.0 {
                    worst = worst.max(back - at);
                }
                out.pop_front();
            }
            if p.gate(0, t).send {
                let bytes = p.kbps() as usize * 1000 / 8 / 60;
                p.on_bytes(bytes, t);
                if p.on_frame(ts, ts == 0, t).send {
                    free = free.max(t) + bytes as f64 * 8.0 / link_kbps;
                    out.push_back((ts, t, free + way_ms));
                    sent += 1;
                }
                ts += 1;
            }
            t += 1000.0 / 60.0;
        }
        (sent, worst)
    }

    #[test]
    fn the_bitrate_follows_what_the_link_carries() {
        let mut p = Pacer::new(8, 20_000, 0.0);
        let (sent, worst) = over_a_link(&mut p, 1500.0, 60.0, 20.0, 0.0, 0);
        assert!((600..2200).contains(&p.kbps()), "{}", p.kbps());
        assert!(sent > 400 && worst < 400.0, "{sent} {worst}");
        assert_eq!(p.dropped(), 0);
    }

    #[test]
    fn a_far_viewer_on_a_wide_link_keeps_the_bitrate() {
        let mut p = Pacer::new(8, 6000, 0.0);
        over_a_link(&mut p, 100_000.0, 5.0, 5.0, 0.0, 0);
        assert_eq!(p.kbps(), 6000);
        // The same stream, now a quarter of a second away.
        let (sent, _) = over_a_link(&mut p, 100_000.0, 250.0, 10.0, 5000.0, 10_000);
        assert_eq!(p.kbps(), 6000);
        assert!(p.limit() > 6 && sent > 150, "{} {sent}", p.limit());
    }
}
