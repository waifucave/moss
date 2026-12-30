// The plugin processes' temp folders (`<home>/run/plugin-tmp/<process>/`, each a plugin process's `TMPDIR`) are cleared
// once at the engine's start, before any plugin process starts: what a process left there (a file it handed back by path
// that nothing took, a download it never finished) is not kept across a start. Each process's folder stays, empty.
// Nothing is followed: every entry is looked at with `lstat` and a link is removed itself; the walk never leaves
// `run/plugin-tmp`, and no recursive remove is used.
import { lstatSync, readdirSync, rmdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { HELD_PREFIX } from "../computers/held-files";

const DEPTH_MAX = 64;

/** Removes what is inside `dir` (its entries, and theirs), keeping `dir`. Returns how many entries went. */
function empty(dir: string, depth: number, log?: (line: string) => void): number {
  let removed = 0;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return 0;
  }
  for (const name of names) {
    const path = join(dir, name);
    try {
      const st = lstatSync(path);
      // A file a tool made that waits for room in its session's outputs folder (`computers/held-files.ts`): a file of the process's folder itself, nothing else.
      if (depth === 0 && name.startsWith(HELD_PREFIX) && st.isFile()) continue;
      if (st.isDirectory() && !st.isSymbolicLink()) {
        if (depth >= DEPTH_MAX) {
          log?.("[plugin-tmp] a folder nested deeper than the limit was left");
          continue;
        }
        removed += empty(path, depth + 1, log);
        rmdirSync(path);
      } else {
        unlinkSync(path);
      }
      removed++;
    } catch {
      /* left; the next start tries again */
    }
  }
  return removed;
}

/** Clears every plugin process's temp folder under `<home>/run/plugin-tmp/`. Returns how many entries were removed. */
export function clearPluginTemp(home: string, log?: (line: string) => void): number {
  const root = join(home, "run", "plugin-tmp");
  try {
    const st = lstatSync(root);
    if (!st.isDirectory() || st.isSymbolicLink()) return 0;
  } catch {
    return 0;
  }
  let removed = 0;
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return 0;
  }
  for (const name of names) {
    const dir = join(root, name);
    try {
      const st = lstatSync(dir);
      // A link or a plain file where a process's folder belongs: removed itself (a link is never followed).
      if (!st.isDirectory() || st.isSymbolicLink()) {
        unlinkSync(dir);
        removed++;
        continue;
      }
    } catch {
      continue;
    }
    removed += empty(dir, 0, log);
  }
  if (removed > 0) log?.(`[plugin-tmp] cleared ${removed} leftover item(s) in the plugin processes' temp folders`);
  return removed;
}
