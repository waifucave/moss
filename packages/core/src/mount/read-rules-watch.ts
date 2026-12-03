// Tells `onChange` when the person's read rules change on THIS computer (`PersonReadRules.signature` differs from the last seen): their
// settings file is written, replaced or removed, or becomes unreadable. The source of `mount/invalidators.ts`' notice. The folder holding
// the file is watched (written by the person alone: the MOSS home is write-denied to every runner), debounced, and a folder that isn't
// there yet is watched again when it appears. Returns the stop. (Lane BR's `watchPersonReads` is the same watcher; this one stands until
// it is merged.)
import { watch as fsWatch } from "node:fs";
import { dirname } from "node:path";
import { sdkSettingsPath } from "../agent/paths";

export function watchReadRuleChanges(read: () => { signature: string }, onChange: () => void, o: { mossHome: string; debounceMs?: number }): () => void {
  const file = sdkSettingsPath(o.mossHome);
  let last: string | undefined;
  try { last = read().signature; } catch { last = undefined; }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const check = (): void => {
    timer = undefined;
    if (stopped) return;
    try {
      const sig = read().signature;
      if (sig !== last) { last = sig; onChange(); }
    } catch { /* a reader that throws is a change nobody can judge: the next event looks again */ }
  };
  const poke = (): void => { if (timer === undefined && !stopped) timer = setTimeout(check, o.debounceMs ?? 200); };
  let watcher: ReturnType<typeof fsWatch> | undefined;
  const open = (): void => {
    try {
      watcher = fsWatch(dirname(file), { persistent: false }, poke);
      watcher.on("error", () => { watcher?.close(); watcher = undefined; setTimeout(() => { if (!stopped) open(); }, 2_000).unref?.(); });
    } catch {
      setTimeout(() => { if (!stopped) open(); }, 2_000).unref?.();
    }
  };
  open();
  return () => { stopped = true; if (timer !== undefined) clearTimeout(timer); watcher?.close(); };
}
