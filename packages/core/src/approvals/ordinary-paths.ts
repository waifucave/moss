// Which files a bot may change without asking at "ask for risky actions" (§9.1, the owner's ruling: "bots are supposed
// to be autonomous most of the time"). An ordinary file is one in the user's own folders: inside their home, outside
// the places that hold their logins, settings, apps and the code that runs later. The fence still refuses what it
// fences, and rule 3 still asks for what it touches, before this is ever asked; this only decides what is left between
// "runs", "the reviewer judges" and "asks".
//
// Three classes (the controller's amended ruling R1):
//   * card, at ask for risky actions and accept edits, with no reviewer: anything in a `.git` at any depth (a folder,
//     or a `.git` file, a worktree's or a submodule's, whose `gitdir:` names where its hooks are: hooks and config run
//     code later outside any sandbox), or in a `<name>.git` folder (a bare repository's usual name); on the disk, any
//     git directory by its content (`HEAD`, `objects`, `config` side by side, whatever it is called), the folder a
//     repository's config names for its hooks (`core.hooksPath`) and the files it includes (`include.path`,
//     `includeIf`), and a file with more than one name inside a repository (one of its names could be a hook); and
//     anything in a folder on the user's PATH (a program put there runs the next time the user types its name);
//   * review (the reviewer, then a card when it isn't sure), and run at accept edits: anything outside the user's home;
//     a dotfile or dot-folder directly in the home (`~/.aws`, `~/.kube`, `~/.config`) and everything under one; macOS
//     `~/Library` and anything inside an `.app` bundle; Windows `AppData` and any 8.3 short name; the MOSS home; a
//     dot-entry deeper down (`~/Projects/x/.env`, `.vscode`, `.github`); a file with more than one name (a hard link);
//   * ordinary: everything else in the home.
//
// The path is the one the requester resolved (`resolveSessionPath`: every link followed, a name not made yet joined on
// to its nearest existing folder's real path), so a link from Downloads into `~/.ssh` is judged as `~/.ssh`. Names are
// compared as the disk compares them: folded for case and Unicode form on macOS and Windows, and on Windows with the
// trailing dots and spaces it drops (`.GIT.` is `.git`), and an 8.3 short name (`APPDAT~1`) is never taken for
// ordinary.
import { blocking, count } from "../loop-watch";
import { liveMounts } from "../fence/live-mounts";
import { livePlaceOf } from "../fence/live-folder";
import { pathWithin } from "../fence/fold";
import { existsSync, lstatSync, readdirSync, realpathSync, statSync, type Dirent } from "node:fs";
import { readdir, realpath, stat } from "node:fs/promises";
import { posix, win32 } from "node:path";
import type { Os } from "@waifucave/moss-protocol";
import { gitIncludedFiles, readGitConfigFile, readGitConfigFileAsync } from "../fence/run-later";

export interface OrdinaryPathsOptions {
  /** The user's home (its real path). */
  home: string;
  os: Os;
  /** MOSS's home: never ordinary, wherever it is. */
  mossHome?: string;
  /** The folders on the user's PATH (their real paths; `pathFolders`): anything inside one is a card. */
  pathFolders?: readonly string[];
  /** What `gitRunLaterPlaces` holds of the repositories it finds (the sandbox's level, `shellRunLaterDenies`): `whole` (the
   *  default) a git directory found by its content, whole; `hooks-config` only the `hooks` folder and the `config` (and
   *  `config.worktree`) of each repository it finds, which is what the person's own git runs later; `none` neither. */
  git?: "whole" | "hooks-config" | "none";
  /** Every root the look is made over together (a `.git` file's `gitdir:` target is read only inside the root being walked or one of these). */
  roots?: readonly string[];
}

/** What a change to a path is at ask for risky actions: see the head of this file. */
export type PathClass = "ordinary" | "review" | "card";

const CLASS_RANK: Record<PathClass, number> = { ordinary: 0, review: 1, card: 2 };

/** A name as the disk compares it. */
function folded(name: string, os: Os): string {
  let n = name.normalize("NFC");
  if (os === "windows") n = n.replace(/[. ]+$/, "");
  return os === "linux" ? n : n.toLowerCase();
}

/** The path's names after its root, folded; null for a path that isn't absolute or still names `..` or `.`. */
function names(path: string, os: Os): string[] | null {
  const p = os === "windows" ? win32 : posix;
  if (!p.isAbsolute(path)) return null;
  const root = p.parse(path).root;
  const parts = path.slice(root.length).split(os === "windows" ? /[\\/]+/ : /\/+/).filter((x) => x !== "");
  if (parts.some((x) => x === ".." || x === ".")) return null;
  const rootKey = folded(root.replace(/[\\/]+$/, ""), os);
  return [rootKey, ...parts.map((x) => folded(x, os))];
}

/** Whether `path` lies strictly inside `folder` (both as `names` gives them). */
function strictlyInside(path: readonly string[], folder: readonly string[]): boolean {
  return path.length > folder.length && folder.every((n, i) => path[i] === n);
}

/** Whether `path` is `folder` or inside it. */
function within(path: readonly string[], folder: readonly string[]): boolean {
  return path.length >= folder.length && folder.every((n, i) => path[i] === n);
}

