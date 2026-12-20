// Folders outside the home's ordinary folders that a bot's shell commands may be given (every system): another disk's
// project (`/Volumes/Work/proj`), a folder such as `/srv/site`, a dot-folder in the home. The person's decision of 2
// December: at fully automatic no card; below it one card for that one folder (`request-access.ts`); and at every level
// the NEVER-LIST below, which no answer and no level opens. Everything here judges the folder's REAL path (a link, a
// second spelling or a different letter case of a never-listed place is judged as that place), and a folder that isn't
// a plain real path is refused rather than followed.
//
// THE NEVER-LIST (each entry is a rule with its own plain sentence, so a refusal says which one):
//   - the home itself, or any folder above it (one grant of a whole home is never given);
//   - a root, or a whole disk or volume (`/`, a mount point wherever it sits, `/Volumes/<disk>` itself);
//   - a system folder, or one that holds one (`/etc`, `/usr`, `/System`, `/Library`, `/Applications`, `/var` but its
//     web and temp folders, `/private/…` but its temp folders);
//   - another account's home (`/Users/<other>`, `/home/<other>`, `/root`);
//   - MOSS's own home, or a folder holding it, and every other MOSS home on this account (the other profile's, the homes
//     MOSS was renamed from, the homes other engines recorded since boot), by path and by which folder it really is;
//   - a folder on the person's PATH, or a tool's own home (or one holding such a folder anywhere inside it);
//   - another way into any of these (a bind mount, a second mount, a firmlink: the same folder by its device and inode);
//   - on a disk that holds a whole system (`Users`, `Library`, `System`, `home`, `etc`, `Windows` at its top), that
//     system's own homes and system folders, as this computer's are;
//   - a place that runs later or keeps secrets (`~/Library`, `~/Applications`, an `.app`, a folder that holds a shell
//     start file, a login item, an editor's or a tool's settings or a secret place: `~`, `~/.config`, `~/.local`…);
//   - a git directory or what one names for its hooks (`.git`, `*.git`, a repository's `core.hooksPath`);
//   - the engine's live mount of another computer's files;
//   - a folder the person's own read rules forbid (lane BR's `personRule`: a person's rule always wins);
//   - on Linux, a disk that ignores letter case (`.GIT` would be git's `.git` there and no name can be held by case).
// Two things are given only on a card, at every level (`card` on the verdict): a folder on a network file system (other
// computers may run files from it) and one too large to look through fully for the hooks folders its repositories name.
// Inside a granted folder the shell's usual holds apply as everywhere (`shellRunLaterDenies`: every `.git`, the
// run-later names, `*.app`, the PATH folders, the secret places), written under the folder as a root.
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, posix, win32 } from "node:path";
import type { Os } from "@waifucave/moss-protocol";
import { autoRunEntries, secretReadPlaces } from "../contracts/fence";
import { liveMounts } from "../fence/live-mounts";
import { pathKey, pathWithin } from "../fence/fold";
import { runLaterExtras } from "../fence/run-later";
import { deniedMossHomes } from "../fence/mount-homes";
import { SCAN_BUDGET } from "../fence/sandbox-settings";
import { defaultMossHomeSpellings } from "../mount/engine-records";
import { renamedFromHomes } from "../other-installs";
import { gitRunLaterPlaces, type PathClass } from "./ordinary-paths";

/** The rule a refusal comes from: stable names, for rows and for the report. */
export type OutsideRule =
  | "not-real" | "missing" | "home-or-above" | "root-or-disk" | "system" | "other-account" | "moss-home"
  | "path-folder" | "protected-place" | "git-internals" | "live-mount" | "person-rule" | "case-folding-disk" | "second-path";

/** Why a folder that passes the never-list still needs a card, at every level. */
export type OutsideCardRule = "network-share" | "scan-cut";

export type OutsideVerdict =
  | { ok: true; card?: { rules: OutsideCardRule[]; say: string } }
  | { ok: false; rule: OutsideRule; say: string };

