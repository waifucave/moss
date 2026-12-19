// Windows: the spawner for one peer call given its folder (lane PW, docs/windows-peer-folder.md). It runs the command
// under the Windows fence exactly as any peer command (`winFencedSpawner` over `peerFence`, with the folder as a write
// root), and around it does what makes the folder safe to hand over (peer-folder-windows.ts): the checks that decide
// whether the call gets the folder at all, the start record (whose held entries are what the fence stamps in the folder:
// `identityChecked`), the after-walk, and the record of the grant (peer-roots-windows.ts). Whatever says no before the
// run, the command still runs, with only its own temp folder, and the bot is told why (as on macOS and Linux).
//
// Before the run, the call gets no folder when: the folder's drive isn't NTFS (a ReFS Dev Drive's file index isn't
// unique) or the folder sits on a volume mounted inside the drive; it is on the unchecked list; its quarantine can't be
// made or isn't MOSS's own; a deny pattern would hold the folder itself; the start walk can't finish, meets another
// volume, or records more than the cap; its record can't be written. System tools run by their System32 path with argv,
// never through a shell; every path the engine acts on is lstat'ed and never followed.
import { win32 } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { fenceContextFor, type Fence, type FenceContext } from "../contracts/fence";
import { ffiLib, ffiPtr } from "../platform/ffi";
import type { SpellingOptions } from "./spelling";
import { minimalChildEnv } from "./win-sandbox";
import { checkAfter, heldMatcher, idOf, judgeable, peerEndOf, recordStart, REAL_WIN_FS, verifyStart, type StartRecord, type WalkLimits, type WinFs } from "./peer-folder-windows";
import { peerFence, type PeerWriteFolder } from "./peer-floor";
import { closeToOthers, holdFolders } from "./win-close";
import { PeerRoots } from "./peer-roots-windows";
import type { MossFence } from "./fence";
import { openedInFlight, rootGrantListeners, startDutiesDone, windowsDeps, winFencedSpawner } from "./win-fenced";
import { currentUserSid } from "../platform/win-pipe";
import { blocking, point } from "../loop-watch";
import type { EndProblems, FencedRun, FencedRunResult, FencedSpawner } from "./spawn";

/** A system tool's run: argv, an optional environment (added to the fixed one), its exit code and output. */
export type ToolExec = (argv: readonly string[], o?: { env?: Record<string, string>; timeoutMs?: number }) => Promise<{ code: number; stdout: string; stderr: string }>;

/** The real one: no shell, a fixed environment, a time limit. */
export const runTool: ToolExec = async (argv, o = {}) => {
  try {
    const p = Bun.spawn([...argv], { stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true, env: { ...minimalChildEnv(), ...(o.env ?? {}) } });
    const timer = setTimeout(() => { try { p.kill(); } catch { /* gone */ } }, o.timeoutMs ?? 60_000);
    const [stdout, stderr] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
    const code = await p.exited;
    clearTimeout(timer);
    return { code, stdout, stderr };
  } catch (e) { return { code: 1, stdout: "", stderr: e instanceof Error ? e.message : String(e) }; }
};

/** A drive's file system and volume serial (`GetVolumeInformationW` on its root), or null when it can't be read. */
export function volumeInfo(driveRoot: string): { fs: string; serial: bigint } | null {
  if (process.platform !== "win32") return null;
  const k = ffiLib("volume-info", "kernel32.dll", { GetVolumeInformationW: { args: ["ptr", "ptr", "u32", "ptr", "ptr", "ptr", "ptr", "u32"], returns: "i32" } });
  if (!k) return null;
  const root = Buffer.from(`${driveRoot}\0`, "utf16le");
  const serial = new Uint32Array(1), maxLen = new Uint32Array(1), flags = new Uint32Array(1);
  const fsName = Buffer.alloc(2 * 261);
  const ok = k.GetVolumeInformationW!(ffiPtr(root), null, 0, ffiPtr(serial), ffiPtr(maxLen), ffiPtr(flags), ffiPtr(fsName), 261) as number;
  if (ok === 0) return null;
  const name = fsName.toString("utf16le");
  return { fs: name.slice(0, Math.max(0, name.indexOf("\0"))), serial: BigInt(serial[0]!) };
}

/** Whether an SDDL string is the quarantine's own: owned by `sid`, a protected DACL of exactly two entries, full control
 *  (inherited by files and folders) for `sid` and SYSTEM. The built-in administrator's SID may be written `LA`, SYSTEM `SY`. */
