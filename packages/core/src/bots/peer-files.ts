// What another computer's tool calls save here: `<MOSS home>/peer-files/peer-<hash of its device id>/`, written ONLY by the
// engine. It is outside every bot's reach to write: the MOSS home is write-denied to every runner (a bot's write rule opens
// only `scratch/<x>/` and `bots/<x>/memory/`, `contracts/fence.ts` `policyAllows`), so no bot, tool or paired computer's
// call can create, rename, replace or link anything in it; they read it as they read the rest of the MOSS home. That is
// the whole defence: the engine deletes here as the person, outside any sandbox, so nothing a bot can touch may be in a
// path it walks. The code is still written as if something could be planted: every folder and entry is checked, no-follow,
// right before it is touched, only regular files are removed, and nothing is ever removed recursively.
//
// * `PeerFiles.save` makes the device's folder (a real directory, never a link) and creates each file exclusively and
//   without following a link at its name.
// * A sweep at the engine's start and then every `PEER_FILES_SWEEP_MS`: in each `peer-<24 hex>` folder, regular files older
//   than `PEER_FILES_MAX_AGE_MS` go, then the oldest go until the folder holds at most `PEER_FILES_MAX_BYTES`. One log
//   line, with the count, when anything went. A link, a folder or anything else inside is left and said in the log.
// * A device that is unpaired takes its folder with it (`removePeerFiles`: entry by entry, then the empty folder), and the
//   sweep does the same for the folder of a device that is no longer paired, only when the registry lists another paired
//   device (an empty or not-yet-loaded registry removes nothing).
import { closeSync, constants, copyFileSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, rmdirSync, unlinkSync, writeSync, type Stats } from "node:fs";
import { join } from "node:path";
import { checkRoomToCopy } from "../computers/copy-room";
import { peerFilesDir, peerFilesRoot } from "./paths";

export const PEER_FILES_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;
/** Per device. A result file is an image or a document (a few megabytes); 256 MiB holds dozens of them for the three days
 *  they live, and a paired computer that returns more than that is filling this disk rather than working. */
export const PEER_FILES_MAX_BYTES = 256 * 1024 * 1024;
export const PEER_FILES_SWEEP_MS = 60 * 60 * 1000;

const PEER_FOLDER = /^peer-[0-9a-f]{24}$/;
/** What the engine names a saved file (`savedFileName`): never a separator, never a leading dot. */
const SAVED_NAME = /^[\p{L}\p{N}][\p{L}\p{M}\p{N}._-]{0,200}$/u;

/** A real directory at `path` (checked without following a link), or undefined. */
function plainDir(path: string): Stats | undefined {
  try {
    const st = lstatSync(path);
    return st.isDirectory() ? st : undefined;
  } catch {
    return undefined;
  }
}

export interface PeerFilesOptions {
  home: string;
  now?: () => number;
  log?: (line: string) => void;
  maxAgeMs?: number;
  maxBytes?: number;
}