export interface OutsideDeps {
  /** The user's home (its real path is read too). */
  home: string;
  mossHome?: string;
  os: "macos" | "linux" | "windows";
  /** The folders their shells run programs from, and the tool homes: `hostShellHeldFolders`. */
  heldFolders: () => readonly string[];
  /** R1's class of a folder on this computer's disk (`pathsClassOnDisk`). */
  pathClass: (paths: readonly string[]) => PathClass;
  /** A sentence when the person's own read rules forbid the folder (lane BR's list), else undefined. */
  personRule?: (real: string) => string | undefined;
  /** Tests: whether `real` is the top of a mounted disk, and whether its disk ignores letter case. Default: the disk. */
  mountPoint?: (real: string) => boolean;
  foldsCase?: (real: string) => boolean;
  /** The MOSS homes besides `mossHome`. Default: the two profiles' default homes, the homes MOSS was renamed from and the
   *  homes other engines started on since boot (`deniedMossHomes`). */
  mossHomes?: () => readonly string[];
  /** Tests: a folder's identity (device and inode). Default: the disk's. */
  identityOf?: (p: string) => string | undefined;
  /** Tests: the top folder of the disk `real` is on. Default: the disk's (the nearest folder whose parent is on another device). */
  volumeRoot?: (real: string) => string | undefined;
  /** Tests: whether `real` is on a network file system. Default: the mount table's. */
  networkShare?: (real: string) => boolean;
  /** Tests: whether the look for repositories' hooks folders in `real` finishes. Default: the sandbox's own look, its own budget. */
  scanComplete?: (real: string) => boolean;
  /** Looked again at a draw (a kept grant): the rules only, never the two that need a card (they were answered when it was given). */
  recheck?: boolean;
}

/** Real path of `p`, or undefined when it can't be read. */
function realOf(p: string): string | undefined {
  try { return realpathSync.native(p); } catch { return undefined; }
}

/** Whether `real` is the top folder of a mounted disk: its device differs from its parent's. */
function isMountPoint(real: string): boolean {
  try { return statSync(real).dev !== statSync(dirname(real)).dev; } catch { return false; }
}

/** Whether the disk `real` is on ignores letter case: its name with the case of its letters swapped opens the same
 *  folder. A name with no letters is judged by the nearest parent that has some. Reads only (a `stat`), never writes. */
function diskFoldsCase(real: string): boolean {
  let at = real;
  for (let i = 0; i < 16 && at !== dirname(at); i++, at = dirname(at)) {
    const name = posix.basename(at);
    const swapped = name.replace(/[A-Za-z]/g, (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()));
    if (swapped === name) continue;
    try {
      const a = statSync(at), b = statSync(posix.join(dirname(at), swapped));
      return a.ino === b.ino && a.dev === b.dev;
    } catch { return false; }
  }
  return false;
}

/** A folder's identity: its device and inode. */
function idOf(p: string): string | undefined {
  try { const st = statSync(p, { bigint: true }); return `${st.dev}:${st.ino}`; } catch { return undefined; }
}

/** The top folder of the disk `real` is on: climbing while the parent is on the same device. */
function volumeRootOf(real: string): string | undefined {
  let at = real;
  for (let i = 0; i < 64 && !existsSync(at) && at !== dirname(at); i++) at = dirname(at);
  try {
    let dev = statSync(at).dev;
    for (let i = 0; i < 64 && at !== dirname(at); i++) {
      const parent = dirname(at);
      if (statSync(parent).dev !== dev) return at;
      at = parent;
      dev = statSync(at).dev;
    }
    return at;
  } catch { return undefined; }
}

/** File systems of other computers: what a share's own machine, or anyone it lets in, writes into a folder shows up here. */
const NETWORK_FS = /^(nfs\d?|cifs|smb3?|smbfs|afpfs|webdav|davfs|davfs2|ftp|9p|ceph|glusterfs|afs|ncpfs|macfuse|osxfuse|fusefs|fuse\.(sshfs|s3fs|rclone|davfs2|curlftpfs|gcsfuse|goofys))$/;

/** The mounts a mount table lists, as `{ at, type }`: Linux's `/proc/self/mountinfo`, or macOS's `mount` output. */
export function parseMounts(os: "macos" | "linux", text: string): { at: string; type: string }[] {
  const mounts: { at: string; type: string }[] = [];
  for (const line of text.split("\n")) {
    if (os === "linux") {
      const sep = line.indexOf(" - ");
      if (sep < 0) continue;
      const at = (line.slice(0, sep).split(" ")[4] ?? "").replace(/\\([0-7]{3})/g, (_, o: string) => String.fromCharCode(parseInt(o, 8)));
      mounts.push({ at, type: line.slice(sep + 3).split(" ")[0] ?? "" });
    } else {
      const m = / on (\/.*) \(([A-Za-z0-9_.-]+)[,)]/.exec(line);
      if (m !== null) mounts.push({ at: m[1]!, type: m[2]! });
    }
  }
  return mounts;
}

/** Whether `real` is on a network file system: the mount with the longest mount point that holds it says so. */
export function onNetworkMount(real: string, mounts: readonly { at: string; type: string }[]): boolean {
  let best: { at: string; type: string } | undefined;
  for (const m of mounts) if ((real === m.at || real.startsWith(m.at === "/" ? "/" : `${m.at}/`)) && (best === undefined || m.at.length >= best.at.length)) best = m;
  return best !== undefined && NETWORK_FS.test(best.type);
}

