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
import { checkAfter, heldMatcher, judgeable, peerEndOf, recordStart, REAL_WIN_FS, type StartRecord, type WalkLimits, type WinFs } from "./peer-folder-windows";
import { peerFence, type PeerWriteFolder } from "./peer-floor";
import { PeerRoots } from "./peer-roots-windows";
import type { MossFence } from "./fence";
import { openedInFlight, rootGrantListeners, windowsDeps, winFencedSpawner } from "./win-fenced";
import { currentUserSid } from "../platform/win-pipe";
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
  readonly sid: string | null;
  readonly systemRoot: string;
  readonly exec: ToolExec;
  readonly fs?: WinFs;
  /** The call's write roots: a quarantine at a volume's root is refused when one of them is that root. */
  readonly writeRoots: readonly string[];
}

/** The quarantine for a folder on volume `dev` (§3b): the MOSS home's when it is on that volume, else
 *  `<drive>:\.moss-quarantine\<SID>`, made with a protected DACL for the user and SYSTEM and the user its owner, and
 *  checked at every use. Or why there is none. */
export async function quarantineFor(folder: string, dev: bigint, o: QuarantineOptions): Promise<{ qdir: string } | { why: string }> {
  const fs = o.fs ?? REAL_WIN_FS;
  const home = fs.lstat(o.mossHome);
  if (home !== undefined && home.kind === "folder" && home.dev === dev) {
    const q = win32.join(o.mossHome, "quarantine");
    let st = fs.lstat(q);
    if (st === undefined) { try { fs.mkdir(q); } catch { /* checked below */ } st = fs.lstat(q); }
    return st !== undefined && st.kind === "folder" ? { qdir: q } : { why: `the MOSS home's quarantine ${q} isn't a plain folder` };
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
  if (b === undefined) { try { fs.mkdir(base); } catch { /* checked below */ } b = fs.lstat(base); }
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
  // Checked at every use: owner and DACL, read back (PowerShell's Get-Acl, the path in its environment, never in code).
  const ps = win32.join(sys32, "WindowsPowerShell", "v1.0", "powershell.exe");
  const r = await o.exec([ps, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "(Get-Acl -LiteralPath $env:MOSS_QUARANTINE).Sddl"], { env: { MOSS_QUARANTINE: q }, timeoutMs: 60_000 });
  if (r.code !== 0 || !quarantineSddlOk(r.stdout.trim(), o.sid)) return { why: `${q} isn't MOSS's own (made by someone else first, or changed), so it isn't used` };
  return { qdir: q };
}

export interface PeerFolderWindowsOptions {
  readonly folder: PeerWriteFolder;
  /** The call's own temp folder (removed after it). */
  readonly root: string;
  /** The peer fence with the folder (its policy's `denyWrite` is what the fence stamps). */
  readonly fence: Pick<Fence, "policy"> & { contextFor?(caller: Caller): FenceContext };
  /** The Windows fence's spawner: with `identityChecked` and the folder, or with neither (temp only). */
  readonly inner: (checked?: { root: string; stamped: readonly string[] }) => FencedSpawner;
  readonly roots: PeerRoots;
  readonly quarantine: Omit<QuarantineOptions, "writeRoots" | "fs">;
  readonly volume?: (driveRoot: string) => { fs: string; serial: bigint } | null;
  readonly fs?: WinFs;
  readonly limits?: WalkLimits;
  /** The spelling check's long-name lookup (tests: the real one is `GetLongPathNameW`). */
  readonly spelling?: SpellingOptions;
  readonly log?: (line: string) => void;
}

/** Why the call gets no folder, or its start record and quarantine. */
export async function prepareWinFolder(o: PeerFolderWindowsOptions, caller: Caller): Promise<{ start: StartRecord; qdir: string } | { why: string }> {
  const fs = o.fs ?? REAL_WIN_FS;
  const folder = o.folder.path;
  if (!judgeable(folder, o.spelling)) return { why: `${folder} can't be judged by its spelling` };
  const drive = win32.parse(folder).root;
  if (!/^[A-Za-z]:\\$/.test(drive)) return { why: `${folder} isn't on a lettered drive` };
  const top = fs.lstat(folder);
  if (top === undefined || top.kind !== "folder") return { why: `${folder} isn't a plain folder` };
  const vol = (o.volume ?? volumeInfo)(drive);
  if (vol === null) return { why: `${drive}'s file system can't be read` };
  if (vol.fs.toUpperCase() !== "NTFS") return { why: `${folder} is on ${vol.fs || "a file system"} (not NTFS), where MOSS can't tell one file from another by its index` };
  if (vol.serial !== top.dev) return { why: `${folder} is on a volume mounted inside ${drive}` };
  const unchecked = o.roots.uncheckedWhy(folder);
  if (unchecked !== undefined) return { why: unchecked };
  const policy = o.fence.policy(o.fence.contextFor?.(caller) ?? fenceContextFor(caller));
  const q = await quarantineFor(folder, top.dev, { ...o.quarantine, fs, writeRoots: policy.allowWrite });
  if ("why" in q) return q;
  const held = heldMatcher(folder, policy.denyWrite);
  if ("why" in held) return held;
  const start = recordStart(folder, held, fs, o.limits);
  if ("why" in start) return start;
  return { start, qdir: q.qdir };
}

const computerOf = (c: Caller): string => (c.kind === "peer" ? (c as { computer?: string; device?: string }).computer ?? (c as { device?: string }).device ?? "another computer" : "another computer");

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
        const why = "why" in ready ? ready.why : await o.roots.noteCall(folder, ready.start.rootId, computerOf(r.who.caller));
        if (why !== undefined || "why" in ready) {
          const res = await o.inner().run(r);
          return noted(res, { note: `${why}, so it ran without access to ${folder}` });
        }
        const res = await o.inner({ root: folder, stamped: ready.start.stamped }).run(r);
        if (res.kind === "refused") return res;
        const after = checkAfter(ready.start, { qdir: ready.qdir, tempRoot: o.root, ...(o.fs ? { fs: o.fs } : {}), ...(o.limits ?? {}) });
        if (after.unchecked.length > 0) {
          o.roots.markUnchecked(folder, after.unchecked[0]!);
          // The holder's notice reaches the engine's log only for now (the executor's `holderNotice`).
          o.log?.(`[peer-folder] a command from ${computerOf(r.who.caller)} left more in ${folder} than MOSS could check: ${after.unchecked.slice(0, 5).join("; ")}`);
        }
        return noted(res, peerEndOf(folder, after));
      });
    },
  };
}

