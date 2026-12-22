// `moss-core __worker-entry-probe`: whether a compiled Worker entry resolves inside the built binary, on every OS
// (build:daemon runs it on each core it builds for its own machine). The core starts its Workers by plain relative
// names (`./fd-receiver-worker.ts`, `./embedded-worker.ts`), which resolve only while every compile entrypoint keeps
// its name (compile:core's `--root src`). This loads the fd receiver's entry, whose top level only sets its message
// handler (no descriptor, FFI or OS feature until a message comes, which this never sends), and reports whether it
// loaded: a missing entry is a ModuleNotFound error within milliseconds. It touches no home, Keychain or daemon.
// The entry is named here, not imported: nothing outside the native channel's own modules may reach them (the
// anti-wiring test). cli/test/compile-core.test.ts pins it equal to the channel's compiled entry.

/** The compiled fd receiver Worker's entry (the channel's `COMPILED_FD_RECEIVER_WORKER_ENTRY`). */
export const PROBED_WORKER_ENTRY = "./fd-receiver-worker.ts";
/** Every compiled Worker entry the probe may load: the fd receiver's, and the Linux fence shim's supervisor thread (core's
 *  `COMPILED_SUPERVISOR_WORKER_ENTRY`; its top level only sets a message handler, so it loads on every OS), and the project
 *  keys and Windows profile threads. Both report ready and wait for a request before doing any work. */
export const PROBED_WORKER_ENTRIES: readonly string[] = [PROBED_WORKER_ENTRY, "./linux-supervisor-worker.ts", "./project-keys-worker.ts", "./win-profile-worker.ts"];

/** The probe's verdict at `settleMs` after the start when the Worker has opened by then (a good build costs that, as
 *  before); a Worker that opens later (a loaded runner) gets the same `settleMs` after its open for a late error, and
 *  one that never opens fails at `openMs`. A missing entry still fails within milliseconds, through the error event. */
export async function runWorkerEntryProbe(entry: string = PROBED_WORKER_ENTRY, settleMs = 1_500, openMs = 20_000): Promise<{ ok: boolean; entry: string; error?: string }> {
  return await new Promise((resolve) => {
    let opened = false;
    let settled = false;
    let lateSettle: ReturnType<typeof setTimeout> | undefined;
    const worker = new Worker(entry);
    const done = (r: { ok: boolean; entry: string; error?: string }): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(deadline);
      if (lateSettle !== undefined) clearTimeout(lateSettle);
      worker.terminate();
      resolve(r);
    };
    let waited = false;
    worker.addEventListener("open", () => {
      opened = true;
      // Opened after the first settle had passed: the same settle for a late error, from the open.
      if (waited && !settled) lateSettle = setTimeout(() => done({ ok: true, entry }), settleMs);
    });
    worker.addEventListener("error", (e) => done({ ok: false, entry, error: (e as ErrorEvent).message ?? "the Worker failed" }));
    const timer = setTimeout(() => {
      if (opened) done({ ok: true, entry });
      else waited = true;
    }, settleMs);
    const deadline = setTimeout(() => done({ ok: false, entry, error: "the Worker never opened" }), Math.max(openMs, settleMs));
  });
}
