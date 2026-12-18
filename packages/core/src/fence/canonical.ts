// A path as the disk resolves it, for the fence (spec §9.1: "It resolves each path on its own disk, links
// included"). Components are walked in order from the root, so a `..` after a link climbs from where the link
// leads, not from where it sits, and a link is followed even when its target doesn't exist yet (writing through a
// dangling link creates its target). Whatever exists is then given the disk's own spelling (`realpath`: on Windows
// long names for 8.3 short ones, and the final path of a junction). The part that doesn't exist yet is kept as
// written; the fence folds it (fold.ts).
import { lstatSync, readlinkSync, realpathSync, type Stats } from "node:fs";
import { posix, win32 } from "node:path";
import { liveMounts } from "./live-mounts";

/** A live folder of another computer (lane MNM): the walks below stop BEFORE its point and never look at it or under it (even the point's own stat is served by the mount) (its files
 *  are served by this engine, so a look from the engine's own thread waits on itself). The rest is kept as written. */
const atLivePoint = (path: string, platform: NodeJS.Platform): boolean =>
  liveMounts.points().length > 0 && liveMounts.isPoint(path, platform === "darwin" ? "macos" : platform === "win32" ? "windows" : "linux");

const MAX_LINKS = 40;

/** The disk calls the walks below make, so one fenced-set build can share them (`memoIo`). */
export interface CanonicalIo {
  lstat(path: string): Stats;
  readlink(path: string): string;
  realpath(path: string): string;
}

/** The disk itself: every call asks it. */
export const diskIo: CanonicalIo = {
  lstat: (p) => lstatSync(p),
  readlink: (p) => readlinkSync(p),
  realpath: (p) => realpathSync.native(p),
};

/** `io`'s answers kept by path, its refusals too (rethrown as they were): for ONE fenced-set build, whose items share most
 *  of their folders on the way, and then dropped. Never kept past that build: the disk may change between two checks. */
export function memoIo(io: CanonicalIo = diskIo): CanonicalIo {
  const memo = <T>(fn: (p: string) => T) => {
    const seen = new Map<string, { ok: T } | { err: unknown }>();
    return (p: string): T => {
      let hit = seen.get(p);
      if (hit === undefined) {
        try { hit = { ok: fn(p) }; } catch (err) { hit = { err }; }
        seen.set(p, hit);
      }
      if ("err" in hit) throw hit.err;
      return hit.ok;
    };
  };
  return { lstat: memo((p) => io.lstat(p)), readlink: memo((p) => io.readlink(p)), realpath: memo((p) => io.realpath(p)) };
}

/** A path whose walk met more than `MAX_LINKS` links: the fence refuses it. */
export class TooManyLinks extends Error {
  /** The links the walk met before it gave up (`linksOnTheWay` only), each by its own path: all of them are held under their own names. */
  readonly hops: readonly string[];
  constructor(path: string, hops: readonly string[] = []) { super(`more than ${MAX_LINKS} links on the way to ${path.slice(0, 200)}`); this.name = "TooManyLinks"; this.hops = hops; }
}

export function canonicalPath(input: string, platform: NodeJS.Platform = process.platform, io: CanonicalIo = diskIo): string {
  const p = platform === "win32" ? win32 : posix;
  // Absolute without normalizing: `resolve` and `join` would take `..` lexically, before the links.
  const sep = platform === "win32" ? /[\\/]+/ : /\/+/;
  const abs = p.isAbsolute(input) ? input : `${process.cwd()}${p.sep}${input}`;
  const root = p.parse(abs).root;
  const queue = abs.slice(root.length).split(sep).filter((c) => c !== "");
  let at = root;
  let exists = true;
  let deepestReal = root;
  let links = 0;
  while (queue.length > 0) {
    const c = queue.shift()!;
    if (c === ".") continue;
    if (c === "..") {
      at = p.dirname(at);
      // Climbing back out of what doesn't exist may land on what does, whose links count again.
      if (!exists) { try { io.lstat(at); exists = true; } catch { /* still missing */ } }
      if (exists) deepestReal = at;
      continue;
    }
    const next = p.join(at, c);
    if (!exists) { at = next; continue; }
    if (atLivePoint(next, platform)) { at = next; exists = false; continue; }
    let st: ReturnType<typeof lstatSync> | undefined;
    try { st = io.lstat(next); } catch { st = undefined; }
    if (st === undefined) { exists = false; at = next; continue; }
    if (st.isSymbolicLink()) {
      // Past MAX_LINKS (a loop, or a chain built to tire the walk) the path is refused, never judged half-walked.
      if (++links > MAX_LINKS) throw new TooManyLinks(input);
      let target: string;
      try { target = io.readlink(next); } catch { at = next; deepestReal = next; continue; }
      // The target's components are walked in turn: from its root when absolute, else from the link's folder.
      if (p.isAbsolute(target)) {
        const r = p.parse(target).root;
        queue.unshift(...target.slice(r.length).split(sep).filter((x) => x !== ""));
        at = r;
      } else {
        queue.unshift(...target.split(sep).filter((x) => x !== ""));
      }
      deepestReal = at;
      continue;
    }
    at = next;
    deepestReal = next;
  }
  // The disk's spelling of what exists, then the rest as written.
  let real = deepestReal;
  try { real = io.realpath(deepestReal); } catch { /* keep the walked path */ }
  const rest = p.relative(deepestReal, at);
  return rest === "" ? real : p.join(real, rest);
}

