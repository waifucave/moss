//! When a stills stream sends its next picture. A picture goes when the screen changed since the last one and at least
//! one interval has passed (`fps`, 0.2 up to a ceiling, 2 a second by default), or when `REFRESH_MS` has passed with
//! nothing sent (so a view that went stale is refreshed). Time is passed in (milliseconds).

use crate::pacer::{Pacer, PacerAction};

pub const MIN_FPS: f64 = 0.2;
/// The ceiling a stills stream has had so far. A helper that has more link to use passes a higher one.
pub const DEFAULT_MAX_FPS: f64 = 2.0;
pub const DEFAULT_FPS: f64 = 1.0;
pub const REFRESH_MS: f64 = 5000.0;
/// How often the helper looks at the plan (a tenth of a second, so a change is not held for long).
pub const TICK_MS: u64 = 100;

/// The pictures a second a stills stream runs at: what was asked (`DEFAULT_FPS` when nothing was) from `MIN_FPS` up to the ceiling.
pub fn clamp_fps(fps: Option<f64>, max_fps: f64) -> f64 {
    let ceiling = if max_fps.is_finite() { max_fps.max(MIN_FPS) } else { DEFAULT_MAX_FPS };
    fps.filter(|f| f.is_finite()).unwrap_or(DEFAULT_FPS).clamp(MIN_FPS, ceiling)
}

#[derive(Debug, Clone, PartialEq)]
pub struct StillsPlan {
    pub interval_ms: f64,
    last_sent_ms: f64,
    changed: bool,
}

impl StillsPlan {
    /// A plan with the usual ceiling of 2 pictures a second.
    pub fn new(fps: Option<f64>, now_ms: f64) -> Self {
        Self::with_ceiling(fps, DEFAULT_MAX_FPS, now_ms)
    }

    /// A plan whose rate is clamped to `MIN_FPS` up to `max_fps`.
    pub fn with_ceiling(fps: Option<f64>, max_fps: f64, now_ms: f64) -> Self {
        StillsPlan {
            interval_ms: 1000.0 / clamp_fps(fps, max_fps),
            last_sent_ms: now_ms - 1e9, // the first picture goes at once
            changed: false,
        }
    }

    /// The screen changed (a picture arrived from the capture).
    pub fn mark_changed(&mut self) {
        self.changed = true;
    }

    /// Send the next picture even if the screen didn't change (a keyframe was asked for).
    pub fn force_next(&mut self) {
        self.changed = true;
        self.last_sent_ms = -1e12;
    }

    /// Whether a picture should go now.
    pub fn due(&self, now_ms: f64) -> bool {
        if now_ms - self.last_sent_ms < self.interval_ms {
            return false;
        }
        self.changed || now_ms - self.last_sent_ms >= REFRESH_MS
    }

    /// The change this picture shows is taken: a change that arrives while it is made still counts for the next one.
    pub fn consume_change(&mut self) {
        self.changed = false;
    }

    /// A picture went. One that did not (the window was full, the encoder failed) is `mark_changed()` again, and the plan stays due.
    pub fn sent(&mut self, now_ms: f64) {
        self.last_sent_ms = now_ms;
    }

    /// One tick of the helper's timer. True when a picture is to be made now (its change is taken); false when nothing is
    /// due, no picture has been captured yet, or the viewer's window is full (the plan stays due and asks again next tick).
    pub fn tick(&mut self, now_ms: f64, have_picture: bool, pacer: &Pacer) -> bool {
        if !have_picture || !self.due(now_ms) || !pacer.has_room() {
            return false;
        }
        self.consume_change();
        true
    }

    /// The picture could not be made (the encoder failed): the change counts again.
    pub fn picture_failed(&mut self) {
        self.mark_changed();
    }

