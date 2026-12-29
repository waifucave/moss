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
//    link at an item (a junction, a symlink) is never followed nor changed, and is told to the person; a file with several
//    names is locked (its list is the file's). An allow that could be a pool account's way in (another engine's grant leaves
//    one) is taken off before the lock. None of these is read by a pool account of the home's own (the daemon, the runtimes, the plugin processes and the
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
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { join, win32 } from "node:path";
import { BOT_READ_DENIED } from "../contracts/fence";
import { ffiLib, ffiPtr, ffiWide } from "../platform/ffi";
import { sddlOf, sidOfAccountName } from "../platform/win-acl";
import { installMarkerPath, parseInstallMarker, poolStateDir } from "./win-sandbox";
import { dcomStatePath } from "./win-dcom";
import { currentUserSid } from "../platform/win-pipe";
import { blocking } from "../loop-watch";
import { closeOne, personSddl } from "./win-close";
import { runHelper } from "./win-profile";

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
/** The folders locked AT ONCE at a start (they hold credentials: the run folder's tokens, the credential index, the Console
 *  profile, plugins' tokens, the browsers' cookies and sign-ins), each walked to the end on the start's path; the others (caches
 *  and stores) behind it. `browser` alone is bounded (`atOnceMs`): past it its own list is set (icacls writes the folder's list
 *  first, then goes down), so nothing new made in it inherits anything but the person and it refuses itself, and the walk of
 *  what was in it already finishes behind. RESIDUAL until then: a file deep in it keeps what it had; the browsers' cookies and
 *  saved sign-ins there are sealed for the person by Windows (DPAPI), so a pool account reading them gets ciphertext. */
const AT_ONCE: readonly string[] = ["run", "credentials", "runtimes", "plugin-data", "browser"];
const CUT_AT_ONCE: readonly string[] = ["browser"];
/** The trustees taken off a whole tree at a folder's first lock (`/remove:g … /T`): the sandbox group, every pool account (the
 *  install record), and the broad groups a pool account is in or matches (Users, Authenticated Users, Everyone, INTERACTIVE,
 *  write-restricted). An explicit entry below the folder (a home copied or restored with its lists) would otherwise keep a child
 *  readable through the traverse right; propagation rewrites only what children inherit. */
function poolReachSids(): string[] {
  const out = ["S-1-5-32-545", "S-1-5-11", "S-1-1-0", "S-1-5-4", "S-1-5-33"];
  const owner = currentUserSid();
  const pd = process.env.ProgramData;
  // The group by its name, else the SID the install recorded for it (the COM block's state, `dcom.json`).
  let group = sidOfAccountName("sandbox-runtime-users");
  if (group === null && owner !== null && pd !== undefined) {
    try { const g = (JSON.parse(readFileSync(dcomStatePath(poolStateDir(pd, owner)), "utf8")) as { groupSid?: unknown }).groupSid; if (typeof g === "string" && /^S-1-[0-9-]+$/.test(g)) group = g; } catch { /* not recorded */ }
  }
  if (group !== null) out.push(group);
  if (owner !== null && pd !== undefined) {
    try { for (const m of parseInstallMarker(readFileSync(installMarkerPath(pd, owner), "utf8"))?.members ?? []) if (m.principalSid !== null) out.push(m.principalSid); } catch { /* no install: none */ }
  }
  return out;
}

export interface HomeRegistryDeps {
  /** Runs a System32 tool (icacls) by its full path, arguments as argv: its exit code; -1 when it ran past `timeoutMs`
   *  (then ended). */
  run?(argv: readonly string[], timeoutMs?: number): number;
  /** The person's SID; null (or absent) when it can't be read: nothing is written then. */
  userSid?: string | null;
  /** `%SystemRoot%`. */
  systemRoot?: string;
  /** `lstat` (a test's stand-in); null when nothing is there. */
  lstat?(path: string): { isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean; nlink: number } | null;
  /** A path's list for layer 1 (`itemListVerdict` of its SDDL); null when it can't be read. A test's stand-in. */
  listOf?(path: string): ItemListVerdict | null;
  /** Where the first-lock marks and the start's report are kept (default: the list's own folder, the person's alone). */
  stateDir?: string;
  /** How long a lock done at once may take before the rest of its walk goes behind (default 5 s), and a background one in all
   *  (default 10 min). */
  atOnceMs?: number;
  backgroundMs?: number;
  /** Runs icacls without blocking (the folders' first lock, off the start's path): its exit code. */
  runAsync?(argv: readonly string[], timeoutMs?: number): Promise<number>;
  /** As `runAsync`, with what icacls printed (a tree pass's `Failed processing N files` and the paths it names). */
  runAsyncOut?(argv: readonly string[], timeoutMs?: number): Promise<{ code: number; out: string }>;
  /** How long a lock file is waited for, and when one is taken over as stale (its holder alive but stuck). */
  lockWaitMs?: number;
  staleLockMs?: number;
  /** A test's stall just before the list's rename (the row of a writer stuck past a takeover). */
  beforeRename?(): void;
  /** Now, for the dated name of a list moved aside. */
  now?(): Date;
  /** The trustees a first lock takes off a folder's whole tree (`poolReachSids`); a test's stand-in. */
  treeReach?(): readonly string[];
}

