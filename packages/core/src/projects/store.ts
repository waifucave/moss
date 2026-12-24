// What the person says about their coding projects, one record per project (its id is its main session's): one file,
// `<home>/settings/projects.json`, written whole and atomically as the other settings files are.
//
// Why a store of its own and not fields on the main session's log or meta: only the environment that runs a session writes those,
// but a project is renamed, pinned and described from any of the person's environments, its own away or not. So the records live
// beside the settings, out of every bot's reach, and travel on a signed record stream of their own (`sync.ts`), where the later
// write on the shared clock wins. The session icons are kept the same way (sessions/session-icons.ts).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ProjectRecord, SessionId, type ProjectPatch } from "@waifucave/moss-protocol";
import { Listeners } from "../contracts/common";
import { writeJsonAtomic } from "../sessions/atomic-file";

export const projectsPath = (home: string): string => join(home, "settings", "projects.json");

/** What of an edit is the record's: the icon is the main session's (`SessionIcons`). */
export type RecordPatch = Omit<ProjectPatch, "icon"> & { finishedAt?: number };

export class ProjectStore {
  readonly #path: string;
  #map: Map<string, ProjectRecord> | undefined;
  readonly #watchers = new Listeners<string>();

  constructor(path: string) { this.#path = path; }

  /** The file's records. A missing file holds none; one that can't be read THROWS while nothing was read before (the stream must
   *  never take an unreadable store for "every project removed"); once read, the last good read stands. */
  #read(): Map<string, ProjectRecord> {
    if (this.#map !== undefined) return this.#map;
    const map = new Map<string, ProjectRecord>();
    if (existsSync(this.#path)) {
      const v: unknown = JSON.parse(readFileSync(this.#path, "utf8"));
      if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error("projects: not an object");
      for (const [id, raw] of Object.entries(v)) {
        const r = ProjectRecord.safeParse(raw);
        if (SessionId.safeParse(id).success && r.success) map.set(id, r.data);
      }
    }
    this.#map = map;
    return map;
  }

  /** A project's record, or undefined (none, or the file can't be read). */
  get(id: string): ProjectRecord | undefined {
    try { return this.#read().get(id); } catch { return undefined; }
  }

  /** For the sync stream: a store that was never readable throws. */
  read(id: string): ProjectRecord | undefined { return this.#read().get(id); }
  list(): string[] { return [...this.#read().keys()].sort(); }

  /** Writes (or, for undefined, removes) a project's record; true when that changed anything. */
  put(id: string, record: ProjectRecord | undefined): boolean {
    const map = this.#read();
    if (Bun.deepEquals(map.get(id), record)) return false;
    const next = new Map(map);
    if (record === undefined) next.delete(id);
    else next.set(id, record);
    writeJsonAtomic(this.#path, Object.fromEntries([...next].sort(([a], [b]) => (a < b ? -1 : 1))), { mode: 0o600 });
    this.#map = next;
    this.#watchers.emit(id);
    return true;
  }

  /** Changes the fields an edit names; `null` and an empty text take one out. False for a project not known here. */
  edit(id: string, patch: RecordPatch, now: number): boolean {
    const was = this.#read().get(id);
    if (was === undefined) return false;
    const next: Record<string, unknown> = { ...was };
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) continue;
      const value = typeof v === "string" ? v.trim() : v;
      if (value === null || value === "" || value === false || (Array.isArray(value) && value.length === 0)) delete next[k];
      else next[k] = value;
    }
    if (Bun.deepEquals(next, was)) return true;
    this.put(id, ProjectRecord.parse({ ...next, updatedAt: now }));
    return true;
  }

  /** Called with a project's id after its record changed here (an edit, or one from another environment). */
  watch(fn: (id: string) => void): () => void { return this.#watchers.add(fn); }
}
