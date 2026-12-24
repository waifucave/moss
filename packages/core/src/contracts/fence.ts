// Contract: Fence (spec §3.1, §4, §9.1 "Bots cannot raise their own access" and "The fence, precisely", §9.3).
// Owner: lane C.
//
// A core fence keeps bots' tools, and agents' commands through their own sandboxes, away from the files that hold
// settings, levels, credentials and bots' user layers, on every OS. The installed plugins folder is fenced too (#197):
// bots get plugins in through `plugin.install`'s OK card and develop them in development folders. The rest of the
// MOSS home is default-deny for every tool and runner, with per-caller ways in: a bot writes its own routines as
// files (`routines/<bot>/`), and the app asks before running a routine at a raised level. The fence judges only what
// models drive (a bot's tools, an agent's requests, a plugin's `files` calls); the user's own actions never ask it.
//
// One Fence per computer: each computer fences its own home, and the folder tree asks the fence of the computer that
// holds the files (§9.1 "Approvals follow the files"). Paths are absolute and canonical on that computer; the real
// implementation canonicalizes per OS (case, symlinks, junctions, 8.3 names, hard-link aliases), the fake is POSIX.
import { isAnyPluginId, type Caller, type Os } from "@waifucave/moss-protocol";
import { SECRET_FILE_SEGMENTS } from "../secrets/secret-files";
import { isInside, type Unsubscribe } from "./common";

/** The fenced set (§9.1), plus the files that hold secrets on Windows and Linux (§8.5). */
export const FENCED_KINDS = [
  "settings",
  "levels",
  "saved-rules",
  "connector-permissions",
  "trust",
  "device-list",
  "user-layers",
  "credential-store",
  /** The registry's own records (review S8): a bot that could write them would approve its own plugin. The OKs (each
   *  plugin's approved tree hash, child switches and card styling last OK'd), */
  "plugin-oks",
  /** the installed-plugins list that syncs (§8.5: ids, versions, hashes, on/off states, opt-outs), */
  "installed-plugins",
  /** and the user's confirmation that they are 18 or older (§5.7). */
  "adult-confirmation",
  /** Development folders themselves (§5.6): they reload on every change without asking. */
  "dev-folders",
  /** The bot driver's state per session, `<home>/sessions-runtime/` (A-M3), which a turn resumes from. Write-denied, and
   *  read-denied too (#197's check 4): a session reads only its own state, `sessions-runtime/<sessionId>…`, through
   *  `forCaller`; the user's surfaces and the core, which the fence doesn't judge, read all of it. */
  "sessions-runtime",
  /** Each bot's memory, `<home>/bots/<bot>/memory/` (the owner's decision). The rule is by pattern, not by the list of
   *  bots (#197's check 4): any `bots/<x>/memory/…`, for a bot not made yet, one synced from elsewhere before the list
   *  catches up, or a removed bot's leftover folder, is reachable only by the bot whose id folds equal to `<x>` (a
   *  child's `/` written `--`), through its main conversation or side threads (`forCaller`); every other caller is
   *  refused both, a check with no caller included. `bots/<x>` and `bots/` themselves are never deleted, moved or
   *  written over, as they hold memory. `fencedSet` lists the known bots' items (`deny: "caller"`); the pattern rules. */
  "bot-memory",
  /** The installed plugins folder, `<home>/plugins/` (#197's check 2): bots, agents and plugin code get a plugin in only
   *  through `plugin.install`'s OK card, and develop plugins in development folders, so nothing they write there loads
   *  or changes a plugin the user OK'd. Read-only to them. */
  "plugins",
  /** `<home>/plugin-data/<id>/` (§5.4), where add-ons live. */
  "plugin-data",
  /** The daemon's run folder: denied for reading too, as it is today. */
  "run-folder",
  /** Sessions' records (`<home>/sessions/`): a bot rewriting its transcript could rewrite what the user said (lane C). */
  "transcripts",
  /** The usage ledger (`<home>/usage/`, lane C). */
  "usage",
  /** The MOSS Browser's partitions, cookies and logins included (`<userData>/Partitions/`, lanes C and L): denied for
   *  reading too. */
  "browser-profiles",
  /** The login item that starts the daemon at login (lane C): macOS's LaunchAgents plist and its parked copy, Linux's
   *  systemd user unit; Windows keeps it in Task Scheduler, a closed door. And every place a file written now runs
   *  later outside any sandbox (`autoRunPaths`: shell start files, login items, autostart, SSH's rc and keys). */
  "login-start",
  /** The install folders of the coding agents the user has OK'd to run (lane K, keyed to each program's real path and
   *  hash): the resolved program's folder, and npm's global package folder for its package. Write-denied to sessions
   *  and agents, so none can swap in a new copy of itself or of another agent. They change as the user OKs agents. And
   *  the coding agents' own sandbox settings (`agentConfigPaths`). */
  "agent-installs",
  /** Windows and Linux: the encrypted secrets file, hidden from reads too (§8.5, §9.1). */
  "secrets-file",
  /** Windows and Linux: any file holding the secrets file's key, hidden from reads too. */
  "key-file",
] as const;
export type FencedKind = (typeof FENCED_KINDS)[number];

/** The items whose contents the fence hides from reads as well as writes. */
/** The items whose reach is the caller's (`deny: "caller"`, `forCaller`). */
export const CALLER_KINDS: readonly FencedKind[] = ["bot-memory"];
export const READ_DENIED_KINDS: readonly FencedKind[] = ["run-folder", "browser-profiles", "secrets-file", "key-file"];
/** The items a write to which runs later outside any sandbox: a bot's or an agent's write there is refused without a
 *  card (the approval broker's rule 3), where any other fenced item gets one. */
export const RUN_LATER_KINDS: readonly FencedKind[] = ["login-start", "agent-installs"];

export interface FencedPath {
  kind: FencedKind;
  /** Absolute and canonical; a folder covers everything inside it. */
  path: string;
  /** `caller`: read- and write-denied but to the caller the item is for (`bot`), as `forCaller` binds it. */
  deny: "write" | "read-write" | "caller";
  /** For a `bot-memory` item, the bot whose memory it is. */
  bot?: string;
  /** The links met on the way to the item as written, inside the user's home, each by its own path (`linksOnTheWay`):
   *  held under their own names, so none is removed and pointed elsewhere (#392's review). */
  links?: string[];
}

export type FenceOp =
  | { op: "read" | "list" | "stat"; path: string }
  | { op: "write" | "delete"; path: string }
  | { op: "move"; path: string; to: string };

export type FenceVerdict =
  | { allowed: true }
  /** `alias`: a Windows name the disk reads as another file, a stream (`settings.json::$DATA`) or an 8.3 short name
   *  (`MOSS~1`), refused wherever it is. */
  | { allowed: false; reason: FencedKind | "moss-home" | "alias"; path: string };

/** What a sandbox needs to hold the fence for one command runner: Bash (PowerShell on Windows), and each agent's own
 *  sandbox, whose format lane K writes from these arrays (Claude Code's deny rules, Codex's settings, §9.3). */
export interface SandboxPolicy {
  /** Commands may write here: the home and temp folders (§9.1), less `denyWrite`. */
  allowWrite: string[];
  /** Paths, and globs whose `*` segment is any one name. The whole MOSS home is in both lists for every runner
   *  (the home default-deny, the controller's ruling on #197's follow-up); the `own…` folders below are the only ways
   *  back in. */
  denyWrite: string[];
  denyRead: string[];
  /** The runner's own session's outputs, `<home>/outputs/<session>`: read and write inside. */
  ownOutputs?: string;
  /** The runner's own bot's scratch folder, `<home>/scratch/<bot>`, for that bot's main conversation and side threads:
   *  read and write inside. */
  ownScratch?: string;
  /** The runner's own bot's folder, `<home>/bots/<x>`, for the same runners: read only. */
  ownBot?: string;
  /** The runner's own bot's routines, `<home>/routines/<x>`, for the same runners (the controller's ruling: bots write
   *  routines as files, and any edit or move drops a raised level's OK): read and write inside. */
  ownRoutines?: string;
  /** A plugin's own data folder, `<home>/plugin-data/<id>` (its `/` written `--`), for that plugin's own code alone,
   *  keyed on its own id, acting for a session too; never for a bot or a session (the controller's ruling): read and
   *  write inside. */
  ownPluginData?: string;
  /** The runner's own bot's memory (`<home>/bots/<x>/memory`), for the same runners (J's ruling on #197), its id a valid
   *  bot id: read and write inside. Absent for every other runner (coding sessions, agents, the bot's own included,
   *  plugins).
   *
   *  The order a sandbox applies these in is fixed (#197's check 5), and `policyAllows` is its reference:
   *  1. paths compare as resolved real paths, folded, a subpath only at a `/` boundary (never a bare prefix:
   *     `memory-x` is not inside `memory`), a glob's `*` one whole name;
   *  2. unlinking or renaming an `own…` folder itself, or any folder that holds one, is denied;
   *  3. inside `ownMemory`, `ownOutputs`, `ownScratch`, `ownRoutines` and `ownPluginData`, reading and writing pass; `ownBot` and the `own…` folders
   *     themselves, reading. An `own…` folder is carved out of the denies that hold it (the MOSS home, `bots`,
   *     the memory pattern): those are read as "everything there but the runner's own folders", never as a deny an
   *     allow re-opens. A deny strictly inside an `own…` folder still denies there: a DENY always wins over an
   *     ALLOW, whatever the order or how specific each is (the controller's ruling), so no allow ever re-opens
   *     `sessions/`, the secrets or `run/`;
   *  4. otherwise `denyWrite` and `denyRead` deny, the MOSS home included.
   *  Linux's Landlock can't put an allow inside a deny, so lane C's Linux sandbox needs its own way to meet this order
   *  (for example: leave the MOSS home out of its grants and grant the `own…` folders alone). */
  ownMemory?: string;
  /** The workshop (`FenceContext.workshop`): `<home>/plugins/<id>` for each plugin the runner's bot built, for its main
   *  conversation and side threads alone: read and write strictly inside, as `ownScratch` (the folders themselves never
   *  written over; a `.git` inside never written: every sandbox's run-later holds cover it). */
  ownPlugins?: string[];
  /** The instructions rule (`FenceContext.instructionsOf`): `<home>/bots/<x>/instructions` for the runner's own bot and
   *  each bot it made, for its main conversation and side threads alone: read and write strictly inside, as
   *  `ownMemory` (the folder itself never written over). The record beside it (`bot.json`) stays write-denied to
   *  every runner. A bot's own Bash IS allowed to write these folders: the runtime's sandbox for it
   *  (`botSandboxSettings`, fence/sandbox-settings.ts) keeps them like its memory, which is the rule. "Fail closed" holds
   *  only for the fenced-process profiles (fence/macos-profile.ts, linux-bwrap.ts, win-sandbox.ts), which don't carry
   *  the field and so leave the folders denied to the runners they serve. */
  ownInstructions?: string[];
  /** The drop (the owner's ask on 14c): `<home>/plugins` itself, for a bot's main conversation and side threads, whose
   *  shell may make a NEW folder there (the registry indexes it and asks the user's OK). Every entry already there that
   *  isn't in `ownPlugins` stays denied by name (`sandboxSettingsOf`), and the folder itself is never moved or removed. */
  pluginDrop?: string;
  /** The links on the way to the fenced items (`FencedPath.links`), each held under its own name, never resolved:
   *  it can't be removed, replaced or made (a sandbox resolves a path before judging it, so the item's own deny
   *  leaves them free). */
  holdLinks?: string[];
  /** A bot's own conversation and side threads (the owner's ruling of November 9, over the one of November 6): open
   *  access to the MOSS home, escalation blocked. They READ everything in `home` but what `denyRead` names inside
   *  it (the secrets, `run/`, the credential and API-key copies: `BOT_READ_DENIED`), and WRITE strictly inside any
   *  bot's folder in `scratch` and any bot's `memory` in `bots` (the owner's amendment) as well as their own folders;
   *  the folders themselves are never written over. Carved out of the home deny like the `own…` folders: a deny
   *  strictly inside the home, a scratch folder or a memory folder still wins. Absent for every other runner. */
  botAccess?: { home: string; scratch: string; bots: string };
  /** Programs that would hand work to an unfenced process: `open`, `launchctl` and `osascript` on macOS,
   *  `systemd-run --user` on Linux, the Task Scheduler on Windows (§3.1). */
  closedDoors: string[];
  /** Never reachable from a command, approved escapes included: the cloud metadata address first (§9.2). */
  blockedAddresses: string[];
  /** Today's sandboxed Bash has no network (spike S8 read it from source); lane C settles MOSS's (S8 item 1). */
  network: "none" | "filtered";
}

