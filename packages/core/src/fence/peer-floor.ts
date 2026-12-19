// What another computer's call gets on this one (lane XC, the reader's floor for step 2: never more than a bot running
// here gets). One module for both doors a peer reaches this computer by, so they can't drift:
//
// * its FILE calls through the folder tree (`LocalHolder`): a write, delete or move that lands on a run-later place
//   (`runLaterByName`: every `.git`, the shells' start files, `.vscode`, `.claude`, `.mcp.json`, credential files, a
//   `.moss` outside the MOSS home, a fixed PATH folder…) or on one of the user's secret places (`SECRET_READ_PLACES`)
//   is refused, as a bot's file write there is refused before any card (bot-check); a read of a secret place is
//   refused, as a bot's Read is;
// * its BASH (`fencedExecutor`): the fenced process runs on a view of this computer's fence whose write roots are the
//   call's own fresh temp folder (`peerFence`), and — step 3b, the controller's rulings (A)–(D) — the folder it runs
//   in, but only where a bot here would write that folder too:
//   - by the holder's reviewer's "safe", at a level whose own shell roots (`levelShellRoots`, what `botSandboxSettings`
//     draws: the home's ordinary top-level folders at accept edits, the home at fully automatic) cover it, as a bot
//     here writes them with no card;
//   - by the person's yes to the holder's card, as a one-call RequestAccess grant (its never-given checks);
//   - never at all for a folder RequestAccess never gives (the home, its Library or Applications, one holding the MOSS
//     home or a PATH folder, a sensitive place), a run-later or secret place, or a name a glob would misread;
//   - on macOS and Linux. On Linux MOSS's own bubblewrap holds a place by its path at the start, so a planted repo
//     could take a renamed `.git`'s path (the review's blocker on 24516c887); a call given its folder there runs under
//     the agent runtime's own sandbox instead, which holds the names by identity as for a local bot
//     (fence/peer-folder-linux.ts). On Windows the fence stamps what exists, and the folder is checked by identity before
//     and after the run (fence/peer-folder-windows.ts, docs/windows-peer-folder.md), as Linux's rule.
//   Inside it, exactly the local bot sandbox's denies (`shellRunLaterDenies`: `.git` by the level the call was let through at,
//   the hooks and config of the repositories there below fully automatic and none at it, the run-later names, `*.app`, the PATH folders, what the repos' configs name) and the user's
//   secret places, read and write, as globs from `/` (Seatbelt's on macOS, the runtime's walk on Linux).
//   Nothing the asking computer sends widens it: its level, its answer and its bot are the holder's to judge.
import { join, posix, win32 } from "node:path";
import type { Level, Os } from "@waifucave/moss-protocol";
import { secretReadPlaces, type Fence, type FenceContext, type SandboxPolicy } from "../contracts/fence";
import { pathClass, type PathClass } from "../approvals/ordinary-paths";
import { outsideFolderVerdict, type OutsideDeps } from "../approvals/outside-folders";
import { neverGiven } from "../approvals/request-access";
import { CONTROL, ordinaryTopFolders, runLaterByName, shellRunLaterDenies, shellRunLaterLookOffLoop } from "./sandbox-settings";
import { secretPlaceOf } from "./secret-reads";
import { pathWithin } from "./fold";

export interface PeerFloorOptions {
  /** The user's home folder here. */
  userHome: string;
  /** The MOSS home here. */
  mossHome: string;
  os: Os;
}

/** What the never-list of a folder outside the home's ordinary folders needs (`outsideFolderVerdict`): the same reads a bot's RequestAccess makes here. */
export interface PeerOutsideDeps {
  /** R1's class of paths on this computer's disk (`pathsClassOnDisk`). */
  pathClass(paths: readonly string[]): PathClass;
  /** A sentence when the person's own read rules forbid the folder, else undefined. */
  personRule?(real: string): string | undefined;
  /** Tests: the never-list's disk reads. */
  disk?: Pick<OutsideDeps, "mountPoint" | "foldsCase" | "networkShare" | "scanComplete" | "mossHomes" | "identityOf" | "volumeRoot">;
}