export function quarantineSddlOk(sddl: string, sid: string): boolean {
  const isUser = (x: string) => x.toUpperCase() === sid.toUpperCase() || (x === "LA" && /-500$/.test(sid));
  const isSystem = (x: string) => x === "SY" || x === "S-1-5-18";
  const owner = /O:([A-Z]{2}|S-1-[0-9-]+)/.exec(sddl)?.[1];
  if (owner === undefined || !isUser(owner)) return false;
  const dacl = /D:([A-Z]*)((?:\([^)]*\))*)/.exec(sddl);
  if (dacl === null || !dacl[1]!.includes("P")) return false;
  const aces = [...dacl[2]!.matchAll(/\(([^)]*)\)/g)].map((m) => m[1]!.split(";"));
  if (aces.length !== 2) return false;
  const full = (a: string[]) => a[0] === "A" && a[1] === "OICI" && (a[2] === "FA" || a[2] === "0x1f01ff");
  return aces.every(full) && aces.some((a) => isUser(a[5] ?? "")) && aces.some((a) => isSystem(a[5] ?? ""));
}

export interface QuarantineOptions {
  readonly mossHome: string;
  /** The person's home: a folder of their profile is the quarantine on its volume when the MOSS home is elsewhere. */
  readonly userHome?: string;
  readonly sid: string | null;
  readonly systemRoot: string;
  readonly exec: ToolExec;
  readonly fs?: WinFs;
  /** The call's write roots: a quarantine at a volume's root is refused when one of them is that root. */
  readonly writeRoots: readonly string[];
  /** Holds folders open so none can be renamed (win-close.ts `holdFolders`; tests pass a fake): its release, or undefined. */
  readonly holdOpen?: (paths: readonly string[]) => (() => void) | undefined;
}

/** The owner part of an SDDL string is the user, SYSTEM or Administrators (a parent another user made isn't). */
export function ownerTrusted(sddl: string, sid: string): boolean {
  const owner = /O:([A-Z]{2}|S-1-[0-9-]+)/.exec(sddl)?.[1];
  return owner !== undefined && (owner.toUpperCase() === sid.toUpperCase() || (owner === "LA" && /-500$/.test(sid)) || ["SY", "BA", "S-1-5-18", "S-1-5-32-544"].includes(owner));
}

/** A quarantine and its check right before each rename: each level still the plain folder (the same object) it was.
 *  `hold` (the drive-root one): its folders held open for the whole after-walk so none can be renamed in the instant
 *  between `qok` and a rename; the release, or why they can't be held (nothing is then moved there). */
export interface Quarantine { readonly qdir: string; readonly qok: () => string | undefined; readonly hold?: () => (() => void) | { why: string } }

/** Makes the folders from `base` (which must be a plain folder on `dev`) down to `q`, never through a link; their ids. */
function plainChain(base: string, q: string, dev: bigint, fs: WinFs): { ids: [string, string][] } | { why: string } {
  const b = fs.lstat(base);
  if (b === undefined || b.kind !== "folder" || b.dev !== dev) return { why: `${base} isn't a plain folder on the folder's volume` };
  const ids: [string, string][] = [[base, idOf(b)]];
  const rel = win32.relative(base, q).split("\\").filter((n) => n !== "");
  let at = base;
  for (const n of rel) {
    at = win32.join(at, n);
    let st = fs.lstat(at);
    if (st === undefined) { try { fs.mkdir(at); } catch { /* checked below */ } st = fs.lstat(at); }
    if (st === undefined || st.kind !== "folder" || st.dev !== dev) return { why: `${at} isn't a plain folder` };
    ids.push([at, idOf(st)]);
  }
  return { ids };
}
const recheck = (ids: readonly [string, string][], fs: WinFs) => (): string | undefined => {
  for (const [p, id] of ids) { const st = fs.lstat(p); if (st === undefined || st.kind !== "folder" || idOf(st) !== id) return `the quarantine's ${p} changed`; }
  return undefined;
};

/** The quarantine for a folder on volume `dev` (§3b; the Windows reviewer's item 4), in this order:
 *  1. the MOSS home's `quarantine`, when the MOSS home is on that volume;
 *  2. a folder of the person's own profile on that volume (`<user home>\AppData\Local\MOSS\quarantine`): only the
 *     person (and SYSTEM, Administrators) owns a profile;
 *  3. only for another volume, `<drive>:\.moss-quarantine\<SID>`: `.moss-quarantine` must be owned by the user,
 *     SYSTEM or Administrators (any authenticated user may make a folder at a drive's root, and its owner could rename
 *     what is in it), `<SID>` made by the engine with a protected DACL for the user and SYSTEM, the user its owner,
 *     both read back (PowerShell's Get-Acl SDDL, the paths in its environment, never in code).
 *  Each level's identity is checked again right before every rename (`qok`). Or why there is none. */
