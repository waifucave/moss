// CI only (lane CE12): when the main process stops running its JavaScript event loop, its JavaScript stack is written to a file, so a
// hang is read as a stack, not guessed from a picture. index.ts guards the CALL with the compile-time test-build expression itself, so a
// release build folds it and carries none of this module.
//
// How: the main thread bumps a shared counter every 200 ms from a timer (a timer runs only while the event loop is free). A worker thread
// watches the counter; when it has not moved for 2 s, the worker, attached to the main thread's own inspector
// (`inspector.Session.connectToMainThread`), asks the debugger to pause the main thread. A pause lands at the next JavaScript statement,
// so a thread busy in JavaScript gives its stack (so does one parked in Atomics.wait, which V8 interrupts); a thread blocked in native
// code or a system call never pauses, and the file says that instead. The thread is resumed at once. Three takes per stall, then quiet until the counter moves again.
//
// What the main thread was doing natively: it writes "before X" / "after X" marks into a shared ring (the last RING_SLOTS marks) around
// every event a WebContents, ipcMain and nativeTheme emit, and around the native calls index.ts marks by hand (the theme's source). On a
// stall the worker writes the ring out: the last "before" with no "after" names the call the thread is stuck in.

/** The worker's source (CommonJS, run with `eval: true`): it gets `{ beat: SharedArrayBuffer, file: string }`. Pure text, so a test reads it. */
/** The ring: this many marks of this many bytes (UTF-8, cut), and how many of the newest a stall writes out. */
export const RING_SLOTS = 256;
export const RING_SLOT = 200;
export const RING_DUMP = 80;
export const HANG_STACK_WORKER = `(() => {
const { workerData } = require("node:worker_threads");
const inspector = require("node:inspector");
const fs = require("node:fs");
const beat = new Int32Array(workerData.beat);
const ringBytes = new Uint8Array(workerData.ring);
const dec = new TextDecoder();
const ringDump = () => {
  const n = Atomics.load(beat, 1);
  const lines = [];
  for (let k = Math.max(0, n - ${RING_DUMP}); k < n; k++) {
    const i = k % ${RING_SLOTS};
    const raw = ringBytes.subarray(i * ${RING_SLOT}, (i + 1) * ${RING_SLOT});
    const end = raw.indexOf(0);
    lines.push(dec.decode(raw.slice(0, end < 0 ? raw.length : end)));
  }
  return lines;
};
const note = (t) => { try { fs.appendFileSync(workerData.file, new Date().toISOString() + " " + t + "\\n"); } catch {} };
const s = new inspector.Session();
try { s.connectToMainThread(); } catch (e) { note("hang-stack: could not attach to the main thread's inspector: " + e.message); return; }
let pending = 0;
s.on("Debugger.paused", (m) => {
  pending = 0;
  const frames = (m.params.callFrames || []).slice(0, 40).map((f) => (f.functionName || "(anonymous)") + " " + f.url + ":" + (f.location.lineNumber + 1) + ":" + (f.location.columnNumber + 1));
  note("hang-stack: the main thread's JavaScript stack (" + (m.params.reason || "pause") + "):\\n  " + frames.join("\\n  "));
  s.post("Debugger.resume");
});
s.post("Debugger.enable", (err) => { if (err) note("hang-stack: Debugger.enable failed: " + err.message); else note("hang-stack: watching the main thread"); });
let last = Atomics.load(beat, 0), since = Date.now(), takes = 0;
setInterval(() => {
  const now = Atomics.load(beat, 0);
  if (now !== last) {
    if (takes > 0) note("hang-stack: the main thread ran its event loop again after " + (Date.now() - since) + " ms");
    last = now; since = Date.now(); takes = 0; pending = 0;
    return;
  }
  const quiet = Date.now() - since;
  if (pending !== 0 && Date.now() - pending > 2000) { note("hang-stack: the pause did not land in 2 s: the main thread is blocked outside JavaScript (native code or a system call)"); pending = 0; }
  if (quiet > 2000 + takes * 1500 && takes < 3 && pending === 0) {
    takes++;
    pending = Date.now();
    note("hang-stack: the main thread's event loop has not run for " + quiet + " ms: pausing it for its stack (take " + takes + ")");
    if (takes === 1) note("hang-stack: the main thread's last native marks (oldest first; the last 'before' with no 'after' is the call it is in):\\n  " + ringDump().join("\\n  "));
    s.post("Debugger.pause", (err) => { if (err) note("hang-stack: pause failed: " + err.message); });
  }
}, 250);
})();
`;

let ring: { meta: Int32Array; bytes: Uint8Array } | undefined;
const encoder = new TextEncoder();

/** One mark in the ring (nothing until the watch starts). Cheap: no allocation beyond the text, no I/O. */
export function traceMark(text: string): void {
  if (ring === undefined) return;
  const k = Atomics.add(ring.meta, 1, 1);
  const i = k % RING_SLOTS;
  const slot = ring.bytes.subarray(i * RING_SLOT, (i + 1) * RING_SLOT);
  slot.fill(0);
  encoder.encodeInto(`${Date.now() % 100_000_000} ${text}`.slice(0, RING_SLOT - 4), slot);
}

/** The ring's marks, oldest first (what the worker writes on a stall; tests read it here). */
export function readRing(last = RING_DUMP): string[] {
  if (ring === undefined) return [];
  const n = Atomics.load(ring.meta, 1);
  const lines: string[] = [];
  for (let k = Math.max(0, n - last); k < n; k++) {
    const raw = ring.bytes.subarray((k % RING_SLOTS) * RING_SLOT, ((k % RING_SLOTS) + 1) * RING_SLOT);
    const end = raw.indexOf(0);
    lines.push(new TextDecoder().decode(raw.slice(0, end < 0 ? raw.length : end)));
  }
  return lines;
}

/** Something that emits (a WebContents, ipcMain, nativeTheme): its every emit marked before and after, with the event's name (an IPC
 *  message's channel too, never its arguments). */
export interface Emitting { emit(event: string | symbol, ...args: unknown[]): boolean }
export function markEmits(target: Emitting, name: string): void {
  const own = target.emit.bind(target);
  target.emit = (event: string | symbol, ...args: unknown[]): boolean => {
    const ev = String(event);
    const label = ev === "ipc-message" || ev === "ipc-message-sync" || ev === "ipc-invoke" ? `${name}.${ev} ${String(args[1]).slice(0, 60)}` : `${name}.${ev}`;
    traceMark(`before ${label}`);
    try { return own(event, ...args); } finally { traceMark(`after ${label}`); }
  };
}

/** Starts the watch: the worker, the main thread's beat and the ring. `Worker` is passed in (node:worker_threads), so nothing loads unless asked. */
export function startHangStack(o: { file: string; Worker: new (src: string, opts: { eval: true; workerData: unknown }) => { unref(): void }; log(line: string): void }): void {
  const beat = new SharedArrayBuffer(8);
  const counter = new Int32Array(beat);
  const bytes = new SharedArrayBuffer(RING_SLOTS * RING_SLOT);
  ring = { meta: counter, bytes: new Uint8Array(bytes) };
  try {
    const w = new o.Worker(HANG_STACK_WORKER, { eval: true, workerData: { beat, ring: bytes, file: o.file } });
    w.unref();
  } catch (e) {
    o.log(`hang-stack: the watch could not start: ${e instanceof Error ? e.message : String(e)}`);
    return;
  }
  setInterval(() => { Atomics.add(counter, 0, 1); }, 200).unref?.();
  o.log("hang-stack: the main thread's JavaScript stack is written on a stall (test build)");
}
