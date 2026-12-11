// The start's timing lines (where an app's start-up seconds go): one line per step, with its milliseconds, in the app's log file.
// Only fixed step words and numbers, never a path or a command's output, so the file log keeps each line as it is (each app's
// file-log.ts classes them). Each step is said at most `MAX_PER_STEP` times in a run, so an engine that stays down for an hour (a
// start asked every few seconds) adds a handful of lines, not thousands.
//
//   start-time: <step> at <ms> ms                    a moment, counted from the app's process start
//   start-time: <step> took <ms> ms (done at <ms> ms)  a step's own duration, and when it ended
import type { DaemonLauncher } from "./engine-launch";

export const MAX_PER_STEP = 3;

/** When this process started (Electron's `process.getCreationTime()`), else the time origin of its clock. */
export function processStartMs(): number {
  const created = (process as unknown as { getCreationTime?: () => number | null }).getCreationTime?.();
  return typeof created === "number" && Number.isFinite(created) ? created : performance.timeOrigin;
}

export class StartClock {
  private readonly said = new Map<string, number>();

  constructor(private readonly log: (line: string) => void, private readonly origin: number = processStartMs(), private readonly now: () => number = Date.now) {}

  /** Milliseconds since the process started. */
  sinceStart(): number {
    return Math.max(0, Math.round(this.now() - this.origin));
  }

  private allowed(step: string): boolean {
    const n = this.said.get(step) ?? 0;
    if (n >= MAX_PER_STEP) return false;
    this.said.set(step, n + 1);
    return true;
  }

  /** A moment of the start: `start-time: <step> at <ms> ms`. */
  at(step: string): void {
    if (this.allowed(step)) this.log(`start-time: ${step} at ${this.sinceStart()} ms`);
  }

  /** A step already timed by the caller (a synchronous one): `start-time: <step> took <ms> ms (done at <ms> ms)`. */
  took(step: string, ms: number): void {
    if (this.allowed(step)) this.log(`start-time: ${step} took ${Math.max(0, Math.round(ms))} ms (done at ${this.sinceStart()} ms)`);
  }

  /** A step's duration: `start-time: <step> took <ms> ms (done at <ms> ms)`, whether it resolved or threw. */
  async time<T>(step: string, f: () => Promise<T>): Promise<T> {
    const began = this.now();
    try {
      return await f();
    } finally {
      this.took(step, this.now() - began);
    }
  }

  /** The same launcher, each of its three commands timed (`autostart status`, `autostart enable`, `autostart start`). */
  launcher(l: DaemonLauncher): DaemonLauncher {
    return {
      status: () => this.time("autostart status", () => l.status()),
      enable: () => this.time("autostart enable", () => l.enable()),
      start: () => this.time("autostart start", () => l.start()),
    };
  }
}
