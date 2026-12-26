// WS-23: the embedded runtime's Worker entry, as the DAEMON package spells it. `embedded.ts` constructs
// dev/test Workers from this file's absolute path; the compiled binary uses its twin,
// `packages/cli/src/embedded-worker.ts` (a second `compile:core` entrypoint, reached by a plain
// relative path). The Worker side of the bridge lives in the SDK, beside the
// engine it runs, and evaluating it is what gives each session its own realm.
import { fileURLToPath } from "node:url";
import { setHostLinuxConfinementLauncher } from "@waifucave/clover-agent-runtime";
import { isMainThread } from "node:worker_threads";
import { isCompiledBinary } from "../build-kind";
import { EMBEDDED_HERE, EMBEDDED_LOADED, EMBEDDED_THERE } from "./embedded-loaded";
import "@waifucave/clover-agent-runtime/embedded-worker";

// The runtime gets our own workflow worker command. On Linux it also needs
// the corresponding launcher, in this same worker realm, before session
// startup. The SDK appends __linux-confine and the worker's confinement spec.
if (process.platform === "linux") {
  const compiled = isCompiledBinary() || import.meta.url.includes("$bunfs");
  setHostLinuxConfinementLauncher({
    file: process.execPath,
    args: compiled ? [] : [fileURLToPath(new URL("./linux-confine-entry.ts", import.meta.url))],
  });
}

// Heard by `embedded.ts` alone: a session's thread that never gets here is replaced, not waited for.
if (!isMainThread) {
  const thread = globalThis as unknown as { postMessage(m: unknown): void; addEventListener(type: "message", on: (e: MessageEvent) => void): void };
  // While it begins it is asked whether it is there: one that reads a long conversation answers, one that stands still in a call can't.
  thread.addEventListener("message", (e) => { if ((e.data as { kind?: unknown } | null)?.kind === EMBEDDED_THERE.kind) thread.postMessage(EMBEDDED_HERE); });
  thread.postMessage(EMBEDDED_LOADED);
}