const runDisk = (argv: readonly string[], timeoutMs?: number): number => {
  try {
    const r = blocking("home files icacls (child process)", () => spawnSync(argv[0]!, argv.slice(1), { stdio: "ignore", windowsHide: true, ...(timeoutMs !== undefined ? { timeout: timeoutMs } : {}) }));
    return r.error !== undefined && (r.error as NodeJS.ErrnoException).code === "ETIMEDOUT" ? -1 : r.status ?? 1;
  } catch { return 1; }
};
const lstatDisk = (p: string) => { try { return lstatSync(p); } catch { return null; } };
/** The longest any of them may take when its caller names no time. */
const LOCK_MS = 600_000;
/** Off the engine's main thread (`runHelper`): starting icacls holds the thread that starts it too. */
const runAsyncOutDisk = async (argv: readonly string[], timeoutMs: number = LOCK_MS): Promise<{ code: number; out: string }> => {
  const r = await runHelper(argv, { timeoutMs });
  return { code: r.timedOut === true ? -1 : r.code, out: `${r.stdout}\n${r.stderr}` };
};
const runAsyncDisk = async (argv: readonly string[], timeoutMs?: number): Promise<number> => (await runAsyncOutDisk(argv, timeoutMs)).code;

/** What the work below stops for: icacls run to its end (answered with its exit code, -1 when it ran past its time), or a short wait. The work is written
 *  once and driven either way: `now` does each on the caller's thread, `later` off it, and the work goes on only when it is done. */
type Stop = { argv: readonly string[]; timeoutMs?: number } | { sleepMs: number };
type Work<T> = Generator<Stop, T, number>;
function now<T>(work: Work<T>, deps: HomeRegistryDeps): T {
  const run = deps.run ?? runDisk;
  let step = work.next();
  while (step.done !== true) {
    const s = step.value;
    if ("sleepMs" in s) { sleepSync(s.sleepMs); step = work.next(0); } else step = work.next(run(s.argv, s.timeoutMs));
  }
  return step.value;
}
async function later<T>(work: Work<T>, deps: HomeRegistryDeps): Promise<T> {
  const run = deps.run ?? deps.runAsync ?? runAsyncDisk;
  let step = work.next();
  while (step.done !== true) {
    const s = step.value;
    if ("sleepMs" in s) { await Bun.sleep(s.sleepMs); step = work.next(0); } else step = work.next(await run(s.argv, s.timeoutMs));
  }
  return step.value;
}
/** What icacls said of a tree pass that didn't end clean: its failed count and the first path it names. */
export function treeFailure(out: string): string {
  const n = /Failed processing (\d+) files/i.exec(out)?.[1];
  const first = out.split(/\r?\n/).map((l) => l.trim()).find((l) => /^[A-Za-z]:\\.*?:\s/.test(l))?.split(/:\s/)[0];
  return [n !== undefined ? `${n} file(s) not processed` : "icacls refused", first !== undefined ? `the first: ${first}` : ""].filter((x) => x !== "").join(", ");
}

/** SDDL's short trustee names for the machine's own and the well-known groups and accounts, as SIDs (every documented alias that
 *  isn't relative to a domain). The domain-relative ones (`DA`, `DG`, `DU`, `DC`, `DD`, `CA`, `EA`, `SA`, `PA`, `RS`, `RO`, `CN`,
 *  `AP`, `KA`, `EK`) name a DOMAIN's groups: a pool account is a local account (srt-win puts it in BUILTIN\Users and the sandbox
 *  group alone), never a member of one, so they are no way in. `LA` and `LG` are this machine's Administrator and Guest accounts,
 *  neither a pool account. The integrity labels (`LW`, `ME`, `MP`, `HI`, `SI`) are never an allow's trustee. */
