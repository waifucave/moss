// What is new in the profile read grant's containers (lane PW, srt-win patch 0008). srt-win's profile read grant is
// made once per engine start: the home's top and every folder on the way to a protected path are containers (a
// non-inheriting list entry, children granted one by one), so a folder made in one later carries no grant. At a
// command's start the engine looks at a FEW of those containers (the home's top, and the folders the tools' package
// stores and homes live in: `.cargo`, `.m2`, `.gradle`, `.nuget`, `go`, `AppData\Roaming`… `WATCHED_FOLDERS`), lists
// one level only a container whose change time moved, and when a child is new asks srt-win to grant what is new
// (`profile grant --refresh-children`): srt-win judges every child (an exclusion, a link, someone else's object), the
// engine only notices that something is there to judge. The other containers (every `AppData\Local\<app>` folder on the
// way to a browser's data, hundreds on a real machine, their logs and caches changing all the time) are not watched:
// a folder made there is readable after the engine's next start, as before (the Windows reviewer's ruling).
//  - The containers are srt-win's own record (`profile status --paths`, kind `container`), read once per grant, less
//    those not watched.
//  - New: a name the last listing didn't have; at the first look, a folder srt-win has not recorded (made between the
//    grant's plan and that look), less what the grant leaves ungranted on purpose (the temporary folder).
//  - What counts: a folder (not a link: srt-win never grants through one), or a file in a container below the top (a
//    full run grants files there; at the top only a few named ones, all there when the grant was made).
//  - A name is done once its refresh succeeded. One that failed, met another profile operation, or was past the cap is
//    looked at again at the next command, `NEW_FOLDER_TRIES` times in all.
//  - A name removed and made again is the same name: not new (a deleted and remade `.cargo\registry` waits for the
//    engine's next start).
//  - Every look is off the event loop (`fs/promises`).
//  - Never a MOSS home (`holdsMossHome`): one made while this engine runs has no exclusions recorded until its own
//    engine's grant, and granted whole it would open its secrets to this engine's commands.
import { lstat, readdir } from "node:fs/promises";
import { join, win32 } from "node:path";

export interface ChildEntry {
  readonly name: string;
  readonly dir: boolean;
  readonly link: boolean;
}

export interface ChildrenFs {
  /** The folder's change time (its last-write time: an entry made, removed or renamed in it changes it), or null. */
  stamp(dir: string): Promise<number | null>;
  /** The folder's entries, one level, links not followed; null when it can't be listed. */
  list(dir: string): Promise<readonly ChildEntry[] | null>;
  /** Whether something is at the path (lstat, links not followed); from `list` of its folder when absent. */
  exists?(path: string): Promise<boolean>;
}

export const diskChildrenFs: ChildrenFs = {
  async stamp(dir) {
    try { const st = await lstat(dir); return st.isDirectory() ? st.mtimeMs : null; } catch { return null; }
  },
  async list(dir) {
    try {
      return (await readdir(dir, { withFileTypes: true })).map((e) => ({ name: e.name, dir: e.isDirectory(), link: e.isSymbolicLink() }));
    } catch { return null; }
  },
  async exists(path) {
    try { await lstat(path); return true; } catch { return false; }
  },
};

/** What marks a MOSS home (layout.ts: the secrets file, the key file and its sealed form; the run folder with the home's own
 *  marker or beside the settings; the settings beside the sessions' records). */
const MOSS_HOME_MARKS: readonly (readonly string[])[] = [["secrets.enc"], ["secrets.key"], ["secrets.key.cred"], ["run", "settings.json"], ["settings.json", "sessions"], ["run\\home.marker"]];
/** How many folders one level inside a new folder are looked at for a MOSS home; past it, the new folder is taken for one. */
export const MOSS_HOME_LOOK_MAX = 256;
const MOSS_NAME = /^\.moss($|[-._])/i;
/** Where a name may be, or hold one level down, a MOSS home (layer 3 of rule 8d's guard, for a home no engine named in
 *  win-home-registry.ts: copied in, restored, an older build's): the folder itself or the folder in it; null when none.
 *  A dot-folder named `.moss…` (the default homes, `.moss` and `.moss-dev`, and their likes) is one by its name, whatever it
 *  holds yet; any other folder by what it holds. `failClosed` (a NEW name, before it is granted): a folder that can't be
 *  listed, or with more than `MOSS_HOME_LOOK_MAX` folders in it, counts as one (the folder itself is returned). Without it (a
 *  folder already granted, looked at again): only what can be read is judged, the first `MOSS_HOME_LOOK_MAX` folders in it.
 *  A file is none. */
