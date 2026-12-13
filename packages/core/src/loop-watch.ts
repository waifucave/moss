// Says when this engine's event loop was held up for more than a second, and which named synchronous step ran in that time.
//
// A timer that fires late only says the loop was blocked; it fires after the blocking code has returned, so a "current step"
// marker would already be cleared. So each named step (`blocking`, around code with no `await` inside) records itself when
// it took 200 ms or more, and the late tick lists the steps that overlap the gap, with the process's CPU time in it (a gap
// with little CPU waited on a child process or on the machine; one with a lot was work in this process).
// One line per gap, in the engine's log: "[loop] the event loop was blocked 6.3 s ...". A step of one second or more also
// says so itself when it ends, so a named step shows even where no timer runs (a worker).

const TICK_MS = 250;
const SAY_MS = 1_000;
const NOTE_MS = 200;
const KEEP = 64;

interface Span { name: string; from: number; to: number }

export interface LoopWatchOptions {
  /** Wall-clock milliseconds; a test's own. */
  now?(): number;
  /** This process's CPU time (user + system) in milliseconds; a test's own. */
  cpu?(): number;
  say?(line: string): void;
  /** Called with the name of each step as it starts; a test's recorder. */
  started?(name: string): void;
}

export interface LoopWatch {
  /** Runs `fn`, which must not await, and notes it when it took 200 ms or more. */
  blocking<T>(name: string, fn: () => T): T;
  /** One tick: says a line when this call came more than a second after it was due. */
  tick(): void;
  /** Starts the clock again from now (the first tick of a timer started late). */
  reset(): void;
}

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

export function createLoopWatch(o: LoopWatchOptions = {}): LoopWatch {
  const now = o.now ?? (() => Date.now());
  const cpu = o.cpu ?? (() => { const u = process.cpuUsage(); return (u.user + u.system) / 1000; });
  const say = o.say ?? ((line: string) => console.error(line));
  const spans: Span[] = [];
  let lastAt = now();
  let lastCpu = cpu();
  return {
    blocking<T>(name: string, fn: () => T): T {
      o.started?.(name);
      const from = now();
      try {
        return fn();
      } finally {
        const to = now();
        if (to - from >= NOTE_MS) {
          spans.push({ name, from, to });
          if (spans.length > KEEP) spans.shift();
        }
        if (to - from >= SAY_MS) say(`[loop] ${name} held this engine's event loop for ${seconds(to - from)}`);
      }
    },
    tick() {
      const at = now();
      const late = at - lastAt - TICK_MS;
      const used = cpu();
      if (late >= SAY_MS) {
        const within = spans.filter((s) => s.to > lastAt && s.from < at);
        const named = within.length === 0 ? "no named step ran in it" : `steps that ran in it: ${within.map((s) => `${s.name} ${seconds(s.to - s.from)}`).join(", ")}`;
        say(`[loop] the event loop was blocked ${seconds(late)}; this process used ${seconds(Math.max(0, used - lastCpu))} of CPU in the time; ${named}`);
      }
      lastAt = at;
      lastCpu = used;
    },
    reset() {
      lastAt = now();
      lastCpu = cpu();
    },
  };
}

const listeners = new Set<(name: string) => void>();
const shared = createLoopWatch({ started: (name) => { for (const l of listeners) l(name); } });

/** Test only: calls `listener` with the name of every step the engine's own watch sees start; returns the stop. */
export function observeNamedSteps(listener: (name: string) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
let timer: ReturnType<typeof setInterval> | undefined;

/** The engine's own watch: a tick every 250 ms, once per process. It belongs to the call that started it: that call gets
 *  its stop, and a call while it runs gets a stop that does nothing, so a test process that started a daemon and stopped it
 *  prints no `[loop]` line for its own waits afterwards. */
export function startLoopWatch(): () => void {
  if (timer !== undefined) return () => {};
  shared.reset();
  const mine = setInterval(() => shared.tick(), TICK_MS);
  mine.unref?.();
  timer = mine;
  return () => {
    if (timer !== mine) return;
    clearInterval(mine);
    timer = undefined;
  };
}

/** Whether the engine's own watch is running. */
export function loopWatchRunning(): boolean {
  return timer !== undefined;
}

/** `fn`, a step with no `await` in it, noted by name when it holds the loop 200 ms or more. */
export const blocking = <T>(name: string, fn: () => T): T => shared.blocking(name, fn);
