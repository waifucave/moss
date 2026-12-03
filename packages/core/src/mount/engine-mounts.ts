// THE ENGINE'S MOUNTS, WIRED (lane XC's engine slice 2): the one `MountManager` of this engine, fed by the computer
// registry: a computer paired, unpaired, renamed, coming on or going off reaches `computersChanged` (a mount of one gone
// or off ends; an unavailable one is tried again at the next command); this computer no longer being main ends every
// mount (its bots stop here; the new main mounts at its bots' first command).
// What this computer can have (`supportHere`): read before every command, so a helper installed later counts.
//   * Linux: Form A needs the runtime's per-command callback (clover-sdk PR 107) and `moss-mount` with a bubblewrap
//     path the runtime and the launcher both accept; until that runtime is pinned, none.
//   * macOS: the session-scoped NFS helper (lane FS), none until it is built and shipped.
//   * Windows: WinFsp in the pool account's session (lane FS's later slice), none for now.
import type { ComputerView, Os } from "@waifucave/moss-protocol";
import type { Unsubscribe } from "../contracts/common";
import type { MountInvalidators } from "./invalidators";
import type { LiveMounts } from "../fence/live-mounts";
import { sandboxSettingsOf } from "../fence/sandbox-settings";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { launcherBwrapPath } from "@waifucave/clover-agent-runtime/sandbox";
import { homedir } from "node:os";
import { renamedFromHomes } from "../other-installs";
import { createConnection } from "node:net";
import { join, posix } from "node:path";
import { resolveEndpoint } from "../platform/transport";
import { macFenceProfile } from "../fence/macos-profile";
import { callerPlaces } from "../fence/per-caller";
import { homeDeniesDrawn, homesDrawnFromRecords, mountHomePatterns, mountHomeUndrawable, TOO_MANY_HOMES_LINE, tooManyMossHomes } from "../fence/mount-homes";
import { recordedHomeLiterals } from "./entry-records";
import { currentBootId, defaultMossHomes, type EngineRecords } from "./engine-records";
import { macosMountIsAt, volumeOf } from "./macos-mounts";
import { MountManager, type MountHandle, type MountStarter, type MountSupport } from "./manager";

/** THE HARD GUARD's profile half (the security review's condition 2), drawn, not assumed: the settings every caller's
 *  sandbox starts from deny writes to each scratch's `home/` (and on macOS reads too). Windows: false until lane FS's
 *  WinFsp slice states its boundary (the volume's DACL) for this guard to check instead. */
export function mountProfileDeniesInPlace(mossHome: string, os: Os): true | string {
  const no = "not every sandbox denies writes to the live folders' place yet";
  if (os === "windows") return "the live folder's boundary on Windows isn't in place yet";
  // A home whose patterns can't be spelt exactly: fail closed, with the reason.
  const undrawable = mountHomeUndrawable(mossHome);
  if (undrawable !== undefined) return undrawable;
  // A `[`: MOSS's own profile spells it exactly (a real-Seatbelt row), the agent runtime's renderers are read to, not yet
  // run: refused until a real row runs each (its macOS Seatbelt, its bubblewrap arguments; agent runtime 0.0.98).
  if (mossHome.includes("[")) return "MOSS's home folder has a [ in its path, which the agent runtime's sandbox isn't yet proven to spell exactly";
  const patterns = mountHomePatterns(mossHome, os);
  if (patterns.length === 0) return no;
  let s: ReturnType<typeof sandboxSettingsOf>;
  try { s = sandboxSettingsOf({ allowWrite: [], denyWrite: [], denyRead: [], closedDoors: [], blockedAddresses: [], network: "none" }, mossHome); } catch { return no; }
  const w = s.filesystem?.denyWrite ?? [], r = s.filesystem?.denyRead ?? [];
  // On Linux with the engine's records set the settings carry one literal per recorded entry's `home/` (and the per-command
  // answer adds the same, fresh), not the patterns: the guard asks for those.
  const need = homesDrawnFromRecords(os) ? recordedHomeLiterals(mossHome) : patterns;
  if (!(need.every((p) => w.includes(p)) && (os !== "macos" || patterns.every((p) => r.includes(p))))) return no;
  // What MOSS's own Seatbelt profile ENFORCES, not only what the settings say: its rendering of the policy's patterns
  // must be exactly the scratch folders' `home/` (the home's path escaped character by character here, independently
  // of the renderer), for writes and reads.
  if (os === "macos") {
    const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\/"]/g, (ch) => (ch === "/" ? "/" : `\\${ch}`));
    const scratch = esc(posix.join(mossHome, "scratch"));
    const want = [`(regex #"^${scratch}/[^/]*/home(/|$)")`, `(regex #"^${scratch}/_/[^/]*/home(/|$)")`];
    // Drawn for a bot's own conversation, the caller whose own scratch is opened after the denies: the denies must come
    // again AFTER that opening (last match wins in Seatbelt).
    const ctx = { sessionId: "s_guard", memoryOf: "guard" };
    let profile: string;
    try {
      const own = callerPlaces(mossHome, os, ctx);
      profile = macFenceProfile({ policy: { allowWrite: [], denyWrite: [...patterns], denyRead: [...patterns], closedDoors: [], blockedAddresses: [], network: "none" }, mossHome, home: posix.dirname(mossHome), caller: own });
    } catch { return no; }
    const lines = profile.split("\n");
    const lastOpen = lines.findLastIndex((l) => l.startsWith("(allow file-read* file-write*"));
    for (const kind of ["(deny file-write*", "(deny file-read*"]) {
      for (const x of want) {
        const at = lines.findLastIndex((l) => l.startsWith(kind) && l.includes(x));
        if (at < 0 || at < lastOpen) return "MOSS's own sandbox profile can't spell the live folders' place exactly for this home folder";
      }
    }
  }
  return true;
}