/** What a peer's folder is judged against here, besides the homes: the folders on the user's PATH now. */
export interface PeerFolderOptions extends PeerFloorOptions {
  pathFolders: readonly string[];
  /** With it, a folder outside the ordinary ones is judged as a bot's RequestAccess judges it here (never-list, shares and large folders, a card
   *  below fully automatic) instead of refused; without it, as before. macOS and Linux only: Windows follows when its local rule allows. */
  outside?: PeerOutsideDeps;
  /** A folder's entries, for tests (`ordinaryTopFolders`). */
  list?: (dir: string) => readonly { name: string; isDirectory(): boolean; isSymbolicLink(): boolean }[];
}

/** Why a peer may not write, remove or move `real` here (a real, absolute path), or undefined. */
export function peerWriteRefusal(real: string, o: PeerFloorOptions): string | undefined {
  if (runLaterByName(real, o)) return "another environment's call never writes a place that runs later (a .git, a shell's start file, an editor's or agent's settings, a credential file)";
  return peerReadRefusal(real, o);
}

/** Why a peer may not read `real` here, or undefined: the user's secret places. */
export function peerReadRefusal(real: string, o: PeerFloorOptions): string | undefined {
  const cls = secretPlaceOf(real, { userHome: o.userHome, os: o.os, cwd: o.userHome });
  return cls === undefined ? undefined : `another environment's call never reaches the user's secret places (${cls})`;
}

/** How a peer's command was let through here (`judgePeer`): by the level alone (fully automatic), as a read-only
 *  command (ask for risky actions and accept edits, the bot check's own rule), by the reviewer's "safe", or by the
 *  person's signed answer. */
export type PeerPassBy = "level" | "read-only" | "reviewer" | "answer";

/** What the folder a peer's command runs in gets: write access, none (with why, for the tool result), or the card
 *  first (at the asking levels, a command the reviewer passed whose folder the level's roots don't cover). */
export type PeerFolderDecision = { folder: string } | { why?: string } | { ask: string };

/** The shell's write roots a bot's command has here at `level` with no card and no grant, besides its own folders and
 *  temp (`botSandboxSettings`): the home's ordinary top-level folders at accept edits, the whole home at fully
 *  automatic, none below. */
export function levelShellRoots(level: Level, o: PeerFolderOptions): string[] {
  if (level === "automatic") return [o.userHome];
  if (level === "accept-edits") return ordinaryTopFolders(o.userHome, { os: o.os, mossHome: o.mossHome, pathFolders: o.pathFolders, ...(o.list ? { list: o.list } : {}) });
  return [];
}

/** A glob's own characters: a folder named with one would be misread inside the denies drawn under it. */
const GLOB_CHARS = /[*?[\]{}]/;

/** The spelling checks of a folder a peer's command runs in: absolute, its own real path (no `..`, `.`, doubled or trailing separator), no control or glob characters. */
function peerFolderShape(real: string, o: PeerFolderOptions): string | undefined {
  if (!posix.isAbsolute(real) && o.os !== "windows") return `${real} isn't an absolute folder`;
  // The checks compare spellings: a `..`, a `.` or a doubled separator would stand for another folder than it
  // reads as (`~/Projects/..` is the home). The holder passes a real path; anything else is refused, not mended.
  const p = o.os === "windows" ? win32 : posix;
  if (p.normalize(real).replace(/[\\/]+$/, "") !== real.replace(/[\\/]+$/, "") || /[\\/]+$/.test(real)) return `${real} isn't a folder's real path`;
  if (CONTROL.test(real) || GLOB_CHARS.test(real)) return `${real} has characters (control or glob ones) the sandbox's rules can't hold it by`;
  return undefined;
}

/** What a folder outside the ordinary ones gets: refused with the never-list's reason, or given (with a sentence when a card is needed at every level:
 *  a network share, a folder too large to look through). undefined when the folder is an ordinary one or this computer gives peers no such folder. */
export function peerOutsideVerdict(real: string, o: PeerFolderOptions): { refused: string } | { card?: string } | undefined {
  if (o.outside === undefined || o.os === "windows") return undefined;
  if (o.outside.pathClass([real]) === "ordinary") return undefined;
  const os = o.os === "macos" ? "macos" : "linux";
  const v = outsideFolderVerdict(real, {
    home: o.userHome, mossHome: o.mossHome, os, heldFolders: () => o.pathFolders, pathClass: o.outside.pathClass,
    ...(o.outside.personRule === undefined ? {} : { personRule: o.outside.personRule }),
    ...(o.outside.disk ?? {}),
  }, real);
  if (!v.ok) return { refused: v.say };
  return v.card === undefined ? {} : { card: v.card.say };
}