export async function mossHomeIn(path: string, fs: ChildrenFs = diskChildrenFs, o: { failClosed?: boolean } = {}): Promise<string | null> {
  const failClosed = o.failClosed ?? true;
  if (MOSS_NAME.test(win32.basename(plain(path)))) return path;
  const entries = await fs.list(path);
  if (entries === null) return failClosed && (await fs.stamp(path)) !== null ? path : null;
  const has = async (dir: string, names: readonly ChildEntry[] | null, n: string): Promise<boolean> => {
    if (names !== null && !n.includes("\\")) return names.some((e) => e.name.toLowerCase() === n);
    if (fs.exists !== undefined) return fs.exists(join(dir, ...n.split("\\")));
    const parts = n.split("\\");
    const l = await fs.list(join(dir, ...parts.slice(0, -1)));
    return l !== null && l.some((e) => e.name.toLowerCase() === parts[parts.length - 1]);
  };
  const marked = async (dir: string, names: readonly ChildEntry[] | null): Promise<boolean> => {
    for (const set of MOSS_HOME_MARKS) {
      let all = true;
      for (const n of set) if (!(await has(dir, names, n))) { all = false; break; }
      if (all) return true;
    }
    return false;
  };
  if (await marked(path, entries)) return path;
  const inner = entries.filter((e) => e.dir && !e.link);
  if (inner.length > MOSS_HOME_LOOK_MAX && failClosed) return path;
  for (const e of inner.slice(0, MOSS_HOME_LOOK_MAX)) {
    const at = join(path, e.name);
    if (MOSS_NAME.test(e.name) || (await marked(at, null))) return at;
  }
  return null;
}
/** Whether a NEW name may be, or hold, a MOSS home (`mossHomeIn`, failing closed). */
export async function holdsMossHome(path: string, fs: ChildrenFs = diskChildrenFs): Promise<boolean> {
  return (await mossHomeIn(path, fs)) !== null;
}

/** The folders under the home whose new children are looked at (with the home itself): where the tools' package stores
 *  and homes live, each one only when srt-win made it a container. Paths relative to the home, `/`-separated. */
export const WATCHED_FOLDERS: readonly string[] = [
  // The stores' parents: Cargo's registry, Maven's repository, Gradle's caches, NuGet's packages, Go's module cache,
  // pip's user base (`AppData\Roaming\Python`) and the folders on the way to them.
  ".cargo", ".m2", ".gradle", ".nuget", "go", "go/pkg", "AppData", "AppData/Roaming",
  // The tool homes MOSS knows by name (`WELL_KNOWN_TOOL_HOMES`, win-tool-env.ts).
  ".rustup", ".dotnet", ".bun", ".nvm", ".pyenv", ".volta", ".deno", ".jdks", ".sdkman", ".conda", ".pnpm-store", "scoop",
  "anaconda3", "miniconda3",
];

/** How many looks a new name gets when its refresh doesn't succeed (a failure, srt-win busy, past the cap). */
export const NEW_FOLDER_TRIES = 3;