const SDDL_SHORT: Readonly<Record<string, string>> = {
  AA: "S-1-5-32-579", AC: "S-1-15-2-1", AN: "S-1-5-7", AO: "S-1-5-32-548", AS: "S-1-18-1", AU: "S-1-5-11", BA: "S-1-5-32-544",
  BG: "S-1-5-32-546", BO: "S-1-5-32-551", BU: "S-1-5-32-545", CD: "S-1-5-32-574", CG: "S-1-3-1", CO: "S-1-3-0", CY: "S-1-5-32-569",
  ED: "S-1-5-9", ER: "S-1-5-32-573", ES: "S-1-5-32-576", HA: "S-1-5-32-578", IS: "S-1-5-32-568", IU: "S-1-5-4", LS: "S-1-5-19",
  MU: "S-1-5-32-558", NO: "S-1-5-32-556", NS: "S-1-5-20", NU: "S-1-5-2", OW: "S-1-3-4", PO: "S-1-5-32-550", PS: "S-1-5-10",
  PU: "S-1-5-32-547", RA: "S-1-5-32-575", RC: "S-1-5-12", RD: "S-1-5-32-555", RE: "S-1-5-32-552", RM: "S-1-5-32-580",
  RU: "S-1-5-32-554", SO: "S-1-5-32-549", SS: "S-1-18-2", SU: "S-1-5-6", SY: "S-1-5-18", UD: "S-1-5-84-0-0-0-0-0", WD: "S-1-1-0",
  WR: "S-1-5-33",
};
const NO_WAY_IN = new Set(["DA", "DG", "DU", "DC", "DD", "CA", "EA", "SA", "PA", "RS", "RO", "CN", "AP", "KA", "EK", "LA", "LG", "LW", "ME", "MP", "HI", "SI"]);
export interface ItemListVerdict {
  /** Protected, owned by the person, SYSTEM or Administrators, with the person's full entry and no allow to anyone else that
   *  could be a pool account's way in. */
  readonly own: boolean;
  /** The trustees (as SIDs) of the EXPLICIT allow entries that must go: anyone but the person, SYSTEM, Administrators, a
   *  program's own sandbox (an AppContainer, S-1-15-2-…: Chromium's on its profile) and a domain's groups. That is every way a
   *  pool account could read it: the sandbox group, a pool account, Users, Authenticated Users, Everyone, INTERACTIVE,
   *  write-restricted, srt-win's capabilities (S-1-15-3-…), and any other account besides. An INHERITED one is never here: the
   *  lock's `/inheritance:r` takes it off (`/remove:g` takes only explicit ones). Administrators stay: no pool account is ever a
   *  member (srt-win adds it to BUILTIN\Users and the sandbox group alone). */
  readonly reach: readonly string[];
  /** Explicit allows whose trustee is an alias this can't resolve: the lock goes on, and they are said. */
  readonly unknown: readonly string[];
}
const aliasCache = new Map<string, string | null>();
/** The SID this machine means by an SDDL short name (`LA` is its own Administrator account: the machine's SID and `-500`),
 *  asked of Windows itself (`ConvertStringSidToSidW`, which takes the aliases); null off Windows or when it can't be answered
 *  (a domain's alias on a machine with no domain). Each answer is kept: an alias doesn't change while the engine runs. */
export function sddlAliasSid(alias: string): string | null {
  if (process.platform !== "win32") return null;
  const key = alias.toUpperCase();
  if (aliasCache.has(key)) return aliasCache.get(key)!;
  let out: string | null = null;
  try {
    const adv = ffiLib("home-registry-adv", "advapi32.dll", { ConvertStringSidToSidW: { args: ["ptr", "ptr"], returns: "i32" }, ConvertSidToStringSidW: { args: ["u64", "ptr"], returns: "i32" } });
    const k = ffiLib("home-registry-alias-k32", "kernel32.dll", { LocalFree: { args: ["u64"], returns: "u64" }, lstrlenW: { args: ["u64"], returns: "i32" } });
    if (adv !== null && k !== null) {
      const wide = Buffer.from(`${key}\0`, "utf16le");
      const sid = new BigUint64Array(1);
      if ((adv.ConvertStringSidToSidW!(ffiPtr(wide), ffiPtr(sid)) as number) !== 0) {
        try {
          const str = new BigUint64Array(1);
          if ((adv.ConvertSidToStringSidW!(sid[0]!, ffiPtr(str)) as number) !== 0) {
            try { out = ffiWide(str[0]!, k.lstrlenW!(str[0]!) as number).toUpperCase(); } finally { k.LocalFree!(str[0]!); }
          }
        } finally { k.LocalFree!(sid[0]!); }
      }
    }
  } catch { out = null; }
  aliasCache.set(key, out);
  return out;
}
/** Layer 1's reading of an item's list (owner and DACL as SDDL) for the person `sid`. Pure but for `resolve`, the
 *  alias-to-SID answer (Windows' own by default; a test passes its own). */