/** Whether `real` is on a network file system, by this computer's mount table (read only). */
function onNetworkShare(real: string, os: "macos" | "linux"): boolean {
  try {
    const text = os === "linux" ? readFileSync("/proc/self/mountinfo", "utf8") : (spawnSync("/sbin/mount", [], { encoding: "utf8", timeout: 3000 }).stdout ?? "");
    return onNetworkMount(real, parseMounts(os, text));
  } catch { return false; }
}

/** System folders, as real paths: nothing at or under one, and no folder that holds one, is ever given. */
const SYSTEM_MACOS = ["/System", "/Library", "/Applications", "/usr", "/bin", "/sbin", "/etc", "/var", "/cores", "/dev", "/opt/homebrew"];
const SYSTEM_LINUX = ["/etc", "/usr", "/bin", "/sbin", "/lib", "/lib32", "/lib64", "/libx32", "/boot", "/dev", "/proc", "/sys", "/run", "/root", "/snap", "/lost+found", "/var"];
/** The temp and web folders inside a system folder that stay givable (a project may live there); the shared temp roots themselves never. */
const OPEN_INSIDE: Record<"macos" | "linux", readonly string[]> = {
  macos: ["/private/var/folders", "/private/var/tmp", "/private/tmp"],
  linux: ["/var/tmp", "/var/www"],
};
/** On macOS the real forms of `/etc`, `/var` and `/tmp` are under `/private`. */
const PRIVATE = "/private";
/** Where accounts' homes sit: another account's folder inside one is never given. */
const ACCOUNT_ROOTS: Record<"macos" | "linux", readonly string[]> = { macos: ["/Users"], linux: ["/home"] };
/** Folders where a disk is mounted by name: the disk itself is the folder one level in (two on Linux's `/media/<user>`). */
const VOLUME_ROOTS: readonly { root: string; depth: number }[] = [
  { root: "/Volumes", depth: 1 }, { root: "/mnt", depth: 1 }, { root: "/media", depth: 2 }, { root: "/run/media", depth: 2 },
];

/** The plain sentences, by rule. `shown` is the folder as the person reads it. */
const SAY: Record<OutsideRule, (shown: string, extra?: string) => string> = {
  "not-real": (s) => `${s} isn't a folder's own real path (a link, or another spelling of one): shell commands are only given the real folder.`,
  "missing": (s) => `${s} doesn't exist: shell commands are only given a folder that is already there, so ask the person to make it.`,
  "home-or-above": (s) => `${s} is the person's home or a folder above it: shell commands never get write access to a whole home, only to a folder inside it.`,
  "root-or-disk": (s) => `${s} is a disk's top or a root, not a project folder: shell commands never get write access to a whole disk or volume, only to a folder inside one.`,
  "system": (s) => `${s} is, or holds, a system folder: shell commands never get write access to it.`,
  "other-account": (s) => `${s} belongs to another account on this environment: shell commands never get write access to it.`,
  "moss-home": (s) => `${s} is, or holds, MOSS's own folder: shell commands never get write access to it.`,
  "path-folder": (s, e) => `${s} is, or holds, a folder your shells run programs from${e === undefined ? "" : ` (${e})`}: shell commands never get write access to it.`,
  "protected-place": (s, e) => `${s} ${e ?? "holds a place that runs later or keeps secrets"}: shell commands never get write access to it.`,
  "git-internals": (s) => `${s} is inside a git repository's own folder, or holds the hooks a repository names: shell commands never get write access to it.`,
  "live-mount": (s) => `${s} shows another environment's files: shell commands never get write access to it from here.`,
  "person-rule": (s, e) => `${s} is a place your own read rules keep bots out of${e === undefined ? "" : ` (${e})`}: shell commands never get write access to it.`,
  "second-path": (s, e) => `${s} is another way into ${e ?? "a place that is never given"} (a second mount of the same folder): shell commands never get write access to it.`,
  "case-folding-disk": (s) => `${s} is on a disk that ignores letter case, where a .GIT would be git's .git and cannot be held by name: shell commands never get write access to it on Linux.`,
};

/** Whether `real` is a folder a bot's shell commands may be given, though it isn't one of the home's ordinary folders. The caller has
 *  already refused hidden characters (`neverGiven`) and the held start-up places by name (`heldPlace`). Never for a path that isn't its
 *  folder's own real path. `shown` is how the folder is named in the sentence (the caller's, with hiding characters removed). */