/** Makes (if missing) and returns the device's folder, refusing anything that is not a real directory on the way. */
export function ensurePeerFolder(home: string, device: string): string {
  const root = peerFilesRoot(home);
  const dir = peerFilesDir(home, device);
  for (const d of [root, dir]) {
    if (plainDir(d) === undefined) {
      try { lstatSync(d); throw new Error(`${d} is not a plain folder`); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
      mkdirSync(d, { mode: 0o700 });
    }
  }
  return dir;
}

/** Writes one saved file into `folder`: a new file only (never over an existing name), never through a link at its name.
 *  With `from`, the file is a large one a plugin's host half handed back by path (`computers/mcp.ts` `handedFile` checked
 *  it): it is moved in, by a new name for it and then the old one removed, or across volumes a copy that never replaces. */
export function writePeerFile(folder: string, name: string, file: { base64: boolean; data: string; from?: string }): void {
  if (!SAVED_NAME.test(name)) throw new Error("not a name the engine makes");
  if (plainDir(folder) === undefined) throw new Error("the folder is not a plain folder");
  if (file.from !== undefined) {
    const to = join(folder, name);
    try {
      linkSync(file.from, to);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e;
      checkRoomToCopy(lstatSync(file.from).size, folder);
      try {
        copyFileSync(file.from, to, constants.COPYFILE_EXCL);
      } catch (err) {
        // A failed copy (the disk filled after the check) leaves no half file under a name the engine made.
        try { unlinkSync(to); } catch { /* not there */ }
        throw err;
      }
    }
    unlinkSync(file.from);
    return;
  }
  const fd = openSync(join(folder, name), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
  try {
    const bytes = file.base64 ? Buffer.from(file.data, "base64") : Buffer.from(file.data, "utf8");
    let at = 0;
    while (at < bytes.length) at += writeSync(fd, bytes, at);
  } finally {
    closeSync(fd);
  }
}

/** Removes one regular file at `path` from `dir`, after checking both no-follow: false when either is not what it must be. */
function removeRegular(dir: string, path: string): boolean {
  if (plainDir(dir) === undefined) return false;
  let st: Stats;
  try { st = lstatSync(path); } catch { return false; }
  if (!st.isFile()) return false;
  unlinkSync(path);
  return true;
}

/** One sweep. `paired`: the ids of the OTHER devices still paired (a folder none of them owns is removed); an empty list or
 *  none given removes no folder for that reason. Returns how many files and folders went. */
export function sweepPeerFiles(o: PeerFilesOptions & { paired?: readonly string[] }): { files: number; folders: number } {
  const now = (o.now ?? Date.now)();
  const maxAge = o.maxAgeMs ?? PEER_FILES_MAX_AGE_MS;
  const maxBytes = o.maxBytes ?? PEER_FILES_MAX_BYTES;
  const parent = peerFilesRoot(o.home);
  if (plainDir(parent) === undefined) return { files: 0, folders: 0 };
  let names: string[];
  try { names = readdirSync(parent).filter((n) => PEER_FOLDER.test(n)); } catch { return { files: 0, folders: 0 }; }
  const owned = o.paired === undefined || o.paired.length === 0 ? undefined : new Set(o.paired.map((d) => peerFilesDir(o.home, d).split(/[\\/]/).at(-1)!));
  if (owned === undefined && o.paired !== undefined && names.length > 0) o.log?.("[peer-files] no other paired device is listed, so no saved folder was removed for being unpaired");
  let files = 0;
  let folders = 0;
  const left: string[] = [];
  for (const name of names) {
    const dir = join(parent, name);
    try {
      if (plainDir(dir) === undefined) continue;
      if (owned !== undefined && !owned.has(name)) {
        const r = emptyFolder(dir);
        files += r.files;
        left.push(...r.left.map((f) => `${name}/${f}`));
        if (r.left.length === 0 && removeEmptyFolder(parent, dir)) folders++;
        continue;
      }
      const keep: { path: string; at: number; size: number }[] = [];
      for (const f of readdirSync(dir)) {
        const path = join(dir, f);
        let st: Stats;
        try { st = lstatSync(path); } catch { continue; }
        if (!st.isFile()) { left.push(`${name}/${f}`); continue; }
        if (now - st.mtimeMs > maxAge) { if (removeRegular(dir, path)) files++; continue; }
        keep.push({ path, at: st.mtimeMs, size: st.size });
      }
      let total = keep.reduce((n, k) => n + k.size, 0);
      for (const k of keep.sort((a, b) => a.at - b.at)) {
        if (total <= maxBytes) break;
        if (removeRegular(dir, k.path)) files++;
        total -= k.size;
      }
    } catch (e) {
      o.log?.(`[peer-files] ${name} couldn't be swept: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (files > 0 || folders > 0) o.log?.(`[peer-files] swept another environments' saved files: ${files} file(s) and ${folders} folder(s) removed`);
  if (left.length > 0) o.log?.(`[peer-files] left alone (not regular files): ${left.length} item(s), such as ${left[0]}`);
  return { files, folders };
}

/** Removes every regular file in `dir`, entry by entry; anything else is left and named. */
function emptyFolder(dir: string): { files: number; left: string[] } {
  let files = 0;
  const left: string[] = [];
  for (const f of readdirSync(dir)) {
    if (removeRegular(dir, join(dir, f))) files++;
    else left.push(f);
  }
  return { files, left };
}

/** `rmdir` of an empty folder of the peer-files root (never recursive; a non-empty one stays). */
function removeEmptyFolder(parent: string, dir: string): boolean {
  if (plainDir(parent) === undefined || plainDir(dir) === undefined) return false;
  try { rmdirSync(dir); return true; } catch { return false; }
}

/** The unpaired device's folder: its regular files and then the empty folder, entry by entry, following nothing. */
export function removePeerFiles(home: string, device: string, log?: (line: string) => void): boolean {
  const parent = peerFilesRoot(home);
  const dir = peerFilesDir(home, device);
  if (plainDir(dir) === undefined) return false;
  try {
    const r = emptyFolder(dir);
    const gone = r.left.length === 0 && removeEmptyFolder(parent, dir);
    log?.(gone ? "[peer-files] an unpaired environment's saved files were removed" : `[peer-files] an unpaired environment's folder was emptied but ${r.left.length} item(s) that are not regular files were left`);
    return gone;
  } catch (e) {
    log?.(`[peer-files] an unpaired environment's folder couldn't be removed: ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}

/** The sweep at start and on a slow timer, and the removal when a device is unpaired. */
export class PeerFilesKeeper {
  readonly #o: PeerFilesOptions;
  #timer: ReturnType<typeof setInterval> | undefined;
  #off: (() => void) | undefined;

  constructor(o: PeerFilesOptions) {
    this.#o = o;
  }

  start(devices: { list(): readonly { id: string }[]; /** Listed, but not let in: their files stay until the person takes them out. */ unconfirmed?(): readonly { id: string }[]; self?(): { id: string }; watch(fn: (change: { type: string; id?: string }) => void): () => void }, everyMs = PEER_FILES_SWEEP_MS): void {
    this.stop();
    const sweep = () => {
      try {
        const self = devices.self?.().id;
        sweepPeerFiles({ ...this.#o, paired: [...devices.list(), ...(devices.unconfirmed?.() ?? [])].map((d) => d.id).filter((id) => id !== self) });
      } catch (e) { this.#o.log?.(`[peer-files] the sweep failed: ${e instanceof Error ? e.message : String(e)}`); }
    };
    sweep();
    this.#timer = setInterval(sweep, everyMs);
    (this.#timer as { unref?: () => void }).unref?.();
    this.#off = devices.watch((change) => {
      if (change.type === "revoked" && typeof change.id === "string") removePeerFiles(this.#o.home, change.id, this.#o.log);
    });
  }

  stop(): void {
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
    this.#off?.();
    this.#off = undefined;
  }
}
