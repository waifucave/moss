// WHETHER A PATH IS IN A LIVE FOLDER, for the engine's own file calls (lane MNM). A live folder (`<scratch>/home/<Computer>`)
// holds another computer's files, served BY this engine over its own mount link: a stat, open, realpath or walk from the
// engine's own thread into it waits on the engine itself until the mount gives up (CI: every request unanswered for
// minutes after a Write through `home/Beta`, the file-diff hook having stat'ed the file). So the engine knows such a path
// by its path alone (the walk stops BEFORE the mount point) and never touches it: the file tools read and write it through
// the folder tree, and everything else of the engine's leaves it alone.
import { lstatSync, readdirSync, rmdirSync, unlinkSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { windowsMountTreePath } from "../mount/windows-mounts";
import { hostOs } from "../tree/names";
import { liveMounts, type LiveMounts } from "./live-mounts";
// Where a path lies against the live folders' places, by its text (fence/live-mounts.ts, beside the engine's list).
export { livePlaceOf } from "./live-mounts";

/** Whether `path` (absolute, or relative to `base`) names a live folder or anything under it. Every spelling a bot may
 *  use: the absolute path (through links, in another case where the volume folds case), and on Windows `home\<Computer>\…`. */
export function inLiveFolder(path: string, base?: string, live: Pick<LiveMounts, "treePathOf" | "points"> = liveMounts, os = hostOs()): boolean {
  if (live.points().length === 0) return false;
  try {
    if (windowsMountTreePath(live, os, path) !== undefined) return true;
    return !isAbsolute(path) && base !== undefined && live.treePathOf(resolve(base, path), os) !== undefined;
  } catch {
    return true; // not judged: never entered
  }
}

/** Thrown where the engine would otherwise look at a live folder's file itself. */
export class InLiveFolder extends Error {
  constructor() {
    super("this file is on another environment, in a live folder; its files are read and written through the folder tree");
    this.name = "InLiveFolder";
  }
}

/** Removes a folder of the bot's own (its scratch folder, or a whole home's `scratch/`) as itself, never following a link,
 *  and never entering another computer's files: a live folder (known by its path, never looked at) and anything else
 *  mounted under it (a folder on another device: a mount the engine no longer lists, a leftover one) are left where they
 *  are, with the folders above them, and `log` says so in one line. A live folder is taken down when its sessions end,
 *  before any removal; this is what holds when one couldn't be. Without any mount under it, the folder is gone whole.
 *  Answers the first error's code when something in it couldn't be removed (on Windows: a program still has it open). */
export function removeOwnFolder(path: string, log?: (line: string) => void, live: Pick<LiveMounts, "isPoint" | "points"> = liveMounts, os = hostOs()): string | undefined {
  let top: ReturnType<typeof lstatSync>;
  try { top = lstatSync(path); } catch { return undefined; }
  if (top.isSymbolicLink() || !top.isDirectory()) {
    // A file, or a link removed as itself (a junction on Windows takes rmdir).
    try { unlinkSync(path); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") rmdirSync(path); }
    return undefined;
  }
  const kept: string[] = [];
  let failed: string | undefined;
  const couldnt = (e: unknown): void => { failed ??= (e as NodeJS.ErrnoException).code ?? "error"; };
  // Whether `dir` ended empty (and so may go itself).
  const empty = (dir: string): boolean => {
    let names: string[];
    try { names = readdirSync(dir); } catch { kept.push(dir); return false; }
    let all = true;
    for (const n of names) {
      const p = join(dir, n);
      if (live.points().length > 0 && live.isPoint(p, os)) { kept.push(p); all = false; continue; }
      let st: ReturnType<typeof lstatSync>;
      try { st = lstatSync(p); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") { kept.push(p); all = false; } continue; }
      if (st.isDirectory()) {
        if (st.dev !== top.dev) { kept.push(p); all = false; continue; } // something mounted here: never entered
        if (empty(p)) { try { rmdirSync(p); } catch (e) { couldnt(e); all = false; } } else all = false;
      } else {
        // A file, or a link removed as itself (a junction on Windows takes rmdir).
        try { unlinkSync(p); } catch (e) {
          const code = (e as NodeJS.ErrnoException).code;
          if (code !== "ENOENT") { try { rmdirSync(p); } catch { couldnt(e); all = false; } }
        }
      }
    }
    return all;
  };
  if (empty(path)) { try { rmdirSync(path); } catch (e) { couldnt(e); } }
  if (kept.length > 0) log?.(`${path}: left in place, with the folders above it, because another environment's files may still be mounted there (never entered or removed): ${kept.slice(0, 3).join(", ")}${kept.length > 3 ? `, and ${kept.length - 3} more` : ""}`);
  return failed;
}