/** Windows' system folders, under a disk's top or the home drive's top. */
const WINDOWS_SYSTEM_TOPS = ["Windows", "Program Files", "Program Files (x86)", "ProgramData", "System Volume Information"];

/** A folder's identity on Windows: device and file index; an index of 0 (some volumes report none) says nothing. */
function idOfWin(p: string): string | undefined {
  try { const st = statSync(p, { bigint: true }); return st.ino === 0n ? undefined : `${st.dev}:${st.ino}`; } catch { return undefined; }
}

/** Whether `at` is a second way into a never-given `places` folder on Windows: some folder on the way up from `at` (itself
 *  included) is the same folder, by device and file index, as one of them while its path is not that place's own. */
function secondPathWin(at: string, places: readonly string[], deps: OutsideDeps): string | undefined {
  const identity = deps.identityOf ?? idOfWin;
  const known = new Map<string, { keys: Set<string>; first: string }>();
  const add = (p: string) => {
    const id = identity(p);
    if (id === undefined) return;
    const k = known.get(id);
    if (k === undefined) known.set(id, { keys: new Set([pathKey(p, "windows")]), first: p });
    else k.keys.add(pathKey(p, "windows"));
  };
  for (const p of places) add(p);
  for (let p = at, i = 0; i < 128; i++) {
    const id = identity(p);
    const k = id === undefined ? undefined : known.get(id);
    if (k !== undefined && !k.keys.has(pathKey(p, "windows"))) return k.first;
    const up = win32.dirname(p);
    if (up === p) break;
    p = up;
  }
  return undefined;
}

/** The never-list on Windows, the same rules as macOS and Linux read with Windows' separators and drives: a folder on
 *  another disk (`D:\work\proj`) is given as `/srv/site` is; a whole disk (`D:\`), a system folder (`C:\Windows`,
 *  `D:\Windows` on a disk that holds a whole system), another account's home (`C:\Users\<other>`), MOSS's own home,
 *  a PATH folder or tool home, a run-later or secret place (its AppData and the `autoRunEntries`/`secretReadPlaces`
 *  lists), a git directory, a live mount, or a place the person's read rules name are never given. A UNC folder is
 *  on a network share, so it asks on a card at every level, as a share does elsewhere. */
