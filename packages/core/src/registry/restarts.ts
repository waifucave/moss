// What the engine does when a program it supervises ends without being asked: start it again after a delay that grows,
// and give up after too many such ends inside a window. Shared by a plugin's helper (`plugin-helper.ts`) and a plugin's
// servers (`plugin-host/api/outside-servers.ts`); each keeps its own timers, its own pid checks and its own log lines,
// and asks this only what to do next.
//
// The rule: each end nobody asked for is counted with its time; when `crashLimit` of them fall inside `crashWindowMs`
// the engine gives up. Otherwise the next start waits `delaysMs[n]`, n being the ends in a row so far (the last delay
// repeats). A run that lasted the whole window starts the delays over.

export interface RestartRules {
  /** The delays before each restart in a row; the last repeats. */
  delaysMs: readonly number[];
  /** Ends nobody asked for, inside the window, after which the engine gives up. */
  crashLimit: number;
  crashWindowMs: number;
}

/** What to do after an end nobody asked for: start again after `delayMs`, or give up (`ends` inside the window). */
export type RestartDecision = { giveUp: false; delayMs: number } | { giveUp: true; ends: number };

/** One supervised program's restart count. */
export class RestartTracker {
  /** When each end inside the window happened. */
  #ends: number[] = [];
  /** Ends in a row (a run that lasted the window resets it). */
  #streak = 0;
  #startedAt: number | undefined;
  #gaveUp = false;

  /** Whether the engine gave up on it (until `reset`). */
  get gaveUp(): boolean {
    return this.#gaveUp;
  }

  /** A run began at `now`. */
  started(now: number): void {
    this.#startedAt = now;
  }

  /** It ended, or never started, without being asked, at `now`: what to do next. */
  ended(now: number, rules: RestartRules): RestartDecision {
    const window = rules.crashWindowMs;
    if (this.#startedAt !== undefined && now - this.#startedAt >= window) this.#streak = 0;
    this.#startedAt = undefined;
    this.#ends = [...this.#ends.filter((t) => now - t < window), now];
    if (this.#ends.length >= rules.crashLimit) {
      this.#gaveUp = true;
      return { giveUp: true, ends: this.#ends.length };
    }
    const delayMs = rules.delaysMs[Math.min(this.#streak, rules.delaysMs.length - 1)] ?? 1_000;
    this.#streak++;
    return { giveUp: false, delayMs };
  }

  /** Counted afresh: a stop that was asked for, or a new start after giving up. */
  reset(): void {
    this.#ends = [];
    this.#streak = 0;
    this.#startedAt = undefined;
    this.#gaveUp = false;
  }
}