/** Why `real` (the real path of the folder a peer's command runs in) is never written by one, or undefined:
 *  RequestAccess's never-given checks (`neverGiven`), a sensitive place by the path classes, a run-later or secret
 *  place, or a name the denies' globs would misread. */
export function peerFolderRefusal(real: string, o: PeerFolderOptions): string | undefined {
  const shape = peerFolderShape(real, o);
  if (shape !== undefined) return shape;
  // Outside the ordinary folders, where this computer gives a bot's shell such a folder (macOS and Linux): its never-list decides, as for a bot.
  const outside = peerOutsideVerdict(real, o);
  if (outside !== undefined) return "refused" in outside ? outside.refused : peerWriteRefusal(real, o);
  // The same checks as a grant to a bot here; the Linux line is left out by asking them as macOS (whose compare folds
  // case: stricter), since on Linux only the wider levels' own roots reach here.
  const never = neverGiven(real, { home: o.userHome, mossHome: o.mossHome, pathFolders: () => o.pathFolders, os: o.os === "linux" ? "macos" : o.os });
  if (never !== undefined) return never;
  if (pathClass(join(real, "x"), { home: o.userHome, os: o.os, mossHome: o.mossHome, pathFolders: o.pathFolders }) !== "ordinary") {
    return `${real} is a sensitive place (a dot-folder, ~/Library, an app, a .git, a folder on the PATH, outside the home, or MOSS's own)`;
  }
  return peerWriteRefusal(real, o);
}

/** Whether `folder` is `root` or inside it, on this OS's compare. */
const within = (folder: string, root: string, os: Os) => pathWithin(folder, root, os);

/** What the folder a peer's command runs in gets (step 3b; the controller's rulings (A)–(D)). `holder` names this
 *  computer in the reasons; `verdict` is the reviewer's, asked at fully automatic (where no card is ever raised). */
export function peerFolderFor(o: {
  holder: string; folder: string; by: PeerPassBy; level: Level; readOnly: boolean;
  verdict?: "safe" | "risky" | "unavailable";
}, f: PeerFolderOptions): PeerFolderDecision {
  const { holder, folder } = o;
  const without = `so it ran without access to ${folder}`;
  // A read-only command reads where its sandbox reads, whatever its write roots: nothing to give, nothing to say.
  if (o.readOnly || o.by === "read-only") return {};
  // Linux (the review's blocker on 24516c887, lane XC): MOSS's own bubblewrap held a place by its path at the start, so
  // a planted repo could take a renamed `.git`'s path. A peer's call given its folder now runs under the agent
  // runtime's own sandbox (fence/peer-folder-linux.ts), which holds the names by identity, exactly as a local bot's
  // Bash; so the rule below is macOS's. Windows likewise (fence/peer-folder-windows.ts: Linux's rule, checked by identity).
  const refusal = peerFolderRefusal(folder, f);
  // A folder outside the ordinary ones, where this computer gives such a folder to a bot (macOS and Linux): as a bot's RequestAccess gets it. No card
  // at fully automatic on the reviewer's "safe" (a share or a folder too large to look through always asks), one card below it, never a place the
  // never-list refuses (its reason is this computer's own).
  const outside = peerFolderShape(folder, f) === undefined ? peerOutsideVerdict(folder, f) : undefined;
  if (outside !== undefined && "refused" in outside) return { why: `${outside.refused} It ran without access to ${folder}.` };
  if (refusal !== undefined) return { why: `${refusal}: another environment's command never writes there, ${without}` };
  const covered = outside === undefined && levelShellRoots(o.level, f).some((r) => within(folder, r, f.os));
  const asks = { ask: `${holder} needs the user's answer before a command from another environment writes ${folder}${outside !== undefined && "card" in outside && outside.card !== undefined ? ` (${outside.card})` : ""}` };
  switch (o.by) {
    case "answer":
      // The person's yes: a one-call RequestAccess grant.
      return { folder };
    case "reviewer":
      if (covered) return { folder };
      return asks;
    case "level": {
      // Fully automatic: never a card for an ordinary folder. The folder only on the reviewer's "safe", where the level's roots cover it. A folder
      // outside the ordinary ones: on "safe" too, with no card unless it is one that always asks; with no reviewer (or one that can't judge) the
      // command runs without it, and the sentence names the folder and the two ways to get it.
      if (outside !== undefined) {
        if (o.verdict !== "safe") {
          return { why: `${holder}'s reviewer didn't pass this command, so it ran without access to ${folder}. To work there, attach ${holder}'s folder, or put ${holder} one level below fully automatic: it then asks the person for ${folder} on a card.` };
        }
        if ("card" in outside && outside.card !== undefined) return asks;
        return { folder };
      }
      if (o.verdict === "unavailable") return { why: `${holder}'s reviewer couldn't judge this command, ${without}; at an asking level ${holder} would ask the person` };
      if (o.verdict !== "safe") return { why: `${holder}'s reviewer judged this command risky, ${without}; at an asking level ${holder} would ask the person` };
      if (!covered) return { why: `${folder} isn't a folder ${holder}'s own bots' commands write at fully automatic, ${without}` };
      return { folder };
    }
  }
}