/** The class of a change to `path` (see the head of this file). */
export function pathClass(path: string, o: OrdinaryPathsOptions): PathClass {
  const p = names(path, o.os);
  if (p === null) return "review";
  if (p.slice(1).some((n) => n.endsWith(".git"))) return "card";
  for (const f of o.pathFolders ?? []) {
    const folder = names(f, o.os);
    if (folder !== null && folder.length > 1 && within(p, folder)) return "card";
  }
  const home = names(o.home, o.os);
  if (home === null || !strictlyInside(p, home)) return "review";
  if (o.mossHome !== undefined) {
    const moss = names(o.mossHome, o.os);
    if (moss === null || within(p, moss)) return "review";
  }
  const first = p[home.length]!;
  if (o.os === "macos" && first === "library") return "review";
  if (o.os === "windows" && (first === "appdata" || p.some((n) => /~\d/.test(n)))) return "review";
  if (o.os === "macos" && p.some((n) => n.endsWith(".app"))) return "review";
  // A dot-entry, directly in the home or deeper down.
  if (p.slice(home.length).some((n) => n.startsWith("."))) return "review";
  return "ordinary";
}

/** A file tool's change in one of the person's held folders (the coordinator's ruling on the security reviewer's finding,
 *  every OS): a card at EVERY level, fully automatic included, never an "always", refused where nobody can answer. */
export interface HeldFolder { readonly path: string; readonly folder: string; readonly kind: "path" | "tool" | "unplaced" }
/** The held folder `path` changes, if any: one of the person's PATH folders when `path` is that folder or directly in
 *  it (a PATH lookup isn't recursive: `D:\\dev\\app\\x` under a PATH entry `D:\\dev` runs nothing by name), or one of
 *  their tool homes when `path` is at or anywhere inside it (rustup's toolchains, a JDK, an SDK: their subfolders run). */
export function heldFolderOf(path: string, o: { os: Os; pathFolders?: readonly string[]; toolHomes?: readonly string[] }): HeldFolder | undefined {
  const p = names(path, o.os);
  // A path MOSS can't place (not absolute, or still naming `..` or `.`: an agent's request can carry one raw) is held:
  // where it lands can't be told, as `pathClass` calls it review.
  if (p === null) return { path, folder: path, kind: "unplaced" };
  for (const f of o.pathFolders ?? []) {
    const folder = names(f, o.os);
    if (folder === null || folder.length < 2) continue; // a volume's root is never one
    if (within(p, folder) && p.length <= folder.length + 1) return { path, folder: f, kind: "path" };
  }
  for (const f of o.toolHomes ?? []) {
    const folder = names(f, o.os);
    if (folder === null || folder.length < 2) continue;
    if (within(p, folder)) return { path, folder: f, kind: "tool" };
  }
  return undefined;
}
/** The first held folder any of `paths` changes. */
export function heldFolderOfAny(paths: readonly string[] | undefined, o: Parameters<typeof heldFolderOf>[1]): HeldFolder | undefined {
  for (const x of paths ?? []) { const h = heldFolderOf(x, o); if (h !== undefined) return h; }
  return undefined;
}
/** The tool homes the person's environment names on macOS and Linux (and from the engine's own on Windows when the
 *  registry is unread): `TOOL_HOME_VARS` as `toolHomeFolders` has them, and RUSTUP_HOME or `~/.rustup`, each an
 *  existing folder, never the home itself or a volume's root. */
export function envToolHomes(os: Os, home: string, env: Readonly<Record<string, string | undefined>>, vars: readonly string[], exists: (p: string) => boolean = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } }): string[] {
  const p = os === "windows" ? win32 : posix;
  const out: string[] = [];
  const add = (v: string | undefined) => {
    const x = v?.trim() ?? "";
    if (x === "" || !p.isAbsolute(x) || !exists(x)) return;
    const n = names(x, os);
    const h = names(home, os);
    if (n === null || n.length < 2 || (h !== null && within(h, n))) return; // never the home, nor above it
    if (!out.some((y) => names(y, os)?.join("/") === n.join("/"))) out.push(x);
  };
  for (const v of vars) add(env[v] ?? env[v.toUpperCase()]);
  add(env.RUSTUP_HOME ?? p.join(home, ".rustup"));
  return out;
}

/** Whether a change to `path` is a change to an ordinary file of the user's. */
export function isOrdinaryPath(path: string, o: OrdinaryPathsOptions): boolean {
  return pathClass(path, o) === "ordinary";
}

/** The strictest class of `paths`; none at all is `review` (a change that names no file is never taken for ordinary). */
export function pathsClass(paths: readonly string[] | undefined, o: OrdinaryPathsOptions): PathClass {
  if (paths === undefined || paths.length === 0) return "review";
  let worst: PathClass = "ordinary";
  for (const x of paths) {
    const c = pathClass(x, o);
    if (CLASS_RANK[c] > CLASS_RANK[worst]) worst = c;
  }
  return worst;
}

/** Whether every one of `paths` is ordinary (and there is at least one). */
export function allOrdinary(paths: readonly string[] | undefined, o: OrdinaryPathsOptions): boolean {
  return pathsClass(paths, o) === "ordinary";
}

/** As `pathsClass`, and on the disk (see the head of this file): a git directory by its content, a repository's
 *  configured hooks folder and included files, and a file with more than one name (a hard link, which no real path
 *  shows: `ln ~/.ssh/authorized_keys ~/Downloads/x`) are never ordinary, nor anything that can't be looked at; a
 *  repository whose config can't be read is never ordinary either (nothing is guessed). A name not made yet is judged
 *  by its path and the folders above it. */
