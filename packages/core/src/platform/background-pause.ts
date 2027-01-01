// How long a program MOSS asks by itself is left alone once it has run out of time again and again: asked at its usual pace it would only hang
// behind the same thing each time.

/** So many time-outs in a row, and it is asked less often. */
export const TIMEOUTS_BEFORE_PAUSE = 3;
/** The longest it is left alone. */
export const TIMEOUT_PAUSE_MAX_MS = 3_600_000;
/** How long after the `n`th time-out in a row: twice its usual pace after the third, then twice that each time. Undefined: at its usual pace. */
export const pauseAfter = (n: number, everyMs: number): number | undefined =>
  (n < TIMEOUTS_BEFORE_PAUSE ? undefined : Math.max(everyMs, Math.min(TIMEOUT_PAUSE_MAX_MS, everyMs * 2 ** (n - TIMEOUTS_BEFORE_PAUSE + 1))));