export async function quarantineFor(folder: string, dev: bigint, o: QuarantineOptions): Promise<Quarantine | { why: string }> {
  const fs = o.fs ?? REAL_WIN_FS;
  const inRoot = (p: string) => o.writeRoots.some((r) => win32.normalize(p).toLowerCase().startsWith(`${win32.normalize(r).toLowerCase().replace(/\\$/, "")}\\`) || win32.normalize(p).toLowerCase() === win32.normalize(r).toLowerCase());
  for (const [base, q] of [[o.mossHome, win32.join(o.mossHome, "quarantine")], ...(o.userHome === undefined ? [] : [[o.userHome, win32.join(o.userHome, "AppData", "Local", "MOSS", "quarantine")]])] as const) {
    const st = fs.lstat(base);
    if (st === undefined || st.kind !== "folder" || st.dev !== dev) continue;
    if (inRoot(q)) continue;
    const c = plainChain(base, q, dev, fs);
    if ("why" in c) return c;
    return { qdir: q, qok: recheck(c.ids, fs) };
  }
  const drive = win32.parse(folder).root;
  if (!/^[A-Za-z]:\\$/.test(drive)) return { why: `${folder} isn't on a lettered drive` };
  if (o.writeRoots.some((r) => win32.normalize(r).toLowerCase() === drive.toLowerCase())) return { why: `a write root is the root of ${drive}, so there is no place for its quarantine` };
  const top = fs.lstat(drive);
  if (top === undefined || top.dev !== dev) return { why: `${folder} is on a volume mounted inside ${drive}` };
  if (o.sid === null || !/^S-1-5-21-[0-9-]+$/.test(o.sid)) return { why: "the user's SID can't be read" };
  const base = win32.join(drive, ".moss-quarantine");
  const q = win32.join(base, o.sid);
  const sys32 = win32.join(o.systemRoot, "System32");
  const icacls = win32.join(sys32, "icacls.exe");
  let b = fs.lstat(base);
  if (b === undefined) {
    try { fs.mkdir(base); } catch { /* checked below */ }
    b = fs.lstat(base);
    // Only on the folder this engine just made: a protected access list (no entry inherited from the drive's root, whose
    // Authenticated Users may change any folder made there, rename included). The person, SYSTEM and Administrators in
    // full; every signed-in account may list it and make its own `<SID>` folder in it (this folder only), never more.
    if (b !== undefined && b.kind === "folder") {
      const g = await o.exec([icacls, base, "/inheritance:r", "/grant:r", `*${o.sid}:(OI)(CI)F`, "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F", "*S-1-5-11:(RX,AD)"], { timeoutMs: 30_000 });
      if (g.code !== 0) return { why: `${base}'s access list couldn't be set (icacls exit ${g.code})` };
    }
  }
  if (b === undefined || b.kind !== "folder") return { why: `${base} isn't a plain folder` };
  let st = fs.lstat(q);
  if (st === undefined) {
    try { fs.mkdir(q); } catch { return { why: `${q} can't be made` }; }
    // Only on the folder this engine just made (never /T, /reset or /remove; never on anything else).
    const g = await o.exec([icacls, q, "/inheritance:r", "/grant:r", `*${o.sid}:(OI)(CI)F`, "*S-1-5-18:(OI)(CI)F"], { timeoutMs: 30_000 });
    const w = await o.exec([icacls, q, "/setowner", `*${o.sid}`], { timeoutMs: 30_000 });
    if (g.code !== 0 || w.code !== 0) return { why: `${q}'s access list couldn't be set (icacls exit ${g.code === 0 ? w.code : g.code})` };
    st = fs.lstat(q);
  }
  if (st === undefined || st.kind !== "folder") return { why: `${q} isn't a plain folder` };
  // Checked at every use: both levels' SDDL read back, the paths in PowerShell's environment, never in its code.
  const ps = win32.join(sys32, "WindowsPowerShell", "v1.0", "powershell.exe");
  const r = await o.exec([ps, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "(Get-Acl -LiteralPath $env:MOSS_QUARANTINE_BASE).Sddl; (Get-Acl -LiteralPath $env:MOSS_QUARANTINE).Sddl"],
    { env: { MOSS_QUARANTINE_BASE: base, MOSS_QUARANTINE: q }, timeoutMs: 60_000 });
  const [baseSddl, qSddl] = r.stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== "");
  if (r.code !== 0 || baseSddl === undefined || !ownerTrusted(baseSddl, o.sid)) return { why: `${base} isn't owned by the user, SYSTEM or Administrators, so it isn't used` };
  if (qSddl === undefined || !quarantineSddlOk(qSddl, o.sid)) return { why: `${q} isn't MOSS's own (made by someone else first, or changed), so it isn't used` };
  const b2 = fs.lstat(base), q2 = fs.lstat(q);
  if (b2 === undefined || q2 === undefined || idOf(b2) !== idOf(b) || idOf(q2) !== idOf(st)) return { why: `${q} changed while it was checked` };
  const qok = recheck([[base, idOf(b)], [q, idOf(st)]], fs);
  const holdOpen = o.holdOpen ?? (process.platform === "win32" ? holdFolders : undefined);
  return {
    qdir: q, qok,
    hold: () => {
      const release = holdOpen?.([base, q]);
      if (release === undefined) return { why: `${q} couldn't be held open for the check` };
      // Held now: checked once more, so the held objects are the ones the checks read.
      const bad = qok();
      if (bad !== undefined) { release(); return { why: bad }; }
      return release;
    },
  };
}