function windowsVerdict(real: string, deps: OutsideDeps, shown: string): OutsideVerdict {
  const no = (rule: OutsideRule, extra?: string): OutsideVerdict => ({ ok: false, rule, say: SAY[rule](shown, extra) });
  const within = (p: string, root: string) => pathWithin(p, root, "windows");
  const key = (p: string) => pathKey(p, "windows");
  // A plain, absolute, normalised path; where it exists, its own real path (a link, or a second spelling, is refused, not followed).
  if (!win32.isAbsolute(real)) return no("not-real");
  const root = win32.parse(real).root;
  const trimmed = real.replace(/[\\/]+$/, "");
  if (trimmed.length < real.length && real.length > root.length) return no("not-real");
  if (win32.normalize(real).replace(/[\\/]+$/, "") !== trimmed) return no("not-real");
  const canon = realOf(real);
  if (canon !== undefined && key(canon) !== key(real)) return no("not-real");
  const at = canon ?? real;
  const homes = [...new Set([deps.home, realOf(deps.home) ?? deps.home])];
  const mossNames = deps.mossHome === undefined ? [] : [deps.mossHome, ...(deps.mossHomes?.() ?? [
    ...deniedMossHomes(deps.mossHome), ...defaultMossHomeSpellings(deps.home), ...renamedFromHomes(deps.home),
    ...(realOf(deps.home) === undefined || realOf(deps.home) === deps.home ? [] : [...defaultMossHomeSpellings(realOf(deps.home)!), ...renamedFromHomes(realOf(deps.home)!)]),
  ])];
  const mosses = [...new Set(mossNames.flatMap((m) => [m, realOf(m) ?? m]))];
  // A disk's top first (it holds the home too), then the home or a folder above it.
  if (key(at) === key(root)) return no("root-or-disk");
  if ((deps.mountPoint ?? (() => false))(at)) return no("root-or-disk");
  if (homes.some((h) => within(h, at))) return no("home-or-above");
  // Another way in (a subst drive, a junction target reached by a second name): judged by which folder it really is.
  const atTop = win32.parse(at).root;
  const atTopKey = atTop.toLowerCase();
  const homeTops = [...new Set(homes.map((h) => win32.parse(h).root.toLowerCase()))];
  const systemPlaces = [...new Set([atTop, ...homeTops].flatMap((t) => WINDOWS_SYSTEM_TOPS.map((s) => win32.join(t, s))))];
  const second = secondPathWin(at, [...homes, ...mosses, ...systemPlaces], deps);
  if (second !== undefined) return no("second-path", second);
  // This computer's system folders (on the home's own drive), and a whole-system disk's, read from that disk's top.
  const onHomeDrive = homeTops.includes(atTopKey);
  if (onHomeDrive && systemPlaces.some((s) => win32.parse(s).root.toLowerCase() === atTopKey && (within(at, s) || within(s, at)))) return no("system");
  if (!homes.some((h) => within(at, h)) && !homeTops.includes(atTopKey)) {
    const refused = onWindowsSystemDisk(at, deps, within);
    if (refused !== undefined) return no(refused);
  }
  // Another account's home on this computer: `<drive>\Users\<other>` (the shared `Public` folder's insides are shared, not anyone's;
  // the home's own account folder is this account, judged outside the home by the rules below).
  for (const h of homes) {
    const users = win32.join(win32.parse(h).root, "Users");
    if (!within(at, users) || within(at, h)) continue;
    const rel = at.slice(users.length).split(/[\\/]+/).filter(Boolean);
    if ((rel[0] ?? "").toLowerCase() === "public" && rel.length > 1) continue;
    const ownRel = h.slice(users.length).split(/[\\/]+/).filter(Boolean);
    if (rel[0] !== undefined && ownRel[0] !== undefined && key(rel[0]) === key(ownRel[0])) continue;
    return no("other-account");
  }
  if (mosses.some((m) => within(m, at) || within(at, m))) return no("moss-home");
  for (const f of deps.heldFolders()) {
    if (within(at, f) || within(f, at)) return no("path-folder", key(f) === key(at) ? undefined : win32.basename(f));
  }
  // In the home: AppData (where start-up items and settings live), or a run-later or secret place, or a folder holding one.
  for (const h of homes) {
    if (!within(at, h)) continue;
    const rel = at.slice(h.length).split(/[\\/]+/).filter(Boolean);
    if ((rel[0] ?? "").toLowerCase() === "appdata") return no("protected-place", "is in your AppData folder, where start-up items and settings live");
    let entries: { path: string }[] = [];
    try { entries = [...autoRunEntries("windows", h, runLaterExtras("windows", h)), ...secretReadPlaces("windows", h)]; } catch { /* the list can't be read: nothing more is known here */ }
    const hit = entries.find((e) => within(e.path, at) || within(at, e.path));
    if (hit !== undefined) {
      const name = within(hit.path, h) ? hit.path.slice(h.length).replace(/^[\\/]+/, "") : win32.basename(hit.path);
      return no("protected-place", within(at, hit.path) ? `is, or is inside, ~\\${name}, a place that runs later or keeps secrets` : `holds ~\\${name}, a place that runs later or keeps secrets, so it can't be one folder to write in`);
    }
  }
  // From here the rules read the disk: the folder has to be there, and be a folder itself.
  let st;
  try { st = lstatSync(at); } catch { return no("missing"); }
  if (st.isSymbolicLink() || !st.isDirectory()) return no("not-real");
  if (deps.pathClass([at]) === "card") return no("git-internals");
  if (liveMounts.holding(at, "windows") !== undefined) return no("live-mount");
  const rule = deps.personRule?.(at);
  if (rule !== undefined) return no("person-rule", rule);
  if (deps.recheck === true) return { ok: true };
  const rules: OutsideCardRule[] = [];
  if ((deps.networkShare ?? ((f: string) => /^\\\\/.test(win32.normalize(f))))(at)) rules.push("network-share");
  const scanned = deps.scanComplete ?? ((f: string) => gitRunLaterPlaces(f, { home: homes[0]!, os: "windows" }, { left: SCAN_BUDGET }).complete);
  if (!scanned(at)) rules.push("scan-cut");
  if (rules.length === 0) return { ok: true };
  const say = [
    rules.includes("network-share") ? "It is on a network share: other environments may run files from it." : undefined,
    rules.includes("scan-cut") ? "It is too large for MOSS to check fully: a git repository kept under another name, or a hooks folder a repository's settings point to, past what MOSS looked through, isn't protected." : undefined,
  ].filter((x): x is string => x !== undefined).join(" ");
  return { ok: true, card: { rules, say } };
}

/** When `at` is on a Windows disk that holds a whole system at its top (two or more of `Users`, `Windows`,
 *  `Program Files`…), that system's system folders and every account's home, read relative to the disk's top. */