const plain = (p: string) => p.replace(/^\\\\\?\\/, "");
const key = (p: string) => plain(p).replace(/[\\/]+$/, "").replace(/\//g, "\\").toLowerCase();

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

/** One engine's view of the watched containers: each one's change time and the names it has seen. */
export class NewFolderWatch {
  private readonly seen = new Map<string, { path: string; stamp: number | null; names: Set<string> }>();
  /** New names whose refresh is still owed, by their folded path: how many looks they had. */
  private readonly pending = new Map<string, { path: string; tries: number }>();
  private readonly watched: Set<string>;
  private seededOnce = false;

  constructor(private readonly home: string, private readonly fs: ChildrenFs = diskChildrenFs) {
    this.watched = new Set([key(home), ...WATCHED_FOLDERS.map((f) => key(win32.join(home, ...f.split("/"))))]);
  }

  get seeded(): boolean { return this.seededOnce; }

  /** Forget every container (the grant was made again): the next `seed` starts over. */
  reset(): void { this.seen.clear(); this.pending.clear(); this.seededOnce = false; }

  /** Whether srt-win's container `dir` is one this watch looks at. */
  watches(dir: string): boolean { return this.watched.has(key(dir)); }

  /** Take srt-win's record: list each watched container not seen yet, and say what is in one that srt-win hasn't
   *  recorded (with what is still owed). */
  async seed(rec: { containers: readonly string[]; recorded: ReadonlySet<string>; ungranted: readonly string[] }): Promise<string[]> {
    const skip = new Set(rec.ungranted.map(key));
    const fresh: string[] = [];
    for (const c of rec.containers) {
      if (!this.watches(c) || this.seen.has(key(c))) continue;
      const stamp = await this.fs.stamp(c);
      const entries = await this.fs.list(c);
      if (entries === null) continue;
      this.seen.set(key(c), { path: c, stamp, names: new Set(entries.map((e) => e.name.toLowerCase())) });
      for (const e of entries) {
        const full = join(c, e.name);
        if (this.counts(c, e) && !rec.recorded.has(key(full)) && !skip.has(key(full))) fresh.push(full);
      }
    }
    this.seededOnce = true;
    return this.withPending(fresh);
  }

  /** At a command's start: each watched container's change time; one that changed is listed again, and its new names
   *  that count are returned, with what is still owed. */
  async check(): Promise<string[]> {
    const fresh: string[] = [];
    for (const [k, c] of this.seen) {
      const stamp = await this.fs.stamp(c.path);
      if (stamp !== null && stamp === c.stamp) continue;
      const entries = stamp === null ? null : await this.fs.list(c.path);
      if (entries === null) { this.seen.set(k, { ...c, stamp: null }); continue; }
      const names = new Set(entries.map((e) => e.name.toLowerCase()));
      for (const e of entries) if (!c.names.has(e.name.toLowerCase()) && this.counts(c.path, e)) fresh.push(join(c.path, e.name));
      this.seen.set(k, { path: c.path, stamp, names });
    }
    return this.withPending(fresh);
  }

  /** The refresh of `paths` didn't succeed (or they were past the cap): each is looked at again at the next look,
   *  `NEW_FOLDER_TRIES` times in all. Returns the ones given up on (readable after the engine's next start). */
  owe(paths: readonly string[]): string[] {
    const given: string[] = [];
    for (const p of paths) {
      const tries = (this.pending.get(key(p))?.tries ?? 0) + 1;
      if (tries >= NEW_FOLDER_TRIES) { this.pending.delete(key(p)); given.push(p); } else this.pending.set(key(p), { path: p, tries });
    }
    return given;
  }

  /** `paths` were past one refresh's cap: owed to the next look, without counting a try. */
  defer(paths: readonly string[]): void {
    for (const p of paths) this.pending.set(key(p), { path: p, tries: this.pending.get(key(p))?.tries ?? 0 });
  }

  /** The refresh of `paths` succeeded: nothing more is owed for them. */
  settled(paths: readonly string[]): void { for (const p of paths) this.pending.delete(key(p)); }

  /** How many containers are watched. */
  get size(): number { return this.seen.size; }

  private withPending(fresh: readonly string[]): string[] {
    const out = new Map<string, string>();
    for (const p of this.pending.values()) out.set(key(p.path), p.path);
    for (const p of fresh) out.set(key(p), p);
    return [...out.values()];
  }

  private counts(container: string, e: ChildEntry): boolean {
    if (e.link) return false;
    return e.dir || key(container) !== key(this.home);
  }
}