export interface PeerFolderWindowsOptions {
  readonly folder: PeerWriteFolder;
  /** The call's own temp folder (removed after it). */
  readonly root: string;
  /** The peer fence with the folder (its policy's `denyWrite` is what the fence stamps). */
  readonly fence: Pick<Fence, "policy"> & { contextFor?(caller: Caller): FenceContext };
  /** The Windows fence's spawner: with `identityChecked` and the folder, or with neither (temp only). */
  readonly inner: (checked?: { root: string; stamped: readonly string[]; verify: () => string | undefined }) => FencedSpawner;
  readonly roots: PeerRoots;
  readonly quarantine: Omit<QuarantineOptions, "writeRoots" | "fs">;
  readonly volume?: (driveRoot: string) => { fs: string; serial: bigint } | null;
  readonly fs?: WinFs;
  readonly limits?: WalkLimits;
  /** The spelling check's long-name lookup (tests: the real one is `GetLongPathNameW`). */
  readonly spelling?: SpellingOptions;
  /** What is moved aside is closed to other accounts (win-close.ts on Windows; tests pass a fake). */
  readonly close?: (path: string) => string | undefined;
  /** The person's notice here (the engine's notices: shown in the apps). */
  readonly notice?: (n: { kind: string; text: string; where: { computer?: string; folder?: string; file?: string } }) => void;
  /** When each folder's moved-aside notice was last given (shared by every call's spawner), and the clock (tests). */
  readonly noticed?: Map<string, number>;
  readonly now?: () => number;
  /** The calling computer's name from its device (this computer's registry); without it, or for an unknown device, plain words. */
  readonly computerName?: (device: string) => string | undefined;
  readonly log?: (line: string) => void;
}

/** Why the call gets no folder, or its start record and quarantine. */
export async function prepareWinFolder(o: PeerFolderWindowsOptions, caller: Caller): Promise<{ start: StartRecord; q: Quarantine } | { why: string }> {
  const fs = o.fs ?? REAL_WIN_FS;
  const folder = o.folder.path;
  if (!judgeable(folder, o.spelling)) return { why: `${folder} can't be judged by its spelling` };
  const drive = win32.parse(folder).root;
  if (!/^[A-Za-z]:\\$/.test(drive)) return { why: `${folder} isn't on a lettered drive` };
  const top = blocking("peer folder: top look", () => fs.lstat(folder));
  if (top === undefined || top.kind !== "folder") return { why: `${folder} isn't a plain folder` };
  const vol = blocking("peer folder: volume info", () => (o.volume ?? volumeInfo)(drive));
  if (vol === null) return { why: `${drive}'s file system can't be read` };
  if (vol.fs.toUpperCase() !== "NTFS") return { why: `${folder} is on ${vol.fs || "a file system"} (not NTFS), where MOSS can't tell one file from another by its index` };
  if (vol.serial !== top.dev) return { why: `${folder} is on a volume mounted inside ${drive}` };
  const unchecked = o.roots.uncheckedWhy(folder);
  if (unchecked !== undefined) return { why: unchecked };
  const policy = blocking("peer folder: policy", () => o.fence.policy(o.fence.contextFor?.(caller) ?? fenceContextFor(caller)));
  point("peer folder: quarantine asked");
  const q = await quarantineFor(folder, top.dev, { ...o.quarantine, fs, writeRoots: policy.allowWrite });
  point("peer folder: quarantine ready");
  if ("why" in q) return q;
  const held = heldMatcher(folder, policy.denyWrite);
  if ("why" in held) return held;
  const start = blocking("peer folder: start record walk", () => recordStart(folder, held, fs, o.limits));
  if ("why" in start) return start;
  return { start, q };
}