export function itemListVerdict(sddl: string, sid: string, resolve: (alias: string) => string | null = sddlAliasSid): ItemListVerdict {
  const me = sid.toUpperCase();
  // SDDL spells this machine's built-in Administrator `LA`: when the person IS that account (the SID Windows gives the alias is
  // theirs), `LA` is the person (else their own full entry never reads as theirs, and every start locks every item again).
  const laIsMe = resolve("LA")?.toUpperCase() === me;
  const full = (t: string) => (laIsMe && t.toUpperCase() === "LA" ? me : (SDDL_SHORT[t.toUpperCase()] ?? t).toUpperCase());
  const unknown = new Set<string>();
  const owner = full(/(?:^|[^A-Z])O:(.+?)(?=G:|D:|S:|$)/.exec(sddl)?.[1] ?? "");
  const dacl = sddl.includes("D:") ? sddl.slice(sddl.indexOf("D:") + 2) : "";
  const isProtected = /^P/.test(dacl);
  const kept = (t: string) => t === me || t === "S-1-5-18" || t === "S-1-5-32-544" || NO_WAY_IN.has(t) || t.startsWith("S-1-15-2-");
  const reach = new Set<string>();
  let mine = false, inherited = false;
  for (const m of dacl.matchAll(/\(([^)]*)\)/g)) {
    const f = m[1]!.split(";");
    if (!/^(A|OA|XA|ZA)$/.test(f[0] ?? "")) continue;
    const t = full(f[5] ?? "");
    if ((f[1] ?? "").includes("ID")) { inherited = true; continue; }
    if (t === me && /^(FA|0x1f01ff)$/i.test(f[2] ?? "")) mine = true;
    if (kept(t)) continue;
    if (/^S-1-[0-9-]+$/.test(t)) reach.add(t); else unknown.add(t);
  }
  const ownerOk = [me, "S-1-5-18", "S-1-5-32-544", "LA"].includes(owner);
  return { own: isProtected && !inherited && ownerOk && mine && reach.size === 0 && unknown.size === 0, reach: [...reach], unknown: [...unknown] };
}
const listOfDisk = (p: string): ItemListVerdict | null => {
  const sddl = sddlOf(p);
  const sid = currentUserSid();
  return sddl === null || sid === null ? null : itemListVerdict(sddl, sid);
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
function* withRegistryLock(dir: string, deps: HomeRegistryDeps, fn: (mine: () => boolean) => Work<boolean>): Work<boolean> {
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
      yield { sleepMs: 2 + Math.floor(Math.random() * 10) };
    }
  }
  const mine = (): boolean => read() === me;
  try { return yield* fn(mine); } finally { if (mine()) rmSync(lock, { force: true }); }
}

/** Writes the list whole: a new file made empty, given a list of its own (the person and SYSTEM, inheritance off), then written
 *  and renamed over the list (the rename keeps the new file's list). */
function* writeList(dir: string, homes: readonly string[], sid: string, deps: HomeRegistryDeps, mine: () => boolean = () => true): Work<boolean> {
  const file = mossHomesRegistryFile(dir);
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 10)}.tmp`;
  try {
    closeSync(openSync(tmp, "wx"));
    if ((yield { argv: [icaclsOf(deps), tmp, "/inheritance:r", "/grant:r", `*${sid}:F`, "*S-1-5-18:F", "/L"] }) !== 0) { rmSync(tmp, { force: true }); return false; }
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
export const registerMossHomeWin = (dir: string, home: string, deps: HomeRegistryDeps = {}): boolean => now(registerHome(dir, home, deps), deps);
function* registerHome(dir: string, home: string, deps: HomeRegistryDeps): Work<boolean> {
  const sid = deps.userSid ?? null;
  if (!win32.isAbsolute(home) || sid === null) return false;
  try { mkdirSync(dir, { recursive: true }); } catch { /* the lock below says */ }
  // Every start but a home's first finds all of it as it should be: the folder and the list with lists of their own (looked at in place, as the home's items are),
  // the home named. Nothing is set or written then: the two icacls runs held a start up for 5.4 s while Windows was busy with the disk.
  const listOf = deps.listOf ?? listOfDisk;
  const own = (path: string): boolean => { const v = listOf(path); return v !== null && v.own && v.unknown.length === 0; };
  const isNamed = (s: RegistryState): boolean => s.kind === "ok" && s.homes.some((h) => homeKey(h) === homeKey(home));
  const folderOwn = own(dir);
  if (folderOwn && isNamed(registryStateWin(dir)) && own(mossHomesRegistryFile(dir))) return true;
  if (!folderOwn && (yield { argv: [icaclsOf(deps), dir, "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)F`, "*S-1-5-18:(OI)(CI)F", "/L"] }) !== 0) return false;
  const named = (): boolean => isNamed(registryStateWin(dir));
  for (let i = 0; i < 5; i++) {
    const wrote = yield* withRegistryLock(dir, deps, function* (mine): Work<boolean> {
      const s = registryStateWin(dir);
      if (s.kind === "unreadable") return false;
      if (s.kind === "damaged") {
        const when = (deps.now?.() ?? new Date()).toISOString().replace(/[:.]/g, "-");
        try { renameSync(mossHomesRegistryFile(dir), `${mossHomesRegistryFile(dir)}.damaged-${when}`); } catch { return false; }
        return yield* writeList(dir, [win32.normalize(home)], sid, deps, mine);
      }
      // Written again even when it is named: a list an earlier build wrote takes its own list here.
      const homes = isNamed(s) ? s.homes : [...s.homes, win32.normalize(home)];
      return yield* writeList(dir, homes, sid, deps, mine);
    });
    if (wrote && named()) return true;
  }
  return false;
}

