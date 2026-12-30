// THE MOUNT MANAGER (lane XC's engine slice 1; protocol `mount.ts`): where another computer's files are a live folder
// in a bot's shell, `<scratch>/home/<Computer>/…`, and when that folder lives.
//
// KEYED BY SCRATCH, NOT BY SESSION. A bot's scratch folder is the bot's (`bots/paths.ts`: `<home>/scratch/<bot>/`), so
// its main session and a side thread running at once share `<scratch>/home/<Computer>`. A mount is therefore one per
// (scratch folder, other computer), holds the set of sessions that use it, and ends when the last of them goes. (The
// coordinator's ruling on misfit 7.) Grants stay per session (the holder checks the session): the request side attaches
// the live grant that covers a path and stamps its session.
//
// TWO LIFETIMES, by how this computer mounts (`MountSupport.scope`):
//   * "session" (macOS's NFS helper, Windows' WinFsp): the engine starts one mount per place and holds it; it is live
//     from the helper's ready to its end, and listed in `LiveMounts` for that whole time, through `ending` until the
//     kernel mount is really gone (so no engine walker meets a dead mount), and removed in that same step.
//   * "command" (Linux: FUSE in the command's own namespace, made by the launcher the runtime runs in front of
//     bubblewrap): nothing is mounted on the host. The point is made and listed (the file tools route a path under it,
//     the engine's walkers stop there: walking it would only meet an empty local folder), and each command mounts
//     in its own namespace. A launcher that exits 125 before its ready byte (`commandFailed`) makes the place
//     unavailable: nothing of the command ran.
//
// "NO LIVE FOLDER HERE" IS A NORMAL STATE, of two kinds:
//   * none on this computer at all (no helper for this OS yet, bubblewrap not where the launcher accepts it:
//     `MountSupport.none`, read before every command): the prompt is keyed on `canMount`, so it never spoke of a live
//     folder and says only `cp` and `mv` carry files; nothing is made or told.
//   * none for one computer (the launcher failed, the helper couldn't start or its mount ended, the point is in the
//     way, below): the bot is told ONCE per session and computer, in a plain line (`notes`), and nothing retries on
//     its own: an unavailable place is tried again only after something changes (the computer comes back, is paired
//     again; `computersChanged`), at the next command.
//
// THE POINT IS IN A FOLDER THE BOT WRITES (its scratch). The engine makes `home` and `home/<Computer>` itself, one
// component at a time with `lstat` and `mkdir`, never through a link: a link, a non-folder, a folder not the person's
// own, a variant spelling (a `Home` the bot made on a disk that folds case), or a folder that already holds the bot's
// own files makes the place unavailable, with the folder to move or empty named. The engine never deletes, empties or
// moves anything there. What the kernel then mounts on is the helper's (lane FS: no link followed at the last
// component, and `verify` below reads back where it landed before the place counts as live).
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readlinkSync, realpathSync } from "node:fs";
import type { Stats } from "node:fs";
import { lstat as lstatAsync, mkdir as mkdirAsync, readdir as readdirAsync, realpath as realpathAsync } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Os } from "@waifucave/moss-protocol";
import { pathKey } from "../fence/fold";
import { blocking, point as passed } from "../loop-watch";
import type { LiveMounts } from "../fence/live-mounts";
import type { MountInvalidators } from "./invalidators";
import { validWalkStop } from "../runtime-sdk/embedded-path-protection";

/** How this computer can have a live folder now, or why it can't. Read at each use (a helper installed later counts). */
/** `tell`: the none is one the bot can pass on (Windows: WinFsp isn't installed), said once per session and computer. */
export type MountSupport = { scope: "session" | "command" } | { none: string; tell?: boolean };

/** A session-scoped mount the engine holds (macOS, Windows). */
export interface MountHandle {
  /** The mount's id (unguessable; it names the mount's source, which `verify` reads back). */
  readonly mountId: string;
  /** Settles once the mount is gone without being asked to end (the helper exited, its link was lost), with why. */
  readonly gone: Promise<string>;
  /** Ends it; settles once the kernel mount is really gone. */
  end(reason: string): Promise<void>;
  /** The helper still runs AND its link is open (condition 13: a session mount counts as live before a command only
   *  with both, and the mount table's check). Absent: not known, so not asked. */
  alive?(): boolean;
  /** Tells the helper to drop everything it kept of the other computer's files (`mount.invalidate`, all). */
  invalidate?(): void;
  /** A command holding a write grant through this mount starts: the helper is told `mount.writable` true while at least
   *  one such command runs; the returned function ends this one's hold (false once none is left). */
  holdWritable?(): () => void;
}

/** Starts a session-scoped mount at `point` (Form B: the listening channel; slice 2). Throws with a plain reason when
 *  it can't be had. */
export interface MountStarter {
  /** The helper mounts BY HANDLE (the security review's condition 1): it opens the scratch folder, `home` and the
   *  point one by one, no link followed at any of them, checks each is the folder `expect` names, and mounts onto the
   *  last handle. A starter that can't say so never gets a session-scoped mount (`MountManager`'s hard guard). */
  readonly byHandle: boolean;
  /** `expect`: the three folders' identities, `<dev>:<ino>,<dev>:<ino>,<dev>:<ino>` (scratch, `home`, the point). */
  start(o: { computer: string; point: string; expect: string; sessions: readonly string[] }): Promise<MountHandle>;
  /** Before a point is made or looked into: a MOSS mount found there (an earlier engine's, whose helper didn't take it
   *  down) is never adopted: it is unmounted first, by the helper's own `--unmount` mode. `expect`: the scratch
   *  folder's and `home`'s identities. True when nothing of ours is there now, or why the point can't be used. */
  clearLeftover?(o: { point: string; expect: string }): Promise<true | string>;
}

/** The file system calls the point is made with (tests fake them). */
export interface PointFs {
  lstat(path: string): { isDirectory(): boolean; isSymbolicLink(): boolean; uid: number };
  mkdir(path: string, mode: number): void;
  readdir(path: string): string[];
  realpath(path: string): string;
  /** `<dev>:<ino>` of the entry itself (never followed), decimal, from a bigint stat (no large inode rounded).
   *  Optional for tests that don't look at it. */
  identity?(path: string): string;
}

/** How long a mount's start waits for its point to answer (`#pointMade`). */
const POINT_ANSWER_MS = 5_000;

const REAL_FS: PointFs = {
  lstat: (p) => lstatSync(p),
  mkdir: (p, mode) => mkdirSync(p, { mode }),
  readdir: (p) => readdirSync(p),
  realpath: (p) => realpathSync.native(p),
  identity: (p) => { const st = lstatSync(p, { bigint: true }); return `${st.dev}:${st.ino}`; },
};

export interface OtherComputer {
  /** As the folder tree names it (`home/<name>/`). */
  name: string;
  online: boolean;
}

