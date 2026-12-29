//! Several packets handed to the system as one batch (segmentation offload), and what becomes of a connection where a network takes none.
//!
//! A system refuses a batch where the way out can't carry one: Linux does on a VPN of its own (IPsec). The socket then goes back to one packet at a
//! time, but iroh 1.4.1 reads that only when it makes a connection's sender and lets go of what was refused. So on a connection already up every
//! batch was lost, QUIC's own probes among them (it sends two), and it stood still for good when such a VPN came up. Never sending batches would
//! cost a copy on Linux a fifth to a third of its speed and the sender two to three times the processor, so they stay, and this watches what
//! becomes of them.
//!
//! noq asks the congestion controller before every send how much may go as one (`send_quantum`). [`Watched`] stands around the controller and answers:
//! * a batch nothing has answered for longer than a round trip: one packet at a time, so that the probe that follows gets through;
//! * a batch lost whole, and none newer that arrived: one at a time for [`HOLD`], then a batch is tried again; each time in a row that one is lost,
//!   twice as long (up to [`HOLD_MAX`]). One that arrives ends it.
//!
//! Packets lost out of batches that arrive, as on any line, change nothing.

use std::{
    any::Any,
    collections::VecDeque,
    sync::Arc,
    time::{Duration, Instant},
};

use iroh::endpoint::{Controller, ControllerFactory, ControllerMetrics, RttEstimator};

/// One packet at a time for this long after a batch was lost whole.
const HOLD: Duration = Duration::from_secs(30);
const HOLD_MAX: Duration = Duration::from_secs(16 * 60);
/// Over the round trip, before an unanswered batch counts as unanswered: well under QUIC's own probe, which waits 25 ms and more.
const PATIENCE: Duration = Duration::from_millis(5);
/// The same before any round trip was measured.
const PATIENCE_AT_FIRST: Duration = Duration::from_millis(100);
/// The most batches remembered; the oldest go first.
const REMEMBERED: usize = 8192;

#[derive(Clone, Debug)]
struct Batch {
    first: u64,
    last: u64,
    /// Its packets not yet lost.
    left: u32,
    sent: Instant,
}

/// What became of one path's batches.
#[derive(Clone, Debug, Default)]
struct Batches {
    mtu: u64,
    /// The packets of the send being made: the first, the last, how many.
    making: Option<(u64, u64, u32)>,
    /// Those neither arrived nor lost, oldest first: every one newer than the newest that arrived.
    open: VecDeque<Batch>,
    /// When the first batch went out since anything was last answered.
    unanswered: Option<Instant>,
    rtt: Option<Duration>,
    /// One at a time until then.
    single_until: Option<Instant>,
    /// How often in a row a batch was lost whole, and when that was last counted: what was sent before belongs to the same time.
    misses: u32,
    counted: Option<Instant>,
}

impl Batches {
    fn single(&self, now: Instant) -> bool {
        self.single_until.is_some_and(|t| now < t) || self.waits_too_long(now)
    }

    fn waits_too_long(&self, now: Instant) -> bool {
        self.unanswered.is_some_and(|t| now.saturating_duration_since(t) > self.patience())
    }

    fn patience(&self) -> Duration {
        self.rtt.map_or(PATIENCE_AT_FIRST, |r| r + PATIENCE)
    }

    fn hold(&mut self, until: Instant) {
        self.single_until = Some(self.single_until.map_or(until, |t| t.max(until)));
    }

    fn packet(&mut self, pn: u64) {
        let (first, _, n) = self.making.unwrap_or((pn, pn, 0));
        self.making = Some((first, pn, n + 1));
    }

    fn sent(&mut self, now: Instant) {
        let Some((first, last, n)) = self.making.take() else { return };
        if n < 2 {
            return;
        }
        if self.open.len() == REMEMBERED {
            self.open.pop_front();
        }
        self.open.push_back(Batch { first, last, left: n, sent: now });
        self.unanswered.get_or_insert(now);
    }