function onWindowsSystemDisk(at: string, deps: OutsideDeps, within: (p: string, root: string) => boolean): "system" | "other-account" | undefined {
  const top = (deps.volumeRoot ?? ((f: string) => win32.parse(f).root))(at);
  if (top === undefined) return undefined;
  let names: string[] = [];
  try { names = readdirSync(top).map((n) => n.toLowerCase()); } catch { return undefined; }
  if (SYSTEM_DISK_MARKERS.filter((m) => names.includes(m)).length < 2) return undefined;
  if (WINDOWS_SYSTEM_TOPS.some((s) => { const x = win32.join(top, s); return within(at, x) || within(x, at); })) return "system";
  const users = win32.join(top, "Users");
  if (within(at, users)) {
    const rel = at.slice(users.length).split(/[\\/]+/).filter(Boolean);
    if (!((rel[0] ?? "").toLowerCase() === "public" && rel.length > 1)) return "other-account";
  }
  return undefined;
}

export function outsideFolderVerdict(real: string, deps: OutsideDeps, shown: string = real): OutsideVerdict {
  if (deps.os === "windows") return windowsVerdict(real, deps, shown);
  const os = deps.os;
  const no = (rule: OutsideRule, extra?: string): OutsideVerdict => ({ ok: false, rule, say: SAY[rule](shown, extra) });
  const key = (p: string) => pathKey(p, os);
  const within = (p: string, root: string) => pathWithin(p, root, os);

  // A plain, absolute, normalised path; where it exists, its own real path (a link, or a second spelling, is refused, not followed).
  if (!posix.isAbsolute(real) || posix.normalize(real).replace(/\/+$/, "") !== real.replace(/\/+$/, "") || (real.length > 1 && real.endsWith("/"))) return no("not-real");
  const canon = realOf(real);
  if (canon !== undefined && key(canon) !== key(real)) return no("not-real");
  // The rules below judge the on-disk spelling where there is one (macOS spells a path as the disk has it); a folder not there yet is judged as given.
  const at = canon ?? real;

  const homes = [...new Set([deps.home, realOf(deps.home) ?? deps.home])];
  // MOSS's own home and every other MOSS home on this account: the other profile's (`~/.moss` and `~/.moss-dev`), the homes MOSS was renamed from, and the homes other engines recorded since boot.
  const mossNames = deps.mossHome === undefined ? [] : [deps.mossHome, ...(deps.mossHomes?.() ?? [
    ...deniedMossHomes(deps.mossHome), ...defaultMossHomeSpellings(deps.home), ...renamedFromHomes(deps.home),
    ...(realOf(deps.home) === undefined || realOf(deps.home) === deps.home ? [] : [...defaultMossHomeSpellings(realOf(deps.home)!), ...renamedFromHomes(realOf(deps.home)!)]),
  ])];
  const mosses = [...new Set(mossNames.flatMap((m) => [m, realOf(m) ?? m]))];

  // A root first (it holds the home too), then the home or a folder above it.
  if (at.split("/").filter(Boolean).length === 0) return no("root-or-disk");
  if (homes.some((h) => within(h, at))) return no("home-or-above");
  // Another way into a place that is never given (a bind mount, a second mount, a firmlink): judged by which folder it really is, not by its path.
  const second = secondPath(at, [...homes, ...mosses], deps, os);
  if (second !== undefined) return no("second-path", second);
  // Another account's home, whichever way this computer lays them out; `/Users/Shared` is shared, not anyone's.
  const accountRoots = new Set([...ACCOUNT_ROOTS[os], ...homes.map((h) => posix.dirname(h)).filter((d) => d.split("/").filter(Boolean).length === 1)]);
  for (const root of accountRoots) {
    if (!within(at, root)) continue;
    if (homes.some((h) => within(at, h))) continue;
    if (os === "macos" && within(at, `${root}/Shared`) && key(at) !== key(`${root}/Shared`)) continue;
    return no("other-account");
  }
  // The shared temp roots themselves are no project; a folder inside one is (checked by the system rule's exception).
  // A root, or a whole disk.
  const parts = at.split("/").filter(Boolean);
  if (parts.length === 0) return no("root-or-disk");
  for (const v of VOLUME_ROOTS) if (within(at, v.root) && parts.length < v.root.split("/").filter(Boolean).length + v.depth + 1) return no("root-or-disk");
  if ((deps.mountPoint ?? isMountPoint)(at)) return no("root-or-disk");
  // A top-level folder (`/srv`, `/data`) is a place projects live in, not a project: a folder inside it is.
  if (parts.length < 2) return no("root-or-disk");
  // A disk that holds a whole system (an old Mac's, a Linux root, a Windows disk): its homes and system folders are refused as this computer's are.
  if (!homes.some((h) => within(at, h))) {
    const refused = onSystemDisk(at, deps, os, within);
    if (refused !== undefined) return no(refused);
  }
  // System folders (at, under, or holding one), but the temp and web folders inside them.
  const system = [...(os === "macos" ? SYSTEM_MACOS : SYSTEM_LINUX)];
  if (os === "macos") system.push(`${PRIVATE}/etc`, `${PRIVATE}/var`, `${PRIVATE}/tmp`, `${PRIVATE}/cores`);
  const openInside = OPEN_INSIDE[os];
  const inOpen = openInside.some((o) => within(at, o) && key(at) !== key(o));
  const holdsSystem = system.some((s) => within(s, at));
  const inSystem = system.some((s) => within(at, s));
  if ((!inOpen && (inSystem || holdsSystem)) || key(at) === key(PRIVATE) || (os === "macos" && at.toLowerCase().startsWith("/system/"))) {
    // `/private/tmp` and `/var/tmp` themselves are shared, never a grant; a folder inside is.
    return no("system");
  }
  if (openInside.some((o) => key(at) === key(o))) return no("system");
  // MOSS's own home, or a folder holding it.
  if (mosses.some((m) => within(m, at) || within(at, m))) return no("moss-home");
  // A folder your shells run programs from: this one, one inside it, or one that holds one at its top.
  // (Anywhere inside it too: a folder renamed above a held one, and a fresh one made in its place, would be no longer held on Linux.)
  for (const f of deps.heldFolders()) {
    if (within(at, f) || within(f, at)) return no("path-folder", f === at ? undefined : posix.basename(f));
  }
  // A place that runs later or keeps secrets, in a home: Library, Applications, an app, or a folder holding a start file, login item or secret.
  for (const h of homes) {
    if (!within(at, h)) continue;
    const rel = at.slice(h.length).split("/").filter(Boolean);
    if (os === "macos" && ["library", "applications"].includes((rel[0] ?? "").toLowerCase())) return no("protected-place", "is in your Library or Applications folder, where start-up items and apps live");
  }
  if (parts.some((p) => /\.app$/i.test(p))) return no("protected-place", "is inside an app");
  for (const h of homes) {
    let entries: { path: string }[] = [];
    try { entries = [...autoRunEntries(os, h, runLaterExtras(os, h)), ...secretReadPlaces(os, h)]; } catch { /* the list can't be read: nothing more is known here */ }
    const hit = entries.find((e) => within(e.path, at) || within(at, e.path));
    if (hit !== undefined) {
      const name = within(hit.path, h) ? hit.path.slice(h.length).replace(/^\/+/, "") : posix.basename(hit.path);
      return no("protected-place", within(at, hit.path) ? `is, or is inside, ~/${name}, a place that runs later or keeps secrets` : `holds ~/${name}, a place that runs later or keeps secrets, so it can't be one folder to write in`);
    }
  }
  // From here the rules read the disk: the folder has to be there, and be a folder itself.
  let st;
  try { st = lstatSync(at); } catch { return no("missing"); }
  if (st.isSymbolicLink() || !st.isDirectory()) return no("not-real");
  // Git: the repository's own folders, and what its config names for hooks.
  if (deps.pathClass([at]) === "card") return no("git-internals");
  // Another computer's files, as the engine shows them here.
  if (liveMounts.holding(at, os) !== undefined) return no("live-mount");
  // The person's own read rules always win.
  const rule = deps.personRule?.(at);
  if (rule !== undefined) return no("person-rule", rule);
  // Linux: a disk that ignores case can't hold `.git` by name.
  if (os === "linux" && (deps.foldsCase ?? diskFoldsCase)(at)) return no("case-folding-disk");
  // What a card must be asked for at every level, answered when a kept grant is looked at again.
  if (deps.recheck === true) return { ok: true };
  const rules: OutsideCardRule[] = [];
  if ((deps.networkShare ?? ((f: string) => onNetworkShare(f, os)))(at)) rules.push("network-share");
  const scanned = deps.scanComplete ?? ((f: string) => gitRunLaterPlaces(f, { home: homes[0]!, os }, { left: SCAN_BUDGET }).complete);
  if (!scanned(at)) rules.push("scan-cut");
  if (rules.length === 0) return { ok: true };
  const say = [
    rules.includes("network-share") ? "It is on a network share: other environments may run files from it." : undefined,
    rules.includes("scan-cut") ? "It is too large for MOSS to check fully: a git repository kept under another name, or a hooks folder a repository's settings point to, past what MOSS looked through, isn't protected." : undefined,
  ].filter((x): x is string => x !== undefined).join(" ");
  return { ok: true, card: { rules, say } };
}