/** The calling computer as the person reads it: its name here (the peer caller carries only its device; `computerName`
 *  looks it up in this computer's registry), or plain words. Never a device id (the security reviewer's item 4). */
export const computerOf = (c: Caller, computerName?: (device: string) => string | undefined): string => {
  let name: string | undefined;
  if (c.kind === "peer") { try { name = computerName?.(c.device); } catch { name = undefined; } }
  return typeof name === "string" && name.trim() !== "" ? name.trim() : "another environment";
};

/** The person's notice when an after-walk moved something aside (the security reviewer's item 3): MOSS's fixed words; the
 *  computer, the folder and where it went only in `where`. */
export const PEER_FOLDER_MOVED_TEXT = "A command from another environment made names in this folder that MOSS holds (a repository, tool settings, a link, a second name for a file). MOSS moved them, and anything of yours given such a name meanwhile, into its quarantine, which only you and the system can open. They can run code when you use the folder (git hooks, editor tasks, direnv): move back only what you recognise and have looked at.";

/** At most one moved-aside notice per folder in this window (the executor's `HOLDER_NOTICE_WINDOW_MS`, the same hour): a
 *  peer can't raise one per command. The engine's log line is written every time. */
export const MOVED_NOTICE_WINDOW_MS = 60 * 60_000;

/** The note on a result, joined to what it says already. */
function noted(r: FencedRunResult, extra: { note?: string; endProblems?: EndProblems }): FencedRunResult {
  if (r.kind === "refused") return r;
  const note = [r.note, extra.note].filter((n): n is string => n !== undefined && n !== "").join("\n");
  const ep = extra.endProblems === undefined ? r.endProblems : r.endProblems === undefined ? extra.endProblems
    : { unswept: [...r.endProblems.unswept, ...extra.endProblems.unswept], notMoved: [...r.endProblems.notMoved, ...extra.endProblems.notMoved] };
  return { ...r, ...(note === "" ? {} : { note }), ...(ep === undefined ? {} : { endProblems: ep }) };
}