export function pathsClassOnDisk(paths: readonly string[] | undefined, o: OrdinaryPathsOptions): PathClass {
  let worst = pathsClass(paths, o);
  if (worst === "card" || paths === undefined) return worst;
  const raise = (c: PathClass) => { if (CLASS_RANK[c] > CLASS_RANK[worst]) worst = c; };
  for (const x of paths) {
    const repo = repositoryOf(x, o);
    if (repo.kind === "git-dir") return "card";
    if (repo.kind === "repo") {
      if (repo.config === undefined) raise("review");
      else if (repo.config.some((f) => { const folder = names(f, o.os); const at = names(x, o.os); return folder !== null && at !== null && within(at, folder); })) return "card";
    }
    try {
      const st = lstatSync(x);
      if (!st.isDirectory() && st.nlink > 1) {
        if (repo.kind === "repo") return "card";
        // Outside any repository, a file with another name that reads as a git config (a link to a repo's
        // `.git/config`): one of its names is a config that runs code, so a card; any other, the reviewer.
        if (/^\s*\[\s*core\s*\]/im.test(readGitConfigFile(x) ?? "")) return "card";
        raise("review");
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") raise("review");
    }
  }
  return worst;
}

/** The most folders `repositoryOf` climbs. */
const CLIMB_MAX = 64;

/** Where `path` is as git sees it: inside a git directory (found by its content), inside a repository's working tree
 *  (with the hooks folder and the included files its config names, or `config: undefined` when that can't be read),
 *  or neither. */
function repositoryOf(path: string, o: OrdinaryPathsOptions): { kind: "git-dir" } | { kind: "repo"; config: string[] | undefined } | { kind: "none" } {
  const p = o.os === "windows" ? win32 : posix;
  const isDir = (x: string) => { try { return statSync(x).isDirectory(); } catch { return false; } };
  const isFile = (x: string) => { try { return statSync(x).isFile(); } catch { return false; } };
  let dir = isDir(path) ? path : p.dirname(path);
  for (let i = 0; i < CLIMB_MAX; i++) {
    if (isFile(p.join(dir, "HEAD")) && isDir(p.join(dir, "objects")) && (isFile(p.join(dir, "config")) || isDir(p.join(dir, "refs")))) return { kind: "git-dir" };
    const dotGit = p.join(dir, ".git");
    // Before any stat that follows a link: a `.git` that leads into a live folder or a mount is never looked through (an incomplete look).
    if (!scanReach(dotGit, o, false)) return { kind: "repo", config: undefined };
    if (isDir(dotGit)) return { kind: "repo", config: repoConfigPaths(dotGit, dir, o) };
    if (isFile(dotGit)) {
      if (!scanReach(dotGit, o, true)) return { kind: "repo", config: undefined };
      const text = readGitConfigFile(dotGit);
      const m = text === undefined ? null : /^gitdir:\s*(.+?)\s*$/m.exec(text);
      const target = m === null ? undefined : p.resolve(dir, m[1]!);
      return { kind: "repo", config: target === undefined || !scanReach(target, o, true) ? undefined : repoConfigPaths(target, dir, o) };
    }
    const up = p.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return { kind: "none" };
}

/** Folders the look never enters: package installs and the OS's own (no repository config of the user's is there). */
const SCAN_SKIPPED = new Set(["node_modules", "Library", ".Trash", ".cache", ".npm", ".bun", ".cargo", ".rustup"]);

/** The most folders `gitRunLaterPlaces` looks in below a root, and how deep. */
const SCAN_DIRS_MAX = 3_000;
const SCAN_DEPTH_MAX = 6;

/** A folder's entries as the look last read them, with the folder's stamp then (`stampOf`). */
interface Listing {
  stamp: string;
  /** When it was read (ms): a folder changed within `RACY_MS` before that is read again next time. */
  readAt: number;
  usedAt: number;
  entries: { name: string; dir: boolean; link: boolean }[];
  /** More entries than `LISTING_KEEP`: only the first ones are kept, and a look that gets past them reads it again. */
  cut: boolean;
}
/** The folders the look read, by path. Reading a folder costs much more than looking at its stamp: a crowded temp
 *  folder (thousands of folders) took a second or more to read whole at every look, and its folders rarely change
 *  between two looks. A folder's entries change only with its stamp (an entry made, removed or renamed changes the
 *  folder's modification and change times; a folder replaced, or one mounted over it, has another device or inode), so
 *  a folder whose stamp is the one it had when read lists the same entries in the same order, and the look gives the
 *  same answer without reading it again. */
const LISTINGS = new Map<string, Listing>();
let folderReads = 0;
/** A file system whose times are coarse (a second, two on some) could hide a change made in the tick it was read in. */
const RACY_MS = 2_000;
/** The entries kept of one folder: more than any look takes from one folder (its budget is spent first). */
const LISTING_KEEP = 10_000;
/** The most folders kept; past it, the ones no look used in the last minute go, then all of them. */
const LISTINGS_MAX = 50_000;

/** A folder's stamp: device, inode, modification and change times. Undefined when it can't be looked at. */
function folderStamp(dir: string): string | undefined {
  count("bot sandbox: folders stamped");
  try {
    const st = statSync(dir);
    return `${st.dev}:${st.ino}:${st.mtimeMs}:${st.ctimeMs}`;
  } catch {
    return undefined;
  }
}

/** A folder's entries in the order the system gives them: the kept listing when the folder's stamp is the one it was
 *  read with (and it wasn't changed just before), else read now. Undefined when it can't be read. */
function listingOf(dir: string, now: number): Listing | undefined {
  const stamp = folderStamp(dir);
  if (stamp === undefined) { LISTINGS.delete(dir); return undefined; }
  const kept = LISTINGS.get(dir);
  if (kept !== undefined && kept.stamp === stamp && !racy(stamp, kept.readAt)) {
    kept.usedAt = now;
    return kept;
  }
  let entries: Dirent[];
  folderReads++;
  count("bot sandbox: folders read");
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { LISTINGS.delete(dir); return undefined; }
  const fresh: Listing = {
    stamp, readAt: Date.now(), usedAt: now, cut: entries.length > LISTING_KEEP,
    entries: entries.slice(0, LISTING_KEEP).map((e) => ({ name: e.name, dir: e.isDirectory(), link: e.isSymbolicLink() })),
  };
  LISTINGS.set(dir, fresh);
  return fresh;
}
/** Whether a stamp's modification or change time is within `RACY_MS` of when its folder was read. */
function racy(stamp: string, readAt: number): boolean {
  const [, , m, c] = stamp.split(":");
  return Number(m) >= readAt - RACY_MS || Number(c) >= readAt - RACY_MS;
}
/** How many folders the look has read in all (the kept listings' tests). */
export function scanFolderReads(): number { return folderReads; }
/** Forgets the kept listings, so the next look reads every folder (tests). */
export function forgetScanListings(): void { LISTINGS.clear(); }
/** Keeps the kept listings bounded. */
function trimListings(now: number): void {
  if (LISTINGS.size <= LISTINGS_MAX) return;
  for (const [dir, l] of LISTINGS) if (l.usedAt < now - 60_000) LISTINGS.delete(dir);
  if (LISTINGS.size > LISTINGS_MAX) LISTINGS.clear();
}

/** Whether the scan may read `path` (a path a bot-writable repository names: a `.git` file's target, `commondir`, an included file, a hooks
 *  folder), judged by where it REALLY leads, never by its text alone: not into a live folder's place, not under a live mount (the walk follows
 *  links component by component and stops at a mount point without touching it, `LiveMounts.treePathOf`), and, with `within`, inside one of the
 *  roots the look is made over (as written and as it really is). A path that isn't there is fine: nothing is read of it. */
function scanReach(path: string, o: OrdinaryPathsOptions, within: boolean): boolean {
  if (o.mossHome !== undefined && livePlaceOf(path, o.mossHome, o.os) !== undefined) return false;
  if (liveMounts.holding(path, o.os) !== undefined) return false;
  try { if (liveMounts.treePathOf(path, o.os) !== undefined) return false; } catch { return false; }
  if (!within || o.roots === undefined) return true;
  const roots = o.roots;
  if (!roots.some((r) => pathWithin(path, r, o.os))) return false;
  let real: string;
  try { real = realpathSync.native(path); } catch { return true; }
  // Where it really is must still be inside a root (a link in the root that leads out is out).
  return roots.some((r) => { let rr = r; try { rr = realpathSync.native(r); } catch { /* as written */ } return pathWithin(real, rr, o.os) || pathWithin(real, r, o.os); });
}

/** What git would run later for a write root's repositories (the adversarial review on stage 2): every git directory
 *  found by its content (`HEAD`, `objects`, and `config` or `refs`) whatever its name, whole; and the places the
 *  config of the repository `root` is in, or of any repository found under it (a `.git` folder or file, or such a git
 *  directory, at most `SCAN_DEPTH_MAX` deep and `SCAN_DIRS_MAX` folders), names for hooks (`core.hooksPath`) or
 *  includes. `complete` is false when the look stopped at a bound, or a config couldn't be read:
 *  what it found is still given. */
export function gitRunLaterPlaces(root: string, o: OrdinaryPathsOptions, budget: { left: number } = { left: SCAN_DIRS_MAX }): { places: string[]; complete: boolean } {
  return blocking("bot sandbox: repository walk", () => {
    const before = budget.left;
    count("bot sandbox: walk roots");
    try { return walkRoot(root, { ...o, roots: [root, ...(o.roots ?? [])] }, budget); }
    // The entries this root's walk looked at (each one takes one of the shared budget), never a path.
    finally { const n = before - budget.left; if (n > 0) count("bot sandbox: walk entries looked at", n); }
  });
}

function walkRoot(root: string, o: OrdinaryPathsOptions, budget: { left: number }): { places: string[]; complete: boolean } {
  const p = o.os === "windows" ? win32 : posix;
  const places: string[] = [];
  let complete = true;
  const take = (r: ReturnType<typeof repositoryOf>) => {
    if (r.kind !== "repo") return;
    if (r.config === undefined) complete = false;
    else places.push(...r.config);
  };
  // Never into the engine's live mount of another computer's files (fence/live-mounts.ts): its files are judged there.
  if (liveMounts.holding(root, o.os) !== undefined) return { places: [], complete };
  // Nor into a live folder's PLACE, known by its text (a mount the engine's list doesn't hold, made before a restart or not
  // yet recorded, is entered by no look either): a scratch folder's `home/` holds only other computers' live folders and
  // the bot's own leftovers, read-only to it; none is a repository of this computer's.
  const placeOf = (path: string) => (o.mossHome === undefined ? undefined : livePlaceOf(path, o.mossHome, o.os));
  if (placeOf(root) !== undefined) return { places: [], complete };
  const rootRepo = repositoryOf(root, o);
  // A root inside a git directory is held whole (the root is then left out: a deny wins).
  if (rootRepo.kind === "git-dir") return { places: [root], complete };
  take(rootRepo);
  const now = Date.now();
  // The git directories inside a git directory: `modules/<name>` (a submodule's, and theirs inside it: they nest) and `worktrees/<name>`
  // (a linked worktree's). Each takes one of the walk's budget; one that can't be read makes the look incomplete.
  const nestedGitDirs = (gitDir: string, depth: number): string[] => {
    if (depth > 4) { complete = false; return []; }
    const found: string[] = [];
    for (const kind of ["modules", "worktrees"]) {
      let names: Dirent[];
      try { names = readdirSync(p.join(gitDir, kind), { withFileTypes: true }); } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code !== "ENOENT" && code !== "ENOTDIR") complete = false;
        continue;
      }
      for (const n of names) {
        if (--budget.left < 0) { complete = false; return found; }
        if (!n.isDirectory()) continue;
        const at = p.join(gitDir, kind, n.name);
        found.push(at);
        if (kind === "modules") found.push(...nestedGitDirs(at, depth + 1));
      }
    }
    return found;
  };
  const walk = (dir: string, depth: number) => {
    if (depth > SCAN_DEPTH_MAX) { complete = false; return; }
    if (placeOf(dir) !== undefined) return;
    count("bot sandbox: walk folders entered");
    let listing = listingOf(dir, now);
    // A folder the look can't read (a stat or a readdir error) is a place it couldn't look: not complete (the sandbox holds every
    // `.git` whole then). The deliberate skips (`SCAN_SKIPPED`) are not errors.
    // A folder that isn't there (a root made later, one removed since) has nothing in it to miss: only a folder that IS there and can't be read counts.
    if (listing === undefined) {
      // Only a folder whose absence is certain (ENOENT) is "not there"; any other failure of the stat (no search permission on a parent, a protected path) is a place not looked at.
      let there = true;
      try { there = statSync(dir, { throwIfNoEntry: false }) !== undefined; } catch { there = true; }
      if (there) complete = false;
      return;
    }
    // Past the kept entries of a very big folder (a budget bigger than any look's): read whole, as before.
    if (listing.cut && budget.left >= listing.entries.length) {
      let all: Dirent[];
      try { all = readdirSync(dir, { withFileTypes: true }); } catch { complete = false; return; }
      listing = { ...listing, entries: all.map((x) => ({ name: x.name, dir: x.isDirectory(), link: x.isSymbolicLink() })) };
    }
    for (const e of listing.entries) {
      if (--budget.left < 0) { complete = false; return; }
      const at = p.join(dir, e.name);
      if (e.name === ".git") {
        const gitDir = e.dir ? at : (() => {
          // A `.git` file is the bot's to write, and may itself be a link: it is read (and its target followed) only where the look itself may go,
          // judged by where the path really leads (`scanReach`); anywhere else it is a place not looked at (an incomplete look: every `.git` held whole).
          if (!scanReach(at, o, true)) { complete = false; return undefined; }
          const m = /^gitdir:\s*(.+?)\s*$/m.exec(readGitConfigFile(at) ?? "");
          if (m === null) return undefined;
          const target = p.resolve(dir, m[1]!);
          if (!scanReach(target, o, true)) { complete = false; return undefined; }
          return target;
        })();
        const cfg = gitDir === undefined ? undefined : repoConfigPaths(gitDir, dir, o);
        if (cfg === undefined) complete = false;
        else places.push(...cfg);
        if (gitDir !== undefined && o.git === "hooks-config") {
          places.push(...gitHeldPaths(gitDir, o));
          // The submodules' and the linked worktrees' git directories live inside it: each holds its own hooks and config.
          if (e.dir) for (const nested of nestedGitDirs(gitDir, 0)) places.push(...gitHeldPaths(nested, o));
        }
        continue;
      }
      if (!e.dir || e.link || SCAN_SKIPPED.has(e.name)) continue;
      // A live mount point: not entered, nothing under it read (checked by path, before the disk).
      if (liveMounts.isPoint(at, o.os)) continue;
      const head = p.join(at, "HEAD");
      count("bot sandbox: HEAD checks");
      if (existsSync(head) && existsSync(p.join(at, "objects")) && (existsSync(p.join(at, "config")) || existsSync(p.join(at, "refs")))) {
        // A git directory by its content, whatever its name (a bare repository not named `*.git`): held whole, as a
        // `.git` is, so nothing writes its hooks, config or refs (the review's item on stage 2).
        if (o.git === undefined || o.git === "whole") places.push(at);
        else if (o.git === "hooks-config") {
          places.push(...gitHeldPaths(at, o));
          for (const nested of nestedGitDirs(at, 0)) places.push(...gitHeldPaths(nested, o));
        }
        const cfg = repoConfigPaths(at, at, o);
        if (cfg === undefined) complete = false;
        else places.push(...cfg);
        continue;
      }
      walk(at, depth + 1);
    }
  };
  walk(root, 1);
  trimListings(now);
  return { places: [...new Set(places)], complete };
}

