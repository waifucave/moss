// The MOSS homes of this Windows user, and the items of a home no grant may reach (rule 8d's guard: lanes PW and WA, the
// security reviewer's two-homes row, the controller's three layers).
//
// srt-win's profile read grant leaves out what each engine RECORDED as its exclusions, and an engine records them only at its
// own grant. A MOSS home made while another engine runs has none recorded yet (its grant may be refused as busy, or its engine
// may not have got that far), and that engine's rule 8d refresh would grant it whole: what is written in it later inherits.
//  - Layer 1 (`protectHomeItemsWin`): every item no bot of any install may read in a MOSS home (`mossHomeItems`: the run folders
//    and `BOT_READ_DENIED`'s names without a pattern) keeps an access list of its own, inheritance off, the person alone. Its
//    folders are made that way at each start when missing (what is made in them later inherits only the person); what is
//    there already is put back to it (a home an older build made, or one copied in or restored), unless it is already so. A
//    link at an item (a junction, a symlink) or a file with more than one name (a hard link) is never followed: skipped and
//    said. None of these is read by a pool account of the home's own (the daemon, the runtimes, the plugin processes and the
//    headless browser read them, all as the person). An inheritable allow put on the home, before or after, never reaches them.
//  - Layer 2 (`registerMossHomeWin`): every engine names its home here BEFORE it makes the home's folder (`bootstrapMossDir`),
//    and rule 8d never grants a new name that is, is inside, or holds a home named here.
//  - Layer 3 (`mossHomeIn`, win-new-folders.ts): a home no engine named, by what it holds.
// The list: `%LOCALAPPDATA%\MOSS\homes.json` (the known folder, so a redirected Local is followed), beside the pool's deny
// journal, in a folder whose access list is the person's and SYSTEM's alone, inheritance off (set here when it is made, as the
// journal's is), the file with a list of its own too: no sandbox account writes, renames, deletes or reads it. Written under a
// lock file (two engines starting together never lose a name), read back after each write. Only ever added to (a stale name only
// makes rule 8d grant less). A list that is there but doesn't parse is moved aside (a dated name beside it) and made again from
// the starting engine's own home; the others name theirs again at their next start, layer 3 covering them meanwhile. Rule 8d
// reads it only to hold a grant back; when it can't be read or doesn't parse, rule 8d grants no new top-level folder at all.
import { closeSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { join, win32 } from "node:path";
import { BOT_READ_DENIED } from "../contracts/fence";
import { ffiLib, ffiPtr, ffiWide } from "../platform/ffi";
import { ownerOnlyProblemOfSddl, sddlOf } from "../platform/win-acl";
import { currentUserSid } from "../platform/win-pipe";

/** `%LOCALAPPDATA%` as the shell knows it (`SHGetKnownFolderPath(FOLDERID_LocalAppData)`); null when it can't be read. */
export function localAppDataWin(): string | null {
  if (process.platform !== "win32") return null;
  const sh = ffiLib("home-registry-shell32", "shell32.dll", { SHGetKnownFolderPath: { args: ["ptr", "u32", "ptr", "ptr"], returns: "i32" } });
  const ole = ffiLib("home-registry-ole32", "ole32.dll", { CoTaskMemFree: { args: ["u64"], returns: "void" } });
  const k = ffiLib("home-registry-k32", "kernel32.dll", { lstrlenW: { args: ["u64"], returns: "i32" } });
  if (sh === null || ole === null || k === null) return null;
  // FOLDERID_LocalAppData {F1B32785-6FBA-4FCF-9D55-7B8E7F157091}, as a GUID's bytes.
  const id = Buffer.alloc(16);
  id.writeUInt32LE(0xf1b32785, 0); id.writeUInt16LE(0x6fba, 4); id.writeUInt16LE(0x4fcf, 6);
  Buffer.from([0x9d, 0x55, 0x7b, 0x8e, 0x7f, 0x15, 0x70, 0x91]).copy(id, 8);
  const out = new BigUint64Array(1);
  if ((sh.SHGetKnownFolderPath!(ffiPtr(id), 0, null, ffiPtr(out)) as number) !== 0) return null;
  try { return ffiWide(out[0]!, k.lstrlenW!(out[0]!) as number); } finally { ole.CoTaskMemFree!(out[0]!); }
}

/** The list's folder: `<Local AppData>\MOSS` (the known folder; `%LOCALAPPDATA%`, then the profile's `AppData\Local`, when it
 *  can't be read). */
export function mossHomesRegistryDirWin(): string {
  const env = process.env.LOCALAPPDATA;
  const local = localAppDataWin() ?? (env !== undefined && win32.isAbsolute(env) ? env : win32.join(homedir(), "AppData", "Local"));
  return win32.join(local, "MOSS");
}
// The file and what is made beside it: by this machine's own join (Windows' on Windows; a test's temp folder elsewhere).
export const mossHomesRegistryFile = (dir: string): string => join(dir, "homes.json");

/** What a home holds that no bot of any install may read, relative to it: the run folders and `BOT_READ_DENIED`'s names without a
 *  pattern (a pattern has no path to lock). The one list layer 1 and rule 8d's layer 3 both use.
 *
 *  Who reads each, and as which account, on Windows (none is a pool account's: pool accounts run only bot and coding-session
 *  commands, `fencedSpawner`, whose fence denies every one of these):
 *    run, remote-reads, secrets.enc, secrets.key, secrets.key.cred   the daemon (the person)
 *    credentials                                                     the daemon's secret store (the person)
 *    quarantine, quarantine-log.jsonl                                the engine (the person)
 *    runtimes, sdk\.moss.json, sdk\settings.json, cache\runs,         the runtime children the daemon starts, and its own settings
 *      sdk\cache\runs, sdk\file-history, sdk\image-prep, sdk\tasks,      code (the person)
 *      file-history, image-prep, tasks, backups (the old layout)
 *    plugin-data                                                     plugin hooks (`runCommand` as is, plugin-hook-spawn.ts) and
 *                                                                    MCP servers (unfenced: `pluginFenceAvailable` is macOS's) (the person)
 *    browser                                                         the headless browser, `Bun.spawn` by the daemon (the person)
 *    cache\plugin-builds                                             the plugins' client builds, loaded by the person's processes
 *  The file items made after a start: `quarantine-log.jsonl` is born with its own list (`createPrivateFileSync`), `sdk\settings.json`
 *  and `sdk\.moss.json` are written with one by MOSS's own writer (sdk-files.ts); what the RUNTIME writes there (its own
 *  `.moss.json` writes) is put back right after a runtime child starts for a session and when it ends (`protectHomeFilesWin`,
 *  runtime-sdk-host.ts). RESIDUAL: a file the runtime makes anew during its session keeps its parent's list until then (layers 2
 *  and 3 cover it meanwhile). */
export const MOSS_HOME_ITEMS: readonly (readonly string[])[] = [["run"], ["remote-reads"], ...BOT_READ_DENIED.filter((rel) => !rel.some((x) => x.includes("*")))];
export const mossHomeItems = (home: string): string[] => MOSS_HOME_ITEMS.map((rel) => win32.join(home, ...rel));
/** The items layer 1 makes as folders when missing: each a folder of the current layout, never the old layout's (whose presence
 *  a migration reads), nor a file. */
const MADE_FOLDERS: readonly string[] = ["run", "remote-reads", "credentials", "runtimes", "plugin-data", "browser", "quarantine", "cache\\runs", "cache\\plugin-builds", "sdk\\cache\\runs", "sdk\\file-history", "sdk\\image-prep", "sdk\\tasks"];

export interface HomeRegistryDeps {
  /** Runs a System32 tool (icacls) by its full path, arguments as argv: its exit code. */
  run?(argv: readonly string[]): number;
  /** The person's SID; null (or absent) when it can't be read: nothing is written then. */
  userSid?: string | null;
  /** `%SystemRoot%`. */
  systemRoot?: string;
  /** `lstat` (a test's stand-in); null when nothing is there. */
  lstat?(path: string): { isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean; nlink: number } | null;
  /** Whether the path's list is already its own: protected, and for a file the person's alone (`ownerOnlyProblemOfSddl`), for a
   *  folder the person's entry there whatever other EXPLICIT entries it has (one a program put there itself: a walk to drop it
   *  would run at every start and never take it off, `/grant:r` leaving another account's entry). */
  ownList?(path: string, folder: boolean): boolean;
  /** Runs icacls without blocking (the folders' first lock, off the start's path): its exit code. */
  runAsync?(argv: readonly string[]): Promise<number>;
  /** How long a lock file is waited for, and when one is taken over as stale (its holder alive but stuck). */
  lockWaitMs?: number;
  staleLockMs?: number;
  /** A test's stall just before the list's rename (the row of a writer stuck past a takeover). */
  beforeRename?(): void;
  /** Now, for the dated name of a list moved aside. */
  now?(): Date;
}

const runDisk = (argv: readonly string[]): number => {
  try { return Bun.spawnSync([...argv], { stdout: "ignore", stderr: "ignore" }).exitCode ?? 1; } catch { return 1; }
};
const lstatDisk = (p: string) => { try { return lstatSync(p); } catch { return null; } };
const ownListDisk = (p: string, folder: boolean): boolean => {
  const sddl = sddlOf(p);
  const sid = currentUserSid();
  if (sddl === null || sid === null || !/D:P/.test(sddl)) return false;
  if (!folder) return ownerOnlyProblemOfSddl(sddl, sid) === null;
  const owner = /(?:^|[^A-Z])O:(.+?)(?=G:|D:|S:|$)/.exec(sddl)?.[1] ?? "";
  const ownerOk = [sid.toUpperCase(), "S-1-5-18", "S-1-5-32-544", "SY", "BA", "LA"].includes(owner.toUpperCase());
  return ownerOk && new RegExp(`\\(A;[^;)]*;(FA|0x1f01ff);;;${sid.replace(/[-]/g, "\\-")}\\)`, "i").test(sddl);
};
const runAsyncDisk = async (argv: readonly string[]): Promise<number> => {
  try { return await Bun.spawn([...argv], { stdout: "ignore", stderr: "ignore" }).exited; } catch { return 1; }
};
/** Whether a process is alive by its pid (`kill(pid, 0)`: no such process is ESRCH; anything else, alive). */
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code !== "ESRCH"; } };
const icaclsOf = (deps: HomeRegistryDeps): string => win32.join(deps.systemRoot ?? process.env.SystemRoot ?? "C:\\Windows", "System32", "icacls.exe");
const homeKey = (p: string) => win32.normalize(p).replace(/[\\/]+$/, "").toLowerCase();
const sleepSync = (ms: number) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