/** What a peer's command under `folder` may not write, as `denyWrite` entries (macOS: Seatbelt holds them by pattern
 *  as each path opens; Linux: the agent runtime's sandbox, `peerFolderSpawnerLinux`): the local bot sandbox's own (`shellRunLaterDenies` for the folder, globs from `/`) and the
 *  user's secret places. */
export function peerFolderDenies(folder: string, f: PeerFolderOptions, level?: Level, heldLinks?: readonly string[]): string[] {
  // The level the call was let through at decides `.git` as it does for a local bot's command (`shellRunLaterDenies`).
  // `heldLinks` is the folder's held-link targets already worked out off the loop (`peerFolderLookOffLoop`), handed
  // over once: used as given, so this draw reads no link. Without it the draw looks itself, as before.
  const local = shellRunLaterDenies([folder], { userHome: f.userHome, mossHome: f.mossHome, os: f.os, pathFolders: f.pathFolders, ...(level === undefined ? {} : { level }), ...(heldLinks === undefined ? {} : { heldLinks }) });
  const secrets = secretReadPlaces(f.os, f.userHome).map((p) => p.path);
  return [...new Set([...local, ...secrets])];
}

/** The look `peerFolderDenies` makes for `folder`, made ahead off the event loop (`shellRunLaterLookOffLoop`): the
 *  denies drawn right after find it and walk nothing, and its held-link targets come back as a value to hand the draw
 *  (`peerFolderDenies`' `heldLinks`). A failure leaves the draw to look itself. */
export function peerFolderLookOffLoop(folder: string, f: PeerFolderOptions, level?: Level): Promise<string[] | undefined> {
  return shellRunLaterLookOffLoop([folder], { userHome: f.userHome, mossHome: f.mossHome, os: f.os, ...(level === undefined ? {} : { level }) }).catch(() => undefined);
}

/** The folder a peer's command may write, with what is held inside it. */
export interface PeerWriteFolder {
  path: string;
  denyWrite: readonly string[];
}

/** The fence a peer's command runs under: this computer's, its policy narrowed to `writeRoot` as the one write root
 *  (and `folder`, when the call's folder was given: step 3b), with the user's secret places read-denied and, inside
 *  the folder, its denies. Every other part (the fenced set, the closed doors, the MOSS home's default-deny, the
 *  network rule) is the fence's own. */
export function peerFence<F extends Pick<Fence, "policy">>(fence: F, writeRoot: string, o: PeerFloorOptions, folder?: PeerWriteFolder): F {
  const secrets = secretReadPlaces(o.os, o.userHome).map((p) => p.path);
  const policy = (ctx?: FenceContext): SandboxPolicy => {
    const base = fence.policy(ctx);
    return {
      ...base,
      allowWrite: folder === undefined ? [writeRoot] : [writeRoot, folder.path],
      denyWrite: folder === undefined ? base.denyWrite : [...new Set([...base.denyWrite, ...folder.denyWrite])],
      denyRead: [...new Set([...base.denyRead, ...secrets])],
    };
  };
  return new Proxy(fence, {
    get(target, key) {
      if (key === "policy") return policy;
      // On the fence itself (its private fields and getters are its own, never the proxy's).
      const v = Reflect.get(target, key, target) as unknown;
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}
