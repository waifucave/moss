// THE ENGINE'S LIVE MOUNTS (the cross-computer mount, lane XC's slice c): another computer's files at
// `<scratch>/home/<Computer>/` in a bot's own environment. Nothing the engine depends on may enter one: a walk there
// could stall on the link (the helper answers within its deadline, but a walk makes thousands of calls), and its files
// are judged by the computer that holds them, not by this computer's deny patterns. So every walker asks here before
// it descends, by the exact path, before touching the disk under it:
//   * MOSS's repository-config scan (`gitRunLaterPlaces`, approvals/ordinary-paths.ts);
//   * the agent runtime's walks (the pattern walk, Glob and Grep) through `HostCodeProtection.walkStops`, which the
//     engine fills from `points()`;
//   * the file tools: a path under a mount is routed to the computer that holds it (`tree/route.ts`, `treePathOf`),
//     never read through the kernel by the engine.
// Only a mount the engine itself made and holds live is listed: a folder of the same name that isn't one is ordinary.
import { existsSync, lstatSync, readlinkSync, realpathSync } from "node:fs";
import { lstat, readlink } from "node:fs/promises";
import { isAbsolute, join, resolve, sep } from "node:path";
import type { Os } from "@waifucave/moss-protocol";
import { diskName, foldName, pathKey, pathWithin } from "./fold";

export interface LiveMount {
  /** The mount point's real path: `<scratch>/home/<computer>`. */
  point: string;
  /** The other computer, as the folder tree names it. */
  computer: string;
  /** The session whose environment it is in. */
  session: string;
}

export class LiveMounts {
  readonly #by = new Map<string, LiveMount>();
  readonly #watchers = new Set<() => void>();
  #revision = 0;

  add(m: LiveMount): void {
    this.#by.set(m.point, m);
    this.#changed();
  }

