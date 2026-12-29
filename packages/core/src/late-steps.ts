// A job's awaited steps, watched for one that is late: the log names it WHILE it is under way, and says when it came back.
//
// `during` (loop-watch.ts) times a whole job and has its line when the job ends; a start whose copy stood on one file for 22 s
// (Windows, a machine whose disk something else was reading) said nothing at all, and read as an engine that had stopped for good.
// One timer for the whole job, not one a step, so a job of thousands of quick steps pays two small calls for each.

/** Runs one awaited step under its name (what it does and to which file). It changes neither its result nor its error. */
export type Step = <T>(what: string, fn: () => Promise<T>) => Promise<T>;
/** A step nobody watches. */
export const plainStep: Step = (_what, fn) => fn();

/** The first line about a step still under way; the next ones come at twice the time each (5, 10, 20, 40 s …). */
export const LATE_STEP_MS = 5_000;

export interface LateSteps {
  step: Step;
  /** The step longest under way, and for how long. */
  oldest(): { what: string; ms: number } | undefined;
  /** The job is over: no line comes after it. */
  end(): void;
}

export function lateSteps(o: { say: (line: string) => void; lateMs?: number; /** Called at each look (a second apart, or `lateMs` when shorter). */ look?: () => void }): LateSteps {
  const lateMs = o.lateMs ?? LATE_STEP_MS;
  const open = new Set<{ what: string; from: number; next: number }>();
  const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;
  const timer = setInterval(() => {
    const now = performance.now();
    for (const s of open) {
      if (now - s.from < s.next) continue;
      while (now - s.from >= s.next) s.next *= 2;
      o.say(`still waiting after ${seconds(now - s.from)}: ${s.what}`);
    }
    o.look?.();
  }, Math.min(1_000, lateMs));
  timer.unref?.();
  return {
    async step<T>(what: string, fn: () => Promise<T>): Promise<T> {
      const mine = { what, from: performance.now(), next: lateMs };
      open.add(mine);
      let failed = true;
      try {
        const r = await fn();
        failed = false;
        return r;
      } finally {
        open.delete(mine);
        if (mine.next > lateMs) o.say(`${failed ? "failed" : "came back"} after ${seconds(performance.now() - mine.from)}: ${what}`);
      }
    },
    oldest() {
      let first: { what: string; from: number } | undefined;
      for (const s of open) if (first === undefined || s.from < first.from) first = s;
      return first === undefined ? undefined : { what: first.what, ms: performance.now() - first.from };
    },
    end() { clearInterval(timer); },
  };
}
