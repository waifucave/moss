// `RequestAccess`, the core tool a bot asks with when its sandboxed shell commands need more than its level gives
// (§9.1, stage 2; the controller's ruling, option A): a folder to write to, or hosts to reach. The runtime takes a
// sandbox only when it opens, so a grant ends the runtime's turn once this call's result is in, and the driver goes
// on at once in a new one under the wider sandbox (`CoreToolResult.endTurn`), inside the same turn of the user's.
// Never `allowUnsandboxedCommands`: what is granted is a root of the same sandbox.
//
//   * A folder: an ordinary folder of the user's (R1's class: `pathClass`) gets a card "<bot> wants write access to
//     <folder> for shell commands", at every level below automatic and never the reviewer (it is judged as a delete is:
//     a card, its "always" a rule of that bot's), and the fence's rule 3 asks first for what it fences. A folder that
//     is not ordinary (another disk's project, `/srv/site`, `D:\work`, a dot-folder in the home) is given the
//     same way when it passes the never-list (`outsideFolderVerdict`: never the home or above, a root or whole disk,
//     a system folder, another account's home, the MOSS home, a PATH folder, ~/Library, a `.git`…), WITHOUT a card at
//     fully automatic (recorded, and counted only while the level is fully automatic), with the one card below it.
//     Whatever the never-list refuses is refused with no card, in a sentence that says which rule. A folder on a network
//     share, or one too large to look through for the hooks folders its repositories name, is asked on a card at EVERY
//     level (fully automatic too), and the card says why. The person is told of each no-card grant (one notice per turn,
//     `shell-grant-watch.ts`), and it ends at the next shell command once the level goes down.
//   * Hosts: already reachable at open levels. In the sandbox, refused without a card while the runtime can't filter by host (agent SDK 0.0.76 refuses a domain list,
//     and the whole network is never given): the SDK request is in docs/research/. Every unix socket stays out of
//     reach either way: the sandbox denies the network (macOS `(deny network*)`, Linux a new network namespace and
//     `socket(AF_UNIX)` refused by seccomp), whatever folder is granted.
import { lstatSync, readdirSync, realpathSync, type Dirent } from "node:fs";
import { stat } from "node:fs/promises";
import { basename, dirname, join, resolve, win32 } from "node:path";
import type { Level, TurnOrigin } from "@waifucave/moss-protocol";
import type { ApprovalBroker } from "../contracts/approval-broker";
import type { BotSessionContext } from "../bots/service";
import type { CoreToolDef } from "../runtime-sdk/turn-loop/servers";
import { WINDOWS_DRIVE_HELP } from "../fence/win-network-drive";
import { NETWORK_DRIVE_SAID, uncPath } from "../agents/memory";
import { resolveSessionPath } from "./bot-check";
import type { MossApprovalRequest } from "./broker";
import type { PathClass } from "./ordinary-paths";
import type { SandboxGrants } from "./sandbox-grants";
import { shortFolder } from "./edit-folders";
import { plainOf, ruleKeyHash, shownCode } from "./strings";
import { CONTROL } from "../fence/sandbox-settings";
import { autoRunEntries } from "../contracts/fence";
import { missingFolderKind, missingFolderSentence, runLaterExtras } from "../fence/run-later";
import { outsideFolderVerdict, type OutsideDeps } from "./outside-folders";
import { nameInLine } from "./title-name";

export const REQUEST_ACCESS_TOOL = "RequestAccess";
/** What a network request is answered with while the runtime can't filter by host. */
export const NETWORK_UNSUPPORTED = "Shell commands can't reach the network yet: their sandbox has no way to let through only some hosts, and the whole network is never given to them. Use WebFetch or WebSearch to read the web, or ask the user to run the command.";

/** Whether `path` is a folder, or nothing yet (not a socket, a device, a file or a link to one). */
function folderOrNothing(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT";
  }
}
/** What a commit is told, in the description and in each refusal that names `.git`. */
export const GIT_IN_SANDBOX = "use git read commands here (status, log, diff); a commit, or anything else that writes .git, can't run in the sandbox and needs a command outside it, on its own card";

/** How far RequestAccess looks down a folder before its card: folders, and depth. */
const LOOK_DIRS_MAX = 5_000;
const LOOK_DEPTH_MAX = 8;
const LOOK_SKIPPED = new Set(["node_modules"]);

