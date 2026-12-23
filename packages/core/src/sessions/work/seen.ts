// Which files of a session's changes the person has seen (`session.markSeen`), kept by the computer that runs the session:
// one small file, `<home>/settings/seen-changes.json`, a mark per file (`SessionDiffFile.mark`), so a file that changes again
// reads as not seen by itself. The sessions looked at longest ago go first past the bound.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { SessionDiff } from "@waifucave/moss-protocol";
import { writeJsonAtomic } from "../atomic-file";

const SESSIONS_MAX = 200;
const FILES_MAX = 500;

export class SeenChanges {
  readonly #path: string;
  #map: Map<string, Map<string, string>> | undefined;

  constructor(home: string) {
    this.#path = join(home, "settings", "seen-changes.json");
  }

  #read(): Map<string, Map<string, string>> {
    if (this.#map !== undefined) return this.#map;
    const map = new Map<string, Map<string, string>>();
    try {
      const v: unknown = existsSync(this.#path) ? JSON.parse(readFileSync(this.#path, "utf8")) : {};
      if (typeof v === "object" && v !== null) for (const [id, files] of Object.entries(v)) {
        if (typeof files === "object" && files !== null) map.set(id, new Map(Object.entries(files).filter((e): e is [string, string] => typeof e[1] === "string")));
      }
    } catch { /* a file that doesn't read: nothing is seen yet */ }
    return (this.#map = map);
  }

  set(session: string, path: string, mark: string, seen: boolean): void {
    const map = this.#read();
    const files = map.get(session) ?? new Map<string, string>();
    files.delete(path);
    if (seen) files.set(path, mark);
    while (files.size > FILES_MAX) files.delete(files.keys().next().value!);
    map.delete(session);
    if (files.size > 0) map.set(session, files);
    while (map.size > SESSIONS_MAX) map.delete(map.keys().next().value!);
    writeJsonAtomic(this.#path, Object.fromEntries([...map].map(([id, f]) => [id, Object.fromEntries(f)])), { mode: 0o600 });
  }

  /** The changes, each file the person has seen as it is now marked so. */
  mark(session: string, diff: SessionDiff): SessionDiff {
    const files = this.#read().get(session);
    if (files === undefined) return diff;
    return { ...diff, files: diff.files.map((f) => (f.mark !== undefined && files.get(f.path) === f.mark ? { ...f, seen: true } : f)) };
  }
}