export type RegistryState = { kind: "ok"; homes: string[] } | { kind: "damaged" } | { kind: "unreadable" };

/** The list as it stands: its homes (`[]` when no engine has written it yet), `damaged` when it is there and doesn't parse,
 *  `unreadable` when it can't be read. */
export function registryStateWin(dir: string): RegistryState {
  let text: string;
  try { text = readFileSync(mossHomesRegistryFile(dir), "utf8"); } catch (e) { return (e as NodeJS.ErrnoException).code === "ENOENT" ? { kind: "ok", homes: [] } : { kind: "unreadable" }; }
  try {
    const v = JSON.parse(text) as { homes?: unknown };
    if (!Array.isArray(v.homes) || !v.homes.every((h) => typeof h === "string" && win32.isAbsolute(h))) return { kind: "damaged" };
    return { kind: "ok", homes: v.homes as string[] };
  } catch { return { kind: "damaged" }; }
}

/** Holds the list's lock file while `fn` runs. The file is made exclusively and names its holder (`<pid> <token>`); `fn` is given
 *  `mine()`, true while the file still names this holder (a writer checks it just before its rename: one that stalled past a
 *  takeover reads the list again instead of dropping another's name). A lock whose holder is no longer alive is taken over at once;
 *  one older than `staleLockMs` (a holder alive but stuck) too. Let go only when still its own. False when it couldn't be had within
 *  `lockWaitMs` (about a second on a start: never a long stall on the start's path). */