/** What the person's own git runs later in a repository that is there: its `hooks` folder and its `config` (and
 *  `config.worktree`), the git directory's and, for a linked worktree, the main repository's (`commondir`). The rest of a git
 *  directory (objects, refs, the index, logs, `HEAD`) is only what git reads back as data. */
function gitHeldPaths(gitDir: string, o: OrdinaryPathsOptions): string[] {
  const p = o.os === "windows" ? win32 : posix;
  let common = gitDir;
  const named = scanReach(p.join(gitDir, "commondir"), o, false) ? readGitConfigFile(p.join(gitDir, "commondir"))?.trim() : undefined;
  if (named !== undefined && named !== "" && scanReach(p.resolve(gitDir, named), o, true)) common = p.resolve(gitDir, named);
  const out: string[] = [];
  for (const dir of new Set([gitDir, common])) out.push(p.join(dir, "hooks"), p.join(dir, "config"), p.join(dir, "config.worktree"));
  return out;
}

/** The places a repository's config names that run code later: `core.hooksPath` (relative to the working tree) and
 *  every file it includes, followed as git does (ten deep, each once). A linked worktree's git directory names the
 *  main one in `commondir`: its config is the repository's, and the worktree's own `config.worktree` is read too.
 *  Undefined when the config is there and can't be read, or `commondir` can't. */
