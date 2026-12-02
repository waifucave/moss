// The MOSS homes of this Windows user, and the three items of a home no grant may reach (rule 8d's guard: lanes PW and WA, the
// security reviewer's two-homes row, the controller's three layers).
//
// srt-win's profile read grant leaves out what each engine RECORDED as its exclusions, and an engine records them only at its
// own grant. A MOSS home made while another engine runs has none recorded yet (its grant may be refused as busy, or its engine
// may not have got that far), and that engine's rule 8d refresh would grant it whole: what is written in it later inherits.
//  - Layer 1 (`protectHomeItemsWin`): the secrets file, its key (and its sealed form) and the `run` folder keep an access list of
//    their own, inheritance off, the person alone (`writePrivateFile` and `lockRunDir` make them so; the `run` folder is locked
//    here as it is made, before anything is in it, and each start puts the three back for a home an older build made, or one
//    copied in or restored). An inheritable allow put on the home, before or after, never reaches them.
//  - Layer 2 (`registerMossHomeWin`): every engine names its home here BEFORE it makes the home's folder (`bootstrapMossDir`),
//    and rule 8d never grants a new name that is, is inside, or holds a home named here.
//  - Layer 3 (`holdsMossHome`, win-new-folders.ts): a home no engine named, by what it holds.
// The registry: `<profile>\AppData\Local\MOSS\homes.json`, beside the pool's deny journal, in a folder whose access list is the
// person's and SYSTEM's alone, inheritance off (set here when it is made, as the journal's is): no sandbox account writes, renames
// or deletes it, whatever write root it holds above. Only ever added to (a stale name only makes rule 8d grant less). Rule 8d
// reads it only to hold a grant back; when it can't be read or isn't the registry's shape (`null`), rule 8d grants no new
// top-level folder at all.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { win32 } from "node:path";
import { homedir } from "node:os";
import { currentUserSid } from "../platform/win-pipe";
import { SECRETS_FILE_NAME, SECRETS_KEY_FILE_NAME, SECRETS_SEALED_KEY_FILE_NAME } from "../secrets/secret-files";

/** The registry's folder and file for the person's profile folder. */
export function mossHomesRegistryDir(profile: string): string {
  return win32.join(profile, "AppData", "Local", "MOSS");
}
export function mossHomesRegistryPath(profile: string): string {
  return win32.join(mossHomesRegistryDir(profile), "homes.json");
}

export interface HomeRegistryDeps {
  /** The file's text; `""` when it isn't there; null when it can't be read. */
  read?(path: string): string | null;
  /** Writes the file whole (a temporary in the same folder, then renamed); false when it can't. */
  write?(path: string, text: string): boolean;
  /** Runs a System32 tool (icacls) by its full path, arguments as argv: its exit code. */
  run?(argv: readonly string[]): number;
  /** The person's SID; null (or absent) when it can't be read: nothing is written then. */
  userSid?: string | null;
  /** `%SystemRoot%`. */
  systemRoot?: string;
  /** Whether something is at the path (lstat). */
  exists?(path: string): boolean;
}

const readDisk = (path: string): string | null => {
  try { return readFileSync(path, "utf8"); } catch (e) { return (e as NodeJS.ErrnoException).code === "ENOENT" ? "" : null; }
};
const writeDisk = (path: string, text: string): boolean => {
  try {
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, text);
    renameSync(tmp, path);
    return true;
  } catch { return false; }
};
const runDisk = (argv: readonly string[]): number => {
  try { return Bun.spawnSync([...argv], { stdout: "ignore", stderr: "ignore" }).exitCode ?? 1; } catch { return 1; }
};
const icaclsOf = (deps: HomeRegistryDeps): string => win32.join(deps.systemRoot ?? process.env.SystemRoot ?? "C:\\Windows", "System32", "icacls.exe");
const homeKey = (p: string) => win32.normalize(p).replace(/[\\/]+$/, "").toLowerCase();

/** The homes named, as written; `[]` when no engine has written the file yet, `null` when it can't be read or isn't the
 *  registry's shape. */