/** Who an operation is for, for `bot-memory`: `memoryOf`, a bot's own session (its main conversation or a side
 *  thread), which reaches that bot's memory alone; `user`, the user's own reach and the core's (the fence doesn't
 *  judge them, `check` included); neither, any other caller, which reaches no bot's memory. */
export interface FenceContext {
  memoryOf?: string;
  user?: boolean;
  /** The calling session, whose own `outputs/<session>/` it reaches: a bot's session, a side thread, or a coding
   *  session the user started; never a delegated agent's. */
  sessionId?: string;
  /** The calling plugin's own id, whose own `plugin-data/<id>/` it reaches (a valid plugin id). */
  pluginId?: string;
  /** The workshop (the coordinator's ruling for the owner's plugin-building test): the plugins this bot built, each
   *  installed from its scratch with `PluginInstall` on the user's OK card, whose install record says
   *  `provenance {by: "bot", bot}` for it. Its main conversation and side threads write strictly inside
   *  `<home>/plugins/<id>/` for each (never the folder itself, never a `.git` in it). Filled by the fence from the
   *  registry's records (`MossFence` `workshopOf`) for a bot caller alone; ignored for any other caller. */
  workshop?: readonly string[];
  /** The instructions rule (lane BT, spec §6.1, item 114): the bots whose `bots/<x>/instructions/` this bot caller
   *  writes with the normal Write and Edit, with no card: itself, and each bot whose record (`bots/<x>/bot.json`) names
   *  it as its maker. Filled by the fence from the records on the disk (`MossFence` `instructionsOf`), for a bot caller
   *  alone; ignored for any other caller. Another bot's instructions change only through the core tool and its card. */
  instructionsOf?: readonly string[];
  /** A paired computer's own saved-files folder in the MOSS home (`<home>/peer-files/peer-<hash>/`, a real folder the holder
   *  checked), set by the holder for that peer's READS of its own files alone: the one place `homeAllows` lets such a read in.
   *  Every other rule (the fenced kinds, the patterns, the aliases) still judges the path; a write is never let in by it. */
  peerFiles?: string;
}

/** The bot ids of a context's instructions reach: a bot caller's, valid ids only (a `..` would climb out of `bots/`). */
export function instructionsReachOf(ctx: FenceContext | undefined): string[] {
  if (!isBotCaller(ctx) || ctx?.instructionsOf === undefined) return [];
  return [...new Set(ctx.instructionsOf.filter((id) => isAnyPluginId(id)))];
}

/** The `bot-memory` reach of a caller (`Fence.forCaller`), the owner's decision: a bot's main conversation and side
 *  threads reach their bot's memory; the user and the core reach all; every other caller none, the user's coding
 *  sessions, ACP and delegated agents (the bot's own included), plugins and peers. */
export function fenceContextFor(caller: Caller): FenceContext {
  if (caller.kind === "user" || caller.kind === "core") return { user: true };
  if (caller.kind === "plugin") return isAnyPluginId(caller.pluginId) ? { pluginId: caller.pluginId } : {};
  if (caller.kind !== "session") return {};
  // A delegated agent (an ACP agent a bot started, the bridge's caller) gets no way into the MOSS home, its own
  // outputs included (the controller's ruling on #234's review, F4): its work comes back through its report.
  if (caller.sessionKind === "agent") return {};
  const own = { sessionId: caller.sessionId };
  // Only a valid bot id (#197's check 5): `..` would climb out of `bots/`, and `LUNA` would land on Luna's folder on a
  // folding disk.
  if ((caller.sessionKind === "bot" || caller.sessionKind === "side-thread") && caller.bot !== undefined && isAnyPluginId(caller.bot)) {
    return { ...own, memoryOf: caller.bot };
  }
  return own;
}

/** The memory folder a context's bot owns, or undefined without a valid bot id. */
export function ownMemoryOf(ctx: FenceContext | undefined, mossHome: string): string | undefined {
  if (ctx?.memoryOf === undefined || !isAnyPluginId(ctx.memoryOf)) return undefined;
  return `${mossHome.replace(/[\\/]+$/, "")}/bots/${ctx.memoryOf.replace("/", "--")}/memory`;
}

type OwnFolder = "ownOutputs" | "ownScratch" | "ownBot" | "ownRoutines" | "ownPluginData" | "ownMemory" | "ownPlugins" | "ownInstructions";

/** The plugin ids of a context's workshop: a bot caller's, valid plugin ids only (a `..` would climb out of `plugins/`). */
export function workshopOf(ctx: FenceContext | undefined): string[] {
  if (!isBotCaller(ctx) || ctx?.workshop === undefined) return [];
  return [...new Set(ctx.workshop.filter((id) => isAnyPluginId(id)))];
}

/** Whether `path` is strictly inside one of the caller's workshop plugins under `pluginsRoot` (`<home>/plugins`), with no
 *  `.git` on the way below it (a planted hook there runs later, outside any sandbox). Names compare folded. The
 *  plugin's folder itself is not inside: it is never removed, moved or written over. */
export function insideWorkshop(path: string, pluginsRoot: string, ctx: FenceContext | undefined, os?: Os): boolean {
  const ids = workshopOf(ctx);
  if (ids.length === 0) return false;
  const root = segmentsOf(pluginsRoot);
  const segs = segmentsOf(path);
  if (segs.length < root.length + 2 || !root.every((r, i) => foldName(r, os) === foldName(segs[i]!, os))) return false;
  const [folder, ...below] = segs.slice(root.length);
  if (!ids.some((id) => foldName(id.replace("/", "--"), os) === foldName(folder!, os))) return false;
  return !below.some((n) => foldName(n, os) === foldName(".git", os));
}

/** The `own…` folders of a runner's policy for a context (the home default-deny's allows). */
export function ownFoldersOf(ctx: FenceContext | undefined, mossHome: string): Pick<SandboxPolicy, OwnFolder> {
  const home = mossHome.replace(/[\\/]+$/, "");
  const out: Pick<SandboxPolicy, OwnFolder> = {};
  if (folderName(ctx?.sessionId)) out.ownOutputs = `${home}/outputs/${ctx!.sessionId}`;
  if (ctx?.pluginId !== undefined && isAnyPluginId(ctx.pluginId)) out.ownPluginData = `${home}/plugin-data/${ctx.pluginId.replace("/", "--")}`;
  const memory = ownMemoryOf(ctx, mossHome);
  if (memory !== undefined) {
    const bot = ctx!.memoryOf!.replace("/", "--");
    out.ownScratch = `${home}/scratch/${bot}`;
    out.ownBot = `${home}/bots/${bot}`;
    out.ownRoutines = `${home}/routines/${bot}`;
    out.ownMemory = memory;
    const workshop = workshopOf(ctx);
    if (workshop.length > 0) out.ownPlugins = workshop.map((id) => `${home}/plugins/${id.replace("/", "--")}`);
    const instructions = instructionsReachOf(ctx);
    if (instructions.length > 0) out.ownInstructions = instructions.map((id) => `${home}/bots/${id.replace("/", "--")}/instructions`);
  }
  return out;
}

/** Where a plugin's code could load a dependency it doesn't ship from (#234's check 4, H1): `node_modules` in each
 *  folder plugin code loads from and in every folder above it, to the root, by the real paths given. A bare import a
 *  plugin doesn't ship walks those folders, and a file without an extension there skips MOSS's load guard (measured
 *  on Bun 1.4.4), so no runner may write them: they are in every policy's `denyWrite` and `check` refuses writes there,
 *  on every OS. `folders` are the plugins folder, the development folders and any other folder plugin code loads
 *  from; `~/node_modules` is the one that matters today. */
export function pluginLoadDenies(folders: readonly string[]): string[] {
  const out = new Set<string>();
  for (const folder of folders) {
    for (const { root, names, sep } of windowsAwareSpellings(folder)) {
      const stack: string[] = [];
      for (const n of names) {
        if (n === "..") stack.pop();
        else if (n !== "" && n !== ".") stack.push(n);
      }
      for (let i = stack.length; i >= 0; i--) out.add(`${root}${sep}${[...stack.slice(0, i), "node_modules"].join(sep)}`);
    }
  }
  return [...out];
}

/** A folder's root and names, in each spelling a sandbox may match it by: POSIX (`/a/b`); a drive (`C:\a`, `C:/a`); a
 *  UNC share (`\\server\share\a`, whose root is the share, never above it); and a `\\?\` path, both as written and as
 *  its plain form (`\\?\C:\a` and `C:\a`; `\\?\UNC\server\share\a` and `\\server\share\a`), since the Windows sandbox
 *  compares the plain one. Backslashes stay backslashes. */
