import { holderLevel, type SessionActor } from "./session-level";
// The holder: one computer serving its own part of the folder tree from its own disk (spec §9.1; the owner's item 88:
// no OS mounts, the holder's daemon serves the tree over the link, behind the holder's fence).
//
// Everything that reaches a computer's files goes through its `LocalHolder`: its own tree calls, and every other
// computer's `tree.*` call, which the link service (`service.ts`) stamps as a `peer` before it gets here. The rules
// are spike S6's (edits 5 and 6, and the review's S2 and its round 2), ported from `spikes/s6-mounts/server/serve.ts`:
//
// * A path is resolved the way this computer's kernel would resolve it, links included, and checked where it really
//   lands: inside the area it names (the home folder, or the bot's folder) and, for anyone but the user and the core,
//   outside the fence. The folders above the last name are resolved with realpath, which also gives the stored case
//   on macOS and long names on Windows. The last name keeps its own form only for calls that act on a link itself
//   (stat, remove, move); its canonical spelling is still the disk's (a link's listed name; a short 8.3 name that the
//   disk answers to but doesn't list is refused).
// * The fence is asked twice: as is, and with the path and every fenced item folded (`names.ts`, review B1), so a name
//   that doesn't exist yet can't reach a fenced item in another case. Names a disk would read as something else
//   (`NUL`, `a:b`, `a.` on Windows) are refused.
// * Files are opened with `O_NOFOLLOW` on their real path, and what was opened is checked again: its device and inode
//   must be what the real path names after the open, and that path must still land inside the area and outside the
//   fence. A folder swapped for a link mid-call therefore can't lead into the fence. (Bun has no `openat`, so the walk
//   itself can still race a swap between two folders; see the report.)
// * Links that leave the area answer "refused" when read (`readlink`), and are never followed out of it.
// * `noFollow` (a `stat` or a `read` for the user's own file viewers, F-M3's review): no link is followed anywhere on
//   the way, from the area's root down (on Windows no reparse point either), the file is opened without following
//   one, and the opened file's real path, read back from its handle, must be the path walked (`nofollow.ts`).
// * `home/<this computer>/.moss/` is this computer's MOSS home wherever it is on disk (`~/.moss-dev` for the dev
//   profile, `MOSS_HOME`): the tree's one path to it, which the spec's `home/<Computer>/.moss/…` paths name.
// * A bot's memory (the owner's ruling for J-M3): `home/memory/` in a bot's own sessions is that bot's
//   `<MOSS home>/bots/<bot>/memory/` here, on every computer that runs the core (lane H keeps the copies in sync,
//   so a write lands here even while another computer is off). Every bot reaches every bot's memory, read and write:
//   the owner's ruling of November 9 (and its amendment) opens the MOSS home to bots through the tree (read
//   everything; write any bot's memory and scratch, and their own routines and outputs; secrets, `run/` and writes to
//   permission, trust, settings and plugin files stay blocked). The fence's `homeAllows` (lane C) decides all of a
//   bot's reach; the tree adds no deny of its own for a bot. Coding sessions, agents, plugins and another computer
//   don't reach a bot's memory; the user and the core do.
// * A peer's write, remove or move is judged at the stricter of this computer's level and the call's (review N2;
//   `judge.ts`, R1): at `ask-risky` this computer's reviewer passes what isn't risky, and where the level asks, only the
//   user's signed answer bound to exactly that call lets it through; the refusal carries this computer's card for the
//   calling computer to show. Reads, lists, glob and grep are fenced but never asked about.
import { replaceUnchanged, writing } from "../files-pieced/revision";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { constants as FS, promises as fsp, realpathSync, type Dirent, type Stats } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve as resolvePath, sep } from "node:path";
import {
  canonicalJson, pluginIdFromSegment, pluginIdToSegment, TREE_TRANSFER, TREE_WALK_INLINE_MAX, TREE_WALK_INLINE_TOTAL, TREE_WALK_MAX,
  type Caller, type FileStat, type Level, type Os, type SignedCardAnswer, type TreePatchChange, type TreeWalkEntry, type TreeWas, type TurnOrigin,
} from "@waifucave/moss-protocol";
import { strictestLevel, type AnswerDevices, type AnswerLedger, type CallCardRenderer } from "../contracts/approval-broker";
import { pathWithin } from "../fence/fold";
import type { Clock } from "../contracts/clock";
import { ContractError, isContractError, type Unsubscribe } from "../contracts/common";
import { fenceContextFor, fencedOutText, judge as fenceJudge, nonAsciiAlias, windowsAlias, type Fence, type FencedPath, type FenceOp, type FenceVerdict } from "../contracts/fence";
import { isInside } from "../contracts/common";
import { peerFilesDir } from "../bots/paths";
import { splitTreePath, treeCallBinding, type TreeChange, type TreeData, type TreeReviewer } from "../contracts/tree";
import { atOps, type AtOps } from "./at";
import { checkSegment, foldName, foldPath, hostOs, mayBeShortName } from "./names";
import { holdersText, type FileHolder } from "./holders-of";
import { InUse, whileHeld, type HeldIo } from "../files-pieced/held";
import { isTransientRenameError } from "../platform/rename-retry";
import { fdRealPath, isReparsePoint } from "./nofollow";
import { FolderWatches, type TreeWatchEvent } from "./watch";
import { MountGrants } from "./mount-grants";
import { PatchJournal, type PatchedFile, type PatchJournalOptions } from "./patch-journal";
import { patchFits } from "./patch-words";
import { judgePeer, reviewerFor, SIGNED_ANSWER_MAX_AGE_MS } from "./judge";
import { judgeOpenPeer, peerOpenLevel } from "./peer-open";
import type { OpensOn } from "../fence/open-level";
import { isHereJudge, type HereJudge } from "./here-judge";
import { peerReadRefusal, peerWriteRefusal, type PeerFloorOptions } from "../fence/peer-floor";
import { personReadDeniedMoving, personReadDenied, type PersonReadRules, type RuleIdentMemo } from "../fence/person-reads";
import { mountTrace, mountTraceOn } from "../mount/trace";
import { botFolders } from "../fence/layout";
import { blocking } from "../loop-watch";

/** How long a peer's allowed fence verdict for one file is reused by its next writes or reads to that same file (ms, from
 *  the verdict the fence itself gave), and the most such verdicts kept. */
const VERDICT_REUSE_MS = 1000;
const VERDICT_REUSE_MAX = 256;

/** A fence verdict kept for a run of writes or reads (`#keptVerdict`): the opened file's identity it was given for, when
 *  the fence gave it, and the settings it was given under. */
interface KeptVerdict { id: string; at: number; settings: string }

/** How long a peer's read keeps its file open for the next piece of a large read (ms after its last use; the same bound
 *  as a live folder's attributes, `MOUNT_CACHE.attrTtlMs`), and the most files kept open for one computer. */
const KEEP_OPEN_MS = 1000;
const KEEP_OPEN_MAX = 64;

/** A file a `read` opened and left open for the next piece (`#takeKept`, `#putKept`): the real path it was opened at and
 *  its identity (`dev:ino`, from the opened handle). Only the walk and the open are reused, never a decision. */
interface KeptOpen {
  key: string;
  device: string;
  fh: fsp.FileHandle;
  real: string;
  root: string;
  id: string;
  gen: number;
  timer?: ReturnType<typeof setTimeout>;
}

/** Measured only: the classes of a call that found no kept verdict to reuse (`#missWhy`). */
const MISS_CLASSES = ["missFirst", "missExpired", "missSettings", "missAt", "missElse", "missFence", "missFull"] as const;
/** Measured only: for a miss a holder call's clear caused, which call and which caller kind (and `Self`: the same device
 *  and session as the missed key), each a 0-or-1 phase as the classes are. */
const MISS_BY_OPS = ["write", "create", "setattr", "mkdir", "remove", "move", "symlink"] as const;
const MISS_BY_KINDS = ["user", "core", "session", "peer", "plugin"] as const;
const MISS_BY = [...MISS_BY_OPS.map((o) => `missBy_${o}`), ...MISS_BY_KINDS.map((k) => `missBy_${k}`), "missBySelf"] as const;

/** What `#openChecked` saw of the file it opened: its real path and its identity (`dev:ino`, read from the handle). */
interface Opened { real?: string; id?: string }

/** How many entries of a listing, walk, glob or grep are judged together, the fence's set worked out once for them. */
const CHECK_CHUNK = 128;

/** The most entries one `walk` call looks at, shown or not (the page ends there, with a cookie). */
const TREE_WALK_VISIT_MAX = 50_000;

/** Who a call is for, and what a peer's change carries (review N2). */
export interface HolderCall {
  as: Caller;
  actor?: SessionActor | undefined;
  /** A peer's change only: the calling computer's level for it. */
  level?: Level;
  /** A peer's change only: the user's signed answer bound to this call. */
  answer?: SignedCardAnswer;
  /** Who asked for it, in whose words, for the reviewer alone (`ViaPeer.asked`). */
  asked?: string;
  /** In-process only, never from the link: the change is part of a call already judged (an MCP call's files), so it
   *  isn't judged again. The fence still applies. */
  approved?: boolean;
  /** In-process only, never sent: what started the caller's turn, for the card askUser raises on this computer when
   *  another computer's holder needs the user's answer. */
  origin?: TurnOrigin;
  /** In-process only, never sent: the call's signal; aborted, the card askUser raised for it is withdrawn. */
  signal?: AbortSignal;
  /** In-process only, never sent: run after the user's answer to such a card, before the call goes again (`withAnswer`). */
  afterAnswer?: () => Promise<void>;
  /** In-process only, never sent: told when the card for this call goes up and comes down on this computer (`tree/judge.ts` `CardNotice`). */
  cardNotice?: (n: { state: "up" | "down"; computer: string }) => void;
  /** In-process only, never from the link: the transfer is only asked about yet (`tree.judge`: does it need the person's answer?); the same call
   *  follows to be carried out, and what the reviewer passed is not put to it again (`#reviewed`). */
  ahead?: boolean;
  /** In-process only, never sent: this computer's own bot check for a session's call (`here-judge.ts`). A session's call
   *  without one is refused at every operation (lane XC's C). */
  here?: HereJudge;
  /** A mount's request (`mount.ts`): the write grant it rides (`tree.grant`), from the link's `grant` param. */
  grant?: string;
  /** In-process only, never sent: a mount's request (`mount.ts`), which a kernel waits on: it never raises a card and
   *  never waits for an answer; a refusal an answer would lift comes back as it is (the helper answers EACCES). */
  noCard?: boolean;
}

/** The most one read returns, and the most one write carries: bigger files move in parts (`offset`, `length`). */
export const TREE_IO_MAX = 16 * 1024 * 1024;
/** Grep skips files larger than this, and files whose first 8 KiB hold a NUL (binary). */
const GREP_FILE_MAX = 8 * 1024 * 1024;
/** The most entries a glob or grep walks before it stops and says `truncated`. */
const WALK_MAX = 200_000;

/** What a holder does: the folder tree's operations, on tree paths in its own part of the tree. A `LocalHolder` does
 *  them on this disk; a `RemoteHolder` asks another computer's over the link. */
export interface Holder {
  /** `noFollow`: no link on the way is followed, anywhere (a link at any part is refused). */
  stat(path: string, call: HolderCall & { noFollow?: boolean }): Promise<FileStat | null>;
  /** `noFollow`: as `stat`, and the opened file must be the path walked; one call, so nothing comes between. */
  read(path: string, call: HolderCall & { encoding?: "utf8" | "base64"; offset?: number; length?: number; noFollow?: boolean }): Promise<TreeData>;
  /** `was`: what the caller saw there; a file that is something else right at the write is left as it is (`conflict`). */
  write(path: string, data: TreeData, call: HolderCall & { executable?: boolean; was?: TreeWas }): Promise<void>;
  /** Tree 1.2, for a mount: bytes at an offset of an existing file (past the end: zeros in the gap), durable when it
   *  returns; the file's stat after. */
  writeAt(path: string, offset: number, data: TreeData, call: HolderCall): Promise<FileStat>;
  /** Tree 1.2: an empty file in an existing folder; `exclusive`: `conflict` when the name is taken (O_EXCL). */
  create(path: string, call: HolderCall & { exclusive: boolean; executable?: boolean }): Promise<FileStat>;
  /** Tree 1.2, a mount's bulk read: a folder's subtree to `depth`, depth first in name order, paged by an opaque
   *  `cookie`; with `inlineMax` small files' data. Each entry passes the read judge a single call would. */
  walk(path: string, call: HolderCall & { depth?: number; cookie?: string; limit?: number; inlineMax?: number }): Promise<{ entries: TreeWalkEntry[]; cookie?: string }>;
  /** Tree 1.2: a file's size (truncate or extend with zeros), times (ms) and executable bit; a folder's times only. */
  setattr(path: string, call: HolderCall & { size?: number; mtime?: number; atime?: number; executable?: boolean }): Promise<FileStat>;
  /** `exact` (tree 1.2): only this folder, its parent existing; `conflict` when the name is taken. */
  mkdir(path: string, call: HolderCall & { exact?: boolean }): Promise<void>;
  list(path: string, call: HolderCall): Promise<FileStat[]>;
  /** `kind` (tree 1.2, a mount's unlink or rmdir): only that kind is removed (`invalid` with errno ENOTDIR or EISDIR). */
  remove(path: string, call: HolderCall & { recursive?: boolean; kind?: "file" | "dir" }): Promise<void>;
  /** Tree 1.5: several files changed together, all or none, each still what `was` says; judged once. `already`: they all stood there as asked. A
   *  holder without it takes its files one by one. */
  patch?(changes: readonly TreePatchChange[], call: HolderCall): Promise<{ already: boolean }>;
  /** Both paths on this holder. `replace` (tree 1.2): an existing `to` of the same kind is replaced (a folder only when
   *  empty), as POSIX rename does; without it an existing `to` is a `conflict`. */
  move(from: string, to: string, call: HolderCall & { replace?: boolean }): Promise<void>;
  readlink(path: string, call: HolderCall): Promise<string>;
  symlink(path: string, target: string, call: HolderCall): Promise<void>;
  glob(pattern: string, call: HolderCall & { cwd: string; limit?: number }): Promise<{ paths: string[]; truncated: boolean }>;
  grep(pattern: string, call: HolderCall & { cwd: string; glob?: string; ignoreCase?: boolean; limit?: number }): Promise<{ matches: { path: string; line: number; text: string }[]; truncated: boolean }>;
  /** Change events under a folder, for a code session's Files panel. */
  watch(path: string, call: HolderCall, fn: (e: TreeWatchEvent) => void): Promise<Unsubscribe>;
}

export interface LocalHolderOptions {
  clock: Pick<Clock, "now">;
  /** This computer's name in the tree, and its old names, read at each call (a rename takes effect at once). */
  name: () => string;
  aliases?: () => readonly string[];
  /** The home folder: `home/<name>/` is it. */
  home: string;
  /** Where the bots this computer runs keep their folders (`<MOSS home>/bots`). */
  botsRoot?: string;
  /** Whether this computer runs `bot` (its `bots/<bot>/` lives here). */
  runsBot?: (bot: string) => boolean;
  os?: Os;
  /** This computer's fence. Calls for the user and the core never ask it. */
  fence?: Pick<Fence, "check" | "fencedSet" | "contextFor"> & Partial<Pick<Fence, "oneFencedSet" | "watch">>;
  /** The MOSS home, where a fenced caller may make no name that isn't ASCII (B-M1's contract review): a name the
   *  disk folds where no fold here does can't reach a fenced item. */
  mossHome?: string;
  /** Test seam: the system whose levels open it (`fence/open-level.ts`). Default: `os`. */
  opensOn?: () => OpensOn;
  /** This computer's level, which a peer's change is judged at. */
  level?: (actor?: SessionActor) => Level | undefined;
  /** The secret a file's `id` is keyed by (`FileStat.id`, tree 1.2), from this computer's secret store so an id is
   *  stable across restarts; undefined while the store is locked, and then no id is given (a mount needs one and
   *  isn't served). Absent: a key of this process's own (tests; ids stable while it runs). */
  fileIdKey?: Uint8Array | (() => Promise<Uint8Array | undefined>);
  /** The write roots a bot's own shell has here at `level` with no card (`levelShellRoots`, as `peerFolderFor` has them for a command): at accept edits
   *  another computer's file write is let through by the level only inside them; anywhere else it needs the user's signed answer. Absent: no such rule. */
  peerEditRoots?: (level: Level) => readonly string[];
  /** What checks a peer's signed answer: the paired devices, this computer's ledger of used card ids, and its own
   *  card for a call. Without them no signed answer counts. */
  answers?: { devices: AnswerDevices; ledger: AnswerLedger; render: CallCardRenderer };
  /** This computer's folder watches (one set per computer). */
  watches?: FolderWatches;
  /** This computer's reviewer for a peer's change at `ask-risky` (R1; lane C's): B-M1's `TreeReviewer`. */
  reviewer?: TreeReviewer;
  /** The real path of an open file from its handle (`nofollow.ts`); tests fake it. */
  fdRealPath?: (fd: number, path: string) => string | null;
  /** Tests only: called after each part a `noFollow` walk looks at, to swap something mid-walk. */
  afterLstat?: (real: string) => void | Promise<void>;
  /** Told of every change in a bot's memory here, once it is on disk: lane H's sync, which copies it to the other
   *  computers that run the core, now or when they are back. `rel` is the changed entry's path in the memory folder,
   *  with `/` between names (`""` for the folder itself). */
  memoryChanged?: (bot: string, rel: string) => void;
  /** The read rules the person wrote on THIS computer (`fence/person-reads.ts`), read at each call. They protect this
   *  computer's files from every caller but the user and the core: a local bot, a bot on another computer, a copy's
   *  source, a search's hits. Absent: none (a test). */
  personReads?: () => PersonReadRules | undefined;
  /** Tests only: the waits (ms) between tries of a Windows rename that replaces a file another program has open. */
  renameWaits?: readonly number[];
  /** Tests only: who holds a file open (`holders-of.ts`, Windows' Restart Manager), asked when such a rename is refused. */
  holdersOf?: (file: string) => FileHolder[] | null;
  /** A measurement's sink (the speed question; a test's): where each `writeAt`'s and `read`'s time went, phase by
   *  phase. Absent, the phases are measured only under the mount trace seam (`MOSS_TEST_MOUNT_TRACE=1` in a test
   *  build), which logs them as one line each; otherwise not at all. */
  phases?: (p: HolderPhases) => void;
  /** Tests can supply the disk's answer to an explicit file sync. */
  syncFile?: (file: fsp.FileHandle) => Promise<void>;
  /** Tests only: called before each file a patch changes, with its tree path and how many it has changed. */
  patchStep?: (path: string, done: number) => void | Promise<void>;
  /** Tests only: the record a patch keeps (`patch-journal.ts`). */
  patchJournal?: PatchJournalOptions;
  /** Tests only: how long a peer's read leaves its file open after its last use (ms); default `KEEP_OPEN_MS`. */
  keepOpenMs?: number;
}