/** The names a disk's top folder holds when it is a whole system's. */
const SYSTEM_DISK_MARKERS = ["users", "system", "library", "applications", "home", "etc", "usr", "var", "windows", "program files"];
const OS_TOPS: ReadonlySet<string> = new Set(["users", "private", "applications", "library", "opt", "usr", "system", "cores", "home", "volumes", "mnt", "media", "run", "var", "etc", "srv", "tmp", "dev", "proc", "sys", "boot", "root", "snap", "bin", "sbin", "lib"]);
const WINDOWS_SYSTEM = ["/Windows", "/Program Files", "/Program Files (x86)", "/ProgramData"];

/** When `at` is on a disk that holds a whole system at its top (two or more of `Users`, `System`, `Library`, `home`, `etc`,
 *  `Windows`…), the rule that refuses it as that system's own place: its system folders and every account's home, read
 *  RELATIVE TO THE DISK'S TOP (a planted start-up item there runs when the disk boots or is migrated, whoever owns it). */
function onSystemDisk(at: string, deps: OutsideDeps, os: "macos" | "linux", within: (p: string, root: string) => boolean): "system" | "other-account" | undefined {
  const top = (deps.volumeRoot ?? volumeRootOf)(at);
  if (top === undefined || top === "/" || posix.dirname(at) === at) return undefined;
  // macOS's own volumes show through `/` as firmlinks (`/private`, `/Users`…): a one-part top by an OS name is this computer's own, judged by the rules above.
  if (top.split("/").filter(Boolean).length < 2 && OS_TOPS.has(top.slice(1).toLowerCase())) return undefined;
  let names: string[] = [];
  try { names = readdirSync(top).map((n) => n.toLowerCase()); } catch { return undefined; }
  if (SYSTEM_DISK_MARKERS.filter((m) => names.includes(m)).length < 2) return undefined;
  const at_ = (rel: string) => posix.join(top, rel);
  // Every account's home on that system, the shared one inside `Users` left out as on this computer.
  for (const root of ["/Users", "/home", "/Documents and Settings"]) {
    const base = at_(root);
    if (!within(at, base) && !within(base, at)) continue;
    if (within(at, at_(`${root}/Shared`)) && at !== at_(`${root}/Shared`)) continue;
    return "other-account";
  }
  const system = [...SYSTEM_MACOS, ...SYSTEM_LINUX, ...WINDOWS_SYSTEM, `${PRIVATE}/etc`, `${PRIVATE}/var`, `${PRIVATE}/tmp`].map(at_);
  if (system.some((x) => within(at, x) || within(x, at))) return "system";
  void os;
  return undefined;
}

