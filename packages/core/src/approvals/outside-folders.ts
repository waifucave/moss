// Folders outside the home's ordinary folders that a bot's shell commands may be given (macOS and Linux): another disk's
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
//   - MOSS's own home, or a folder holding it;
//   - a folder on the person's PATH, or a tool's own home (or one holding such a folder at its top);
//   - a place that runs later or keeps secrets (`~/Library`, `~/Applications`, an `.app`, a folder that holds a shell
//     start file, a login item, an editor's or a tool's settings or a secret place: `~`, `~/.config`, `~/.local`…);
//   - a git directory or what one names for its hooks (`.git`, `*.git`, a repository's `core.hooksPath`);
//   - the engine's live mount of another computer's files;
//   - a folder the person's own read rules forbid (lane BR's `personRule`: a person's rule always wins);
//   - on Linux, a disk that ignores letter case (`.GIT` would be git's `.git` there and no name can be held by case).
// Inside a granted folder the shell's usual holds apply as everywhere (`shellRunLaterDenies`: every `.git`, the
// run-later names, `*.app`, the PATH folders, the secret places), written under the folder as a root.
import { lstatSync, realpathSync, statSync } from "node:fs";
import { dirname, posix } from "node:path";
import type { Os } from "@waifucave/moss-protocol";
import { autoRunEntries, secretReadPlaces } from "../contracts/fence";
import { liveMounts } from "../fence/live-mounts";
import { pathKey, pathWithin } from "../fence/fold";
import { runLaterExtras } from "../fence/run-later";
import type { PathClass } from "./ordinary-paths";

/** The rule a refusal comes from: stable names, for rows and for the report. */
export type OutsideRule =
  | "not-real" | "missing" | "home-or-above" | "root-or-disk" | "system" | "other-account" | "moss-home"
  | "path-folder" | "protected-place" | "git-internals" | "live-mount" | "person-rule" | "case-folding-disk";

export type OutsideVerdict = { ok: true } | { ok: false; rule: OutsideRule; say: string };

export interface OutsideDeps {
  /** The user's home (its real path is read too). */
  home: string;
  mossHome?: string;
  os: "macos" | "linux";
  /** The folders their shells run programs from, and the tool homes: `hostShellHeldFolders`. */
  heldFolders: () => readonly string[];
  /** R1's class of a folder on this computer's disk (`pathsClassOnDisk`). */
  pathClass: (paths: readonly string[]) => PathClass;
  /** A sentence when the person's own read rules forbid the folder (lane BR's list), else undefined. */
  personRule?: (real: string) => string | undefined;
  /** Tests: whether `real` is the top of a mounted disk, and whether its disk ignores letter case. Default: the disk. */
  mountPoint?: (real: string) => boolean;
  foldsCase?: (real: string) => boolean;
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
  "other-account": (s) => `${s} belongs to another account on this computer: shell commands never get write access to it.`,
  "moss-home": (s) => `${s} is, or holds, MOSS's own folder: shell commands never get write access to it.`,
  "path-folder": (s, e) => `${s} is, or holds at its top, a folder your shells run programs from${e === undefined ? "" : ` (${e})`}: shell commands never get write access to it.`,
  "protected-place": (s, e) => `${s} ${e ?? "holds a place that runs later or keeps secrets"}: shell commands never get write access to it.`,
  "git-internals": (s) => `${s} is inside a git repository's own folder, or holds the hooks a repository names: shell commands never get write access to it.`,
  "live-mount": (s) => `${s} shows another computer's files: shell commands never get write access to it from here.`,
  "person-rule": (s, e) => `${s} is a place your own read rules keep bots out of${e === undefined ? "" : ` (${e})`}: shell commands never get write access to it.`,
  "case-folding-disk": (s) => `${s} is on a disk that ignores letter case, where a .GIT would be git's .git and cannot be held by name: shell commands never get write access to it on Linux.`,
};

/** Whether `real` is a folder a bot's shell commands may be given, though it isn't one of the home's ordinary folders. The caller has
 *  already refused hidden characters (`neverGiven`) and the held start-up places by name (`heldPlace`). Never for a path that isn't its
 *  folder's own real path. `shown` is how the folder is named in the sentence (the caller's, with hiding characters removed). */
export function outsideFolderVerdict(real: string, deps: OutsideDeps, shown: string = real): OutsideVerdict {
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
  const mosses = deps.mossHome === undefined ? [] : [...new Set([deps.mossHome, realOf(deps.mossHome) ?? deps.mossHome])];

  // A root first (it holds the home too), then the home or a folder above it.
  if (at.split("/").filter(Boolean).length === 0) return no("root-or-disk");
  if (homes.some((h) => within(h, at))) return no("home-or-above");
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
  for (const f of deps.heldFolders()) {
    if (within(at, f) || key(posix.dirname(f)) === key(at)) return no("path-folder", f === at ? undefined : posix.basename(f));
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
  return { ok: true };
}
