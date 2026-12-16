// CI only (lane CE12): when the main process stops running its JavaScript event loop, its JavaScript stack is written to a file, so a
// hang is read as a stack, not guessed from a picture. index.ts guards the CALL with the compile-time test-build expression itself, so a
// release build folds it and carries none of this module.
//
// How: the main thread bumps a shared counter every 200 ms from a timer (a timer runs only while the event loop is free). A worker thread
// watches the counter; when it has not moved for 2 s, the worker, attached to the main thread's own inspector
// (`inspector.Session.connectToMainThread`), asks the debugger to pause the main thread. A pause lands at the next JavaScript statement,
// so a thread busy in JavaScript gives its stack (so does one parked in Atomics.wait, which V8 interrupts); a thread blocked in native
// code or a system call never pauses, and the file says that instead. The thread is resumed at once. Three takes per stall, then quiet until the counter moves again.

/** The worker's source (CommonJS, run with `eval: true`): it gets `{ beat: SharedArrayBuffer, file: string }`. Pure text, so a test reads it. */
export const HANG_STACK_WORKER = `(() => {
const { workerData } = require("node:worker_threads");
const inspector = require("node:inspector");
const fs = require("node:fs");
const beat = new Int32Array(workerData.beat);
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
    s.post("Debugger.pause", (err) => { if (err) note("hang-stack: pause failed: " + err.message); });
  }
}, 250);
})();
`;

/** Starts the watch: the worker and the main thread's beat. `Worker` is passed in (node:worker_threads), so nothing loads unless asked. */
export function startHangStack(o: { file: string; Worker: new (src: string, opts: { eval: true; workerData: unknown }) => { unref(): void }; log(line: string): void }): void {
  const beat = new SharedArrayBuffer(4);
  const counter = new Int32Array(beat);
  try {
    const w = new o.Worker(HANG_STACK_WORKER, { eval: true, workerData: { beat, file: o.file } });
    w.unref();
  } catch (e) {
    o.log(`hang-stack: the watch could not start: ${e instanceof Error ? e.message : String(e)}`);
    return;
  }
  setInterval(() => { Atomics.add(counter, 0, 1); }, 200).unref?.();
  o.log("hang-stack: the main thread's JavaScript stack is written on a stall (test build)");
}