    /// The picture is made: the pacer says whether it goes. A picture that goes is a keyframe by itself; one that is
    /// held back is asked for again. Returns the pacer's answer.
    pub fn picture_ready(&mut self, pacer: &mut Pacer, timestamp_us: i64, now_ms: f64) -> PacerAction {
        let a = pacer.on_frame(timestamp_us, true, now_ms);
        if a.send {
            self.sent(now_ms);
        } else {
            self.mark_changed();
        }
        a
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wire::{StreamCodec, StreamFrame, KIND_CONFIG};

    #[test]
    fn a_picture_goes_at_once_then_at_most_once_per_interval_and_only_when_the_screen_changed() {
        let mut p = StillsPlan::new(Some(1.0), 0.0);
        assert_eq!(p.interval_ms, 1000.0);
        assert!(p.due(0.0)); // the first, before anything changed: the stream's first picture
        p.sent(0.0);
        p.mark_changed();
        assert!(!p.due(500.0));
        assert!(p.due(1000.0));
        p.consume_change();
        p.sent(1000.0);
        assert!(!p.due(2000.0)); // nothing changed
        assert!(!p.due(5999.0));
        assert!(p.due(6000.0)); // a stale view is refreshed after 5 s
    }

    #[test]
    fn a_change_during_a_picture_is_kept_for_the_next() {
        let mut p = StillsPlan::new(Some(2.0), 0.0);
        p.sent(0.0);
        p.mark_changed();
        assert!(p.due(500.0));
        p.consume_change();
        p.mark_changed(); // arrived while the picture was being made
        p.sent(500.0);
        assert!(p.due(1000.0));
    }

    #[test]
    fn a_picture_the_window_held_back_is_asked_for_again() {
        let mut p = StillsPlan::new(Some(1.0), 0.0);
        p.sent(0.0);
        p.mark_changed();
        p.consume_change();
        p.mark_changed(); // held back: marked again, and the time of the last picture stays
        assert!(p.due(1100.0));
        assert!(p.due(1200.0));
    }

    #[test]
    fn the_rate_is_clamped_to_a_fifth_and_two_and_a_keyframe_request_forces_the_picture() {
        assert_eq!(StillsPlan::new(Some(100.0), 0.0).interval_ms, 500.0);
        assert_eq!(StillsPlan::new(Some(0.01), 0.0).interval_ms, 5000.0);
        assert_eq!(StillsPlan::new(None, 0.0).interval_ms, 1000.0);
        let mut p = StillsPlan::new(Some(1.0), 0.0);
        p.sent(100.0);
        assert!(!p.due(600.0));
        p.force_next();
        assert!(p.due(600.0));
    }

    #[test]
    fn the_ceiling_is_a_parameter() {
        assert_eq!(StillsPlan::with_ceiling(Some(100.0), 10.0, 0.0).interval_ms, 100.0);
        assert_eq!(StillsPlan::with_ceiling(Some(4.0), 10.0, 0.0).interval_ms, 250.0);
        assert_eq!(StillsPlan::with_ceiling(Some(100.0), 2.0, 0.0).interval_ms, 500.0);
        assert_eq!(StillsPlan::with_ceiling(Some(0.01), 10.0, 0.0).interval_ms, 5000.0);
        assert_eq!(StillsPlan::with_ceiling(Some(f64::NAN), 10.0, 0.0).interval_ms, 1000.0);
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
    fn the_stills_frame_is_a_jpeg_config_then_a_keyframe_that_is_the_whole_picture() {
        let cfg = StreamFrame::parse(&StreamFrame::config(StreamCodec::Jpeg, 1440, 900, "jpeg")).unwrap();
        assert_eq!(cfg.kind, KIND_CONFIG);
        let v: serde_json::Value = serde_json::from_slice(&cfg.payload).unwrap();
        assert_eq!(v["codec"], "jpeg");
        assert_eq!(v["codecString"], "jpeg");
        let frame = StreamFrame::parse(&StreamFrame::frame(5, true, &[0xff, 0xd8]).unwrap()).unwrap();
        assert!(frame.key);
    }

    #[test]
    fn a_full_window_keeps_the_plan_due_and_it_asks_again_a_tick_later() {
        let mut plan = StillsPlan::new(Some(1.0), 0.0);
        let mut pacer = Pacer::new(1, 450, 0.0);
        // The first picture: made at once, the pacer takes it.
        plan.mark_changed();
        assert!(plan.tick(0.0, true, &pacer));
        assert!(plan.picture_ready(&mut pacer, 1, 0.0).send);
        pacer.on_ack(1, false, 10.0);
        // A second goes after an interval and fills the window.
        plan.mark_changed();
        assert!(!plan.tick(500.0, true, &pacer));
        assert!(plan.tick(1000.0, true, &pacer));
        assert!(plan.picture_ready(&mut pacer, 2, 1000.0).send);
        // A change while the window is full: nothing is made, the plan stays due, and it asks again 100 ms later.
        plan.mark_changed();
        assert!(!plan.tick(2000.0, true, &pacer));
        assert!(!plan.tick(2000.0 + TICK_MS as f64, true, &pacer));
        assert!(plan.due(2100.0));
        pacer.on_ack(2, false, 2150.0);
        assert!(plan.tick(2200.0, true, &pacer));
    }

    #[test]
    fn a_picture_that_could_not_be_made_or_sent_counts_as_a_change_again() {
        let mut plan = StillsPlan::new(Some(1.0), 0.0);
        let pacer = Pacer::new(1, 450, 0.0);
        plan.mark_changed();
        assert!(plan.tick(0.0, true, &pacer));
        plan.picture_failed();
        assert!(plan.due(1000.0));
        // No picture captured yet: nothing to send.
        assert!(!plan.tick(1000.0, false, &pacer));
    }

    #[test]
    fn a_keyframe_request_sends_at_the_next_tick() {
        let mut plan = StillsPlan::new(Some(1.0), 0.0);
        let pacer = Pacer::new(2, 450, 0.0);
        plan.sent(1000.0);
        assert!(!plan.tick(1100.0, true, &pacer));
        plan.force_next();
        assert!(plan.tick(1100.0, true, &pacer));
    }
}