/** Gives an existing file its own list, the person alone, inheritance off (a link's own entry, never its target's); false
 *  when it can't. Windows' own call, which starts no program: starting icacls holds this thread for as long as the disk takes. icacls
 *  only where that call can't. For a file made empty under a temporary name, before anything is written in it. */
export function lockToPersonSync(path: string, deps: HomeRegistryDeps = {}): boolean {
  const sid = deps.userSid === undefined ? currentUserSid() : deps.userSid;
  if (sid === null) return false;
  if (deps.run === undefined && closeOne(path, sid, personSddl(sid)) === undefined) return true;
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
  /** Entries taken off an item before its lock: another account's or group's allow (`itemListVerdict`'s `reach`). */
  readonly removed: { path: string; sid: string }[];
  /** Explicit allows that couldn't be taken off (icacls refused, or an alias this can't resolve): the item is locked anyway and
   *  said, as it may still be read through them. */
  readonly kept: { path: string; trustee: string }[];
  /** What goes on off the caller's path (`foldersInBackground`): what it couldn't set. */
  readonly folders?: Promise<string[]>;
  /** Why a folder's tree pass didn't end clean (icacls' own count and first path; how many starts in a row), once `folders` ended. */
  readonly treeWhy?: ReadonlyMap<string, string>;
}

const markOf = (stateDir: string, path: string): string => join(stateDir, "locked", createHash("sha256").update(homeKey(path)).digest("hex").slice(0, 32));

/** Layer 1: each of the home's items (`mossHomeItems`) that is there gets an access list of its own, inheritance off, the person
 *  alone (`(OI)(CI)` on a folder, so what is made in it later inherits only the person). An allow for anyone who could be a pool
 *  account's way in is taken off first (`icacls /remove:g`, the entry another engine's grant leaves behind), and said. An item is
 *  left as it is only when its list is already so (`itemListVerdict`), and, for a folder, its first lock was seen to the end (a
 *  mark in the person's own folder, written when icacls exited 0: a lock cut off half way, the folder's own list set and its
 *  tree not, is done again). With `make`, each of its folders that is missing is made first (`MADE_FOLDERS`). With
 *  `foldersInBackground`, the folders of `AT_ONCE` (and the files) are locked at once, bounded by `atOnceMs` (past it the rest of
 *  the walk goes behind), and the other folders and the pattern items behind (`projects\*\*.provider-state.jsonl`,
 *  `*.auto-state.json`, and the `sdk\` ones: another home's last readable things when layers 2 and 3 are beaten). Looked at by
 *  `lstat`, set with `/L`: a link is never followed nor changed (said); a file with several names is locked (its list is shared
 *  by its names) and said. */
