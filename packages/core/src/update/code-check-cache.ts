// The home's engine copy is checked against its code requirement (`codesign --verify --strict`, which reads every byte of each file)
// before an app starts it, at every start (engine-install-command.ts: `intact` and `unsafe`). Those files change only when an engine
// is placed, so a check that passed is recorded with the file's identity as it was (size, mtime, ctime, inode, device) and the placed
// copy's release and build (the install marker); the next start runs the check again only when anything of that differs: a file
// changed, moved or replaced, a new install (a new marker), another requirement, or no record. A failed check is never recorded.
// The record sits beside the copy itself (`<home>/bin/`), where the engine and the apps write and bots don't.
import { lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { CodeCheck } from "./engine-copy";

export const CODE_CHECKS_FILE = ".code-checks.json";
const MAX_RECORD_BYTES = 64 * 1024;

interface FileIdentity { size: number; mtimeMs: number; ctimeMs: number; ino: number; dev: number }
interface CheckRecord { v: 1; copy: string; files: Record<string, FileIdentity & { requirement: string }> }

function identityOf(path: string): FileIdentity | undefined {
  try {
    const st = lstatSync(path);
    if (!st.isFile()) return undefined;
    return { size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, ino: st.ino, dev: st.dev };
  } catch {
    return undefined;
  }
}

function readRecord(path: string, copy: string): CheckRecord {
  const empty: CheckRecord = { v: 1, copy, files: {} };
  try {
    if (lstatSync(path).size > MAX_RECORD_BYTES) return empty;
    const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<CheckRecord> | null;
    if (raw === null || typeof raw !== "object" || raw.v !== 1 || raw.copy !== copy || typeof raw.files !== "object" || raw.files === null) return empty;
    return { v: 1, copy, files: raw.files };
  } catch {
    return empty;
  }
}

/**
 * `check`, run only when its pass isn't already recorded for this very file (`recordPath`) as it is now, for this placed copy
 * (`copy()`: the marker's release and build, or undefined when there is none, which records nothing and checks every time).
 */
export function cachedCodeCheck(check: CodeCheck, recordPath: string, copy: () => string | undefined): CodeCheck {
  return (path, requirement) => {
    const which = copy();
    const before = identityOf(path);
    if (which === undefined || before === undefined) return check(path, requirement);
    const record = readRecord(recordPath, which);
    const seen = record.files[path];
    if (seen !== undefined && seen.requirement === requirement && seen.size === before.size && seen.mtimeMs === before.mtimeMs
      && seen.ctimeMs === before.ctimeMs && seen.ino === before.ino && seen.dev === before.dev) return true;
    const ok = check(path, requirement);
    // Recorded only when it passed and the file didn't change while it was read.
    const after = identityOf(path);
    if (ok && after !== undefined && JSON.stringify(after) === JSON.stringify(before)) {
      record.files[path] = { ...before, requirement };
      try {
        mkdirSync(dirname(recordPath), { recursive: true });
        const tmp = `${recordPath}.${process.pid}.tmp`;
        writeFileSync(tmp, JSON.stringify(record), { mode: 0o600 });
        renameSync(tmp, recordPath);
      } catch {
        /* no record: the next start checks again */
      }
    }
    return ok;
  };
}