function withRegistryLock(dir: string, deps: HomeRegistryDeps, fn: (mine: () => boolean) => boolean): boolean {
  const lock = `${mossHomesRegistryFile(dir)}.lock`;
  const me = `${process.pid} ${Math.random().toString(36).slice(2, 12)}`;
  const read = (): string | null => { try { return readFileSync(lock, "utf8"); } catch { return null; } };
  const until = Date.now() + (deps.lockWaitMs ?? 1_000);
  for (;;) {
    try {
      const fd = openSync(lock, "wx");
      try { writeSync(fd, me); } finally { closeSync(fd); }
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") return false;
      const held = read();
      const pid = Number(held?.split(" ")[0]);
      let stale = held !== null && Number.isInteger(pid) && pid > 0 && !alive(pid);
      try { stale ||= Date.now() - statSync(lock).mtimeMs > (deps.staleLockMs ?? 10_000); } catch { continue; }
      // Taken over only as it was read (a waiter beside this one may have taken it over already).
      if (stale && read() === held) { rmSync(lock, { force: true }); continue; }
      if (Date.now() >= until) return false;
      sleepSync(2 + Math.floor(Math.random() * 10));
    }
  }
  const mine = (): boolean => read() === me;
  try { return fn(mine); } finally { if (mine()) rmSync(lock, { force: true }); }
}