/** Where the engine records when this MOSS home's scratch folders' `home/` were first denied to every command, and
 *  whether the home was fresh then (the engine's own `run/`: no command or tool of a bot writes there). */
export function deniesSinceFile(mossHome: string): string {
  return posix.join(mossHome, "run", "mount-homes-since");
}

/** What the person is told, once, where they see it (the coordinator's words), while a live folder waits for a restart. */
export const RESTART_LINE = "Folders from your other computers will appear after this Mac restarts once.";

export interface OutlivedDeps {
  /** This boot's id (`currentBootId`), undefined when it can't be read. */
  bootId: () => string | undefined;
  read: (path: string) => string | undefined;
  /** Replaces the file (written whole, then renamed into place). */
  write: (path: string, text: string) => void;
}

const realOutlived = (os: Os): OutlivedDeps => ({
  bootId: () => currentBootId(os),
  read: (p) => { try { return readFileSync(p, "utf8"); } catch { return undefined; } },
  write: (p, t) => {
    mkdirSync(posix.dirname(p), { recursive: true, mode: 0o700 });
    const tmp = `${p}.${process.pid}.tmp`;
    writeFileSync(tmp, t, { mode: 0o600 });
    renameSync(tmp, p);
  },
});

/** THE UPGRADE WINDOW (the security review): a command an older engine started, before every profile denied the
 *  scratch folders' `home/`, keeps its profile; what outlives the engine that started it:
 *    - macOS: anything a command left running (`nohup`, a `&` it disowned, a launched app): a Seatbelt profile is the
 *      process's for life, and nothing ends it with the engine. So a session-scoped live folder (macOS's form) waits
 *      for one restart of this computer after the first engine start that drew the denies, told by the BOOT ID
 *      (`kern.bootsessionuuid`, fresh at every boot; never the wall clock, which a forward correction would pass off as
 *      a restart). A FRESH home needs no wait (the coordinator's ruling): this engine's own `mkdir` made it AND no
 *      engine ran on its path since boot (`EngineRecords`: an erase, or a delete and reinstall, then a new start at the
 *      same path in the same boot, is no fresh home), so no process of an older engine ever ran on it.
 *    - Linux: nothing a command started there: bubblewrap runs it with `--die-with-parent` and `--unshare-pid` (MOSS's
 *      own fence, `linux-bwrap.ts`, and the agent runtime 0.0.97's, as read), so it ends with the engine; and Linux's
 *      live folder is per command, in the command's own namespace, never in a folder an older command sees.
 *    - Windows: no live folder yet (the guard says none).
 *  Called once at each engine start. The marker holds `{since: <boot id>, fresh}`; one that isn't that (garbage) is
 *  written again as not fresh (so the wait ends at the next restart) and refused now. Returns true, or why not (for the
 *  bot) and the line for the person. */
