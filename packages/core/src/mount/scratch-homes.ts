// EVERY SCRATCH FOLDER'S `home/`, LISTED LIVE (lane XC, condition 26): where the other bots' and sessions' live folders
// are. The file tools' walks (Glob, Grep: the agent runtime's `walkStops`) never enter another scratch's `home/`, the
// session's own left out, so a search from above (the person's home, where Glob walks hidden folders like `.moss` and
// Grep can be told to) finds nothing there, one made after the session started included: a new scratch folder pushes
// the stops to every live session at once (`watchScratchFolders`).
import { readdirSync, watch, type FSWatcher } from "node:fs";
import { join } from "node:path";
import { recordedHomeLiterals } from "./entry-records";

/** Folders only; none when the folder can't be listed. */
function folders(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
}

/** Every scratch folder's `home/` under `mossHome` now: a bot's (`scratch/<bot>/home`) and a botless session's
 *  (`scratch/_/<id>/home`), whether it exists yet or not. */
export function scratchHomes(mossHome: string, list: (dir: string) => string[] = folders): string[] {
  const root = join(mossHome, "scratch");
  const out: string[] = [];
  for (const x of list(root)) {
    if (x === "_") for (const y of list(join(root, "_"))) out.push(join(root, "_", y, "home"));
    else out.push(join(root, x, "home"));
  }
  return out;
}

/** The scratch folders' `home/` a session with these write roots walks into none of: every one not under a root of its
 *  own (its own scratch folder is one of its roots). */
export function otherScratchHomes(mossHome: string, roots: readonly string[], list?: (dir: string) => string[]): string[] {
  const under = (p: string, r: string) => p === r || p.startsWith(r.endsWith("/") ? r : `${r}/`);
  return scratchHomes(mossHome, list).filter((h) => !roots.some((r) => under(h, r)));
}

/** The walk stops the engine names to every session (the daemon's own list, and the tests' that stand in for it), in the order the
 *  policy's bound keeps them: the live mount points first, then every RECORDED entry's `home/` (the engine's own records, never a
 *  listing), then what a listing of the scratch folders shows (a folder a bot can fill, so it comes last and is what a bound
 *  drops). The session's own `home/`, under its write roots, is left out. */
export function engineWalkStops(live: { points(): string[] }, mossHome: string): (roots: readonly string[]) => string[] {
  const under = (p: string, r: string) => p === r || p.startsWith(r.endsWith("/") ? r : `${r}/`);
  return (roots) => [...live.points(), ...recordedHomeLiterals(mossHome).filter((h) => !roots.some((r) => under(h, r))), ...otherScratchHomes(mossHome, roots)];
}

/** The default quiet time before a trailing push, and the longest an event waits for one under a steady stream. */
export const PUSH_QUIET_MS = 250;
export const PUSH_MAX_WAIT_MS = 2_000;

/**
 * BOUNDED WORK ON BOT-WRITABLE INPUT (the security review of engine-8): the scratch folder's events are bot-writable (an
 * open-access bot makes and removes entries of `scratch/_` at will), so they never drive one push each. At most ONE push
 * is in flight; every event only (re)arms one trailing push, which starts no sooner than `quietMs` after the LAST event
 * and, under a stream that never goes quiet, no later than `maxWaitMs` after the first event it covers (so a steady
 * stream can't starve the stops either). A push reads the state when it runs, so the last push after the last event
 * carries the last state. Events during a push arm the next one; nothing queues beyond that one.
 */
export function coalescedPush(push: () => Promise<void>, o: { quietMs?: number; maxWaitMs?: number; now?: () => number; log?: (line: string) => void } = {}) {
  const quietMs = o.quietMs ?? PUSH_QUIET_MS, maxWaitMs = o.maxWaitMs ?? PUSH_MAX_WAIT_MS, now = o.now ?? Date.now;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let firstAt: number | undefined;
  let running = false, again = false, stopped = false;
  const arm = () => {
    if (stopped) return;
    if (running) { again = true; return; }
    if (timer !== undefined) clearTimeout(timer);
    const t = now();
    firstAt ??= t;
    const at = Math.min(t + quietMs, firstAt + maxWaitMs);
    timer = setTimeout(fire, Math.max(0, at - t));
    (timer as { unref?: () => void }).unref?.();
  };
  const fire = () => {
    timer = undefined;
    if (stopped) return;
    firstAt = undefined;
    running = true;
    void push().catch((err: unknown) => o.log?.(err instanceof Error ? err.message : String(err))).finally(() => {
      running = false;
      // An event while it ran: one trailing push, quietMs after the push ended at the soonest.
      if (again) { again = false; arm(); }
    });
  };
  return {
    /** Something changed: a push follows, coalesced. */
    event: arm,
    stop: () => { stopped = true; if (timer !== undefined) clearTimeout(timer); timer = undefined; },
  };
}

/** The daemon's two ways to push the walk stops: `live`, for the engine's OWN events (a live mount made or ended),
 *  at once each time; `scratch`, for the scratch folder's events (bot-writable), coalesced (`coalescedPush`). */
export function walkStopPushes(refresh: () => Promise<unknown> | undefined, log: (line: string) => void, o: { quietMs?: number; maxWaitMs?: number } = {}) {
  const coalesced = coalescedPush(async () => { await refresh(); }, { ...o, log });
  return {
    live: () => { void refresh()?.catch((err: unknown) => log(err instanceof Error ? err.message : String(err))); },
    scratch: () => coalesced.event(),
    stop: () => coalesced.stop(),
  };
}

/** Calls `changed` when a scratch folder is made or removed (the scratch folder and its `_`), until the returned stop.
 *  A folder that isn't there yet is looked for again when the scratch folder changes. The events are bot-writable, so
 *  `changed` must be cheap and bounded (the daemon hands it `coalescedPush`'s `event`), and the daemon starts this only
 *  where the mount switch is on. */
export function watchScratchFolders(mossHome: string, changed: () => void): () => void {
  const root = join(mossHome, "scratch");
  const watchers = new Map<string, FSWatcher>();
  const arm = (dir: string) => {
    if (watchers.has(dir)) return;
    try {
      const w = watch(dir, { persistent: false }, () => { arm(join(root, "_")); changed(); });
      w.on("error", () => { watchers.delete(dir); });
      watchers.set(dir, w);
    } catch { /* not there yet */ }
  };
  arm(root);
  arm(join(root, "_"));
  return () => { for (const w of watchers.values()) w.close(); watchers.clear(); };
}