    fn answered(&mut self, now: Instant, pn: u64, rtt: Duration) {
        if self.waits_too_long(now) {
            // What was lost is known only a little after this answer: no batch until then.
            self.hold(now + 4 * self.patience());
        }
        self.unanswered = None;
        self.rtt = Some(rtt);
        let Some(at) = self.open.iter().take_while(|b| b.first <= pn).position(|b| pn <= b.last) else { return };
        self.open.drain(..=at);
        self.misses = 0;
        self.single_until = None;
    }

    fn lost(&mut self, now: Instant, pn: u64) {
        let at = self.open.partition_point(|b| b.last < pn);
        let Some(b) = self.open.get_mut(at).filter(|b| b.first <= pn) else { return };
        b.left = b.left.saturating_sub(1);
        if b.left > 0 {
            return;
        }
        let sent = b.sent;
        self.open.remove(at);
        if self.counted.is_some_and(|t| sent <= t) {
            return;
        }
        self.counted = Some(now);
        self.hold(now + (HOLD * 2u32.pow(self.misses.min(8))).min(HOLD_MAX));
        self.misses += 1;
    }
}

/// A congestion controller whose batches are watched.
#[derive(Debug)]
pub struct Watched {
    inner: Box<dyn Controller>,
    batches: Batches,
}

impl Controller for Watched {
    fn on_sent(&mut self, now: Instant, bytes: u64, largest_pn: u64) {
        self.batches.sent(now);
        self.inner.on_sent(now, bytes, largest_pn);
    }

    fn on_packet_sent(&mut self, now: Instant, bytes: u16, pn: u64) {
        self.batches.packet(pn);
        self.inner.on_packet_sent(now, bytes, pn);
    }

    fn on_cwnd_limited(&mut self) {
        self.inner.on_cwnd_limited();
    }

    fn on_ack(&mut self, now: Instant, sent: Instant, bytes: u64, pn: u64, app_limited: bool, rtt: &RttEstimator) {
        self.batches.answered(now, pn, rtt.conservative());
        self.inner.on_ack(now, sent, bytes, pn, app_limited, rtt);
    }

    fn on_end_acks(&mut self, now: Instant, in_flight: u64, app_limited: bool, largest_packet_num_acked: Option<u64>) {
        self.inner.on_end_acks(now, in_flight, app_limited, largest_packet_num_acked);
    }

    fn on_congestion_event(&mut self, now: Instant, sent: Instant, is_persistent_congestion: bool, is_ecn: bool, lost_bytes: u64, largest_lost_pn: u64) {
        self.inner.on_congestion_event(now, sent, is_persistent_congestion, is_ecn, lost_bytes, largest_lost_pn);
    }

    fn on_packet_lost(&mut self, lost_bytes: u16, pn: u64, now: Instant) {
        self.batches.lost(now, pn);
        self.inner.on_packet_lost(lost_bytes, pn, now);
    }

    fn on_spurious_congestion_event(&mut self) {
        self.inner.on_spurious_congestion_event();
    }

    fn on_mtu_update(&mut self, new_mtu: u16) {
        self.batches.mtu = new_mtu.into();
        self.inner.on_mtu_update(new_mtu);
    }

    fn on_ack_frequency_update(&mut self, ack_eliciting_threshold: u64, requested_max_ack_delay: Duration) {
        self.inner.on_ack_frequency_update(ack_eliciting_threshold, requested_max_ack_delay);
    }

    fn window(&self) -> u64 {
        self.inner.window()
    }

    fn metrics(&self) -> ControllerMetrics {
        let mut m = self.inner.metrics();
        if self.batches.single(Instant::now()) {
            // Less than two packets' worth: noq sends one.
            m.send_quantum = Some(self.batches.mtu);
        }
        m
    }

    fn clone_box(&self) -> Box<dyn Controller> {
        Box::new(Watched { inner: self.inner.clone_box(), batches: self.batches.clone() })
    }

    fn initial_window(&self) -> u64 {
        self.inner.initial_window()
    }