export function deniesOutlivedEverything(mossHome: string, os: Os, o: { fresh: boolean }, d: OutlivedDeps = realOutlived(os)): true | { why: string; person: string } {
  if (os !== "macos") return true;
  const wait = { why: "commands started before MOSS kept other computers' folders apart may still be running; the live folder comes after this Mac restarts once", person: RESTART_LINE };
  const boot = d.bootId();
  if (boot === undefined) return { why: "this Mac's start can't be told from the last one (its boot id can't be read)", person: "Folders from your other computers can't appear on this Mac: MOSS can't read when it last started." };
  const at = deniesSinceFile(mossHome);
  const raw = d.read(at);
  let marker: { since: string; fresh: boolean } | undefined;
  if (raw !== undefined) {
    try {
      const m = JSON.parse(raw) as { since?: unknown; fresh?: unknown };
      if (typeof m.since === "string" && /^[0-9A-Za-z-]{1,64}$/.test(m.since) && typeof m.fresh === "boolean") marker = { since: m.since, fresh: m.fresh };
    } catch { marker = undefined; }
  }
  if (marker !== undefined) return marker.fresh || marker.since !== boot ? true : wait;
  // Absent (the first start drawing the denies) or garbage (read as not fresh): recorded now.
  const fresh = raw === undefined && o.fresh;
  try {
    d.write(at, `${JSON.stringify({ since: boot, fresh })}\n`);
  } catch {
    if (fresh) return true; // this start's own fresh home; the next start, unrecorded, waits
    return { why: `MOSS can't record its start in ${at}`, person: `Folders from your other computers can't appear on this Mac until MOSS can write ${at}.` };
  }
  return fresh ? true : wait;
}

/** THE OTHER MOSS HOMES (the security review's question, answered in `fence/mount-homes.ts`): another install's bots on
 *  this account write the user's home at accept edits and above, so this home's live folders are safe from them only if
 *  that install's profiles deny them too. True when every other MOSS engine that ran since boot recorded denying this
 *  home's (`EngineRecords`), or why not. An engine of a build before these records writes none: whoever turns support
 *  on has every MOSS install on the account at this build or later (the coordinator's condition). */
export function otherHomesDenyThis(realHome: string, records: Pick<EngineRecords, "thisBoot">): true | string {
  const rs = records.thisBoot();
  if (rs === undefined) return "which other MOSS installs ran since this Mac started can't be read";
  const other = rs.find((r) => r.home !== realHome && !r.denies.includes(realHome));
  return other === undefined ? true : `another MOSS install on this account (${other.home}) doesn't keep this one's live folders apart yet`;
}

/** This engine's own record of this boot is there (the security review: a start whose record couldn't be written, or a
 *  records folder an older install's bot renamed away, reads "nothing ran" for every other home). */
export function ownRecordThere(realHome: string, records: Pick<EngineRecords, "thisBoot">): true | string {
  const rs = records.thisBoot();
  return rs !== undefined && rs.some((r) => r.home === realHome) ? true : "MOSS's record of its own start on this Mac is missing";
}

/** Whether something accepts a connection at a Unix socket: connect only, send nothing, close. A refusal or no socket is
 *  "nothing running"; anything else (a connection, a timeout, another error) is taken as running (the safe side). */
export type SocketProbe = (path: string) => Promise<boolean>;
export const connectProbe: SocketProbe = (path) => new Promise<boolean>((resolve) => {
  let done = false;
  const finish = (running: boolean) => { if (done) return; done = true; clearTimeout(timer); s.destroy(); resolve(running); };
  const s = createConnection({ path });
  const timer = setTimeout(() => finish(true), 1500);
  s.once("connect", () => finish(true));
  s.once("error", (err: NodeJS.ErrnoException) => finish(!(err.code === "ECONNREFUSED" || err.code === "ENOENT" || err.code === "ENOTDIR")));
});

export const OLDER_MOSS_RUNNING = "another MOSS on this computer is an older version; folders from other computers appear once it is updated or closed";

/** THE OLDER INSTALL (the security review): an engine of a build before the records writes none and draws none of these
 *  denies, so its bots can write this home's live folders (and rename the records folder away). True unless a MOSS
 *  engine is RUNNING at another home with no record of that home this boot: each default home (and the renamed-from
 *  homes: the same engine under its earlier name, whose bots may write this account's home) and each home a record
 *  names (any boot), probed at its `run/core.sock`. A home only on disk, nothing running, never blocks. The line names
 *  the socket that answered, so the person can find that install.
 *  WHAT IT CAN'T SEE (the condition "every install at this build" leans on this): an older install at a CUSTOM home
 *  that never wrote a record (a build before the records, started with its own `MOSS_HOME`) is at no path this looks
 *  at, so it is not seen; nothing names that home.
 *  THE PATH IT PROBES must be where every older build listened: `resolveEndpoint`'s Unix rule, `<home>/run/core.sock`
 *  exactly. Nothing shortens it: a home whose socket path is longer than the kernel allows (`sun_path`, 104 bytes on
 *  macOS) can't listen at all, so no engine runs there to be missed. At each release tag, check the rule still holds
 *  for the older builds (`git show <tag>:packages/core/src/platform/transport.ts`, `resolveEndpoint`); the row in
 *  engine-mounts.test.ts pins today's rule. */