export interface MountManagerOptions {
  /** How long to wait before each new try of a session mount the kernel refused (a computer just back: its first
   *  answers can fail for a moment while its link settles). Default 1, 2 and 3 s, about 6 s in all. */
  startRetryMs?: readonly number[];
  os: Os;
  support: () => MountSupport;
  /** Fresh support for commands when the synchronous prompt uses a snapshot. */
  supportLater?: () => Promise<MountSupport>;
  /** The other paired computers (never this one), read at each use. */
  others: () => readonly OtherComputer[];
  live: LiveMounts;
  /** Each live session mount's way to be told to drop what its helper kept (a read rule changed on the other computer). */
  invalidators?: MountInvalidators;
  /** For "session" scope. Without one, a "session" scope has no live folder. */
  starter?: MountStarter;
  /** Whether every caller's profile denies writes to each scratch's `home/` now (`fence/sandbox-settings.ts`'s
   *  `mountHomePatterns`, drawn and checked): required for a session-scoped mount. */
  profileGuard?: () => true | string;
  /** Whether each scratch's `home/` is denied to every command now (`mountHomeDenies` drew it): a refusal there is then
   *  explained once, and a bot's own files left there are told of. Absent: not held. */
  homeHeld?: () => boolean;
  /** Run before each command's preparation, where this computer can have a live folder (the engine's check for a
   *  running older MOSS, which the guard then reads). */
  beforePrepare?: () => Promise<void>;
  /** After a session-scoped start, and before every later command: whether THIS mount is at `point`, read back by the
   *  engine itself (macOS: the point's entry, `f_fstypename` `nfs` and `f_mntfromname` `localhost:/<export path>`
   *  naming the handle's mount id and `f_mntonname` EXACTLY `point` as made (never another recorded path), read from the mount table WITHOUT waiting (`getfsstat` with `MNT_NOWAIT`: a `statfs`
   *  on the point could wait on the server, and the engine never makes a call that reaches a mount); Windows: lane FS's
   *  WinFsp form). False: the mount is ended
   *  and the place is unavailable. (Linux's command-scoped mounts are confirmed per command by the launcher's
   *  `mount.mounted` on the link instead: the engine can't see into the command's namespace.) */
  verify?: (point: string, handle: MountHandle) => boolean;
  fs?: PointFs;
  /** Tests (Linux): runs after `home` is opened and before the point is made in it (a swap of `home` in that window). */
  afterHomeOpened?: () => void;
  /** The person's uid (POSIX), which `home` and the point must be owned by; undefined on Windows. */
  uid?: number;
  log?: (line: string) => void;
}

/** One place's state, for one other computer. */
export type PlaceState =
  | { kind: "starting" }
  | { kind: "live"; point: string }
  | { kind: "ending"; point: string }
  | { kind: "unavailable"; why: string };

interface Entry {
  state: PlaceState;
  /** The in-flight start, shared by the place's sessions. */
  starting?: Promise<void>;
  /** The in-flight end (`#end`): a command that meets the entry ending waits for it, then starts the place again. */
  ending?: Promise<void>;
  handle?: MountHandle;
  /** A change of this computer's (online, pairing) since it became unavailable: tried again at the next command. */
  retry?: boolean;
  /** The three folders' identities as last checked (`MountStarter.start`'s `expect`; a command's launcher's). */
  expect?: string;
  /** Takes the mount off the invalidators' list (its end). */
  unregister?: () => void;
}

interface Place {
  scratch: string;
  sessions: Set<string>;
  computers: Map<string, Entry>;
}

/** The name the tree gives no computer: `home/memory` is a bot's memory. */
const MEMORY = "memory";