function windowsAwareSpellings(folder: string): { root: string; names: string[]; sep: string }[] {
  const sep = folder.includes("\\") ? "\\" : "/";
  const parts = (rest: string) => rest.split(/[\\/]/);
  const long = /^[\\/]{2}\?[\\/](.*)$/.exec(folder);
  if (long !== null) {
    const inner = long[1]!;
    const unc = /^UNC[\\/]([^\\/]+)[\\/]([^\\/]+)(.*)$/i.exec(inner);
    if (unc !== null) {
      return [
        { root: `\\\\?\\UNC\\${unc[1]}\\${unc[2]}`, names: parts(unc[3]!), sep: "\\" },
        { root: `\\\\${unc[1]}\\${unc[2]}`, names: parts(unc[3]!), sep: "\\" },
      ];
    }
    const drive = /^([A-Za-z]:)(.*)$/.exec(inner);
    if (drive !== null) return [{ root: `\\\\?\\${drive[1]}`, names: parts(drive[2]!), sep: "\\" }, { root: drive[1]!, names: parts(drive[2]!), sep: "\\" }];
  }
  const unc = /^[\\/]{2}([^\\/?]+)[\\/]([^\\/]+)(.*)$/.exec(folder);
  if (unc !== null) return [{ root: `${sep}${sep}${unc[1]}${sep}${unc[2]}`, names: parts(unc[3]!), sep }];
  const drive = /^([A-Za-z]:)(.*)$/.exec(folder);
  if (drive !== null) return [{ root: drive[1]!, names: parts(drive[2]!), sep }];
  return [{ root: "", names: parts(folder), sep: "/" }];
}

/** Whether `op` writes inside one of `denies` (`pluginLoadDenies`). */
export function writesPluginLoadDeny(op: FenceOp, denies: readonly string[], os?: Os): string | undefined {
  if (op.op !== "write" && op.op !== "delete" && op.op !== "move") return undefined;
  for (const path of op.op === "move" ? [op.path, op.to] : [op.path]) {
    const hit = denies.find((d) => isInsideFolded(path, d, os));
    if (hit !== undefined) return hit;
  }
  return undefined;
}

/** The reference for how a runner's sandbox applies a policy (`SandboxPolicy.ownMemory`'s order, #197's check 5), over
 *  a resolved real path: whether `op` on `realPath` passes. A real sandbox must agree with it. */
export function policyAllows(policy: SandboxPolicy, op: "read" | "write" | "unlink" | "rename", realPath: string, os?: Os): boolean {
  const names = (p: string) => segmentsOf(p).map((n) => foldName(n, os));
  const under = (path: string, root: string, strict = false) => {
    const a = names(path);
    const b = names(root);
    if (a.length < b.length || (strict && a.length === b.length)) return false;
    return b.every((n, i) => n === "*" || n === a[i] || (n.startsWith("*") && a[i]!.endsWith(n.slice(1))));
  };
  const rw = [policy.ownMemory, policy.ownOutputs, policy.ownScratch, policy.ownRoutines, policy.ownPluginData, ...(policy.ownPlugins ?? []), ...(policy.ownInstructions ?? [])].filter((p): p is string => p !== undefined);
  const ro = [...rw, ...(policy.ownBot === undefined ? [] : [policy.ownBot])];
  // 2. An `own…` folder itself, and every folder that holds one, is never unlinked or renamed.
  if ((op === "unlink" || op === "rename") && rw.some((own) => under(own, realPath))) return false;
  // A bot's workshop: no `.git` inside a plugin it built is written (a planted hook or config runs later, outside).
  if (op !== "read" && (policy.ownPlugins ?? []).some((own) => under(realPath, own, true) && names(realPath).slice(names(own).length).includes(foldName(".git", os)))) return false;
  // 3. Inside the read-and-write folders, anything; inside `ownBot` and on the folders themselves, reading. Each is
  // carved out of the denies that hold it; a deny strictly inside one still wins (deny over allow, always).
  const deniesHere = op === "read" ? policy.denyRead : policy.denyWrite;
  const innerDeny = (own: string) => deniesHere.some((d) => under(d, own, true) && under(realPath, d));
  if (rw.some((own) => under(realPath, own, true) && !innerDeny(own))) return true;
  if (op === "read" && ro.some((own) => under(realPath, own) && !innerDeny(own))) return true;
  // A bot's open access (the owner's ruling of November 9): reads anywhere in the home, writes inside any bot's
  // scratch folder; a deny strictly inside either still wins.
  const open = policy.botAccess;
  if (open !== undefined) {
    if (op === "read" && under(realPath, open.home) && !innerDeny(open.home)) return true;
    if (op !== "read") {
      const segs = segmentsOf(realPath);
      const s = segmentsOf(open.scratch);
      const b = segmentsOf(open.bots);
      // Inside `scratch/<x>/` of a BOT (never `_`: a session without a bot's scratch is written only by that session), and inside
      // `bots/<x>/memory/`: never the folder itself.
      if (under(realPath, open.scratch) && segs.length >= s.length + 2 && foldName(segs[s.length]!, os) !== foldName("_", os) && !innerDeny(`/${segs.slice(0, s.length + 1).join("/")}`)) return true;
      if (under(realPath, open.bots) && segs.length >= b.length + 3 && foldName(segs[b.length + 1]!, os) === foldName("memory", os)
        && !innerDeny(`/${segs.slice(0, b.length + 2).join("/")}`)) return true;
    }
  }
  // 4. The denies, the MOSS home included.
  if (op === "read") return !policy.denyRead.some((d) => under(realPath, d));
  if (policy.denyWrite.some((d) => under(realPath, d))) return false;
  return policy.allowWrite.some((a) => under(realPath, a));
}

/** A path's segments with `.` and `..` resolved (the fence judges canonical paths; this keeps a pattern rule from
 *  being walked around). */