export async function olderMossRunning(realHome: string, records: Pick<EngineRecords, "thisBoot" | "everyHome">, homes: readonly string[], probe: SocketProbe = connectProbe): Promise<true | string> {
  const recorded = new Set((records.thisBoot() ?? []).map((r) => r.home));
  const candidates = [...new Set([...homes, ...records.everyHome()])].filter((h) => h !== realHome && !recorded.has(h));
  const sockets = candidates.map((h) => resolveEndpoint(join(h, "run")).path);
  const running = await Promise.all(sockets.map((p) => probe(p).catch(() => true)));
  const at = sockets.find((_, i) => running[i]);
  return at === undefined ? true : `${OLDER_MOSS_RUNNING} (it answers at ${at})`;
}

/** The homes looked at for an older engine besides those a record names: the two profiles' default homes and the old
 *  homes of the installs MOSS was renamed from (`other-installs.ts`, `renamedFromHomes`). */
export function olderInstallHomes(home: string = homedir()): string[] {
  return [...defaultMossHomes(home), ...renamedFromHomes(home)];
}

export interface EngineMountsOptions {
  os: Os;
  /** The MOSS home, whose scratch folders' `home/` every profile must deny writes to (the hard guard). */
  mossHome: string;
  registry: { list(): readonly ComputerView[]; self(): ComputerView; watch(fn: () => void): Unsubscribe };
  live: LiveMounts;
  support: () => MountSupport;
  starter?: MountStarter;
  /** Tests: how a session mount is read back (otherwise macOS's table; elsewhere none yet). */
  verify?: (point: string, handle: MountHandle) => boolean;
  uid?: number;
  /** Each live session mount, told to drop what its helper kept (a read rule changed on the other computer). */
  invalidators?: MountInvalidators;
  log?: (line: string) => void;
  /** Tests: the boot id and marker behind `deniesOutlivedEverything`. */
  outlived?: OutlivedDeps;
  /** This MOSS home was made by this engine's own `mkdir` and no engine ran on its path since boot (the daemon's start). */
  fresh?: boolean;
  /** The engines that ran since boot (the daemon's, made at its start); absent: none can be read, so no session mount. */
  records?: Pick<EngineRecords, "thisBoot" | "everyHome">;
  /** The other MOSS homes to look for a running older engine at (`defaultMossHomes()` unless a test gives its own). */
  otherHomes?: () => readonly string[];
  /** Tests: how a running engine is found at a socket (`connectProbe`). */
  probe?: SocketProbe;
  /** Tells the person, where they see it, why their other computers' folders aren't here yet (once per engine). */
  tellPerson?: (line: string) => void;
  /** Whether `records` are the folder every engine of this account uses (`engineRecordsPlace`); false: no session mount. */
  recordsShared?: boolean;
  /** Tests: the type of the volume the MOSS home is on (macOS: the mount table's `f_fstypename`). */
  homeVolume?: () => string | undefined;
  /** Linux: whether this install has no mount launcher a package put in place (`linuxLauncherPair`'s `noPackage`): then,
   *  once another computer is paired, the person is told `NO_PACKAGE_LINE` once (`tellPerson`). */
  noPackage?: () => boolean;
}

/** Why this computer has no live folder now, until each OS's way lands (the line is for the log, never the bot). */
export function supportHere(os: Os, o: { linuxLauncher?: { mossMount: string; bwrap: string }; macosHelper?: string }): MountSupport {
  if (os === "linux") return o.linuxLauncher !== undefined ? { scope: "command" } : { none: "the agent runtime can't hand a command a mount launcher yet" };
  if (os === "macos") return o.macosHelper !== undefined ? { scope: "session" } : { none: "no mount helper for macOS yet" };
  return { none: "no mount helper for Windows yet" };
}

/** THE SWITCH: whether this engine may have live folders at all, per OS.
 *  Linux: ON. A bot's command gets each paired, online computer's folder at `home/<Computer>` in its scratch folder, mounted
 *  in that command's own namespace by the launcher a deb or rpm installs root-owned (`PACKAGE_LAUNCHERS`); an AppImage or a
 *  server install has none, and the person is told so once another computer is paired (`NO_PACKAGE_LINE`).
 *  macOS: OFF until its own lane turns it on. Tests set it for themselves only (`setMountSwitchForTest`). */
const MOUNT_SWITCH: Readonly<Record<"linux" | "macos", boolean>> = {
  linux: true,
  macos: false,
};
let switchForTest: Partial<Record<"linux" | "macos", boolean>> | undefined;