/** The spawner for one peer call given its folder, on a Windows holder. */
export function peerFolderSpawnerWindows(o: PeerFolderWindowsOptions): FencedSpawner {
  const folder = o.folder.path;
  let tempOnly: FencedSpawner | undefined;
  return {
    get available() { return (tempOnly ??= o.inner()).available; },
    async run(r: FencedRun): Promise<FencedRunResult> {
      // A crash's leftover grants go first, outside the folder's queue (the forget takes it).
      await o.roots.start();
      return o.roots.withFolder(folder, async () => {
        const ready = await prepareWinFolder(o, r.who.caller);
        const why = "why" in ready ? ready.why : await o.roots.noteCall(folder, ready.start.rootId, computerOf(r.who.caller, o.computerName));
        if (why !== undefined || "why" in ready) {
          const res = await o.inner().run(r);
          return noted(res, { note: `${why}, so it ran without access to ${folder}` });
        }
        const fs = o.fs ?? REAL_WIN_FS;
        point("peer folder: command asked");
        const res = await o.inner({ root: folder, stamped: ready.start.stamped, verify: () => blocking("peer folder: start record check", () => verifyStart(ready.start, fs)) }).run(r);
        point("peer folder: command answered");
        if (res.kind === "refused") return res;
        const closeWith = o.close ?? (process.platform === "win32" && o.quarantine.sid !== null ? ((p: string) => closeToOthers(p, o.quarantine.sid!)) : undefined);
        const close = closeWith === undefined ? undefined : (p: string) => blocking("peer folder: close to others", () => closeWith(p));
        // The drive-root quarantine held open for the whole walk (none of its folders can be renamed meanwhile); when it
        // can't be, nothing is moved there (each move is refused, and the folder goes unchecked).
        const hold = blocking("peer folder: quarantine held open", () => ready.q.hold?.());
        const qok = hold !== undefined && typeof hold !== "function" ? () => hold.why : ready.q.qok;
        let after: ReturnType<typeof checkAfter>;
        try {
          after = blocking("peer folder: after walk", () => checkAfter(ready.start, { qdir: ready.q.qdir, qok, tempRoot: o.root, ...(close === undefined ? {} : { close }), ...(o.fs ? { fs: o.fs } : {}), ...(o.limits ?? {}) }));
        } finally { if (typeof hold === "function") blocking("peer folder: quarantine let go", () => hold()); }
        point("peer folder: after walk done");
        if (after.moved.length > 0) {
          const at = (o.now ?? Date.now)(), key = folder.toLowerCase(), last = o.noticed?.get(key);
          const due = last === undefined || at - last >= MOVED_NOTICE_WINDOW_MS;
          if (due) o.noticed?.set(key, at);
          if (due) try { o.notice?.({ kind: "peer-folder-moved-aside", text: PEER_FOLDER_MOVED_TEXT, where: { computer: computerOf(r.who.caller, o.computerName), folder, file: ready.q.qdir } }); } catch { /* a notice never fails the call */ }
          o.log?.(`[peer-folder] a command from ${computerOf(r.who.caller, o.computerName)} had ${after.moved.length} entr${after.moved.length === 1 ? "y" : "ies"} in ${folder} moved aside into ${ready.q.qdir}`);
        }
        if (after.unchecked.length > 0) {
          // Marked before this call lets go of the folder's queue (the next call is refused at once), and the grant is
          // taken back now, not at the idle forget (the security reviewer's order, point 2: a folder no other computer
          // may use needs no grant, and one take-back is cheap next to one per call). It is queued behind this call
          // (`forget` takes the folder's queue), so it runs as soon as this one ends.
          o.roots.markUnchecked(folder, after.unchecked[0]!);
          void o.roots.forget(folder).catch(() => false);
          // The engine's log line; the person's notice in the apps comes from the same end problems through the executor's
          // `holderNotice` (daemon-parts.ts: `peer-folder-unchecked`, `peer-folder-not-moved`).
          o.log?.(`[peer-folder] a command from ${computerOf(r.who.caller, o.computerName)} left more in ${folder} than MOSS could check: ${after.unchecked.slice(0, 5).join("; ")}`);
        }
        return noted(res, peerEndOf(folder, after));
      });
    },
  };
}

/** The daemon's one Windows peer-folder door (daemon-parts.ts): the record of the grants (forgotten at the engine's stop,
 *  and at its next start what a crash left), and a spawner for each peer call given its folder. */
export function windowsPeerFolders(o: { fence: MossFence; userHome: string; mossHome: string; log?: (line: string) => void; notice?: PeerFolderWindowsOptions["notice"]; computerName?: PeerFolderWindowsOptions["computerName"] }): {
  spawner(root: string, folder: PeerWriteFolder): FencedSpawner; start(): Promise<void>; stop(): Promise<void>; roots: PeerRoots;
} {
  const sid = currentUserSid();
  const deps = windowsDeps(o.mossHome, { ownerSid: sid, programData: process.env.ProgramData ?? null });
  const roots = new PeerRoots({
    mossHome: o.mossHome, launcher: deps.launcher, exec: (argv, x) => deps.exec(argv, x), inFlight: openedInFlight, afterStartDuties: startDutiesDone,
    ...(o.log ? { log: o.log } : {}),
  });
  const listener = (granted: readonly string[], caller: Caller) => roots.noteGrant(granted, caller);
  rootGrantListeners.add(listener);
  const homes = { userHome: o.userHome, mossHome: o.mossHome, os: "windows" as const };
  const noticed = new Map<string, number>();
  return {
    spawner: (root, folder) => {
      const withFolder = peerFence(o.fence, root, homes, folder);
      return peerFolderSpawnerWindows({
        folder, root, fence: withFolder, roots,
        inner: (checked) => checked === undefined
          ? winFencedSpawner({ fence: peerFence(o.fence, root, homes), deps })
          : winFencedSpawner({ fence: withFolder, deps, identityChecked: checked }),
        quarantine: { mossHome: o.mossHome, userHome: o.userHome, sid, systemRoot: deps.systemRoot, exec: runTool },
        ...(o.notice ? { notice: o.notice, noticed } : {}),
        ...(o.computerName ? { computerName: o.computerName } : {}),
        ...(o.log ? { log: o.log } : {}),
      });
    },
    roots,
    start: () => roots.start(),
    stop: async () => { rootGrantListeners.delete(listener); await roots.stop(); },
  };
}