export const protectHomeItemsWin = (home: string, deps: HomeRegistryDeps = {}, o: ProtectOptions = {}): ProtectReport => now(protectItems(home, deps, o), deps);
interface ProtectOptions { make?: boolean; filesOnly?: boolean; foldersInBackground?: boolean }
function* protectItems(home: string, deps: HomeRegistryDeps, o: ProtectOptions): Work<ProtectReport> {
  const sid = deps.userSid ?? null;
  const lstat = deps.lstat ?? lstatDisk;
  const listOf = deps.listOf ?? listOfDisk;
  const stateDir = deps.stateDir ?? mossHomesRegistryDirWin();
  const failed: string[] = [];
  const links: string[] = [];
  const manyNames: { path: string; names: number }[] = [];
  const removed: { path: string; sid: string }[] = [];
  const kept: { path: string; trustee: string }[] = [];
  const behind: string[] = [];
  const firstLocks: string[] = [];
  if (o.make === true) for (const rel of MADE_FOLDERS) {
    const p = join(home, ...rel.split("\\"));
    if (lstat(p) === null) { try { mkdirSync(p, { recursive: true }); } catch { /* looked at below */ } }
  }
  const lockArgs = (path: string, folder: boolean): string[] => [icaclsOf(deps), path, "/inheritance:r", "/grant:r", `*${sid}:${folder ? "(OI)(CI)F" : "F"}`, "/L"];
  const marked = (path: string): boolean => existsSync(markOf(stateDir, path));
  const mark = (path: string): void => { try { mkdirSync(join(stateDir, "locked"), { recursive: true }); writeFileSync(markOf(stateDir, path), path); } catch { /* done again next start */ } };
  /** Takes off the explicit allows that may reach it (said); one that can't be (refused, or an unknown alias) is kept and said:
   *  the lock goes on all the same, its `/inheritance:r` taking every inherited one. */
  const strip = function* (path: string, v: ItemListVerdict | null): Work<void> {
    for (const r of v?.reach ?? []) {
      if ((yield { argv: [icaclsOf(deps), path, "/remove:g", `*${r}`, "/L"] }) === 0) removed.push({ path, sid: r }); else kept.push({ path, trustee: r });
    }
    for (const u of v?.unknown ?? []) kept.push({ path, trustee: u });
  };
  for (const path of MOSS_HOME_ITEMS.map((rel) => join(home, ...rel))) {
    const st = lstat(path);
    if (st === null) continue;
    if (st.isSymbolicLink()) { links.push(path); continue; }
    if (!st.isFile() && !st.isDirectory()) continue;
    const folder = st.isDirectory();
    if (o.filesOnly === true && folder) continue;
    if (!folder && st.nlink > 1) manyNames.push({ path, names: st.nlink });
    const v = listOf(path);
    if (v?.own === true && (!folder || marked(path))) continue;
    if (sid === null) { failed.push(path); continue; }
    yield* strip(path, v);
    const rel = path.slice(home.length + 1);
    if (folder && o.foldersInBackground === true && !AT_ONCE.includes(rel)) { behind.push(path); continue; }
    const bounded = o.foldersInBackground === true && CUT_AT_ONCE.includes(rel);
    const code = yield { argv: lockArgs(path, folder), ...(bounded ? { timeoutMs: deps.atOnceMs ?? 5_000 } : {}) };
    if (code === -1 && bounded) behind.push(path); // its own list is set; the rest of its walk goes behind
    else if (code !== 0) failed.push(path);
    else if (folder) firstLocks.push(path);
  }
  /** A folder's first lock ends with one pass over its whole tree taking off the explicit entries of `poolReachSids` (a protected
   *  child with its OWN foreign entries for anyone else is left: the residual, said by its own lock's verdict only at the top);
   *  then it is marked done. */
  const treeArgs = (path: string, sids: readonly string[]): string[] => [icaclsOf(deps), path, "/remove:g", ...sids.map((x) => `*${x}`), "/T", "/C", "/L"];
  if (o.foldersInBackground !== true) {
    const sids = firstLocks.length > 0 ? (deps.treeReach ?? poolReachSids)() : [];
    for (const f of firstLocks) { if ((yield { argv: treeArgs(f, sids) }) === 0) mark(f); else failed.push(f); }
    return { failed, links, manyNames, removed, kept };
  }
  /** How many starts in a row a folder's first lock failed (kept beside the marks); `null` clears it. */
  const failCount = (path: string): string => join(stateDir, "failing", createHash("sha256").update(homeKey(path)).digest("hex").slice(0, 32));
  const failing = (path: string, why: string | null, read = false): number => {
    try {
      if (why === null) { rmSync(failCount(path), { force: true }); return 0; }
      let n = 0;
      try { n = Number(readFileSync(failCount(path), "utf8").split("\n")[0]) || 0; } catch { /* first */ }
      if (read) return n;
      mkdirSync(join(stateDir, "failing"), { recursive: true });
      writeFileSync(failCount(path), `${n + 1}\n${why}\n`);
      return n + 1;
    } catch { return 0; }
  };
  const treeWhy = new Map<string, string>();
  const folders = (async (): Promise<string[]> => {
    const bad: string[] = [];
    const runAsync = deps.runAsync ?? runAsyncDisk;
    const budget = deps.backgroundMs ?? 600_000;
    const runOut = deps.runAsyncOut ?? (deps.runAsync !== undefined ? async (a: readonly string[], t?: number) => ({ code: await deps.runAsync!(a, t), out: "" }) : runAsyncOutDisk);
    const sids = firstLocks.length + behind.length > 0 ? (deps.treeReach ?? poolReachSids)() : [];
    /** A tree pass, then the mark; one that didn't end clean is said with what icacls named, and counted: a folder whose first lock
     *  keeps failing is walked again at every start, which its notice says. */
    const tree = async (f: string): Promise<void> => {
      const r = await runOut(treeArgs(f, sids), budget);
      if (r.code === 0) { mark(f); failing(f, null); return; }
      const why = r.code === -1 ? `ran past ${Math.round(budget / 1000)} s` : treeFailure(r.out);
      bad.push(f);
      treeWhy.set(f, `${why}${failing(f, why) > 1 ? `; it has failed at ${failing(f, why, true)} starts in a row, and each start walks it again` : ""}`);
    };
    // The credential folders' tree passes first (locked at once already), then the caches' locks and theirs.
    const atOnce = [...firstLocks];
    for (const f of atOnce) await tree(f);
    for (const path of behind) { if ((await runAsync(lockArgs(path, true), budget)) !== 0) bad.push(path); else await tree(path); }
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
          if (st === null || !st.isFile() || sid === null) continue;
          const v = listOf(f);
          if (v?.own === true) continue;
          await later(strip(f, v), deps);
          if ((await runAsync(lockArgs(f, false), budget)) !== 0) bad.push(f);
        }
      }
    }
    return bad;
  })();
  return { failed, links, manyNames, removed, kept, folders, treeWhy };
}