/** What a folder holds that the sandbox holds whatever is granted: its git repositories, apps and PATH folders,
 *  found by a bounded look down (`LOOK_DIRS_MAX` folders, `LOOK_DEPTH_MAX` deep); `complete` false past the bound. */
export function folderHolds(folder: string, pathFolders: readonly string[]): { repos: number; apps: number; pathFolders: number; complete: boolean } {
  let repos = 0, apps = 0, complete = true, left = LOOK_DIRS_MAX;
  const onPath = new Set(pathFolders);
  let paths = 0;
  const walk = (dir: string, depth: number) => {
    let entries: Dirent[];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    if (entries.some((e) => e.name.toLowerCase() === ".git")) repos++;
    else if (entries.some((e) => e.name === "HEAD") && entries.some((e) => e.name === "objects") && entries.some((e) => e.name === "config")) { repos++; return; }
    for (const e of entries) {
      if (!e.isDirectory() || e.isSymbolicLink() || e.name.toLowerCase() === ".git" || LOOK_SKIPPED.has(e.name)) continue;
      const at = join(dir, e.name);
      if (onPath.has(at)) paths++;
      if (e.name.toLowerCase().endsWith(".app")) { apps++; continue; }
      if (e.name.toLowerCase().endsWith(".git")) { repos++; continue; }
      if (--left < 0 || depth >= LOOK_DEPTH_MAX) { complete = false; continue; }
      walk(at, depth + 1);
    }
  };
  walk(folder, 0);
  return { repos, apps, pathFolders: paths, complete };
}

/** The card's line for what a folder holds, in plain words; undefined when it holds none of it. */
export function holdsLine(h: ReturnType<typeof folderHolds>): string | undefined {
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  const parts: string[] = [];
  if (h.repos > 0) parts.push(n(h.repos, "git repository", "git repositories"));
  if (h.apps > 0) parts.push(n(h.apps, "app", "apps"));
  if (h.pathFolders > 0) parts.push(n(h.pathFolders, "folder of commands on your PATH", "folders of commands on your PATH"));
  if (!h.complete) {
    // Only what is held by name wherever it sits is promised: past the bound, a repository kept under another name and
    // the hooks folder a repository's config names aren't looked for, so they aren't held (`shellRunLaterDenies`).
    return `It holds more than MOSS looked through (${LOOK_DIRS_MAX.toLocaleString("en-US")} folders${parts.length > 0 ? `; ${parts.join(", ")} so far` : ""}). `
      + "Shell commands still can't change any .git, any folder named *.git or *.app, the folders of commands on your PATH, or editor or tool settings in it. "
      + "Past what MOSS looked through, a git repository kept under another name, or a hooks folder a repository's settings point to, isn't protected.";
  }
  if (parts.length === 0) return undefined;
  return `It holds ${parts.join(", ")}: shell commands can't change their .git, the apps or those folders, or any editor or tool settings in it.`;
}

/** The most hosts one request names. */
export const REQUEST_ACCESS_HOSTS_MAX = 10;
const WHY_MAX = 500;

/** A host name as a request may give it: letters, digits and hyphens in dot-separated labels, at least two labels,
 *  a last label that isn't all digits; no scheme, port, path, `*`, address or `localhost`. */
export function validHost(raw: string): string | undefined {
  const h = raw.trim().toLowerCase().replace(/\.$/, "");
  if (h.length === 0 || h.length > 253) return undefined;
  const labels = h.split(".");
  if (labels.length < 2) return undefined;
  if (!labels.every((l) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(l))) return undefined;
  if (/^\d+$/.test(labels[labels.length - 1]!)) return undefined;
  return h;
}

