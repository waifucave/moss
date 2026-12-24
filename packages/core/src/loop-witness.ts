// A second pair of eyes on the engine's main thread, in the acceptance's engine alone (`MOSS_LOOP_WITNESS`, scripts/acceptance/run.ts): a
// thread that does nothing but wake every 100 ms and note how late it woke. It shares nothing with the main thread but the processors, so
// when the main thread was held and the witness was on time, the engine held it; when the witness was late too, the machine gave neither a
// turn. It only says which (`loop-watch.ts`; the unit's verdict prints it beside the held time) and changes no verdict.
const EVERY_MS = 100;
/** A wake this late or less is on time: a timer's own slack. */
const SLACK_MS = 30;
const KEPT = 256;

/** `n[0]` ends it, `n[1]` counts the late wakes; `t` holds the newest of them, each from when it was due until it came, and last when the
 *  next one is due (one still owed counts too). */
const SOURCE = `onmessage = (e) => {
  const n = new Int32Array(e.data.n), t = new Float64Array(e.data.t), now = () => performance.timeOrigin + performance.now();
  postMessage("up");
  while (Atomics.load(n, 0) === 0) {
    const due = now() + ${EVERY_MS};
    t[${2 * KEPT}] = due;
    Atomics.wait(n, 0, 0, ${EVERY_MS});
    const at = now();
    if (at - due <= ${SLACK_MS}) continue;
    const i = n[1] % ${KEPT};
    t[2 * i] = due; t[2 * i + 1] = at;
    Atomics.add(n, 1, 1);
  }
  close();
};`;

export interface LoopWitness {
  /** How much of the time from `from` to `to` (wall ms) the witness was kept from waking, in ms; undefined until it runs. */
  lost(from: number, to: number): number | undefined;
  stop(): void;
}

/** How much of `from`..`to` the late wakes cover, each `[due, came]`. */
export function lostIn(from: number, to: number, late: Iterable<readonly [number, number]>): number {
  let ms = 0;
  for (const [due, came] of late) ms += Math.max(0, Math.min(to, came) - Math.max(from, due));
  return ms;
}

/** Starts the witness, or undefined where this process can't have one (the engine goes on without). */
export function startLoopWitness(): LoopWitness | undefined {
  try {
    const shared = { n: new SharedArrayBuffer(8), t: new SharedArrayBuffer(16 * KEPT + 8) };
    const n = new Int32Array(shared.n), t = new Float64Array(shared.t);
    const url = URL.createObjectURL(new Blob([SOURCE], { type: "application/javascript" }));
    const w = new Worker(url);
    let up = false;
    w.onmessage = () => { up = true; URL.revokeObjectURL(url); };
    w.onerror = () => { up = false; };
    (w as unknown as { unref?: () => void }).unref?.();
    w.postMessage(shared);
    return {
      lost: (from, to) => {
        if (!up) return undefined;
        const late = Array.from({ length: Math.min(KEPT, Atomics.load(n, 1)) }, (_, i): [number, number] => [t[2 * i]!, t[2 * i + 1]!]), due = t[2 * KEPT]!;
        return lostIn(from, to, to - due > SLACK_MS ? [...late, [due, to]] : late);
      },
      stop: () => { Atomics.store(n, 0, 1); Atomics.notify(n, 0); },
    };
  } catch { return undefined; }
}