/** Where one holder call's time went (ms), phase by phase in the order they ran; sizes and times only, never a path. */
export interface HolderPhases {
  op: "writeAt" | "read";
  /** The bytes written, or read and answered. */
  bytes: number;
  totalMs: number;
  phases: readonly (readonly [name: string, ms: number])[];
  /** The most other measured calls (`writeAt`s and `read`s) this holder ran at any moment beside this one: each phase is
   *  a wall-clock lap, so a lap that awaits the disk also holds what those calls ran on the one thread meanwhile. */
  beside: number;
}

/** A call's phases as they end, one after another (`lap`), or beside another (`since`). */
class Laps {
  readonly #t0 = performance.now();
  #last = this.#t0;
  readonly phases: [string, number][] = [];
  beside = 0;
  lap(name: string): void {
    const t = performance.now();
    this.phases.push([name, t - this.#last]);
    this.#last = t;
  }
  since(name: string, from: number): void {
    this.phases.push([name, performance.now() - from]);
  }
  /** A part of a phase (`oOpen` in `open`, `fSet` in `fence`…), timed from `from`; returns now, the next part's start.
   *  The phase itself is still lapped whole: a part's time is inside its phase's, not beside it. */
  part(name: string, from: number): number {
    const t = performance.now();
    this.phases.push([name, t - from]);
    return t;
  }
  done(op: HolderPhases["op"], bytes: number): HolderPhases {
    return { op, bytes, totalMs: performance.now() - this.#t0, phases: this.phases, beside: this.beside };
  }
}

/** The tree's name for a bot's memory, beside the computers in `home/` (the owner's ruling for J-M3); also the folder's
 *  name in the bot's own folder. No computer can be called this. */
export const MEMORY_FOLDER = "memory";

/** The bot whose memory a caller reaches as `home/memory`: a bot's own session (or its side thread). Coding sessions,
 *  agents (ACP or delegated), plugins, peers, the user and the core have none. */
export function memoryBotOf(as: Caller): string | undefined {
  return as.kind === "session" && as.bot !== undefined && (as.sessionKind === "bot" || as.sessionKind === "side-thread") ? as.bot : undefined;
}

/** The name in `home/<this computer>/` that is this computer's MOSS home, wherever it is on disk. */
export const MOSS_HOME_NAME = ".moss";

interface Located {
  area: "home" | "bot" | "moss" | "memory" | "disk";
  /** The area's real root. */
  root: string;
  segments: string[];
  /** The tree path as given, without a trailing slash. */
  treePath: string;
}

interface Resolved {
  /** Where the call acts: the canonical path of the last name, or, when the call follows links, the real target. */
  real: string;
  /** The area's real root. */
  root: string;
  exists: boolean;
  /** lstat of `real` when it exists. */
  st?: Stats;
}

const NO_DEVICES: AnswerDevices = { get: () => undefined, verifyAnswer: async () => false };
const NEVER: AnswerLedger = { claim: () => false };

/** A file that stayed open elsewhere for the whole wait, as the tree says it of the path `shown`; any other error as it is. */
function inUseError(e: unknown, shown: string): unknown {
  if (!(e instanceof InUse)) return e;
  const { errno } = e;
  // This engine itself (a read of the file still running here): there is no other program for the person to close.
  if (e.own) return new ContractError("refused", `${shown} is still being read by MOSS in this environment, so it can't be replaced yet; try again in a moment`, { errno });
  if (e.programs.length === 0) return new ContractError("refused", `${shown} is open in another program in this environment, so it can't be replaced now; close it there and try again`, { errno });
  return new ContractError("refused", `${shown} is open in another program in this environment (${holdersText(e.programs)}), so it can't be replaced now; close it there and try again`, { errno });
}

/** A Node error as the contract's typed failure. */
export function diskError(err: unknown, what: string): ContractError {
  if (err instanceof ContractError) return err;
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  switch (code) {
    case "ENOENT": return new ContractError("not_found", `${what} doesn't exist`);
    case "EEXIST": return new ContractError("conflict", `${what} already exists`, { errno: "EEXIST" });
    // The errno travels in the detail for a mount, which answers the kernel with it (`mountErrnoOf`).
    case "ENOTEMPTY": return new ContractError("invalid", `${what} isn't empty`, { errno: "ENOTEMPTY" });
    case "ENOTDIR": return new ContractError("invalid", `a part of ${what} isn't a folder`, { errno: "ENOTDIR" });
    case "EISDIR": return new ContractError("invalid", `${what} is a folder`, { errno: "EISDIR" });
    case "ELOOP": return new ContractError("refused", `${what} goes through a link that can't be followed`);
    case "EACCES": case "EPERM": case "EROFS": return new ContractError("refused", `this environment refused ${what}`);
    case "ENAMETOOLONG": return new ContractError("invalid", `${what} is too long a path`);
    default: return new ContractError("failed", `${what}: ${code ?? (err as Error)?.message ?? "failed"}`);
  }
}

/** A path's real path, when it exists (`exact`); otherwise its nearest existing folder's real path with the rest
 *  joined on, which is what it will be once made. */
function realOrNearest(path: string): { real: string; exact: boolean } {
  return blocking("tree holder: real path", () => realOrNearestNow(path));
}

function realOrNearestNow(path: string): { real: string; exact: boolean } {
  const rest: string[] = [];
  for (let p = path; ; ) {
    try {
      return { real: join(realpathSync.native(p), ...rest.reverse()), exact: rest.length === 0 };
    } catch {
      const up = dirname(p);
      if (up === p) return { real: path, exact: false };
      rest.push(basename(p));
      p = up;
    }
  }
}

/** The refusal of a change made from a text the file no longer has. */
export function changedSinceRead(path: string): ContractError {
  return new ContractError("conflict", `${path} changed since it was read; read it again and redo the edit`);
}

/** Whether an open file is what `was` says was there. */
async function isStill(fh: fsp.FileHandle, was: TreeWas): Promise<boolean> {
  const st = await fh.stat();
  if ((was.size !== undefined && st.size !== was.size) || (was.modifiedAt !== undefined && Math.max(0, Math.floor(st.mtimeMs)) !== was.modifiedAt)) return false;
  if (was.sha256 === undefined) return true;
  // (What was read to be edited came in one read: nothing larger can be it.)
  if (st.size > TREE_IO_MAX) return false;
  const bytes = Buffer.alloc(st.size);
  for (let at = 0; at < bytes.length;) {
    const { bytesRead } = await fh.read(bytes, at, bytes.length - at, at);
    if (bytesRead === 0) return false;
    at += bytesRead;
  }
  return createHash("sha256").update(bytes).digest("hex") === was.sha256;
}

/** A refusal by the person's read rules, which the fence's own verdict has no kind for (`#fenced` says it in words). */
type PersonRuleVerdict = { allowed: false; path: string; reason: "person-read-rule" };

/** How long a place the reviewer or the person let a session read stays open to it. */
const READ_PASS_MS = 5 * 60_000;

/** One file of a patch being made (`patch`): what it was asked as, where it is, and its text before and after. */
interface PatchPart { path: string; r: Resolved; was: string | null; now: string | null; /** The file it is moved from, whose mode it keeps. */ movedFrom?: string }

export class LocalHolder implements Holder {
  readonly os: Os;
  readonly #o: LocalHolderOptions;
  #mossHomeReal: string | undefined;
  #botsRootReal: string | undefined;
  readonly #answers: { devices: AnswerDevices; ledger: AnswerLedger; render: CallCardRenderer };
  readonly watches: FolderWatches;
  /** The mounts' write grants given here (`tree.grant`), in memory only. */
  readonly mountGrants: MountGrants;
  #fileIdKey: Uint8Array | undefined;
  readonly #fileIdKeyFrom: (() => Promise<Uint8Array | undefined>) | undefined;
  #fileIdKeyTried = 0;
  #fileIdKeyAsk: Promise<Uint8Array | undefined> | undefined;

  constructor(opts: LocalHolderOptions) {
    this.#o = opts;
    if (typeof opts.fileIdKey === "function") this.#fileIdKeyFrom = opts.fileIdKey;
    else this.#fileIdKey = opts.fileIdKey ?? randomBytes(32);
    this.os = opts.os ?? hostOs();
    this.#answers = opts.answers ?? { devices: NO_DEVICES, ledger: NEVER, render: () => undefined };
    this.watches = opts.watches ?? new FolderWatches();
    this.mountGrants = new MountGrants({ os: this.os, now: () => this.#o.clock.now() });
    // A change the fence tells of (its development folders, the plugin registry's records, a bot's workshop) ends every
    // kept verdict at once.
    // Not stopped: one holder lives as long as its engine and its fence.
    opts.fence?.watch?.(() => { this.#fenceGen++; this.#keptEnded("fence"); this.#verdicts.clear(); this.closeKept(); });
  }

  /** The files left open for the next piece of a read (`#putKept`), by key; the oldest first. */
  readonly #opens = new Map<string, KeptOpen>();
  /** Counts every kept file's end (a change, a closing): an open in use when it moves on is closed, not kept. */
  #keepGen = 0;
  /** Reads (not `noFollow`) of a peer that opened a file, and those that reused a kept one; for a test and the trace. */
  readonly readOpens = { opened: 0, reused: 0 };

  /** Closes the files kept open: `device`'s, or every one. A name changed, a link down, the fence's change signal, the
   *  engine's stop. */
  closeKept(device?: string): void {
    if (device === undefined) this.#keepGen++;
    for (const [k, e] of this.#opens) {
      if (device !== undefined && e.device !== device) continue;
      this.#opens.delete(k);
      this.#endKept(e);
    }
  }

  #endKept(e: KeptOpen): void {
    if (e.timer !== undefined) clearTimeout(e.timer);
    void e.fh.close().catch(() => {});
  }

  /** The key a read's open is kept under: the asking computer and session, the grant and the path as asked; undefined for
   *  a caller whose reads are never kept (anyone but a peer) and for a read that doesn't follow links. */
  #keepKey(path: string, call: HolderCall & { noFollow?: boolean }): string | undefined {
    const as = call.as;
    // Never on Windows: a held handle refuses a rename over its file (EPERM), which is how an editor saves.
    if (this.os === "windows" || call.noFollow || as.kind !== "peer" || typeof as.device !== "string" || typeof as.sessionId !== "string") return undefined;
    return JSON.stringify([as.device, as.sessionId, call.grant ?? null, path]);
  }

  /** The kept open for `key`, taken out of the map (one read at a time uses a file) when the path still names the file
   *  that was opened (the same `dev:ino` as the handle's, the handle keeping that number from being given to another
   *  file); else it is closed and the read opens as always. */
  async #takeKept(key: string, call: HolderCall): Promise<KeptOpen | undefined> {
    const e = this.#opens.get(key);
    if (e === undefined) return undefined;
    this.#opens.delete(key);
    if (e.timer !== undefined) clearTimeout(e.timer);
    try {
      const now = await fsp.lstat(e.real, { bigint: true });
      if (now.isFile() && !(now.nlink > 1n && call.as.kind !== "user" && call.as.kind !== "core") && `${now.dev}:${now.ino}` === e.id) return e;
    } catch { /* gone: opened again below */ }
    void e.fh.close().catch(() => {});
    return undefined;
  }

  /** Leaves a read's file open for the next piece, unless a change ended the kept files while it was in use; false: the
   *  caller closes it. At most `KEEP_OPEN_MAX` for one computer: its oldest is closed first. */
  #putKept(e: KeptOpen): boolean {
    if (e.gen !== this.#keepGen || this.#opens.has(e.key)) return false;
    let mine = 0;
    for (const o of this.#opens.values()) if (o.device === e.device) mine++;
    if (mine >= KEEP_OPEN_MAX) {
      for (const [k, o] of this.#opens) {
        if (o.device !== e.device) continue;
        this.#opens.delete(k);
        this.#endKept(o);
        break;
      }
    }
    e.timer = setTimeout(() => {
      if (this.#opens.get(e.key) === e) { this.#opens.delete(e.key); this.#endKept(e); }
    }, this.#o.keepOpenMs ?? KEEP_OPEN_MS);
    e.timer.unref?.();
    this.#opens.set(e.key, e);
    return true;
  }

  /** The fence verdicts kept for runs of writes and reads (`#keptVerdict`), by `#reuseKey`. */
  readonly #verdicts = new Map<string, KeptVerdict>();
  #fenceGen = 0;
  /** Measured only (the mount trace seam or a test's `phases`): for a key whose kept verdict was ended by a clear, what
   *  ended it (`#keptEnded`), so the next call's miss says why; never read to decide anything. */
  readonly #endedBy = new Map<string, { why: string; paths?: readonly string[]; by?: { op: string; kind: string; device?: unknown; session?: unknown } }>();

  /** The transfers this computer's reviewer passed when they were asked about ahead (`HolderCall.ahead`), each by its whole call, and when. */
  readonly #passedAhead = new Map<string, number>();

  /** This computer's name in the tree. */
  /** The home folder `home/<name>/` is. */
  get home(): string {
    return this.#o.home;
  }

  get name(): string {
    return this.#o.name();
  }

  /** A folder's real path, for a command run there: it must exist, be a folder, and pass the fence for a listing. */
  async realFolder(path: string, call: HolderCall): Promise<string> {
    this.#caller(call, path);
    const r = await this.#resolve(path, call, { follow: true });
    this.#fenced({ op: "list", path: r.real }, call);
    await this.#sessionRead(call, [r.real]);
    if (!r.exists) throw new ContractError("not_found", `${path} doesn't exist`);
    if (!r.st?.isDirectory()) throw new ContractError("invalid", `${path} isn't a folder`);
    return r.real;
  }

  async watch(path: string, call: HolderCall, fn: (e: TreeWatchEvent) => void): Promise<Unsubscribe> {
    this.#caller(call, path);
    const r = await this.#resolve(path, call, { follow: true });
    // A project's folder, never a whole home or a bot's whole folder (review minor 2): a recursive watch of those
    // costs the disk everything.
    if (r.real === r.root) throw new ContractError("invalid", `${path} is a whole area of the tree; watch a folder in it`);
    const real = await this.realFolder(path, call);
    const watcher = call.as.kind === "peer" ? `peer:${call.as.device}` : "local";
    return this.watches.subscribe(real, this.#treePath(path), (child) => this.#mayRead(child, call), fn, watcher);
  }

  /** An entry's real path for the direct path (`transfer.ts`): resolved, inside its area and through the fence for
   *  `op`, as a write, a read or a delete would be. */
  async realEntry(path: string, call: HolderCall, op: "read" | "write" | "delete"): Promise<{ real: string; root: string; exists: boolean; dir: boolean }> {
    this.#caller(call, path);
    const r = await this.#resolve(path, call, { follow: false, create: op === "write" });
    if (r.real === r.root && op !== "read") throw new ContractError("invalid", `${path} is a whole area of the tree`);
    this.#fenced({ op, path: r.real }, call);
    // A session's: a read as its Read; a write is a transfer's destination, judged entry by entry as it lands; a delete
    // (the source of a move on this disk) never.
    if (op === "read") await this.#sessionRead(call, [r.real]);
    else await this.#sessionChange(call, op, [r.real]);
    return { real: r.real, root: r.root, exists: r.exists, dir: r.st?.isDirectory() ?? false };
  }

  /** Makes the folders above an entry `realEntry` gave for a write, safely (inside its area, never through a link). */
  async makeParents(entry: { real: string; root: string }, path: string): Promise<void> {
    await this.#mkdirs(entry.root, dirname(entry.real), path);
  }

  /** The level `call` is taken at here when that level has no sandbox (`peer-open.ts`): its paths then meet no folder that is closed to other environments. */
  openLevel(call: HolderCall | undefined): Level | undefined {
    return call === undefined ? undefined : peerOpenLevel(call.as, this.#o.level?.(call.actor), call.level, this.#o.opensOn?.() ?? this.os, call.actor);
  }

  /** The folders a peer's path is judged against here. */
  get peerFloor(): PeerFloorOptions { return { userHome: this.#o.home, mossHome: this.#o.mossHome ?? join(this.#o.home, MOSS_HOME_NAME), os: this.os }; }

  /** What a session was let read here where the level judges risk, by device, session and place: a file read in pieces is looked at once. */
  readonly #readPassed = new Map<string, number>();

  /** Whether a read of `real` for `call` is looked at first: a place that keeps keys or is closed to other environments, where the level judges risk. */
  #readIsJudged(call: HolderCall, real: string): boolean {
    const level = this.openLevel(call), fence = this.#o.fence;
    if (level === undefined || level === "automatic") return false;
    return peerReadRefusal(real, this.peerFloor) !== undefined || fence?.check({ op: "read", path: real }, fence.contextFor?.(call.as) ?? fenceContextFor(call.as)).allowed === false;
  }

  /** A read, a listing or a search of a place that keeps keys (or is closed to other environments otherwise), where the level here has no sandbox but judges
   *  risk: this environment's reviewer reads it first, as it would a command that does the same, and what it doesn't pass needs the person's answer. An
   *  ordinary place, and any place at fully automatic, goes on at once. Refused as before, with nobody asked: what the person's read rules keep, another
   *  bot's memory, and what is read through the tree by nobody. */
  async #judgeRead(call: HolderCall, change: { method: string; params: unknown }, real: string): Promise<void> {
    const level = this.openLevel(call);
    if (level === undefined || !this.#readIsJudged(call, real)) return;
    if (this.#readDenied(real) !== undefined || this.#personRefusal(real, false, call) !== undefined || !this.#memoryOk(real, call.as, false)) return;
    const as = call.as as Extract<Caller, { kind: "peer" }>, key = JSON.stringify([as.device, as.sessionId, real]), now = this.#o.clock.now();
    for (const [k, at] of this.#readPassed) if (now - at > READ_PASS_MS) this.#readPassed.delete(k);
    if (this.#readPassed.has(key)) return;
    await judgeOpenPeer(level, false, {
      computer: this.#o.name(), ...change, as: call.as, now, answers: this.#answers, ...(call.answer ? { answer: call.answer } : {}),
      ...(this.#o.reviewer ? { reviewer: (c: { computer: string; as: Caller }) => reviewerFor(this.#o.reviewer!, call)({ ...change, computer: c.computer, as: c.as, open: {} } as unknown as Parameters<TreeReviewer>[0]) } : {}),
    });
    this.#readPassed.set(key, this.#o.clock.now());
  }

  /** Throws unless `call` may write the real path `real` here (an entry a transfer is about to land): the same
   *  refusals a write of that path through the tree meets (`#fenced`: the memory rule, the peer floor, the fence). */
  mayLand(real: string, call: HolderCall): void {
    this.#caller(call);
    this.#fenced({ op: "write", path: real }, call);
  }

  /** The plain sentence for why a person's read rule here rules out `real` for `call`, or undefined. The user and the core
   *  are never held to it (the rules are the person's own, for what acts for them). Never throws: a reader that does
   *  refuses the read (a rule that can't be read is not "none" on a path the engine can't classify). */
  personDenied(real: string, call: HolderCall): string | undefined {
    const kind = call.as.kind;
    if (kind === "user" || kind === "core") return undefined;
    return this.#personRefusal(real, false, call);
  }

  /** One request's memo of the rules' own files' identities: keyed by the request's call object, so a search over many files
   *  looks at a rule's file once. */
  #identsOf(call: HolderCall): RuleIdentMemo {
    let m = this.#idents.get(call);
    if (m === undefined) this.#idents.set(call, (m = new Map()));
    return m;
  }
  readonly #idents = new WeakMap<HolderCall, RuleIdentMemo>();

  /** `moving`: the path is the source of a move or rename, which carries a ruled-out file inside a folder to a new name too. */
  #personRefusal(real: string, moving = false, call?: HolderCall): string | undefined {
    let rule: string | undefined;
    try {
      rule = (moving ? personReadDeniedMoving : personReadDenied)(real, this.#o.personReads?.(), { userHome: this.#o.home, os: this.os, ...(call === undefined ? {} : { idents: this.#identsOf(call) }) });
    } catch {
      return `${real} can't be read here: this environment's read rules could not be checked`;
    }
    return rule === undefined ? undefined : `${real} is ruled out by a read rule the person set on ${this.#o.name()} (${rule}), which holds for every bot in every environment. Don't look for another way to it: if it matters, tell the person it was refused by their rule.`;
  }

  /** Whether `call` may see (and so take) a real path here: the fence's read-denied items are hidden. */
  visible(real: string, call: HolderCall): boolean {
    this.#caller(call);
    return this.#mayRead(real, call);
  }

  /** Whether `call` may change a real path here (a move's source, entry by entry). */
  changeable(real: string, call: HolderCall): boolean {
    this.#caller(call);
    if (call.as.kind === "user" || call.as.kind === "core") return this.#readDenied(real) === undefined;
    return this.#memoryOk(real, call.as, true) && this.#check({ op: "delete", path: real }, call.as, call).allowed;
  }

  /** Judges a whole operation once, with one binding (the direct path's move or copy; review S1). */
  async judge(call: HolderCall, change: TreeChange, effect: "edit" | "delete" | "move", treePaths: readonly string[] = [], create = true): Promise<void> {
    // `treePaths`: the paths of THIS computer the operation changes, resolved here to their real paths for the accept-edits rule (`peerEditRoots`).
    const reals: string[] = [];
    // A mount's grant judges the change alone (as before): no real paths are asked of the disk for it. The source end of a move is only looked up, never made.
    if (call.as.kind === "peer" && call.grant === undefined && (this.#o.peerEditRoots !== undefined || this.openLevel(call) !== undefined)) {
      for (const p of treePaths) reals.push((await this.#resolve(p, call, create ? { follow: false, create: true } : { follow: false })).real);
    }
    await this.#judge(call, change, effect, reals.length > 0 ? reals : undefined);
  }

  /** The real path a tree path names here, without touching the disk (for bookkeeping and `Tree.resolve`). `as`: who
   *  asks, for `home/memory/` (that bot's memory). */
  realPathOf(path: string, as?: Caller): string {
    const loc = this.#locate(path, as);
    return loc.segments.length === 0 ? loc.root : join(loc.root, ...loc.segments);
  }

  async stat(path: string, call: HolderCall & { noFollow?: boolean }): Promise<FileStat | null> {
    this.#caller(call, path);
    if (call.noFollow) {
      const w = await this.#walkNoFollow(path, call, "stat");
      await this.#sessionRead(call, [w.real]);
      return w.st ? this.#statOf(this.#treePath(path), w.real, w.st) : null;
    }
    // Measured only under the mount trace seam (the speed question: a live folder's read asks a stat beside each read),
    // one line per stat; never counted beside the measured reads and writes, and never given to the `phases` sink.
    const laps = mountTraceOn ? new Laps() : undefined;
    const s0 = laps === undefined ? 0 : performance.now();
    const r = await this.#resolve(path, call, { follow: false });
    laps?.lap("resolve");
    this.#fenced({ op: "stat", path: r.real }, call);
    laps?.lap("fence");
    await this.#sessionRead(call, [r.real]);
    laps?.lap("session");
    if (!r.exists || !r.st) return null;
    const out = await this.#statOf(this.#treePath(path), r.real, r.st);
    if (laps !== undefined) {
      laps.lap("statOf");
      mountTrace(`holder stat phases: 0 bytes in ${(performance.now() - s0).toFixed(1)} ms: ${laps.phases.map(([n, ms]) => `${n} ${ms.toFixed(2)}`).join(", ")} ms`);
    }
    return out;
  }

  async read(path: string, call: HolderCall & { encoding?: "utf8" | "base64"; offset?: number; length?: number; noFollow?: boolean }): Promise<TreeData> {
    const laps = this.#laps();
    try {
      return await this.#read(path, call, laps);
    } finally {
      if (laps !== undefined) this.#lapsEnd(laps);
    }
  }

  async #read(path: string, call: HolderCall & { encoding?: "utf8" | "base64"; offset?: number; length?: number; noFollow?: boolean }, laps: Laps | undefined): Promise<TreeData> {
    this.#caller(call, path);
    let fh: fsp.FileHandle;
    // A peer's read leaves its file open for the next piece of a large read (`#takeKept`); see `KEEP_OPEN_MS`.
    const keepKey = this.#keepKey(path, call);
    const gen = this.#keepGen;
    const seen: Opened = {};
    let keepRoot: string | undefined;
    let reused = false;
    if (call.noFollow) {
      if (this.openLevel(call) !== undefined) await this.#judgeRead(call, { method: "tree.read", params: { path } }, (await this.#walkNoFollow(path, call, "stat")).real);
      if (call.as.kind === "session") await this.#sessionRead(call, [(await this.#walkNoFollow(path, call, "stat")).real]);
      fh = await this.#openNoFollow(path, call);
      laps?.lap("walkAndOpen");
    } else {
      const k = keepKey === undefined ? undefined : await this.#takeKept(keepKey, call);
      if (k !== undefined) {
        // The walk and the open are skipped; the fence (the person's read rules, the level) and the session's check run
        // as for any read, on the real path the file was opened at.
        fh = k.fh;
        reused = true;
        keepRoot = k.root;
        try {
          const r: Resolved = { real: k.real, root: k.root, exists: true };
          await this.#judgeRead(call, { method: "tree.read", params: { path } }, r.real);
          const v = this.#fenceOrKept("read", r, call, laps, path);
          laps?.lap("fence");
          await this.#sessionRead(call, [r.real]);
          laps?.lap("session");
          seen.real = k.real;
          seen.id = k.id;
          await this.#confirmVerdict(v, "read", r, call, seen, fh);
          laps?.lap("open");
        } catch (e) {
          await fh.close().catch(() => {});
          throw e;
        }
      } else {
        const r = await this.#resolve(path, call, { follow: true });
        laps?.lap("resolve");
        await this.#judgeRead(call, { method: "tree.read", params: { path } }, r.real);
        const v = this.#fenceOrKept("read", r, call, laps, path);
        laps?.lap("fence");
        await this.#sessionRead(call, [r.real]);
        laps?.lap("session");
        if (!r.exists) throw new ContractError("not_found", `${path} doesn't exist`);
        // A read is never judged (no card): only a session's own check may have awaited between.
        keepRoot = r.root;
        fh = await this.#openChecked(r, FS.O_RDONLY, call, "read", path, laps, call.as.kind !== "session" ? r.real : undefined, seen);
        await this.#confirmVerdict(v, "read", r, call, seen, fh);
        laps?.lap("open");
      }
      if (keepKey !== undefined) {
        this.readOpens[reused ? "reused" : "opened"]++;
        laps?.phases.push(["reused", reused ? 1 : 0]);
        if (mountTraceOn) mountTrace(`split holderReadOpens: reused ${reused ? 1 : 0}`);
      }
    }
    let got = 0;
    let answered = false;
    try {
      const st = await fh.stat();
      laps?.lap("stat");
      if (st.isDirectory()) throw new ContractError("invalid", `${path} is a folder`);
      if (!st.isFile()) throw new ContractError("invalid", `${path} isn't a file`);
      const offset = call.offset ?? 0;
      const want = Math.min(call.length ?? st.size - offset, Math.max(0, st.size - offset));
      if (want > TREE_IO_MAX) throw new ContractError("invalid", `${path} is ${st.size} bytes; read it in parts of at most ${TREE_IO_MAX}`);
      const buf = new Uint8Array(Math.max(0, want));
      while (got < buf.length) {
        const { bytesRead } = await fh.read(buf, got, buf.length - got, offset + got);
        if (bytesRead === 0) break;
        got += bytesRead;
      }
      laps?.lap("read");
      const bytes = buf.subarray(0, got);
      if (call.encoding === "base64") {
        const out: TreeData = { encoding: "base64", data: Buffer.from(bytes).toString("base64") };
        laps?.lap("encode");
        answered = true;
        return out;
      }
      // Text, checked here before decoding (lane XC's work rows): a NUL byte means it isn't text. Otherwise it is decoded
      // as the runtime's own Read decodes a file (Node's utf8: a byte that isn't UTF-8 becomes U+FFFD, a BOM is kept), and
      // a caller that writes the text back (Edit) or promises text (a plugin's readText) reads bytes and checks them
      // strictly itself (`strictText`).
      if (bytes.includes(0)) throw notText(path, st.size);
      const out: TreeData = { encoding: "utf8", text: new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes) };
      laps?.lap("encode");
      answered = true;
      return out;
    } finally {
      // Left open for the next piece when it was a whole, answered read of a regular file by a peer.
      const keep = answered && keepKey !== undefined && keepRoot !== undefined && seen.real !== undefined && seen.id !== undefined
        && this.#putKept({ key: keepKey, device: (call.as as { device: string }).device, fh, real: seen.real, root: keepRoot, id: seen.id, gen });
      if (!keep) await fh.close();
      if (laps !== undefined && answered) {
        laps.lap("close");
        this.#phasesOf(laps.done("read", got));
      }
    }
  }

  async write(path: string, data: TreeData, call: HolderCall & { executable?: boolean; was?: TreeWas }): Promise<void> {
    this.#caller(call, path);
    this.#namesChanged("write", call, [path]);
    const bytes = data.encoding === "utf8" ? new TextEncoder().encode(data.text) : Buffer.from(data.data, "base64");
    if (bytes.length > TREE_IO_MAX) throw new ContractError("invalid", `${path}: a write carries at most ${TREE_IO_MAX} bytes`);
    const r = await this.#resolve(path, call, { follow: true, create: true });
    this.#fenced({ op: "write", path: r.real }, call);
    await this.#sessionChange(call, "write", [r.real]);
    if (!call.approved) await this.#judge(call, treeCallBinding("tree.write", { path, data }), "edit", [r.real]);
    if (r.st?.isDirectory()) throw new ContractError("invalid", `${path} is a folder`);
    const was = call.was;
    // (No folder and no empty file is made for a file that is gone.)
    if (was !== undefined && was.absent !== true && (await fsp.lstat(r.real).catch(() => undefined)) === undefined) throw changedSinceRead(path);
    await this.#mkdirs(r.root, dirname(r.real), path);
    const end = writing(r.real);
    try {
      // Truncated only once the open file is checked (a hard link to a fenced item is refused untouched).
      const flags = was === undefined ? FS.O_WRONLY | FS.O_CREAT : was.absent === true ? FS.O_WRONLY | FS.O_CREAT | FS.O_EXCL : was.sha256 === undefined ? FS.O_WRONLY : FS.O_RDWR;
      const fh = await this.#openChecked(r, flags, call, "write", path, undefined, undefined, undefined, true).catch((e: unknown) => {
        throw was !== undefined && isContractError(e, was.absent === true ? "conflict" : "not_found") ? changedSinceRead(path) : e;
      });
      try {
        // On the open file, after every wait (a reviewer, a person's card): nothing comes between this look and the write.
        if (was !== undefined && was.absent !== true && !(await isStill(fh, was))) throw changedSinceRead(path);
        await fh.truncate(0);
        let off = 0;
        while (off < bytes.length) off += (await fh.write(bytes, off, bytes.length - off)).bytesWritten;
        // On the holder's disk before the call answers (S6 review S5: a write that returned wasn't always there).
        await fh.datasync();
        // A file keeps its mode unless the call says whether it is executable: then x follows each r bit.
        if (this.os !== "windows" && call.executable !== undefined) {
          const mode = (await fh.stat()).mode & 0o7777;
          const next = call.executable ? mode | ((mode & 0o444) >> 2) | 0o100 : mode & ~0o111;
          if (next !== mode) await fh.chmod(next);
        }
      } finally {
        await fh.close();
      }
    } finally { end(); }
    this.changedAt(r.real);
  }

  /** While a patch an engine that stopped left half done is put back (`patch-journal.ts`), from this engine's start: the service lets no call in before. */
  settling: Promise<void> | undefined;
  settlePatches(log: (line: string) => void): void {
    this.settling = this.#patches().recover(log).catch(() => {}).then(() => { this.settling = undefined; });
  }

  #journal: PatchJournal | undefined;
  #patches(): PatchJournal {
    return this.#journal ??= new PatchJournal(join(this.#o.mossHome ?? join(this.#o.home, MOSS_HOME_NAME), "run", "tree-patches"), this.#o.patchJournal);
  }

  /** Several files changed together (tree 1.5): nothing is written until every one of them has passed what its own write or removal here would, is
   *  what the caller read, and the whole was judged once; then all of it is written, or what was there is put back. */
  async patch(changes: readonly TreePatchChange[], call: HolderCall): Promise<{ already: boolean }> {
    this.#caller(call, ...changes.flatMap((c) => [c.path, ...(c.from === undefined ? [] : [c.from.path])]));
    if (call.grant !== undefined) throw new ContractError("invalid", "a patch rides no write grant");
    patchFits(changes);
    const files: PatchPart[] = [];
    // What is written first, what goes after it: a removal is one step of the disk's own.
    for (const c of changes) if (c.now !== null) files.push({ ...await this.#patchPart(c.path, c.was, c.now, call), ...(c.from === undefined ? {} : { movedFrom: c.from.path }) });
    for (const c of changes) {
      if (c.now === null) files.push(await this.#patchPart(c.path, c.was, null, call));
      if (c.from !== undefined) files.push(await this.#patchPart(c.from.path, c.from.was, null, call));
    }
    const places = new Map<string, string>();
    for (const f of files) {
      const key = this.os === "linux" ? f.r.real : foldPath(f.r.real, this.os), other = places.get(key);
      if (other !== undefined) throw new ContractError("invalid", `${f.path} is named twice in this patch${other === f.path ? "" : ` (${other} is the same file)`}`);
      places.set(key, f.path);
    }
    // A place that keeps keys is looked into only once the whole is let through, as its own read would be.
    const open = files.filter((f) => !this.#readIsJudged(call, f.r.real));
    const standing = await this.#patchStands(open, call);
    if (standing === "already" && open.length === files.length) return { already: true };
    if (!call.approved) await this.#judge(call, treeCallBinding("tree.patch", { changes }), files.some((f) => f.now === null) ? "delete" : "edit", files.map((f) => f.r.real));
    const ends: (() => void)[] = [];
    try {
      for (const f of files) {
        try { ends.push(writing(f.r.real, true)); } catch { throw new ContractError("conflict", `${f.path} is being written by something else now; try again in a moment`); }
      }
      if ((await this.#patchStands(files, call)) === "already") return { already: true };
      await this.#patchWrite(files, call);
      return { already: false };
    } finally {
      for (const end of ends) end();
      this.#namesChanged("patch", call, files.map((f) => f.path));
      for (const f of files) this.changedAt(f.r.real);
    }
  }

  /** One file of a patch, let through as its own read, and its own write or removal, is; a refusal names it. */
  async #patchPart(path: string, was: string | null, now: string | null, call: HolderCall): Promise<PatchPart> {
    try {
      const r = await this.#resolve(path, call, { follow: false, ...(now === null ? {} : { create: true }) });
      if (r.real === r.root) throw new ContractError("invalid", "it is a whole area of the tree");
      this.#fenced({ op: "read", path: r.real }, call);
      this.#fenced({ op: now === null ? "delete" : "write", path: r.real }, call);
      await this.#sessionRead(call, [r.real]);
      await this.#sessionChange(call, now === null ? "delete" : "write", [r.real]);
      return { path, r, was, now };
    } catch (e) {
      throw e instanceof ContractError && !e.message.includes(path) ? new ContractError(e.code, `${path}: ${e.message}`, e.detail as Record<string, unknown> | undefined) : e;
    }
  }

  /** Whether files are what the caller read (`ready`), or all of them what the patch makes of them (`already`); neither is refused, naming one. */
  async #patchStands(files: readonly PatchPart[], call: HolderCall): Promise<"ready" | "already"> {
    let changed: string | undefined, already = true;
    for (const f of files) {
      const have = await this.#patchText(f, call);
      const is = (text: string | null) => (text === null ? have === null : have !== null && have !== undefined && have.equals(Buffer.from(text, "utf8")));
      if (!is(f.now)) already = false;
      if (!is(f.was)) changed ??= f.path;
    }
    if (already && files.length > 0) return "already";
    if (changed !== undefined) throw changedSinceRead(changed);
    return "ready";
  }

  /** A file's bytes now: null when there is none, undefined when it is larger than either of its texts. */
  async #patchText(f: PatchPart, call: HolderCall, fh?: fsp.FileHandle): Promise<Buffer | null | undefined> {
    const st = await fsp.lstat(f.r.real).catch((e: unknown) => { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw diskError(e, f.path); });
    if (st === null) return null;
    if (st.isSymbolicLink()) throw new ContractError("refused", `${f.path} is a link; a patch changes no file through one`);
    if (st.isDirectory()) throw new ContractError("invalid", `${f.path} is a folder`);
    if (!st.isFile()) throw new ContractError("invalid", `${f.path} isn't a file`);
    if (st.size > Math.max(Buffer.byteLength(f.was ?? "", "utf8"), Buffer.byteLength(f.now ?? "", "utf8"))) return undefined;
    const from = fh ?? await this.#openChecked(f.r, FS.O_RDONLY, call, "read", f.path);
    try {
      const out = Buffer.alloc(st.size);
      for (let at = 0; at < out.length;) {
        const { bytesRead } = await from.read(out, at, out.length - at, at);
        if (bytesRead === 0) return undefined; // shorter meanwhile
        at += bytesRead;
      }
      return (await from.stat()).size === out.length ? out : undefined;
    } finally {
      if (fh === undefined) await from.close();
    }
  }

  /** All of a patch's files, in place, as `write` and `remove` do; what fails puts back what was there. */
  async #patchWrite(files: readonly PatchPart[], call: HolderCall): Promise<void> {
    const kept: PatchedFile[] = [], folders: string[] = [];
    for (const f of files) {
      const st = f.was === null ? undefined : await fsp.lstat(f.r.real).catch(() => undefined);
      kept.push({ real: f.r.real, was: f.was, now: f.now, ...(st === undefined ? {} : { mode: st.mode & 0o7777 }) });
      const missing: string[] = [];
      if (f.now !== null) for (let d = dirname(f.r.real); d !== f.r.root && this.#inside(d, f.r.root) && !folders.includes(d) && (await fsp.lstat(d).catch(() => undefined)) === undefined; d = dirname(d)) missing.push(d);
      folders.push(...missing.reverse());
    }
    let journal: Awaited<ReturnType<PatchJournal["begin"]>>;
    try { journal = await this.#patches().begin(kept, folders); } catch (e) { throw diskError(e, "what the files hold now, kept until all of the patch is written,"); }
    try {
      for (const [i, f] of files.entries()) {
        await this.#o.patchStep?.(f.path, i);
        if (f.now === null) {
          if (!(await this.#patchText(f, call))?.equals(Buffer.from(f.was!, "utf8"))) throw changedSinceRead(f.path);
          await journal.begins(i);
          const at = this.#at();
          if (at) at.remove(f.r.root, this.#rel(f.r.root, f.r.real), { dir: false, recursive: false }, f.path);
          else await fsp.unlink(f.r.real).catch((e: unknown) => { throw diskError(e, f.path); });
          await journal.wrote(i);
          continue;
        }
        await this.#mkdirs(f.r.root, dirname(f.r.real), f.path);
        if (f.was === null) await journal.begins(i);
        const fh = await this.#openChecked(f.r, f.was === null ? FS.O_WRONLY | FS.O_CREAT | FS.O_EXCL : FS.O_RDWR, call, "write", f.path, undefined, undefined, undefined, true).catch(async (e: unknown) => {
          // A file that is there now is somebody else's, whatever it holds.
          if (f.was === null && isContractError(e, "conflict")) { await journal.leaves(i); throw changedSinceRead(f.path); }
          throw f.was !== null && isContractError(e, "not_found") ? changedSinceRead(f.path) : e;
        });
        try {
          if (f.was !== null) {
            if (!(await this.#patchText(f, call, fh))?.equals(Buffer.from(f.was, "utf8"))) throw changedSinceRead(f.path);
            await journal.begins(i);
            await fh.truncate(0);
          }
          await fh.writeFile(Buffer.from(f.now, "utf8"));
          const mode = f.was !== null || f.movedFrom === undefined ? undefined : kept[files.findIndex((o) => o.now === null && o.path === f.movedFrom)]?.mode;
          if (mode !== undefined && this.os !== "windows") await fh.chmod(mode);
          // (With its times: the record knows the file by them.)
          await fh.sync();
        } finally {
          await fh.close();
        }
        await journal.wrote(i);
      }
    } catch (e) {
      const why = diskError(e, "a file of the patch"), left = await journal.undo();
      const named = [...left.failed, ...left.theirs].map((real) => files.find((f) => f.r.real === real)?.path ?? real);
      if (named.length === 0) throw why;
      throw new ContractError(why.code, `${why.message}. The other files are as they were, but not ${named.join(", ")}: ${left.failed.length > 0 ? "what was there couldn't be written back, and is when MOSS next starts there" : "something else has changed it since"}`, { ...(why.detail as Record<string, unknown> | undefined), left: named });
    }
    await journal.done();
  }

  async writeAt(path: string, offset: number, data: TreeData, call: HolderCall): Promise<FileStat> {
    const laps = this.#laps();
    try {
      return await this.#writeAt(path, offset, data, call, laps);
    } finally {
      if (laps !== undefined) this.#lapsEnd(laps);
    }
  }

  async #writeAt(path: string, offset: number, data: TreeData, call: HolderCall, laps: Laps | undefined): Promise<FileStat> {
    this.#caller(call, path);
    const bytes = data.encoding === "utf8" ? new TextEncoder().encode(data.text) : Buffer.from(data.data, "base64");
    laps?.lap("decode");
    if (bytes.length > TREE_IO_MAX) throw new ContractError("invalid", `${path}: a write carries at most ${TREE_IO_MAX} bytes`);
    if (!Number.isSafeInteger(offset) || offset < 0) throw new ContractError("invalid", `${path}: not an offset`);
    const r = await this.#resolve(path, call, { follow: true });
    laps?.lap("resolve");
    const v = this.#fenceOrKept("write", r, call, laps, path);
    laps?.lap("fence");
    await this.#sessionChange(call, "write", [r.real]);
    laps?.lap("session");
    if (!call.approved) await this.#judge(call, treeCallBinding("tree.writeAt", { path, offset, data }), "edit", [r.real]);
    laps?.lap("judge");
    if (!r.exists) throw new ContractError("not_found", `${path} doesn't exist`);
    if (r.st?.isDirectory()) throw new ContractError("invalid", `${path} is a folder`, { errno: "EISDIR" });
    const end = writing(r.real);
    try {
      const seen: Opened = {};
      const fh = await this.#openChecked(r, FS.O_WRONLY, call, "write", path, laps, v.kept !== undefined || this.#fencedJustNow(call) ? r.real : undefined, seen);
      await this.#confirmVerdict(v, "write", r, call, seen, fh);
      laps?.lap("open");
      // Measured, the file's stat (below) still runs beside the close as it always does: each is timed from its own start.
      let stated: Promise<boolean> | undefined;
      try {
        let off = 0;
        while (off < bytes.length) off += (await fh.write(bytes, off, bytes.length - off, offset + off)).bytesWritten;
        laps?.lap("write");
        try {
          // A mount's explicit flush uses the existing durable writeAt with no bytes.
          // Sync metadata too, on the very handle just checked, without writing or truncating.
          if (bytes.length === 0) await (this.#o.syncFile ? this.#o.syncFile(fh) : fh.sync());
          else await fh.datasync();
        } catch (e) {
          if ((e as NodeJS.ErrnoException)?.code === "ENOSPC") throw new ContractError("failed", "No space left on the device.", { errno: "ENOSPC" });
          throw diskError(e, path);
        }
        laps?.lap(bytes.length === 0 ? "sync" : "datasync");
        const st = await fh.stat();
        laps?.lap("stat");
        if (bytes.length > 0) this.changedAt(r.real);
        laps?.lap("changedAt");
        const out = this.#statOf(this.#treePath(path), r.real, st);
        if (laps !== undefined) {
          const from = performance.now();
          stated = out.then(() => { laps.since("statOf", from); return true; }, () => false);
        }
        return out;
      } finally {
        const from = performance.now();
        await fh.close();
        if (laps !== undefined && stated !== undefined) {
          laps.since("close", from);
          void stated.then((ok) => { if (ok) this.#phasesOf(laps.done("writeAt", bytes.length)); });
        }
      }
    } finally { end(); }
  }

  /** A call's phases, measured only when a test asks (`phases`) or the mount trace seam is on. */
  #laps(): Laps | undefined {
    if (this.#o.phases === undefined && !mountTraceOn) return undefined;
    const laps = new Laps();
    this.#measuring.add(laps);
    const beside = this.#measuring.size - 1;
    for (const l of this.#measuring) if (l.beside < beside) l.beside = beside;
    return laps;
  }

  /** A measured call has ended (answered or not). */
  #lapsEnd(laps: Laps): void {
    this.#measuring.delete(laps);
  }

  /** The measured calls running now (only while measuring). */
  readonly #measuring = new Set<Laps>();

  #phasesOf(p: HolderPhases): void {
    if (this.#o.phases !== undefined) return this.#o.phases(p);
    // `beside` rides as one more name-and-number pair, so a reader of these lines takes its mean like a phase's.
    mountTrace(`holder ${p.op} phases: ${p.bytes} bytes in ${p.totalMs.toFixed(1)} ms: ${[...p.phases.map(([n, ms]) => `${n} ${ms.toFixed(2)}`), `beside ${p.beside}`].join(", ")} ms`);
  }

  async create(path: string, call: HolderCall & { exclusive: boolean; executable?: boolean }): Promise<FileStat> {
    this.#caller(call, path);
    this.#namesChanged("create", call, [path]);
    const r = await this.#resolve(path, call, { follow: false, create: true });
    const fencedAt = performance.now();
    this.#fenced({ op: "write", path: r.real }, call);
    await this.#sessionChange(call, "write", [r.real]);
    if (!call.approved) {
      await this.#judge(call, treeCallBinding("tree.create", call.executable === undefined ? { path, exclusive: call.exclusive } : { path, exclusive: call.exclusive, executable: call.executable }), "edit", [r.real]);
    }
    if (r.exists) {
      if (call.exclusive) throw new ContractError("conflict", `${path} already exists`, { errno: "EEXIST" });
      if (r.st?.isDirectory()) throw new ContractError("invalid", `${path} is a folder`, { errno: "EISDIR" });
    }
    // Only in a folder that is there (as open(2) with O_CREAT): no folders made on the way. The fence just judged this very
    // path when nothing between could have waited on a person (`#fencedJustNow`), so the open doesn't ask it again.
    const seen: Opened = {};
    const fh = await this.#openChecked(r, FS.O_WRONLY | FS.O_CREAT | (call.exclusive ? FS.O_EXCL : 0), call, "write", path, undefined, this.#fencedJustNow(call) ? r.real : undefined, seen);
    try {
      if (this.os !== "windows" && call.executable === true && !r.exists) await fh.chmod(0o755);
      const st = await fh.stat();
      this.changedAt(r.real);
      // The fence verdict is kept only for the same path's first write after the create it just judged, nothing else: the key
      // is this computer, this session and this path, the file is the one this create opened (its identity, read from the
      // handle: a file replaced under the path is fenced again), under the same settings, and for no longer than any kept
      // verdict (`VERDICT_REUSE_MS`). A rename, a removal or any other change of a name through this holder drops it
      // (`#namesChanged`), as it drops every other.
      this.#keepAfterCreate(call, r.real, seen, fencedAt);
      return this.#statOf(this.#treePath(path), r.real, st);
    } finally {
      await fh.close();
    }
  }

  /** The verdict a create just gave for its path, kept the way a write's is (`#confirmVerdict`), for that path's first write. */
  #keepAfterCreate(call: HolderCall, real: string, seen: Opened, at: number): void {
    const key = this.#reuseKey(call, "write", real);
    const settings = key === undefined ? undefined : this.#reuseSettings(call);
    if (key === undefined || settings === undefined || seen.id === undefined || seen.real !== real) return;
    if (this.#verdicts.size >= VERDICT_REUSE_MAX) { this.#keptEnded("full"); this.#verdicts.clear(); }
    this.#verdicts.set(key, { id: seen.id, at, settings });
  }

  async setattr(path: string, call: HolderCall & { size?: number; mtime?: number; atime?: number; executable?: boolean }): Promise<FileStat> {
    this.#caller(call, path);
    this.#namesChanged("setattr", call, [path]);
    const r = await this.#resolve(path, call, { follow: false });
    this.#fenced({ op: "write", path: r.real }, call);
    await this.#sessionChange(call, "write", [r.real]);
    const params: Record<string, unknown> = { path };
    for (const k of ["size", "mtime", "atime", "executable"] as const) if (call[k] !== undefined) params[k] = call[k];
    if (!call.approved) await this.#judge(call, treeCallBinding("tree.setattr", params), "edit", [r.real]);
    if (!r.exists) throw new ContractError("not_found", `${path} doesn't exist`);
    const secs = (ms: number | undefined, fallback: number) => (ms ?? fallback) / 1000;
    if (r.st?.isDirectory()) {
      // A size is no folder's. Its execute bit is asked for too: a mount's mkdir (macOS's NFS server) follows every new folder with a
      // chmod of the mode it was made with, and a folder here is always traversable, so the bit is accepted and nothing changes
      // (refusing it made the first folder created in a live folder fail with an I/O error).
      if (call.size !== undefined) throw new ContractError("invalid", `${path} is a folder`, { errno: "EISDIR" });
      if (call.mtime !== undefined || call.atime !== undefined) {
        if (this.os === "windows") {
          // No handle to a folder from Node here: by path, refusing a reparse point (a link swapped in) at the last part.
          if (isReparsePoint(r.real)) throw new ContractError("refused", `${path} is a link`, { errno: "ELOOP" });
          await fsp.utimes(r.real, secs(call.atime, r.st.atimeMs), secs(call.mtime, r.st.mtimeMs)).catch((e) => { throw diskError(e, path); });
        } else {
          // By an opened handle that followed no link, checked to be the folder that was resolved and fenced.
          let dh: fsp.FileHandle;
          try { dh = await fsp.open(r.real, FS.O_RDONLY | (FS.O_NOFOLLOW ?? 0) | (FS.O_DIRECTORY ?? 0)); } catch (e) { throw diskError(e, path); }
          try {
            const opened = await dh.stat();
            if (opened.dev !== r.st.dev || opened.ino !== r.st.ino) throw new ContractError("refused", `${path} changed while it was being opened`);
            await dh.utimes(secs(call.atime, opened.atimeMs), secs(call.mtime, opened.mtimeMs));
          } finally {
            await dh.close();
          }
        }
      }
      this.changedAt(r.real);
      return this.#statOf(this.#treePath(path), r.real, await fsp.lstat(r.real));
    }
    if (r.st?.isSymbolicLink()) throw new ContractError("refused", `${path} is a link; set its target's attributes`, { errno: "EPERM" });
    const fh = await this.#openChecked(r, FS.O_WRONLY, call, "write", path);
    try {
      if (call.size !== undefined) await fh.truncate(call.size);
      if (this.os !== "windows" && call.executable !== undefined) {
        const mode = (await fh.stat()).mode & 0o7777;
        const next = call.executable ? mode | ((mode & 0o444) >> 2) | 0o100 : mode & ~0o111;
        if (next !== mode) await fh.chmod(next);
      }
      if (call.mtime !== undefined || call.atime !== undefined) {
        const now = await fh.stat();
        await fh.utimes(secs(call.atime, now.atimeMs), secs(call.mtime, now.mtimeMs));
      }
      if (call.size !== undefined) await fh.datasync();
      const st = await fh.stat();
      this.changedAt(r.real);
      return this.#statOf(this.#treePath(path), r.real, st);
    } finally {
      await fh.close();
    }
  }

  async mkdir(path: string, call: HolderCall & { exact?: boolean }): Promise<void> {
    this.#caller(call, path);
    this.#namesChanged("mkdir", call, [path]);
    const r = await this.#resolve(path, call, { follow: false, create: true });
    this.#fenced({ op: "write", path: r.real }, call);
    await this.#sessionChange(call, "write", [r.real]);
    await this.#judge(call, (call.exact ? { method: "tree.mkdir", params: { path, exact: true } } : { method: "tree.mkdir", params: { path } }) as unknown as TreeChange, "edit", [r.real]);
    if (r.exists) {
      if (call.exact) throw new ContractError("conflict", `${path} already exists`, { errno: "EEXIST" });
      if (r.st?.isDirectory()) return;
      throw new ContractError("conflict", `${path} is a file`);
    }
    if (call.exact) {
      // Only this folder: its parent must be there (as mkdir(2)).
      try { await fsp.mkdir(r.real); } catch (e) { throw diskError(e, path); }
    } else {
      await this.#mkdirs(r.root, r.real, path);
    }
    this.changedAt(r.real);
  }

  async walk(path: string, call: HolderCall & { depth?: number; cookie?: string; limit?: number; inlineMax?: number }): Promise<{ entries: TreeWalkEntry[]; cookie?: string }> {
    this.#caller(call, path);
    const r = await this.#resolve(path, call, { follow: true });
    this.#fenced({ op: "list", path: r.real }, call);
    await this.#sessionRead(call, [r.real]);
    if (!r.exists) throw new ContractError("not_found", `${path} doesn't exist`);
    if (!r.st?.isDirectory()) throw new ContractError("invalid", `${path} isn't a folder`, { errno: "ENOTDIR" });
    const from = call.cookie === undefined ? 0 : Number(call.cookie);
    if (!Number.isSafeInteger(from) || from < 0) throw new ContractError("invalid", "not a cookie of this walk");
    const limit = Math.min(call.limit ?? TREE_WALK_MAX, TREE_WALK_MAX);
    const depth = call.depth ?? 64;
    const entries: TreeWalkEntry[] = [];
    let seen = 0, visited = 0, inline = 0;
    let more = false;
    // Never into a link, a hidden folder or another file system (a mount on this computer, which might hang).
    const walk = async (real: string, tree: string, level: number): Promise<void> => {
      let names: string[];
      try { names = (await fsp.readdir(real)).sort(); } catch { return; }
      const readable = this.#readableEach(call, (i) => join(real, names[i]!), names.length);
      for (let i = 0; i < names.length; i++) {
        const name = names[i]!;
        if (++visited > TREE_WALK_VISIT_MAX) { more = true; return; }
        const childReal = join(real, name), childTree = `${tree}/${name}`;
        if (!readable(i)) continue;
        const st = await fsp.lstat(childReal).catch(() => null);
        if (st === null) continue;
        if (seen++ >= from) {
          if (entries.length >= limit) { more = true; seen--; return; }
          const stat = await this.#statOf(childTree, childReal, st);
          let extra: { data?: string; refused?: true } = {};
          if (call.inlineMax !== undefined && st.isFile() && st.size <= call.inlineMax) {
            if (inline + st.size > TREE_WALK_INLINE_TOTAL && entries.length > 0) { more = true; seen--; return; }
            extra = await this.#inlineData({ real: childReal, root: r.root, exists: true, st }, childTree, call);
            if (extra.data !== undefined) inline += st.size;
          }
          entries.push({ ...stat, ...extra });
        }
        if (st.isDirectory() && level < depth && st.dev === r.st!.dev) {
          await walk(childReal, childTree, level + 1);
          if (more) return;
        }
      }
    };
    await walk(r.real, this.#treePath(path), 1);
    return more ? { entries, cookie: String(seen) } : { entries };
  }

  /** A small file's whole data for a walk, judged as a single read: refused (no data) where a read would be. */
  async #inlineData(r: Resolved, treePath: string, call: HolderCall): Promise<{ data?: string; refused?: true }> {
    try {
      // A key place's text isn't given beside its name: it is asked for by a read of its own, which is judged.
      if (this.#readIsJudged(call, r.real)) return { refused: true };
      this.#fenced({ op: "read", path: r.real }, call);
      await this.#sessionRead(call, [r.real]);
      const fh = await this.#openChecked(r, FS.O_RDONLY, call, "read", treePath);
      try {
        const st = await fh.stat();
        if (!st.isFile() || st.size > TREE_WALK_INLINE_MAX) return {};
        const buf = Buffer.alloc(st.size);
        let off = 0;
        while (off < buf.length) {
          const n = (await fh.read(buf, off, buf.length - off, off)).bytesRead;
          if (n === 0) break;
          off += n;
        }
        return { data: buf.subarray(0, off).toString("base64") };
      } finally {
        await fh.close();
      }
    } catch (e) {
      if (e instanceof ContractError && (e.code === "fenced" || e.code === "refused")) return { refused: true };
      return {}; // gone meanwhile, or unreadable: no data, the program's own read says why
    }
  }

  async list(path: string, call: HolderCall): Promise<FileStat[]> {
    this.#caller(call, path);
    const r = await this.#resolve(path, call, { follow: true });
    await this.#judgeRead(call, { method: "tree.list", params: { path } }, r.real);
    this.#fenced({ op: "list", path: r.real }, call);
    await this.#sessionRead(call, [r.real]);
    if (!r.exists) throw new ContractError("not_found", `${path} doesn't exist`);
    if (!r.st?.isDirectory()) throw new ContractError("invalid", `${path} isn't a folder`);
    let ents: Dirent[];
    try {
      ents = await fsp.readdir(r.real, { withFileTypes: true });
    } catch (e) {
      throw diskError(e, path);
    }
    const base = this.#treePath(path);
    const out: FileStat[] = [];
    for (let i = 0; i < ents.length; i += CHECK_CHUNK) {
      const batch = ents.slice(i, i + CHECK_CHUNK);
      const readable = this.#readableEach(call, (j) => join(r.real, batch[j]!.name), batch.length);
      const stats = await Promise.all(batch.map(async (d, j) => {
        const real = join(r.real, d.name);
        // A read-denied item (the run folder, the secrets file) doesn't show to anyone the fence judges.
        if (!readable(j)) return null;
        const st = await fsp.lstat(real).catch(() => null);
        return st ? this.#statOf(`${base}/${d.name}`, real, st) : null; // gone meanwhile: skipped
      }));
      for (const s of stats) if (s) out.push(s);
    }
    return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }

  async remove(path: string, call: HolderCall & { recursive?: boolean; kind?: "file" | "dir" }): Promise<void> {
    this.#caller(call, path);
    this.#namesChanged("remove", call, [path]);
    const r = await this.#resolve(path, call, { follow: false });
    this.#fenced({ op: "delete", path: r.real }, call);
    await this.#sessionChange(call, "delete", [r.real]);
    if (r.real === r.root) throw new ContractError("invalid", `${path} is a whole area of the tree; it can't be removed`);
    await this.#judge(call, treeCallBinding("tree.remove", {
      path, ...(call.recursive === undefined ? {} : { recursive: call.recursive }), ...(call.kind === undefined ? {} : { kind: call.kind }),
    }), "delete", [r.real]);
    if (!r.exists) throw new ContractError("not_found", `${path} doesn't exist`);
    if (call.kind === "dir" && !r.st?.isDirectory()) throw new ContractError("invalid", `${path} isn't a folder`, { errno: "ENOTDIR" });
    if (call.kind === "file" && r.st?.isDirectory()) throw new ContractError("invalid", `${path} is a folder`, { errno: "EISDIR" });
    if (call.kind !== undefined && call.recursive === true) throw new ContractError("invalid", `${path}: a removal of one kind isn't recursive`);
    // Anchored to each folder on the way where libc allows (`at.ts`, review minor 6).
    const at = this.#at();
    if (at) {
      at.remove(r.root, this.#rel(r.root, r.real), { dir: r.st?.isDirectory() === true, recursive: call.recursive === true }, path);
      this.changedAt(r.real);
      return;
    }
    try {
      if (r.st?.isDirectory()) {
        if (call.recursive) await fsp.rm(r.real, { recursive: true, force: false });
        else await fsp.rmdir(r.real);
      } else {
        await fsp.unlink(r.real);
      }
    } catch (e) {
      throw diskError(e, path);
    }
    this.changedAt(r.real);
  }

  async move(from: string, to: string, call: HolderCall & { replace?: boolean; was?: string }): Promise<void> {
    this.#caller(call, from, to);
    this.#namesChanged("move", call, [from, to]);
    const src = await this.#resolve(from, call, { follow: false });
    const dst = await this.#resolve(to, call, { follow: false, create: true });
    this.#fenced({ op: "move", path: src.real, to: dst.real }, call);
    await this.#sessionChange(call, "delete", [src.real]);
    await this.#sessionChange(call, "write", [dst.real]);
    if (src.real === src.root) throw new ContractError("invalid", `${from} is a whole area of the tree; it can't be moved`);
    await this.#judge(call, treeCallBinding("tree.move", call.replace === true ? { from, to, replace: true } : { from, to }), "move", [src.real, dst.real]);
    if (!src.exists) throw new ContractError("not_found", `${from} doesn't exist`);
    const sameName = this.os !== "linux" && foldName(src.real, this.os) === foldName(dst.real, this.os);
    let replacedEmptyDir: string | undefined;
    if (dst.exists && !sameName) {
      if (call.replace !== true) throw new ContractError("conflict", `${to} already exists`, { errno: "EEXIST" });
      // POSIX rename's replace: the same kind only; a folder only when empty (the OS's own rename checks that too).
      const srcDir = src.st?.isDirectory() === true, dstDir = dst.st?.isDirectory() === true;
      if (srcDir && !dstDir) throw new ContractError("invalid", `${to} isn't a folder`, { errno: "ENOTDIR" });
      if (!srcDir && dstDir) throw new ContractError("invalid", `${to} is a folder`, { errno: "EISDIR" });
      // A folder replaces only an empty one: said the same on every OS (Windows' rename says EPERM for it).
      if (srcDir && dstDir) {
        const inside = await fsp.readdir(dst.real).catch((e) => { throw diskError(e, to); });
        if (inside.length > 0) throw new ContractError("invalid", `${to} isn't empty`, { errno: "ENOTEMPTY" });
        // Windows' rename never replaces a folder: the empty one goes first (not atomic there; it is empty).
        if (this.os === "windows") {
          await fsp.rmdir(dst.real).catch((e) => { throw diskError(e, to); });
          // The rename below failing would leave the replaced folder gone: it is made again then (empty, as it was).
          replacedEmptyDir = dst.real;
        }
      }
      // Replacing a file with other names (a hard link) would change what the other names show: refused as a write is.
      if (!dstDir && dst.st !== undefined && dst.st.nlink > 1 && call.as.kind !== "user" && call.as.kind !== "core") {
        throw new ContractError("refused", `${to} has other names (hard links)`, { errno: "EPERM" });
      }
    }
    if (src.st?.isDirectory() && (dst.real === src.real || dst.real.startsWith(src.real + sep))) {
      throw new ContractError("invalid", `${to} is inside ${from}`);
    }
    await this.#mkdirs(dst.root, dirname(dst.real), to);
    try {
      // A new name too: the file just written beside it is what a scanner looks at then.
      const replacing = call.replace === true && !sameName && (src.st?.isFile() === true || dst.exists) ? to : undefined;
      const rename = (still?: () => Promise<void>) => this.#rename(src, dst, from, replacing, still);
      if (call.was !== undefined) await replaceUnchanged(dst.real, call.was, rename);
      else {
        const end = writing(dst.real);
        try { await rename(); } finally { end(); }
      }
    } catch (e) {
      if (replacedEmptyDir !== undefined) await fsp.mkdir(replacedEmptyDir).catch(() => {});
      throw e;
    } finally {
      this.changedAt(src.real);
      this.changedAt(dst.real);
    }
  }

  /** The rename itself. On Windows one that puts a file in its place waits while the target or the new file is open elsewhere, often in a
   *  scanner for a moment (`files-pieced/held.ts`); only this one call is repeated, never the judging or the fence before it. Still
   *  refused, it says the file is open in another program. `replacing` is the target's tree path for such a rename; `still` refuses a
   *  target that was written during the wait. */
  async #rename(src: Resolved, dst: Resolved, from: string, replacing?: string, still?: () => Promise<void>): Promise<void> {
    const at = this.#at();
    try {
      if (at) at.rename(src.root, this.#rel(src.root, src.real), dst.root, this.#rel(dst.root, dst.real), from);
      else if (replacing !== undefined && this.os === "windows") await this.#renameOver(src.real, dst.real, replacing, src.st?.isFile() === true, still);
      else await fsp.rename(src.real, dst.real);
    } catch (e) {
      // Only another disk is copied over (a folder not empty, replaced, is the OS's refusal as it stands).
      if (at && (e as { code?: string }).code === "invalid" && (e as { detail?: { errno?: string } }).detail?.errno === "EXDEV") {
        if (dst.exists) throw e; // a replace across disks: refused (EXDEV), as rename(2) refuses it
        // Another disk: copied, then removed, as below.
        await fsp.cp(src.real, dst.real, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false });
        at.remove(src.root, this.#rel(src.root, src.real), { dir: src.st?.isDirectory() === true, recursive: true }, from);
        return;
      }
      if (at) throw e;
      if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw diskError(e, from);
      if (dst.exists) throw new ContractError("invalid", `${from} is on another disk than ${dst.real}`, { errno: "EXDEV" });
      await fsp.cp(src.real, dst.real, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false });
      await fsp.rm(src.real, { recursive: true, force: false });
    }
  }

  /** How a write here waits for a file that is open elsewhere (`files-pieced/held.ts`). */
  #heldIo(): Partial<HeldIo> {
    return { platform: this.os === "windows" ? "win32" : "linux", ...(this.#o.renameWaits ? { waits: this.#o.renameWaits } : {}), ...(this.#o.holdersOf ? { holders: this.#o.holdersOf } : {}) };
  }

  async #renameOver(from: string, to: string, shown: string, file: boolean, still?: () => Promise<void>): Promise<void> {
    // (A folder isn't opened for writing: whether one may be replaced only the rename says.)
    const io = { ...this.#heldIo(), ...(file ? {} : { look: async () => {} }) };
    await whileHeld(to, () => fsp.rename(from, to), { doing: "tree: replacing", from, io, ...(still ? { again: still } : {}) })
      .catch((e: unknown) => {
        // (A read-only file or an access list, not a file that is open: said of the file itself, never of the new one beside it.)
        if (this.os === "windows" && isTransientRenameError(e)) throw new ContractError("refused", `this environment refused ${shown}`, { errno: (e as NodeJS.ErrnoException).code });
        throw inUseError(e, shown);
      });
  }

  async readlink(path: string, call: HolderCall): Promise<string> {
    this.#caller(call, path);
    const r = await this.#resolve(path, call, { follow: false });
    this.#fenced({ op: "read", path: r.real }, call);
    await this.#sessionRead(call, [r.real]);
    if (!r.exists || !r.st?.isSymbolicLink()) throw new ContractError("invalid", `${path} isn't a link`);
    const raw = await fsp.readlink(r.real).catch((e) => { throw diskError(e, path); });
    return this.#linkTarget(r.root, r.real, raw, path);
  }

  async symlink(path: string, target: string, call: HolderCall): Promise<void> {
    this.#caller(call, path);
    this.#namesChanged("symlink", call, [path]);
    if (target === "" || target.includes("\0") || isAbsolute(target) || /^[A-Za-z]:/.test(target) || target.includes("\\")) {
      throw new ContractError("invalid", "a link's target is a relative path inside the tree");
    }
    const r = await this.#resolve(path, call, { follow: false, create: true });
    if (r.exists) throw new ContractError("conflict", `${path} already exists`);
    const lands = resolvePath(dirname(r.real), target);
    if (!this.#inside(lands, r.root)) throw new ContractError("refused", `a link at ${path} would lead out of its folder`);
    this.#fenced({ op: "write", path: r.real }, call);
    await this.#sessionChange(call, "write", [r.real]);
    await this.#judge(call, treeCallBinding("tree.symlink", { path, target }), "edit", [r.real, lands]);
    await this.#mkdirs(r.root, dirname(r.real), path);
    try {
      await fsp.symlink(this.os === "windows" ? target.split("/").join("\\") : target, r.real);
    } catch (e) {
      throw diskError(e, path);
    }
    this.changedAt(r.real);
  }

  async glob(pattern: string, call: HolderCall & { cwd: string; limit?: number }): Promise<{ paths: string[]; truncated: boolean }> {
    this.#caller(call, call.cwd, pattern);
    if (pattern.includes("\0") || pattern.split("/").includes("..") || isAbsolute(pattern)) throw new ContractError("invalid", "a glob stays inside its folder");
    const r = await this.#resolve(call.cwd, call, { follow: true });
    await this.#judgeRead(call, { method: "tree.glob", params: { pattern, cwd: call.cwd } }, r.real);
    this.#fenced({ op: "list", path: r.real }, call);
    await this.#sessionRead(call, [r.real]);
    if (!r.exists) throw new ContractError("not_found", `${call.cwd} doesn't exist`);
    if (!r.st?.isDirectory()) throw new ContractError("invalid", `${call.cwd} isn't a folder`);
    const base = this.#treePath(call.cwd);
    const limit = call.limit ?? 100_000;
    const out: string[] = [];
    let walked = 0;
    let truncated = false;
    // Judged a chunk at a time as the scan finds them (`#readableEach`).
    const found: string[] = [];
    const judgeFound = () => {
      const readable = this.#readableEach(call, (j) => join(r.real, found[j]!), found.length);
      for (let j = 0; j < found.length; j++) if (readable(j)) out.push(`${base}/${found[j]!.split(sep).join("/")}`);
      found.length = 0;
    };
    for await (const rel of new Bun.Glob(pattern).scan({ cwd: r.real, onlyFiles: true, dot: true, followSymlinks: false })) {
      if (++walked > WALK_MAX) { truncated = true; break; }
      found.push(rel);
      if (found.length >= CHECK_CHUNK) judgeFound();
    }
    judgeFound();
    out.sort();
    if (out.length > limit) { out.length = limit; truncated = true; }
    return { paths: out, truncated };
  }

  async grep(pattern: string, call: HolderCall & { cwd: string; glob?: string; ignoreCase?: boolean; limit?: number }): Promise<{ matches: { path: string; line: number; text: string }[]; truncated: boolean }> {
    this.#caller(call, call.cwd);
    let re: RegExp;
    try {
      re = new RegExp(pattern, call.ignoreCase ? "i" : "");
    } catch {
      throw new ContractError("invalid", "the pattern isn't a regular expression");
    }
    const r = await this.#resolve(call.cwd, call, { follow: true });
    await this.#judgeRead(call, { method: "tree.grep", params: { pattern, cwd: call.cwd } }, r.real);
    this.#fenced({ op: "read", path: r.real }, call);
    await this.#sessionRead(call, [r.real]);
    if (!r.exists) throw new ContractError("not_found", `${call.cwd} doesn't exist`);
    const base = this.#treePath(call.cwd);
    const limit = call.limit ?? 100_000;
    let files: string[];
    if (r.st?.isDirectory()) {
      files = [];
      let walked = 0;
      for await (const rel of new Bun.Glob(call.glob ?? "**/*").scan({ cwd: r.real, onlyFiles: true, dot: true, followSymlinks: false })) {
        if (++walked > WALK_MAX) break;
        files.push(rel);
      }
      files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    } else {
      if (call.glob && !new Bun.Glob(call.glob).match(basename(r.real))) return { matches: [], truncated: false };
      files = [""];
    }
    const matches: { path: string; line: number; text: string }[] = [];
    const realOf = (i: number) => (files[i] === "" ? r.real : join(r.real, files[i]!));
    const readable = this.#readableEach(call, realOf, files.length);
    for (let i = 0; i < files.length; i++) {
      const rel = files[i]!;
      const real = realOf(i);
      if (!readable(i)) continue;
      // The same checked open as `read` (check 2's N1): no link followed, the opened file's identity compared, and a
      // file with other names (hard links) skipped for anyone the fence judges.
      const bytes = await this.#contents(real, r.root, call, GREP_FILE_MAX);
      if (!bytes || bytes.subarray(0, 8192).includes(0)) continue;
      const lines = bytes.toString("utf8").split("\n");
      const path = rel === "" ? base : `${base}/${rel.split(sep).join("/")}`;
      for (let i = 0; i < lines.length; i++) {
        const text = lines[i]!.replace(/\r$/, "");
        if (!re.test(text)) continue;
        if (matches.length >= limit) return { matches, truncated: true };
        matches.push({ path, line: i + 1, text: text.length > 4000 ? text.slice(0, 4000) : text });
      }
    }
    return { matches, truncated: false };
  }

  // ---- resolution ------------------------------------------------------------------------------------------------

  /** Which area a tree path names here, and its segments, each a plain name on this OS. `home/memory/…` is the
   *  calling bot's memory, for that bot's own sessions alone; for anyone else it names no computer. */
  #locate(path: string, as?: Caller): Located {
    const parts = splitTreePath(path);
    if (!parts) throw new ContractError("invalid", `${path} isn't in the folder tree (home/<Environment>/… or bots/<bot>/…)`);
    const segments = parts.rest === "" ? [] : parts.rest.split("/");
    for (const s of segments) checkSegment(s, this.os);
    // Lane B's alias rule (#187): on Windows a stream (`a.json::$DATA`) or a short 8.3 name (`MOSS~1`) is another
    // file's name, refused wherever it is, for every caller. `checkSegment` and the listed-name check stay as walls.
    if (this.os === "windows") {
      const alias = windowsAlias(segments.join("/"));
      if (alias !== undefined) throw new ContractError("refused", `${path}: "${alias}" may be another file's name on Windows (a stream or a short name)`);
    }
    const treePath = path.replace(/\/+$/, "");
    if (parts.area === "disk") {
      // Anywhere on this computer's disk, for another computer's file tools of a session attached here (`disk/<Computer>/…`): judged as
      // a command there is, by the same fence, rules and level (`#fenced`, the judge), and never for anyone else.
      if (as?.kind !== "peer") throw new ContractError("invalid", `${path} isn't in the folder tree (home/<Environment>/… or bots/<bot>/…)`);
      const names = [this.#o.name(), ...(this.#o.aliases?.() ?? [])];
      if (!names.includes(parts.name)) throw new ContractError("not_found", `${parts.name} isn't this environment`);
      if (this.os === "windows") {
        const [drive, ...below] = segments;
        if (drive === undefined || !/^[A-Za-z]$/.test(drive)) throw new ContractError("invalid", `${path}: on Windows the first part of a disk path is the drive letter (disk/${parts.name}/C/…)`);
        return { area: "disk", root: `${drive.toUpperCase()}:\\`, segments: below, treePath };
      }
      return { area: "disk", root: "/", segments, treePath };
    }
    if (parts.area === "home" && parts.name === MEMORY_FOLDER) {
      const bot = as ? memoryBotOf(as) : undefined;
      if (bot === undefined || !this.#o.botsRoot) throw new ContractError("not_found", `no environment ${MEMORY_FOLDER}`);
      return { area: "memory", root: join(this.#o.botsRoot, pluginIdToSegment(bot), MEMORY_FOLDER), segments, treePath };
    }
    if (parts.area === "home") {
      const names = [this.#o.name(), ...(this.#o.aliases?.() ?? [])];
      if (!names.includes(parts.name)) throw new ContractError("not_found", `${parts.name} isn't this environment`);
      // `.moss` is this computer's MOSS home, wherever it is on disk.
      if (this.#o.mossHome !== undefined && segments.length > 0 && foldName(segments[0]!, this.os) === MOSS_HOME_NAME) {
        return { area: "moss", root: this.#o.mossHome, segments: segments.slice(1), treePath };
      }
      return { area: "home", root: this.#o.home, segments, treePath };
    }
    const bot = pluginIdFromSegment(parts.name);
    if (!this.#o.botsRoot || !this.#o.runsBot?.(bot)) throw new ContractError("not_found", `this environment doesn't run ${bot}`);
    return { area: "bot", root: join(this.#o.botsRoot, pluginIdToSegment(bot)), segments, treePath };
  }

  /** Resolves a tree path on this disk and checks where it lands. `follow` follows a link at the last name (the call
   *  acts on what it points to). A missing last name, or missing folders above it, resolve to where they would be
   *  (`exists: false`), so the fence is asked before anything says "doesn't exist"; `create` also makes a bot's folder
   *  that doesn't exist yet. */
  async #resolve(path: string, call: HolderCall, opts: { follow: boolean; create?: boolean }): Promise<Resolved> {
    const loc = this.#locate(path, call.as);
    const root = await this.#rootReal(loc, opts.create === true);
    if (loc.segments.length === 0) {
      const st = await fsp.lstat(root).catch(() => undefined);
      return { real: root, root, exists: st !== undefined, ...(st ? { st } : {}) };
    }
    // The folders above the last name: real paths, inside the area. A missing one is fine only for a create, and only
    // below the deepest folder that exists, which is real and inside.
    let parent = root;
    const above = loc.segments.slice(0, -1);
    for (let i = 0; i < above.length; i++) {
      const next = join(parent, above[i]!);
      let real: string;
      try {
        real = await fsp.realpath(next);
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === "ENOENT") {
          const st = await fsp.lstat(next).catch(() => null);
          if (st?.isSymbolicLink()) throw new ContractError(opts.create ? "refused" : "not_found", `${path} goes through a link to nothing`);
          const lexical = join(next, ...above.slice(i + 1), loc.segments.at(-1)!);
          this.#landsInside(lexical, root, path);
          return { real: lexical, root, exists: false };
        }
        throw diskError(e, path);
      }
      this.#landsInside(real, root, path);
      parent = real;
    }
    return this.#last(path, root, parent, loc.segments.at(-1)!, opts);
  }

  async #last(path: string, root: string, parent: string, name: string, opts: { follow: boolean; create?: boolean }): Promise<Resolved> {
    const lexical = join(parent, name);
    const st = await fsp.lstat(lexical).catch(() => undefined);
    if (!st) {
      this.#landsInside(lexical, root, path);
      return { real: lexical, root, exists: false };
    }
    let canonical: string;
    if (st.isSymbolicLink() || mayBeShortName(name, this.os)) {
      // A link's own name, or a name Windows may answer to as an alias: its canonical spelling is the one the folder
      // lists. A name the disk answers to but doesn't list is an 8.3 alias, refused.
      const listed = await this.#listedName(parent, name);
      if (listed === null) throw new ContractError("refused", `${path} names an entry by a short (8.3) name`);
      canonical = join(parent, listed);
      if (!st.isSymbolicLink()) canonical = await fsp.realpath(canonical).catch(() => canonical);
    } else {
      canonical = await fsp.realpath(lexical).catch(() => lexical);
    }
    this.#landsInside(canonical, root, path);
    if (opts.follow && st.isSymbolicLink()) {
      let target: string;
      try {
        target = await fsp.realpath(canonical);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") {
          if (opts.create) throw new ContractError("refused", `${path} is a link to nothing; nothing is made through it`);
          return { real: canonical, root, exists: false };
        }
        throw diskError(e, path);
      }
      this.#landsInside(target, root, path);
      const tst = await fsp.lstat(target).catch(() => undefined);
      return { real: target, root, exists: tst !== undefined, ...(tst ? { st: tst } : {}) };
    }
    return { real: canonical, root, exists: true, st };
  }

  /** The area's root, real. A bot's folder that doesn't exist yet is made for a create. */
  async #rootReal(loc: Located, create: boolean): Promise<string> {
    try {
      return await fsp.realpath(loc.root);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw diskError(e, loc.treePath);
      if (!create || loc.area === "home" || loc.area === "disk") {
        if (loc.area !== "home" && loc.area !== "disk") return loc.root; // nothing there yet; every name under it is missing
        throw new ContractError("not_found", `${loc.treePath} doesn't exist`);
      }
      await fsp.mkdir(loc.root, { recursive: true, mode: 0o700 });
      return fsp.realpath(loc.root);
    }
  }

  /** The name a folder lists for `name`: the same spelling first, then the same name folded; null if none. */
  async #listedName(parent: string, name: string): Promise<string | null> {
    const names = await fsp.readdir(parent).catch(() => [] as string[]);
    if (names.includes(name)) return name;
    const want = foldName(name, this.os);
    return names.find((n) => foldName(n, this.os) === want) ?? null;
  }

  #inside(real: string, root: string): boolean {
    const rel = relative(root, real);
    return rel === "" || !(rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel));
  }

  #landsInside(real: string, root: string, path: string): void {
    if (!this.#inside(real, root)) throw new ContractError("refused", `${path} leads out of its folder`);
  }

  /** Opens `r.real` without following a link there, then checks what was opened is still what the path names, inside
   *  the area and outside the fence (S6's `checkOpened`, with the inode compared too). */
  /** The path walked from its area's root down with no link followed (`noFollow`): every part is looked at with lstat
   *  and refused when it is a link, on Windows a reparse point, or a short (8.3) name; the fence judges the path. `st`
   *  is the last part's, undefined when it doesn't exist. */
  async #walkNoFollow(path: string, call: HolderCall, op: "stat" | "read"): Promise<{ real: string; st?: Stats }> {
    const loc = this.#locate(path, call.as);
    const root = await this.#rootReal(loc, false);
    const real = loc.segments.length === 0 ? root : join(root, ...loc.segments);
    this.#fenced({ op, path: real }, call);
    let at = root;
    let st: Stats | undefined;
    // Each part's identity as the walk saw it, looked at again once the walk is done: a folder swapped for a link
    // mid-walk (whose lstat of the next part went through it) no longer is what the walk saw.
    // A swap undone before this second look isn't caught here (it takes exact timing); `read` is covered by its handle.
    const seen: { path: string; dev: number; ino: number }[] = [];
    const again = async () => {
      for (const s of seen) {
        const now = await fsp.lstat(s.path).catch(() => undefined);
        if (!now || now.isSymbolicLink() || now.dev !== s.dev || now.ino !== s.ino) {
          throw new ContractError("refused", `${path} changed while it was being looked at (a link on the way); a link isn't followed here`);
        }
      }
    };
    for (let i = 0; i < loc.segments.length; i++) {
      const name = loc.segments[i]!;
      const next = join(at, name);
      st = await fsp.lstat(next).catch((e: NodeJS.ErrnoException) => {
        if (e.code === "ENOENT" || e.code === "ENOTDIR") return undefined;
        throw diskError(e, path);
      });
      await this.#o.afterLstat?.(next);
      if (!st) {
        await again();
        if (i < loc.segments.length - 1) throw new ContractError("not_found", `${path} doesn't exist`);
        return { real };
      }
      seen.push({ path: next, dev: st.dev, ino: st.ino });
      const shown = loc.segments.slice(0, i + 1).join("/");
      if (st.isSymbolicLink() || isReparsePoint(next)) {
        throw new ContractError("refused", `${path} goes through a link at ${shown}; a link isn't followed here`);
      }
      if (mayBeShortName(name, this.os) && (await this.#listedName(at, name)) !== name) {
        throw new ContractError("refused", `${path} names an entry by a short (8.3) name`);
      }
      if (i < loc.segments.length - 1 && !st.isDirectory()) throw new ContractError("not_found", `${path} doesn't exist`);
      at = next;
    }
    if (loc.segments.length === 0) st = await fsp.lstat(root).catch(() => undefined);
    await again();
    return { real, ...(st ? { st } : {}) };
  }

  /** Opens a file for a `noFollow` read: walked as `#walkNoFollow`, opened without following a link at the last part,
   *  and believed only when the handle's real path is the path walked (a folder swapped for a link between the walk
   *  and the open is refused) and it is a plain file. */
  async #openNoFollow(path: string, call: HolderCall): Promise<fsp.FileHandle> {
    const w = await this.#walkNoFollow(path, call, "read");
    if (!w.st) throw new ContractError("not_found", `${path} doesn't exist`);
    if (w.st.isDirectory()) throw new ContractError("invalid", `${path} is a folder`);
    if (!w.st.isFile()) throw new ContractError("invalid", `${path} isn't a file`);
    const nofollow = this.os === "windows" ? 0 : FS.O_NOFOLLOW ?? 0;
    let fh: fsp.FileHandle;
    try {
      fh = await fsp.open(w.real, FS.O_RDONLY | nofollow);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ELOOP") throw new ContractError("refused", `${path} is a link; a link isn't followed here`);
      throw diskError(e, path);
    }
    try {
      const opened = await fh.stat({ bigint: true });
      if (!opened.isFile()) throw new ContractError("invalid", `${path} isn't a file`);
      if (opened.nlink > 1n && call.as.kind !== "user" && call.as.kind !== "core") {
        throw new ContractError("refused", `${path} has other names (hard links); open it by its own name outside the tree`);
      }
      const real = (this.#o.fdRealPath ?? fdRealPath)(fh.fd, w.real);
      // Exact on Linux, where names differ by case; folded where the disk folds them (macOS, Windows).
      const same = real !== null && (this.os === "linux" ? real === w.real : foldPath(real, this.os) === foldPath(w.real, this.os));
      if (!same) {
        throw new ContractError("refused", `${path} isn't the file that was opened (a link on the way changed); a link isn't followed here`);
      }
      return fh;
    } catch (e) {
      await fh.close().catch(() => {});
      throw e;
    }
  }

  /** `fenced`: the real path this same call fenced for this same `op` just before, with nothing awaited between that waits
   *  on a person (`#fencedJustNow`). When the opened file's real path is exactly it, the fence was just asked this very
   *  question and isn't asked it again; any other real path (a link swapped in, another spelling) is fenced here as always.
   *  `waits`: a file that is open elsewhere is waited for, as one that is replaced is. */
  async #openChecked(r: Resolved, flags: number, call: HolderCall, op: "read" | "write", path: string, laps?: Laps, fenced?: string, seen?: Opened, waits = false): Promise<fsp.FileHandle> {
    const nofollow = this.os === "windows" ? 0 : FS.O_NOFOLLOW ?? 0;
    let fh: fsp.FileHandle;
    let t = laps === undefined ? 0 : performance.now();
    try {
      const opening = () => fsp.open(r.real, flags | nofollow, 0o644);
      fh = waits ? await whileHeld(r.real, opening, { doing: "tree: writing", io: this.#heldIo() }) : await opening();
    } catch (e) {
      throw diskError(inUseError(e, path), path);
    }
    if (laps !== undefined) t = laps.part("oOpen", t);
    try {
      const opened = await fh.stat({ bigint: true });
      if (laps !== undefined) t = laps.part("oFstat", t);
      // A file with another name (a hard link) may be a fenced item under that name, and no path tells which: anyone
      // the fence judges is refused it (review S4).
      if (opened.isFile() && opened.nlink > 1n && call.as.kind !== "user" && call.as.kind !== "core") {
        throw new ContractError("refused", `${path} has other names (hard links); open it by its own name outside the tree`);
      }
      const real = await fsp.realpath(r.real);
      if (laps !== undefined) t = laps.part("oRealpath", t);
      this.#landsInside(real, r.root, path);
      if (real !== fenced) this.#fenced({ op, path: real }, call);
      if (laps !== undefined) t = laps.part("oFence", t);
      const now = await fsp.stat(real, { bigint: true });
      if (laps !== undefined) laps.part("oStat", t);
      if (now.dev !== opened.dev || now.ino !== opened.ino) throw new ContractError("refused", `${path} changed while it was being opened`);
      if (seen !== undefined) { seen.real = real; seen.id = `${opened.dev}:${opened.ino}`; }
      return fh;
    } catch (e) {
      await fh.close().catch(() => {});
      throw e;
    }
  }

  /** Makes the folders from the deepest one that exists down to `dir`, each made inside the area. */
  /** A file's bytes for a content search, read the way `read` opens a file (`#openChecked`), or null to skip it: not
   *  a regular file, larger than `max`, another name of a file (hard links) for a fenced caller, or not what the
   *  path named by the time it was opened. */
  async #contents(real: string, root: string, call: HolderCall, max: number): Promise<Buffer | null> {
    const nofollow = this.os === "windows" ? 0 : FS.O_NOFOLLOW ?? 0;
    const fh = await fsp.open(real, FS.O_RDONLY | nofollow).catch(() => null);
    if (!fh) return null;
    try {
      const opened = await fh.stat({ bigint: true });
      if (!opened.isFile() || opened.size > BigInt(max)) return null;
      if (opened.nlink > 1n && call.as.kind !== "user" && call.as.kind !== "core") return null;
      const now = await fsp.realpath(real).catch(() => null);
      if (!now) return null;
      try {
        this.#landsInside(now, root, real);
      } catch {
        return null;
      }
      if (!this.#mayRead(now, call)) return null;
      const again = await fsp.stat(now, { bigint: true }).catch(() => null);
      if (!again || again.dev !== opened.dev || again.ino !== opened.ino) return null;
      const buf = Buffer.alloc(Number(opened.size));
      let off = 0;
      while (off < buf.length) {
        const { bytesRead } = await fh.read(buf, off, buf.length - off, off);
        if (bytesRead === 0) break;
        off += bytesRead;
      }
      return buf.subarray(0, off);
    } finally {
      await fh.close();
    }
  }

  /** The anchored changes, on macOS and Linux. */
  #at(): AtOps | null {
    return this.os === "windows" ? null : atOps();
  }

  /** `real`'s names below `root`. */
  #rel(root: string, real: string): string[] {
    const r = relative(root, real);
    return r === "" ? [] : r.split(sep);
  }

  async #mkdirs(root: string, dir: string, path: string): Promise<void> {
    this.#landsInside(dir, root, path);
    const at = this.#at();
    if (at) {
      at.mkdirs(root, this.#rel(root, dir), path);
      return;
    }
    const missing: string[] = [];
    let p = dir;
    for (;;) {
      const st = await fsp.lstat(p).catch(() => undefined);
      if (st) {
        if (st.isSymbolicLink()) {
          const real = await fsp.realpath(p).catch(() => { throw new ContractError("refused", `${path} goes through a link to nothing`); });
          this.#landsInside(real, root, path);
          if (!(await fsp.stat(real)).isDirectory()) throw new ContractError("invalid", `a part of ${path} is a file`);
        } else if (!st.isDirectory()) {
          throw new ContractError("invalid", `a part of ${path} is a file`);
        }
        break;
      }
      missing.push(p);
      if (p === root || dirname(p) === p) break;
      p = dirname(p);
    }
    for (const m of missing.reverse()) {
      try {
        await fsp.mkdir(m);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw diskError(e, path);
      }
      const real = await fsp.realpath(m);
      this.#landsInside(real, root, path);
    }
  }

  /** A link's target as another computer may see it: relative, and inside the area. An absolute target inside the
   *  area becomes relative; one that leaves it answers `refused` (S6 edit 6). */
  #linkTarget(root: string, at: string, raw: string, path: string): string {
    let t = raw.startsWith("\\\\?\\") ? raw.slice(4) : raw;
    const lands = isAbsolute(t) ? t : resolvePath(dirname(at), t);
    if (!this.#inside(lands, root)) throw new ContractError("refused", `${path} points out of its folder`);
    if (isAbsolute(t)) t = relative(dirname(at), t) || ".";
    return t.split(sep).join("/");
  }

  // ---- callers, the fence and the level ----------------------------------------------------------------------------

  /** Who this computer's holder serves, by caller kind (lane XC's C, the security review's ruling 1), failing closed:
   *  - the user on this computer and the core: as they are (the read-denied items stay no one's, `#fenced`);
   *  - another computer (a peer): its reads through the fence and the peer floor, its changes judged at the stricter of
   *    this computer's level and the call's, with the user's signed answer where it asks (`#judge`);
   *  - a plugin: the fence, which carries its grants (the plugin model's rule; `computers/api.ts`'s `files.*`);
   *  - a session: only a call this computer's own bot check judged (`call.here`, which only the driver makes): its
   *    reads meet that check's read refusals, and its only change is a transfer landing here, judged as the session's
   *    own Write of each path that lands (`landingsAllowed`); any other change is refused;
   *  - any other kind: refused. */
  #caller(call: HolderCall | undefined, ...paths: string[]): void {
    if (!call || typeof call.as !== "object" || call.as === null) throw new ContractError("invalid", "a tree call says whom it is for (`as`)");
    // Who may name the disk area is settled before any fence: only another computer's call gets a `disk/<Computer>/…` path, and the rest are told it isn't in the tree.
    if (call.as.kind !== "peer") {
      const disk = paths.find((p) => splitTreePath(p)?.area === "disk");
      if (disk !== undefined) throw new ContractError("invalid", `${disk} isn't in the folder tree (home/<Environment>/… or bots/<bot>/…)`);
    }
    switch (call.as.kind) {
      case "user": case "core": case "peer": case "plugin":
        return;
      case "session":
        // Its call judged by this computer's bot check (`here`), or the files of an MCP call this computer ran and judged
        // for it (`approved`, `computers/mcp.ts`'s `saveFiles`; in-process only, never from the link).
        if (isHereJudge(call.here) || call.approved === true) return;
        throw new ContractError("fenced", "a session reaches this environment's files through its own tools, judged at its level; this call wasn't", { computer: this.#o.name(), reason: "unjudged-session" });
      default:
        throw new ContractError("refused", "this environment's holder serves no such caller", { computer: this.#o.name(), reason: "unknown-caller" });
    }
  }

  /** A session's read here: its bot check's read refusals for each real path (the secret places, the fence, the
   *  privacy-guarded folders), as its own Read of the path meets them. */
  async #sessionRead(call: HolderCall, reals: readonly string[]): Promise<void> {
    // `approved`: in-process only, a call this computer already took for the session (an MCP call's files saved in its
    // own scratch folder); the fence still judges it.
    if (call.as.kind !== "session" || call.approved === true) return;
    if (!isHereJudge(call.here)) throw new ContractError("fenced", "a session's read here wasn't judged by this environment");
    await call.here.judge({ effect: "read", paths: reals, top: false });
  }

  /** A session's change here: its bot check's judgement of each real path, as its own Write of it (a write) is judged;
   *  a delete as a delete. In use, only a transfer's landing reaches here (after the command's one judgement; each
   *  entry again in `landingsAllowed`); the driver's judgement refuses any other (`botPathsJudge`). The files of an MCP
   *  call this computer ran and judged (`approved`) aren't judged again. */
  async #sessionChange(call: HolderCall, effect: "write" | "delete", reals: readonly string[]): Promise<void> {
    if (call.as.kind !== "session" || call.approved === true) return;
    if (!isHereJudge(call.here)) throw new ContractError("fenced", "a session's change here wasn't judged by this environment");
    await call.here.judge({ effect, paths: reals, top: false });
  }

  /** Whether a call's fence check before its open is still "just now" at the open: nothing between could have waited on
   *  a person. The user, the core and a plugin are never asked (`#judge`); a peer's mount request rides a write grant or
   *  never raises a card (`grant`, `noCard`); an `approved` call was judged before it came. A session's own check and a
   *  peer's change that may raise a card are fenced again at the open, as always. */
  #fencedJustNow(call: HolderCall): boolean {
    switch (call.as.kind) {
      case "user": case "core": case "plugin": return true;
      case "peer": return call.approved === true || call.grant !== undefined || call.noCard === true;
      default: return false;
    }
  }

  /** A run of a peer's writes (or reads) to one file, the way a live folder's copy sends them: the fence's verdict on the
   *  run's first call is reused by the next ones for at most `VERDICT_REUSE_MS` from that verdict, and only while all of
   *  this holds, else the fence is asked as always:
   *  - the same computer and session (`as.device`, `as.sessionId`), the same operation and the same real path;
   *  - the same file, by the identity read from the OPENED file's handle (`dev:ino`, `#confirmVerdict`; a file replaced
   *    under the path is fenced again before a byte goes through it);
   *  - the same settings by value (`#reuseSettings`): this computer's level and the call's, the person's read rules, the
   *    bots' folders, and no change the fence told of since;
   *  - only an allowed verdict, for a call that never raises a card (a mount's request: a write grant or `noCard`; a
   *    read, which is never judged); a refusal is never kept;
   *  - no change of a name through this holder since (`#namesChanged`: a move, removal, create, setattr, folder or link).
   *  The judge (`#judge`, a write grant's check) and the session's own check still run for every call. */
  #fenceOrKept(op: "read" | "write", r: Resolved, call: HolderCall, laps?: Laps, path?: string): { key?: string; settings?: string; kept?: KeptVerdict; at: number } {
    const key = this.#reuseKey(call, op, r.real);
    const settings = key === undefined ? undefined : this.#reuseSettings(call);
    if (settings === undefined) return this.#fenceNow(op, r, call, laps);
    const held = key === undefined ? undefined : this.#verdicts.get(key);
    const kept = held !== undefined && held.settings === settings && performance.now() - held.at <= VERDICT_REUSE_MS ? held : undefined;
    if (kept === undefined) this.#fenced({ op, path: r.real }, call, laps);
    // Measured only: 1 for a call served from a kept verdict, 0 otherwise, so the summary's mean of it (printed in ms like
    // every phase) is the share of calls that reused one.
    laps?.phases.push(["kept", kept === undefined ? 0 : 1]);
    if (laps !== undefined) {
      // Measured only: why a call found no kept verdict, as one 0-or-1 phase per class on every call that may reuse one (a
      // summary's mean is each class's share); under the trace seam, a miss's full reason as a line of its own.
      const why = kept === undefined ? this.#missWhy(key!, held, settings, path) : undefined;
      for (const c of MISS_CLASSES) laps.phases.push([c, why?.cls === c ? 1 : 0]);
      for (const c of MISS_BY) laps.phases.push([c, why?.by?.includes(c) === true ? 1 : 0]);
      if (why !== undefined && mountTraceOn) mountTrace(`holder verdict miss: ${op} ${why.detail}`);
      // The same for a write as a `split` line (row 175's split summary prints each name's mean, the share of writes).
      if (op === "write" && mountTraceOn) mountTrace(`split verdicts: kept ${kept === undefined ? 0 : 1}, ${laps.phases.slice(-(MISS_CLASSES.length + MISS_BY.length)).map(([n, v]) => `${n} ${v}`).join(", ")}`);
    }
    return { key: key!, settings, ...(kept === undefined ? {} : { kept }), at: performance.now() };
  }

  /** The fence asked as always, nothing kept. */
  #fenceNow(op: "read" | "write", r: Resolved, call: HolderCall, laps?: Laps): { at: number } {
    this.#fenced({ op, path: r.real }, call, laps);
    laps?.phases.push(["kept", 0]);
    return { at: performance.now() };
  }

  /** After the open: a kept verdict holds only for the file it was given for, at the real path it was given for; else the
   *  fence is asked now, before anything is read or written (the handle closed if it refuses). An allowed verdict the
   *  fence gave for this call is kept for the run. */
  async #confirmVerdict(v: { key?: string; settings?: string; kept?: KeptVerdict; at: number }, op: "read" | "write", r: Resolved, call: HolderCall, seen: Opened, fh: fsp.FileHandle): Promise<void> {
    let at = v.at;
    if (v.kept !== undefined) {
      if (seen.real === r.real && seen.id === v.kept.id) return;
      try {
        this.#fenced({ op, path: r.real }, call);
      } catch (e) {
        await fh.close().catch(() => {});
        throw e;
      }
      at = performance.now();
    }
    if (v.key === undefined || v.settings === undefined || seen.id === undefined || seen.real !== r.real) return;
    if (this.#verdicts.size >= VERDICT_REUSE_MAX) { this.#keptEnded("full"); this.#verdicts.clear(); }
    this.#verdicts.set(v.key, { id: seen.id, at, settings: v.settings });
  }

  /** The key a call's fence verdict is kept under, or undefined when it is never kept (`#fenceOrKept`). */
  #reuseKey(call: HolderCall, op: "read" | "write", real: string): string | undefined {
    const as = call.as;
    if (as.kind !== "peer" || typeof as.device !== "string" || typeof as.sessionId !== "string") return undefined;
    if (op === "write" && call.approved !== true && call.grant === undefined && call.noCard !== true) return undefined;
    return JSON.stringify([as.device, as.sessionId, op, real]);
  }

  /** The settings a kept verdict was given under, by value; undefined (nothing kept, the fence asked as always) when they
   *  can't be read. */
  #reuseSettings(call: HolderCall): string | undefined {
    let rules: PersonReadRules | undefined;
    try { rules = this.#o.personReads?.(); } catch { return undefined; }
    const bots = this.#o.mossHome === undefined ? [] : [...botFolders(this.#o.mossHome)].sort();
    return JSON.stringify([this.#fenceGen, this.#o.level?.(call.actor) ?? null, call.level ?? null, rules?.signature ?? null, rules?.unreadable ?? null, bots, call.actor ?? null]);
  }

  /** A name changed through this holder: no kept verdict outlives it. `op`, `call` and `paths` are for the measurement
   *  only (`#keptEnded`). */
  #namesChanged(op: string, call: HolderCall, paths: readonly string[]): void {
    if (this.#verdicts.size > 0 && (this.#o.phases !== undefined || mountTraceOn)) {
      const as = call.as as { kind: string; device?: unknown; sessionId?: unknown };
      this.#keptEnded(`${op} by a ${as.kind}`, paths, { op, kind: as.kind, device: as.device, session: as.sessionId });
    }
    this.#verdicts.clear();
    this.closeKept();
  }

  /** Measured only: every kept verdict about to be cleared remembers what ended it (a holder call by a caller kind, with
   *  the tree paths it changed; the fence's change signal; the map full), for the next call of its key (`#missWhy`). */
  #keptEnded(why: string, paths?: readonly string[], by?: { op: string; kind: string; device?: unknown; session?: unknown }): void {
    if (this.#o.phases === undefined && !mountTraceOn) return;
    if (this.#endedBy.size > VERDICT_REUSE_MAX * 4) this.#endedBy.clear();
    for (const key of this.#verdicts.keys()) this.#endedBy.set(key, { why, ...(paths === undefined ? {} : { paths }), ...(by === undefined ? {} : { by }) });
  }

  /** Measured only: why a call found no kept verdict to reuse: `missFirst` (none was kept for its key, or it was dropped
   *  unmeasured), `missExpired` (older than VERDICT_REUSE_MS), `missSettings` (which part differs, in the detail), a
   *  holder call's clear (`missAt` when a tree path it changed is at or above this call's path, `missElse` when elsewhere;
   *  which call by which caller kind, in the detail), `missFence` (the fence's change signal) or `missFull`. */
  #missWhy(key: string, held: KeptVerdict | undefined, settings: string, path: string | undefined): { cls: (typeof MISS_CLASSES)[number]; detail: string; by?: string[] } {
    if (held !== undefined) {
      if (held.settings !== settings) {
        const parts = ["fenceGen", "level", "callLevel", "rules", "unreadable", "bots", "actor"];
        let a: unknown[] = [], b: unknown[] = [];
        try { a = JSON.parse(held.settings) as unknown[]; b = JSON.parse(settings) as unknown[]; } catch { /* both are ours */ }
        const i = parts.findIndex((_, j) => JSON.stringify(a[j]) !== JSON.stringify(b[j]));
        return { cls: "missSettings", detail: `settings differ: ${parts[i] ?? "?"}` };
      }
      return { cls: "missExpired", detail: "expired" };
    }
    const ended = this.#endedBy.get(key);
    if (ended === undefined) return { cls: "missFirst", detail: "first" };
    this.#endedBy.delete(key);
    if (ended.why === "fence") return { cls: "missFence", detail: "ended by the fence's change signal" };
    if (ended.why === "full") return { cls: "missFull", detail: "ended as the kept verdicts were full" };
    const norm = (p: string) => (this.os === "windows" ? p.toLowerCase() : p).replace(/\/+$/, "");
    const mine = path === undefined ? undefined : norm(path);
    const at = mine !== undefined && (ended.paths ?? []).some((c) => { const n = norm(c); return mine === n || mine.startsWith(`${n}/`); });
    const by: string[] = [];
    if (ended.by !== undefined) {
      by.push(`missBy_${ended.by.op}`, `missBy_${ended.by.kind}`);
      let k: unknown[] = [];
      try { k = JSON.parse(key) as unknown[]; } catch { /* ours */ }
      if (ended.by.device !== undefined && k[0] === ended.by.device && k[1] === ended.by.session) by.push("missBySelf");
    }
    return { cls: at ? "missAt" : "missElse", detail: `ended by ${ended.why}${by.includes("missBySelf") ? " (the same session)" : ""}, ${at ? "at or above this path" : "elsewhere"}`, by };
  }

  /** Every caller but the user on this computer and the core meets the fence; a peer always (review N2). */
  #fenced(op: FenceOp, call: HolderCall, laps?: Laps): void {
    this.#oneSet(() => this.#fencedNow(op, call, laps));
  }

  /** `fn`, synchronous, with the fence's set worked out at most once however often it is asked for (`Fence.oneFencedSet`),
   *  then dropped: one check's scope, never across an await. A fence without such a scope works it out each time. */
  #oneSet<T>(fn: () => T): T {
    const fence = this.#o.fence;
    const out = fence?.oneFencedSet !== undefined ? fence.oneFencedSet(fn) : fn();
    if (typeof (out as { then?: unknown } | null | undefined)?.then === "function") throw new Error("a fenced-set scope is synchronous: it never spans an await");
    return out;
  }

  /** Whether `call` may read each of `count` real paths (`realOf(i)`), asked in order: judged `CHECK_CHUNK` at a time in one
   *  scope (`#oneSet`), so a chunk shares one fenced set. A path whose check threw throws the same when it is asked. */
  #readableEach(call: HolderCall, realOf: (i: number) => string, count: number): (i: number) => boolean {
    const verdicts: ({ ok: boolean } | { err: unknown })[] = [];
    return (i) => {
      if (verdicts[i] === undefined) {
        const to = Math.min(count, i + CHECK_CHUNK);
        this.#oneSet(() => {
          for (let j = i; j < to; j++) {
            try { verdicts[j] = { ok: this.#mayRead(realOf(j), call) }; } catch (err) { verdicts[j] = { err }; }
          }
        });
      }
      const v = verdicts[i]!;
      if ("err" in v) throw v.err;
      return v.ok;
    };
  }

  #fencedNow(op: FenceOp, call: HolderCall, laps?: Laps): void {
    const as = call.as;
    // Measured only: the fenced set worked out first, in this same one-set scope, so its build is timed as its own part
    // (whichever check asks first would build it otherwise); every check below gets the same set it would have built.
    let t = 0;
    if (laps !== undefined) {
      t = performance.now();
      this.#o.fence?.fencedSet();
      t = laps.part("fSet", t);
    }
    if (as.kind === "user" || as.kind === "core") {
      // The read-denied items (the run folder, the secrets file, key files…) are no one's through the tree, the user's
      // surfaces included: a paired phone or the web companion never reads them; the core reads them directly.
      for (const p of op.op === "move" ? [op.path, op.to] : [op.path]) {
        const item = this.#readDenied(p)?.path;
        if (item) throw new ContractError("fenced", `${item} is never read through the folder tree`, { computer: this.#o.name(), reason: "read-denied" });
      }
      return;
    }
    for (const p of op.op === "move" ? [op.path, op.to] : [op.path]) {
      // The same refusal as the fence's own `bot-memory` rule (lane B's #197), which says it at the OS's level too.
      if (!this.#memoryOk(p, as, op.op !== "read" && op.op !== "stat" && op.op !== "list")) {
        throw new ContractError("fenced", "a bot's memory is the bots' alone", { computer: this.#o.name(), reason: "bot-memory" });
      }
    }
    if (laps !== undefined) t = laps.part("fMemory", t);
    if (op.op === "write" || op.op === "delete" || op.op === "move") {
      for (const p of op.op === "move" ? [op.path, op.to] : [op.path]) this.#asciiUnderMossHome(p);
    }
    if (laps !== undefined) t = laps.part("fAscii", t);
    // The person's read rules, for whoever asks (a local bot, another computer's bot): a read of a ruled-out place says so in words.
    // A move or rename is judged on its SOURCE as a read: it would otherwise carry a ruled-out file to a name no rule names.
    if (op.op === "read" || op.op === "move") {
      const why = this.#personRefusal(op.path, op.op === "move", call);
      if (why !== undefined) throw new ContractError("fenced", why, { computer: this.#o.name(), reason: "person-read-rule" });
    }
    if (laps !== undefined) t = laps.part("fPerson", t);
    if (as.kind === "peer" && this.openLevel(call) === undefined) {
      const floor = { userHome: this.#o.home, mossHome: this.#o.mossHome ?? join(this.#o.home, MOSS_HOME_NAME), os: this.os };
      const writes = op.op === "write" || op.op === "delete" || op.op === "move";
      for (const p of op.op === "move" ? [op.path, op.to] : [op.path]) {
        const why = writes ? peerWriteRefusal(p, floor) : peerReadRefusal(p, floor);
        if (why !== undefined) throw new ContractError("fenced", `${why}: ${p}`, { computer: this.#o.name(), reason: "peer-floor" });
      }
    }
    if (laps !== undefined) t = laps.part("fFloor", t);
    // The peer floor was just asked above for these same paths, in this same synchronous check: not asked again.
    const verdict = this.#check(op, as, call, laps, as.kind === "peer");
    if (laps !== undefined) laps.part("fCheck", t);
    if (!verdict.allowed) {
      throw new ContractError("fenced", fencedOutText(as, verdict.path), { computer: this.#o.name(), reason: verdict.reason });
    }
  }

  /** The read-denied fenced item `real` is in, if any (`deny: "read-write"`), folded as the disk may. */
  #readDenied(real: string): FencedPath | undefined {
    const fence = this.#o.fence;
    if (!fence) return undefined;
    const p = foldPath(real, this.os);
    return fence.fencedSet().find((i) => i.deny === "read-write" && isInside(p, foldPath(i.path, this.os)));
  }

  #mayRead(real: string, call: HolderCall): boolean {
    if (call.as.kind === "user" || call.as.kind === "core") return this.#readDenied(real) === undefined;
    return this.#memoryOk(real, call.as, false) && this.#check({ op: "read", path: real }, call.as, call).allowed;
  }

  /** Tells lane H's sync that a real path changed, when it is in a bot's memory (the direct path calls this for what
   *  it places and lets go of). */
  changedAt(real: string): void {
    const at = this.#memoryAt(real);
    if (at) this.#o.memoryChanged?.(at.bot, at.rel);
  }

  /** The bot whose memory holds a real path, and the path in it. */
  #memoryAt(real: string): { bot: string; rel: string } | undefined {
    if (!this.#o.botsRoot || !this.#o.memoryChanged) return undefined;
    const root = this.#botsRoot();
    const rel = relative(root, real);
    if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return undefined;
    const [seg, folder, ...rest] = rel.split(sep);
    if (seg === undefined || folder === undefined || foldName(folder, this.os) !== MEMORY_FOLDER) return undefined;
    return { bot: pluginIdFromSegment(seg), rel: rest.join("/") };
  }

  /** The bots' folder's real path. Kept only once the folder exists: before that, its nearest folder that does is
   *  resolved and the rest joined on, every time, so a MOSS home behind a symlink compares right both before and
   *  after `bots/` is made (#254's review, should-fix 7). */
  #botsRoot(): string {
    if (this.#botsRootReal !== undefined) return this.#botsRootReal;
    const r = realOrNearest(this.#o.botsRoot!);
    if (r.exact) this.#botsRootReal = r.real;
    return r.real;
  }

  /** Whether `as` may reach a real path as far as bots' memories go. A bot's session or side thread: always here, its
   *  reach is the fence's alone (the owner's ruling of November 9 and its amendment: every bot reads and writes every
   *  bot's memory; lane C's `homeAllows` and the fence's own `bot-memory` rule judge it), so the tree adds no deny that
   *  would still block it. Anyone else: nothing inside `<bots>/<bot>/memory/`, and for a change (`change`) not the
   *  bots' folder itself or a bot's whole folder, which hold memories. Names compare folded, as the disk may. Anything
   *  else is fine here. */
  #memoryOk(real: string, as: Caller, change: boolean): boolean {
    if (!this.#o.botsRoot) return true;
    if (memoryBotOf(as) !== undefined) return true;
    const fold = (p: string) => foldPath(p, this.os).replace(/\/+$/, "");
    const root = fold(this.#botsRoot());
    const p = fold(real);
    if (p !== root && !p.startsWith(`${root}/`)) return true;
    const names = p.slice(root.length).split("/").filter((n) => n !== "");
    if (names.length <= 1) return !change;
    return names[1] !== foldName(MEMORY_FOLDER, this.os);
  }

  /** Lane B's second wall (`nonAsciiAlias`): a name that isn't ASCII where MOSS names things under its home (its top
   *  level, and any folder there that holds a fenced item) is refused, whatever a disk might fold it to. A bot's memory
   *  notes and a plugin's assets may have any name. */
  #asciiUnderMossHome(real: string): void {
    if (!this.#o.mossHome) return;
    // The home's real path, as the paths it is compared with are (`/var` is `/private/var` on a Mac).
    let home = this.#mossHomeReal;
    if (home === undefined) {
      const r = realOrNearest(this.#o.mossHome);
      if (r.exact) this.#mossHomeReal = r.real;
      home = r.real;
    }
    if (nonAsciiAlias(real, this.#o.fence?.fencedSet() ?? [], home, this.os)) {
      throw new ContractError("fenced", `names MOSS keeps under its home are ASCII; ${basename(real)} isn't`, { computer: this.#o.name(), reason: "moss-home" });
    }
  }

  /** The ONLY place under the MOSS home a paired computer's call may read, and only its own: the files its earlier tool calls
   *  returned, which the engine saved in `<MOSS home>/peer-files/peer-<hash of ITS device>/` (`bots/peer-files.ts`). Without it
   *  the other computer's bot is handed the path of a result it cannot read (a peer's fence context has no open access, so
   *  the MOSS home's read-deny applies to everything under it). The folder is computed here from the AUTHENTICATED caller's
   *  device (`call.as.device`, the link's own), never from the path's text; the asked path (already a real path) must lie in
   *  that one folder (compared folded, as the disk does), and the folder itself must be a real folder with no link on its way.
   *  A read or a stat of a file in it, and a listing or a stat of the folder: never a write, a delete or a move, and nothing
   *  else of `peer-files/` or of the MOSS home. Bots and sessions are not touched by this. */
  #peerOwnRead(op: FenceOp, device: string): string | undefined {
    if (op.op !== "read" && op.op !== "stat" && op.op !== "list") return undefined;
    const home = realOrNearest(this.#o.mossHome ?? join(this.#o.home, MOSS_HOME_NAME)).real;
    const folder = peerFilesDir(home, device);
    try {
      if (foldPath(blocking("tree holder: peer files real path", () => realpathSync.native(folder)), this.os) !== foldPath(folder, this.os)) return undefined;
    } catch {
      return undefined;
    }
    const p = foldPath(op.path, this.os);
    const f = foldPath(folder, this.os);
    const ok = p === f ? op.op !== "read" : isInside(p, f) && !p.slice(f.length + 1).split("/").includes("..");
    return ok ? folder : undefined;
  }

  /** The fence's verdict, as is and folded (review B1): refused when either refuses. */
  #check(op: FenceOp, as: Caller, call?: HolderCall, laps?: Laps, floorAsked = false): FenceVerdict | PersonRuleVerdict {
    return this.#oneSet(() => this.#checkNow(op, as, call, laps, floorAsked));
  }

  /** `laps` (measured only): the check's own parts, inside the fence phase's `fCheck`. `floorAsked`: `#fencedNow` asked the
   *  peer floor for these same paths a moment ago in the same synchronous check (and threw had it refused). */
  #checkNow(op: FenceOp, as: Caller, call?: HolderCall, laps?: Laps, floorAsked = false): FenceVerdict | PersonRuleVerdict {
    let t = laps === undefined ? 0 : performance.now();
    // Another computer's call: never more than a bot here (fence/peer-floor.ts, the same rule its Bash is held to): no
    // write, removal or move onto a place that runs later, and none of the user's secret places, read or written.
    const open = as.kind === "peer" && this.openLevel(call) !== undefined;
    if (as.kind === "peer" && !floorAsked && !open) {
      const floor = { userHome: this.#o.home, mossHome: this.#o.mossHome ?? join(this.#o.home, MOSS_HOME_NAME), os: this.os };
      const writes = op.op === "write" || op.op === "delete" || op.op === "move";
      for (const p of op.op === "move" ? [op.path, op.to] : [op.path]) {
        const why = writes ? peerWriteRefusal(p, floor) : peerReadRefusal(p, floor);
        // As the fence's own run-later kind (the verdict's closed list has no peer kind; `#fenced` says the real reason).
        if (why !== undefined) return { allowed: false, path: p, reason: "login-start" };
      }
    }
    if (laps !== undefined) t = laps.part("cFloor", t);
    // The person's read rules for every caller but the user and the core (`#fenced` says the real reason in words).
    if ((op.op === "read" || op.op === "move") && as.kind !== "user" && as.kind !== "core" && this.#personRefusal(op.path, op.op === "move", call) !== undefined) return { allowed: false, path: op.path, reason: "person-read-rule" };
    if (laps !== undefined) t = laps.part("cPerson", t);
    const fence = this.#o.fence;
    if (!fence) return { allowed: true };
    // Open at the level here: only what is no one's through the tree stays closed (the engine's own secrets file and run folder, `#readDenied`).
    if (open) {
      for (const p of op.op === "move" ? [op.path, op.to] : [op.path]) {
        const item = this.#readDenied(p);
        if (item !== undefined) return { allowed: false, path: item.path, reason: item.kind };
      }
      return { allowed: true };
    }
    // The caller's reach for the pattern items (`bot-memory`, `sessions-runtime`), as `Fence.forCaller` binds it, and
    // what only this computer's fence knows of it (a bot's workshop: the plugins it built, from this computer's records).
    let ctx = fence.contextFor?.(as) ?? fenceContextFor(as);
    // THE ONE exception to the MOSS home's read-deny for a peer (see `#peerOwnRead`): its own saved files. It lifts that deny for
    // that one folder only: the rest of the fence (the fenced kinds, the patterns, the aliases, the real-path forms) still judges.
    const own = as.kind === "peer" ? this.#peerOwnRead(op, as.device) : undefined;
    if (own !== undefined) ctx = { ...ctx, peerFiles: own };
    if (laps !== undefined) t = laps.part("cCtx", t);
    const plain = fence.check(op, ctx);
    if (laps !== undefined) t = laps.part("cFence", t);
    if (!plain.allowed) return plain;
    const fold = (p: string) => foldPath(p, this.os);
    const set = fence.fencedSet().map((item) => ({ ...item, path: fold(item.path) }));
    if (laps !== undefined) t = laps.part("cFoldSet", t);
    // The caller here too, for the workshop alone: without the MOSS home the pattern items and the home's own allows
    // aren't judged in this pass (the plain one above did).
    const folded = fenceJudge(set, op.op === "move" ? { ...op, path: fold(op.path), to: fold(op.to) } : { ...op, path: fold(op.path) }, { os: this.os, caller: ctx });
    if (laps !== undefined) laps.part("cFolded", t);
    if (folded.allowed) return folded;
    // Name the item as the fence does, not folded.
    const item = fence.fencedSet().find((i) => fold(i.path) === folded.path);
    return { ...folded, path: item?.path ?? folded.path };
  }

  /** A peer's change, at the stricter of this computer's level and the call's (`judge.ts`, R1): the reviewer passes
   *  what isn't risky at `ask-risky`; the rest needs the user's signed answer bound to exactly it (N2). */
  /** `reals`: every real path the change makes (both ends of a move, a link's landing), for a mount's write grant. */
  async #judge(call: HolderCall, change: TreeChange, effect: "edit" | "delete" | "move", reals?: readonly string[]): Promise<void> {
    // By caller kind, failing closed (`#caller` names each kind's rule).
    switch (call.as.kind) {
      case "user": case "core": case "plugin":
        return;
      case "session":
        // Only a transfer's landing here (its destination, a copy or a move's): judged entry by entry where it lands.
        // Each path it changes is judged where the change is made (`#sessionChange`, `landingsAllowed`).
        if (call.approved === true || isHereJudge(call.here)) return;
        throw new ContractError("fenced", "a session's change here wasn't judged by this environment");
      case "peer":
        break;
      default:
        throw new ContractError("refused", "this environment's holder serves no such caller");
    }
    // A mount's request under a write grant settled before its command (`mount-grants.ts`): the grant alone, never a
    // reviewer or a card; the fence and the peer floor have judged the paths already.
    if (call.grant !== undefined) return this.mountGrants.check(call.grant, call.as, reals ?? [], effect, holderLevel(call.as, this.#o.level?.(call.actor), call.actor), call.level);
    if (call.level === undefined) throw new ContractError("invalid", "a peer's change says its level");
    const open = this.openLevel(call);
    if (open === "automatic") return;
    if (open !== undefined) {
      // As a bot's own file tools here: at accept edits an ordinary file at once, at ask if risky one in the folders a bot's own shell writes here; a delete, a place
      // that keeps keys or runs later and, at ask if risky, any other file once the reviewer has read it.
      const floor = this.peerFloor, at = reals ?? [];
      const careful = effect === "delete" || at.length === 0 || at.some((p) => peerWriteRefusal(p, floor) !== undefined || this.#o.fence?.check({ op: "write", path: p }, this.#o.fence.contextFor?.(call.as) ?? fenceContextFor(call.as)).allowed === false);
      const own = open === "ask-risky" ? this.#o.peerEditRoots?.(open) ?? [] : undefined;
      const elsewhere = own !== undefined && !at.every((p) => own.some((r) => pathWithin(p, r, this.os)));
      await judgeOpenPeer(open, !careful && !elsewhere, {
        computer: this.#o.name(), method: change.method, params: change.params, as: call.as, now: this.#o.clock.now(), answers: this.#answers,
        ...(call.answer ? { answer: call.answer } : {}),
        ...(this.#o.reviewer ? { reviewer: (c: { computer: string; as: Caller }) => this.#reviewed(call, change, () => reviewerFor(this.#o.reviewer!, call)({ ...change, computer: c.computer, as: c.as, open: {} })) } : {}),
      });
      return;
    }
    // At accept edits the level lets an edit through only inside the folders a bot's own shell writes here with no card (the same rule as a local bot's file
    // tools); outside them it is judged as one that always asks (the user's signed answer, bound to this call), as it is at ask.
    let judged = effect;
    const roots = this.#o.peerEditRoots;
    const real = reals ?? [];
    if ((effect === "edit" || effect === "move") && roots !== undefined && real.length > 0 && strictestLevel([holderLevel(call.as, this.#o.level?.(call.actor), call.actor), call.level]) === "accept-edits") {
      const inside = roots("accept-edits");
      if (!real.every((p) => inside.some((r) => pathWithin(p, r, this.os)))) judged = "delete";
    }
    await judgePeer({
      computer: this.#o.name(), ownLevel: this.#o.level?.(call.actor), actor: call.actor, callLevel: call.level, effect: judged,
      method: change.method, params: change.params, as: call.as, now: this.#o.clock.now(), answers: this.#answers,
      ...(call.answer ? { answer: call.answer } : {}),
      ...(this.#o.reviewer ? { reviewer: (c: { computer: string; as: Caller }) => this.#reviewed(call, change, () => reviewerFor(this.#o.reviewer!, call)({ ...change, computer: c.computer, as: c.as })) } : {}),
    });
  }

  /** The reviewer's word on a peer's change, once for a transfer: it is asked about first and then carried out, and the reviewer would be asked the
   *  same words both times. A pass given ahead is taken by the next call that is the same in everything the reviewer was shown (who asks, for which
   *  session, both paths, copy or move), one time, for as long as a person's answer to it would be. The level is read anew at each. */
  async #reviewed<V extends string>(call: HolderCall, change: TreeChange, ask: () => Promise<V>): Promise<V | "safe"> {
    if (change.method !== TREE_TRANSFER || call.as.kind !== "peer") return ask();
    const key = canonicalJson([call.as.device, call.as.sessionId ?? null, change.params]), now = this.#o.clock.now();
    for (const [k, at] of this.#passedAhead) if (now - at > SIGNED_ANSWER_MAX_AGE_MS) this.#passedAhead.delete(k);
    if (call.ahead !== true && this.#passedAhead.delete(key)) return "safe";
    const verdict = await ask();
    if (call.ahead === true && verdict === "safe") this.#passedAhead.set(key, now);
    return verdict;
  }

  /** The file-id key from the store, asked at most every 30 s while it gives none (a locked store). */
  async #keyFromStore(): Promise<Uint8Array | undefined> {
    if (this.#fileIdKeyFrom === undefined) return undefined;
    // One ask at a time: the calls that come meanwhile (a listing's entries) wait for the same answer.
    if (this.#fileIdKeyAsk !== undefined) return this.#fileIdKeyAsk;
    const now = Date.now();
    if (now - this.#fileIdKeyTried < 30_000) return undefined;
    this.#fileIdKeyTried = now;
    this.#fileIdKeyAsk = this.#fileIdKeyFrom().catch(() => undefined).then((k) => {
      this.#fileIdKey = k;
      this.#fileIdKeyAsk = undefined;
      return k;
    });
    return this.#fileIdKeyAsk;
  }

  #treePath(path: string): string {
    return path.replace(/\/+$/, "");
  }

  async #statOf(treePath: string, real: string, st: Stats): Promise<FileStat> {
    const type = st.isFile() ? "file" : st.isDirectory() ? "dir" : st.isSymbolicLink() ? "symlink" : "other";
    let executable = false;
    if (type === "file") executable = this.os === "windows" ? await windowsExecutable(real, st) : (st.mode & 0o111) !== 0;
    const out: FileStat = { path: treePath, type, size: type === "file" ? st.size : 0, modifiedAt: Math.max(0, Math.floor(st.mtimeMs)), executable };
    const key = this.#fileIdKey ?? (await this.#keyFromStore());
    if (key === undefined) return out;
    // A number past 2^53 (NTFS file ids, some Linux file systems) loses bits in a plain stat: read it whole.
    const whole = Number.isSafeInteger(st.ino) && st.ino < 2 ** 53 ? st : await fsp.lstat(real, { bigint: true }).catch(() => undefined);
    return whole === undefined ? out : { ...out, id: fileIdOf(key, whole) };
  }
}

/** A file's id (tree 1.2): the holder's key over its device and inode, 63 bits, never 0; no raw inode number crosses. */
export function fileIdOf(key: Uint8Array, st: { dev: number | bigint; ino: number | bigint }): string {
  const v = createHmac("sha256", key).update(`${st.dev}:${st.ino}`).digest().readBigUInt64BE(0) & 0x7fff_ffff_ffff_ffffn;
  return (v === 0n ? 1n : v).toString();
}

/** The refusal for a file that isn't text, said the same way wherever it is met. */
export function notText(path: string, size: number): ContractError {
  return new ContractError("invalid", `${path} is not a text file (${size} bytes)`, { reason: "not_text", bytes: size });
}

/** Bytes as text for a caller that writes the text back or promises text: no NUL byte and valid UTF-8, or `notText`.
 *  `keepBom` keeps a leading BOM as U+FEFF, so a write of the text puts it back. */
export function strictText(bytes: Uint8Array, path: string, size: number, o: { cutStart?: boolean; cutEnd?: boolean; keepBom?: boolean } = {}): string {
  if (!isText(bytes, o.cutStart, o.cutEnd)) throw notText(path, size);
  let from = 0;
  if (o.cutStart) while (from < 3 && from < bytes.length && (bytes[from]! & 0xc0) === 0x80) from++;
  return new TextDecoder("utf-8", { ignoreBOM: o.keepBom === true }).decode(bytes.subarray(from), { stream: o.cutEnd === true });
}

/** Whether bytes read as text are text: no NUL byte, and valid UTF-8. A part of a file may start inside a character
 *  (`cutStart`: up to three continuation bytes are skipped) or end inside one (`cutEnd`: an unfinished last character
 *  is allowed); a whole file must be whole characters. */
export function isText(bytes: Uint8Array, cutStart = false, cutEnd = false): boolean {
  if (bytes.includes(0)) return false;
  let from = 0;
  if (cutStart) while (from < 3 && from < bytes.length && (bytes[from]! & 0xc0) === 0x80) from++;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(from), { stream: cutEnd });
    return true;
  } catch {
    return false;
  }
}

const WINDOWS_EXEC = /\.(exe|com|bat|cmd|ps1)$/i;

/** What the first bytes of files said, by path: kept while the file is the same one, unchanged. */
const shebangs = new Map<string, { of: string; script: boolean }>();
const SHEBANGS_MAX = 20_000;

/** Windows keeps no x bit. A file counts as executable by its extension, or by a `#!` line, as Git for Windows reads
 *  a script. A file with other names (hard links) is judged by its extension alone, so not even two of its bytes are
 *  read through this name (check 2's N1). A file is opened for it once, not at every look at its folder: on Windows nobody
 *  can replace a file while it is open, so each opening is a moment in which a person's own save of it would fail. */
async function windowsExecutable(real: string, st: Stats): Promise<boolean> {
  if (WINDOWS_EXEC.test(real)) return true;
  if (st.nlink > 1) return false;
  const of = `${st.ino}/${st.mtimeMs}/${st.size}`, known = shebangs.get(real);
  if (known?.of === of) return known.script;
  if (st.size < 2) return false;
  const fh = await fsp.open(real, FS.O_RDONLY).catch(() => null);
  if (!fh) return false;
  let script: boolean;
  try {
    const b = new Uint8Array(2);
    const { bytesRead } = await fh.read(b, 0, 2, 0);
    script = bytesRead === 2 && b[0] === 0x23 && b[1] === 0x21;
  } finally {
    await fh.close();
  }
  if (shebangs.size >= SHEBANGS_MAX) shebangs.clear();
  shebangs.set(real, { of, script });
  return script;
}