    /// The controller itself, for whoever asks it for its state.
    fn into_any(self: Box<Self>) -> Box<dyn Any> {
        self.inner.into_any()
    }
}

/// Makes [`Watched`] controllers out of another factory's.
pub struct Watching<F>(pub Arc<F>);

impl<F: ControllerFactory + Send + Sync + 'static> ControllerFactory for Watching<F> {
    fn build(self: Arc<Self>, now: Instant, current_mtu: u16) -> Box<dyn Controller> {
        Box::new(Watched { inner: self.0.clone().build(now, current_mtu), batches: Batches { mtu: current_mtu.into(), ..Batches::default() } })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RTT: Duration = Duration::from_millis(10);
    const MS: Duration = Duration::from_millis(1);

    fn send(b: &mut Batches, now: Instant, pns: std::ops::RangeInclusive<u64>) {
        pns.for_each(|pn| b.packet(pn));
        b.sent(now);
    }
    fn known() -> (Batches, Instant) {
        let (mut b, now) = (Batches::default(), Instant::now());
        send(&mut b, now, 0..=0);
        b.answered(now, 0, RTT);
        (b, now)
    }

    #[test]
    fn a_batch_nothing_answers_is_followed_by_single_packets() {
        let (mut b, now) = known();
        send(&mut b, now, 1..=2);
        assert!(!b.single(now + RTT));
        // Before QUIC's own probe goes out, so that it gets through.
        assert!(b.single(now + RTT + 6 * MS));
        // A single packet nothing answers says nothing about batches.
        let (mut b, now) = known();
        send(&mut b, now, 1..=1);
        assert!(!b.single(now + 100 * RTT));
    }

    #[test]
    fn a_batch_lost_whole_holds_batches_back_and_one_that_arrives_brings_them_back() {
        let (mut b, now) = known();
        send(&mut b, now, 1..=2);
        send(&mut b, now + MS, 3..=4);
        let answer = now + 3 * RTT;
        send(&mut b, answer, 5..=5);
        b.answered(answer + RTT, 5, RTT);
        assert!(b.single(answer + RTT), "none until what was lost is known");
        let mut at = answer + RTT + MS;
        (1..=4).for_each(|pn| b.lost(at, pn));
        // Both batches belong to the same time: one hold.
        for hold in [HOLD, 2 * HOLD, 4 * HOLD] {
            assert!(b.single(at + hold - MS) && !b.single(at + hold), "{hold:?}");
            at += hold;
            send(&mut b, at, 6..=7);
            send(&mut b, at + 3 * RTT, 8..=8);
            b.answered(at + 4 * RTT, 8, RTT);
            at += 5 * RTT;
            b.lost(at, 6);
            b.lost(at, 7);
        }
        // Tried once more, and it arrives.
        at += 8 * HOLD;
        send(&mut b, at, 9..=10);
        b.answered(at + RTT, 9, RTT);
        assert!(!b.single(at + RTT));
        assert_eq!((b.misses, b.open.len()), (0, 0));
    }

    #[test]
    fn the_wait_has_an_end() {
        let (mut b, now) = known();
        let mut at = now;
        for n in 0..40 {
            send(&mut b, at, 2 * n + 1..=2 * n + 2);
            b.unanswered = None;
            b.lost(at + RTT, 2 * n + 1);
            b.lost(at + RTT, 2 * n + 2);
            at += HOLD_MAX + 2 * RTT;
            assert!(!b.single(at));
        }
    }

    #[test]
    fn packets_lost_out_of_batches_that_arrive_change_nothing() {
        let (mut b, now) = known();
        send(&mut b, now, 1..=8);
        send(&mut b, now, 9..=16);
        send(&mut b, now, 17..=24);
        // One batch wholly gone, but a newer one arrived; and a packet of that one is gone too.
        (17..=23).for_each(|pn| b.answered(now + RTT, pn, RTT));
        (1..=16).chain(24..=24).for_each(|pn| b.lost(now + RTT, pn));
        assert!(!b.single(now + RTT));
        assert_eq!(b.open.len(), 0);
    }
}