/** The daemon's one Windows peer-folder door (daemon-parts.ts): the record of the grants (forgotten at the engine's stop,
 *  and at its next start what a crash left), and a spawner for each peer call given its folder. */
export function windowsPeerFolders(o: { fence: MossFence; userHome: string; mossHome: string; log?: (line: string) => void }): {
  spawner(root: string, folder: PeerWriteFolder): FencedSpawner; start(): Promise<void>; stop(): Promise<void>;
} {
  const sid = currentUserSid();
  const deps = windowsDeps(o.mossHome, { ownerSid: sid, programData: process.env.ProgramData ?? null });
  const roots = new PeerRoots({
    mossHome: o.mossHome, launcher: deps.launcher, exec: (argv, x) => deps.exec(argv, x), inFlight: openedInFlight,
    ...(o.log ? { log: o.log } : {}),
  });
  const listener = (granted: readonly string[], caller: Caller) => roots.noteGrant(granted, caller);
  rootGrantListeners.add(listener);
  const homes = { userHome: o.userHome, mossHome: o.mossHome, os: "windows" as const };
  return {
    spawner: (root, folder) => {
      const withFolder = peerFence(o.fence, root, homes, folder);
      return peerFolderSpawnerWindows({
        folder, root, fence: withFolder, roots,
        inner: (checked) => checked === undefined
          ? winFencedSpawner({ fence: peerFence(o.fence, root, homes), deps })
          : winFencedSpawner({ fence: withFolder, deps, identityChecked: checked }),
        quarantine: { mossHome: o.mossHome, sid, systemRoot: deps.systemRoot, exec: runTool },
        ...(o.log ? { log: o.log } : {}),
      });
    },
    start: () => roots.start(),
    stop: async () => { rootGrantListeners.delete(listener); await roots.stop(); },
  };
}
