// The computers unit's key hand-over rows: what the harness knows about whether Beta has accepted Alpha's new MOSS key,
// and the pid lines the reinstall row prints.
import { readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** The pid recorded in the lock file of one session (`<session>.lock` in a `projects/<project>` folder under `dir`), as text: "no lock file" when none. */
export function sessionLockPid(dir: string, sessionId: string, depth = 10): string {
  const found = (d: string, left: number): string | undefined => {
    if (left < 0) return undefined;
    let entries: import("node:fs").Dirent[];
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { return undefined; }
    // the runtime keeps a session's lock at <store>/projects/<project>/<session>.lock
    for (const e of entries) if (e.isFile() && e.name === `${sessionId}.lock` && basename(dirname(d)) === "projects") return join(d, e.name);
    for (const e of entries) if (e.isDirectory() && !e.isSymbolicLink() && e.name !== "node_modules") { const f = found(join(d, e.name), left - 1); if (f !== undefined) return f; }
    return undefined;
  };
  const file = found(dir, depth);
  if (file === undefined) return "no lock file";
  try {
    const pid = (JSON.parse(readFileSync(file, "utf8")) as { pid?: unknown }).pid;
    return typeof pid === "number" && Number.isSafeInteger(pid) ? String(pid) : "no pid in the lock file";
  } catch { return "lock file unreadable"; }
}

/** Whether Beta has accepted the new key: open from the start of the hand-over row until Beta's yes shows. */
export class KeyHandover {
  private open = false;
  begin(): void { this.open = true; }
  accepted(): void { this.open = false; }
  /** The one line a row that needs Beta to hold the new key reports instead of running, naming the first failure. */
  skipLine(handoverRow: number, firstFailure: string | undefined): string | undefined {
    if (!this.open) return undefined;
    return `skipped: depends on step ${handoverRow} (Beta never accepted Alpha's new key): ${firstFailure ?? "that step did not finish"}`;
  }
}