/** Writes the list whole: a new file made empty, given a list of its own (the person and SYSTEM, inheritance off), then written
 *  and renamed over the list (the rename keeps the new file's list). */
function writeList(dir: string, homes: readonly string[], sid: string, deps: HomeRegistryDeps, mine: () => boolean = () => true): boolean {
  const file = mossHomesRegistryFile(dir);
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 10)}.tmp`;
  try {
    closeSync(openSync(tmp, "wx"));
    if ((deps.run ?? runDisk)([icaclsOf(deps), tmp, "/inheritance:r", "/grant:r", `*${sid}:F`, "*S-1-5-18:F", "/L"]) !== 0) { rmSync(tmp, { force: true }); return false; }
    const fd = openSync(tmp, "r+");
    try { writeSync(fd, `${JSON.stringify({ homes }, null, 2)}\n`); } finally { closeSync(fd); }
    deps.beforeRename?.();
    // The lock still this writer's: else another took it over and may have written since; the caller reads the list again.
    if (!mine()) { rmSync(tmp, { force: true }); return false; }
    renameSync(tmp, file);
    return true;
  } catch { rmSync(tmp, { force: true }); return false; }
}

/** Names `home` (an absolute path) in the list, once, BEFORE the home's folder is made; true when it is named there after the
 *  call (read back). The list's folder is made the person's and SYSTEM's alone first (inheritance off). A list that can't be read
 *  is never rewritten; one that doesn't parse is moved aside (`homes.json.damaged-<when>`) and made again from this home. */
export function registerMossHomeWin(dir: string, home: string, deps: HomeRegistryDeps = {}): boolean {
  const sid = deps.userSid ?? null;
  if (!win32.isAbsolute(home) || sid === null) return false;
  try { mkdirSync(dir, { recursive: true }); } catch { /* the lock below says */ }
  if ((deps.run ?? runDisk)([icaclsOf(deps), dir, "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)F`, "*S-1-5-18:(OI)(CI)F", "/L"]) !== 0) return false;
  const named = (): boolean => { const s = registryStateWin(dir); return s.kind === "ok" && s.homes.some((h) => homeKey(h) === homeKey(home)); };
  for (let i = 0; i < 5; i++) {
    const wrote = withRegistryLock(dir, deps, (mine) => {
      const s = registryStateWin(dir);
      if (s.kind === "unreadable") return false;
      if (s.kind === "damaged") {
        const when = (deps.now?.() ?? new Date()).toISOString().replace(/[:.]/g, "-");
        try { renameSync(mossHomesRegistryFile(dir), `${mossHomesRegistryFile(dir)}.damaged-${when}`); } catch { return false; }
        return writeList(dir, [win32.normalize(home)], sid, deps, mine);
      }
      // Written again even when it is named (once a start): a list an earlier build wrote takes its own list here.
      const homes = s.homes.some((h) => homeKey(h) === homeKey(home)) ? s.homes : [...s.homes, win32.normalize(home)];
      return writeList(dir, homes, sid, deps, mine);
    });
    if (wrote && named()) return true;
  }
  return false;
}

/** Gives an existing file its own list, the person alone, inheritance off (`/L`: a link's own entry, never its target's); false
 *  when it can't. For a file made empty under a temporary name, before anything is written in it. */
export function lockToPersonSync(path: string, deps: HomeRegistryDeps = {}): boolean {
  const sid = deps.userSid === undefined ? currentUserSid() : deps.userSid;
  if (sid === null) return false;
  return (deps.run ?? runDisk)([icaclsOf(deps), path, "/inheritance:r", "/grant:r", `*${sid}:F`, "/L"]) === 0;
}

/** Makes `path` empty with its own list (the person alone) when it isn't there: made under a temporary name, locked, then renamed
 *  into place (the rename keeps the list). An existing file is left as it is (an append keeps its list). False when it couldn't. */