/** Why `name` can't be one folder in `home/`, or undefined when it can. */
export function unsafeSegment(name: string, os: Os): string | undefined {
  if (name === "" || name.length > 128) return "its name is empty or too long";
  if (/[\u0000-\u001f\u007f-\u009f/\\]/.test(name)) return "its name has a slash or a control character";
  if (name === "." || name === ".." || name.trim() !== name) return "its name isn't one plain folder name";
  if (name.toLowerCase() === MEMORY) return "home/memory is a bot's memory";
  if (os === "windows" && (/[<>:"|?*]/.test(name) || /[. ]$/.test(name) || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i.test(name))) return "its name isn't a folder name on Windows";
  return undefined;
}

/** The one line for a command or file tool refused at or under the scratch folder's `home/` where it is held (the
 *  coordinator's ruling: said once per session, whether or not another computer is paired). */
export const HOME_HELD_LINE = "`home/` in your scratch folder is where other environments' folders appear; only MOSS makes entries there, so nothing you run can create, change or remove anything directly in it.";

/** Whether a call touched the scratch folder's `home/` itself, outside every live folder the session has (`live`, the
 *  computers' names): a Bash command that names such a place (`home/…` from the scratch folder, or its absolute path),
 *  or a file tool's path there. A path inside a live folder is that computer's (its own refusals say why), never this
 *  line's. The command text only, to word a refusal (never to decide anything). */
export function touchesScratchHome(tool: string, input: unknown, scratch: string, live: readonly string[] = []): boolean {
  const i = (input ?? {}) as { command?: unknown; file_path?: unknown; path?: unknown; notebook_path?: unknown };
  const abs = `${scratch.replace(/\/+$/, "")}/home`;
  // Compared without case: a live folder's name in another case counts as inside it (saying less, never more).
  const liveNames = new Set(live.map((c) => c.toLowerCase()));
  const outsideLive = (after: string) => {
    // `after`: what follows `home` (empty, `/`, or `/<name>…`).
    const name = after.replace(/^\/+/, "").split("/")[0] ?? "";
    return name === "" || !liveNames.has(name.toLowerCase());
  };
  if (tool === "Bash") {
    const c = typeof i.command === "string" ? i.command : "";
    const esc = abs.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const mentions = new RegExp(`(?:${esc}|(?:^|(?<=[\\s"'=;&|(<>]))(?:\\./)?home)(?=/|[\\s"';&|)<>]|$)(/[^\\s"';&|)<>]*)?`, "g");
    for (const m of c.matchAll(mentions)) if (outsideLive(m[1] ?? "")) return true;
    return false;
  }
  return [i.file_path, i.path, i.notebook_path].some((p) => typeof p === "string" && (p === abs || p.startsWith(`${abs}/`)) && outsideLive(p.slice(abs.length)));
}

/** What of a bot's own is left in its scratch folder's `home/` from before it was held: read-only to it now. No tool of a
 *  bot's moves it (every caller's policy denies writes there, the file tools' included); the person can. */
export function leftoversLine(shown: string): string {
  return `Your scratch folder's home/ holds things of yours from before (${shown}). They are read-only to you now: no command of yours and none of your file tools (Write, Edit, NotebookEdit) can change, move or remove them there, and MOSS never does. Read them or copy what you need elsewhere (Read, or cp out of home/), and ask the person to move them out of that folder.`;
}

/** The line a bot is told once when a computer's live folder can't be had (the brief's words). */
export function unavailableLine(computer: string, why: string): string {
  return `The live folder for ${computer} could not be made here (${why}); \`cd home/${computer}/…\` to run a command there, and the copy commands (\`cp\`, \`mv\` between home/<Environment>/ paths) still work.`;
}

/** How soon after a command a live folder that ended by itself is still told as that command's (the kernel writes a
 *  file's last data back as it is closed, and a little after). */
const ENDED_JUST_AFTER_MS = 15_000;

/** The line a bot is told after a command during which a live folder ended by itself. */
export function endedDuringLine(computer: string): string {
  return `The live folder for ${computer} ended during this command: files written through it may be incomplete; check them.`;
}

/** The line a bot is told at its next command when a live folder ended by itself just after its last one. */
export function endedAfterLine(computer: string): string {
  return `The live folder for ${computer} ended just after your last command: files that command wrote through it may be incomplete; check them.`;
}

/** The line a bot is told once when a computer whose live folder it had went offline. */
export function offlineLine(computer: string): string {
  return `${computer} is offline, so home/${computer} is an empty folder here until ${computer} is back; its files come back on their own then.`;
}

/** What a bot session's driver uses (`BotDriverDeps.mounts`). */
export interface SessionMounts {
  /** Whether a live folder can be had on this computer at all (the prompt is keyed on it). */
  canMount(): boolean;
  /** Why none can be had here now, in words the bot can pass on; undefined where one can. */
  whyNone?(): string | undefined;
  /** Before a Bash or PowerShell command of `session` that runs here, or a file tool on a live folder's own path
   *  (`forFileTool`: no command runs, so no "ended during this command" word follows it): its scratch folder's places
   *  made, or waited for while they are being made or ended and then made again (never throws). */
  before(session: string, scratch: string, o?: { forFileTool?: boolean }): Promise<void>;
  /** The lines `session` hasn't been told yet. */
  notes(session: string): string[];
  /** The computers whose live folder `session`'s shell has now. */
  folders(session: string): string[];
  /** Whether each scratch's `home/` is held now (this computer has mount support, so every profile denies it): a
   *  refusal there is explained once (`homeHeldLine`). */
  homeHeld(): boolean;
  /** The session stopped. */
  close(session: string): Promise<void>;
}

export class MountManager implements SessionMounts {
  readonly #o: MountManagerOptions;
  readonly #fs: PointFs;
  /** By the scratch folder's path key. */
  readonly #places = new Map<string, Place>();
  /** The scratch key each session uses. */
  readonly #sessionPlace = new Map<string, string>();
  /** `session\0computer` lines already told. */
  readonly #told = new Set<string>();
  /** Lines for a session not tied to one computer (its own files in `home/`), until `notes` takes them. */
  readonly #pending = new Map<string, string[]>();
  /** The last "none here" reason logged (once per change). */
  #saidNone: string | undefined;
  /** Sessions with a command running here (from `before` to the `notes` after it). */
  readonly #inCommand = new Set<string>();
  /** When each session's last command here ended (its `notes`). */
  readonly #commandEnded = new Map<string, number>();

  constructor(o: MountManagerOptions) {
    this.#o = o;
    this.#fs = o.fs ?? REAL_FS;
  }

  /** How many sessions have a place now (only by-folder sessions ever attach one). */
  sessionCount(): number {
    return this.#sessionPlace.size;
  }

  /** Whether this computer can have a live folder at all (the prompt is keyed on this, never on one computer's state:
   *  a changed prompt reopens the runtime). */
  canMount(): boolean {
    const s = this.#o.support();
    return "scope" in s && (s.scope === "command" || this.#sessionAllowed());
  }

  whyNone(): string | undefined {
    const s = this.#o.support();
    return "none" in s ? s.none : undefined;
  }

  /** THE HARD GUARD (the security review's conditions 1 and 2): a session-scoped mount sits inside the bot's own
   *  writable scratch, and the engine's check and the kernel's mount are separate steps. So one is never had unless the
   *  starter's helper mounts by handle AND every profile denies writes to each scratch's `home/` (`profileGuard`). */
  #sessionAllowed(): boolean {
    return this.#sessionRefusal() === undefined;
  }

  /** Why the hard guard refuses a session-scoped mount now: `none` when no helper can do it at all (said nowhere: the
   *  prompt never spoke of a live folder), or the guard's own reason (said once per computer, as any unavailable one). */
  #sessionRefusal(): undefined | { none: true } | { why: string } {
    if (this.#o.starter === undefined || this.#o.starter.byHandle !== true) return { none: true };
    let g: true | string | undefined;
    try { g = this.#o.profileGuard?.(); } catch { g = undefined; }
    if (g === true) return undefined;
    return { why: typeof g === "string" ? g : "not every sandbox denies writes to the live folders' place yet" };
  }

  /** A session uses `scratch` from now on (its bot's, or its own for a session with no bot). */
  attach(session: string, scratch: string): void {
    const key = pathKey(scratch, this.#o.os);
    const was = this.#sessionPlace.get(session);
    if (was === key) return;
    if (was !== undefined) void this.detach(session);
    let place = this.#places.get(key);
    if (place === undefined) {
      place = { scratch, sessions: new Set(), computers: new Map() };
      this.#places.set(key, place);
    }
    place.sessions.add(session);
    this.#sessionPlace.set(session, key);
  }

  /** The session ended: when it was the last of its scratch folder's, every mount there ends. */
  async detach(session: string): Promise<void> {
    const key = this.#sessionPlace.get(session);
    this.#sessionPlace.delete(session);
    for (const t of [...this.#told]) if (t.startsWith(`${session}\0`)) this.#told.delete(t);
    this.#pending.delete(session);
    this.#inCommand.delete(session);
    this.#commandEnded.delete(session);
    if (key === undefined) return;
    const place = this.#places.get(key);
    if (place === undefined) return;
    place.sessions.delete(session);
    if (place.sessions.size > 0) return;
    this.#places.delete(key);
    await Promise.all([...place.computers.keys()].map((c) => this.#end(place, c, "the session ended")));
  }

  /** Before a command of `session`: every online other computer's place made (and, for "session" scope, mounted).
   *  Returns the live points (for "command" scope, where the command's launcher mounts). Never throws: what can't be
   *  had is unavailable, and told by `notes`. */
  async prepare(session: string): Promise<{ computer: string; point: string; expect?: string }[]> {
    const key = this.#sessionPlace.get(session);
    const place = key === undefined ? undefined : this.#places.get(key);
    if (place === undefined) return [];
    passed("live folders: prepare");
    blocking("live folders: leftovers look", () => this.#leftovers(session, place));
    // What the guard reads that needs a wait of its own (a connect to another engine's socket), freshly.
    const first = this.#o.supportLater ? await this.#o.supportLater() : this.#o.support();
    if ("scope" in first) { try { await this.#o.beforePrepare?.(); } catch { /* the guard says no */ } }
    const support = this.#o.supportLater ? await this.#o.supportLater() : this.#o.support();
    // No live folder on this computer at all (no helper for this OS yet, bubblewrap not where the launcher accepts it):
    // a normal state, and the prompt already says so (`canMount`: only `cp` and `mv` carry files); nothing is made or
    // told, and the next command reads the support again (a helper installed later counts). A live folder had while
    // there was support ends now (the security review: never a mount left without what kept it safe).
    if (!("scope" in support)) {
      if (this.#saidNone !== support.none) { this.#saidNone = support.none; this.#o.log?.(`mount: no live folder on this environment: ${support.none}`); }
      await this.#endLive("this environment can't keep a live folder now");
      // What the person can do something about (install a missing piece): each online computer unavailable with it, said
      // once, and tried again at the next command (`retry`).
      if (support.tell === true) {
        for (const c of this.#o.others()) if (c.online && !place.computers.has(c.name)) place.computers.set(c.name, { state: { kind: "unavailable", why: support.none }, retry: true });
      }
      return [];
    }
    if (support.scope === "session") {
      const refused = this.#sessionRefusal();
      if (refused !== undefined && "none" in refused) {
        await this.#endLive("this environment can't keep a live folder now");
        return [];
      }
      if (refused !== undefined) {
        // The hard guard says no for a reason of its own (the home's path can't be spelt as a pattern, the profiles
        // aren't in place): every live folder ends; each online computer unavailable with it, said once; nothing made,
        // nothing mounted.
        await this.#endLive(refused.why);
        for (const c of this.#o.others()) if (c.online && !place.computers.has(c.name)) place.computers.set(c.name, { state: { kind: "unavailable", why: refused.why }, retry: true }); // tried again once the guard says yes
        return [];
      }
    }
    const others = this.#o.others();
    // Two computers whose names fold to one folder on this disk: neither gets one (which would be whose is a guess).
    const byFold = new Map<string, number>();
    for (const c of others) byFold.set(this.#fold(c.name), (byFold.get(this.#fold(c.name)) ?? 0) + 1);
    await Promise.all(others.map(async (c) => {
      if (!c.online) return;
      const e = place.computers.get(c.name);
      if (e !== undefined && e.state.kind === "live") {
        // Checked again before every command: the bot may have renamed `home` or put a link where a folder was since
        // (a command mounts anew on Linux; on macOS the mount would have moved with its folder, out of `LiveMounts`).
        const livePoint = e.state.point;
        const again = blocking("live folders: moved check", () => this.#moved(place.scratch, c.name, livePoint, e.handle !== undefined ? "session" : "command", e.handle, e.expect));
        if (!("why" in again)) { if (again.expect !== undefined) e.expect = again.expect; return; }
        const moved = again.why;
        await this.#end(place, c.name, moved);
        // The computer is online: its place is made again at the next command (a helper that stopped, a folder put back);
        // one that is still in the way comes out unavailable again, told once.
        place.computers.set(c.name, { state: { kind: "unavailable", why: moved }, retry: true });
        return;
      }
      if (e !== undefined && e.state.kind === "ending") {
        // The place is being ended (the computer's link flapped, its helper stopped): wait for the end, then make it
        // again if the computer is still wanted: never a command with no live folder because it met the end half way.
        await e.ending;
        if (place.computers.get(c.name) !== undefined || !this.#places.has(pathKey(place.scratch, this.#o.os))) return place.computers.get(c.name)?.starting;
        if (!this.#o.others().some((o) => this.#fold(o.name) === this.#fold(c.name) && o.online)) return;
      } else if (e !== undefined) {
        if (e.state.kind === "unavailable" && e.retry) place.computers.delete(c.name);
        else return e.starting;
      }
      const why = unsafeSegment(c.name, this.#o.os) ?? ((byFold.get(this.#fold(c.name)) ?? 0) > 1 ? "another environment's name is the same folder on this disk" : undefined);
      if (why !== undefined) { place.computers.set(c.name, { state: { kind: "unavailable", why } }); return; }
      const entry: Entry = { state: { kind: "starting" } };
      place.computers.set(c.name, entry);
      entry.starting = this.#start(place, c.name, entry, "scope" in support ? support.scope : "command").finally(() => { entry.starting = undefined; });
      await entry.starting;
    }));
    passed("live folders: prepared");
    const out: { computer: string; point: string; expect?: string }[] = [];
    for (const [computer, e] of place.computers) if (e.state.kind === "live") out.push({ computer, point: e.state.point, ...(e.expect === undefined ? {} : { expect: e.expect }) });
    return out;
  }

  async before(session: string, scratch: string, o: { forFileTool?: boolean } = {}): Promise<void> {
    if (o.forFileTool !== true) this.#inCommand.add(session);
    try {
      this.attach(session, scratch);
      await this.prepare(session);
    } catch (err) {
      this.#o.log?.(`mount: preparing ${session}'s live folders failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    // A file tool's call is over once its folder is made (or waited for): no command runs through it, so a mount that ends
    // from here is told as ending just after, never during a command that isn't there.
    if (o.forFileTool === true && !this.#inCommand.has(session)) this.#commandEnded.set(session, Date.now());
  }

  homeHeld(): boolean {
    try { return this.#o.homeHeld?.() === true; } catch { return false; }
  }

  folders(session: string): string[] {
    return [...this.state(session)].filter(([, s]) => s.kind === "live").map(([c]) => c);
  }

  close(session: string): Promise<void> {
    return this.detach(session);
  }

  /** A line for `session`'s bot after its next command (the per-command sandbox's word on a live folder's writes):
   *  said once by `notes`, beside the place's other lines. The caller words it and says it once. */
  tell(session: string, line: string): void {
    const lines = this.#pending.get(session) ?? [];
    if (lines.length < 16) lines.push(line);
    this.#pending.set(session, lines);
  }

  /** A command of `session` holding a write grant through `computer`'s session mount starts: the helper's write lock
   *  opened while it runs (`MountHandle.holdWritable`). Undefined when there is no live session mount of it. */
  holdWritable(session: string, computer: string): (() => void) | undefined {
    const e = this.#placeOf(session)?.computers.get(computer);
    if (e === undefined || e.state.kind !== "live" || e.handle?.holdWritable === undefined) return undefined;
    return e.handle.holdWritable();
  }

  /** "command" scope: a command's launcher for `computer` exited before its ready byte (nothing of the command ran). */
  commandFailed(session: string, computer: string, reason: string): void {
    const place = this.#placeOf(session);
    const e = place?.computers.get(computer);
    if (place === undefined || e === undefined || e.state.kind !== "live") return;
    this.#o.live.remove(e.state.point);
    e.state = { kind: "unavailable", why: reason.trim() === "" ? "the mount launcher could not start" : reason.trim().slice(0, 300) };
  }

  /** The paired computers or their online state changed: a mount of a computer gone or off ends; an unavailable one is
   *  tried again at the next command. */
  async computersChanged(): Promise<void> {
    passed("live folders: environments changed");
    const now = new Map(this.#o.others().map((c) => [c.name, c.online]));
    const ends: Promise<void>[] = [];
    for (const place of this.#places.values()) {
      for (const [computer, e] of place.computers) {
        const online = now.get(computer);
        if (online === undefined || !online) {
          if (e.state.kind === "unavailable") place.computers.delete(computer);
          else {
            // Gone offline while its live folder was had: each session using it told once, at its next command.
            if (online === false) for (const s of place.sessions) { const lines = this.#pending.get(s) ?? []; if (lines.length < 16) lines.push(offlineLine(computer)); this.#pending.set(s, lines); }
            ends.push(this.#end(place, computer, online === undefined ? `${computer} was unpaired` : `${computer} is off`));
          }
        } else if (e.state.kind === "unavailable") e.retry = true;
      }
    }
    await Promise.all(ends);
    passed("live folders: environments changed, ends done");
  }

  /** Every mount ends (this computer stops being main; the engine stops). */
  async endAll(reason: string): Promise<void> {
    await Promise.all([...this.#places.values()].flatMap((p) => [...p.computers.keys()].map((c) => this.#end(p, c, reason))));
  }

  /** The lines `session` hasn't been told yet: one per computer whose live folder can't be had. */
  notes(session: string): string[] {
    const place = this.#placeOf(session);
    if (place === undefined) return [];
    if (this.#inCommand.delete(session)) this.#commandEnded.set(session, Date.now());
    const out: string[] = [...(this.#pending.get(session) ?? [])];
    this.#pending.delete(session);
    for (const [computer, e] of place.computers) {
      if (e.state.kind !== "unavailable") continue;
      const k = `${session}\0${computer}`;
      if (this.#told.has(k)) continue;
      this.#told.add(k);
      this.#o.log?.(`mount: ${computer} unavailable for ${session}: ${e.state.why}`);
      out.push(unavailableLine(computer, e.state.why));
    }
    return out;
  }

  /** Each other computer's state for `session` (tests; the request side). */
  state(session: string): Map<string, PlaceState> {
    const place = this.#placeOf(session);
    return new Map([...(place?.computers ?? new Map<string, Entry>())].map(([c, e]) => [c, e.state]));
  }

  /** The sessions sharing `session`'s scratch folder (its bot's conversation and side threads), earliest first; none
   *  when it isn't attached. A bot's grants and its mounts are per bot: a change rides the narrowest live grant of any. */
  sessionsOf(session: string): string[] {
    return [...(this.#placeOf(session)?.sessions ?? [])];
  }

  /** The sessions using `point`'s place, earliest first (a read is stamped as the first). */
  sessionsAt(point: string): string[] {
    for (const place of this.#places.values()) {
      for (const e of place.computers.values()) {
        if ((e.state.kind === "live" || e.state.kind === "ending") && pathKey(e.state.point, this.#o.os) === pathKey(point, this.#o.os)) return [...place.sessions];
      }
    }
    return [];
  }

  /** Every live folder ends (support went, the guard says no): the denies stay drawn, but a mount is never kept past what
   *  allowed it. Unavailable entries stay as they are (told already). */
  async #endLive(reason: string): Promise<void> {
    const ends: Promise<void>[] = [];
    for (const place of this.#places.values()) {
      for (const [computer, e] of place.computers) if (e.state.kind !== "unavailable") ends.push(this.#end(place, computer, reason));
    }
    await Promise.all(ends);
  }

  /** Once per session, where each scratch's `home/` is held: what of the bot's own is in its `home/` from before (any
   *  entry that is no paired computer's folder), now read-only to it, and the way out. Never moved or removed by MOSS. */
  #leftovers(session: string, place: Place): void {
    const k = `${session}\0\0leftovers`;
    if (this.#told.has(k) || !this.homeHeld()) return;
    this.#told.add(k);
    const home = join(place.scratch, "home");
    let names: string[];
    try {
      if (!this.#fs.lstat(home).isDirectory()) return;
      names = this.#fs.readdir(home);
    } catch { return; }
    const computers = new Set(this.#o.others().map((c) => this.#fold(c.name)));
    const own = names.filter((n) => !computers.has(this.#fold(n))).sort();
    if (own.length === 0) return;
    const shown = own.slice(0, 5).join(", ") + (own.length > 5 ? `, and ${own.length - 5} more` : "");
    const lines = this.#pending.get(session) ?? [];
    lines.push(leftoversLine(shown));
    this.#pending.set(session, lines);
  }

  #placeOf(session: string): Place | undefined {
    const key = this.#sessionPlace.get(session);
    return key === undefined ? undefined : this.#places.get(key);
  }

  #fold(name: string): string {
    return this.#o.os === "linux" ? name : name.toLowerCase();
  }

  async #start(place: Place, computer: string, entry: Entry, scope: "session" | "command"): Promise<void> {
    if (scope === "session" && this.#o.starter?.clearLeftover !== undefined) {
      // The point itself is never looked into before this (a dead mount there could make a call wait on its link):
      // only the folders above it, then any MOSS mount found ON it taken down by the helper's `--unmount`.
      const above = this.#point(place.scratch, computer, "above");
      if ("why" in above) { entry.state = { kind: "unavailable", why: above.why }; return; }
      if (above.expect !== undefined) {
        const cleared = await this.#o.starter.clearLeftover({ point: above.point, expect: above.expect });
        if (cleared !== true) { entry.state = { kind: "unavailable", why: cleared }; return; }
      }
    }
    // Windows: the helper makes the point itself (a junction it creates in `home`, by handle): only the folders above it
    // here. A folder already at the point (the bot's own from before) is judged as anywhere: never mounted over.
    const helperMakes = this.#o.os === "windows" && scope === "session" && !blocking("live folders: plain folder at the point", () => this.#plainAtPoint(place.scratch, computer));
    const made = helperMakes ? this.#point(place.scratch, computer, "above") : await this.#pointMade(place.scratch, computer);
    if ("why" in made) { entry.state = { kind: "unavailable", why: made.why }; return; }
    const point = made.point;
    if (made.expect !== undefined) entry.expect = made.expect;
    if (scope === "command") {
      entry.state = { kind: "live", point };
      this.#o.live.add({ point, computer, session: [...place.sessions][0] ?? "" });
      this.#o.log?.(`mount: ${computer} live at ${point} (per command)`);
      return;
    }
    if (made.expect === undefined) { entry.state = { kind: "unavailable", why: "the live folder's place couldn't be read" }; return; }
    // Listed BEFORE the mount is made (the agent runtime's walk stops name it from here, so no session's walk or hold can meet the mount
    // before it is named), and taken off again on every way the start can fail; a point is listed only for the entry that made it.
    const listed = { point, computer, session: [...place.sessions][0] ?? "" };
    this.#o.live.add(listed);
    const unlist = () => { if ((place.computers.get(computer) ?? entry) === entry) this.#o.live.remove(point); };
    let handle: MountHandle | undefined;
    // A mount the kernel refused because the other computer's first answers failed (it has just come back and its link is
    // still settling, a sleep and a wake) is tried again a few times, a little later each, before the bot is told; a
    // refusal of another kind (no helper, a folder that moved) is told at once.
    const waits = this.#o.startRetryMs ?? [1000, 2000, 3000];
    const firstTry = Date.now();
    for (let attempt = 0; ; attempt++) {
      try {
        handle = await this.#o.starter!.start({ computer, point, expect: made.expect, sessions: [...place.sessions] });
        // Whether the retry ever fires, and what it costs: one line when a mount refused at first then came.
        if (attempt > 0) this.#o.log?.(`mount: ${computer} mounted on try ${attempt + 1}, ${((Date.now() - firstTry) / 1000).toFixed(1)} s after the first`);
        break;
      } catch (err) {
        const msg = err instanceof Error && err.message !== "" ? err.message.slice(0, 300) : "the mount helper could not start";
        const passing = /mount was refused|input\/output error|timed out/i.test(msg);
        const stillWanted = () => place.computers.get(computer) === entry && entry.state.kind === "starting" && this.#places.has(pathKey(place.scratch, this.#o.os))
          && this.#o.others().some((c) => this.#fold(c.name) === this.#fold(computer) && c.online !== false);
        if (passing && attempt < waits.length && stillWanted()) {
          this.#o.log?.(`mount: ${computer} refused (${msg}); trying again in ${waits[attempt]} ms`);
          await new Promise((r) => setTimeout(r, waits[attempt]));
          if (stillWanted()) continue;
        }
        unlist();
        if (place.computers.get(computer) === entry && entry.state.kind === "starting") {
          entry.state = { kind: "unavailable", why: passing ? `${msg}; ${computer} may be just coming back: try again in a moment` : msg };
        }
        return;
      }
    }
    // Detached or ended while it started: the new mount goes at once.
    if (place.computers.get(computer) !== entry || !this.#places.has(pathKey(place.scratch, this.#o.os)) || entry.state.kind !== "starting") {
      await handle.end("ended while it started").catch(() => {});
      unlist();
      return;
    }
    if (this.#o.verify !== undefined && !this.#o.verify(point, handle)) {
      await handle.end("it didn't land at its folder").catch(() => {});
      unlist();
      entry.state = { kind: "unavailable", why: "the mount didn't land at its folder" };
      return;
    }
    entry.handle = handle;
    if (this.#o.invalidators !== undefined && handle.invalidate !== undefined) entry.unregister = this.#o.invalidators.add(computer, () => handle.invalidate!());
    entry.state = { kind: "live", point };
    this.#o.log?.(`mount: ${computer} live at ${point}`);
    void handle.gone.then((why) => {
      entry.unregister?.();
      if (entry.state.kind !== "live" || place.computers.get(computer) !== entry) return;
      this.#o.live.remove(point);
      entry.handle = undefined;
      entry.state = { kind: "unavailable", why: `the live folder ended: ${why}` };
      // Its computer is still online (an offline one is `computersChanged`'s): made again at the next command or file tool.
      entry.retry = true;
      this.#o.log?.(`mount: ${computer} at ${point} ended by itself: ${why}`);
      // A command that wrote through it may have lost what the kernel still held: never a success with no word.
      const now = Date.now();
      for (const s of place.sessions) {
        if (this.#inCommand.has(s)) this.tell(s, endedDuringLine(computer));
        else if (now - (this.#commandEnded.get(s) ?? -Infinity) <= ENDED_JUST_AFTER_MS) this.tell(s, endedAfterLine(computer));
      }
    });
  }

  /** Ends `computer`'s place, and says why in one line, whatever state it was in. A place already ending is waited for. */
  async #end(place: Place, computer: string, reason: string): Promise<void> {
    const e = place.computers.get(computer);
    if (e === undefined) return;
    if (e.state.kind === "ending") {
      this.#o.log?.(`mount: ${computer} is already ending; ${reason} waits for it`);
      await e.ending;
      return;
    }
    if (e.state.kind === "starting") {
      // The start sees the change and ends what it made.
      this.#o.log?.(`mount: ${computer} ended before it was live: ${reason}`);
      e.state = { kind: "unavailable", why: reason };
      place.computers.delete(computer);
      return;
    }
    if (e.state.kind !== "live") {
      this.#o.log?.(`mount: ${computer} (${e.state.kind}) dropped: ${reason}`);
      place.computers.delete(computer);
      return;
    }
    const point = e.state.point;
    const handle = e.handle;
    passed("live folders: end asked");
    blocking("live folders: end, unregister", () => e.unregister?.());
    e.state = { kind: "ending", point };
    e.ending = (async () => {
      let failed = "";
      try {
        if (handle !== undefined) await handle.end(reason);
      } catch (err) {
        failed = `; the helper's end failed: ${err instanceof Error ? err.message : String(err)}`;
      } finally {
        passed("live folders: end, the helper's end returned");
        // Removed in the same step as the mount's end: the engine's walkers never meet a dead mount listed as live, nor
        // a live one unlisted. One line for the end, with its reason (and the helper's error, if it had one).
        blocking("live folders: end, live list changed", () => this.#o.live.remove(point));
        if (place.computers.get(computer) === e) place.computers.delete(computer);
        this.#o.log?.(`mount: ended ${computer} at ${point}: ${reason}${failed}`);
      }
    })();
    await e.ending;
    passed("live folders: end done");
  }

  /** Why a live place's point is no longer where it was made (a part renamed, a link put in), or undefined. A
   *  session-scoped one must still be the mount (`verify`); a command-scoped one is checked as when it was made, minus
   *  emptiness (a command's own namespace may be mounting it right now, which the host doesn't see anyway). */
  #moved(scratch: string, computer: string, point: string, scope: "session" | "command", handle: MountHandle | undefined, expect?: string): { why: string } | { expect?: string } {
    // A session-scoped point IS the mount: the engine never lstats it (a call on a mount root can wait on the link);
    // only the folders above it are looked at, and `verify` reads the mount table without touching the mount.
    const again = this.#point(scratch, computer, scope === "session" ? "above" : "recheck");
    if ("why" in again) return again;
    if (again.point !== point) return { why: `home/${computer} in your scratch folder moved` };
    if (scope === "session") {
      // Condition 13: live only while its helper runs AND its link is open (a helper gone leaves a mount anyone could
      // answer for, once its port is free); otherwise it is ended now, which unmounts it by force.
      if (handle?.alive !== undefined && !handle.alive()) return { why: `the live folder for ${computer} is gone (its helper stopped)` };
      // The same scratch folder and `home` the mount was made in, by identity: a `home` renamed away (taking the live
      // mount with it, while the mount table keeps the old text) and made again is another folder.
      // (macOS hands the helper the point's identity too, after these; Windows' helper makes the point, so these two are all.)
      if (expect !== undefined && again.expect !== undefined && expect !== again.expect && !expect.startsWith(`${again.expect},`)) return { why: `home/ in your scratch folder isn't the one the live folder for ${computer} was made in` };
      if (this.#o.verify !== undefined && handle !== undefined && !this.#o.verify(point, handle)) return { why: `the live folder for ${computer} is no longer at home/${computer} in your scratch folder` };
      return {};
    }
    return again.expect === undefined ? {} : { expect: again.expect };
  }

  /** `<scratch>/home/<computer>` made, or why it can't be. Never through a link, never over the bot's files. `make`:
   *  every part made where missing and checked, the point empty; `recheck`: the same, the point's contents not looked
   *  at; `above`: the point itself never touched (it is a live mount), only the folders above it. */
  /** LINUX, with the real file system: the same walk as `#point`, but every folder is OPENED without following a link (`O_DIRECTORY|O_NOFOLLOW`)
   *  and each next one is looked at and made THROUGH the handle of the one above (`/proc/self/fd/<fd>/<name>`: Node has no `mkdirat`), so a
   *  link put in the way after an open is never followed and nothing is made at a place a bot steered the walk to. The identities are the
   *  opened folders' own (`fstat`), and the point's path is read back from its handle (`/proc/self/fd/<fd>` names the folder opened). */
  #pointByHandle(scratch: string, computer: string, mode: "make" | "recheck" | "above"): { point: string; expect?: string } | { why: string } {
    const fds: number[] = [];
    const open = (path: string): number => { const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW); fds.push(fd); return fd; };
    const ids = (...stats: { dev: bigint; ino: bigint }[]) => stats.map((s) => `${s.dev}:${s.ino}`).join(",");
    try {
      let base: string;
      try {
        const st = lstatSync(scratch);
        if (st.isSymbolicLink() || !st.isDirectory()) return { why: "the scratch folder isn't a plain folder" };
        base = realpathSync.native(scratch);
      } catch { return { why: "the scratch folder isn't there" }; }
      const homeReal = join(base, "home"), pointReal = join(homeReal, computer);
      if (!validWalkStop(pointReal)) return { why: `home/${computer} in your scratch folder has a character in its path (one of * ? [ ] { }) that the sandbox reads as a pattern, so it can't be kept apart from the sandbox's searches; rename the environment, or the folder it sits in, and the live folder comes back` };
      const mine = this.#o.uid;
      /** One folder below a handle: looked at and, if missing, made, through that handle; then opened and read back. */
      const below = (under: number, name: string, shown: string): { fd: number } | { why: string } => {
        const at = `/proc/self/fd/${under}/${name}`;
        let st: ReturnType<typeof lstatSync> | undefined;
        try { st = lstatSync(at); } catch (err) { if ((err as NodeJS.ErrnoException).code !== "ENOENT") return { why: `${shown} can't be read` }; }
        if (st === undefined) {
          try { mkdirSync(at, { mode: 0o700 }); } catch (err) { if ((err as NodeJS.ErrnoException).code !== "EEXIST") return { why: `${shown} couldn't be made` }; }
          try { st = lstatSync(at); } catch { return { why: `${shown} couldn't be made` }; }
        }
        if (st.isSymbolicLink()) return { why: `${shown} is a link; remove it and the live folder comes back` };
        if (!st.isDirectory()) return { why: `${shown} isn't a folder; move it away and the live folder comes back` };
        if (mine !== undefined && st.uid !== mine) return { why: `${shown} isn't the person's own folder` };
        try { return { fd: open(at) }; } catch { return { why: `${shown} can't be read` }; }
      };
      let scratchFd: number;
      try { scratchFd = open(base); } catch { return { why: "the scratch folder isn't there" }; }
      const scratchSt = fstatSync(scratchFd, { bigint: true });
      const homeFd = below(scratchFd, "home", "home/ in your scratch folder");
      if ("why" in homeFd) return homeFd;
      const homeSt = fstatSync(homeFd.fd, { bigint: true });
      if (mode === "above") return { point: pointReal, expect: ids(scratchSt, homeSt) };
      this.#o.afterHomeOpened?.();
      const shown = `home/${computer} in your scratch folder`;
      const pointFd = below(homeFd.fd, computer, shown);
      if ("why" in pointFd) return pointFd;
      const pointSt = fstatSync(pointFd.fd, { bigint: true });
      // The folder opened is where the walk meant it to be (a swap of an upper folder in between leaves it elsewhere): the kernel names it.
      let where = "";
      try { where = readlinkSync(`/proc/self/fd/${pointFd.fd}`); } catch { return { why: `${shown} can't be read` }; }
      if (where !== pointReal) return { why: `${shown} isn't where it was made (the folders above it changed while it was looked at); the live folder comes back at the next command` };
      if (mode === "make") {
        let names: string[];
        try { names = readdirSync(`/proc/self/fd/${pointFd.fd}`); } catch { return { why: `${shown} can't be read` }; }
        if (names.length > 0) return { why: `${shown} holds files of yours from before, read-only to you now (no command or file tool of yours can change, move or remove them there); copy what you need out of it, then ask the person to move or empty that folder, and the live folder comes back. If you didn't put them there, another bot made this scratch folder before MOSS did (only MOSS makes them; one a bot made is in no record and is never mounted into until a person clears it).` };
      }
      return { point: pointReal, expect: ids(scratchSt, homeSt, pointSt) };
    } finally {
      for (const fd of fds) { try { closeSync(fd); } catch { /* already closed */ } }
    }
  }

  /** `#point`'s "make" for a mount's start, with the point itself looked at and made only by ASYNCHRONOUS calls, each
   *  answered within `POINT_ANSWER_MS` in all: a look at the point from the engine's own thread would wait there while
   *  whatever is at it doesn't answer (a mount left from before, a disk that hangs), and every request with it. The
   *  folders above it are `#point`'s "above" (this computer's own, never a mount). What can't be answered in time fails
   *  the start in one plain sentence, and nothing else is tried there. The Linux walk by handle, and a test's own file
   *  system, are `#point`'s as before. */
  async #pointMade(scratch: string, computer: string): Promise<{ point: string; expect?: string } | { why: string }> {
    if (this.#fs !== REAL_FS || (process.platform === "linux" && this.#o.os === "linux")) return this.#point(scratch, computer);
    const above = this.#point(scratch, computer, "above");
    if ("why" in above) return above;
    const point = above.point;
    const shown = `home/${computer} in your scratch folder`;
    const check = async (): Promise<{ point: string; expect?: string } | { why: string }> => {
      let st: Stats | undefined;
      try { st = await lstatAsync(point); } catch (err) { if ((err as NodeJS.ErrnoException).code !== "ENOENT") return { why: `${shown} can't be read` }; }
      if (st === undefined) {
        try { await mkdirAsync(point, { mode: 0o700 }); } catch (err) { if ((err as NodeJS.ErrnoException).code !== "EEXIST") return { why: `${shown} couldn't be made` }; }
        try { st = await lstatAsync(point); } catch { return { why: `${shown} couldn't be made` }; }
      }
      if (st.isSymbolicLink()) return { why: `${shown} is a link; remove it and the live folder comes back` };
      if (!st.isDirectory()) return { why: `${shown} isn't a folder; move it away and the live folder comes back` };
      if (this.#o.uid !== undefined && st.uid !== this.#o.uid) return { why: `${shown} isn't the person's own folder` };
      let real: string;
      try { real = await realpathAsync(point); } catch { return { why: `${shown} can't be read` }; }
      if (real !== point) return { why: `${shown} is spelt differently on disk (${real.slice(dirname(dirname(point)).length + 1)}); rename or move it and the live folder comes back` };
      let names: string[];
      try { names = await readdirAsync(point); } catch { return { why: `${shown} can't be read` }; }
      if (names.length > 0) return { why: `${shown} holds files of yours from before, read-only to you now (no command or file tool of yours can change, move or remove them there); copy what you need out of it, then ask the person to move or empty that folder, and the live folder comes back. If you didn't put them there, another bot made this scratch folder before MOSS did (only MOSS makes them; one a bot made is in no record and is never mounted into until a person clears it).` };
      if (above.expect === undefined) return { point };
      try {
        const id = await lstatAsync(point, { bigint: true });
        return { point, expect: `${above.expect},${id.dev}:${id.ino}` };
      } catch { return { why: `${shown} can't be read` }; }
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<{ why: string }>((done) => { timer = setTimeout(() => done({ why: `${shown} didn't answer in time; the live folder can be tried again in a moment` }), POINT_ANSWER_MS); });
    try { return await Promise.race([check(), late]); } finally { clearTimeout(timer); }
  }

  /** Whether something that isn't a link is at `<scratch>/home/<computer>` (looked at, never followed). */
  #plainAtPoint(scratch: string, computer: string): boolean {
    try { return !this.#fs.lstat(join(scratch, "home", computer)).isSymbolicLink(); } catch { return false; }
  }

  #point(scratch: string, computer: string, mode: "make" | "recheck" | "above" = "make"): { point: string; expect?: string } | { why: string } {
    return blocking(`live folders: point look (${mode})`, () => this.#pointNow(scratch, computer, mode));
  }

  #pointNow(scratch: string, computer: string, mode: "make" | "recheck" | "above"): { point: string; expect?: string } | { why: string } {
    if (this.#fs === REAL_FS && process.platform === "linux" && this.#o.os === "linux") return this.#pointByHandle(scratch, computer, mode);
    const fs = this.#fs;
    let base: string;
    try {
      const st = fs.lstat(scratch);
      if (st.isSymbolicLink() || !st.isDirectory()) return { why: "the scratch folder isn't a plain folder" };
      base = fs.realpath(scratch);
    } catch {
      return { why: "the scratch folder isn't there" };
    }
    const home = join(base, "home");
    const point = join(home, computer);
    // The point is named to the agent runtime as a walk stop while it is live (`HostCodeProtection.walkStops`), and the runtime takes a
    // stop only as a literal, canonical path: one with a pattern character in it can't be named, so nothing is mounted there.
    if (!validWalkStop(point)) return { why: `home/${computer} in your scratch folder has a character in its path (one of * ? [ ] { }) that the sandbox reads as a pattern, so it can't be kept apart from the sandbox's searches; rename the environment, or the folder it sits in, and the live folder comes back` };
    const parts: [string, string, boolean][] = [[home, "home/ in your scratch folder", false]];
    if (mode !== "above") parts.push([point, `home/${computer} in your scratch folder`, mode === "make"]);
    for (const [path, shown, mustBeEmpty] of parts) {
      let st: ReturnType<PointFs["lstat"]> | undefined;
      try { st = fs.lstat(path); } catch (err) { if ((err as NodeJS.ErrnoException).code !== "ENOENT") return { why: `${shown} can't be read` }; }
      if (st === undefined) {
        try { fs.mkdir(path, 0o700); } catch (err) { if ((err as NodeJS.ErrnoException).code !== "EEXIST") return { why: `${shown} couldn't be made` }; }
        try { st = fs.lstat(path); } catch { return { why: `${shown} couldn't be made` }; }
      }
      if (st.isSymbolicLink()) return { why: `${shown} is a link; remove it and the live folder comes back` };
      if (!st.isDirectory()) return { why: `${shown} isn't a folder; move it away and the live folder comes back` };
      if (this.#o.uid !== undefined && st.uid !== this.#o.uid) return { why: `${shown} isn't the person's own folder` };
      // The disk's own spelling must be the one asked for: on a disk that folds case, a `Home` or `studio` the bot
      // made would otherwise stand in for it.
      let real: string;
      try { real = fs.realpath(path); } catch { return { why: `${shown} can't be read` }; }
      if (real !== path) return { why: `${shown} is spelt differently on disk (${real.slice(base.length + 1)}); rename or move it and the live folder comes back` };
      if (mustBeEmpty) {
        let names: string[];
        try { names = fs.readdir(path); } catch { return { why: `${shown} can't be read` }; }
        if (names.length > 0) return { why: `${shown} holds files of yours from before, read-only to you now (no command or file tool of yours can change, move or remove them there); copy what you need out of it, then ask the person to move or empty that folder, and the live folder comes back. If you didn't put them there, another bot made this scratch folder before MOSS did (only MOSS makes them; one a bot made is in no record and is never mounted into until a person clears it).` };
      }
    }
    // The three folders' identities, read right after they were made or checked (the helper and the launcher mount by
    // handle and refuse any folder that isn't one of these: `--expect`).
    // WHAT A dev:ino PROVES: "a folder with that number on that device", not "the very folder made here". ext4 hands a
    // freed inode number straight to the next folder made, so a `home` removed and made again can carry the same numbers
    // (APFS doesn't reuse them). The rest is carried elsewhere (protocol `mount.ts`, THE MOUNT POINT): the helper walks
    // every component with no link followed and checks the owner; on Linux the mount lives in the command's own namespace;
    // every caller's profile denies writes to `<scratch>/home` and its points, so nothing sandboxed can remove and remake
    // them; and `#moved`'s check before each command catches a rename (a renamed folder keeps its number, so whatever
    // stands in its place has another). A same-number folder can only follow a REMOVED one (its number freed): no live
    // mount sits behind it to be redirected, and the mount lands exactly at the path the engine made, onto a plain folder
    // of the person's own, which is all the mount needs. So birth time (statx btime) is not added: it would refuse
    // nothing that matters, and not every Linux file system reports it.
    if (fs.identity === undefined) return { point };
    try {
      // `above`: the scratch folder's and `home`'s only (the point is a live mount, never touched).
      return { point, expect: (mode === "above" ? [base, home] : [base, home, point]).map((p) => fs.identity!(p)).join(",") };
    } catch {
      return { why: `home/${computer} in your scratch folder can't be read` };
    }
  }
}