function segmentsOf(path: string): string[] {
  const out: string[] = [];
  for (const seg of path.replace(/\\/g, "/").split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return out;
}

/** Where a path sits against the `bot-memory` and `sessions-runtime` patterns under the MOSS home. */
export function patternItemAt(path: string, mossHome: string, os?: Os):
  | { kind: "bot-memory"; folder: string; root: string; inside: boolean }
  | { kind: "sessions-runtime"; name: string | undefined; root: string }
  | undefined {
  const home = segmentsOf(mossHome);
  const segs = segmentsOf(path);
  const same = (a: string, b: string) => foldName(a, os) === foldName(b, os);
  if (segs.length < home.length + 1 || !home.every((h, i) => same(h, segs[i]!))) return undefined;
  const [area, x, sub] = segs.slice(home.length);
  const base = `/${home.join("/")}`;
  if (same(area!, "sessions-runtime")) return { kind: "sessions-runtime", name: x, root: `${base}/sessions-runtime` };
  if (!same(area!, "bots")) return undefined;
  if (x === undefined) return { kind: "bot-memory", folder: "", root: `${base}/bots`, inside: false };
  if (sub === undefined) return { kind: "bot-memory", folder: x, root: `${base}/bots/${x}`, inside: false };
  return same(sub, "memory") ? { kind: "bot-memory", folder: x, root: `${base}/bots/${x}/memory`, inside: true } : undefined;
}

/** Whether a caller reaches the memory in `bots/<folder>/`: the user, or the bot whose id (`/` as `--`) folds equal;
 *  to read it, any bot's own conversation or side thread (the owner's ruling of November 9). */
export function reachesMemoryFolder(folder: string, ctx: FenceContext | undefined, os?: Os, read = false): boolean {
  if (ctx?.user) return true;
  if (isBotCaller(ctx)) return true; // read and write, any bot's (the owner's ruling of November 9 and its amendment)
  return ctx?.memoryOf !== undefined && isAnyPluginId(ctx.memoryOf) && foldName(ctx.memoryOf.replace("/", "--"), os) === foldName(folder, os);
}

/** A bot's own conversation or side thread: its context names a valid bot (`memoryOf`). */
export function isBotCaller(ctx: FenceContext | undefined): boolean {
  return ctx?.memoryOf !== undefined && isAnyPluginId(ctx.memoryOf);
}

/** What a bot still can't read in the MOSS home, beyond the read-denied kinds (`run/`, the secrets file and its
 *  key, the browser profiles): the credential index, the runtimes' store (the Console profile), the SDK's own config
 *  copy and the run folders' generated configs, which carry API keys and MCP servers' secrets, and the plugins' own
 *  data (a plugin's tokens may sit there; its own code alone reaches it). Relative to the home. */
export const BOT_READ_DENIED: readonly (readonly string[])[] = [
  ["credentials"], ["runtimes"], ["sdk", ".moss.json"], ["cache", "runs"], ["sdk", "cache", "runs"], ["plugin-data"],
  // The headless browser's profiles (cookies and saved sign-ins: #355's review).
  ["browser"],
  // The secrets file and its keys by name on every OS (macOS's are in the Keychain, but a file store may be there too).
  ...SECRET_FILE_SEGMENTS,
  // The runtime's user settings, where an `env` block can carry API keys (the user edits it; legacy settings are
  // carried into it).
  ["sdk", "settings.json"],
  // The runtimes' provider-state sidecars beside each transcript (`<session>.provider-state.jsonl`), as the SDK's own
  // Bash deny has them: a segment `*` is any one name, `*.x` any name ending `.x`.
  ["projects", "*", "*.provider-state.jsonl"], ["sdk", "projects", "*", "*.provider-state.jsonl"],
  // Agent SDK 0.0.77's review: the runtime's own stores, any session's: the checkpoint store (copies of files from
  // before a tool changed them), its image copies and its task lists, in both layouts (its home is `<home>/sdk` in
  // Migration C's, `<home>` before it; `backups` is the old layout's link to the checkpoint store), and the permission
  // classifier's per-session cache beside each transcript. A copy of a file a bot can't read must not be readable there.
  ["sdk", "file-history"], ["sdk", "image-prep"], ["sdk", "tasks"], ["file-history"], ["image-prep"], ["tasks"], ["backups"],
  ["projects", "*", "*.auto-state.json"], ["sdk", "projects", "*", "*.auto-state.json"],
  // Lane B's load-time client builds (registry/client-builds.ts): out of every runner's reach, bots' open access too.
  ["cache", "plugin-builds"],
  // What the engine put away from the person's home and the record of it (fence/quarantine-log.ts): a bot never reads the ids there (it could ask the person to restore what the fence took
  // from its own command). Held by path, so from the first command on, before either exists: macOS's rules are path strings, Linux's view of the home lists only what exists and never binds a named deny,
  // and the session tools' check is by path. Both are made by the engine after a command has ended.
  ["quarantine"], ["quarantine-log.jsonl"],
  // The files the library keeps for every conversation (sessions/kept-files/): a bot gets one it was given with `get_file`.
  ["library"],
];

/** A name against one segment of a `BOT_READ_DENIED` entry or a policy glob: `*` any name, `*<suffix>` any name ending so. */
export function segmentMatches(name: string, pattern: string, os?: Os): boolean {
  const n = foldName(name, os);
  if (pattern === "*") return true;
  if (pattern.startsWith("*")) return n.endsWith(foldName(pattern.slice(1), os));
  return n === foldName(pattern, os);
}

/** Whether a caller reaches a `caller` item. */
export function callerReaches(item: Pick<FencedPath, "deny" | "bot">, ctx: FenceContext | undefined, os?: Os): boolean {
  if (item.deny !== "caller") return true;
  if (ctx?.user) return true;
  return item.bot !== undefined && reachesMemoryFolder(item.bot.replace("/", "--"), ctx, os);
}

/** A name that can name one folder: no `.` or `..`, no separator (for a session id or a bot id as a folder). Exported for the OS sandboxes, which enforce the same rule when granting `own…` folders. */
export const folderName = (s: string | undefined) => s !== undefined && /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(s) && !/^\.+$/.test(s);

/** Whether a tool or runner may reach a path inside the MOSS home (the home default-deny): only the per-caller
 *  allows, by pattern. A path outside the home is the other rules' to judge. */
export function homeAllows(path: string, writes: boolean, ctx: FenceContext | undefined, mossHome: string, os?: Os): boolean {
  const home = segmentsOf(mossHome);
  const segs = segmentsOf(path);
  const same = (a: string, b: string) => foldName(a, os) === foldName(b, os);
  if (segs.length < home.length || !home.every((h, i) => same(h, segs[i]!))) return true; // not in the home
  // A paired computer's own saved files, read only: its folder and what is inside it (the holder set `peerFiles` after its checks).
  if (!writes && ctx?.peerFiles !== undefined) {
    const own = segmentsOf(ctx.peerFiles);
    if (segs.length >= own.length && own.every((o, i) => same(o, segs[i]!))) return true;
  }
  const [area, x, sub, ...deeper] = segs.slice(home.length);
  // The home itself, or a top folder in it: a bot reads them (its open access); nobody else, and nobody writes them.
  if (area === undefined || x === undefined) return !writes && ctx?.memoryOf !== undefined && isAnyPluginId(ctx.memoryOf) && !BOT_READ_DENIED.some((rel) => rel.length === 1 && area !== undefined && segmentMatches(area, rel[0]!, os));
  const inside = sub !== undefined; // strictly inside `<area>/<x>`
  // 1. A session's own outputs.
  if (same(area, "outputs") && folderName(ctx?.sessionId) && same(x, ctx!.sessionId!)) return inside || !writes;
  // A plugin's own data folder, for its own code alone.
  if (same(area, "plugin-data")) return ownsPluginData(x, ctx, os) && (inside || !writes);
  const bot = ctx?.memoryOf !== undefined && isAnyPluginId(ctx.memoryOf) ? ctx.memoryOf.replace("/", "--") : undefined;
  // A bot's open access (the owner's ruling of November 9): it reads everything in the home but `BOT_READ_DENIED`
  // (the read-denied kinds are judged before this), and writes inside any bot's scratch folder (`scratch/_` is no bot's).
  if (bot !== undefined) {
    if (!writes) return !BOT_READ_DENIED.some((rel) => rel.every((n, i) => [area, x, sub, ...deeper][i] !== undefined && segmentMatches([area, x, sub, ...deeper][i]!, n, os)));
    // Inside any BOT's scratch folder; never inside `_` (a session without a bot's: written only by that session).
    if (same(area, "scratch") && inside && !same(x, "_")) return true;
    // Any bot's memory, written inside (the owner's amendment); never the memory folder itself.
    if (same(area, "bots") && sub !== undefined && same(sub, "memory") && deeper.length > 0) return true;
    // The instructions rule (lane BT): its own and its made bots' `bots/<x>/instructions/`, written inside (never the
    // folder itself, never the record beside it).
    if (same(area, "bots") && sub !== undefined && same(sub, "instructions") && deeper.length > 0
      && instructionsReachOf(ctx).some((id) => same(id.replace("/", "--"), x))) return true;
    // Its workshop: inside a plugin it built (never the folder itself, never a `.git` in it).
    if (same(area, "plugins") && insideWorkshop(path, [...home, area].join("/"), ctx, os)) return true;
  }
  if (bot === undefined || !same(x, bot)) return false;
  // 2. A bot's own scratch and its routines, for its main conversation and side threads.
  if (same(area, "scratch") || same(area, "routines")) return inside || !writes;
  if (!same(area, "bots")) return false;
  // 3. Its own folder, read only; its memory, read and write inside, never the memory folder itself written over.
  if (sub !== undefined && same(sub, "memory")) return deeper.length > 0 || !writes;
  return !writes;
}

/** Whether a caller is the plugin whose data folder is `plugin-data/<folder>`: by its own id, `/` as `--`. */
function ownsPluginData(folder: string, ctx: FenceContext | undefined, os?: Os): boolean {
  return ctx?.pluginId !== undefined && isAnyPluginId(ctx.pluginId) && foldName(ctx.pluginId.replace("/", "--"), os) === foldName(folder, os);
}

/** Whether a path is strictly inside its caller's own `plugin-data/<id>/` (the `plugin-data` kind lets it in there). */
function insideOwnPluginData(path: string, ctx: FenceContext | undefined, mossHome: string | undefined, os?: Os): boolean {
  if (mossHome === undefined || ctx?.pluginId === undefined) return false;
  const home = segmentsOf(mossHome);
  const segs = segmentsOf(path);
  if (segs.length < home.length + 3 || !home.every((h, i) => foldName(h, os) === foldName(segs[i]!, os))) return false;
  return foldName(segs[home.length]!, os) === foldName("plugin-data", os) && ownsPluginData(segs[home.length + 1]!, ctx, os);
}

/** A fence bound to one caller: the same rules, with its `bot-memory` reach. */
export type CallerFence = Pick<Fence, "os" | "fencedSet" | "beginOneFencedSet" | "oneFencedSet" | "touches" | "checkAgentRoot"> & {
  readonly context: FenceContext;
  check(op: FenceOp): FenceVerdict;
  policy(): SandboxPolicy;
};

export interface Fence {
  readonly os: Os;
  fencedSet(): readonly FencedPath[];
  /** Opens one check's scope: until the end it returns is called, `fencedSet` is worked out at most once however often
   *  it is asked for (by `check`, `policy`, or the caller), then dropped, so the next check works it out again. Scopes
   *  nest; ending one twice ends it once. Synchronous only: end it before any await (a rule, a level or a development
   *  folder may change while one waits). */
  beginOneFencedSet(): () => void;
  /** `fn` inside one such scope, which ends when `fn` returns; `fn` must be synchronous. */
  oneFencedSet<T>(fn: () => T): T;
  /** One file operation by a bot, an agent or a plugin. A write, delete or move is refused inside a fenced item and
   *  on any folder that holds one (renaming an ancestor moves the item); a read only inside a read-denied item. Names
   *  compare folded on every OS (`foldName`), whether or not the item exists yet, and a name that isn't ASCII where
   *  MOSS names things under its home is refused (`nonAsciiAlias`). */
  /** `ctx` is the caller's reach for `caller` items (`forCaller` passes it); without it they are refused. A write,
   *  delete or move inside `pluginLoadDenies` (a `node_modules` above a folder plugin code loads from) is refused as
   *  `plugins` for every caller but the user. */
  check(op: FenceOp, ctx?: FenceContext): FenceVerdict;
  /** The first fenced item any of `paths` reaches, for any access: an agent's request touching one is always a card,
   *  at every level (§9.3). */
  touches(paths: readonly string[]): FencedPath | null;
  /** `Agent` refuses a root folder inside the MOSS home or holding it, inside or holding any fenced item, or inside or
   *  holding a development folder (§5.6, §9.3; #197's check 3): coding agents run unsandboxed, so a root there would let
   *  one edit an OK'd plugin, settings or a plugin's data. */
  checkAgentRoot(root: string): FenceVerdict;
  /** The fence as one caller meets it (#197's check 3, and the owner's decision on `bot-memory`). */
  forCaller(caller: Caller): CallerFence;
  /** The caller's context as this fence judges it now: `fenceContextFor`, with what only the fence knows (a bot's
   *  workshop, from the registry's records). A fence without it judges `fenceContextFor` alone. */
  contextFor?(caller: Caller): FenceContext;
  /** The arrays for one command runner. The pattern items (`bot-memory`, `sessions-runtime`) are denied whoever the
   *  runner is for, except a bot's own memory for its main conversation's and side threads' runners (`ownMemory`).
   *  `denyWrite` holds `pluginLoadDenies` too. */
  policy(ctx?: FenceContext): SandboxPolicy;
  /** The set changed: a development folder was added or removed, or a plugin's data folder appeared. */
  watch(fn: () => void): Unsubscribe;
}

/** The programs each OS's fence closes (§3.1). */
export const CLOSED_DOORS: Record<Os, readonly string[]> = {
  macos: ["open", "launchctl", "osascript"],
  linux: ["systemd-run"],
  windows: ["schtasks", "Register-ScheduledTask"],
};

/** Cloud metadata endpoints (§9.2): the bash fence blocks them, so a bot can't lift a VM's credentials. */
export const CLOUD_METADATA_ADDRESSES: readonly string[] = ["169.254.169.254", "fd00:ec2::254", "fd20:ce::254", "metadata.google.internal"];

/** One name as a case-folding file system could compare it: Unicode NFC, then upper case and back to lower, then NFC
 *  again. The round trip folds what lower case alone leaves: the long s (`ſettings` opens `settings` on APFS and NTFS),
 *  the dotless i, the Kelvin sign, and ß to ss. On Windows the trailing dots and spaces Win32 drops go too (`.moss.`
 *  opens `.moss`). Folding more than a disk does only refuses more. The fence folds on every OS: Linux has
 *  case-folding ext4 folders and mounted APFS, NTFS and exFAT homes (#179's review, F1). One function for every lane
 *  that compares names against the fenced set: the fence, the tree's holders, the core's own checks. */
export function foldName(name: string, os?: Os): string {
  const s = name.normalize("NFC").toUpperCase().toLowerCase().normalize("NFC");
  return os === "windows" ? s.replace(/[. ]+$/, "") : s;
}

/** A whole path folded name by name, with `/` between; a `\` is read as `/` first, so `C:\Users\me` meets the fence's
 *  `C:/Users/me`. */
export function foldPath(path: string, os?: Os): string {
  return path.replace(/\\/g, "/").split("/").map((seg) => (seg === "" ? seg : foldName(seg, os))).join("/");
}

/** `isInside`, with both sides folded (`foldPath`). */
export function isInsideFolded(path: string, root: string, os?: Os): boolean {
  return isInside(foldPath(path, os), foldPath(root, os));
}

const NON_ASCII = /[^\x00-\x7f]/;
const namesOf = (path: string): string[] => path.replace(/\\/g, "/").split("/").filter((s) => s !== "");
const sameFolded = (a: readonly string[], b: readonly string[], os?: Os): boolean =>
  a.length === b.length && a.every((n, i) => foldName(n, os) === foldName(b[i]!, os));

/** The second wall (#179's review, F1): a name that isn't ASCII, where MOSS names things itself, is refused, whatever
 *  a file system might fold it to. That is the MOSS home's own top level and any folder under it that holds a fenced
 *  item (`plugins-state/` for `plugins-state/oks`). MOSS never names one of those in another script, so a name there
 *  could only be an attempt at an alias by a rule this fold doesn't know. A bot's memory note or a plugin's asset may
 *  still have any name: those folders hold no fenced item. */
export function nonAsciiAlias(path: string, set: readonly FencedPath[], mossHome: string, os?: Os): boolean {
  const names = namesOf(path);
  const home = namesOf(mossHome);
  if (names.length <= home.length || !sameFolded(names.slice(0, home.length), home, os)) return false;
  const holders = set.map((item) => namesOf(item.path));
  for (let depth = home.length; depth < names.length; depth++) {
    if (!NON_ASCII.test(names[depth]!)) continue;
    const folder = names.slice(0, depth);
    if (depth === home.length || holders.some((item) => item.length > depth && sameFolded(item.slice(0, depth), folder, os))) return true;
  }
  return false;
}

/** A Windows name that may be another file's (lane J's rules, shared here by #179's review, check 2): an alternate data
 *  stream (`a.json:x`, `a.json::$DATA`), which opens the file itself, or an 8.3 short name (`MOSS~1`), which the disk
 *  answers to without listing it. A drive (`C:`) as the first name is neither.
 *
 *  This judges a path as written. The real Windows fence (lane C) first canonicalises the paths it is handed, as the OS
 *  would open them, before it judges them here and before `judge`: device and long-path prefixes (`\\?\`, `\\.\`,
 *  `\\?\GLOBALROOT\…`), UNC paths (`\\server\share\…`, including `\\localhost\C$\…` and `\\127.0.0.1\…`
 *  back to this disk), `/` and `\` alike, and junctions, symlinks and mount points resolved to their real paths
 *  (#187's review). */
export function windowsAlias(path: string): string | undefined {
  const names = namesOf(path);
  return names.find((n, i) => (n.includes(":") && !(i === 0 && /^[A-Za-z]:$/.test(n))) || /~\d/.test(n));
}

/** The hooks folder of the repo a plant targets (`<repo>/.git/hooks`, bare repos `<name>.git/hooks`), when the
 *  path sits at or under it and the repo under `home` — any repo there. Compared folded, so another case can't
 *  dodge it. `login-start`: a hook runs later, outside the sandbox (spec item 1116). */
export function gitHooksRoot(path: string, home: string, os?: Os): string | null {
  const parts = path.split(/[\\/]/).filter((s) => s !== "");
  const hp = home.split(/[\\/]/).filter((s) => s !== "");
  if (parts.length <= hp.length) return null;
  const same = (a: string, b: string) => foldName(a, os) === foldName(b, os);
  const endsGit = (s: string) => foldName(s.length >= 4 ? s.slice(-4) : s, os) === foldName(".git", os);
  if (!hp.every((h, i) => same(h, parts[i]!))) return null; // not under the home
  for (let i = hp.length; i + 1 < parts.length; i++) {
    if (endsGit(parts[i]!) && same(parts[i + 1]!, "hooks")) {
      const sep = path.includes("\\") ? "\\" : "/";
      return (/^[\\/]/.test(path) ? sep : "") + parts.slice(0, i + 2).join(sep);
    }
  }
  return null;
}

/** The `python*` folder names inside a `lib` folder (a user site lives in each one's `site-packages`), from the
 *  folder names on the disk; `[]` where the disk has none or can't be read (the fake's fictional paths). */
export function pythonSiteDirNames(listLib: () => string[]): string[] {
  try {
    return listLib().filter((n) => n.toLowerCase().startsWith("python"));
  } catch { return []; }
}

export interface JudgeOptions {
  /** The computer's OS, for its folding rules (`foldName`). */
  os?: Os;
  /** The MOSS home, for the second wall (`nonAsciiAlias`). */
  mossHome?: string;
  /** Who the operation is for, for `caller` items (`forCaller`); none reaches none of them. */
  caller?: FenceContext;
}

/** The verdict for `op` against a fenced set; the fake and any implementation share it. Names compare folded
 *  (`foldName`) on every OS, and with `mossHome` a name that isn't ASCII where MOSS names things is refused as
 *  `moss-home` (`nonAsciiAlias`). */
export function judge(set: readonly FencedPath[], op: FenceOp, o: JudgeOptions = {}): FenceVerdict {
  const writes = op.op === "write" || op.op === "delete" || op.op === "move";
  const paths = op.op === "move" ? [op.path, op.to] : [op.path];
  const inside = (p: string, r: string) => isInsideFolded(p, r, o.os);
  if (o.os === "windows") for (const path of paths) if (windowsAlias(path) !== undefined) return { allowed: false, reason: "alias", path };
  for (const path of paths) {
    // The pattern items first (#197's check 4): by where the path is, whatever list of bots or sessions is known.
    const pattern = o.mossHome === undefined ? undefined : patternItemAt(path, o.mossHome, o.os);
    if (pattern?.kind === "bot-memory") {
      // `bots/` and `bots/<x>` hold memory: never deleted, moved or written over. Inside `bots/<x>/memory`, only its bot.
      if (!pattern.inside && writes) return { allowed: false, reason: "bot-memory", path: pattern.root };
      if (pattern.inside) {
        if (!reachesMemoryFolder(pattern.folder, o.caller, o.os, !writes)) return { allowed: false, reason: "bot-memory", path: pattern.root };
        if (writes && foldPath(path, o.os) === foldPath(pattern.root, o.os)) return { allowed: false, reason: "bot-memory", path: pattern.root };
      }
    } else if (pattern?.kind === "sessions-runtime" && (writes || (!o.caller?.user && !isBotCaller(o.caller)))) {
      // A bot's own sessions read it (the controller's ruling: it holds only each session's runtime transcript id,
      // `{ backendSessionId }`, no credential, token or approval); nobody but the core writes it.
      return { allowed: false, reason: "sessions-runtime", path: pattern.root };
    }
    for (const item of set) {
      if (item.deny === "caller") continue; // judged by its pattern above
      // A plugin's own data folder is its own (the controller's ruling): inside it, `plugin-data` lets that plugin in.
      if (item.kind === "plugin-data" && insideOwnPluginData(path, o.caller, o.mossHome, o.os)) continue;
      // A bot's workshop (`FenceContext.workshop`): inside a plugin it built, `plugins` lets its own sessions write.
      if (item.kind === "plugins" && insideWorkshop(path, item.path, o.caller, o.os)) continue;
      if (writes) {
        if (inside(path, item.path) || inside(item.path, path)) return { allowed: false, reason: item.kind, path: item.path };
      } else if (item.deny === "read-write" && inside(path, item.path)) {
        return { allowed: false, reason: item.kind, path: item.path };
      }
    }
  }
  // Last, above what's fenced by kind: the MOSS home is default-deny for every tool and runner (the controller's
  // ruling on #197's follow-up): only its own session's outputs, its bot's scratch and routines, its bot's own folder
  // (read) and memory (read and write), and a plugin's own data folder let it in.
  if (o.mossHome !== undefined && !o.caller?.user) {
    for (const path of paths) {
      if (!homeAllows(path, writes, o.caller, o.mossHome, o.os)) {
        const at = patternItemAt(path, o.mossHome, o.os);
        if (at !== undefined) return { allowed: false, reason: at.kind, path: at.root };
        return { allowed: false, reason: "moss-home", path: o.mossHome };
      }
    }
  }
  if (o.mossHome !== undefined) {
    for (const path of paths) {
      if (nonAsciiAlias(path, set, o.mossHome, o.os)) return { allowed: false, reason: "moss-home", path: o.mossHome };
    }
  }
  return { allowed: true };
}

// -------------------------------------------------------------------------------------------------
// Persistence and auto-run (the #301 review, the controller's ruling of November 8, and its review on #308): the places
// where a file written now runs OUTSIDE any sandbox later (at the user's next shell, login, SSH session, editor, git
// command, package install or Python start) or changes how a coding agent sandboxes itself or which servers it runs.
// The fence's `login-start` and `agent-installs` items carry them (fence/layout.ts), so every runner's sandbox and file
// tools refuse writes there; a code session the user drives asks instead (no "always"), through the protected-path card
// (runtime-sdk/protected-paths.ts). One list, here; what only the user's own settings can say (where git's templates
// and hooks are, a ZDOTDIR, PYTHONSTARTUP, a Documents folder OneDrive moved) comes in as `RunLaterExtras`
// (fence/run-later.ts reads them).
// -------------------------------------------------------------------------------------------------

/** What the user's own settings add to the list (`fence/run-later.ts`), each an absolute path in `os`'s form. */
export interface RunLaterExtras {
  /** git's `init.templateDir` and `core.hooksPath` from the user's global config files. */
  readonly gitDirs?: readonly string[];
  /** The files git's global config includes (`include.path`, `includeIf … path`), however deep, whether or not they
   *  exist yet: each is read as the global config, so a write there sets `core.hooksPath` or `core.fsmonitor`. */
  readonly gitFiles?: readonly string[];
  /** `$ZDOTDIR` when it isn't the home (a folder). */
  readonly envPaths?: readonly string[];
  /** `$PYTHONSTARTUP` (a file). */
  readonly envFiles?: readonly string[];
  /** The files the user's shell start files `source` by a literal path (`fence/run-later.ts`'s `sourcedFiles`): each is code the next
   *  shell runs, so each FILE is held (never its folder: `nvm install` and `asdf install` write beside it). */
  readonly sourcedFiles?: readonly string[];
  /** What `~/.ssh/config`'s `Include` lines name: a file, or the folder a glob (`config.d/*`) lives in. */
  readonly sshIncludes?: readonly RunLaterEntry[];
  /** A cap on the start-file / ssh look was hit: which file, and how many names (or files) were not looked for. `moss-core doctor` prints these. */
  readonly notes?: readonly string[];
  /** Windows: the Documents known folder, when OneDrive (or the user) moved it from `<home>\Documents`. */
  readonly documents?: string;
  /** The other installs' homes and the old app's data folders (`other-installs.ts`'s `otherInstallPlaces`): another
   *  install runs what is written there, outside MOSS's sandbox. Folders. */
  readonly otherInstalls?: readonly string[];
}

/** A path under `home` in `os`'s own form. */
function underHome(os: Os, home: string, parts: readonly string[]): string {
  const sep = os === "windows" ? "\\" : "/";
  return [home.replace(/[\\/]+$/, ""), ...parts].join(sep);
}

/** The shells' start and end files, on every OS (Git Bash and WSL-style shells read them on Windows too), and
 *  readline's `.inputrc` (its macros type commands). */
export const SHELL_FILES = [
  ".zshrc", ".zprofile", ".zshenv", ".zlogin", ".zlogout", ".bashrc", ".bash_profile", ".profile", ".bash_login",
  ".bash_logout", ".cshrc", ".tcshrc", ".login", ".kshrc", ".inputrc",
] as const;

/** The version managers' files a shell start file sources (macOS and Linux), home-relative. */
export const VERSION_MANAGER_SOURCED: readonly string[] = [
  ".nvm/nvm.sh", ".nvm/bash_completion", ".sdkman/bin/sdkman-init.sh", ".asdf/asdf.sh", ".rvm/scripts/rvm",
  // conda's start file lives under its install prefix; `~/.conda` is its user data (environments.txt, pkgs, envs), never
  // a prefix, so it isn't held (the coordinator's ruling: holding it only cost `conda create` on a Mac).
  ...["miniconda3", "anaconda3", "miniforge3", "mambaforge"].map((h) => `${h}/etc/profile.d/conda.sh`),
];

/** Folders and files under `.config` that a shell, an editor or a tool runs from, on every OS. */
const CONFIG_RUN_LATER = [
  ["fish"], ["zsh"], ["nushell"], ["nvim"], ["tmux"], ["git"], ["pip"],
] as const;

/** The folders under the user's home a shell finds commands in (a planted program runs by name): ONE list, owned here, used by the
 *  fence's run-later list below and by the settings path's PATH folders (`sandbox-settings.ts`). Relative to the home, `/` between names. */
export const HOME_PATH_FOLDERS_BEFORE_AUDIT = 4;
export const HOME_PATH_FOLDERS: readonly string[] = [
  ".local/bin", "bin", ".cargo/bin", ".bun/bin", // (the list before lane MQ's audit: the first four)
  ".deno/bin", "go/bin", ".npm-global/bin", ".volta/bin", ".krew/bin",
  ".yarn/bin", ".dotnet/tools", ".ghcup/bin", ".cabal/bin", ".config/composer/vendor/bin",
  // NOT the version managers' shims (asdf's, mise's, pyenv's, rbenv's, nodenv's): an install ends in a reshim there, which a bot's
  // `asdf install` / `mise install` must be able to do, while the installs themselves stay open. NOT PNPM_HOME (its store sits beside its binaries).
];

/** One entry of the list: a folder (everything inside it) or a single file. */
export interface RunLaterEntry {
  readonly path: string;
  readonly file: boolean;
  /** Added by lane MQ's audit (mq-17), not in the list the tip had: such an entry is held only while it can be held without MOSS making anything in the person's
   *  home (`heldNow` in fence/run-later.ts): the places it names are never made for it. */
  readonly added?: boolean;
}

/** The places added by lane MQ's audit of the run-later list (mq-17, the coordinator's rulings per entry): a path where a file written now
 *  runs code, or names a program that runs, later and OUTSIDE the sandbox as the person, and that an ordinary bot task never writes. Each is
 *  a fixture row in test/fence/run-later-list.test.ts. `f` is a file, `d` a folder (everything inside it). */
export function moreRunLater(os: Os, f: (...parts: string[]) => void, d: (...parts: string[]) => void): void {
  // Shell start files' neighbours: sourced by the stock start files, or by what installers append to them.
  f(".bash_aliases"); f(".cargo", "env");
  // Plugin managers and frameworks whose whole tree a start file sources (NOT .nvm, .sdkman, .rvm, .asdf: a bot installs versions there).
  d(".oh-my-zsh"); d(".tmux", "plugins"); d(".zinit"); d(".zplug"); d(".antigen"); d(".zgen");
  // Prompts, environment managers, REPLs and tools that run a config's commands at their start.
  f(".config", "starship.toml"); d(".config", "direnv"); d(".config", "mise"); f(".asdfrc"); f(".mise.toml");
  // Jupyter's config files (Python run at each server start), not its folder: a bot's `jupyter lab` saves its workspaces and settings there.
  for (const kind of ["", "_notebook", "_server", "_lab", "_console", "_nbconvert", "_qtconsole"]) for (const ext of ["py", "json"]) f(".jupyter", `jupyter${kind}_config.${ext}`);
  f(".psqlrc"); f(".mavenrc"); f(".screenrc"); f(".lessfilter"); f(".lesskey"); f(".mailcap");
  f(".pdbrc"); f(".pdbrc.py"); f(".pylintrc"); f(".config", "pylintrc"); f(".irbrc"); f(".pryrc");
  // Debuggers, R and Julia read a start file in the home at every start.
  f(".lldbinit"); f(".lldbinit-Xcode"); f(".gdbinit"); d(".config", "gdb"); f(".Rprofile"); f(".Renviron"); f(".julia", "config", "startup.jl");
  // Terminal emulators whose config is code (a `wezterm.lua`) or names a program to run.
  f(".wezterm.lua"); for (const t of ["wezterm", "kitty", "alacritty", "ghostty"]) d(".config", t);
  f(".curlrc"); f(".wgetrc"); f(".forward"); f(".procmailrc"); f(".rhosts");
  // Editors: emacs and vim's other homes, and the user settings, tasks, keybindings and extensions of the editors that run code at their start.
  d(".config", "emacs"); d(".doom.d"); d(".config", "doom"); f(".spacemacs"); d(".spacemacs.d"); d(".config", "vim");
  for (const editor of ["Code", "Cursor"]) {
    const base = os === "macos" ? ["Library", "Application Support", editor, "User"] : [".config", editor, "User"];
    for (const name of ["settings.json", "tasks.json", "keybindings.json"]) f(...base, name);
  }
  for (const name of ["settings.json", "tasks.json", "keymap.json"]) f(".config", "zed", name);
  d(".vscode", "extensions"); d(".cursor", "extensions");
  // Package managers' and build tools' user settings: a registry, a script shell, a JVM argument or an agent.
  f(".config", "pnpm", "rc"); f(".condarc"); f(".gradle", "gradle.properties"); f(".m2", "settings.xml");
  // NuGet's user config and its extra configs (the security reviewer's blocker 2 on 133e4ce37): a package source or a
  // `globalPackagesFolder` a command plants there is where the person's next `dotnet restore` takes MSBuild code from.
  // Held whether or not it holds a credential (its READ rule is `nugetConfigHoldsCredentials`'s). The lowercase name and
  // the `config` folders: NuGet's documented and case-sensitive spellings (NUGET_CONFIG_SPELLINGS).
  for (const rel of nugetConfigSpellings(os)) (/\.config$/i.test(rel) ? f : d)(...rel.split("/"));
  // The files a start file SOURCES from the version managers (the security reviewer on 064e04fe2): a line a command
  // appends there runs in the person's next terminal and at the engine's next start. Only the files, never the folders
  // (`.nvm/versions` and `.sdkman/candidates` stay writable: `nvm install` and `sdk install` write there, never these).
  if (os !== "windows") for (const rel of VERSION_MANAGER_SOURCED) f(...rel.split("/"));
  // Cloud, container and database tools whose config names a program that runs (credential_process, credential helpers, exec plugins, a pager).
  f(".aws", "config"); f(".docker", "config.json"); d(".docker", "cli-plugins"); f(".kube", "config");
  f(".gnupg", "gpg-agent.conf"); f(".my.cnf");
  d(".ssh", "config.d");
  if (os === "macos") {
    // Window-manager and key-remapper configs a login runs (Hammerspoon's is Lua).
    d(".hammerspoon"); for (const t of ["karabiner", "skhd", "yabai", "aerospace"]) d(".config", t); f(".aerospace.toml");
    f("Library", "Preferences", "pnpm", "rc");
    f("Library", "Preferences", "com.apple.Terminal.plist"); f("Library", "Preferences", "com.googlecode.iterm2.plist");
    d("Library", "Application Support", "iTerm2", "DynamicProfiles"); d("Library", "Application Support", "pip");
    for (const name of ["Input Methods", "QuickLook", "PreferencePanes", "Internet Plug-Ins", "Spotlight", "StartupItems"]) d("Library", name);
    d("Library", "Audio", "Plug-Ins"); d("Library", "Screen Savers");
  } else if (os === "linux") {
    d(".local", "share", "applications"); f(".config", "mimeapps.list"); d(".config", "autostart-scripts");
    d(".local", "share", "gnome-shell", "extensions"); d(".local", "share", "nautilus", "scripts"); d(".local", "share", "nemo", "scripts");
    for (const wm of ["awesome", "qtile", "bspwm", "herbstluftwm", "lxsession", "sxhkd"]) d(".config", wm);
    f(".xbindkeysrc");
  }
}

/** The list with each entry's shape (a test fixture plants a file at a file entry, and inside a folder entry). */
export function autoRunEntries(os: Os, home: string, extras: RunLaterExtras = {}): RunLaterEntry[] {
  const out: RunLaterEntry[] = [];
  const f = (...parts: string[]) => { out.push({ path: underHome(os, home, parts), file: true }); };
  const d = (...parts: string[]) => { out.push({ path: underHome(os, home, parts), file: false }); };
  // Shells, readline, editors, tmux.
  for (const name of SHELL_FILES) f(name);
  f(".vimrc"); d(".vim"); f(".emacs"); d(".emacs.d"); f(".tmux.conf");
  // Folders where ANY file runs (the security review on lane XC's C): IPython's profiles (each `profile_*/startup/*.py`
  // runs at every start, and its config is Python) and oh-my-zsh's `custom/*.zsh`, sourced by every shell.
  d(".ipython"); d(".oh-my-zsh", "custom");
  // Folders a shell's start file sources whole (Fedora's default `.bashrc` sources every file in `.bashrc.d`; the
  // same pattern for zsh and the login profile), on every OS a home has them (the coordinator's ruling).
  d(".bashrc.d"); d(".zshrc.d"); d(".profile.d");
  for (const parts of CONFIG_RUN_LATER) d(".config", ...parts);
  // SSH's files that run or admit something: `rc` runs at each login, `config` holds `ProxyCommand`/`LocalCommand`,
  // `environment` is read by sshd, the keys admit whoever holds them. `known_hosts` stays writable (ssh writes it).
  for (const name of ["rc", "config", "environment", "authorized_keys", "authorized_keys2"]) f(".ssh", name);
  // git: hooks, fsmonitor, the pager and `!` aliases in the global config; the templates every `git init` copies.
  f(".gitconfig"); d(".git-templates");
  // The folders on the PATH a user's shell finds commands in first (`HOME_PATH_FOLDERS`, the one list).
  HOME_PATH_FOLDERS.forEach((rel, i) => { if (i < HOME_PATH_FOLDERS_BEFORE_AUDIT) d(...rel.split("/")); else out.push({ path: underHome(os, home, rel.split("/")), file: false, added: true }); });
  // Package managers' configs (scripts, registries, init scripts) and Python's: a `.pth` or `usercustomize.py` in the
  // user site-packages runs at every Python start, so the whole user tree is held (`pip install --user` asks).
  f(".npmrc"); f(".yarnrc"); f(".yarnrc.yml"); f(".bunfig.toml"); f(".cargo", "config.toml"); f(".cargo", "config");
  d(".gradle", "init.d"); f(".gradle", "init.gradle"); d(".pip");
  moreRunLater(os, (...p) => { out.push({ path: underHome(os, home, p), file: true, added: true }); }, (...p) => { out.push({ path: underHome(os, home, p), file: false, added: true }); });
  if (os === "macos") {
    d("Library", "LaunchAgents"); d("Library", "LaunchDaemons");
    d("Library", "Application Support", "com.apple.backgroundtaskmanagementagent");
    d("Library", "Application Support", "com.apple.backgroundtaskmanagementd");
    f("Library", "Preferences", "com.apple.loginwindow.plist");
    d("Library", "Application Support", "iTerm2", "Scripts", "AutoLaunch");
    d("Library", "Workflows", "Applications", "Folder Actions");
    d("Library", "Python");
    // Scripts and services macOS runs from the user's menus and apps (the Script menu, the Services menu, sandboxed
    // apps' script folders): whole folders (the coordinator's ruling).
    d("Library", "Scripts"); d("Library", "Services"); d("Library", "Application Scripts");
  } else if (os === "linux") {
    d(".config", "autostart"); d(".config", "systemd", "user"); d(".local", "share", "systemd", "user");
    d(".config", "environment.d"); f(".pam_environment"); f(".xprofile"); f(".xinitrc"); f(".xsession"); f(".xsessionrc");
    d(".config", "plasma-workspace", "env"); d(".config", "plasma-workspace", "shutdown");
    d(".config", "i3"); d(".i3"); d(".config", "sway"); d(".config", "hypr"); d(".config", "openbox");
    d(".local", "lib");
  } else {
    const docs = [underHome(os, home, ["Documents"])];
    if (extras.documents !== undefined && extras.documents.toLowerCase() !== docs[0]!.toLowerCase()) docs.push(extras.documents);
    d("AppData", "Roaming", "Microsoft", "Windows", "Start Menu", "Programs", "Startup");
    for (const doc of docs) out.push({ path: `${doc}\\PowerShell`, file: false }, { path: `${doc}\\WindowsPowerShell`, file: false });
    d("AppData", "Roaming", "Python"); d("AppData", "Roaming", "pip");
  }
  for (const p of extras.gitDirs ?? []) out.push({ path: p, file: false });
  for (const p of extras.gitFiles ?? []) out.push({ path: p, file: true });
  for (const p of extras.envPaths ?? []) out.push({ path: p, file: false });
  for (const p of extras.envFiles ?? []) out.push({ path: p, file: true });
  for (const p of extras.otherInstalls ?? []) out.push({ path: p, file: false });
  for (const p of extras.sourcedFiles ?? []) out.push({ path: p, file: true, added: true });
  for (const e of extras.sshIncludes ?? []) out.push({ ...e, added: true });
  // One entry per path, in first-seen order; a path the list had before the audit stays unmarked even when an added entry names it too.
  const first = new Map<string, RunLaterEntry>();
  for (const e of out) {
    const have = first.get(e.path);
    if (have === undefined) first.set(e.path, e);
    else if (have.added === true && e.added !== true) first.set(e.path, e);
  }
  return [...first.values()];
}

/** Where a file starts something later, outside any sandbox, under `home`. HKCU's `Run` and `RunOnce` keys aren't
 *  paths: the Windows sandbox (#207) has to deny them, a gap until it lands (the Windows release blocker). */
export function autoRunPaths(os: Os, home: string, extras: RunLaterExtras = {}): string[] {
  return autoRunEntries(os, home, extras).map((e) => e.path);
}

/** The coding agents' own settings, which change how they sandbox themselves or which commands they run (MCP servers,
 *  hooks): Claude Code's whole folder and its `.claude.json` (user-scope MCP servers), Codex's config, Gemini's
 *  folder, Cursor's folder and OpenCode's. Lane K's writers deny these per backend; the fence holds them for every
 *  runner. */
export function agentConfigPaths(os: Os, home: string): string[] {
  return agentConfigEntries(os, home).map((e) => e.path);
}

/** `agentConfigPaths` with each entry's shape. */
export function agentConfigEntries(os: Os, home: string): RunLaterEntry[] {
  const u = (...parts: string[]) => underHome(os, home, parts);
  return [
    { path: u(".claude"), file: false }, { path: u(".claude.json"), file: true },
    { path: u(".codex", "config.toml"), file: true },
    { path: u(".gemini"), file: false },
    { path: u(".cursor"), file: false },
    { path: u(".config", "opencode"), file: false },
  ];
}

/** The credential files package managers and other tools keep in the user's home, denied to every fenced process
 *  whatever else allows them (S4), and part of `SECRET_READ_PLACES`. Relative to the user's home. */
export const CREDENTIAL_FILES: readonly string[] = [
  ".npmrc", ".yarnrc", ".yarnrc.yml", ".cargo/credentials", ".cargo/credentials.toml", ".netrc", ".docker/config.json", ".aws",
  ".config/gh", ".config/hub", ".git-credentials", ".config/git/credentials", ".pypirc", ".pip/pip.conf", ".config/pip/pip.conf",
  ".gem/credentials", ".ssh", ".gnupg", ".kube", ".config/gcloud", ".azure", ".terraform.d/credentials.tfrc.json",
  ".bun/install/credentials", ".config/uv/credentials", ".local/share/uv/credentials",
];

/** The coding agents' sign-in files (their tokens; their settings are `agentConfigPaths`, write-held), relative to the
 *  user's home: a bot never reads them (`SECRET_READ_PLACES`), and no plugin's process reads or writes them whatever
 *  folder of theirs it names (the plugin fence's last deny, P5). The owner's standing rule: a plan's usage is read
 *  through the tool's own install, never its token. ONE list for both. */
export const CODING_AGENT_SIGN_INS: readonly string[] = [
  ".codex/auth.json", ".claude/.credentials.json", ".local/share/opencode/auth.json", ".gemini/oauth_creds.json", ".gemini/google_accounts.json",
];

/** What a secret place holds, for the refusal a bot gets (it names the class, never the file's content). */
export type SecretClass =
  | "SSH or GPG keys" | "cloud credentials" | "a package registry's token" | "a developer tool's sign-in"
  | "the Keychain" | "a browser's cookies and saved logins" | "a password manager's store" | "a coding agent's sign-in"
  | "an app's sign-in tokens" | "shell history" | "the user's mail and messages";

/** One secret place: a folder (everything in it) or a file, relative to the user's home, `/` between names. */
export interface SecretPlace {
  readonly path: string; readonly cls: SecretClass; readonly os?: readonly Os[];
  /** Denied only when the condition by this name says the file there holds a secret, judged each time the list is
   *  applied (the shell's read denies at each draw, the file tools' check); without it, always. The contract names the
   *  condition only: its check reads the file, so it lives with the fence (fence/nuget-config.ts) and is registered here
   *  (`registerSecretCondition`). Unregistered, the place counts as holding one (fails closed). */
  readonly when?: SecretCondition;
}

/** The conditions a secret place can carry. */
export type SecretCondition = "nuget-credentials";
const secretConditions = new Map<SecretCondition, (absolutePath: string) => boolean>();
/** The fence registers each condition's check (it reads files; a contract doesn't). Set once (the security reviewer's
 *  nit): a second registration for a name is refused (false) and the first check stays, so no stray call in the engine
 *  can replace it with one that always answers "no credential". */
export function registerSecretCondition(name: SecretCondition, check: (absolutePath: string) => boolean): boolean {
  if (secretConditions.has(name)) return false;
  secretConditions.set(name, check);
  return true;
}

/** NuGet's user config, every spelling it reads on macOS and Linux, home-relative. From NuGet's "Common NuGet
 *  configurations" page (learn.microsoft.com, 2024-07-15): `NuGet.Config` in `~/.nuget/NuGet` (the .NET CLI) and
 *  `~/.config/NuGet` (Mono, NuGet.exe), the additional user-wide configs `~/.nuget/config/*.config` and
 *  `~/.config/NuGet/config/*.config` (5.7 and later), and `NuGetDefaults.Config` in `$XDG_DATA_HOME` (its package
 *  sources; `~/.local/share`, and `~/.local/share/NuGet` until a runner settles which one NuGet reads). The lowercase `nuget.config` is NOT in that page (a case-sensitive file system): held
 *  anyway, unverified. */
/** The lowercase spellings: a file of their own only on a case-sensitive file system (Linux). Never fenced items of
 *  their own: the fence's check folds case on every system, so `NuGet.Config`'s item already refuses them for the file
 *  tools, and a second item naming the same file folded would be named twice (the fence conformance). On Linux a bot's
 *  shell write-denies them by their own spelling (`botSandboxSettings`). */
export const NUGET_LOWERCASE_SPELLINGS: readonly string[] = [".nuget/NuGet/nuget.config", ".config/NuGet/nuget.config"];
/** NuGet's spellings as fenced items (every system): without the lowercase ones. */
export function nugetConfigSpellings(_os: Os): readonly string[] {
  return NUGET_CONFIG_SPELLINGS.filter((p) => !NUGET_LOWERCASE_SPELLINGS.includes(p));
}
export const NUGET_CONFIG_SPELLINGS: readonly string[] = [
  ".nuget/NuGet/NuGet.Config", ".nuget/NuGet/nuget.config", ".config/NuGet/NuGet.Config", ".config/NuGet/nuget.config",
  ".nuget/config", ".config/NuGet/config", ".local/share/NuGetDefaults.Config", ".local/share/NuGet/NuGetDefaults.Config",
];

const CREDENTIAL_CLASS: Readonly<Record<string, SecretClass>> = {
  ".ssh": "SSH or GPG keys", ".gnupg": "SSH or GPG keys",
  ".aws": "cloud credentials", ".config/gcloud": "cloud credentials", ".azure": "cloud credentials", ".kube": "cloud credentials",
  ".docker/config.json": "cloud credentials", ".terraform.d/credentials.tfrc.json": "cloud credentials",
  ".config/gh": "a developer tool's sign-in", ".config/hub": "a developer tool's sign-in", ".git-credentials": "a developer tool's sign-in",
  ".config/git/credentials": "a developer tool's sign-in", ".netrc": "a developer tool's sign-in",
};

/** The places in the user's home a bot never reads: not with Read, Grep or Glob (refused with no card, and a search
 *  from above skips them), not through an agent's request, and not from its sandboxed shell (the sandbox's `denyRead`,
 *  stage 2). The coordinator's ruling of November 11: the shell may read nothing Read would not read without a card,
 *  and Read reads none of these. ONE list: the file tools' check (`fence/secret-reads.ts`) and the sandbox use it.
 *  Exact folders, never a wildcard over `Application Support`. A command that really needs one (git over SSH reads
 *  `~/.ssh`) is for the user to run, or (stage 3) a command outside the sandbox on its own card.
 *
 *  Left readable on purpose: `~/.gitconfig` and `~/.config/git/config` (git stops with a fatal error when its global
 *  config exists and can't be read, and "use git read commands" must work). A token written into a global gitconfig
 *  (a URL with a password, `[http] extraHeader`) is a known residual, and so are a project's own `.env` files (the
 *  coordinator's ruling: bots work in projects). The MOSS home's sessions and other bots'
 *  memories stay readable to bots (the owner's open-access ruling of November 9); its keys are `BOT_READ_DENIED`. */
export const SECRET_READ_PLACES: readonly SecretPlace[] = [
  ...CREDENTIAL_FILES.map((path): SecretPlace => ({ path, cls: CREDENTIAL_CLASS[path] ?? "a package registry's token" })),
  { path: ".config/glab-cli", cls: "a developer tool's sign-in" },
  // Cloud, database and deploy tools' keys and tokens.
  ...[".oci", ".s3cfg", ".boto", ".config/rclone", ".fly", ".config/.wrangler", ".config/sops", ".vault-token"]
    .map((path): SecretPlace => ({ path, cls: "cloud credentials" })),
  { path: "Library/Application Support/com.vercel.cli", cls: "cloud credentials", os: ["macos"] },
  { path: ".config/op", cls: "a password manager's store" },
  ...[".pgpass", ".my.cnf"].map((path): SecretPlace => ({ path, cls: "a developer tool's sign-in" })),
  ...[".gradle/gradle.properties", ".m2/settings.xml", ".composer/auth.json", ".config/composer/auth.json"]
    .map((path): SecretPlace => ({ path, cls: "a package registry's token" })),
  // The package managers' and tools' configs that can hold a registry's or feed's password, by each system's place (lane
  // PW, the coordinator's list): Maven's master password, NuGet's user config, pip's config (the Mac's own place;
  // `.pip` and `.config/pip` are CREDENTIAL_FILES), Terraform's CLI config.
  { path: ".m2/settings-security.xml", cls: "a package registry's token" },
  // NuGet's user config: on Windows always; on macOS and Linux only when it holds a credential (`nugetConfigHoldsCredentials`).
  // Its WRITE hold is the run-later list's, whatever it holds.
  ...NUGET_CONFIG_SPELLINGS.flatMap((path): SecretPlace[] => {
    // A spelling that differs only by case is the same file where the file system folds case (macOS, Windows): Linux only.
    const linuxOnly = NUGET_LOWERCASE_SPELLINGS.includes(path);
    return [
      ...(linuxOnly ? [] : [{ path, cls: "a package registry's token", os: ["windows"] } satisfies SecretPlace]),
      { path, cls: "a package registry's token", os: linuxOnly ? ["linux"] : ["macos", "linux"], when: "nuget-credentials" },
    ];
  }),
  { path: ".terraformrc", cls: "cloud credentials" },
  { path: "Library/Application Support/pip/pip.conf", cls: "a package registry's token", os: ["macos"] },
  // Windows: the same tools' places in AppData and the profile (srt-win's own protected list holds some of them for a
  // command; the file tools need them too, and NuGet's and pip's weren't anywhere).
  // npm's global config (`<prefix>\etc\npmrc`, the default prefix `%APPDATA%\npm`) and uv's credential store (its data
  // folder on Windows, `%APPDATA%\uv\data`, and the config folder beside it): registry tokens, as `.npmrc` and uv's Unix places.
  ...["AppData/Roaming/NuGet/NuGet.Config", "AppData/Roaming/NuGet/config", "AppData/Roaming/pip/pip.ini", "pip/pip.ini", "AppData/Roaming/Composer/auth.json",
    "AppData/Roaming/npm/etc/npmrc", "AppData/Roaming/uv/data/credentials", "AppData/Roaming/uv/credentials"]
    .map((path): SecretPlace => ({ path, cls: "a package registry's token", os: ["windows"] })),
  ...["AppData/Roaming/gcloud", "AppData/Roaming/terraform.rc"].map((path): SecretPlace => ({ path, cls: "cloud credentials", os: ["windows"] })),
  ...["AppData/Roaming/GitHub CLI", "AppData/Roaming/postgresql/pgpass.conf"].map((path): SecretPlace => ({ path, cls: "a developer tool's sign-in", os: ["windows"] })),
  { path: ".config/github-copilot", cls: "a developer tool's sign-in" },
  { path: ".password-store", cls: "a password manager's store" },
  // The coding agents' sign-ins (their tokens; their settings are `agentConfigPaths`, write-held).
  ...CODING_AGENT_SIGN_INS.map((path): SecretPlace => ({ path, cls: "a coding agent's sign-in" })),
  // Shell and REPL history (passwords and tokens typed on a command line).
  ...[".zsh_history", ".bash_history", ".sh_history", ".zhistory", ".history", ".python_history", ".node_repl_history",
    ".psql_history", ".mysql_history", ".sqlite_history", ".rediscli_history", ".local/share/fish/fish_history"]
    .map((path): SecretPlace => ({ path, cls: "shell history" })),
  { path: ".zsh_sessions", cls: "shell history", os: ["macos"] },
  // macOS: the Keychain's files, the browsers' profiles, the password managers' and apps' token stores.
  { path: "Library/Keychains", cls: "the Keychain", os: ["macos"] },
  ...["Google/Chrome", "Google/Chrome Beta", "Google/Chrome Canary", "Chromium", "Microsoft Edge", "BraveSoftware", "Arc",
    "Vivaldi", "com.operasoftware.Opera", "Firefox", "Orion"]
    .map((app): SecretPlace => ({ path: `Library/Application Support/${app}`, cls: "a browser's cookies and saved logins", os: ["macos"] })),
  { path: "Library/Safari", cls: "a browser's cookies and saved logins", os: ["macos"] },
  { path: "Library/Cookies", cls: "a browser's cookies and saved logins", os: ["macos"] },
  { path: "Library/Containers/com.apple.Safari", cls: "a browser's cookies and saved logins", os: ["macos"] },
  { path: "Library/Messages", cls: "the user's mail and messages", os: ["macos"] },
  { path: "Library/Mail", cls: "the user's mail and messages", os: ["macos"] },
  ...["1Password", "Bitwarden", "KeePassXC", "Dashlane", "Enpass"]
    .map((app): SecretPlace => ({ path: `Library/Application Support/${app}`, cls: "a password manager's store", os: ["macos"] })),
  { path: "Library/Group Containers/2BUA8C4S2C.com.1password", cls: "a password manager's store", os: ["macos"] },
  ...["Slack", "discord", "Claude", "Code/User/globalStorage", "Cursor/User/globalStorage", "Signal", "Telegram Desktop"]
    .map((app): SecretPlace => ({ path: `Library/Application Support/${app}`, cls: "an app's sign-in tokens", os: ["macos"] })),
  // Linux: the same by its folders.
  { path: ".local/share/keyrings", cls: "the Keychain", os: ["linux"] },
  ...[".config/google-chrome", ".config/google-chrome-beta", ".config/chromium", ".config/microsoft-edge", ".config/BraveSoftware",
    ".config/vivaldi", ".mozilla"]
    .map((path): SecretPlace => ({ path, cls: "a browser's cookies and saved logins", os: ["linux"] })),
  ...[".config/1Password", ".config/Bitwarden"].map((path): SecretPlace => ({ path, cls: "a password manager's store", os: ["linux"] })),
  ...[".config/Slack", ".config/discord", ".config/Code/User/globalStorage", ".config/Signal"]
    .map((path): SecretPlace => ({ path, cls: "an app's sign-in tokens", os: ["linux"] })),
];

/** `SECRET_READ_PLACES` for `os`, as absolute paths under `home` (the OS's own separators). */
export function secretReadPlaces(os: Os, home: string): { path: string; cls: SecretClass }[] {
  return SECRET_READ_PLACES.filter((p) => p.os === undefined || p.os.includes(os))
    .map((p) => ({ path: underHome(os, home, p.path.split("/")), cls: p.cls, when: p.when }))
    .filter((p) => p.when === undefined || (secretConditions.get(p.when)?.(p.path) ?? true))
    .map(({ path, cls }) => ({ path, cls }));
}

/** What a fenced call is told, naming the caller's kind: a plugin is told the fence keeps plugins out, a bot (its
 *  conversation or a side thread) bots, a coding session or agent agents, another computer's call such calls. */
export function fencedOutText(as: Caller, path: string): string {
  const who = as.kind === "plugin" ? "plugins"
    : as.kind === "peer" ? "another environment's calls"
    : as.kind === "session" ? (as.sessionKind === "bot" || as.sessionKind === "side-thread" ? "bots" : "agents")
    : "this caller";
  return `the fence keeps ${who} out of ${path}`;
}
