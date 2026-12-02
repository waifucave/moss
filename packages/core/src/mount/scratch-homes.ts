// EVERY SCRATCH FOLDER'S `home/`, LISTED LIVE (lane XC, condition 26): where the other bots' and sessions' live folders
// are. The file tools' walks (Glob, Grep: the agent runtime's `walkStops`) never enter another scratch's `home/`, the
// session's own left out, so a search from above (the person's home, where Glob walks hidden folders like `.moss` and
// Grep can be told to) finds nothing there, one made after the session started included: a new scratch folder pushes
// the stops to every live session at once (`watchScratchFolders`).
import { readdirSync, watch, type FSWatcher } from "node:fs";
import { join } from "node:path";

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

/** Calls `changed` when a scratch folder is made or removed (the scratch folder and its `_`), until the returned stop.
 *  A folder that isn't there yet is looked for again when the scratch folder changes. */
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