export function createPrivateFileSync(path: string, deps: HomeRegistryDeps = {}): boolean {
  if ((deps.lstat ?? lstatDisk)(path) !== null) return true;
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2, 10)}.tmp`;
  try {
    closeSync(openSync(tmp, "wx"));
    if (!lockToPersonSync(tmp, deps)) { rmSync(tmp, { force: true }); return false; }
    if ((deps.lstat ?? lstatDisk)(path) !== null) { rmSync(tmp, { force: true }); return true; }
    renameSync(tmp, path);
    return true;
  } catch { rmSync(tmp, { force: true }); return false; }
}

export interface ProtectReport {
  /** Items whose list couldn't be set. */
  readonly failed: string[];
  /** Items left alone: a link (a junction or a symlink), never followed or changed. MOSS can't protect what is behind one. */
  readonly links: string[];
  /** Files locked that have more than one name (a hard link): the list is the FILE's, so every name of it is locked with it. */
  readonly manyNames: { path: string; names: number }[];
  /** The folders' first lock, when asked to finish off the start's path (`foldersInBackground`): what it couldn't set. */
  readonly folders?: Promise<string[]>;
}

/** Layer 1: each of the home's items (`mossHomeItems`) that is there gets an access list of its own, inheritance off, the person
 *  alone (`(OI)(CI)` on a folder, so what is made in it later inherits only the person), unless it is already so (`ownList`: read
 *  back, no icacls). With `make`, each of its folders that is missing is made first (`MADE_FOLDERS`); with `foldersInBackground`,
 *  every folder but `run` is locked off the caller's path (a first lock walks a big tree: `runtimes`, `browser`, `plugin-data`).
 *  Looked at by `lstat`, set with `/L`: a link is never followed nor changed (said, `links`); a file with several names is locked
 *  (its list is shared by its names) and said. The pattern items that are there (another home's last readable things when layers 2
 *  and 3 are beaten: `projects\*\*.provider-state.jsonl`, `*.auto-state.json`, and the `sdk\` ones) go with the folders. */
export function protectHomeItemsWin(home: string, deps: HomeRegistryDeps = {}, o: { make?: boolean; filesOnly?: boolean; foldersInBackground?: boolean } = {}): ProtectReport {
  const sid = deps.userSid ?? null;
  const lstat = deps.lstat ?? lstatDisk;
  const ownList = deps.ownList ?? ownListDisk;
  const failed: string[] = [];
  const links: string[] = [];
  const manyNames: { path: string; names: number }[] = [];
  const later: string[] = [];
  if (o.make === true) for (const rel of MADE_FOLDERS) {
    const p = join(home, ...rel.split("\\"));
    if (lstat(p) === null) { try { mkdirSync(p, { recursive: true }); } catch { /* looked at below */ } }
  }
  const lockArgs = (path: string, folder: boolean): string[] => [icaclsOf(deps), path, "/inheritance:r", "/grant:r", `*${sid}:${folder ? "(OI)(CI)F" : "F"}`, "/L"];
  for (const path of MOSS_HOME_ITEMS.map((rel) => join(home, ...rel))) {
    const st = lstat(path);
    if (st === null) continue;
    if (st.isSymbolicLink()) { links.push(path); continue; }
    if (!st.isFile() && !st.isDirectory()) continue;
    const folder = st.isDirectory();
    if (o.filesOnly === true && folder) continue;
    if (!folder && st.nlink > 1) manyNames.push({ path, names: st.nlink });
    if (ownList(path, folder)) continue;
    if (sid === null) { failed.push(path); continue; }
    if (folder && o.foldersInBackground === true && path !== join(home, "run")) { later.push(path); continue; }
    if ((deps.run ?? runDisk)(lockArgs(path, folder)) !== 0) failed.push(path);
  }
  if (later.length === 0 && o.foldersInBackground !== true) return { failed, links, manyNames };
  const folders = (async (): Promise<string[]> => {
    const bad: string[] = [];
    const run = deps.runAsync ?? runAsyncDisk;
    for (const path of later) if ((await run(lockArgs(path, true))) !== 0) bad.push(path);
    // The pattern items there: one level of projects in each layout, a file at a time, those not yet so.
    for (const projects of [join(home, "projects"), join(home, "sdk", "projects")]) {
      let dirs: string[] = [];
      try { dirs = readdirSync(projects); } catch { continue; }
      for (const d of dirs) {
        let names: string[] = [];
        try { names = readdirSync(join(projects, d)); } catch { continue; }
        for (const n of names.filter((x) => /\.(provider-state\.jsonl|auto-state\.json)$/i.test(x))) {
          const f = join(projects, d, n);
          const st = lstat(f);
          if (st === null || !st.isFile() || ownList(f, false) || sid === null) continue;
          if ((await run(lockArgs(f, false))) !== 0) bad.push(f);
        }
      }
    }
    return bad;
  })();
  return { failed, links, manyNames, folders };
}

/** The items of a home that are links (`sandbox status` and the start's notice): what MOSS can't protect. */
export function homeItemLinksWin(home: string): string[] {
  return MOSS_HOME_ITEMS.map((rel) => join(home, ...rel)).filter((p) => lstatDisk(p)?.isSymbolicLink() === true);
}

/** The file items alone (`protectHomeItemsWin`, `filesOnly`), each said in one line when it can't be set: run right after the
 *  engine starts a runtime child for a session and when it ends (what the runtime writes there is born with its parent's list).
 *  Windows only; elsewhere nothing. */
export function protectHomeFilesWin(home: string): void {
  if (process.platform !== "win32") return;
  try {
    const r = protectHomeItemsWin(home, { userSid: currentUserSid() }, { filesOnly: true });
    if (r.failed.length > 0) console.error(`[runtime] ${r.failed.join(", ")}: couldn't be given an access list of their own (the person alone)`);
  } catch { /* best effort: the next start does it again */ }
}