export function registeredMossHomesWin(profile: string, deps: HomeRegistryDeps = {}): string[] | null {
  const text = (deps.read ?? readDisk)(mossHomesRegistryPath(profile));
  if (text === null) return null;
  if (text.trim() === "") return [];
  try {
    const v = JSON.parse(text) as { homes?: unknown };
    if (!Array.isArray(v.homes) || !v.homes.every((h) => typeof h === "string" && win32.isAbsolute(h))) return null;
    return v.homes as string[];
  } catch { return null; }
}

/** Names `home` (an absolute path) in the registry, once, BEFORE the home's folder is made; true when it is named there after
 *  the call. The registry's folder is made the person's and SYSTEM's alone first (inheritance off), as the journal's is. A
 *  registry that can't be read is never rewritten (a name is never dropped): false, and the caller goes on (rule 8d then grants
 *  no new top-level folder: it can't read it either). */
export function registerMossHomeWin(profile: string, home: string, deps: HomeRegistryDeps = {}): boolean {
  const sid = deps.userSid ?? null;
  if (!win32.isAbsolute(home) || sid === null) return false;
  const dir = mossHomesRegistryDir(profile);
  try { mkdirSync(dir, { recursive: true }); } catch { /* the read below says */ }
  if ((deps.run ?? runDisk)([icaclsOf(deps), dir, "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)F`, "*S-1-5-18:(OI)(CI)F"]) !== 0) return false;
  const had = registeredMossHomesWin(profile, deps);
  if (had === null) return false;
  if (had.some((h) => homeKey(h) === homeKey(home))) return true;
  return (deps.write ?? writeDisk)(mossHomesRegistryPath(profile), `${JSON.stringify({ homes: [...had, win32.normalize(home)] }, null, 2)}\n`);
}

/** Layer 1 at a start: the `run` folder (`(OI)(CI)`) and each of the secrets file, its key and its sealed key that is there get
 *  an access list of their own, inheritance off, the person alone: what `lockRunDir` and `writePrivateFile` make, put back for a
 *  home an older build made, or one copied in or restored (a copy takes its folder's inherited list). Returns the items it
 *  couldn't set. */
export function protectHomeItemsWin(home: string, deps: HomeRegistryDeps = {}): string[] {
  const sid = deps.userSid ?? null;
  const items: [string, boolean][] = [[win32.join(home, "run"), true], ...[SECRETS_FILE_NAME, SECRETS_KEY_FILE_NAME, SECRETS_SEALED_KEY_FILE_NAME].map((n): [string, boolean] => [win32.join(home, n), false])];
  const failed: string[] = [];
  for (const [path, folder] of items) {
    if (!(deps.exists ?? existsSync)(path)) continue;
    if (sid === null) { failed.push(path); continue; }
    if ((deps.run ?? runDisk)([icaclsOf(deps), path, "/inheritance:r", "/grant:r", `*${sid}:${folder ? "(OI)(CI)F" : "F"}`]) !== 0) failed.push(path);
  }
  return failed;
}

/** Whether `path` is a home named in `homes`, inside one, or holds one (folded spellings; an unjudgeable spelling counts). */
export function touchesRegisteredHome(path: string, homes: readonly string[], inside: (p: string, root: string) => boolean): boolean {
  return homes.some((h) => inside(path, h) || inside(h, path));
}

/** `bootstrapMossDir`'s two Windows steps, each said in one line when it can't be done (the start goes on): `before` names the
 *  home in the registry before its folder is made; `after` locks the `run` folder and puts the secrets files' own lists back. */
export function bootstrapHomeWin(home: string, step: "before" | "after", deps: HomeRegistryDeps = {}): void {
  const d: HomeRegistryDeps = { ...deps, userSid: deps.userSid === undefined ? currentUserSid() : deps.userSid };
  if (step === "before") {
    if (!registerMossHomeWin(homedir(), home, d)) console.error(`[moss-dir] ${home} couldn't be named in this user's list of MOSS homes (${mossHomesRegistryPath(homedir())}): another MOSS on this computer grants no new folder in the home until it can read that list`);
    return;
  }
  const failed = protectHomeItemsWin(home, d);
  if (failed.length > 0) console.error(`[moss-dir] ${failed.join(", ")}: couldn't be given an access list of their own (the person alone)`);
}