function repoConfigPaths(gitDir: string, worktree: string, o: OrdinaryPathsOptions): string[] | undefined {
  const p = o.os === "windows" ? win32 : posix;
  let common = gitDir;
  const commondir = p.join(gitDir, "commondir");
  // The files inside a git directory may be links too: each is judged by where it really leads before it is opened.
  if (!scanReach(commondir, o, false)) return undefined;
  if (existsSync(commondir)) {
    const named = readGitConfigFile(commondir)?.trim();
    if (named === undefined || named === "") return undefined;
    common = p.resolve(gitDir, named);
    // `commondir` is the repository's own (bot-writable) word for where the rest lives: followed only where the look may go.
    if (!scanReach(common, o, true)) return undefined;
  }
  const first = p.join(common, "config");
  const out: string[] = [];
  const seen = new Set<string>();
  let unreadable = false;
  const visit = (file: string, depth: number) => {
    if (depth > 10 || seen.has(file)) return;
    seen.add(file);
    if (!scanReach(file, o, false)) { unreadable = true; return; }
    count("bot sandbox: configs read");
    const text = readGitConfigFile(file);
    if (text === undefined) {
      if (file === first && existsSync(file)) unreadable = true;
      return;
    }
    out.push(...hooksPathsIn(text, o, worktree));
    for (const inc of gitIncludedFiles(text, o.os, o.home, p.dirname(file))) {
      out.push(inc);
      // An included file into a live folder or a mount (by where it really leads) is not read: the look is incomplete.
      if (!scanReach(inc, o, false)) { unreadable = true; continue; }
      visit(inc, depth + 1);
    }
  };
  visit(first, 0);
  for (const own of new Set([p.join(gitDir, "config.worktree"), p.join(common, "config.worktree")])) visit(own, 0);
  if (unreadable) return undefined;
  // A hooks folder (or an include) that leads into a live folder or a mount is not resolved either (its link would be followed there).
  if (out.some((x) => !scanReach(x, o, false))) return undefined;
  // As the paths they are compared with: each with its links followed where it is there.
  return out.flatMap((x) => { try { count("bot sandbox: links resolved"); const r = realpathSync.native(x); return r === x ? [x] : [x, r]; } catch { return [x]; } });
}