/** Whether `path` is a home named in `homes`, inside one, or holds one (folded spellings; an unjudgeable spelling counts). */
export function touchesRegisteredHome(path: string, homes: readonly string[], inside: (p: string, root: string) => boolean): boolean {
  return homes.some((h) => inside(path, h) || inside(h, path));
}

/** The start's background lock of a home's folders, by home: what the daemon tells the person of (`homeItemsNoticesWin`). */
const backgroundLocks = new Map<string, Promise<string[]>>();

/** `bootstrapMossDir`'s two Windows steps, each said in one line when it can't be done (the start goes on): `before` names the
 *  home in the list before its folder is made (within about a second: a holder that died is taken over at once); `after` makes
 *  the home's items and locks `run` and the files at once, the other folders off the start's path. */
export function bootstrapHomeWin(home: string, step: "before" | "after", deps: HomeRegistryDeps = {}): void {
  const d: HomeRegistryDeps = { ...deps, userSid: deps.userSid === undefined ? currentUserSid() : deps.userSid };
  if (step === "before") {
    const dir = mossHomesRegistryDirWin();
    if (!registerMossHomeWin(dir, home, d)) console.error(`[moss-dir] ${home} couldn't be named in this user's list of MOSS homes (${mossHomesRegistryFile(dir)}): another MOSS on this computer grants no new folder in the home while it can't read that list`);
    return;
  }
  const r = protectHomeItemsWin(home, d, { make: true, foldersInBackground: true });
  if (r.failed.length > 0) console.error(`[moss-dir] ${r.failed.join(", ")}: couldn't be given an access list of their own (the person alone)`);
  for (const l of r.links) console.error(`[moss-dir] ${l} is a link: MOSS can't protect it, and another MOSS's bots may be able to read through it`);
  for (const m of r.manyNames) console.error(`[moss-dir] ${m.path} has ${m.names} names (a hard link): locked, and with it the file under its other names`);
  if (r.folders !== undefined) {
    backgroundLocks.set(home, r.folders);
    void r.folders.then((bad) => { if (bad.length > 0) console.error(`[moss-dir] ${bad.join(", ")}: couldn't be given an access list of their own (the person alone)`); });
  }
}

/** What the person is told about the home's items at a start (the daemon's engine notices): each item that is a link (MOSS can't
 *  protect it), and each the background lock couldn't set. */
export async function homeItemsNoticesWin(home: string): Promise<{ kind: string; text: string; where: { file: string } }[]> {
  const out: { kind: string; text: string; where: { file: string } }[] = [];
  for (const l of homeItemLinksWin(home)) out.push({ kind: "home-item-link", text: `${l} is a link: MOSS can't protect it, and another MOSS's bots on this computer may be able to read through it`, where: { file: l } });
  for (const f of (await backgroundLocks.get(home)) ?? []) out.push({ kind: "home-item-open", text: `${f} couldn't be made yours alone: another MOSS's bots on this computer may be able to read it`, where: { file: f } });
  return out;
}
