// A second pair of eyes on the engine's main thread, in the acceptance's engine alone (`MOSS_LOOP_WITNESS`, scripts/acceptance/run.ts): a
// thread that does nothing but wake every 100 ms and note three things.
//   - How late it woke: a thread with nothing to do that is late wasn't given a processor.
//   - What the system says the main thread is doing: ready to run (it has work, whether a processor is given to it or not), or waiting for
//     something inside the engine (a lock, a call, a disk). A held main thread that is ready and gets no processor was held by the machine;
//     one that waits, or works, was held by the engine. macOS and Linux say it; elsewhere it stays unknown.
//   - How busy all processors are, and how much of that is this process: a machine the engine itself has filled is the engine's doing.
// Its lateness alone can't settle a block: it sleeps between two wakes, so on a full machine it is late for a part of the time only.
// It only says which: the unit's verdict (scripts/ci/acceptance-unit.ts) prints it beside the held time and is changed by none of it. A
// person's engine never has one.
import { readFileSync } from "node:fs";

const EVERY_MS = 100;
/** A wake this late or less is on time: a timer's own slack. */
const SLACK_MS = 30;
/** The wakes kept: more than a minute and a half of them. */
const KEPT = 1_024;
/** What is kept of a wake: when it was due, when it came, the main thread's state (1 ready, 0 waiting, -1 unknown), and since the start the processors' busy and whole time and this process's own. */
const FIELDS = 6;

/** `n[0]` ends it, `n[1]` counts the wakes; `t` holds the newest of them, and last when the next one is due (one still owed counts too). */
const SOURCE = `onmessage = async (e) => {
  const n = new Int32Array(e.data.n), t = new Float64Array(e.data.t), now = () => performance.timeOrigin + performance.now();
  const { cpus } = await import("node:os");
  let ready = () => -1;
  try {
    if (e.data.port !== undefined) {
      const { dlopen, ptr } = await import("bun:ffi");
      const lib = dlopen("/usr/lib/libSystem.B.dylib", { thread_info: { args: ["u32", "i32", "ptr", "ptr"], returns: "i32" } });
      // THREAD_BASIC_INFO: ten 32-bit numbers, the seventh the state: 1 is running or in line for a processor.
      const info = new Int32Array(10), count = new Uint32Array(1);
      ready = () => { count[0] = 10; return lib.symbols.thread_info(e.data.port, 3, ptr(info), ptr(count)) === 0 ? (info[6] === 1 ? 1 : 0) : -1; };
    } else if (e.data.stat !== undefined) {
      const { readFileSync } = await import("node:fs");
      // The field after the name in brackets: R is running or in line for a processor.
      ready = () => { const s = readFileSync(e.data.stat, "latin1"); return s.slice(s.lastIndexOf(")") + 2, s.lastIndexOf(")") + 3) === "R" ? 1 : 0; };
    }
    ready();
  } catch { ready = () => -1; }
  const state = () => { try { return ready(); } catch { return -1; } };
  const note = (due, at) => {
    const i = ${FIELDS} * (n[1] % ${KEPT});
    let busy = 0, whole = 0;
    for (const c of cpus()) { const x = c.times; busy += x.user + x.nice + x.sys + x.irq; whole += x.user + x.nice + x.sys + x.irq + x.idle; }
    const own = process.cpuUsage();
    t[i] = due; t[i + 1] = at; t[i + 2] = state(); t[i + 3] = busy; t[i + 4] = whole; t[i + 5] = (own.user + own.system) / 1000;
    Atomics.add(n, 1, 1);
  };
  note(now(), now());
  postMessage("up");
  while (Atomics.load(n, 0) === 0) {
    const due = now() + ${EVERY_MS};
    t[${FIELDS * KEPT}] = due;
    Atomics.wait(n, 0, 0, ${EVERY_MS});
    note(due, now());
  }
  close();
};`;