/** Each `core.hooksPath` a config text sets, as a path (`~/` expanded; a relative one is the working tree's). */
function hooksPathsIn(text: string, o: OrdinaryPathsOptions, worktree: string): string[] {
  const p = o.os === "windows" ? win32 : posix;
  const out: string[] = [];
  let section = "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/(^|\s)[#;].*$/, "").trim();
    const head = /^\[\s*([A-Za-z0-9.-]+)(?:\s+"[^"]*")?\s*\]$/.exec(line);
    if (head) { section = head[1]!.toLowerCase(); continue; }
    const kv = /^hookspath\s*=\s*(.*)$/i.exec(line);
    if (kv === null || section !== "core") continue;
    let v = kv[1]!.trim().replace(/^"(.*)"$/, "$1");
    if (v === "") continue;
    if (v.startsWith("~/") || v.startsWith("~\\")) v = p.join(o.home, v.slice(2));
    out.push(p.isAbsolute(v) ? p.normalize(v) : p.resolve(worktree, v));
  }
  return out;
}

// ── The same look off the event loop ──────────────────────────────────────────────────────────────────────────────────
// `gitRunLaterPlacesAsync` is `gitRunLaterPlaces` step for step (the same order, budget, bounds, skips, kept listings and
// answer: a row holds the two to the same result), with every disk call on node:fs/promises and the loop given a turn
// between entries, so a slow folder or a mount that doesn't answer waits off the loop and never holds it.

/** A turn for the loop when this look has run for a while without one (each disk call already waits off the loop). */
function breather(): () => Promise<void> {
  let last = performance.now();
  return async () => {
    if (performance.now() - last < 8) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
    last = performance.now();
  };
}

const isDirAsync = (x: string): Promise<boolean> => stat(x).then((s) => s.isDirectory(), () => false);
const isFileAsync = (x: string): Promise<boolean> => stat(x).then((s) => s.isFile(), () => false);
const existsAsync = (x: string): Promise<boolean> => stat(x).then(() => true, () => false);

async function scanReachAsync(path: string, o: OrdinaryPathsOptions, within: boolean): Promise<boolean> {
  if (o.mossHome !== undefined && livePlaceOf(path, o.mossHome, o.os) !== undefined) return false;
  if (liveMounts.holding(path, o.os) !== undefined) return false;
  try { if (await liveMounts.treePathOfAsync(path, o.os) !== undefined) return false; } catch { return false; }
  if (!within || o.roots === undefined) return true;
  const roots = o.roots;
  if (!roots.some((r) => pathWithin(path, r, o.os))) return false;
  let real: string;
  try { real = await realpath(path); } catch { return true; }
  for (const r of roots) {
    let rr = r;
    try { rr = await realpath(r); } catch { /* as written */ }
    if (pathWithin(real, rr, o.os) || pathWithin(real, r, o.os)) return true;
  }
  return false;
}