/** Every link met on the way to `input`, each by its own path (its folder as the disk resolves it, then its own
 *  name), in the order the walk meets them: a folder link on the way (a stow-style `~/.config/git`) and each hop of
 *  a final chain (`~/.gitconfig` → `~/dotfiles/gitconfig` → …). A sandbox resolves a path before it judges it, so
 *  denying the end alone leaves each of these free to be removed and pointed elsewhere (#392's review): they are
 *  held under their own names. Past `MAX_LINKS`, `TooManyLinks`. */
export function linksOnTheWay(input: string, platform: NodeJS.Platform = process.platform, io: CanonicalIo = diskIo): string[] {
  const p = platform === "win32" ? win32 : posix;
  const sep = platform === "win32" ? /[\\/]+/ : /\/+/;
  const abs = p.isAbsolute(input) ? input : `${process.cwd()}${p.sep}${input}`;
  const root = p.parse(abs).root;
  const queue = abs.slice(root.length).split(sep).filter((c) => c !== "");
  const out: string[] = [];
  let at = root;
  let links = 0;
  while (queue.length > 0) {
    const c = queue.shift()!;
    if (c === ".") continue;
    if (c === "..") { at = p.dirname(at); continue; }
    const next = p.join(at, c);
    if (atLivePoint(next, platform)) break; // another computer's files: never looked at
    let st: ReturnType<typeof lstatSync> | undefined;
    try { st = io.lstat(next); } catch { break; } // the rest isn't there: no link on it
    if (!st.isSymbolicLink()) { at = next; continue; }
    if (++links > MAX_LINKS) throw new TooManyLinks(input, out);
    out.push(next);
    let target: string;
    try { target = io.readlink(next); } catch { break; }
    if (p.isAbsolute(target)) {
      const r = p.parse(target).root;
      queue.unshift(...target.slice(r.length).split(sep).filter((x) => x !== ""));
      at = r;
    } else {
      queue.unshift(...target.split(sep).filter((x) => x !== ""));
    }
  }
  return out;
}

/** A path in the disk's own spelling WITHOUT following any link (lane WS8, a Windows acceptance run's refusal): on
 *  Windows an 8.3 short name on the way (`C:\Users\RUNNER~1\…`, the runner's TEMP spelling) comes back long, as
 *  `realpathSync.native` gives it, for the longest prefix that exists and holds no link or junction; the rest stays as
 *  written. A link on the way stops it there, so a `.moss` that is a link into the MOSS home is still a `.moss`. Elsewhere,
 *  and on anything that can't be read, the path as given. */
export function diskSpelling(input: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== "win32") return input;
  const root = win32.parse(input).root;
  if (root === "" || /^[\\/]{2}/.test(root)) return input; // relative, a share or a device path: as given
  const parts = input.slice(root.length).split(/[\\/]+/).filter((c) => c !== "");
  let at = root, n = 0;
  for (; n < parts.length; n++) {
    const next = win32.join(at, parts[n]!);
    if (atLivePoint(next, platform)) break;
    let st: ReturnType<typeof lstatSync> | undefined;
    try { st = lstatSync(next); } catch { st = undefined; }
    if (st === undefined || st.isSymbolicLink()) break;
    at = next;
  }
  let real = at;
  try { real = realpathSync.native(at).replace(/^\\\\\?\\(?=[A-Za-z]:)/, ""); } catch { return input; }
  return n === parts.length ? real : win32.join(real, ...parts.slice(n));
}
