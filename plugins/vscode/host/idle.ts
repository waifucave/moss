// Stops the server 15 minutes after the last panel closed. The panels are counted by leases they keep alive with a beat,
// never by opens and closes (a window can go away without its panel unmounting): a lease not beaten for `leaseMs` is a panel
// that is gone. The clock is the caller's, so a test runs the quarter hour in no time.

export interface IdleClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const realIdleClock: IdleClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => {
    const t = setTimeout(fn, ms);
    (t as { unref?: () => void }).unref?.();
    return t;
  },
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export class IdleStop {
  readonly #o: { clock: IdleClock; idleMs: number; leaseMs: number; stop: () => void | Promise<void> };
  readonly #seen = new Map<string, number>();
  #lastEvent: number;
  #timer: unknown;

  /** Starts the count at once: a host half started again while the engine kept the server running has no panel yet, and the
   *  server stops `idleMs` from now unless one opens. */
  constructor(o: { clock: IdleClock; idleMs: number; leaseMs: number; stop: () => void | Promise<void> }) {
    this.#o = o;
    this.#lastEvent = o.clock.now();
    this.#arm();
  }

  /** A panel is open (its first call, and each beat). */
  touch(lease: string): void {
    const now = this.#o.clock.now();
    this.#seen.set(lease, now);
    this.#lastEvent = now;
    this.#arm();
  }

  /** A panel closed. */
  release(lease: string): void {
    if (!this.#seen.delete(lease)) return;
    this.#lastEvent = this.#o.clock.now();
    this.#arm();
  }

  /** How many panels are open now (leases heard from within `leaseMs`). */
  open(): number {
    const now = this.#o.clock.now();
    let n = 0;
    for (const t of this.#seen.values()) if (now - t < this.#o.leaseMs) n++;
    return n;
  }

  close(): void {
    if (this.#timer !== undefined) this.#o.clock.clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  /** When the server stops if nothing happens: `idleMs` after the last close, or after the last lease would be taken as gone. */
  #deadline(): number {
    let last = this.#lastEvent;
    for (const t of this.#seen.values()) last = Math.max(last, t + this.#o.leaseMs);
    return last + this.#o.idleMs;
  }

  #arm(): void {
    if (this.#timer !== undefined) this.#o.clock.clearTimeout(this.#timer);
    const wait = Math.max(0, this.#deadline() - this.#o.clock.now());
    this.#timer = this.#o.clock.setTimeout(() => {
      this.#timer = undefined;
      if (this.#o.clock.now() < this.#deadline()) return this.#arm();
      this.#seen.clear();
      void Promise.resolve(this.#o.stop()).catch(() => { /* it is already gone */ });
    }, wait);
  }
}
