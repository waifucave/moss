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
import { closeTurnSockets, tellTurnWays, type ConnectionSwitchedMessage, type KeyReplacedMessage } from "./turn-way-thread";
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
  // A blocked worker cannot log its own timeout. Leave receipts at the host before the first prompt,
  // including whether the event loop got another turn after the SDK queued the setting. No frame values.
  const receipt = (step: string) => thread.postMessage({ kind: "moss-opening", step });
  let opening = true, setting = 0;
  thread.addEventListener("message", ({ data }) => {
    if (!opening) return;
    if (data?.kind === "abort") { receipt("abort"); opening = false; return; }
    if (data?.kind !== "stdin" || typeof data.chunk !== "string") return;
    // The pinned SDK writes one JSON frame per chunk. Only inspect the fixed header, never parse a prompt.
    if (data.chunk.startsWith('{"type":"user"')) { receipt("prompt"); opening = false; return; }
    const option = /^\{"type":"control_request","requestId":"[^"]{1,128}","subtype":"(set_model|set_effort|set_permission_mode)"/.exec(data.chunk)?.[1];
    if (!option) return;
    const n = ++setting;
    receipt(option);
    setImmediate(() => { if (opening && n === setting) receipt("tick"); });
  });
  const turns = tellTurnWays((m) => thread.postMessage(m));
  thread.addEventListener("message", (e) => {
    const m = e.data as Partial<KeyReplacedMessage | ConnectionSwitchedMessage> | null;
    if (m?.kind === "moss-key-replaced" && typeof m.url === "string") turns.keyReplaced(m.url);
    if (m?.kind === "moss-connection-switched" && typeof m.url === "string") turns.switched(m.url, m.off === true);
  });
  // Its end: asked for (`abort`; the engine's stop among them), or its own.
  thread.addEventListener("message", (e) => { if ((e.data as { kind?: unknown } | null)?.kind === "abort") closeTurnSockets(); });
  process.on("exit", closeTurnSockets);
  thread.postMessage(EMBEDDED_LOADED);
}
