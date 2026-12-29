// Local waits for a response, never a lease, permission or calendar deadline.
// On some systems the monotonic clock stops in sleep, on others it keeps going.
// Compare both clocks at each scheduled check. If the check itself was delayed,
// the event loop hasn't had a chance to deliver a reply yet.
import type { Clock } from "../contracts/clock";
import { SystemClock } from "./system-clock";

export type WaitClock = Pick<Clock, "now" | "monotonic" | "setTimeout" | "clearTimeout">;
const system = new SystemClock();
const LATE_MS = 1_500;
const SLICE_MS = 5_000;

export function sample(clock: WaitClock = system) {
  return { wall: clock.now(), mono: clock.monotonic() };
}

export function paused(before: ReturnType<typeof sample>, after: ReturnType<typeof sample>, expectedMs: number): boolean {
  const elapsed = after.mono - before.mono;
  return elapsed > expectedMs + LATE_MS || after.wall - before.wall > elapsed + LATE_MS;
}

/** Charge on-time slices to this call. Repeat only a delayed slice after a pause.
 *  A pause shorter than the wait is seen only with slices shorter than it (`sliceMs`).
 *  No permanent polling timer, and cancellation removes the currently armed slice. */
export function afterRunning(ms: number, fn: () => void, clock: WaitClock = system, sliceMs = SLICE_MS): () => void {
  let left = Math.max(0, ms);
  let last = sample(clock);
  let step = Math.min(left, sliceMs);
  const tick = () => {
    const now = sample(clock);
    if (!paused(last, now, step)) left -= Math.max(step, now.mono - last.mono);
    if (!(left > 0)) { fn(); return; }
    last = now;
    step = Math.min(left, sliceMs);
    timer = clock.setTimeout(tick, step);
  };
  let timer = clock.setTimeout(tick, step);
  return () => clock.clearTimeout(timer);
}
