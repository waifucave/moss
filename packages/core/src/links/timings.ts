// How soon a silent link reads as offline. The one place the numbers live: the transport's own liveness check
// (`transport.ts`) reads them. The sidecar keeps iroh's own QUIC settings (a probe every 5 s, a path idle after 15 s):
// they are the backstop, and this check, which hears any bytes of the link, fires first. (Setting QUIC's own shorter
// idle on the sidecar was tried and broke pairing on the Linux acceptance run, so it is not done.)
//
// Measured between two real Macs (2026-11): when the other computer's engine EXITS, the caller is told
// `computer_offline` in 0.2 s (the connection is closed on purpose). When the path goes silent with no close (a
// dropped forward, a computer asleep, Wi-Fi lost) it took about 16.3 s: iroh's own path idle timeout is 15 s (probes
// every 5 s), and the transport's backstop was 20 s. Reconnecting after a real drop takes about 0.7 s once the path
// is back, and that doesn't depend on these.
//
// Why 2 s and 6 s:
//  * Silence is measured from ANY bytes heard, not from a probe, so a link carrying a large frame (one is up to
//    16 MiB, `frames.ts`) is never silent while it moves: each chunk resets the clock, and QUIC's acknowledgements
//    of it count at the QUIC layer.
//  * A peer stalled for 2 to 3 s (a GC pause, a loaded machine) misses at most one probe: the worst silence is one
//    probe interval plus the stall, 2 + 3 = 5 s, under the 6 s timeout. The idle timeout is therefore three probe
//    intervals, and the sidecar holds it to at least two whatever it is told.
//  * Detection lands between 6 s and about 7 s (the check runs every half probe interval).
// A longer stall than about 4 s reads as offline and the link dials again, which is the same as a real drop.
//
// Phones and relays: every connection of the transport shares these, a phone's link and one carried by a relay
// included (this transport's check applies to the connection whichever path carries it; the sidecar's QUIC settings
// are untouched, so a relay's own 30 s path idle is only a backstop).

/** How often a quiet link sends a probe (the transport's ping). */
export const LINK_KEEPALIVE_MS = 2_000;

/** How long a link may hear nothing before it is closed and reads offline. */
export const LINK_IDLE_TIMEOUT_MS = 6_000;