  remove(point: string): void {
    if (this.#by.delete(point)) this.#changed();
  }

  /** Called after every add and remove (the runtime's walk stops pushed to the live Workers). */
  watch(fn: () => void): () => void {
    this.#watchers.add(fn);
    return () => { this.#watchers.delete(fn); };
  }

  #changed(): void {
    this.#revision++;
    for (const fn of this.#watchers) { try { fn(); } catch { /* a watcher never fails a mount's add or remove */ } }
  }

  /** Changes with every add and remove (the runtime's walk stops are pushed again on a change). */
  get revision(): number {
    return this.#revision;
  }

  points(): string[] {
    return [...this.#by.keys()];
  }

  /** Whether `path` is a live mount point, compared as the volume compares names (case folded on macOS and
   *  Windows); by path only, never touching the disk. */
  isPoint(path: string, os?: Os): boolean {
    if (this.#by.has(path)) return true;
    if (os === undefined || os === "linux" || this.#by.size === 0) return false;
    const k = pathKey(path, os);
    for (const p of this.#by.keys()) if (pathKey(p, os) === k) return true;
    return false;
  }

  /** The live mount that holds `path` (the point itself or under it). */
  holding(path: string, os: Os): LiveMount | undefined {
    for (const m of this.#by.values()) if (pathWithin(path, m.point, os)) return m;
    return undefined;
  }

  /** `path` (absolute) under a live mount as its tree path, `home/<computer>/…`; undefined when no mount holds it.
   *  The path is followed component by component on THIS disk (links resolved, case as the volume compares it) and the
   *  walk stops the moment it reaches a mount point, so a path that reaches a mount through a link, or spelt in
   *  another case on macOS, is still known, and nothing under a mount is ever looked at. */
  treePathOf(path: string, os: Os, fs: { lstat(p: string): { isSymbolicLink(): boolean } ; readlink(p: string): string } = REAL_FS): string | undefined {
    if (this.#by.size === 0 || !isAbsolute(path)) return undefined;
    const parts = resolve(path).split(sep).filter((s) => s !== "");
    let cur = resolve(path).startsWith(sep) ? sep : "";
    if (os === "windows") cur = "";
    let hops = 0;
    for (let i = 0; i < parts.length; i++) {
      const next = cur === "" ? `${parts[i]!}${sep}` : join(cur, parts[i]!);
      const m = this.#pointAt(next, os);
      if (m !== undefined) {
        const rest = parts.slice(i + 1).join("/");
        return rest === "" ? `home/${m.computer}` : `home/${m.computer}/${rest}`;
      }
      let link = false;
      try { link = fs.lstat(next).isSymbolicLink(); } catch { link = false; } // missing or unreadable here: no link to follow, taken as spelt
      if (link) {
        if (++hops > 40) return undefined;
        const target = resolve(cur === "" ? next : cur, fs.readlink(next));
        parts.splice(0, i + 1, ...target.split(sep).filter((s) => s !== ""));
        cur = target.startsWith(sep) ? sep : "";
        i = -1;
        continue;
      }
      cur = next;
    }
    return undefined;
  }

  /** `treePathOf` off the event loop: the same walk component by component, stopping at a mount point without touching it,
   *  with each `lstat` and `readlink` waiting on the disk without holding the loop. */
  async treePathOfAsync(path: string, os: Os, fs: { lstat(p: string): Promise<{ isSymbolicLink(): boolean }>; readlink(p: string): Promise<string> } = REAL_FS_ASYNC): Promise<string | undefined> {
    if (this.#by.size === 0 || !isAbsolute(path)) return undefined;
    const parts = resolve(path).split(sep).filter((s) => s !== "");
    let cur = resolve(path).startsWith(sep) ? sep : "";
    if (os === "windows") cur = "";
    let hops = 0;
    for (let i = 0; i < parts.length; i++) {
      const next = cur === "" ? `${parts[i]!}${sep}` : join(cur, parts[i]!);
      const m = this.#pointAt(next, os);
      if (m !== undefined) {
        const rest = parts.slice(i + 1).join("/");
        return rest === "" ? `home/${m.computer}` : `home/${m.computer}/${rest}`;
      }
      let link = false;
      try { link = (await fs.lstat(next)).isSymbolicLink(); } catch { link = false; }
      if (link) {
        if (++hops > 40) return undefined;
        const target = resolve(cur === "" ? next : cur, await fs.readlink(next));
        parts.splice(0, i + 1, ...target.split(sep).filter((s) => s !== ""));
        cur = target.startsWith(sep) ? sep : "";
        i = -1;
        continue;
      }
      cur = next;
    }
    return undefined;
  }

  #pointAt(path: string, os: Os): LiveMount | undefined {
    const direct = this.#by.get(path);
    if (direct !== undefined) return direct;
    if (os === "linux") return undefined;
    const k = pathKey(path, os);
    for (const m of this.#by.values()) if (pathKey(m.point, os) === k) return m;
    return undefined;
  }
}

const REAL_FS = { lstat: (p: string) => lstatSync(p), readlink: (p: string) => readlinkSync(p) };
const REAL_FS_ASYNC = { lstat: (p: string) => lstat(p), readlink: (p: string) => readlink(p) };

/** The engine's one set. */
export const liveMounts = new LiveMounts();

/** Which computer's live folder `path` is in, by its text alone (never the disk, never the engine's list: a folder whose
 *  mount ended is still named): `<scratch>/home/<computer>` or anything under it, absolute or relative to the scratch
 *  folder (`home/Beta/x`, and on Windows `home\Beta\x`). `scratches`: the scratch folder as the session names it and as it
 *  really is (a temp folder behind a link). `computers`: the names to match, compared as the volume compares names (case
 *  folded on macOS and Windows); the answer is the computer's own spelling. Undefined for a path elsewhere, one that
 *  names no computer in `computers`, or a `~` or drive-relative path. */
export function liveFolderOf(path: string, scratches: readonly string[], os: Os, computers: readonly string[]): string | undefined {
  if (path.startsWith("~")) return undefined;
  const written = pathKey(path, os);
  if (written.startsWith("?rel:") && /^\?rel:[a-z]:/.test(written)) return undefined;
  for (const scratch of scratches) {
    const root = pathKey(scratch, os);
    if (root.startsWith("?rel:")) continue;
    const key = written.startsWith("?rel:") ? pathKey(`${scratch}${os === "windows" ? "\\" : "/"}${path}`, os) : written;
    const top = `${root.replace(/\/+$/, "")}/home/`;
    if (!key.startsWith(top)) continue;
    const name = key.slice(top.length).split("/")[0] ?? "";
    if (name === "") continue;
    const found = computers.find((n) => (os === "linux" ? n === name : foldName(diskName(n, os)) === name));
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Where `path` lies against the PLACES of the live folders, by its text alone (never by the disk, never by the engine's
 *  list, which a mount made before a restart or not yet recorded is missing from): "home" for a scratch folder's `home/`
 *  itself (`<MOSS home>/scratch/<bot>/home`, `scratch/_/<id>/home`), "point" for a folder in it (`home/<Computer>`: another
 *  computer's live folder, or a leftover of the bot's own, read-only to it) and "inside" for anything under one; undefined
 *  elsewhere. Compared as the volume compares names, `..` resolved; the MOSS home as given and as it really is. A walk
 *  stops at a "home" (its folders are never entered) and nothing of the engine's looks at a "point" or "inside". */
export function livePlaceOf(path: string, mossHome: string, os: Os): "home" | "point" | "inside" | undefined {
  const k = pathKey(isAbsolute(path) ? path : resolve(path), os);
  for (const h of homeKeys(mossHome, os)) {
    const top = `${h}/scratch/`;
    if (!k.startsWith(top)) continue;
    const rest = k.slice(top.length).split("/").filter((x) => x !== "");
    const at = rest[0] === "_" ? 2 : 1;
    if (rest.length <= at || rest[at] !== "home") return undefined;
    return rest.length === at + 1 ? "home" : rest.length === at + 2 ? "point" : "inside";
  }
  return undefined;
}

const homeKeysKept = new Map<string, string[]>();
/** The MOSS home's keys: as given and as it really is (the home is ours and local: its own real path never waits). */
function homeKeys(mossHome: string, os: Os): string[] {
  const kept = homeKeysKept.get(`${os}\0${mossHome}`);
  if (kept !== undefined) return kept;
  let real = mossHome;
  try { real = realpathSync.native(mossHome); } catch { /* not made yet: as given */ }
  const keys = [...new Set([pathKey(mossHome, os), pathKey(real, os)])].map((x) => x.replace(/\/+$/, ""));
  if (real !== mossHome || existsSync(mossHome)) homeKeysKept.set(`${os}\0${mossHome}`, keys);
  return keys;
}