/** Tests: the switch for this process (undefined: back to the production one). */
export function setMountSwitchForTest(s: Partial<Record<"linux" | "macos", boolean>> | undefined): void {
  switchForTest = s;
}

export function mountSwitchOn(os: Os): boolean {
  if (os !== "linux" && os !== "macos") return false;
  return switchForTest?.[os] ?? MOUNT_SWITCH[os];
}

export interface LauncherPairDeps {
  /** The installed launcher (`moss-mount` beside the engine's own executable, root-owned in a deb or rpm). */
  mossMount: string;
  exists: (path: string) => boolean;
  /** Whether a file and every folder above it are owned by root and writable by no one else (`rootOwnedAlone`). */
  rootOwned: (path: string) => boolean;
  /** `moss-mount --bwrap-paths`: the bubblewrap paths it will run, [] for none (undefined: it couldn't decide;
   *  `launcherBwrapPaths`). Asked only of a launcher `rootOwned` passed. */
  accepted: (mossMount: string) => readonly string[] | undefined;
}

/** Linux: the launcher pair both the launcher and the runtime accept, or why there is none (for the log). The bubblewrap
 *  is the one the agent runtime's own per-command launcher picks (its `launcherBwrapPath`, the first of its system paths
 *  there: `launcher.bwrap` must equal it), asked of the runtime itself, never a copy of its list. */
export function linuxLauncherPair(d: LauncherPairDeps): { mossMount: string; bwrap: string } | { why: string; noPackage?: true } {
  if (!d.exists(d.mossMount)) return { why: "no mount launcher is installed (MOSS's deb or rpm installs one)", noPackage: true };
  if (!d.rootOwned(d.mossMount)) return { why: "the mount launcher isn't root-owned (an AppImage or a copy), so it isn't used", noPackage: true };
  const bwrap = launcherBwrapPath(d.exists);
  if (bwrap === undefined) return { why: "bubblewrap isn't installed" };
  const ok = d.accepted(d.mossMount);
  if (ok === undefined) return { why: "the mount launcher couldn't say which bubblewrap it runs" };
  if (!ok.includes(bwrap)) return { why: `the mount launcher doesn't run the bubblewrap the agent runtime uses (${bwrap})` };
  return { mossMount: d.mossMount, bwrap };
}

/** How long the engine waits for `moss-mount --bwrap-paths` (the approved rule: 2 s). */
export const BWRAP_PATHS_TIMEOUT_MS = 2000;
/** The most of its output read: three paths fit many times over; more is not an answer. */
const BWRAP_PATHS_MAX_BYTES = 16 * 1024;

/** `moss-mount --bwrap-paths`, lane FS's contract: one absolute path per line, in the runtime's spelling and order, exit
 *  0 (nothing printed: no bubblewrap passes its checks, so no live folder). Exit 2 (it could not decide), any other exit,
 *  a signal, a timeout, too much output, or a line that isn't a plain absolute path: undefined (no live folder), said
 *  once in the log for each new reason (the support check runs before every command). Run by its absolute path, no
 *  shell, nothing on stdin, no environment of the engine's; called only for a launcher `rootOwnedAlone` passed. */