async function repositoryOfAsync(path: string, o: OrdinaryPathsOptions): Promise<{ kind: "git-dir" } | { kind: "repo"; config: string[] | undefined } | { kind: "none" }> {
  const p = o.os === "windows" ? win32 : posix;
  let dir = (await isDirAsync(path)) ? path : p.dirname(path);
  for (let i = 0; i < CLIMB_MAX; i++) {
    if (await isFileAsync(p.join(dir, "HEAD")) && await isDirAsync(p.join(dir, "objects")) && (await isFileAsync(p.join(dir, "config")) || await isDirAsync(p.join(dir, "refs")))) return { kind: "git-dir" };
    const dotGit = p.join(dir, ".git");
    if (!(await scanReachAsync(dotGit, o, false))) return { kind: "repo", config: undefined };
    if (await isDirAsync(dotGit)) return { kind: "repo", config: await repoConfigPathsAsync(dotGit, dir, o) };
    if (await isFileAsync(dotGit)) {
      if (!(await scanReachAsync(dotGit, o, true))) return { kind: "repo", config: undefined };
      const text = await readGitConfigFileAsync(dotGit);
      const m = text === undefined ? null : /^gitdir:\s*(.+?)\s*$/m.exec(text);
      const target = m === null ? undefined : p.resolve(dir, m[1]!);
      return { kind: "repo", config: target === undefined || !(await scanReachAsync(target, o, true)) ? undefined : await repoConfigPathsAsync(target, dir, o) };
    }
    const up = p.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return { kind: "none" };
}

async function folderStampAsync(dir: string): Promise<string | undefined> {
  count("bot sandbox: folders stamped");
  try {
    const st = await stat(dir);
    return `${st.dev}:${st.ino}:${st.mtimeMs}:${st.ctimeMs}`;
  } catch {
    return undefined;
  }
}

async function listingOfAsync(dir: string, now: number): Promise<Listing | undefined> {
  const stamp = await folderStampAsync(dir);
  if (stamp === undefined) { LISTINGS.delete(dir); return undefined; }
  const kept = LISTINGS.get(dir);
  if (kept !== undefined && kept.stamp === stamp && !racy(stamp, kept.readAt)) {
    kept.usedAt = now;
    return kept;
  }
  let entries: Dirent[];
  folderReads++;
  count("bot sandbox: folders read");
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { LISTINGS.delete(dir); return undefined; }
  const fresh: Listing = {
    stamp, readAt: Date.now(), usedAt: now, cut: entries.length > LISTING_KEEP,
    entries: entries.slice(0, LISTING_KEEP).map((e) => ({ name: e.name, dir: e.isDirectory(), link: e.isSymbolicLink() })),
  };
  LISTINGS.set(dir, fresh);
  return fresh;
}

async function gitHeldPathsAsync(gitDir: string, o: OrdinaryPathsOptions): Promise<string[]> {
  const p = o.os === "windows" ? win32 : posix;
  let common = gitDir;
  const named = await scanReachAsync(p.join(gitDir, "commondir"), o, false) ? (await readGitConfigFileAsync(p.join(gitDir, "commondir")))?.trim() : undefined;
  if (named !== undefined && named !== "" && await scanReachAsync(p.resolve(gitDir, named), o, true)) common = p.resolve(gitDir, named);
  const out: string[] = [];
  for (const dir of new Set([gitDir, common])) out.push(p.join(dir, "hooks"), p.join(dir, "config"), p.join(dir, "config.worktree"));
  return out;
}

async function repoConfigPathsAsync(gitDir: string, worktree: string, o: OrdinaryPathsOptions): Promise<string[] | undefined> {
  const p = o.os === "windows" ? win32 : posix;
  let common = gitDir;
  const commondir = p.join(gitDir, "commondir");
  if (!(await scanReachAsync(commondir, o, false))) return undefined;
  if (await existsAsync(commondir)) {
    const named = (await readGitConfigFileAsync(commondir))?.trim();
    if (named === undefined || named === "") return undefined;
    common = p.resolve(gitDir, named);
    if (!(await scanReachAsync(common, o, true))) return undefined;
  }
  const first = p.join(common, "config");
  const out: string[] = [];
  const seen = new Set<string>();
  let unreadable = false;
  const visit = async (file: string, depth: number): Promise<void> => {
    if (depth > 10 || seen.has(file)) return;
    seen.add(file);
    if (!(await scanReachAsync(file, o, false))) { unreadable = true; return; }
    count("bot sandbox: configs read");
    const text = await readGitConfigFileAsync(file);
    if (text === undefined) {
      if (file === first && await existsAsync(file)) unreadable = true;
      return;
    }
    out.push(...hooksPathsIn(text, o, worktree));
    for (const inc of gitIncludedFiles(text, o.os, o.home, p.dirname(file))) {
      out.push(inc);
      if (!(await scanReachAsync(inc, o, false))) { unreadable = true; continue; }
      await visit(inc, depth + 1);
    }
  };
  await visit(first, 0);
  for (const own of new Set([p.join(gitDir, "config.worktree"), p.join(common, "config.worktree")])) await visit(own, 0);
  if (unreadable) return undefined;
  for (const x of out) if (!(await scanReachAsync(x, o, false))) return undefined;
  const resolved: string[] = [];
  for (const x of out) {
    count("bot sandbox: links resolved");
    try { const r = await realpath(x); resolved.push(...(r === x ? [x] : [x, r])); } catch { resolved.push(x); }
  }
  return resolved;
}

/** `gitRunLaterPlaces` off the event loop (see above): the same answer, the loop free while it looks. */
export async function gitRunLaterPlacesAsync(root: string, o: OrdinaryPathsOptions, budget: { left: number } = { left: SCAN_DIRS_MAX }): Promise<{ places: string[]; complete: boolean }> {
  const before = budget.left;
  count("bot sandbox: walk roots");
  try { return await walkRootAsync(root, { ...o, roots: [root, ...(o.roots ?? [])] }, budget); }
  finally { const n = before - budget.left; if (n > 0) count("bot sandbox: walk entries looked at", n); }
}

async function walkRootAsync(root: string, o: OrdinaryPathsOptions, budget: { left: number }): Promise<{ places: string[]; complete: boolean }> {
  const p = o.os === "windows" ? win32 : posix;
  const breathe = breather();
  const places: string[] = [];
  let complete = true;
  const take = (r: Awaited<ReturnType<typeof repositoryOfAsync>>) => {
    if (r.kind !== "repo") return;
    if (r.config === undefined) complete = false;
    else places.push(...r.config);
  };
  if (liveMounts.holding(root, o.os) !== undefined) return { places: [], complete };
  const placeOf = (path: string) => (o.mossHome === undefined ? undefined : livePlaceOf(path, o.mossHome, o.os));
  if (placeOf(root) !== undefined) return { places: [], complete };
  const rootRepo = await repositoryOfAsync(root, o);
  if (rootRepo.kind === "git-dir") return { places: [root], complete };
  take(rootRepo);
  const now = Date.now();
  const nestedGitDirs = async (gitDir: string, depth: number): Promise<string[]> => {
    if (depth > 4) { complete = false; return []; }
    const found: string[] = [];
    for (const kind of ["modules", "worktrees"]) {
      let names: Dirent[];
      try { names = await readdir(p.join(gitDir, kind), { withFileTypes: true }); } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code !== "ENOENT" && code !== "ENOTDIR") complete = false;
        continue;
      }
      for (const n of names) {
        if (--budget.left < 0) { complete = false; return found; }
        if (!n.isDirectory()) continue;
        const at = p.join(gitDir, kind, n.name);
        found.push(at);
        if (kind === "modules") found.push(...await nestedGitDirs(at, depth + 1));
      }
    }
    return found;
  };
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > SCAN_DEPTH_MAX) { complete = false; return; }
    if (placeOf(dir) !== undefined) return;
    count("bot sandbox: walk folders entered");
    let listing = await listingOfAsync(dir, now);
    if (listing === undefined) {
      const there = await stat(dir).then(() => true, (err: NodeJS.ErrnoException) => err.code !== "ENOENT");
      if (there) complete = false;
      return;
    }
    if (listing.cut && budget.left >= listing.entries.length) {
      let all: Dirent[];
      try { all = await readdir(dir, { withFileTypes: true }); } catch { complete = false; return; }
      listing = { ...listing, entries: all.map((x) => ({ name: x.name, dir: x.isDirectory(), link: x.isSymbolicLink() })) };
    }
    for (const e of listing.entries) {
      await breathe();
      if (--budget.left < 0) { complete = false; return; }
      const at = p.join(dir, e.name);
      if (e.name === ".git") {
        let gitDir: string | undefined;
        if (e.dir) gitDir = at;
        else if (!(await scanReachAsync(at, o, true))) complete = false;
        else {
          const m = /^gitdir:\s*(.+?)\s*$/m.exec((await readGitConfigFileAsync(at)) ?? "");
          if (m !== null) {
            const target = p.resolve(dir, m[1]!);
            if (!(await scanReachAsync(target, o, true))) complete = false;
            else gitDir = target;
          }
        }
        const cfg = gitDir === undefined ? undefined : await repoConfigPathsAsync(gitDir, dir, o);
        if (cfg === undefined) complete = false;
        else places.push(...cfg);
        if (gitDir !== undefined && o.git === "hooks-config") {
          places.push(...await gitHeldPathsAsync(gitDir, o));
          if (e.dir) for (const nested of await nestedGitDirs(gitDir, 0)) places.push(...await gitHeldPathsAsync(nested, o));
        }
        continue;
      }
      if (!e.dir || e.link || SCAN_SKIPPED.has(e.name)) continue;
      if (liveMounts.isPoint(at, o.os)) continue;
      const head = p.join(at, "HEAD");
      count("bot sandbox: HEAD checks");
      if (await existsAsync(head) && await existsAsync(p.join(at, "objects")) && (await existsAsync(p.join(at, "config")) || await existsAsync(p.join(at, "refs")))) {
        if (o.git === undefined || o.git === "whole") places.push(at);
        else if (o.git === "hooks-config") {
          places.push(...await gitHeldPathsAsync(at, o));
          for (const nested of await nestedGitDirs(at, 0)) places.push(...await gitHeldPathsAsync(nested, o));
        }
        const cfg = await repoConfigPathsAsync(at, at, o);
        if (cfg === undefined) complete = false;
        else places.push(...cfg);
        continue;
      }
      await walk(at, depth + 1);
    }
  };
  await walk(root, 1);
  trimListings(now);
  return { places: [...new Set(places)], complete };
}

