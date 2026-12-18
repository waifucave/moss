// The unsaved-work hold (`app.unsavedHold`, packages/protocol/src/app.ts): an app's main process says how many of its
// panels hold unsaved work, and the update gate counts that as one more busy reason (`unsaved`), so no PLANNED restart
// (an update, the engine's own update, a settings or plugin restart) cuts an edit the person has not saved. A crash is
// out of scope.
//
// Only a COUNT is here: the app keeps the file names and asks its own question, so a name is in no log, no crash report
// and on no other computer.
//
// The hold belongs to the connection that sent it. Each app (MOSS, MOSS Code) holds separately; a closed connection
// drops only its own (`drop`). A hold the app stops renewing lapses after THREE renewals missed (`LAPSE_RENEWALS` x
// `renewEveryMs` without a word), so an app that hangs never blocks an update for ever. Time asleep does not count:
// the engine notices a gap in its own ticks (the clock ran on, the process did not), and from then every hold's silence
// starts again, so a Mac that wakes with unsaved work updates nothing before the app has spoken, or three renewals
// have been missed after the wake.
import type { MossHandler } from "../ipc/moss";
import { UNSAVED_HOLD_MAX } from "@waifucave/moss-protocol";
import type { BusySource } from "./gate";

/** How often the app says it again (the answer to every call). */
export const UNSAVED_RENEW_EVERY_MS = 10_000;
/** A hold lapses after this many renewals missed. */
export const UNSAVED_LAPSE_RENEWALS = 3;

export interface UnsavedHoldsOptions {
  readonly renewEveryMs?: number;
  /** The wall clock (a test's own). It runs on while the Mac sleeps, which is how a wake is told. */
  readonly now?: () => number;
  /** How often the engine looks at its own clock for a gap; a gap over `wakeGapMs` is a sleep. */
  readonly tickMs?: number;
  readonly wakeGapMs?: number;
}

interface Hold {
  held: number;
  /** When the connection last spoke (or when the count last started again after a wake). */
  heardAt: number;
}

export class UnsavedHolds {
  readonly renewEveryMs: number;
  readonly #now: () => number;
  readonly #wakeGapMs: number;
  readonly #tickMs: number;
  readonly #holds = new Map<number, Hold>();
  #lastTick: number;
  #timer: ReturnType<typeof setInterval> | undefined;

  constructor(opts: UnsavedHoldsOptions = {}) {
    this.renewEveryMs = opts.renewEveryMs ?? UNSAVED_RENEW_EVERY_MS;
    this.#now = opts.now ?? Date.now;
    this.#tickMs = opts.tickMs ?? 1_000;
    this.#wakeGapMs = opts.wakeGapMs ?? Math.max(5_000, this.#tickMs * 5);
    this.#lastTick = this.#now();
  }

  /** The app on `connId` says its count (also the renewal, with the same value). 0 ends its hold. */
  report(connId: number, held: number): { renewEveryMs: number } {
    this.#wakeCheck();
    if (held > 0) {
      this.#holds.set(connId, { held, heardAt: this.#now() });
      this.#arm();
    } else {
      this.#holds.delete(connId);
      this.#disarm();
    }
    return { renewEveryMs: this.renewEveryMs };
  }

  /** The connection closed: its hold goes, and no other's. */
  drop(connId: number): void {
    this.#holds.delete(connId);
    this.#disarm();
  }

  /** Panels holding unsaved work, over the connections whose hold is live (not lapsed). */
  count(): number {
    this.#wakeCheck();
    const now = this.#now();
    const lapseAfter = this.renewEveryMs * UNSAVED_LAPSE_RENEWALS;
    let n = 0;
    for (const [connId, h] of this.#holds) {
      if (now - h.heardAt > lapseAfter) {
        this.#holds.delete(connId);
        continue;
      }
      n += h.held;
    }
    this.#disarm();
    return n;
  }

  /** The gate's source. */
  source(): BusySource {
    return { name: "unsaved", count: () => this.count() };
  }

  /** Stops the clock watch (the daemon's stop). */
  dispose(): void {
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
    this.#holds.clear();
  }

  // A gap in the engine's own ticks is a sleep: the count starts again for every hold. Asked on every call as well as on
  // the tick, so a verdict read the instant the Mac wakes (before the tick runs) already sees the wake.
  #wakeCheck(): void {
    const now = this.#now();
    if (now - this.#lastTick > this.#wakeGapMs) for (const h of this.#holds.values()) h.heardAt = now;
    this.#lastTick = now;
  }

  #arm(): void {
    if (this.#timer !== undefined) return;
    this.#timer = setInterval(() => {
      this.#wakeCheck();
      this.count();
    }, this.#tickMs);
    this.#timer.unref?.();
  }

  #disarm(): void {
    if (this.#holds.size === 0 && this.#timer !== undefined) {
      clearInterval(this.#timer);
      this.#timer = undefined;
    }
  }
}

/** `app.unsavedHold`, served on the app's connection (a window's main process; the method is `windowOnly`). */
export function unsavedHoldHandlers(holds: UnsavedHolds): Record<string, MossHandler> {
  return {
    "app.unsavedHold": (conn, p) => {
      const held = (p as { held: number }).held;
      return holds.report(conn.connId, Math.min(held, UNSAVED_HOLD_MAX));
    },
  };
}