export interface RequestAccessDeps {
  /** Whether the conversation's commands run with no sandbox (`fence/open-level.ts`). */
  open?: (ctx: BotSessionContext) => boolean;
  broker: Pick<ApprovalBroker, "request">;
  grants: SandboxGrants;
  /** R1's class of a folder on this computer (`pathsClassOnDisk` with the PATH's folders). */
  pathClass: (paths: readonly string[]) => PathClass;
  /** The home `~` stands for. */
  home: string;
  /** The session's level now: a routine's, else its computer's. */
  levelOf: (ctx: BotSessionContext) => Level | undefined;
  /** Whether the session's shell commands may already write `folder` (its level's sandbox: the home at accept edits). */
  writable?: (ctx: BotSessionContext, folder: string) => boolean;
  /** Made ready for `writable` off the event loop (the shell's sandbox's look for repositories), awaited before it. */
  writableReady?: (ctx: BotSessionContext) => Promise<void>;
  /** The folders on the user's PATH now (`pathFolders`): one, or a folder holding one at its top, is never granted. */
  pathFolders?: () => readonly string[];
  /** The MOSS home: a folder holding it is never granted. */
  mossHome?: string;
  /** Whether `real` is, or lies under, a place the sandbox holds whatever is granted: the run-later list (start files, login items, editor and tool settings) and the
   *  folders tools are run from (`HOME_PATH_FOLDERS`). Default: the fence's own list for this computer's home. */
  heldPlace?: (real: string) => boolean;
  /** The OS (default: this one's). */
  os?: "macos" | "linux" | "windows";
  /** The folders the person's shells run programs from, and their tool homes (`hostShellHeldFolders`): the never-list's PATH rule. Default: `pathFolders`. */
  heldFolders?: () => readonly string[];
  /** A sentence when the person's own read rules forbid a folder (lane BR's list: a person's rule always wins), else undefined. */
  personRule?: (real: string) => string | undefined;
  /** Whether a folder that isn't ordinary may be given (default: yes, judged by the never-list). */
  outside?: boolean;
  /** One plain line when a grant is made with no card (fully automatic), for the log: what was given, to which bot. */
  record?: (line: string) => void;
  /** Told of each folder given with no card (fully automatic), once the grant is made: the engine's notice for the person (`approvals/shell-grant-watch.ts`). */
  granted?: (ctx: BotSessionContext, folder: string) => void;
  /** Tests: the never-list's disk reads (a mount point, a disk that ignores case, a network share, a look that is cut short, another MOSS home, a folder's identity, a disk's top). */
  disk?: Pick<OutsideDeps, "mountPoint" | "foldsCase" | "networkShare" | "scanComplete" | "mossHomes" | "identityOf" | "volumeRoot">;
}

function realOrSelf(p: string): string {
  try { return realpathSync(p); } catch { return p; }
}

/** Takes a shell folder back from one bot (the person's, from wherever a person sees a bot's grants): the grant now
 *  and the saved "always" rule of the broker that would give it again. Returns how many grants and rules went. */
export function revokeShellFolder(deps: { grants: SandboxGrants; broker: { forgetSaved(keyHash: string, bot: string): number } }, bot: string, folder: string): { grants: number; rules: number } {
  const real = (() => { try { return realpathSync(folder); } catch { return folder; } })();
  return { grants: deps.grants.revoke(bot, real), rules: deps.broker.forgetSaved(ruleKeyHash(`access:write(${real})`), bot) };
}


/** A name with hidden or control characters can't be shown on a card as it is: never given, whatever the level. */
export function hiddenNameRefusal(real: string): string | undefined {
  return CONTROL.test(real) || shownCode(real) !== real || plainOf(real) !== real
    ? `That folder's name has hidden or control characters, so it can't be shown on a card as it is: shell commands never get it.` : undefined;
}

/** Why a folder is never given to shell commands, before its class is asked: undefined when nothing here says so.
 *  Another computer's command gets a folder by the same checks (fence/peer-floor.ts `peerFolderRefusal`). */
export function neverGiven(real: string, deps: Pick<RequestAccessDeps, "home" | "pathFolders" | "mossHome" | "os">): string | undefined {
  const hidden = hiddenNameRefusal(real);
  if (hidden !== undefined) return hidden;
  // macOS and Windows open a name in any case.
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const norm = (s: string) => s.replace(/\\/g, "/");
  const inside = (a: string, root: string) => same(norm(a), norm(root)) || norm(a).toLowerCase().startsWith(norm(root).toLowerCase().replace(/\/$/, "") + "/");
  const homes = [...new Set([deps.home, realOrSelf(deps.home)])];
  if (homes.flatMap((h) => [h, join(h, "Applications"), join(h, "Library")]).some((f) => same(real, f))) return `${real} is your home, your apps or your Library: shell commands never get write access to it.`;
  if (deps.mossHome !== undefined && inside(deps.mossHome, real)) return `${real} holds MOSS's own folder: shell commands never get write access to it.`;
  for (const f of deps.pathFolders?.() ?? []) {
    if (same(f, real) || same(dirname(f), real)) return `${real} is, or holds at its top, a folder of commands on your PATH: shell commands never get write access to it.`;
  }
  return undefined;
}

