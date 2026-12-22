// WS-23: the embedded runtime's Worker entry, as the DAEMON package spells it. `embedded.ts` constructs
// dev/test Workers from this file's absolute path; the compiled binary uses its twin,
// `packages/cli/src/embedded-worker.ts` (a second `compile:core` entrypoint, reached by a plain
// relative path). The Worker side of the bridge lives in the SDK, beside the
// engine it runs, and evaluating it is what gives each session its own realm.
import { fileURLToPath } from "node:url";
import { setHostLinuxConfinementLauncher } from "@waifucave/clover-agent-runtime";
import { isCompiledBinary } from "../build-kind";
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