/** A SID's account name (`DOMAIN\name`), for the person's notice; null when it doesn't resolve. */
export function sidNameWin(sid: string): string | null {
  if (process.platform !== "win32") return null;
  const a = ffiLib("home-registry-advapi", "advapi32.dll", {
    ConvertStringSidToSidW: { args: ["ptr", "ptr"], returns: "i32" },
    LookupAccountSidW: { args: ["ptr", "u64", "ptr", "ptr", "ptr", "ptr", "ptr"], returns: "i32" },
  });
  const k = ffiLib("home-registry-k32-free", "kernel32.dll", { LocalFree: { args: ["u64"], returns: "u64" } });
  if (a === null || k === null) return null;
  const psid = new BigUint64Array(1);
  if ((a.ConvertStringSidToSidW!(ffiPtr(Buffer.from(`${sid}\0`, "utf16le")), ffiPtr(psid)) as number) === 0) return null;
  try {
    const name = Buffer.alloc(512), dom = Buffer.alloc(512), cn = new Uint32Array([256]), cd = new Uint32Array([256]), use = new Uint32Array(1);
    if ((a.LookupAccountSidW!(null, psid[0]!, ffiPtr(name), ffiPtr(cn), ffiPtr(dom), ffiPtr(cd), ffiPtr(use)) as number) === 0) return null;
    const n = name.toString("utf16le", 0, cn[0]! * 2), d = dom.toString("utf16le", 0, cd[0]! * 2);
    return d === "" ? n : `${d}\\${n}`;
  } finally { k.LocalFree!(psid[0]!); }
}

/** The items of a home that are links (`sandbox status` and the start's notice): what MOSS can't protect. */
export function homeItemLinksWin(home: string): string[] {
  return MOSS_HOME_ITEMS.map((rel) => join(home, ...rel)).filter((p) => lstatDisk(p)?.isSymbolicLink() === true);
}
/** What to do about a link at an item, in the person's words (the notice and `sandbox status`). */
export const linkAdvice = (path: string): string => `${path} is a link: MOSS can't protect it, and another MOSS's bots on this environment may be able to read through it. Replace it with a folder or file of its own and start MOSS again`;

/** The file items alone (`protectHomeItemsWin`, `filesOnly`), each said in one line when it can't be set: run right after the
 *  engine starts a runtime child for a session and when it ends (what the runtime writes there is born with its parent's list),
 *  one at a time and off the engine's main thread. Windows only; elsewhere nothing. */
export function protectHomeFilesWin(home: string): Promise<void> {
  if (process.platform !== "win32") return Promise.resolve();
  const deps: HomeRegistryDeps = { userSid: currentUserSid() };
  return files = files.then(() => later(protectItems(home, deps, { filesOnly: true }), deps)).then((r) => {
    if (r.failed.length > 0) console.error(`[runtime] ${r.failed.join(", ")}: couldn't be given an access list of their own (the person alone)`);
  }).catch(() => { /* best effort: the next start does it again */ });
}
let files: Promise<void> = Promise.resolve();

/** Whether `path` is a home named in `homes`, inside one, or holds one (folded spellings; an unjudgeable spelling counts). */
export function touchesRegisteredHome(path: string, homes: readonly string[], inside: (p: string, root: string) => boolean): boolean {
  return homes.some((h) => inside(path, h) || inside(h, path));
}

/** The start's background lock of a home's folders, by home: what the daemon tells the person of (`homeItemsNoticesWin`). */
const backgroundLocks = new Map<string, Promise<string[]>>();
/** The start's report of a home's items, kept beside the list (the person's own folder) so a start made by a CLI command reaches
 *  the engine's notices too. */
const reportOf = (stateDir: string, home: string): string => join(stateDir, "reports", `${createHash("sha256").update(homeKey(home)).digest("hex").slice(0, 32)}.json`);
interface ItemsReport { links: string[]; failed: string[]; removed?: { path: string; sid: string }[]; kept?: { path: string; trustee: string }[]; why?: Record<string, string> }
const writeReport = (stateDir: string, home: string, r: ItemsReport): void => {
  try { mkdirSync(join(stateDir, "reports"), { recursive: true }); writeFileSync(reportOf(stateDir, home), JSON.stringify(r)); } catch { /* the log line stands */ }
};