/** What was seen of a stretch, times in ms. */
export interface Seen {
  /** How long the witness was kept from waking. */
  lost: number;
  /** How long the main thread was ready to run, with a processor or without; undefined where the system doesn't say. */
  ready?: number;
  /** How much of all processors' time was used, 0 to 1, and how much of what was used this process used. */
  busy?: number;
  own?: number;
}
export interface LoopWitness {
  /** What it saw from `from` to `to` (wall ms); undefined until it runs. */
  saw(from: number, to: number): Seen | undefined;
  stop(): void;
}
/** One wake of the witness (the fields above). */
export type Wake = readonly [due: number, came: number, state: number, busy: number, whole: number, own: number];

/** What the wakes say of `from`..`to`. `due`: when the wake that hasn't come yet was due. */
export function seenIn(from: number, to: number, wakes: readonly Wake[], due = Infinity): Seen {
  let lost = Math.max(0, to - Math.max(from, due) > SLACK_MS ? to - Math.max(from, due) : 0);
  let ready = 0, known = 0;
  let reach = from, state = -1;
  let first: Wake | undefined, last: Wake | undefined;
  const until = (at: number) => { const ms = Math.max(0, Math.min(at, to) - reach); if (state >= 0) { known += ms; ready += state * ms; } reach = Math.max(reach, Math.min(at, to)); };
  for (const w of [...wakes].sort((a, b) => a[1] - b[1])) {
    const [wasDue, came] = w;
    if (came - wasDue > SLACK_MS) lost += Math.max(0, Math.min(to, came) - Math.max(from, wasDue));
    if (came <= from) { first = w; continue; }
    if (came > to) break;
    // What the thread did up to this look is what the look finds: it is the last to change.
    state = w[2];
    until(came);
    first ??= w;
    last = w;
  }
  until(to);
  const whole = first === undefined || last === undefined ? 0 : last[4] - first[4], busy = whole > 0 ? last![3] - first![3] : 0;
  return {
    lost: Math.min(lost, to - from),
    // Said only where nearly all of the stretch was seen.
    ...(known >= 0.9 * (to - from) && to > from ? { ready } : {}),
    ...(whole > 0 ? { busy: Math.min(1, busy / whole) } : {}),
    ...(busy > 0 ? { own: Math.min(1, (last![5] - first![5]) / busy) } : {}),
  };
}

/** How the witness finds this thread, the main one: its port on macOS, its status file on Linux. */
async function thisThread(): Promise<{ port?: number; stat?: string }> {
  try {
    if (process.platform === "darwin") {
      const { dlopen } = await import("bun:ffi");
      const lib = dlopen("/usr/lib/libSystem.B.dylib", { pthread_self: { args: [], returns: "ptr" }, pthread_mach_thread_np: { args: ["ptr"], returns: "u32" } });
      return { port: lib.symbols.pthread_mach_thread_np(lib.symbols.pthread_self()) };
    }
    if (process.platform === "linux") {
      const stat = `/proc/self/task/${process.pid}/stat`;
      readFileSync(stat);
      return { stat };
    }
  } catch { /* unknown */ }
  return {};
}

/** Starts the witness, or undefined where this process can't have one (the engine goes on without). */
export function startLoopWitness(): LoopWitness | undefined {
  try {
    const shared = { n: new SharedArrayBuffer(8), t: new SharedArrayBuffer(8 * (FIELDS * KEPT + 1)) };
    const n = new Int32Array(shared.n), t = new Float64Array(shared.t);
    const url = URL.createObjectURL(new Blob([SOURCE], { type: "application/javascript" }));
    const w = new Worker(url);
    let up = false;
    w.onmessage = () => { up = true; URL.revokeObjectURL(url); };
    w.onerror = () => { up = false; };
    (w as unknown as { unref?: () => void }).unref?.();
    void thisThread().then((where) => w.postMessage({ ...shared, ...where }));
    return {
      saw: (from, to) => {
        if (!up) return undefined;
        const wakes = Array.from({ length: Math.min(KEPT, Atomics.load(n, 1)) }, (_, i) => Array.from(t.subarray(FIELDS * i, FIELDS * (i + 1))) as unknown as Wake);
        return seenIn(from, to, wakes, t[FIELDS * KEPT]!);
      },
      stop: () => { Atomics.store(n, 0, 1); Atomics.notify(n, 0); },
    };
  } catch { return undefined; }
}
