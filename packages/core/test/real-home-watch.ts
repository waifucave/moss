// The preload's watch on the account's real home: a test process must create nothing there. At the start it records which of the places the fence makes first
// (every folder on the way to a run-later or agent-settings entry) exist; at exit, anything new is named on stderr and the
// process exits 1, so a test that draws a sandbox against the real home fails the suite instead of leaving folders in a developer's home.
import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { dirname } from "node:path";
import { agentConfigPaths, autoRunPaths } from "../src/contracts/fence";
import { accountHomeFolders } from "../src/fence/real-home-guard";
import { systemRecordsDir } from "../src/mount/engine-records";

/** What the real per-user engine records folder holds now: each record's name and size and modified time ("" when the
 *  folder isn't there). */
export function recordsSnapshot(dir: string | undefined): string {
  if (dir === undefined) return "";
  try {
    return readdirSync(dir).sort().map((n) => { try { const st = lstatSync(`${dir}/${n}`); return `${n}:${st.size}:${st.mtimeMs}`; } catch { return `${n}:?`; } }).join("|") || "(empty)";
  } catch { return ""; }
}

/** The preload's watch on the REAL engine records folder (condition 20): a test process changes nothing there. At exit,
 *  any change (a record written, replaced or removed, the folder made) is named and the process exits 1. */
export function watchRealEngineRecords(): void {
  const dir = systemRecordsDir(process.platform === "darwin" ? "macos" : process.platform === "linux" ? "linux" : "windows");
  if (dir === undefined) return;
  const before = recordsSnapshot(dir);
  process.on("exit", (code) => {
    const after = recordsSnapshot(dir);
    if (after === before) return;
    process.stderr.write(`\nengine-records guard: this test process changed the real engine records folder ${dir} (before: ${before || "absent"}; after: ${after || "absent"})\n(a test engine keeps its records in the preload's folder)\n`);
    if (code === 0) process.exitCode = 1;
  });
}

export function watchedNames(home: string): string[] {
  const out = new Set<string>();
  for (const os of ["macos", "linux"] as const) {
    for (const d of [...autoRunPaths(os, home), ...agentConfigPaths(os, home)]) {
      if (d.includes("*")) continue;
      for (let p = d; p.startsWith(`${home}/`); p = dirname(p)) out.add(p);
    }
  }
  return [...out].sort();
}

export function existing(names: readonly string[]): Set<string> {
  const have = new Set<string>();
  for (const n of names) { try { lstatSync(n); have.add(n); } catch { /* absent */ } }
  return have;
}

/** What is there now that was not at the start, among the watched places, and is an EMPTY folder or an empty file: what the fence's makers leave (a tool that
 *  made `~/.config` for its own reasons fills it, and is not named). */
export function newlyMade(home: string, before: ReadonlySet<string>): string[] {
  const now = existing(watchedNames(home));
  const empty = (n: string): boolean => {
    try { const st = lstatSync(n); return st.isDirectory() ? readdirSync(n).length === 0 : st.isFile() && st.size === 0; } catch { return false; }
  };
  return [...now].filter((n) => !before.has(n) && empty(n)).sort();
}

export function watchRealHome(): void {
  let home: string;
  try { home = realpathSync(accountHomeFolders()[0] ?? ""); } catch { return; }
  if (home === "/" || home === "") return;
  const before = existing(watchedNames(home));
  process.on("exit", (code) => {
    const made = newlyMade(home, before);
    if (made.length === 0) return;
    process.stderr.write(`\nreal-home guard: this test process made ${made.length} name(s) in the account's real home: ${made.slice(0, 20).join(", ")}${made.length > 20 ? ", …" : ""}\n(a test that draws a sandbox must be given a throwaway home)\n`);
    if (code === 0) process.exitCode = 1;
  });
}