export function launcherBwrapPaths(mossMount: string, o: { log?: (line: string) => void; timeoutMs?: number } = {}): readonly string[] | undefined {
  const fail = (why: string): undefined => {
    // Marked said only when a log took it (a caller with none never swallows the line for the next one).
    if (o.log !== undefined && lastBwrapPathsProblem !== `${mossMount}\0${why}`) { lastBwrapPathsProblem = `${mossMount}\0${why}`; o.log(`mount: ${mossMount} --bwrap-paths: ${why}; no live folder on this computer`); }
    return undefined;
  };
  if (!posix.isAbsolute(mossMount)) return fail("the launcher's path isn't absolute");
  const r = spawnSync(mossMount, ["--bwrap-paths"], {
    stdio: ["ignore", "pipe", "ignore"], env: { PATH: "/usr/bin:/bin" }, shell: false, timeout: o.timeoutMs ?? BWRAP_PATHS_TIMEOUT_MS,
    killSignal: "SIGKILL", maxBuffer: BWRAP_PATHS_MAX_BYTES, windowsHide: true,
  });
  if (r.error !== undefined) {
    const code = (r.error as NodeJS.ErrnoException).code;
    return fail(code === "ETIMEDOUT" ? `no answer within ${o.timeoutMs ?? BWRAP_PATHS_TIMEOUT_MS} ms` : code === "ENOBUFS" ? "too much output" : `it couldn't be run (${code ?? "error"})`);
  }
  if (r.signal !== null) return fail(`it ended on ${r.signal}`);
  if (r.status === 2) return fail("it couldn't decide (exit 2)");
  if (r.status !== 0) return fail(`exit ${String(r.status)}`);
  const out = r.stdout ?? Buffer.alloc(0);
  if (out.length > BWRAP_PATHS_MAX_BYTES) return fail("too much output");
  const text = out.toString("utf8");
  if (text === "") { lastBwrapPathsProblem = undefined; return []; }
  const lines = (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");
  for (const l of lines) {
    if (!posix.isAbsolute(l) || posix.normalize(l) !== l || l.endsWith("/") || /[\0\r]/.test(l)) return fail("its output isn't one absolute path per line");
  }
  lastBwrapPathsProblem = undefined;
  return lines;
}
let lastBwrapPathsProblem: string | undefined;

/** Whether `path` is root's alone: the file it resolves to is a regular file, and it and every folder above it, along
 *  the name as given and along its real path, are owned by root (uid 0) and writable by no group or other (so no bot,
 *  and no user, can replace what the engine then runs). Anything that can't be read: no. */
export function rootOwnedAlone(path: string, st: (p: string) => { uid: number; mode: number; isFile(): boolean } = statSync, real: (p: string) => string = realpathSync): boolean {
  if (!posix.isAbsolute(path)) return false;
  let resolved: string;
  try { resolved = real(path); } catch { return false; }
  const above = (p: string): string[] => { const out: string[] = []; for (let d = posix.dirname(p); ; d = posix.dirname(d)) { out.push(d); if (d === "/") return out; } };
  try {
    const file = st(resolved);
    if (!file.isFile() || file.uid !== 0 || (file.mode & 0o022) !== 0) return false;
    for (const d of new Set([...above(path), ...above(resolved)])) {
      const s = st(d);
      if (s.uid !== 0 || (s.mode & 0o022) !== 0) return false;
    }
  } catch { return false; }
  return true;
}

/** How long a list (`--bwrap-paths` answered, even with nothing) is kept while nothing it is keyed on changed: a folder's
 *  mode on the way can change without touching the files, so never longer. */
export const BWRAP_PATHS_KEEP_MS = 60_000;
/** How long "could not decide" is kept (exit 2, any other exit, a timeout, output that isn't paths): a hung launcher
 *  costs one wait per this window, never one per command. */
export const BWRAP_PATHS_UNDECIDED_MS = 30_000;

/** A path's identity for the cache: the name's own (a link re-pointed changes it) and what it resolves to, each its
 *  device, inode, change time (ns) and size; "-" for what isn't there (a missing candidate is part of the key). */
export function pathIdentity(p: string): string {
  const id = (s: { dev: bigint; ino: bigint; ctimeNs: bigint; size: bigint }) => `${s.dev}:${s.ino}:${s.ctimeNs}:${s.size}`;
  let own = "-", real = "-";
  try { own = id(lstatSync(p, { bigint: true })); } catch { /* not there */ }
  try { real = id(statSync(p, { bigint: true })); } catch { /* not there */ }
  return `${own}>${real}`;
}

/** The runtime's own bubblewrap candidates, in its order (read through its `launcherBwrapPath`, never a copy). */
function runtimeBwrapCandidates(): string[] {
  const seen: string[] = [];
  launcherBwrapPath((p) => { seen.push(p); return false; });
  return seen;
}

/** `--bwrap-paths`, asked at most once per window (the coordinator's bounds): keyed by the launcher's identity and each
 *  of the runtime's candidates' (`pathIdentity`); a list kept `BWRAP_PATHS_KEEP_MS`, "could not decide"
 *  `BWRAP_PATHS_UNDECIDED_MS`, either asked again at once when the key changes. In memory only: nothing outlives the
 *  engine. The cache only decides whether the engine OFFERS the outer stage: the launcher's own checks at exec stay the
 *  boundary, so a stale yes ends in its refusal (the command refused with its reason), never in a mount it didn't allow. */
export function bwrapPathsCache(o: {
  ask?: (mossMount: string, log?: (line: string) => void) => readonly string[] | undefined;
  identity?: (path: string) => string;
  candidates?: () => readonly string[];
  now?: () => number;
} = {}): (mossMount: string, log?: (line: string) => void) => readonly string[] | undefined {
  // The log is the asking caller's, per call (one cache serves the manager, the hook and the memory block).
  const ask = o.ask ?? ((m: string, log?: (line: string) => void) => launcherBwrapPaths(m, log === undefined ? {} : { log }));
  const identity = o.identity ?? pathIdentity;
  const candidates = o.candidates ?? runtimeBwrapCandidates;
  const now = o.now ?? Date.now;
  let kept: { key: string; at: number; answer: readonly string[] | undefined } | undefined;
  return (mossMount, log) => {
    const key = JSON.stringify([mossMount, ...[mossMount, ...candidates()].map((p) => identity(p))]);
    if (kept !== undefined && kept.key === key && now() - kept.at < (kept.answer === undefined ? BWRAP_PATHS_UNDECIDED_MS : BWRAP_PATHS_KEEP_MS)) return kept.answer;
    const answer = ask(mossMount, log);
    // From when the answer came: a launcher that took its whole timeout isn't asked again in this window.
    kept = { key, at: now(), answer };
    return answer;
  };
}

/** The engine's one cache (`realLauncherPairDeps`). */
let engineBwrapPaths: ReturnType<typeof bwrapPathsCache> | undefined;

/** Where the deb and the rpm install the launcher, root-owned (scripts/build-packages.ts; each package's AppArmor entry
 *  names exactly its own path): MOSS Code's, then MOSS's. The app starts the engine from its copy under the home
 *  (`<home>/bin/daemon/moss-core`), where no launcher is beside it, so these are looked at too. */
export const PACKAGE_LAUNCHERS: readonly string[] = ["/opt/moss-code/resources/daemon/moss-mount", "/opt/moss/resources/daemon/moss-mount"];

/** The launcher the engine uses: `moss-mount` beside its own executable when that one is root's alone (an engine run
 *  from a package's own folder), else the first package path that is; else the one beside the engine (then refused, with
 *  why). Every check on it is `linuxLauncherPair`'s, unchanged: this only says where to look. */
export function launcherPlace(execPath: string, o: { exists?: (p: string) => boolean; rootOwned?: (p: string) => boolean; packages?: readonly string[] } = {}): string {
  const exists = o.exists ?? existsSync, rootOwned = o.rootOwned ?? ((p: string) => rootOwnedAlone(p));
  const beside = posix.join(posix.dirname(execPath), "moss-mount");
  return [beside, ...(o.packages ?? PACKAGE_LAUNCHERS)].find((p) => exists(p) && rootOwned(p)) ?? beside;
}

/** The launcher pair's real deps on this computer: `moss-mount` where `launcherPlace` finds it (beside the engine's own
 *  executable, or where a deb or rpm installs it), its `--bwrap-paths` through the engine's one cache. */
export function realLauncherPairDeps(o: { log?: (line: string) => void; execPath?: string } = {}): LauncherPairDeps {
  return {
    mossMount: launcherPlace(o.execPath ?? process.execPath),
    exists: (p) => existsSync(p),
    rootOwned: (p) => rootOwnedAlone(p),
    accepted: (m) => (engineBwrapPaths ??= bwrapPathsCache())(m, o.log),
  };
}

/** What the person is told, once, where they see it, when another computer is paired and this install has no launcher
 *  (an AppImage, a server install, a copy). */
export const NO_PACKAGE_LINE = "Folders from your other computers appear on this Linux computer only when MOSS is installed from its deb or rpm package.";

/** This computer's support now: the one place both the manager and the bots' prompt read it. None unless the switch is
 *  on for this OS AND what the OS's way needs is here (`linux`: the launcher pair). */
export function thisComputerMountSupport(os: Os, o: { linux?: () => ReturnType<typeof linuxLauncherPair> } = {}): MountSupport {
  if (!mountSwitchOn(os)) return { none: "live folders are off on this computer for now" };
  if (os === "linux") {
    const pair = o.linux?.();
    return pair === undefined || "why" in pair ? { none: pair?.why ?? "no mount launcher here" } : supportHere(os, { linuxLauncher: pair });
  }
  return supportHere(os, {});
}

export function engineMounts(o: EngineMountsOptions): { manager: MountManager; stop(): Promise<void> } {
  const others = () => {
    let self: string;
    try { self = o.registry.self().name; } catch { return []; }
    return o.registry.list().filter((c) => c.name !== self).map((c) => ({ name: c.name, online: c.state === "online" }));
  };
  // Read once, at this engine's start (the first start that draws the denies records it).
  const outlived = homeDeniesDrawn(o.mossHome, o.os)
    ? deniesOutlivedEverything(o.mossHome, o.os, { fresh: o.fresh === true }, o.outlived)
    : { why: "not every sandbox denies writes to the live folders' place yet", person: undefined };
  let realHome = o.mossHome;
  try { realHome = realpathSync(o.mossHome); } catch { /* as given */ }
  let told = false;
  let toldTooMany = false;
  // The type of the volume the home is on (macOS), read once: `f_fstypename` from the table, without waiting.
  const homeVolume = o.os === "macos" ? (o.homeVolume ?? (() => volumeOf(realHome)?.fstype))() : undefined;
  const guard = (): true | string => {
    const drawn = mountProfileDeniesInPlace(o.mossHome, o.os);
    if (drawn !== true) return drawn;
    if (outlived !== true) {
      if (!told && outlived.person !== undefined) { told = true; try { o.tellPerson?.(outlived.person); } catch { /* told in the log */ } }
      return outlived.why;
    }
    // macOS's session mounts sit at a path every install's bots could reach: every other one must deny it too, this
    // engine's own record must be there, and no older MOSS (no record) may be running.
    if (o.os === "macos") {
      // The home's volume must give a folder a lasting identity and a real owner (APFS, HFS+): exFAT and FAT reuse file
      // numbers at once and have no owner, so the helper's by-handle checks prove nothing there.
      if (homeVolume !== "apfs" && homeVolume !== "hfs") return homeVolume === undefined ? "the volume MOSS's home folder is on can't be read" : `MOSS's home folder is on a ${homeVolume} volume, which can't keep live folders apart (only APFS or Mac OS Extended can)`;
      if (o.records === undefined) return "which other MOSS installs ran since this Mac started can't be read";
      // Condition 20: records only this engine sees (a test's engine, or no system folder) prove nothing about others.
      if (o.recordsShared === false) return "this MOSS keeps its record of other installs where they can't see it, so it can't tell they keep its folders apart";
      // The cap: more homes than the profiles keep apart: no session mount, the person told once.
      if (tooManyMossHomes(o.mossHome)) {
        if (!toldTooMany) { toldTooMany = true; try { o.tellPerson?.(TOO_MANY_HOMES_LINE); } catch { /* told in the log */ } }
        return "more MOSS installs started on this computer since it last started than MOSS keeps apart";
      }
      const own = ownRecordThere(realHome, o.records);
      if (own !== true) return own;
      const others = otherHomesDenyThis(realHome, o.records);
      if (others !== true) return others;
      return older;
    }
    return true;
  };
  // The older-install probe is a connect, so it runs ahead of the guard: at this engine's start and before each
  // command's preparation; until the first one answers, the guard says no.
  let older: true | string = "another MOSS on this computer is being looked for";
  const lookForOlder = async () => {
    if (o.os !== "macos" || o.records === undefined) return;
    try { older = await olderMossRunning(realHome, o.records, o.otherHomes?.() ?? olderInstallHomes(), o.probe); } catch { older = OLDER_MOSS_RUNNING; }
  };
  void lookForOlder();
  const manager = new MountManager({
    os: o.os, live: o.live, support: o.support, others, profileGuard: guard, beforePrepare: lookForOlder,
    // A refusal at each scratch's `home/` is explained where the denies are drawn: on every computer, for a home that
    // can be spelt exactly.
    homeHeld: () => homeDeniesDrawn(o.mossHome, o.os),
    // macOS: the mount read back from the kernel's table, on exactly the point as made (the review's condition 3).
    ...(o.verify ? { verify: o.verify } : o.os === "macos" ? { verify: (point: string, handle: MountHandle) => macosMountIsAt(point, handle) } : {}),
    ...(o.starter ? { starter: o.starter } : {}), ...(o.uid === undefined ? {} : { uid: o.uid }), ...(o.invalidators ? { invalidators: o.invalidators } : {}), ...(o.log ? { log: o.log } : {}),
  });
  // A person with one computer is told nothing; with another paired and no launcher a package put in place, once.
  let toldNoPackage = false;
  const tellNoPackage = () => {
    if (toldNoPackage || o.os !== "linux" || o.noPackage === undefined || !mountSwitchOn(o.os) || others().length === 0) return;
    let none = false;
    try { none = o.noPackage(); } catch { none = false; }
    if (!none) return;
    toldNoPackage = true;
    try { o.tellPerson?.(NO_PACKAGE_LINE); } catch { /* told in the log */ }
    o.log?.(`mount: ${NO_PACKAGE_LINE}`);
  };
  tellNoPackage();
  let wasMain: boolean | undefined;
  const changed = () => {
    tellNoPackage();
    let main = false;
    try { main = o.registry.self().isMain; } catch { main = false; }
    const lost = wasMain === true && !main;
    wasMain = main;
    void (lost ? manager.endAll("this computer is no longer main") : manager.computersChanged())
      .catch((err: unknown) => o.log?.(`mount: following the computers failed: ${err instanceof Error ? err.message : String(err)}`));
  };
  try { wasMain = o.registry.self().isMain; } catch { wasMain = undefined; }
  const off = o.registry.watch(changed);
  return {
    manager,
    stop: async () => { off(); await manager.endAll("the engine stops"); },
  };
}
