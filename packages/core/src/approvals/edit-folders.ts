// The folders a person let a bot's FILE tools work in at accept edits, from the card for an edit outside the shell's folders ("Let it work in <folder>"): kept for the session, in
// memory, and read by the bot check beside the shell's write roots. It gives the file tools nothing the card didn't say: the secret places, the run-later places, the MOSS home's
// fence and the held folders are refused per path before the level is asked, grant or no grant; and a shell command is not given the folder (the shell's roots are its sandbox's alone).
import { existsSync } from "node:fs";
import { posix, win32 } from "node:path";
import { pathWithin } from "../fence/fold";

type Os = "macos" | "linux" | "windows";

/** The most folders one session keeps, and the most sessions (oldest dropped). */
const FOLDERS_MAX = 64;
const SESSIONS_MAX = 512;

export class EditFolderGrants {
  readonly #sessions = new Map<string, { bot: string; folders: string[] }>();

  /** Whether `real` (a real path) lies in a folder this session's bot was let work in. */
  has(sessionId: string, bot: string, real: string, os: Os): boolean {
    const s = this.#sessions.get(sessionId);
    return s !== undefined && s.bot === bot && s.folders.some((f) => pathWithin(real, f, os));
  }

  grant(sessionId: string, bot: string, folder: string): void {
    let s = this.#sessions.get(sessionId);
    if (s !== undefined) this.#sessions.delete(sessionId);
    if (s !== undefined && s.bot !== bot) s = undefined; // a session id another bot held starts with nothing
    s ??= { bot, folders: [] };
    if (!s.folders.includes(folder)) s.folders.push(folder);
    while (s.folders.length > FOLDERS_MAX) s.folders.shift();
    this.#sessions.set(sessionId, s);
    while (this.#sessions.size > SESSIONS_MAX) this.#sessions.delete(this.#sessions.keys().next().value!);
  }

  folders(sessionId: string, bot: string): string[] {
    const s = this.#sessions.get(sessionId);
    return s !== undefined && s.bot === bot ? [...s.folders] : [];
  }

  /** The session ended: its folders go with it. */
  end(sessionId: string): void { this.#sessions.delete(sessionId); }
}

/** A folder for a button's label: its last two parts with the beginning elided ("…/work/proj"), so the END, the part that tells folders apart, stays visible; the card's reason line names it in full. */
export function shortFolder(folder: string): string {
  const parts = folder.split(/[\\/]+/).filter((x) => x !== "");
  const short = parts.length <= 2 ? folder : `…/${parts.slice(-2).join("/")}`;
  return short.length > 100 ? `…${short.slice(-99)}` : short; // cut at the start, never at the end: the end tells folders apart
}

/** System folders no card offers, nor any folder above one (a file in /etc is changed once, never a grant of /etc). */
const SYSTEM = ["/etc", "/usr", "/bin", "/sbin", "/lib", "/lib32", "/lib64", "/var", "/System", "/Library", "/Applications", "/private/etc", "/private/var/db", "/private/var/root", "/private/var/log", "/private/var/run", "/dev", "/proc", "/sys", "/boot", "/run", "/cores"];
/** Windows system folders (first part of the path, any drive), never offered. */
const WINDOWS_SYSTEM = ["windows", "programdata", "program files", "program files (x86)", "$recycle.bin", "system volume information"];
/** A folder under one of these must lie at least a level below the volume's own folder: `/Volumes/Disk` is the disk, `/Volumes/Disk/project` a project. */
const VOLUMES = ["/Volumes", "/mnt", "/media"];

export interface OfferDeps {
  /** The home, as a real path. */
  home: string;
  mossHome?: string;
  /** The folders on the user's PATH. */
  pathFolders?: () => readonly string[];
  os: Os;
  /** Tests: whether a folder holds a `.git` (default: the disk). */
  hasGit?: (folder: string) => boolean;
}

/** The folder a card for an edit of `real` (a real path, outside the shell's roots) offers "Let it work in": the repository's top folder when the file is inside one that isn't the
 *  home or a filesystem root, else the file's own folder; undefined (the card offers only this change) when that folder is the home or above it, a filesystem or volume root, a system
 *  folder or above one, or holds, or lies in, the MOSS home, or is or holds a folder on the PATH. */
export function editFolderOffer(real: string, deps: OfferDeps): string | undefined {
  const win = deps.os === "windows";
  const norm = (p: string): string => (win ? p.replace(/\//g, "\\") : p);
  const P = win ? win32 : posix;
  const { dirname, join, parse, sep } = P;
  const p = norm(real);
  const root = parse(p).root;
  const hasGit = deps.hasGit ?? ((f: string) => existsSync(join(f, ".git")));
  const folder = dirname(p);
  let top: string | undefined;
  for (let d = folder, guard = 0; guard < 64; guard++) {
    if (d === root || d === dirname(d) || pathWithin(deps.home, d, deps.os)) break; // the home, a folder above it, the root: never a repository's top
    if (hasGit(d)) { top = d; break; } // the nearest repository
    d = dirname(d);
  }
  const qualifies = (folder: string): boolean => {
    if (folder === root || pathWithin(deps.home, folder, deps.os)) return false; // the root, the home, a folder above the home
    const parts = folder.slice(root.length).split(sep).filter((x) => x !== "");
    if (parts.length < (!win && VOLUMES.some((v) => pathWithin(folder, v, deps.os)) ? 3 : 2)) return false; // a top-level folder, or a whole volume, is never offered
    if (win && WINDOWS_SYSTEM.includes((parts[0] ?? "").toLowerCase())) return false;
    // A direct child of the home (a folder of many projects, a dot-folder) is no project: only a repository's own top there. A dot-folder directly under the home never.
    if (pathWithin(folder, deps.home, deps.os)) {
      const rel = folder.slice(deps.home.length).split(sep).filter((x) => x !== "");
      if (rel.length === 1 && (rel[0]!.startsWith(".") || !hasGit(folder))) return false;
    }
    if (!win && SYSTEM.some((s) => pathWithin(folder, s, deps.os) || pathWithin(s, folder, deps.os))) return false;
    if (deps.mossHome !== undefined && (pathWithin(deps.mossHome, folder, deps.os) || pathWithin(folder, deps.mossHome, deps.os))) return false;
    for (const f of deps.pathFolders?.() ?? []) if (pathWithin(f, folder, deps.os) || pathWithin(folder, f, deps.os)) return false;
    if (new RegExp("[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]").test(folder)) return false; // a name that can't be shown on a card as it is

    return true;
  };
  // The repository's top first; when that can't be offered (the home, a root, a top-level folder), the file's own folder.
  for (const c of [top, folder]) if (c !== undefined && qualifies(c)) return c;
  return undefined;
}

/** Ends a conversation's folder grants when its session stops or fails (a resumed conversation asks again). Returns the unwatch. */
export function endGrantsWhenSessionStops(host: { watch(fn: (view: { id: string; status: string }) => void, o?: { private?: true }): () => void }, grants: EditFolderGrants): () => void {
  return host.watch((view) => {
    if (view.status === "stopped" || view.status === "failed") grants.end(view.id);
  }, { private: true });
}