/** Which never-given folder `at` is a second way into: some folder on the way up from `at` (itself included) is the same
 *  folder, by device and inode, as one of `places` (the homes, MOSS's, the system folders, the PATH's and the held
 *  places in the homes) while its path is not that place's own. A bind mount, a second mount of a disk or share, an NFS
 *  or `/net` path and a firmlink are all that. Undefined when none is. */
function secondPath(at: string, places: readonly string[], deps: OutsideDeps, os: "macos" | "linux"): string | undefined {
  const identity = deps.identityOf ?? idOf;
  const key = (p: string) => pathKey(p, os);
  const known = new Map<string, { keys: Set<string>; first: string }>();
  const add = (p: string) => {
    const id = identity(p);
    if (id === undefined) return;
    const k = known.get(id);
    if (k === undefined) known.set(id, { keys: new Set([key(p)]), first: p });
    else k.keys.add(key(p));
  };
  for (const p of places) add(p);
  for (const s of os === "macos" ? [...SYSTEM_MACOS, `${PRIVATE}/etc`, `${PRIVATE}/var`] : SYSTEM_LINUX) { add(s); const r = realOf(s); if (r !== undefined) add(r); }
  try { for (const f of deps.heldFolders()) add(f); } catch { /* no held folders known */ }
  for (const h of places.filter((p) => deps.home === p || realOf(deps.home) === p)) {
    try { for (const e of [...autoRunEntries(os, h, runLaterExtras(os, h)), ...secretReadPlaces(os, h)]) add(e.path); } catch { /* the list can't be read */ }
  }
  for (let p = at, i = 0; i < 128; i++) {
    const id = identity(p);
    const k = id === undefined ? undefined : known.get(id);
    if (k !== undefined && !k.keys.has(key(p))) return k.first;
    const up = posix.dirname(p);
    if (up === p) break;
    p = up;
  }
  return undefined;
}