/** As `allOrdinary`, on the disk (`pathsClassOnDisk`). */
export function allOrdinaryOnDisk(paths: readonly string[] | undefined, o: OrdinaryPathsOptions): boolean {
  return pathsClassOnDisk(paths, o) === "ordinary";
}

/** The folders on a PATH value, as `pathClass` compares them: absolute entries only (an empty entry or `.` stands for
 *  whatever folder a command runs in, which is no folder of the user's in particular, so it is left out), each as
 *  written and, when it exists, with its links followed. Cached on the value only while every entry was there: one
 *  not made yet (a `~/bin` the dotfiles name) is looked at again on the next call, so a link it becomes is followed. */
export function pathFolders(value: string | undefined, os: Os): readonly string[] {
  const v = value ?? "";
  if (cachedPath?.value === v && cachedPath.os === os) return cachedPath.folders;
  const p = os === "windows" ? win32 : posix;
  const folders: string[] = [];
  let complete = true;
  for (const raw of v.split(os === "windows" ? ";" : ":")) {
    const e = raw.trim().replace(/^"(.*)"$/, "$1");
    if (e === "" || !p.isAbsolute(e)) continue;
    const written = p.normalize(e);
    if (!folders.includes(written)) folders.push(written);
    try {
      const real = realpathSync.native(written);
      if (!folders.includes(real)) folders.push(real);
    } catch {
      complete = false;
    }
  }
  cachedPath = complete ? { value: v, os, folders } : undefined;
  return folders;
}

let cachedPath: { value: string; os: Os; folders: readonly string[] } | undefined;