/** What is said of a place no grant opens, with no card: the way that does work is one command outside the sandbox, which the user approves each time. */
export function heldPlaceAnswer(real: string): string {
  return `Shell commands can't be let into ${real}: it is a start-up place or a folder your tools are run from, and shell commands never get write access there, whatever is granted. Run that one command again with dangerouslyDisableSandbox: true; the user approves each such command on its own card.`;
}

/** The default `heldPlace`: an entry of the run-later list for this computer's home, or a place inside a folder entry. */
function existsAt(p: string): boolean { try { lstatSync(p); return true; } catch { return false; } }

function heldByList(real: string, deps: Pick<RequestAccessDeps, "home" | "os">): boolean {
  const os = deps.os ?? (process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux");
  const fold = (x: string) => (os === "linux" ? x : x.toLowerCase());
  const r = fold(real);
  let entries: ReturnType<typeof autoRunEntries> = [];
  try { entries = autoRunEntries(os, deps.home, os === (process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux") ? runLaterExtras(os, deps.home) : {}); } catch { return false; }
  const home = fold(deps.home);
  // mq-18: also the folder ABOVE a held name (`~/go` above `~/go/bin`): with the first missing folder above a held name denied, a grant of it would be a dead end too.
  // A folder ABOVE a held name counts only while it is missing (mq-18, macOS: its first missing folder is denied); one that exists is the person's to grant.
  return entries.some((e) => { const p = fold(e.path); return r === p || (!e.file && (r.startsWith(`${p}/`) || r.startsWith(`${p}\\`))) || (os === "macos" && r !== home && p.startsWith(`${r}/`) && !existsAt(real)); });
}

/** A folder that is missing and sits above a held place (macOS: its first missing folder is denied, so nothing can make it from inside). */
function missingAboveHeld(real: string, deps: Pick<RequestAccessDeps, "home" | "os">): boolean {
  const os = deps.os ?? (process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux");
  if (os !== "macos" || real === deps.home || existsAt(real)) return false;
  let entries: ReturnType<typeof autoRunEntries> = [];
  try { entries = autoRunEntries(os, deps.home, os === (process.platform === "darwin" ? "macos" : "linux") ? runLaterExtras(os, deps.home) : {}); } catch { return false; }
  const r = real.toLowerCase();
  const inside = entries.some((e) => { const p = e.path.toLowerCase(); return r === p || (!e.file && r.startsWith(`${p}/`)); });
  return !inside && entries.some((e) => e.path.toLowerCase().startsWith(`${r}/`));
}

/** What a folder that is no ordinary folder is called on its card: where it is, in the person's words. */
function outsideWhere(real: string, home: string): string {
  const inHome = real === home || real.startsWith(`${home}/`) || real.startsWith(`${home}\\`);
  if (inHome) return "a hidden folder in your home";
  if (/^\/(Volumes|mnt|media|run\/media)\//.test(real)) return "another disk";
  const drive = /^[A-Za-z]:/.exec(real)?.[0].toLowerCase();
  if (drive !== undefined && drive !== /^[A-Za-z]:/.exec(home)?.[0].toLowerCase()) return "another disk";
  return "not in your home";
}

/** The sentence for a place that is no ordinary folder on a system whose fence this tool doesn't open it on (Windows). */
function sensitiveSentence(real: string): string {
  return `${real} is a sensitive place (a dot-folder, ~/Library, an app, a .git, a folder on the PATH, outside your home, or MOSS's own): shell commands never get write access there. Use Write or Edit, which ask when they need to; for a repository, ${GIT_IN_SANDBOX}.`;
}

function outsideDeps(deps: RequestAccessDeps, os: "macos" | "linux" | "windows"): Parameters<typeof outsideFolderVerdict>[1] {
  return {
    home: deps.home, os, pathClass: deps.pathClass,
    ...(deps.mossHome === undefined ? {} : { mossHome: deps.mossHome }),
    heldFolders: deps.heldFolders ?? deps.pathFolders ?? (() => []),
    ...(deps.personRule === undefined ? {} : { personRule: deps.personRule }),
    ...(deps.disk ?? {}),
  };
}

function fail(text: string): { text: string; isError: true } {
  return { text, isError: true };
}

/** What came of asking for a folder: open now (`granted` the folder, when this call opened it; without it, it was open already), or not, and why in one plain text.
 *  `answered`: a card, a rule or a level decided it, not a place no grant opens. */
export type FolderAnswer = { ok: true; granted?: string; say: string } | { ok: false; say: string; answered: boolean };

/** One folder asked for a bot's shell commands: the checks, the card or (fully automatic) none, and the grant. The one door, whether the bot asks (`RequestAccess`) or a
 *  command was stopped there (`stopped-writes.ts`). `shownWhy`: the card's reason, plain. */
export async function openShellFolder(deps: RequestAccessDeps, ctx: BotSessionContext, origin: () => TurnOrigin | undefined, folder: string, shownWhy: string, signal?: AbortSignal): Promise<FolderAnswer> {
  const no = (say: string, answered = false): FolderAnswer => ({ ok: false, say, answered });
  const os = deps.os ?? (process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux");
  const open = deps.open?.(ctx) === true;
  // The person's Windows account already has its own shares and mapped drives. No sandbox grant is made.
  // Even a drive letter can be a network lookup, so don't resolve it synchronously on the engine's thread.
  if (os === "windows" && open) {
    const path = /^~([\\/]|$)/.test(folder) ? join(deps.home, folder.slice(1)) : resolve(ctx.paths.scratch, folder);
    try {
      if (!(await stat(path)).isDirectory()) return no(`${path} isn't a folder: shell commands are given write access to a folder.`);
    } catch (e) {
      // ENOENT can mean either a folder yet to be made or an unavailable drive.
      // Check the root asynchronously before claiming Windows can reach it.
      const root = win32.parse(path).root;
      const missing = (e as NodeJS.ErrnoException).code === "ENOENT";
      const available = root !== "" && root !== path && await stat(root).then(s => s.isDirectory(), () => false);
      if (!available || !missing) {
        const help = uncPath(path, os) || !available ? WINDOWS_DRIVE_HELP : "Check the folder’s permissions in File Explorer. If it’s a mapped drive, reconnect it and sign in there if asked.";
        return no(`Windows couldn't open ${path} with your account. ${help}`);
      }
    }
    return { ok: true, say: `Your shell commands already run with your Windows account's access to ${path}.` };
  }
  if (uncPath(folder, os)) return no(`${folder} ${NETWORK_DRIVE_SAID}`);
  const real = resolveSessionPath(folder, ctx.paths.scratch, deps.home);
  // A folder on a network drive (a mapped letter resolves to its share): the file tools refuse it and the sandbox account
  // has no mapped drives, so no grant opens it; said the way the file tools say it, not sent on to them.
  if (uncPath(real, os)) return no(`${folder} ${NETWORK_DRIVE_SAID}`);
  // With no sandbox at the conversation's level every folder is open: nothing to grant, no card.
  if (open) return folderOrNothing(real) ? { ok: true, say: `Your shell commands can already write to ${real}.` } : no(`${real} isn't a folder: shell commands are given write access to a folder.`);
  // A start-up place or a folder tools are run from: no grant opens it, so no card is raised for one; the answer names the way that works.
  if ((deps.heldPlace ?? ((r: string) => heldByList(r, deps)))(real)) return no(missingAboveHeld(real, deps) ? `Shell commands can't be let in there yet: ${missingFolderSentence(real, missingFolderKind(deps.home, real))} Or run that one command again with dangerouslyDisableSandbox: true; the user approves it on its own card.` : heldPlaceAnswer(real));
  // A folder, or one not made yet: never a socket, a device or a file (`run/core.sock` is refused as MOSS's own
  // anyway; a socket is never connected to from the sandbox, whose network is denied).
  if (!folderOrNothing(real)) return no(`${real} isn't a folder: shell commands are given write access to a folder.`);
  const level = deps.levelOf(ctx);
  const ordinary = deps.pathClass([real]) === "ordinary";
  // An ordinary folder meets the old never-given checks; a folder outside the ordinary ones meets the never-list below, which names each rule itself.
  const hidden = hiddenNameRefusal(real);
  if (hidden !== undefined) return no(hidden);
  const never = ordinary || deps.outside === false || deps.mossHome === undefined ? neverGiven(real, deps) : undefined;
  if (never !== undefined) return no(never);
  // A folder outside the ordinary ones meets the never-list first, in a sentence that says which rule (even where the level's own sandbox already reaches it: another MOSS profile's home inside the home at fully automatic, say).
  let outside = false;
  let cardSays: string | undefined;
  if (!ordinary) {
    // No MOSS home known: the never-list can't be judged, so nothing outside the ordinary folders is given (fail closed).
    if (deps.outside === false || deps.mossHome === undefined) return no(sensitiveSentence(real));
    const v = outsideFolderVerdict(real, outsideDeps(deps, os), plainOf(real));
    if (!v.ok) return no(`${v.say} Use Write or Edit, which ask when they need to${v.rule === "git-internals" ? `; for a repository, ${GIT_IN_SANDBOX}` : ""}.`);
    outside = true;
    // A network share, or a folder too large to look through: a card at every level, fully automatic included.
    cardSays = v.card?.say;
  }
  if (deps.writable !== undefined && deps.writableReady !== undefined) await deps.writableReady(ctx).catch(() => undefined);
  if (deps.writable?.(ctx, real) === true || deps.grants.has(ctx.sessionId, ctx.botId, real, level)) return { ok: true, say: `Your shell commands can already write to ${real}.` };
  if (outside && level === "automatic" && cardSays === undefined) {
    // Fully automatic: no card. The grant is the session's, counts only while the level is fully automatic, and is written to the log.
    deps.grants.grantFolder(ctx.sessionId, ctx.botId, real, false, "auto");
    deps.record?.(`[approvals] ${ctx.botId} was given write access to ${plainOf(real)} for shell commands at fully automatic, with no card (session ${ctx.sessionId})`);
    deps.granted?.(ctx, real);
    return { ok: true, granted: real, say: "At fully automatic no card is asked: tell the person in your reply that you now write there." };
  } else {
    // What it holds, looked down for before the card, so the user is told no less than the truth.
    const holds = holdsLine(folderHolds(real, deps.pathFolders?.() ?? []));
    const where = outside ? `This folder is outside your home's ordinary folders (${outsideWhere(real, deps.home)}). ` : "";
    const risk = `${where}${cardSays === undefined ? "" : `${cardSays} `}${holds ?? ""}`.trim();
    const req: MossApprovalRequest = {
      kind: "tool", session: ctx.sessionId, bot: ctx.botId, origin: origin() ?? "bot", computers: [ctx.computer],
      ...(level === undefined ? {} : { level }),
      // Judged as a delete is: a card at every level below automatic, never the reviewer; "always" is this bot's.
      effect: "delete", paths: [real], ruleKey: `access:write(${real})`,
      // A network share, or a folder too large to look through: a card every time, at every level, and no "always".
      ...(cardSays === undefined ? {} : { cardAlways: true }),
      // The headline names the bot as the user sees it: the broker writes it from the bot side.
      headlineByBot: `wants write access to ${real} for shell commands`,
      words: { title: "Change a folder?", says: `wants its commands to write in ${folderInLine(real, deps.home)}`, may: `let its commands change ${shortFolder(plainOf(real))}` },
      fields: {
        title: { type: "text", text: "Give shell commands write access" },
        reason: { type: "code", code: shownWhy },
        ...(risk === "" ? {} : { risk: { type: "text", text: risk } }),
        paths: { type: "code", code: plainOf(real) },
        computer: { type: "code", code: plainOf(ctx.computer) },
      },
    };
    const d = await deps.broker.request(req, signal === undefined ? {} : { signal });
    if (!d.allowed) return no(`Write access to ${real} wasn't given (${d.by === "card" ? "the user declined it" : d.by === "fence" ? "that place is fenced on this environment" : d.by === "held" ? "that folder is on the person's PATH or a tool's own home, and nobody can answer its card in this turn" : d.by === "level" ? "this environment's level doesn't allow it" : "no one answered in time"}).`, true);
    deps.grants.grantFolder(ctx.sessionId, ctx.botId, real, d.remembered === true || d.by === "rule");
    return { ok: true, granted: real, say: "" };
  }
}

/** A folder in the card's sentence: one of the home's own by its name ("your Documents folder"), any other as the one under it. */
function folderInLine(real: string, home: string): string {
  const name = nameInLine(basename(real));
  return name !== undefined && dirname(real) === home ? `your ${name} folder` : "this folder";
}

/** The tool for one bot session. */
export function requestAccessTool(deps: RequestAccessDeps, ctx: BotSessionContext, origin: () => TurnOrigin | undefined): CoreToolDef {
  return {
    name: REQUEST_ACCESS_TOOL,
    description: deps.open?.(ctx) === true ? "Your commands already run as the user, including on network drives they can access. No folder grant is needed. The usual checks still apply to each command." : [
      "Ask the user to let your shell commands (Bash) write to a folder. Your commands run in a sandbox that limits the",
      "folders they write to and reaches no network. When one fails because it can't write somewhere (\"Operation not",
      "permitted\", \"Read-only file system\"), ask here with the folder and why. When it's granted your turn goes on at",
      "once with a note saying so: run the command again then. A project on another disk, in a folder such as /srv or D:\\work, or in a",
      "dot-folder is given too: at fully automatic at once, below it on one card for that one folder.",
      (deps.os ?? (process.platform === "win32" ? "windows" : undefined)) === "windows"
        ? "Network drives aren't available in the Windows sandbox. A folder too large to check fully always asks on a card."
        : "A folder on a network share or one too large to check fully always asks on a card.",
      "Never given to shell",
      "commands: the home or a folder above it, a whole disk or volume, a system folder, another account's home, MOSS's own",
      "folder or another MOSS profile's, ~/Library, a .git, a folder that is or holds a folder on the PATH, and a place the person's own read rules keep you out of; the answer says",
      "which rule, and Write and Edit, which ask when they need to, are the way there. Start-up places (shell start files, login items, editor and tool settings) and the folders your tools are run from (a PATH folder such as ~/go/bin, or a tool's own home such as ~/.bun or a JDK: a global install puts programs where your shells find them) are never opened by this tool: ask to run that one command outside the sandbox (dangerouslyDisableSandbox: true). Inside any folder your commands write to, they never change a .git, an app, a folder of commands on the PATH or",
      `an editor's or tool's settings: ${GIT_IN_SANDBOX}.`,
      "Network access for shell commands isn't available yet: use WebFetch or WebSearch for the web.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        folder: { type: "string", description: "The folder your commands need to write to (absolute, or ~/...)." },
        network: { type: "array", items: { type: "string" }, description: "Host names your commands need to reach. An open session already has network access. The sandbox cannot grant individual hosts." },
        why: { type: "string", description: "Why, in one sentence the user reads on the card." },
      },
      required: ["why"],
      additionalProperties: false,
    },
    run: async (input) => {
      const i = (input ?? {}) as { folder?: unknown; network?: unknown; why?: unknown };
      const why = typeof i.why === "string" ? i.why.trim() : "";
      if (why === "") return fail("RequestAccess needs `why`: one sentence the user reads on the card.");
      const folder = typeof i.folder === "string" && i.folder.trim() !== "" ? i.folder.trim() : undefined;
      const network = Array.isArray(i.network) ? i.network : i.network === undefined ? [] : undefined;
      if (network === undefined) return fail("`network` is a list of host names.");
      if (folder === undefined && network.length === 0) return fail("RequestAccess needs a `folder` or `network` hosts.");
      if (network.length > REQUEST_ACCESS_HOSTS_MAX) return fail(`At most ${REQUEST_ACCESS_HOSTS_MAX} hosts at once.`);
      const hosts: string[] = [];
      for (const h of network) {
        const ok = typeof h === "string" ? validHost(h) : undefined;
        if (ok === undefined) return fail(`${JSON.stringify(h)} isn't a host name RequestAccess takes: an exact name such as api.example.com, never a pattern (*), an address, a port or a path.`);
        if (!hosts.includes(ok)) hosts.push(ok);
      }
      // No new grant in either case. An open session already uses the account’s network.
      if (hosts.length > 0 && deps.open?.(ctx) !== true) return fail(NETWORK_UNSUPPORTED);
      const shownWhy = plainOf(why).slice(0, WHY_MAX);
      const granted: string[] = [];
      const said: string[] = hosts.length ? ["Your commands already run with your account’s network access. The usual checks still apply."] : [];
      if (folder !== undefined) {
        const r = await openShellFolder(deps, ctx, origin, folder, shownWhy);
        if (!r.ok) return fail(r.say);
        if (r.granted !== undefined) granted.push(`write access to ${r.granted}`);
        if (r.say !== "") said.push(r.say);
      }
      if (granted.length === 0) return { text: said.join(" "), isError: false };
      const what = granted.join(" and ");
      return {
        text: [`Granted: ${what}, for your shell commands in this conversation.`, ...said].join(" "),
        isError: false,
        endTurn: { note: `MOSS granted your shell commands ${what}. Go on from where you were: run the command that needed it again. Inside it they still never change a .git: ${GIT_IN_SANDBOX}.` },
      };
    },
  };
}
