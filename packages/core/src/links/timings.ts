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
// Why 2 s and 10 s:
//  * Silence is measured from ANY bytes of the peer ENGINE, not from a probe, so a link carrying a large frame (one is up to
//    16 MiB, `frames.ts`) is never silent while it moves: each chunk resets the clock. QUIC's own acknowledgements count only
//    for iroh's idle timer, not for this check, which hears the peer engine's bytes alone. So the bound also catches a
//    stalled peer ENGINE (its loop blocked, its process stopped) while the path itself is healthy, by design.
//  * A peer stalled for a few seconds (a GC pause, a loaded machine) misses probes: the worst silence is one probe interval
//    plus the stall. With 10 s a stall of about 8 s is survived (2 s probe + 8 s stall); with 6 s one of more than about
//    4 s failed a bot's call that would have succeeded. The idle timeout is five probe intervals.
//  * Detection lands between 10 s and about 11 s (the check runs every half probe interval), against 16 s today.
//  * This engine's own stall does not read as the peer's silence: a check that runs more than one probe interval late
//    makes no decision (`Session.tick`), so the bytes that arrived meanwhile are read first.
// A longer stall than about 8 s reads as offline and the link dials again, which is the same as a real drop; a call that
// was in flight then is told the link was lost, never that the computer was offline (it may have run).
//
// Phones, browsers and relays keep the LEGACY pair below, exactly as before: only a direct link between two computers
// takes the short one (`Session.liveness` in transport.ts decides, at each check, from the peer's kind and the path).

/** How often a quiet link between two computers on a direct path sends a probe (the transport's ping). */
export const LINK_KEEPALIVE_MS = 2_000;

/** How long such a link may hear nothing before it is closed and reads offline. */
export const LINK_IDLE_TIMEOUT_MS = 10_000;

/** The pair every other link keeps, exactly as before: a phone's, a browser's, and any link a relay carries. A phone on a
 *  mobile network stalls for more than 4 s as a matter of course, and a relay adds delay by nature; neither has been
 *  measured against the short pair, so neither gets it. */
export const LEGACY_KEEPALIVE_MS = 5_000;
export const LEGACY_IDLE_TIMEOUT_MS = 20_000;

/** How soon a lost link to a paired computer is dialled again (`PeerLink`'s redial timer). The full dial (the directory's lookup, then the plan with
 *  the relay) follows `REDIAL_LADDER_MS`: the early steps are seconds, so a device that is merely routes-changed or briefly asleep is back within
 *  seconds, and then the wait keeps growing — 30 s, 1 min, 2 min, 4 min — to a 5-minute ceiling. Before the growth, an installed engine dialled an
 *  unreachable phone about every 27 s for hours (663 failed dials over 17 951.6 s in one log): each full dial is a directory lookup and a relay
 *  attempt, paid by an otherwise idle engine. The ceiling bounds that cost while a device that comes back is still found promptly: its own inbound
 *  dial, this computer's network change or wake, and a person's own action (`dialNow`, or a request that dials) all reset the ladder and dial at
 *  once (PeerLink's `adopt` and `redialNow`). Besides the full dial, for ten minutes after the computer went away, and again for ten minutes after
 *  this computer's own wake or a network change, a cheap knock on the addresses this computer kept for it (`<home>/devices/addresses.json`: no
 *  directory, no relay) goes every 5 s. After the window there are no knocks. This only says how long to wait; timers only, nothing synchronous. */
export const FAST_REDIAL_WINDOW_MS = 10 * 60_000;
export const FAST_REDIAL_STEP_MS = 5_000;
export const REDIAL_LADDER_MS: readonly number[] = [0, 250, 1_000, 2_000, 5_000, 10_000, 30_000, 60_000, 120_000, 240_000, 300_000];

/** How long until the timer fires next: the full dial's remaining wait, or the knock step if that is shorter and knocks are on inside their window. */
export function nextRedialWaitMs(fullDueInMs: number, o: { knocking: boolean; sinceWindowMs?: number; windowMs?: number; stepMs?: number }): number {
  const due = Math.max(0, fullDueInMs);
  const inside = (o.sinceWindowMs ?? Number.POSITIVE_INFINITY) < (o.windowMs ?? FAST_REDIAL_WINDOW_MS);
  return o.knocking && inside ? Math.min(due, o.stepMs ?? FAST_REDIAL_STEP_MS) : due;
}

/** The wait before the next dial or knock after `attempt` full dials, with nothing in between (the rule as one number, for the rows). */
export function redialDelayMs(attempt: number, o: { ladder?: readonly number[]; knocking?: boolean; sinceWindowMs?: number; windowMs?: number; stepMs?: number } = {}): number {
  const ladder = o.ladder ?? REDIAL_LADDER_MS;
  return nextRedialWaitMs(ladder[Math.min(attempt, ladder.length - 1)] ?? 30_000, { knocking: o.knocking === true, ...(o.sinceWindowMs === undefined ? {} : { sinceWindowMs: o.sinceWindowMs }), ...(o.windowMs === undefined ? {} : { windowMs: o.windowMs }), ...(o.stepMs === undefined ? {} : { stepMs: o.stepMs }) });
}
