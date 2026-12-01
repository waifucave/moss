// What is new in the profile read grant's containers (lane PW, srt-win patch 0008). srt-win's profile read grant is
// made once per engine start: the home's top and every folder on the way to a protected path are containers (a
// non-inheriting list entry, children granted one by one), so a folder made in one later (a tool's first package
// store in `.cargo` or `AppData\Roaming`, a new folder at the top of the home) carries no grant. At a command's start
// the engine looks at each container's change time, lists one level only a container that changed, and when a child
// is new asks srt-win to grant what is new (`profile grant --refresh-children`): srt-win judges every child (an
// exclusion, a link, someone else's object), the engine only notices that something is there to judge.
//  - The containers are srt-win's own record (`profile status --paths`, kind `container`), read once per grant.
//  - New: a name the last listing didn't have; at the first listing, a folder srt-win has not recorded (made between
//    the grant's plan and that listing), less what the grant leaves ungranted on purpose (the temporary folder).
//  - What counts: a folder (not a link: srt-win never grants through one), or a file in a container below the top (a
//    full run grants files there; at the top only a few named ones, all there when the grant was made).
//  - A name removed and made again is the same name: not new (the next engine start grants it again).
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";

export interface ChildEntry {
  readonly name: string;
  readonly dir: boolean;
  readonly link: boolean;
}

export interface ChildrenFs {
  /** The folder's change time (its last-write time: an entry made, removed or renamed in it changes it), or null. */
  stamp(dir: string): number | null;
  /** The folder's entries, one level, links not followed; null when it can't be listed. */
  list(dir: string): readonly ChildEntry[] | null;
}

export const diskChildrenFs: ChildrenFs = {
  stamp(dir) {
    try { const st = lstatSync(dir); return st.isDirectory() ? st.mtimeMs : null; } catch { return null; }
  },
  list(dir) {
    try {
      return readdirSync(dir, { withFileTypes: true }).map((e) => ({ name: e.name, dir: e.isDirectory(), link: e.isSymbolicLink() }));
    } catch { return null; }
  },
};

const plain = (p: string) => p.replace(/^\\\\\?\\/, "");
const key = (p: string) => plain(p).replace(/[\\/]+$/, "").toLowerCase();

/** srt-win's record, from `profile status --paths`: its containers, every path it recorded and what it leaves
 *  ungranted on purpose. Null unless the grant is `current`. */
export function parseRecordedPaths(stdout: string): { containers: string[]; recorded: Set<string>; ungranted: string[] } | null {
  try {
    const o = JSON.parse(stdout.trim().split(/\r?\n/).pop() ?? "") as { state?: unknown; paths?: unknown; ungranted_only?: unknown };
    if (o.state !== "current" || !Array.isArray(o.paths)) return null;
    const containers: string[] = [];
    const recorded = new Set<string>();
    for (const p of o.paths) {
      if (typeof p !== "object" || p === null) continue;
      const { path, kind } = p as { path?: unknown; kind?: unknown };
      if (typeof path !== "string") continue;
      recorded.add(key(path));
      if (kind === "container") containers.push(plain(path));
    }
    const ungranted = Array.isArray(o.ungranted_only) ? o.ungranted_only.filter((u): u is string => typeof u === "string").map(plain).filter((u) => !/[*?]/.test(u)) : [];
    return { containers, recorded, ungranted };
  } catch { return null; }
}

/** One engine's view of the containers: each one's change time and names when last listed. */
export class NewFolderWatch {
  private readonly seen = new Map<string, { path: string; stamp: number | null; names: Set<string> }>();
  private seededOnce = false;

  constructor(private readonly home: string, private readonly fs: ChildrenFs = diskChildrenFs) {}

  get seeded(): boolean { return this.seededOnce; }

  /** Forget every container (the grant was made again): the next `seed` starts over. */
  reset(): void { this.seen.clear(); this.seededOnce = false; }

  /** Take srt-win's record: list each container not seen yet, and say what is in one that srt-win hasn't recorded. */
  seed(rec: { containers: readonly string[]; recorded: ReadonlySet<string>; ungranted: readonly string[] }): string[] {
    const skip = new Set(rec.ungranted.map(key));
    const fresh: string[] = [];
    for (const c of rec.containers) {
      if (this.seen.has(key(c))) continue;
      const stamp = this.fs.stamp(c);
      const entries = this.fs.list(c);
      if (entries === null) continue;
      this.seen.set(key(c), { path: c, stamp, names: new Set(entries.map((e) => e.name.toLowerCase())) });
      for (const e of entries) {
        const full = join(c, e.name);
        if (this.counts(c, e) && !rec.recorded.has(key(full)) && !skip.has(key(full))) fresh.push(full);
      }
    }
    this.seededOnce = true;
    return fresh;
  }

  /** At a command's start: each container's change time; one that changed is listed again, and its new names that
   *  count are returned. */
  check(): string[] {
    const fresh: string[] = [];
    for (const [k, c] of this.seen) {
      const stamp = this.fs.stamp(c.path);
      if (stamp !== null && stamp === c.stamp) continue;
      const entries = stamp === null ? null : this.fs.list(c.path);
      if (entries === null) { this.seen.set(k, { ...c, stamp: null }); continue; }
      const names = new Set(entries.map((e) => e.name.toLowerCase()));
      for (const e of entries) if (!c.names.has(e.name.toLowerCase()) && this.counts(c.path, e)) fresh.push(join(c.path, e.name));
      this.seen.set(k, { path: c.path, stamp, names });
    }
    return fresh;
  }

  /** How many containers are watched. */
  get size(): number { return this.seen.size; }

  private counts(container: string, e: ChildEntry): boolean {
    if (e.link) return false;
    return e.dir || key(container) !== key(this.home);
  }
}
