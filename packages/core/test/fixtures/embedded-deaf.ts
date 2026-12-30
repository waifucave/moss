// Loaded before the runtime's entry, so its listener is the first to have each message.
import { isMainThread } from "node:worker_threads";

declare const self: { addEventListener(type: "message", listener: (event: MessageEvent) => void): void };

if (!isMainThread) {
  let hangs = false, begun = false;
  self.addEventListener("message", (event: MessageEvent) => {
    const m = event.data as { kind?: string; argv?: string[]; chunk?: unknown };
    if (m.kind === "start") hangs = (m.argv ?? []).some((a) => a.includes('"model":"winter-test/hang"'));
    if (m.kind !== "stdin" || !hangs) return;
    if (begun) event.stopImmediatePropagation();
    else if (typeof m.chunk === "string" && m.chunk.includes('"type":"user"')) begun = true;
  });
}