/** `bootstrapMossDir`'s two Windows steps, each said in one line when it can't be done (the start goes on): `before` names the
 *  home in the list before its folder is made (within about a second: a holder that died is taken over at once); `after` makes
 *  the home's items and locks the run folder, the credential folders and the files at once, the other folders behind. */
export function bootstrapHomeWin(home: string, step: "before" | "after", deps: HomeRegistryDeps = {}): void {
  const d = withPerson(deps);
  now(bootstrapHome(home, step, d), d);
}
/** The same, the engine's main thread free while icacls runs; the caller goes on only once it is done. */
export function bootstrapHomeWinLater(home: string, step: "before" | "after", deps: HomeRegistryDeps = {}): Promise<void> {
  const d = withPerson(deps);
  return later(bootstrapHome(home, step, d), d);
}
const withPerson = (deps: HomeRegistryDeps): HomeRegistryDeps => ({ ...deps, userSid: deps.userSid === undefined ? currentUserSid() : deps.userSid });
function* bootstrapHome(home: string, step: "before" | "after", d: HomeRegistryDeps): Work<void> {
  if (step === "before") {
    const dir = mossHomesRegistryDirWin();
    if (!(yield* registerHome(dir, home, d))) console.error(`[moss-dir] ${home} couldn't be named in this user's list of MOSS homes (${mossHomesRegistryFile(dir)}): another MOSS on this environment grants no new folder in the home while it can't read that list`);
    return;
  }
  const stateDir = d.stateDir ?? mossHomesRegistryDirWin();
  const r = yield* protectItems(home, d, { make: true, foldersInBackground: true });
  if (r.failed.length > 0) console.error(`[moss-dir] ${r.failed.join(", ")}: couldn't be given an access list of their own (the person alone)`);
  for (const x of r.removed) console.error(`[moss-dir] ${x.path}: an entry for ${x.sid} taken off (a pool account's way in) before its lock`);
  for (const x of r.kept) console.error(`[moss-dir] ${x.path}: an entry for ${x.trustee} couldn't be taken off; locked all the same, it may still be read through it`);
  for (const l of r.links) console.error(`[moss-dir] ${linkAdvice(l)}`);
  for (const m of r.manyNames) console.error(`[moss-dir] ${m.path} has ${m.names} names (a hard link): locked, and with it the file under its other names`);
  writeReport(stateDir, home, { links: r.links, failed: r.failed, removed: r.removed, kept: r.kept });
  if (r.folders !== undefined) {
    backgroundLocks.set(home, r.folders);
    void r.folders.then((bad) => {
      if (bad.length === 0) return;
      console.error(`[moss-dir] ${bad.join(", ")}: couldn't be given an access list of their own (the person alone)`);
      writeReport(stateDir, home, { links: r.links, failed: [...r.failed, ...bad], removed: r.removed, kept: r.kept, why: Object.fromEntries(r.treeWhy ?? []) });
    });
  }
}

/** What the person is told about the home's items at a start (the daemon's engine notices): each item that is a link (MOSS can't
 *  protect it), and each a start couldn't make the person's alone, this process's or a CLI command's (its report). */
export async function homeItemsNoticesWin(home: string, stateDir: string = mossHomesRegistryDirWin()): Promise<{ kind: string; text: string; where: { file: string } }[]> {
  const out: { kind: string; text: string; where: { file: string } }[] = [];
  const background = (await backgroundLocks.get(home)) ?? [];
  let saved: ItemsReport = { links: [], failed: [] };
  try { saved = JSON.parse(readFileSync(reportOf(stateDir, home), "utf8")) as ItemsReport; } catch { /* none yet */ }
  const links = new Set([...homeItemLinksWin(home), ...(saved.links ?? [])].filter((p) => lstatDisk(p)?.isSymbolicLink() === true));
  for (const l of links) out.push({ kind: "home-item-link", text: linkAdvice(l), where: { file: l } });
  for (const x of saved.removed ?? []) {
    const name = sidNameWin(x.sid);
    out.push({ kind: "home-item-entry-removed", text: `MOSS took an entry for ${x.sid}${name === null ? "" : ` (${name})`} off ${x.path}: it let another MOSS's bots on this environment read it. If you added it on purpose, add it again knowing that`, where: { file: x.path } });
  }
  for (const x of saved.kept ?? []) out.push({ kind: "home-item-entry-kept", text: `${x.path} still allows ${x.trustee}, which MOSS couldn't take off: another MOSS's bots on this environment may be able to read it. Remove that entry from its access list`, where: { file: x.path } });
  for (const f of new Set([...(saved.failed ?? []), ...background])) out.push({ kind: "home-item-open", text: `${f} couldn't be made yours alone${saved.why?.[f] !== undefined ? ` (${saved.why[f]})` : ""}: another MOSS's bots on this environment may be able to read it. Start MOSS again; if it stays, the folder's owner or a program holding it may be the cause`, where: { file: f } });
  return out;
}
