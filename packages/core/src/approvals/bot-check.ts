// A bot's tool calls through the approval broker (C-M3; replaces INT's `refuseUntilApprovals`): the turn loop's
// `canUseTool(ctx, origin)` (`BotDriverDeps.canUseTool`). Each call becomes one `tool` request at the session's
// computer and level: the broker answers at once where the level, a saved rule or the reviewer allows, and otherwise
// raises a sealed card and the call waits for the person.
//
// What the card says (§5.5, #267's review item 5): its `text` fields hold only MOSS's own table strings (a title, a
// built-in tool's name); everything a model or a plugin chose (a non-built-in tool's name, the command, the input,
// the paths, the device's name) goes in `code` fields, with the characters that hide or reorder text taken out
// (`strings.ts`).
//
// Paths (#267's review items 1 and 2): each path the call names is resolved against the session's working folder
// (its scratch folder, where the turn loop starts the runtime), with `~` expanded and links followed (`realpath`, or
// the nearest folder that exists for a file not made yet), before the request is built, so the fence's rule 3 judges
// the real place, and an edit rule is keyed on that real path: an "always" for `Write(notes.md)` in one folder never
// allows another. Resolving happens on the computer the session runs on: a session on another computer
// (`localComputer` names this one) has its paths sent as given and marked unresolved, and the broker then asks every
// time and never matches or saves a rule for them (the controller's ruling on #267).
import { LEVEL_NAMES } from "../computers/call-cards";
import { lstatSync, realpathSync } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, win32 } from "node:path";
import type { CanUseTool } from "@waifucave/clover-agent-sdk";
import { isReadOnlyShellCommand } from "@waifucave/clover-agent-runtime";
import type { CommandShell } from "./harmless-command";
import { isReadOnlyPowerShellCommand } from "./powershell-read-only";
import { getLongPathName } from "../platform/long-name";
import { TOOL_TITLES } from "./card-words";
import { describedAct, nameInLine, idInSentence } from "./title-name";
import { LEVELS, canonicalJson, type Level, type Os, type SealedValue, type TurnOrigin } from "@waifucave/moss-protocol";
import type { ActionEffect, ApprovalBroker, ApprovalDecision } from "../contracts/approval-broker";
import { ContractError } from "../contracts/common";
import { DECISION_RANK, WRITE_EFFECTS, levelDecision } from "../contracts/approval-broker";
import { fenceContextFor, ownFoldersOf, type Fence } from "../contracts/fence";
import { shortFolder } from "./edit-folders";
import type { HereJudgeOp } from "../tree/here-judge";
import { toolDisplayTitle } from "../runtime-sdk/tool-display";
import { FOLDER_OPTION_ID, type MossApprovalBroker, type MossApprovalRequest } from "./broker";
import type { ToolSettingAnswer } from "./tool-permissions";
import type { BotSessionContext } from "../bots/service";
import type { DeferredCommands } from "../bots/deferred-commands";
import { FETCHES_PER_DOMAIN, FETCHES_PER_TURN, normalUrl, type FetchBudget } from "./seen-urls";
import { browserActionWords, type ReadElement } from "./browser-words";
import { cardPrefix, looksCredentialBearing, plainOf, shownCode } from "./strings";
import { secretPlaceOf, secretReadRefusal } from "../fence/secret-reads";
import { rootCovered, runLaterByName } from "../fence/sandbox-settings";
import { ASK_IN_WORDS, judgedAt } from "./unasked";
import { readSendMessage } from "../sessions/send-message";

const hostOsOf = (): Os => (process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux");

/** The longest command or input a card holds before it says the rest is elsewhere; the protocol caps code at 64,000. */
export const CODE_MAX = 60_000;
/** The most paths one card lists. */
const PATHS_MAX = 200;

/** What each built-in tool of the agent SDK does, for the level table (§9.1). Keyed by the built-in's identity: a
 *  call is a built-in's only when its name is one of these and the session's host serves no tool of that name itself
 *  (`hostTools`); an MCP tool (`mcp__…`), a plugin's or a host's tool is `other`, whatever it calls itself. */
const BUILTIN_EFFECTS: ReadonlyMap<string, ActionEffect> = new Map<string, ActionEffect>([
  ["Read", "read"], ["NotebookRead", "read"], ["LS", "read"], ["BashOutput", "read"], ["TaskOutput", "read"], ["TaskGet", "read"],
  ["TaskList", "read"], ["ListMcpResourcesTool", "read"], ["ReadMcpResourceTool", "read"],
  ["Glob", "search"], ["Grep", "search"], ["WebSearch", "search"],
  ["Write", "edit"], ["Edit", "edit"], ["MultiEdit", "edit"], ["NotebookEdit", "edit"],
  ["Bash", "execute"], ["PowerShell", "execute"], ["Monitor", "execute"], ["KillShell", "execute"], ["KillBash", "execute"],
  ["WebFetch", "fetch"],
  ["TodoWrite", "think"], ["ExitPlanMode", "think"], ["AskUserQuestion", "think"], ["TaskCreate", "think"], ["TaskUpdate", "think"],
]);

/** The agent SDK's built-in tools' names (the Glossary reserves them, so no plugin's skill or agent stands in for one). */
export const BUILTIN_TOOL_NAMES: readonly string[] = [...BUILTIN_EFFECTS.keys()];

/** The built-ins whose command is the call (`command`), keyed on the exact command in a rule. */
const COMMAND_TOOLS: ReadonlySet<string> = new Set(["Bash", "PowerShell", "Monitor"]);

/** The card's title for each effect, from MOSS's own table. */
const TITLES = TOOL_TITLES;

/** The core's own tools a bot's host serves, beside the built-ins (§6.7), by what each does: listing is a read;
 *  stopping a task the bot started (`AgentManager.stop` refuses any session another bot or the user started) and
 *  starting an agent stay inside MOSS (an outside agent's start is judged by `agentStartPolicy`, in `botApprovalCheck`),
 *  so at ask for risky actions they run without asking (the owner's ruling). A message runs without
 *  asking only to the bot's own sessions or to a session at a level no wider than the bot's (`messageTarget`; the
 *  controller's ruling on the confused deputy); to any other, a card that names it. Any other core tool is judged as
 *  a tool. */
export const CORE_TOOL_RULES: ReadonlyMap<string, "read" | "contained"> = new Map([
  // A copy of the bot (bots/fork-tool.ts) works at the bot's own level: each thing it does is judged when it does it.
  ["Fork", "read"],
  ["ListAgents", "read"], ["SendMessage", "contained"], ["TaskStop", "contained"], ["Agent", "contained"],
  // A bot's talk with its own person (bots/messages/tools.ts): sending a message, correcting it, reacting, and looking up their own conversation. It was
  // never on a card when a bot's words were shown as it wrote them, and isn't now. Putting a file into the library is the first half of sending it: checked
  // as the sending always was, and shown to nobody.
  ["MessagePerson", "read"], ["UploadFiles", "read"], ["EditMessage", "read"], ["ReactToMessage", "read"], ["SearchConversation", "read"], ["ReadConversation", "read"],
  // What an agent backend offers (its model list): nothing is started.
  ["AgentModels", "read"],
  // Asking itself costs nothing: the tool raises its own card for what it asks (`request-access.ts`).
  ["RequestAccess", "read"],
  // These core tools own their change cards. Their names are reserved only for a granted conversation.
  ["SettingsSearch", "read"], ["SettingsGet", "read"], ["SettingsSet", "read"], ["SettingsAction", "read"], ["Secrets", "read"],
  // Lane B's plugin workshop (registry/workshop.ts): checking a folder and reading the bot's own plugin's state are
  // reads; an install stays inside MOSS and lands found, its sealed OK card the user's gate, nothing of it running
  // before the yes (an update of the bot's own plugin is judged by the workshop rule, asking on a card when it adds).
  ["PluginValidate", "read"], ["PluginStatus", "read"], ["PluginInstall", "contained"],
  // Finding a connector or plugin is a read; proposing one asks the person on the plugin's own OK card (registry/suggest.ts), never a second one.
  ["Suggest", "read"],
  // What the connectors offer to read (turn-loop/mcp-resources.ts), as the runtime's own tools for it.
  ["McpResources", "read"],
  // A look at a place in this computer's app (bots/app-screenshot.ts): drawn in a window the user never sees, saved in
  // the bot's own scratch; Settings is never drawn and a card there is a placeholder. Nothing changes.
  ["AppScreenshot", "read"],
  // Finding and loading what isn't loaded (the agent SDK's `hostToolSearch`): a search answers names and descriptions,
  // a load makes a tool callable or returns a skill's words. Nothing runs; each call of a tool it loads is judged as
  // that tool. Without this, every on-demand tool (Glob, Grep, a plugin's tool its manifest doesn't preload) cost a card
  // before its own call was judged at all (the 14c workshop row's red: the builder's PluginNew).
  ["Glossary", "read"],
  // Lane BT (bots as engine data): asking costs nothing; making a bot, and changing another bot's instructions, wait for
  // the person's yes on the tool's own card (bots/records-tools.ts, edit-bot.ts), and a bot's own or made bot's instructions are the
  // fence's rule. Never a second card for the call itself.
  ["MakeBot", "read"], ["EditBot", "read"],
  // An attached session's own tools (tree/computer-tools.ts): listing and attaching change only which computer the session's
  // own tools act on, and nothing runs by them; a transfer between computers is judged where its files are (this computer's
  // judgement of what leaves or lands on its disk, each holder's level and cards), as a `cp` between computers is.
  ["list_environments", "read"], ["attach_environment", "read"], ["transfer_files", "contained"],
  // A file this conversation was given, brought into the session's own folder (sessions/get-file-tool.ts).
  ["get_file", "contained"],
  // A bot's own routines (routines/tool.ts): one runs at the level of its environment, or at most at the level of the routine's run that makes it when that is
  // lower. What it does is judged when it runs. Looking at them changes nothing.
  ["ListRoutines", "read"], ["CreateRoutine", "contained"], ["EditRoutine", "contained"], ["DeleteRoutine", "contained"],
  // The bridge group's own: more input for a command exec_command already started and judged (the harness group, agents/bridge/group.ts).
  ["write_stdin", "contained"],
]);

/** What a declared tool is (the daemon's word, `botApprovalCheck`'s `bundledTool`): a web search or a page fetch (a
 *  plugin's `webSearch`/`webFetch`, on the tree the user OK'd or the build's copy), or a Browser tool (its `browserTools`,
 *  while its plugin holds `browser`). */
export type BundledToolKind = "web-search" | "web-fetch" | "browser";

/** The Browser tool's verbs that only look (or move the bot's own tab by address, which the network filter judges): a read,
 *  no card at any level. `click`, `type`, `key` and `select` act on a page and are the other class. */
export const BROWSER_LOOKING_VERBS: ReadonlySet<string> = new Set(["tabs", "open", "close", "navigate", "back", "forward", "reload", "screenshot", "read", "scroll", "wait"]);
export const BROWSER_ACTING_VERBS: ReadonlySet<string> = new Set(["click", "type", "key", "select"]);

/** Whether `tool` is the agent SDK's built-in of that name in a session whose host serves `hostTools` itself. */
export function isBuiltinTool(tool: string, hostTools: ReadonlySet<string> = new Set()): boolean {
  return BUILTIN_EFFECTS.has(tool) && !hostTools.has(tool);
}

export function effectOf(tool: string, hostTools?: ReadonlySet<string>): ActionEffect {
  return isBuiltinTool(tool, hostTools) ? BUILTIN_EFFECTS.get(tool)! : "other";
}

/** The paths a call names, as its input gives them. */
export function pathsOf(input: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const k of ["file_path", "path", "notebook_path"]) if (typeof input[k] === "string" && input[k] !== "") out.push(input[k] as string);
  return out;
}

/** `path` as the session meets it: `~` expanded, made absolute against `cwd`, and with every link followed; for a
 *  name that doesn't exist yet, its nearest existing folder's real path with the rest joined on. */
export function resolveSessionPath(path: string, cwd: string, home: string = homedir()): string {
  const expanded = path === "~" ? home : path.startsWith("~/") || path.startsWith("~\\") ? join(home, path.slice(2)) : path;
  const abs = isAbsolute(expanded) ? resolve(expanded) : resolve(cwd, expanded);
  const rest: string[] = [];
  let at = abs;
  for (;;) {
    try {
      const real = realpathSync.native(at);
      return rest.length === 0 ? real : join(real, ...rest.reverse());
    } catch {
      const up = dirname(at);
      if (up === at) return abs;
      rest.push(basename(at));
      at = up;
    }
  }
}

/** Whether `path` (absolute) is a run-later place for a bot's file tools: covered by the session's sandbox `denyWrite`
 *  (what the runtime refuses its file tools too); or, wherever it is and at every level, a run-later name or a fixed
 *  PATH folder (`runLaterByName`); or a `.git`, a git directory, what a repository's config names, or a folder on the
 *  user's PATH (`classOf` gives "card"). The daemon's `runsLater`, here so a test runs the same check. */
export function runsLaterPlace(path: string, denyWrite: readonly string[], o: { os: Os; userHome: string; mossHome: string }, classOf: (paths: readonly string[]) => string): boolean {
  return rootCovered(path, denyWrite, o.os) || runLaterByName(path, o) || classOf([path]) === "card";
}

/** One check's draws (`oneCheck`): each session's sandbox as drawn by each source, worked out once; none outside one. */
interface CheckScope { drawn: Map<unknown, Map<object, unknown>>; endFence?: () => void }
let checkScope: CheckScope | undefined;

/** Opens the scope of ONE check: until it ends, the session's sandbox is drawn once (`drawnOnce`: the run-later places and
 *  the shell's roots come from one draw) and the fence's fenced set is worked out once (`MossFence.beginOneFencedSet`,
 *  when `fence` has it). The check ends it before it awaits anything (the broker's answer can wait on a person, and a
 *  level, rule, root or grant changed meanwhile must be in the next draw), and on every return before that (`using`).
 *  Ending it twice is ending it once; a scope opened inside an open one is that one. Nothing is kept from one check to
 *  the next. */
export function oneCheck(fence: unknown): { end(): void; [Symbol.dispose](): void } {
  if (checkScope !== undefined) return { end() {}, [Symbol.dispose]() {} };
  const f = fence as { beginOneFencedSet?: () => () => void } | undefined;
  const mine: CheckScope = { drawn: new Map(), ...(f?.beginOneFencedSet === undefined ? {} : { endFence: f.beginOneFencedSet() }) };
  checkScope = mine;
  const end = () => {
    if (checkScope !== mine) return;
    checkScope = undefined;
    mine.endFence?.();
  };
  return { end, [Symbol.dispose]: end };
}

/** `fn` (synchronous) as one check (`oneCheck`). */
export function inOneCheck<T>(fence: unknown, fn: () => T): T {
  using _scope = oneCheck(fence);
  return fn();
}

/** `draw(ctx)` once per session and source inside one check; at each call outside one. A throw is never kept. */
function drawnOnce<T>(ctx: object, draw: (ctx: never) => T): T {
  if (checkScope === undefined) return draw(ctx as never);
  let bySession = checkScope.drawn.get(draw);
  if (bySession === undefined) checkScope.drawn.set(draw, (bySession = new Map()));
  if (bySession.has(ctx)) return bySession.get(ctx) as T;
  const d = draw(ctx as never);
  bySession.set(ctx, d);
  return d;
}

/** Why a bot's file write to a run-later place is refused (no card is raised for it). */
/** Whether a shell call is a read-only command, for a call that stays in the sandbox. Bash by the runtime's own rule
 *  (`isReadOnlyShellCommand`, agent SDK 0.0.86: the decision its default-mode pre-approval makes for its own Bash; a
 *  substitution, a redirection, a writer anywhere in a chain, a here-document that runs one, or anything it can't parse
 *  is not). Lane WS9. PowerShell by its equal (`isReadOnlyPowerShellCommand`, powershell-read-only.ts: a closed list of
 *  read-only cmdlets and their aliases, git's read-only subcommands, plain words; a script block, a call operator, a
 *  subexpression, a redirection, a writing parameter, a provider that is not the file system or anything it can't read
 *  is not), so an ordinary PowerShell read gets no more cards than its bash counterpart. Every other tool: never. */
export function fencedReadOnlyCommand(tool: string, input: unknown): boolean {
  if ((tool !== "Bash" && tool !== "PowerShell") || input === null || typeof input !== "object" || Array.isArray(input)) return false;
  const i = input as Record<string, unknown>;
  if (i.dangerouslyDisableSandbox !== undefined && i.dangerouslyDisableSandbox !== false) return false;
  if (typeof i.command !== "string" || i.command.trim() === "") return false;
  // A PowerShell command that visibly names a share asks too (the same helper); its own rule also asks for `-Path:\\host`.
  if (tool === "PowerShell") return !namesNetworkPath(i.command) && isReadOnlyPowerShellCommand(i.command);
  // Read as bash joins the lines (a backslash-newline outside single quotes is gone). A command that VISIBLY names a share
  // gets no allowance (`namesNetworkPath`). One that builds a path while it runs (`$HOME/x`, `${x:-/}/host`, `~-/x`) is
  // allowed as on macOS (lane WS11, the controller's ruling): the fence itself refuses a fenced command's share open,
  // by name and by address, before anything is sent, which the fence e2e's guard holds ("MEASURE (lane WS10)" in
  // win-fenced.e2e.test.ts fails if a fenced share open sends a packet or isn't refused).
  return !namesNetworkPath(withoutLineJoins(i.command)) && isReadOnlyShellCommand(i.command);
}

/** Whether a `$'…'` (ANSI-C quoting) opens anywhere: a `$` outside single and double quotes, not escaped, followed by
 *  `'`. A `$'` that only ends a single-quoted span (`grep 'foo$' f`) is a literal dollar and a closing quote, not one. */
function opensAnsiCQuote(command: string): boolean {
  let single = false, double = false;
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (single) { if (c === "'") single = false; continue; }
    if (c === "\\") { i++; continue; }
    if (c === '"') { double = !double; continue; }
    if (c === "$" && !double && command[i + 1] === "'") return true;
    if (c === "'" && !double) single = true;
  }
  return false;
}

/** A command line with every backslash-newline outside single quotes removed, as bash joins the lines before it reads the
 *  words (inside single quotes the pair is literal). Lane WS9. */
export function withoutLineJoins(command: string): string {
  let out = "", single = false, double = false;
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (single) { if (c === "'") single = false; out += c; continue; }
    if (c === '"') { double = !double; out += c; continue; }
    if (c === "'" && !double) { single = true; out += c; continue; }
    if (c === "\\" && command[i + 1] === "\n") { i++; continue; }
    if (c === "\\" && i + 1 < command.length) { out += c + command[i + 1]!; i++; continue; }
    out += c;
  }
  return out;
}

/** Whether a command line names a network path on Windows (the WS9 reviewer's finding): a word starting with two slashes
 *  of either kind (`//host/share`, `\\\\host\\share`, `/\\host`, `\\/host`, the device forms `//./pipe/x` and `//?/UNC/…`,
 *  `\\\\host@SSL\\x` for WebDAV) at the start of the line, after a space, a quote, `=` (`--file=//host/x`), `,`, a
 *  bracket or brace, or a shell operator. Git for Windows' bash hands such a word to Windows as a share: naming one makes
 *  Windows resolve the host and connect to it, which no card would have shown. A doubled slash inside a path
 *  (`./a//b`) is not a word's start. Text only and cautious: it may hold back a command that never reaches a share
 *  (a quoted `//` in a pattern), which then only asks, as a writing command does.
 *
 *  Pessimistic against what the shell removes or expands before the path exists (the controller's hardening): each
 *  word is taken as the shell splits it (unquoted spaces, tabs, newlines and operators), and from it is deleted all that
 *  can vanish or is only syntax: both quote characters, a backslash before a newline, every `$name` and `${…}`, and the
 *  braces and commas of a brace expansion. If what is left (of the word, or of its part after an `=` or a `,`) begins
 *  with two slashes of either kind, the command names a network path; and any `$'…'` (ANSI-C quoting, which can spell
 *  a slash as `\057`) counts as one. A false positive (`ls $HOME//x` asks) is fine; a miss is not. A `:` is not a word's
 *  start (`http://x` in a pattern, `C://x`, which Windows takes as a drive path). */
export function namesNetworkPath(command: string): boolean {
  if (opensAnsiCQuote(command)) return true;
  if (/(^|[\s'"=,({[`;|&<>])[\\/]{2}/.test(command)) return true;
  const words: string[] = [];
  let word = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (quote === "'") { if (c === "'") quote = null; word += c; continue; }
    if (c === "\\" && i + 1 < command.length) { word += c + command[i + 1]!; i++; continue; }
    if (quote === '"') { if (c === '"') quote = null; word += c; continue; }
    if (c === "'" || c === '"') { quote = c; word += c; continue; }
    if (/[\s;|&<>()`]/.test(c)) { if (word !== "") words.push(word); word = ""; continue; }
    word += c;
  }
  if (word !== "") words.push(word);
  const residue = (w: string) => w.replace(/\\\n/g, "").replace(/\$\{[^}]*\}?/g, "").replace(/\$[A-Za-z_][A-Za-z0-9_]*/g, "").replace(/\$[0-9@*#?$!-]/g, "").replace(/['"{},]/g, "");
  return words.some((w) => {
    const parts = [w, ...[...w.matchAll(/[=,]/g)].map((m) => w.slice(m.index! + 1))];
    return parts.some((p) => /^[\\/]{2}/.test(residue(p)));
  });
}

export function runLaterFileRefusal(tool: string, path: string): string {
  return `${tool} was refused: ${path} is a place whose files run or apply later outside any sandbox (git's own files, an editor's or a coding agent's project settings, a shell's start files, credentials, an app, a folder of programs), so no bot's file tools write there. Give the user the change to make themselves, or, if they asked you for it, run it as a command outside the sandbox: its card shows them the exact command.`;
}

/** The folder this process may not look into on the way to `path` (macOS's privacy settings answer EPERM for a Desktop,
 *  Documents or Downloads folder MOSS hasn't been let into; EACCES for a folder without search permission), or
 *  undefined when every folder on the way opens (a missing file or folder is fine: it is about to be made). The runtime's
 *  file tools resolve each path before they act and, finding a folder they can't look into, refuse the call as a
 *  "protected host path" (agent SDK `hostCodePathAllowed` fails closed), which tells the bot nothing it can act on. */
export function unreachableFolder(path: string, stat: (p: string) => unknown = lstatSync): string | undefined {
  let at = resolve(path);
  let blocked = false;
  for (;;) {
    try {
      stat(at);
      // The first folder on the way up that opens: the one it couldn't look into, if anything below it refused.
      return blocked ? at : undefined;
    } catch (err) {
      const code = (err as { code?: unknown }).code;
      if (code === "EPERM" || code === "EACCES") blocked = true;
      else if (code !== "ENOENT" && code !== "ENOTDIR") return undefined;
    }
    const up = dirname(at);
    if (up === at) return blocked ? at : undefined;
    at = up;
  }
}

/** Why a file tool can't reach a path this computer's privacy settings keep MOSS out of, and what the bot does next. */
export function unreachableRefusal(tool: string, path: string, folder: string, os: Os): string {
  const where = os === "macos" ? "System Settings › Privacy & Security › Files and Folders (MOSS), or Full Disk Access" : "the folder's permissions";
  return `${tool} was refused: this environment doesn't let MOSS into ${folder}, so nothing in it can be read or written (${path}). Ask the user to allow MOSS there (${where}), then try again; or save the file somewhere you can write, such as your scratch folder, and tell them where it is.`;
}

/** The runtime's file tools that write a path, and the input key each names it under. */
const FILE_WRITE_TOOL_PATH_KEY: ReadonlyMap<string, string> = new Map([["Write", "file_path"], ["Edit", "file_path"], ["NotebookEdit", "notebook_path"]]);

/**
 * The input an allowed file write runs with: its path replaced by the one this check judged and the card showed (`req.paths`,
 * `resolveSessionPath`: `~` expanded, made absolute, every link followed). Agent SDK 0.0.77 holds a bot's file tools to its
 * write roots (`botSandbox`), and waives that only for a `canUseTool` allow of a path that IS the real file, with no link on
 * the way: a path spelled through a link (macOS's `/tmp` and `/var`, a bot's scratch under `/var/folders`, or a link a
 * command made) would never get it, and a link the runtime meets now is one that wasn't there when this check judged it.
 * The model's own call keeps what it wrote; the tool's result names the real path. A session on another computer (paths
 * unresolved) and anything but the three built-in file writers keep their input as it is.
 */
export function withRealPaths(tool: string, input: Record<string, unknown>, req: Pick<MossApprovalRequest, "paths" | "pathsUnresolved">, hostTools?: ReadonlySet<string>): Record<string, unknown> {
  const key = FILE_WRITE_TOOL_PATH_KEY.get(tool);
  if (key === undefined || !isBuiltinTool(tool, hostTools) || req.pathsUnresolved === true || req.paths === undefined) return input;
  const given = input[key];
  if (typeof given !== "string" || given === "") return input;
  const real = req.paths[pathsOf(input).indexOf(given)];
  return real === undefined || real === given ? input : { ...input, [key]: real };
}

/**
 * For an agent backend (the in-process agent, MOSS's coding agent): a file write's input with its path resolved
 * (`resolveSessionPath` against the agent's working folder) BEFORE it is asked about, so the person and the manager
 * judge the real file and the runtime's write-root waiver can apply to exactly that. Resolved before the ask, never
 * after the answer: a link swapped in after the answer then meets the runtime's no-follow open instead of being
 * followed here.
 */
export function realFileWriteInput(tool: string, input: Record<string, unknown>, cwd: string, home?: string): Record<string, unknown> {
  const key = FILE_WRITE_TOOL_PATH_KEY.get(tool);
  if (key === undefined) return input;
  const given = input[key];
  if (typeof given !== "string" || given.trim() === "") return input;
  const real = resolveSessionPath(given.trim(), cwd, home);
  return real === given ? input : { ...input, [key]: real };
}

/** The path a file tool reads or writes, by tool (lane WS9). */
const FILE_TOOL_PATH_KEY: ReadonlyMap<string, string> = new Map([["Read", "file_path"], ["Edit", "file_path"], ["Write", "file_path"], ["NotebookRead", "notebook_path"], ["NotebookEdit", "notebook_path"]]);

/** A file tool's path with its 8.3 short names expanded and its case as the disk has it, and NO link followed: the nearest existing parent's long form with the
 *  rest as given. A junction or a symlink inside the path stays as the model wrote it, because a rule on the link (a deny on `.claude/**` where `.claude` is a
 *  junction) is matched on that spelling; the target's own spelling is judged by the fence separately. `~` expanded and made absolute against `cwd`, as `resolveSessionPath`. */
export function longNameOf(path: string, cwd: string, o: { home?: string; long?: (path: string) => string | null } = {}): string {
  const home = o.home ?? homedir();
  const long = o.long ?? getLongPathName;
  const expanded = path === "~" ? home : path.startsWith("~/") || path.startsWith("~\\") ? win32.join(home, path.slice(2)) : path;
  const abs = win32.isAbsolute(expanded) ? win32.resolve(expanded) : win32.resolve(cwd, expanded);
  const rest: string[] = [];
  let at = abs;
  for (;;) {
    const found = long(at);
    if (found !== null) return rest.length === 0 ? found : win32.join(found, ...rest.reverse());
    const up = win32.dirname(at);
    if (up === at) return abs;
    rest.push(win32.basename(at));
    at = up;
  }
}

/**
 * Windows (lane WS9, the workshop row of a Windows acceptance run): a file tool's path in the one spelling the disk
 * gives it (`resolveSessionPath`: `realpathSync.native`, so 8.3 short names come back long, `/` becomes `\`, a `\\?\`
 * prefix goes, the case is the disk's, and a link or junction is where it really is), or undefined when it is already
 * that. The runtime keys the files a session has read (its read-before-edit check) by the JS `realpath`, which keeps a
 * short name and the case as written, while MOSS hands an Edit or a Write its real path (`withRealPaths`,
 * `realFileWriteInput`): a Read of `C:\Users\RUNNER~1\…\index.ts` then never counted for the Edit of
 * `C:\Users\runneradmin\…\index.ts`. Given to every file tool's call in this spelling, the read and the edit of one file
 * are one key, and two files that only look alike stay two. A path starting with `~` is left as written (the runtime
 * doesn't expand it). Off Windows, undefined: there the JS `realpath` already gives one spelling.
 */
export function windowsFileToolInput(tool: string, input: unknown, cwd: string, o: { os?: Os; real?: (path: string, cwd: string) => string } = {}): Record<string, unknown> | undefined {
  if ((o.os ?? hostOsOf()) !== "windows") return undefined;
  const key = FILE_TOOL_PATH_KEY.get(tool);
  if (key === undefined || input === null || typeof input !== "object" || Array.isArray(input)) return undefined;
  const i = input as Record<string, unknown>;
  const given = i[key];
  if (typeof given !== "string" || given.trim() === "" || given.trim().startsWith("~")) return undefined;
  const real = (o.real ?? ((p, c) => longNameOf(p, c)))(given.trim(), cwd);
  return real === given ? undefined : { ...i, [key]: real };
}

/** Each rule key starts with its kind (#267's check 2): a built-in's never shares a key with another tool's, even one
 *  literally named `Bash(git push)`. */
export const BUILTIN_KEY = "builtin:";
export const OTHER_TOOL_KEY = "tool:";
/** The key of a bot's kept "Always allow" for starting an outside coding agent: the backend alone (never the task). */
export const AGENT_START_KEY = "agent-start:";

/** The key an "always" saves, or none where no "always" is offered.
 *  * A command tool: the exact command, with no folder in it. That is the contract's design: a command rule allows
 *    that command wherever the session runs it, as the person read it on the card. A command that looks like it
 *    carries a credential gets no key, so no "always" (#267's ruling 4).
 *  * An edit: the tool and the real path (`resolveSessionPath`), so the rule holds for that one file.
 *  * Another built-in: its name.
 *  * Any other tool: its name as the host, the SDK or a plugin gives it, under `tool:`. */
export function ruleKeyOf(tool: string, input: Record<string, unknown>, realPaths: readonly string[], hostTools?: ReadonlySet<string>): string | undefined {
  const builtin = isBuiltinTool(tool, hostTools);
  if (!builtin) return `${OTHER_TOOL_KEY}${tool}`;
  if (COMMAND_TOOLS.has(tool)) {
    if (typeof input.command !== "string" || looksCredentialBearing(input.command)) return undefined;
    return `${BUILTIN_KEY}${tool}(${input.command})`;
  }
  if (BUILTIN_EFFECTS.get(tool) === "edit") return realPaths.length > 0 ? `${BUILTIN_KEY}${tool}(${realPaths[0]})` : undefined;
  return `${BUILTIN_KEY}${tool}`;
}

/** What a saved rule's key stands for, as `ruleKeyOf` made it: the kind of thing it allows and the thing itself (the exact
 *  command, the one real file, the tool). The inverse of `ruleKeyOf`, kept beside it so the two change together. */
export type RuleKind = "command" | "file" | "tool" | "plugin-tool" | "other";
export function ruleShapeOf(ruleKey: string): { kind: RuleKind; target: string } {
  // A coding agent's (agents/manager.ts `ruleKeyOf`): `Agent(<backend>):` then its command, its file or its server's tool.
  const agent = /^Agent\(([^)]*)\):([\s\S]*)$/.exec(ruleKey);
  if (agent !== null) {
    const rest = agent[2]!;
    const mcp = /^mcp\((\[[\s\S]*\])\)$/.exec(rest);
    if (mcp !== null) {
      try {
        const [server, tool] = JSON.parse(mcp[1]!) as [unknown, unknown];
        if (typeof server === "string" && typeof tool === "string") return { kind: "plugin-tool", target: `${tool} (${server})` };
      } catch { /* not a pair: shown as it is below */ }
      return { kind: "other", target: ruleKey };
    }
    const m = /^([A-Za-z]+)\(([\s\S]*)\)$/.exec(rest);
    if (m !== null && COMMAND_TOOLS.has(m[1]!)) return { kind: "command", target: m[2]! };
    if (m !== null && BUILTIN_EFFECTS.get(m[1]!) === "edit") return { kind: "file", target: m[2]! };
    return { kind: "other", target: ruleKey };
  }
  if (ruleKey.startsWith(BUILTIN_KEY)) {
    const rest = ruleKey.slice(BUILTIN_KEY.length);
    const m = /^([^(]+)\(([\s\S]*)\)$/.exec(rest);
    if (m === null) return { kind: "tool", target: rest };
    return { kind: COMMAND_TOOLS.has(m[1]!) ? "command" : "file", target: m[2]! };
  }
  if (ruleKey.startsWith(OTHER_TOOL_KEY)) return { kind: "plugin-tool", target: ruleKey.slice(OTHER_TOOL_KEY.length) };
  if (ruleKey.startsWith(AGENT_START_KEY)) return { kind: "tool", target: `Start ${ruleKey.slice(AGENT_START_KEY.length)}` };
  return { kind: "other", target: ruleKey };
}

/** Whether a permission check is for a subagent's call rather than the session's own model: the runtime names the
 *  subagent of a call (`agentID`, set only for a call made inside one), and a bot's agent session reaches this check
 *  with its `agentAsking` (agents/plugin-reach.ts). */
export function subagentCall(ctx: object, call: { agentID?: string } | undefined): boolean {
  return (typeof call?.agentID === "string" && call.agentID.length > 0) || (ctx as { agentAsking?: unknown }).agentAsking !== undefined;
}

/** The shell tools whose input may ask to run outside the sandbox (`dangerouslyDisableSandbox`): the runtime's own
 *  escape classification names `Bash`, and `PowerShell` takes the same flag through the same generic executor, so a
 *  flagged call of either is judged the same way. Anything else (an MCP tool, a plugin's tool) has no such flag. */
export const OUTSIDE_SANDBOX_TOOLS: ReadonlySet<string> = new Set(["Bash", "PowerShell"]);

/** How a shell call's run-outside-the-sandbox flag reads: `off` (absent or `false`), `escape` (exactly `true`, the
 *  only value the runtime treats as an override: `resolveExecutionPath` tests `input.dangerouslyDisableSandbox ===
 *  true`), or `odd` (anything else present: `"true"`, `1`, `"yes"`, `null`, …). An odd value is never passed through
 *  unflagged: the runtime's Bash validator refuses a non-boolean flag, so it is refused here too, with no card. */
export type OutsideSandboxFlag = "off" | "escape" | "odd";

/** How `tool`'s `input` reads for the outside-the-sandbox flag. The caller checks the tool is the built-in (a plugin's
 *  tool of the same name has no such flag); anything but a shell tool is `off`. */
export function outsideSandboxFlagOf(tool: string, input: unknown): OutsideSandboxFlag {
  if (!OUTSIDE_SANDBOX_TOOLS.has(tool) || typeof input !== "object" || input === null || Array.isArray(input)) return "off";
  const v = (input as Record<string, unknown>).dangerouslyDisableSandbox;
  if (v === undefined || v === false) return "off";
  return v === true ? "escape" : "odd";
}

/** Whether `input` carries the outside-sandbox flag on a tool that takes none: any tool but the shell tools, with the
 *  field present at any value but `undefined` (an `undefined` reads as absent, as `outsideSandboxFlagOf` says). A
 *  tool from a plugin or an MCP server (a name starting with `mcp__`) is left alone: the field means nothing there. */
export function misplacedSandboxFlag(tool: string, input: unknown): boolean {
  if (tool === "Bash" || tool === "PowerShell") return false;
  if (tool.startsWith("mcp__")) return false;
  if (typeof input !== "object" || input === null || Array.isArray(input)) return false;
  return (input as Record<string, unknown>).dangerouslyDisableSandbox !== undefined;
}

/** What a bot carrying the flag on such a tool is told. */
export const MISPLACED_SANDBOX_FLAG_REFUSAL = "this tool can't run outside the sandbox; use the shell tool (Bash) instead";

/** The fields a flagged shell call may carry: the command (required), what the card shows beside it, and the flag
 *  itself. Anything else present is refused: the card shows every field that changes what runs. */
export const OUTSIDE_SANDBOX_ALLOWED_FIELDS: ReadonlySet<string> = new Set([
  "command", "description", "timeout", "run_in_background", "dangerouslyDisableSandbox",
]);

/** The card's time-limit line for a flagged call's `timeout` (milliseconds): MOSS's own words, so a `text` field. */
export function outsideSandboxTimeoutLine(timeout: number): string {
  return Number.isInteger(timeout) && timeout % 1000 === 0 ? `Time limit: ${timeout / 1000} s` : `Time limit: ${timeout} ms`;
}

/** Why a flagged shell call's `input` may not ask (`command` aside): an unexpected field (named), a background run,
 *  a `run_in_background` or `description` of the wrong type (named), or a `timeout` that isn't a finite positive
 *  number — or undefined when the card may show it. The caller's command check runs first; a key holding `undefined`
 *  reads as absent. */
export function outsideSandboxInputError(tool: string, input: Record<string, unknown>): string | undefined {
  for (const k of Object.keys(input)) {
    if (input[k] === undefined || OUTSIDE_SANDBOX_ALLOWED_FIELDS.has(k)) continue;
    return `${tool} was refused: its input carries a field the card doesn't show (${JSON.stringify(k)}). A command outside the sandbox may only carry command, description, timeout, run_in_background and the flag itself.`;
  }
  if (input.run_in_background === true) {
    return `${tool} was refused: a command outside the sandbox can't run in the background (it would outlive the turn it was approved in).`;
  }
  if (input.run_in_background !== undefined && typeof input.run_in_background !== "boolean") {
    return `${tool} was refused: its run_in_background must be either left out or a boolean, so the card shows what runs.`;
  }
  if (input.description !== undefined && typeof input.description !== "string") {
    return `${tool} was refused: its description must be either left out or a string, so the card shows what runs.`;
  }
  const timeout = input.timeout;
  if (timeout !== undefined && (typeof timeout !== "number" || !Number.isFinite(timeout) || timeout <= 0)) {
    return `${tool} was refused: its timeout must be a finite positive number of milliseconds, so the card can show it.`;
  }
  return undefined;
}

/** The judged session of a command a coding session's agent opens in a terminal tab outside the sandbox (`Terminal`, `outside`): set only by
 *  the core's own door for it (`agentToolJudge`), never by a model's call. */
export interface OutsideTabContext { outsideTab?: { cwd: string } }

/** A coding session's agent starts another session of the person's (`Sessions`), said by the core's own door for it as `outsideTab` is: the folder in
 *  the tree, the agent, and the model where one was named. */
export interface StartsSession { folder: string; agent: string; model?: string; /** It begins with the whole conversation of the one that asks. */ knows?: true }
export interface StartsSessionContext { startsSession?: StartsSession }
/** And makes or changes one of the person's coding routines (`Routines`): what its card shows beside the instructions, which are the call's own. */
export interface MakesRoutine { name: string; /** It is there already. */ changes?: true; /** It goes for good. */ removes?: true; schedule: string; folder: string; agent: string; model?: string; /** The level its runs never go above. */ level?: Level }
export interface MakesRoutineContext { makesRoutine?: MakesRoutine }
/** And removes the worktrees of finished work (`Workspace`), by their paths. */
export interface RemovesWorktreesContext { removesWorktrees?: readonly string[] }
export const SESSION_START_TITLE = "Start a session";
export const SESSION_START_SENTENCE = "It works by itself at this session's level or below, and shows in your list.";

/** The card's sentence for a command that leaves the sandbox, the same on macOS, Windows and Linux (on each the command runs as the person): MOSS's own words, so a `text` field. */
export const OUTSIDE_SANDBOX_SENTENCE = "It runs as you, with the network and everything your account can reach.";

/** The same for a terminal tab an agent opens, which stays when its turn is over. */
export const OUTSIDE_TAB_SENTENCE = `It runs in a terminal beside the conversation until it ends or you stop it. ${OUTSIDE_SANDBOX_SENTENCE}`;
/** What it wants to do, in the card's sentence. */
export const OUTSIDE_TAB_ACT = "run a command in your own shell, outside the sandbox,";

/** Added to that sentence when the person has read rules: outside the sandbox nothing holds a command to them. */
export const OUTSIDE_SANDBOX_READ_RULES_SENTENCE = "Your read rules won't hold for it.";

/** The short question on the card for a command that leaves the sandbox. */
export const OUTSIDE_SANDBOX_TITLE = "Run a command outside the sandbox?";
/** MOSS's words after the bot's name on it (`headlineByBot`). */
export const OUTSIDE_SANDBOX_HEADLINE_WORDS = "wants to run a command outside the sandbox";

/** The card's headline for a command that leaves the sandbox, for the bot's name as the user sees it (the broker
 *  writes it from the bot side: `headlineByBot`), as code, like the request-access card's. */
export function outsideSandboxHeadline(name: string): string {
  return `${plainOf(name)} ${OUTSIDE_SANDBOX_HEADLINE_WORDS}`;
}

function clip(s: string): string {
  if (s.length <= CODE_MAX) return s;
  const prefix = cardPrefix(s, CODE_MAX);
  return `${prefix}\n… (${s.length - prefix.length} more characters not shown here)`;
}

export interface BotToolRequestOptions {
  /** The tools the session's host serves itself (its core tools): a built-in's name among them is not the built-in. */
  hostTools?: ReadonlySet<string>;
  /** The home `~` stands for; the daemon's own by default. */
  home?: string;
  /** This computer's name: a session on another computer has its paths left unresolved. Unset: every session is
   *  taken as this computer's. */
  localComputer?: string;
  /** What the call does when MOSS knows better than its name (a core tool, a declared web tool), and whether it stays
   *  inside what the fence and sandbox confine (`ApprovalRequest.contained`). */
  effect?: ActionEffect;
  contained?: boolean;
}

/** The request for one call, its paths resolved against the session's working folder (`ctx.paths.scratch`). */
export function botToolRequest(
  ctx: Pick<BotSessionContext, "botId" | "sessionId" | "computer" | "level" | "paths">, origin: TurnOrigin, tool: string,
  input: Record<string, unknown>, opts: BotToolRequestOptions = {},
): MossApprovalRequest {
  const builtin = isBuiltinTool(tool, opts.hostTools);
  const effect = opts.effect ?? effectOf(tool, opts.hostTools);
  const here = opts.localComputer === undefined || opts.localComputer === ctx.computer;
  const given = pathsOf(input);
  const paths = here ? given.map((p) => resolveSessionPath(p, ctx.paths.scratch, opts.home)) : given;
  const unresolved = !here && paths.length > 0;
  const fields: MossApprovalRequest["fields"] = {
    title: { type: "text", text: TITLES[effect] },
    what: builtin ? { type: "text", text: tool } : { type: "code", code: plainOf(tool) },
  };
  if (builtin && COMMAND_TOOLS.has(tool) && typeof input.command === "string") {
    fields.command = { type: "code", code: clip(shownCode(input.command)), language: tool === "PowerShell" ? "powershell" : "sh" } satisfies SealedValue;
  } else {
    fields.detail = { type: "code", code: clip(shownCode(JSON.stringify(input, null, 2) ?? "")), language: "json" };
  }
  if (paths.length > 0) fields.paths = { type: "code", code: paths.slice(0, PATHS_MAX).map(plainOf).join("\n") };
  fields.computer = { type: "code", code: plainOf(ctx.computer) };
  const ruleKey = unresolved && builtin && BUILTIN_EFFECTS.get(tool) === "edit" ? undefined : ruleKeyOf(tool, input, paths, opts.hostTools);
  return {
    kind: "tool", session: ctx.sessionId, bot: ctx.botId, origin, computers: [ctx.computer],
    ...(ctx.level !== undefined ? { level: ctx.level } : {}),
    effect, ...(opts.contained === true ? { contained: true } : {}), ...(paths.length > 0 ? { paths } : {}), ...(unresolved ? { pathsUnresolved: true } : {}),
    ...(ruleKey === undefined ? {} : { ruleKey }), fields,
  };
}

// Only botPathsJudge can supply the holder's checked, engine-generated result destinations.
const resultFiles = Symbol("plugin result files");

/** The turn loop's approval check over `broker`. A turn whose origin isn't known is not the user's, so its card is
 *  denied after 10 minutes unanswered (rule 6). `hostTools(ctx)` names the tools the session's host serves itself. */
export function botApprovalCheck(
  broker: Pick<ApprovalBroker, "request">,
  opts: {
    hostTools?: (ctx: BotSessionContext) => Iterable<string>; home?: string; localComputer?: string;
    [resultFiles]?: ReadonlySet<string>;
    resultTitle?: (command: string) => string | undefined;
    /** What a plugin says of a call of its own tool, for the card (`runtime-sdk/turn-loop/plugin-extras.ts`). */
    pluginSays?: (ctx: BotSessionContext, tool: string, input: Record<string, unknown>, callId?: string) => MossApprovalRequest["says"];
    /** Told while the price of a call is asked for, before its card: the conversation says so meanwhile. */
    pricing?: (session: string, callId: string, on: boolean) => void;
    /** This computer's fence and its MOSS home: a path the fence refuses the bot (secrets, run/, writes to the
     *  permission, trust, settings and plugin files) is refused with no card, and a read or write inside the home the
     *  fence lets the bot make (the owner's ruling: reads anywhere in the home, writes to any bot's scratch, as lane C's
     *  `homeAllows` says) runs with no card either. */
    fence?: Pick<Fence, "check">; mossHome?: string;
    /** Each computer's level now, for the writes the fence lets through inside the home: read-only stays absolute
     *  (#353's blocker), so they run with no card only at a level above it. Without it, those writes go to the broker. */
    levelOf?: (computer: string) => Level | undefined;
    /** Whether the session's running turn is one the bot began by itself (`bots/unasked.ts`). */
    unasked?: (session: string) => boolean;
    /** Whether that turn may spend nothing of the person's, since nobody of theirs asked for it (the same). */
    spendsNothing?: (session: string) => boolean;
    /** A bot's commands always ask on a card (no level, rule or reviewer answers them) while its Bash sandbox isn't
     *  drawn from this computer's fence (#353's S3; lane C's `sandboxSettingsOf`, #356, wires it). */
    commandsAlwaysCard?: boolean;
    /** Windows (lane WS9): whether MOSS's fence holds every command of a bot's Bash here (the daemon's: Windows, the fence
     *  set up). Then a read-only one (`fencedReadOnlyCommand`, Bash or PowerShell) runs with no card, as the runtime's Bash does elsewhere.
     *  Absent: nothing of the kind (macOS and Linux, whose runtime decides it before this check). */
    fencedReadOnlyCommands?: () => boolean;
    /** A bot's commands run in a sandbox drawn from this computer's fence (#356, #362: no network, writes only to the
     *  level's roots, never outside it): each is contained, so at ask for risky actions it runs without asking. */
    commandsSandboxed?: boolean;
    /** Whether the session works with no sandbox at its level now (`fence/open-level.ts`): nothing here holds its commands and file tools then; the broker's
     *  level decides, and the person's own settings for a tool. */
    open?: (ctx: BotSessionContext) => boolean;
    /** Where such a level judges risk (ask if risky, accept edits): whether a command is plainly harmless (`approvals/harmless-command.ts`), so the reviewer
     *  isn't asked. `cwd`: the folder it starts in, when known. */
    harmless?: (ctx: BotSessionContext, command: string, cwd: string | undefined, shell: CommandShell) => boolean;
    /** Whether the person has read rules that bind bots (`fence/person-reads.ts`): the card of a command outside the
     *  sandbox then says in one line that they won't hold for it (nothing outside the sandbox can be held to them). */
    readRulesHeld?: () => boolean;
    /** A plugin's tool whose class MOSS holds to: a web search or a page fetch its manifest declares (`webSearch`,
     *  `webFetch`) on the tree the user OK'd or the build's copy, or the bundled Browser tool (its staged,
     *  digest-checked manifest). Anything else a plugin serves is judged as a tool, whatever it says of itself. */
    bundledTool?: (ctx: BotSessionContext, tool: string) => BundledToolKind | undefined;
    /** The plugin whose server serves `tool` (the router's binding): a Browser tool's kept "Always allow" is keyed with it,
     *  so another plugin's server and tool of the same names never inherit it. */
    toolPlugin?: (ctx: BotSessionContext, tool: string) => string | undefined;
    /** A plugin's name, where a card's title may carry it (`trustedTitleName`: one of MOSS's own). */
    pluginTitle?: (plugin: string) => string | undefined;
    /** The site the bot's own browser tab is on (the host of its address), or undefined: it has no tab. */
    browserHost?: (ctx: BotSessionContext) => Promise<string | undefined>;
    /** What the session's last Browser `read` said a ref was (its role and name), for the card's words. */
    browserElement?: (ctx: BotSessionContext, ref: string) => ReadElement | undefined;
    /** Whether a plugin's MCP tool is one its OK'd manifest declares display-only (the daemon's: the router's binding,
     *  then `pluginToolContained`, asked at each call): a contained call, which the broker judges after its fence,
     *  card-every-time and unresolved-path rules. */
    containedTool?: (ctx: BotSessionContext, tool: string) => boolean;
    /** Whether a plugin's MCP tool is one its OK'd manifest declares read-only (the daemon's: the router's binding, then
     *  lane B's `pluginToolReadOnly`, asked at each call; never a dev folder's, a networked server's or one with no
     *  plugin fence here): effect `read`, under the computer's level, after the broker's fence, card-every-time, binding
     *  and unresolved-path rules. */
    readOnlyTool?: (ctx: BotSessionContext, tool: string) => boolean;
    /** What the user set for a plugin's tool in Settings (Tools): "allow" runs it with no card whatever it is given, "deny"
     *  refuses it with no card and the message is what the bot is told; "ask" (a connector's tool) is a card at every level below fully
     *  automatic, with no reviewer; undefined is Ask of a plugin's own tool, judged at the level. Only a tool
     *  that is not one of the core's own is asked, and every check above it (fenced places, secrets, the sandbox flag)
     *  has already had its say. */
    /** Where the one line goes when a page's call runs with no card (the daemon's log). */
    log?: (line: string) => void;
    toolSetting?: (ctx: BotSessionContext, tool: string) => ToolSettingAnswer | undefined;
    /** Whether a plugin's tool here asks the person itself, app by app (`app-access.ts`): the call then needs no card of its own, at
     *  any level (one question per app, never two for one act). Told the level the call is judged at, which its own questions
     *  hold to: at read-only it only looks. The person's "Always block" for the tool still blocks it. */
    askedPerApp?: (ctx: BotSessionContext, tool: string, input: Record<string, unknown>, level: Level | undefined) => boolean;
    /** Whether the conversation already saw a web address (`SeenUrls`): a fetch of one is contained, while the turn's
     *  budget (`fetchBudget`) holds. */
    seenUrl?: (ctx: BotSessionContext, url: string) => boolean;
    /** A place in the turn's fetch budget (`SeenUrls.take`): without one, no fetch is contained. */
    fetchBudget?: (ctx: BotSessionContext, url: string) => FetchBudget | undefined;
    /** Where a `SendMessage` with this `to` goes (`sendMessageTarget`): undefined when it goes nowhere (no such bot or
     *  session, or one the tool refuses), so the tool's own answer stands. */
    messageTarget?: (ctx: BotSessionContext, to: string) => MessageTarget | undefined;
    /** The link race's interim (the controller's ruling, stage 2): whether the conversation has a background command
     *  or monitor running now, and the folders its shell commands may write. While one runs, a file tool's write
     *  inside those folders is never contained (the reviewer, then a card), the bot's own folders included: the command
     *  could swap the checked file for a link before the write follows it. */
    liveShell?: (ctx: BotSessionContext) => boolean;
    /** Whether a file the bot's Write, Edit or NotebookEdit would change is a run-later place (the coordinator's ruling,
     *  stage 2 on agent SDK 0.0.77): what the session's sandbox write-denies (`.git` and `*.git`, `.vscode`, `.idea`,
     *  `.claude`, `.envrc`, `.mcp.json`, the shells' start files, the credential files, `*.app`, the PATH folders, …;
     *  the runtime refuses those to the file tools too, card or not); or, at every level and wherever it is, one of those
     *  names or a fixed PATH folder (`runLaterByName`), a git directory, what a repository's config names, or a folder on
     *  the user's PATH (`pathsClassOnDisk`'s "card"): `runsLaterPlace`. Such a write is refused here, with no card. */
    runsLater?: (ctx: BotSessionContext, path: string) => boolean;
    /** For a call whose paths aren't resolved on this computer (a session on another one): whether the path as given
     *  has a run-later name at any level (`runLaterByName`, lexically). Such a write is refused here too, with no card. */
    runsLaterByName?: (ctx: BotSessionContext, path: string) => boolean;
    /** The drop (the owner's ask on 14c): a bot's file-tool write into a folder it makes new in the plugins folder, as
     *  the fence just allowed it, is recorded for that bot (`PluginFolders.dropped`), so the registry's read names it
     *  as the plugin's builder. */
    dropped?: (name: string, bot: string) => void;
    /** A write the fence let through into the plugins folder (a bot editing its plugin): the registry reads that folder
     *  once it settles, without waiting for the OS's file watch (`PluginFolders.touched`). */
    touched?: (path: string) => void;
    /** The folder this computer's privacy settings keep MOSS out of on the way to a path (`unreachableFolder`), or
     *  undefined. Default: looked up on this computer's disk. */
    unreachable?: (path: string) => string | undefined;
    shellRoots?: (ctx: BotSessionContext) => readonly string[];
    /** The folders a person let the bot's FILE tools work in at accept edits (the card's "Let it work in <folder>", `EditFolderGrants`): `has` (a real path lies in one), `offer` (the folder
     *  the card offers for an edit outside the shell's folders, or undefined) and `grant` (the person said yes to it). Absent: a card for every edit outside the shell's folders. */
    editFolders?: { has(ctx: BotSessionContext, real: string): boolean; offer(ctx: BotSessionContext, real: string): string | undefined; grant(ctx: BotSessionContext, folder: string): void };
    /** How a bot's `Agent` call starts (`agentStartPolicy`): MOSS's own sandboxed backend runs with no card at every level
     *  (the child holds to its bot's level and fence, never more); any other (an outside coding agent) follows the level
     *  (the owner's word, 2026-12-10): none at fully automatic, below it one card that shows the backend and the whole task and
     *  offers "Always allow" for this bot and this backend, and read-only refuses; or it is refused before any card (a side
     *  thread's, past the turn's cap, a task too long to show). Without it, the core tool rule stands. */
    agentStart?: (ctx: BotSessionContext, input: Record<string, unknown>, origin: TurnOrigin) => Promise<AgentStartClass>;
    /** A bot's main conversation's commands that need the person (lanes M4 and M16, `bots/deferred-commands.ts`): the
     *  built-in `Bash` or `PowerShell` call of the bot's own model whose decision is a card raises it without waiting and
     *  is told so at once. An allowed command runs by itself in the background and its end reaches the bot as a message;
     *  one outside the sandbox runs once when the bot runs exactly it again (its grant, `use`). Used only with a broker
     *  that can raise such a card (`MossApprovalBroker`); without either, every card blocks as before. */
    deferred?: DeferredCommands;
  } = {},
): (ctx: BotSessionContext, origin: () => TurnOrigin | undefined) => CanUseTool {
  // The broker's two halves (`MossApprovalBroker`): a decision with no card, and a card raised without waiting. A broker
  // without them (a probe, a test's fake) keeps every card blocking, and the start card's length rule as before.
  const halves = broker as Pick<ApprovalBroker, "request"> & Partial<Pick<MossApprovalBroker, "decideOnly" | "raiseHeld">>;
  const decideOnly = typeof halves.decideOnly === "function" ? halves.decideOnly.bind(broker) : undefined;
  const canHold = decideOnly !== undefined && typeof halves.raiseHeld === "function";
  return (session, origin) => async (tool, input, call) => {
    // A turn the bot began by itself is judged as at ask if risky at most (`bots/unasked.ts`).
    const own = session.level ?? opts.levelOf?.(session.computer), at = judgedAt(own, () => opts.unasked?.(session.sessionId) === true);
    const ctx: BotSessionContext = at === own || at === undefined ? session : Object.create(session, { level: { value: at, enumerable: true } }) as BotSessionContext;
    const hostTools = new Set(opts.hostTools?.(ctx) ?? []);
    let known = await knownEffect(ctx, tool, input, hostTools, opts);
    // A plugin's tool that says it spends the person's money (`moss/costs`): a purchase, whatever else its plugin says of it.
    const says = hostTools.has(tool) ? undefined : opts.pluginSays?.(ctx, tool, input, call.toolUseID);
    if (says?.costs === true) { const { contained: _c, ...rest } = known; known = { ...rest, effect: "purchase" }; }
    // The turn's origin, read once: it is fixed when the turn starts (the driver sets it from the input that starts
    // the turn), so text folded in mid-turn from a plugin or another bot never changes it — and that is accepted,
    // because the card still goes to the user who started the turn. Unknown is not the user's.
    const turnOrigin = origin();
    if (tool === "Agent" && hostTools.has("Agent") && opts.agentStart !== undefined) {
      // A refused start is the bot's to know: the model hears why, and the person's chat shows nothing of it.
      const refuse = (message: string): { behavior: "deny"; message: string } => ({ behavior: "deny", message });
      const start = await opts.agentStart(ctx, input, turnOrigin ?? "bot");
      if (start.kind === "refused") return refuse(start.message);
      if (start.call !== undefined) input = start.call;
      // A contained start does nothing itself: each of the child's acts asks at the bot's level, as the bot's would.
      // An outside agent's start is decided by the level (the owner's word, 2026-12-10), in the level table's row for it: read-only
      // refuses, fully automatic starts with no card, and in between one card asks, which offers "Always allow" for this bot and this
      // backend. It is carried as the `screen` effect (as a Browser tab's acting calls are) because that row is exactly this one and
      // the reviewer never answers it.
      known = start.kind === "contained" ? { effect: "think" }
        : { effect: "screen", ruleKey: `${AGENT_START_KEY}${start.backend}`, what: AGENT_START_WHAT };
      if (start.kind === "card") {
        const req = botToolRequest(ctx, turnOrigin ?? "bot", tool, {}, {
          hostTools, ...(opts.home === undefined ? {} : { home: opts.home }), ...(opts.localComputer === undefined ? {} : { localComputer: opts.localComputer }),
          effect: "screen",
        });
        // Kept for this bot and this backend, never the task (the broker matches a saved rule on the bot too).
        req.ruleKey = known.ruleKey!;
        req.fields.what = { type: "text", text: AGENT_START_WHAT };
        // The whole task, as the agent gets it (a definition's words, then the bot's brief), never cut: a bot's words, so code, and
        // words, so every screen draws them as ordinary text (`language: "text"`).
        req.fields.detail = { type: "code", code: shownCode(start.text), language: "text" };
        req.fields.title = { type: "text", text: AGENT_START_TITLE };
        // The agent by its name where that is MOSS's own plugin's; any other is named by its id in a field, never in the sentence.
        if (start.name === undefined) req.fields.source = { type: "rows", rows: [{ label: "Agent", value: plainOf(start.backend) }] };
        const labels: Record<string, string> = { what: "Good to know", detail: "What it is asked to do" };
        const said = ["title"];
        const model = startModel(req, start.model, labels, said);
        // What Always keeps names the agent alone: never a model, never a key.
        req.words = { act: `start ${start.name ?? "a coding agent"}${model}`, may: `start ${start.name ?? plainOf(start.backend)}`, labels, said,
          title: start.name === undefined ? "Start a coding agent?" : `Start ${start.name}?`,
          // What the bot says it is for; without that, the task itself stands under the sentence.
          ...(describedAct(input.description) === undefined ? { does: `start ${start.name ?? "a coding agent"}${model.replace(/,$/, "")}`, acts: ["detail", "source"] }
            // (Its model and the key it uses are always in the sentence: the yes is for them too.)
            : { described: { text: input.description, it: true as const, ...(model === "" ? {} : { runs: `It runs${model.replace(/,$/, "")}.` }) }, acts: ["source"] }),
        };
        startsOn(req, start.computer, ctx, opts.levelOf);
        // A card shows the whole task, so a task past what one holds is refused where a card would show it. Where none will
        // show (fully automatic, a kept "Always allow"), the task's length is no reason to refuse it: the broker's decision
        // with no card is asked first, and used as the decision.
        let decided: Awaited<ReturnType<typeof broker.request>> | undefined;
        if (start.text.length > AGENT_TASK_CARD_MAX) {
          const tooLong = { behavior: "deny" as const, message: `Agent was refused: the task is ${start.text.length} characters, more than its card can show whole (${AGENT_TASK_CARD_MAX}); shorten it` };
          if (decideOnly !== undefined) {
            decided = await decideOnly(req);
            if (decided === undefined) return refuse(tooLong.message);
          } else if ((ctx.level ?? opts.levelOf?.(ctx.computer)) !== "automatic") return refuse(tooLong.message);
        }
        // The start is taken from the budgets only once it is allowed, so a declined start, or one the level refuses, never uses one up.
        const decision = decided ?? await agentStartDecision(start, req, { decideOnly, request: () => broker.request(req, { signal: call.signal }) });
        if (decision.allowed) {
          const spent = start.take?.();
          return spent === undefined ? { behavior: "allow", updatedInput: input } : refuse(spent);
        }
        return refuse(`Agent was refused: ${decision.by === "level" ? "this environment's level doesn't allow it" : decision.by === "expired" ? "no one answered its card in time" : decision.by === "withdrawn" || decision.by === "cancelled" ? "the turn was stopped" : decision.by === "unasked" ? ASK_IN_WORDS : "the person declined it"}.`);
      }
    }
    const req = botToolRequest(ctx, turnOrigin ?? "bot", tool, input, {
      hostTools, ...(opts.home === undefined ? {} : { home: opts.home }), ...(opts.localComputer === undefined ? {} : { localComputer: opts.localComputer }),
      ...(known.effect === undefined ? {} : { effect: known.effect }), ...(known.contained === true ? { contained: true } : {}),
    });
    if (known.ruleKey !== undefined) req.ruleKey = known.ruleKey;
    // What a command is for, in the asker's own words: the card's sentence, which says whose they are.
    if (isBuiltinTool(tool, hostTools) && COMMAND_TOOLS.has(tool) && typeof input.description === "string") req.words = { ...req.words, described: { text: input.description } };
    if (known.what !== undefined) req.fields.what = { type: "code", code: plainOf(known.what) };
    if (known.act !== undefined) req.words = { ...req.words, act: known.act, title: "Send a message?", does: known.does ?? "send this message to another session", acts: ["detail", "source"] };
    if (known.source !== undefined && req.fields.source === undefined) req.fields.source = { type: "rows", rows: known.source.map((r) => ({ label: r.label, value: cardPrefix(plainOf(r.value.toWellFormed()), 4000), ...(r.name === true ? { name: true as const } : {}) })) };
    if (known.command !== undefined) req.fields.command = { type: "code", code: plainOf(known.command) };
    if (known.host !== undefined) req.fields.host = { type: "code", code: plainOf(known.host) };
    if (known.cardAlways === true) req.cardAlways = true;
    // A call to a plugin's tool: the plugin the router binds it to (never a core tool's, never read from the call's name), so
    // the card is that plugin's own (`ownedBy`): its plain `approvals` hears and places it, in any session or bot's turn.
    if (!hostTools.has(tool)) {
      const plugin = opts.toolPlugin?.(ctx, tool);
      if (plugin !== undefined) req.toolPlugin = plugin;
      const name = plugin === undefined ? undefined : opts.pluginTitle?.(plugin);
      if (name !== undefined && known.what === undefined) req.words = { ...req.words, title: `Use ${name}?` };
    }
    // A bot's agent's call to a plugin tool (agents/plugin-reach.ts): its bot's saved rules answer it as they would the
    // bot's own, but its card offers no "always", which would be saved under the bot's id and answer the bot's own calls.
    if ((ctx as { offersAlways?: boolean }).offersAlways === false) req.options = [{ id: "approve", kind: "approve", label: "Allow" }, { id: "deny", kind: "deny", label: "Deny" }];
    // A call from an agent's session (agents/plugin-reach.ts): the card says which agent asks and who started it, as the
    // agent's own permission card does, so a bot's agent asks as itself, never as its bot.
    const asking = (ctx as { agentAsking?: { backend: string; bot?: string; folder: string } }).agentAsking;
    if (asking !== undefined) {
      const said = (s: string) => cardPrefix(plainOf(s.toWellFormed()), 4000);
      if (asking.bot !== undefined) req.fields.reason = { type: "text", text: "This agent was started by a bot (named below); the agent is asking, not the bot itself." };
      req.fields.source = { type: "rows", rows: [
        { label: "Agent", value: said(asking.backend) },
        { label: "Started by", value: asking.bot === undefined ? "You" : said(asking.bot) },
        { label: "Folder", value: said(asking.folder) },
      ] };
      req.words = { ...req.words, asker: "agent" };
    }
    // A call a tool's PAGE asked for (MCP Apps, `mcp-apps/`; the context carries `pageAsking`, set only by the core's own page
    // doors): the card says a page asks, never the model, and it is a card EVERY time with no "always": a saved "always allow"
    // for a model's call of the tool never covers a page's calls (no rule key to match), and a page's answer can never be saved
    // to cover the model's. Read-only and the tool setting's block still refuse before any card, as for a model's call.
    const starts = (ctx as StartsSessionContext).startsSession;
    if (starts !== undefined) {
      // The level decides, as for any act of the session's: read only refuses, automatic starts it, the reviewer judges it where it judges, and a
      // card has the whole task and where it works. Each time: a kept rule would be for a task nobody read.
      const said = (s: string) => cardPrefix(plainOf(s.toWellFormed()), 4000);
      const task = typeof input.task === "string" ? input.task : "";
      req.fields.title = { type: "text", text: SESSION_START_TITLE };
      req.fields.what = { type: "text", text: SESSION_START_SENTENCE };
      req.fields.detail = { type: "code", code: shownCode(task), language: "text" };
      // (`host`: what the reviewer reads of where, beside the task.)
      req.fields.host = { type: "code", code: said(starts.folder) };
      req.fields.source = { type: "rows", rows: [{ label: "Agent", value: said(starts.agent) }, ...(starts.model === undefined ? [] : [{ label: "Model", value: said(starts.model) }]), ...(starts.knows === undefined ? [] : [{ label: "Begins with", value: "This whole conversation" }])] };
      const on = /^home\/([^/]+)/.exec(starts.folder)?.[1];
      req.words = { ...req.words, ask: `This coding session wants to start another session${on === undefined ? "" : ` on ${said(on)}`}`, labels: { ...req.words?.labels, what: "Good to know", detail: "What it is asked to do", host: "Folder", source: "Works with" }, said: ["title"],
        title: "Start a session?", does: `start another session${on === undefined ? "" : ` on ${said(on)}`}, which works by itself`, acts: ["detail"] };
      startsOn(req, on, ctx, opts.levelOf);
      req.options = [{ id: "approve", kind: "approve", label: "Allow" }, { id: "deny", kind: "deny", label: "Deny" }];
      delete req.ruleKey;
    }
    const routine = (ctx as MakesRoutineContext).makesRoutine;
    if (routine !== undefined) {
      // As a session it starts: the level decides, and where that is a card, the card has the whole of it, each time.
      const said = (s: string) => cardPrefix(plainOf(s.toWellFormed()), 4000);
      const does = routine.removes ? "delete" : routine.changes ? "change" : "make", Does = `${does[0]!.toUpperCase()}${does.slice(1)}`;
      req.fields.title = { type: "text", text: `${Does} a routine` };
      req.fields.what = { type: "text", text: routine.removes ? "It goes for good and starts no more sessions. The sessions its runs made stay." : "It starts a new session by itself at these times, with nobody asked first." };
      req.fields.detail = { type: "code", code: shownCode(typeof input.instructions === "string" ? input.instructions : ""), language: "text" };
      req.fields.host = { type: "code", code: said(routine.folder) };
      req.fields.source = { type: "rows", rows: [
        { label: "Routine", value: said(routine.name), name: true }, { label: "When", value: said(routine.schedule) }, { label: "Agent", value: said(routine.agent) }, ...(routine.model === undefined ? [] : [{ label: "Model", value: said(routine.model) }]),
        ...(routine.level === undefined ? [] : [{ label: "Works at most at", value: LEVEL_NAMES[routine.level] }]),
      ] };
      const on = /^home\/([^/]+)/.exec(routine.folder)?.[1];
      req.words = { ...req.words, ask: `This coding session wants to ${does} a routine${on === undefined ? "" : ` on ${said(on)}`}`, labels: { ...req.words?.labels, what: "Good to know", detail: "What each run is told", host: "Folder", source: "The routine" }, said: ["title"],
        title: `${Does} a routine?`, does: routine.removes ? `delete ${nameInLine(routine.name) ?? "a routine"} for good` : `${does} ${nameInLine(routine.name) ?? "a routine"}, which starts by itself`, acts: ["detail", "source"] };
      startsOn(req, on, ctx, opts.levelOf);
      req.options = [{ id: "approve", kind: "approve", label: "Allow" }, { id: "deny", kind: "deny", label: "Deny" }];
      delete req.ruleKey;
    }
    const removes = (ctx as RemovesWorktreesContext).removesWorktrees;
    if (removes !== undefined) {
      const many = removes.length > 1;
      req.fields.title = { type: "text", text: many ? "Remove worktrees" : "Remove a worktree" };
      req.fields.what = { type: "text", text: `${many ? "They are" : "It is"} merged or pushed, and nothing in ${many ? "them" : "it"} is uncommitted. The folder${many ? "s go" : " goes"} for good.` };
      req.fields.detail = { type: "code", code: shownCode(removes.join("\n")), language: "text" };
      req.words = { ...req.words, ask: `This coding session wants to remove ${many ? `${removes.length} worktrees` : "a worktree"}`, labels: { ...req.words?.labels, what: "Good to know", detail: many ? "Folders" : "Folder" }, said: ["title"],
        title: many ? "Remove worktrees?" : "Remove a worktree?", does: `remove ${many ? "these worktrees" : "this worktree"} for good`, acts: ["detail"] };
      req.options = [{ id: "approve", kind: "approve", label: "Allow" }, { id: "deny", kind: "deny", label: "Deny" }];
      delete req.ruleKey;
    }
    const page = (ctx as { pageAsking?: { plugin: string } }).pageAsking;
    if (page !== undefined) {
      const said = (x: string) => cardPrefix(plainOf(x.toWellFormed()), 300);
      req.fields.reason = { type: "text", text: `A page shown by ${said(page.plugin)} asks to run ${said(tool.split("__").slice(2).join("__") || tool)}. The model didn't ask for this call; the page did.` };
      req.words = { ...req.words, asker: "page", described: { text: undefined } };
      req.cardAlways = true;
      delete req.ruleKey;
      req.options = [{ id: "approve", kind: "approve", label: "Allow" }, { id: "deny", kind: "deny", label: "Deny" }];
    }
    // The user's secret places (`SECRET_READ_PLACES`: keys, cloud and tool credentials, the Keychain, browser profiles,
    // password managers, sign-ins, shell history), by the place each path really reaches: a read or a search of one is
    // refused with no card at every level, as `BOT_READ_DENIED` is (the runtime's sandbox denies them to Read, Grep, Glob
    // and the shell alike, so no card could open one). The driver's file fence says so first; this holds for every tool.
    // A write into one (an Edit's result or error could quote the file) is refused the same way.
    const open = opts.open?.(ctx) === true && !req.pathsUnresolved;
    // With no sandbox and a level that judges risk, a place that is refused elsewhere is the reviewer's to read (`careful`), never refused.
    // Its flag to leave a sandbox means nothing where there is none: the command is one like any other.
    if (open && COMMAND_TOOLS.has(tool) && isBuiltinTool(tool, hostTools) && input.dangerouslyDisableSandbox !== undefined) { const { dangerouslyDisableSandbox: _none, ...rest } = input; input = rest; }
    if (open && opts.home !== undefined && [...pathsOf(input), ...(req.paths ?? [])].some((path) => secretPlaceOf(path, { userHome: opts.home!, os: hostOsOf(), cwd: ctx.paths.scratch }) !== undefined)) req.careful = true;
    if (!open && opts.home !== undefined && !req.pathsUnresolved && (req.effect === "read" || req.effect === "search" || WRITE_EFFECTS.includes(req.effect))) {
      const secrets = { userHome: opts.home, os: hostOsOf(), cwd: ctx.paths.scratch };
      // Each path as the input gives it (trimmed and resolved as the runtime opens it, and `~` expanded) and as resolved.
      for (const [i, path] of [...pathsOf(input), ...(req.paths ?? [])].entries()) {
        const cls = secretPlaceOf(path, secrets);
        if (cls !== undefined) return { behavior: "deny", message: secretReadRefusal(isBuiltinTool(tool, hostTools) ? tool : "The tool", pathsOf(input)[i] ?? path, cls) };
      }
    }
    // One check's draw from here to the broker (`oneCheck`): the session's sandbox and the fence's fenced set worked out once
    // for the run-later places, the fence's checks and the shell's roots below; ended before the broker is awaited, and on
    // every return before it.
    using scope = oneCheck(opts.fence);
    // A run-later place (the coordinator's ruling): a bot's file tools never write one. Refused here, before any card, the
    // reviewer or a rule: the runtime would refuse the write after a card's yes anyway (its sandbox write-denies it to
    // the file tools too). The bot is told what it can do instead.
    if (open && FILE_WRITE_TOOL_PATH_KEY.has(tool) && isBuiltinTool(tool, hostTools) && opts.runsLater !== undefined) {
      const runsLater = opts.runsLater;
      if ([...pathsOf(input), ...(req.paths ?? [])].some((path) => runsLater(ctx, path))) req.careful = true;
    }
    if (!open && FILE_WRITE_TOOL_PATH_KEY.has(tool) && isBuiltinTool(tool, hostTools)) {
      if (!req.pathsUnresolved && opts.runsLater !== undefined) {
        // Each path once (the given one is often the resolved one), in the same order.
        const runsLater = opts.runsLater;
        const later = [...new Set([...pathsOf(input), ...(req.paths ?? [])])].find((path) => runsLater(ctx, path));
        if (later !== undefined) return { behavior: "deny", message: runLaterFileRefusal(tool, pathsOf(input)[0] ?? later) };
      } else if (req.pathsUnresolved && opts.runsLaterByName !== undefined) {
        // Paths not resolved here (a session on another computer): the name rule still holds, read off the path as
        // given; only what needs the real path (the sandbox's drawn denies, the path classes) is left out.
        for (const path of pathsOf(input)) {
          if (opts.runsLaterByName(ctx, path)) return { behavior: "deny", message: runLaterFileRefusal(tool, path) };
        }
      }
    }
    // This computer's fence first (INT, the broker swap; #347's review and the owner's ruling): a path it refuses the
    // bot is refused outright and never becomes a card; a file read or write it allows inside the MOSS home runs
    // outright. Only a path outside the home can still ask.
    const racing = !open && WRITE_EFFECTS.includes(req.effect) && req.paths !== undefined && req.paths.length > 0 && !req.pathsUnresolved && opts.liveShell?.(ctx) === true
      && req.paths.some((p) => (opts.shellRoots?.(ctx) ?? []).some((root) => insideFolder(p, realFolder(root))));
    if (racing) req.notContained = true;
    if (opts.fence && req.paths?.length && !req.pathsUnresolved) {
      const ctxFence = fenceContextFor(ctx.caller);
      const writes = WRITE_EFFECTS.includes(req.effect);
      for (const path of req.paths) {
        const v = opts.fence.check({ op: writes ? "write" : "read", path }, ctxFence);
        if (open) { if (!v.allowed) req.careful = true; continue; }
        if (!v.allowed) return { behavior: "deny", message: `${isBuiltinTool(tool, hostTools) ? tool : "The tool"} was refused: that place is fenced on this environment (MOSS's own folder, or a file no bot ${writes ? "writes" : "reads"}).` };
      }
      const home = opts.mossHome === undefined ? undefined : realFolder(opts.mossHome);
      const inHome = home !== undefined && req.paths.every((p) => insideFolder(p, home));
      if (inHome && req.careful !== true && (req.effect === "read" || req.effect === "search")) return { behavior: "allow", updatedInput: input };
      // Saving the result of an already judged tool in its own space is part of that call, even
      // at read-only. Only the exact files the holder named, after the ordinary path and fence checks.
      const results = opts[resultFiles];
      if (inHome && writes && results && req.paths.every(p => results.has(p))) {
        return { behavior: "allow", updatedInput: withRealPaths(tool, input, req, hostTools) };
      }
      if (inHome && writes && opts.levelOf && !racing && req.careful !== true) {
        // Read-only stays absolute, the bot's own folders included: a routine's level, or its computer's now.
        const readOnly = ctx.level === "read-only" || (opts.levelOf(ctx.computer) ?? "read-only") === "read-only";
        if (readOnly) return { behavior: "deny", message: `${isBuiltinTool(tool, hostTools) ? tool : "The tool"} was refused: this environment's level doesn't allow it.` };
        // A write into a folder that isn't in the plugins folder yet: this bot is making it (the drop).
        if (opts.dropped !== undefined && ctx.botId !== undefined) {
          const plugins = join(home!, "plugins");
          for (const p of req.paths) {
            if (!insideFolder(p, plugins)) continue;
            const name = relative(plugins, p).split(/[\\/]/)[0];
            if (name === undefined || name === "" || name.startsWith(".") || name === p) continue;
            let there = true;
            try { lstatSync(join(plugins, name)); } catch { there = false; }
            if (!there) opts.dropped(name, ctx.botId);
          }
        }
        if (opts.touched !== undefined) for (const p of req.paths) if (insideFolder(p, join(home!, "plugins"))) opts.touched(p);
        return { behavior: "allow", updatedInput: withRealPaths(tool, input, req, hostTools) };
      }
    }
    // A folder this computer's privacy settings keep MOSS out of (macOS's Files and Folders): the runtime's file tools
    // would refuse the call as a "protected host path" after any card. Refused here, with no card, saying what to do.
    // After the secret places and the fence: a place no bot reaches is refused as that, never as one to ask the user
    // to let MOSS into.
    if (isBuiltinTool(tool, hostTools) && !req.pathsUnresolved && req.paths?.length && (WRITE_EFFECTS.includes(req.effect) || req.effect === "read" || req.effect === "search")) {
      for (const path of req.paths) {
        const folder = (opts.unreachable ?? unreachableFolder)(path);
        if (folder !== undefined) return { behavior: "deny", message: unreachableRefusal(tool, pathsOf(input)[0] ?? path, folder, hostOsOf()) };
      }
    }
    const builtin = isBuiltinTool(tool, hostTools);
    // The flag on any tool but the shell tools: refused outright, with no card — whatever value it carries, and in
    // every kind of run. A plugin's or MCP server's tool (`mcp__…`) is left alone.
    if (misplacedSandboxFlag(tool, input)) {
      return { behavior: "deny", message: `${tool} was refused: ${MISPLACED_SANDBOX_FLAG_REFUSAL}.` };
    }
    // A shell call asking to leave the sandbox (`dangerouslyDisableSandbox`) is never contained and never answered
    // without its own card (below): only a call with the flag absent or `false` may run in it.
    // (With no sandbox there is nothing to leave: the flag means nothing there.)
    const escape: OutsideSandboxFlag = builtin && !open ? outsideSandboxFlagOf(tool, input) : "off";
    // A bot's own model's shell call in its main conversation (lane M4): a card for it doesn't hold the turn.
    const deferred = canHold && builtin && opts.deferred?.covers(ctx, tool) === true && !subagentCall(ctx, call) && page === undefined ? opts.deferred : undefined;
    const tab = builtin && OUTSIDE_SANDBOX_TOOLS.has(tool) ? (ctx as OutsideTabContext).outsideTab : undefined;
    if (tab !== undefined) {
      // A tab of the agent's in the person's own shell (the owner, 2026-12-24): the session's level decides, as for any command nothing contains.
      // Automatic runs it, the reviewer is asked where it judges and is told that it is outside, a card shows the exact line where it asks,
      // read-only refuses. Each time: no saved rule answers it and none is offered.
      const command = (input as Record<string, unknown>).command;
      if (typeof command !== "string" || command.trim() === "") return { behavior: "deny", message: "The terminal was refused: name the command it runs." };
      if (shownCode(command).length > CODE_MAX) return { behavior: "deny", message: "The terminal was refused: the command is longer than a card can show in full. Split it into smaller commands." };
      req.outsideSandbox = { cwd: tab.cwd };
      delete req.contained;
      delete req.ruleKey;
      req.options = [{ id: "approve", kind: "approve", label: "Allow" }, { id: "deny", kind: "deny", label: "Deny" }];
      req.fields.command = { type: "code", code: shownCode(command), language: tool === "PowerShell" ? "powershell" : "sh" };
      req.fields.reason = { type: "text", text: `${OUTSIDE_TAB_SENTENCE}${opts.readRulesHeld?.() === true ? ` ${OUTSIDE_SANDBOX_READ_RULES_SENTENCE}` : ""}` };
      req.words = { ...req.words, act: OUTSIDE_TAB_ACT, title: OUTSIDE_SANDBOX_TITLE, does: "run this command in your own shell, outside the sandbox" };
    } else if (escape === "odd") {
      // A value the runtime would never honor (`resolveExecutionPath` tests `=== true`, and its Bash validator
      // refuses a non-boolean flag): refused outright, never passed through unflagged, with no card.
      return { behavior: "deny", message: `${builtin ? tool : "The tool"} was refused: \`dangerouslyDisableSandbox\` must be either left out (to stay in the sandbox) or exactly true (to ask to leave it on a card).` };
    }
    if (escape === "escape") {
      // A subagent's call (spec §6: a subagent keeps its commands inside the sandbox; such a call is refused with no
      // card): the runtime's subagent (the call's `agentID`) or a bot's agent session (`agentAsking`), whatever tool.
      if (subagentCall(ctx, call)) {
        return { behavior: "deny", message: `${tool} was refused: a subagent's commands always run in the sandbox; a command can't run outside it here. Run the command in the sandbox instead.` };
      }
      // No user can answer in a run with no user present: refused at once, with no card.
      if (ctx.kind !== "bot") {
        return { behavior: "deny", message: `${tool} was refused: a command can't run outside the sandbox in this kind of run (a side thread has no user to approve it). Run the command in the sandbox instead.` };
      }
      // Nobody to answer: only a turn the user started may ask. A turn a plugin's message, another bot, a hook or a
      // routine started has no user in the conversation, so its card would only wait to expire. Unknown is not the user.
      // The person's own yes on this exact command (a waiting command they allowed) is that answer: its run again, in the
      // turn their answer started, goes on to use it below.
      if (turnOrigin !== "user" && deferred?.hasGrant(ctx, tool, input) !== true) {
        return { behavior: "deny", message: `${tool} was refused: a command outside the sandbox needs the user to be in the conversation (this turn was started by ${turnOrigin ?? "an unknown origin"}). Run the command in the sandbox instead.` };
      }
      const command = (input as Record<string, unknown>).command;
      if (typeof command !== "string" || command === "") {
        return { behavior: "deny", message: `${tool} was refused: a command that asks to run outside the sandbox must name its command, so the card can show it.` };
      }
      // The card shows every field that changes what runs: anything else present is refused, with no card.
      const judged = outsideSandboxInputError(tool, input);
      if (judged !== undefined) return { behavior: "deny", message: judged };
      // The card shows the command in full or there is no card: a cut command must never stand for the run.
      if (shownCode(command).length > CODE_MAX) {
        return { behavior: "deny", message: `${tool} was refused: the command is longer than a card can show in full, so it can't be approved as shown. Split it into smaller commands or run it in the sandbox.` };
      }
      // A sealed command card at every level: no "always" on it, no saved rule (new or old) matches it, the reviewer
      // is never consulted, and at read-only it is refused like any command (the broker's card-always path).
      req.cardAlways = true;
      delete req.ruleKey;
      // The headline names the bot as the user sees it: the broker writes it from the bot side, never from here.
      req.headlineByBot = OUTSIDE_SANDBOX_HEADLINE_WORDS;
      req.words = { ...req.words, title: OUTSIDE_SANDBOX_TITLE, does: "run this command outside the sandbox" };
      req.fields.command = { type: "code", code: shownCode(command), language: tool === "PowerShell" ? "powershell" : "sh" };
      const rulesHold = opts.readRulesHeld?.() === true;
      req.fields.reason = { type: "text", text: `${OUTSIDE_SANDBOX_SENTENCE}${rulesHold ? ` ${OUTSIDE_SANDBOX_READ_RULES_SENTENCE}` : ""}` };
      // The call's own time limit, when it carries one (validated above): one plain line MOSS builds, sealed like
      // the other card fields. When absent, no line. The bot's `description` is its own word: the card's
      // sentence says so (card-words.ts `described`), and the command stands under it.
      if (typeof input.timeout === "number") req.fields.detail = { type: "text", text: outsideSandboxTimeoutLine(input.timeout) };
    } else if (!open && opts.commandsAlwaysCard && builtin && COMMAND_TOOLS.has(tool)) req.cardAlways = true;
    // A command that stays in the sandbox (`dangerouslyDisableSandbox` absent or `false`) is contained, as before.
    else if (tab === undefined && !open && opts.commandsSandboxed === true && builtin && BUILTIN_EFFECTS.get(tool) === "execute" && input.dangerouslyDisableSandbox !== true) req.contained = true;
    // With no sandbox a command runs at once only where it is plainly harmless; the broker's reviewer reads any other (fully automatic asks neither).
    else if (tab === undefined && open && builtin && COMMAND_TOOLS.has(tool)) {
      const at = (call as { cwd?: unknown }).cwd, cwd = typeof at === "string" ? at : undefined;
      const command = (input as Record<string, unknown>).command;
      if (cwd !== undefined) req.cwd = cwd;
      if (typeof command === "string" && opts.harmless?.(ctx, command, cwd, tool === "PowerShell" ? "powershell" : "bash") === true) req.contained = true; else delete req.contained;
    }
    // (Stopping a command it started is no command.)
    else if (tab === undefined && open && builtin && BUILTIN_EFFECTS.get(tool) === "execute") req.contained = true;
    // Windows (lane WS9): a read-only command of MOSS's fenced Bash, or of its PowerShell by that shell's equal rule, runs
    // with no card, as the runtime's own Bash does on macOS and Linux (its default-mode pre-approval, which since agent SDK
    // 0.0.86 no host tool of that name gets). Only
    // where the daemon says the fence holds every such command (`fencedReadOnlyCommands`: Windows, its fence set up),
    // the command sandboxed by this computer's fence (`commandsSandboxed`, never `commandsAlwaysCard`), and judged by the
    // runtime's own rule (`fencedReadOnlyCommand`); at every level, as there. Nothing anywhere else changes.
    if (tab === undefined && escape === "off" && builtin && opts.commandsSandboxed === true && opts.commandsAlwaysCard !== true && opts.fencedReadOnlyCommands?.() === true && fencedReadOnlyCommand(tool, input)) {
      return { behavior: "allow", updatedInput: input };
    }
    // What runs is what was shown: the allow carries the canonical judged input the card showed (stable key order),
    // and an input that changed meanwhile is refused instead.
    const shown = escape === "escape" ? canonicalJson(input) : undefined;
    // The user's own word on this tool in Settings (Tools), for a tool the core doesn't own: Always block refuses it with
    // no card, Always allow runs it with none. Ask (nothing stored) falls through to the judging below, unchanged.
    if (!builtin && !hostTools.has(tool)) {
      const set = opts.toolSetting?.(ctx, tool);
      if (set?.setting === "deny") return { behavior: "deny", message: set.message };
      const perApp = opts.askedPerApp?.(ctx, tool, input, req.level ?? opts.levelOf?.(ctx.computer)) === true;
      // At every level and whatever the setting: both were set for what the person asks for.
      if (says?.costs === true && opts.spendsNothing?.(ctx.sessionId) === true) return { behavior: "deny", message: `The tool was refused: ${ASK_IN_WORDS}.` };
      if (set?.setting === "allow") {
        // The person's own setting for this tool runs a PAGE's call with no card too; so it is never invisible, one plain line.
        if (page !== undefined) opts.log?.(`mcp-apps: a page shown by ${plainOf(page.plugin).slice(0, 100)} ran ${plainOf(tool).slice(0, 200)} with no card (the tool is set to always allow in Settings)`);
        return { behavior: "allow", updatedInput: input };
      }
      if (perApp && page === undefined) return { behavior: "allow", updatedInput: input };
      if (set?.setting === "ask") {
        // (Where nobody asked and the level would let it run, reading through a connector stays possible: only what does something is asked in words.)
        if (at === own || !set.readOnly) req.asksPerson = true;
        // Its server's mark: it reads, so read only doesn't refuse it, it asks.
        if (set.readOnly) req.effect = "read";
      }
    }
    // The file tools at accept edits write freely only where the bot's shell does (the owner's ruling, 2026-12-01; lane XC's
    // finding of 11-30): a path outside the shell's drawn write roots (`shellRoots`: at this level the home's ordinary
    // top-level folders, the temp and the bot's own folders, what `RequestAccess` granted) goes to the broker marked, and
    // asks on a small card. The run-later places, the secret places, the MOSS home's fence and the held folders above
    // (and the broker's own rules for them) keep what they had. Roots that can't be read: every path is outside.
    // (With no sandbox there are no such roots: the file tools write anywhere at accept edits.)
    if (!open && builtin && BUILTIN_EFFECTS.get(tool) === "edit" && !req.pathsUnresolved && req.paths !== undefined && req.paths.length > 0 && opts.shellRoots !== undefined
      && (ctx.level ?? opts.levelOf?.(ctx.computer)) === "accept-edits") {
      let roots: string[] | undefined;
      try { roots = opts.shellRoots(ctx).map(realFolder); } catch { roots = undefined; }
      const os = hostOsOf();
      const letIn = (p: string): boolean => opts.editFolders !== undefined && opts.editFolders.has(ctx, p);
      if (roots === undefined || req.paths.some((p) => !rootCovered(p, roots!, os) && !letIn(p))) {
        req.outsideWriteRoots = true;
        // The card's first answer lets the bot work in the file's folder from here on (one card instead of one per edit): offered for a single path whose folder qualifies.
        const offer = req.paths.length === 1 ? opts.editFolders?.offer(ctx, req.paths[0]!) : undefined;
        if (offer !== undefined) req.folderOffer = offer;
      }
    }
    // The broker can wait on a person: nothing drawn above is used past here.
    scope.end();
    let decision: Awaited<ReturnType<typeof broker.request>> | undefined;
    if (deferred !== undefined) {
      const levelNow = ctx.level ?? opts.levelOf?.(ctx.computer);
      // The person allowed exactly this command outside the sandbox (or one asked before allowed commands ran by themselves),
      // in this folder, while it waited: it runs once, under the checks that hold now. (Any other command the person allowed
      // has no grant: it ran by itself.)
      const used = deferred.use(ctx, tool, input, levelNow);
      if (used !== undefined) return used.ok ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: used.message };
      // Decided with no card (the level, a saved rule, the reviewer): as before. Left to a card: raised without waiting.
      decision = await decideOnly!(req);
      // Stopped while the reviewer judged it: no card is raised, as `request` does.
      if (call.signal.aborted) return { behavior: "deny", message: `${tool} was refused: the turn was stopped.` };
      if (decision === undefined) return { behavior: "deny", message: deferred.ask(ctx, call.toolUseID, tool, input, req, levelNow) };
    }
    if (says !== undefined) {
      const tell = says.costs !== true || call.toolUseID === undefined ? undefined : (on: boolean) => { try { opts.pricing?.(ctx.sessionId, call.toolUseID, on); } catch { /* a notice never holds a card */ } };
      req.says = tell === undefined ? says : { ...says, ask: async (signal) => { tell(true); try { return await says.ask(signal); } finally { tell(false); } } };
    }
    try {
      decision ??= await broker.request(req, { signal: call.signal });
    } finally {
      // A fetch the person answered, or that was refused, gives its place in the turn's budget back: the budget counts
      // the fetches that ran without a card (by the level, the reviewer or a saved rule).
      if (known.budget !== undefined && (decision === undefined || !decision.allowed || decision.by === "card")) known.budget.release();
    }
    if (decision.allowed) {
      // The person's "let it work in this folder": the file tools write there with no card for the rest of the session.
      if (decision.by === "card" && decision.optionId === FOLDER_OPTION_ID && req.folderOffer !== undefined && opts.editFolders !== undefined) opts.editFolders.grant(ctx, req.folderOffer);
      // An outside-the-sandbox command runs as its card showed it: the judged input, unchanged since, or a new card.
      if (shown !== undefined) {
        if (canonicalJson(input) !== shown) {
          return { behavior: "deny", message: `${isBuiltinTool(tool, hostTools) ? tool : "The tool"} was refused: its input changed after its card was shown, so it needs a new card.` };
        }
        return { behavior: "allow", updatedInput: input };
      }
      // A file write runs with the real path its check judged and its card showed (agent SDK 0.0.77).
      return { behavior: "allow", updatedInput: withRealPaths(tool, input, req, hostTools) };
    }
    const why = decision.by === "level" ? "this environment's level doesn't allow it"
      : decision.by === "expired" ? "no one answered its card in time"
      : decision.by === "withdrawn" || decision.by === "cancelled" ? "the turn was stopped"
      : decision.by === "fence" ? "a file written there runs or applies later outside any sandbox (shell start files, login items, coding agents' settings), so no bot writes there"
      : decision.by === "unasked" ? ASK_IN_WORDS
      : decision.by === "held" ? "that folder is one your shells run programs from by name (on the PATH) or a tool's own home, so a change there asks the person each time, and this turn wasn't started by the person, so nobody can answer"
      : "the person declined it";
    if (decision.by === "unable" && decision.why !== undefined) return { behavior: "deny", message: decision.why };
    return { behavior: "deny", message: `${isBuiltinTool(tool, hostTools) ? tool : "The tool"} was refused: ${why}.` };
  };
}

/** What a start card says of the agent, beside the sentence that names it: MOSS's own words. */
export const AGENT_START_TITLE = "Start an agent";
export const AGENT_START_WHAT = "A coding agent works outside MOSS's sandbox.";

/** The longest task a start card shows whole (a card's code field holds 64,000 characters); a longer one is refused where a card would show it. */
export const AGENT_TASK_CARD_MAX = 60_000;

/** How a bot's `Agent` call is judged (`agentStartPolicy`). `call`: the call as it was checked, which is the one that runs. */
export type AgentStartClass =
  | { kind: "contained"; call?: Record<string, unknown> }
  /** `computer`: the environment it will run on. `take`: the start taken from the turn's budgets once it is allowed; a message is the
   *  budget's refusal. `covered`: the person's yes to an earlier try of this turn, which failed by itself, stands for this one;
   *  `allowed`: they said yes on its card. */
  | { kind: "card"; backend: string; /** The agent's name where a sentence of the engine's may carry it (`trustedTitleName`: one of MOSS's own plugins). */ name?: string; model?: AgentStartModel; text: string; computer?: string; call?: Record<string, unknown>; take?: () => string | undefined; covered?: () => boolean; allowed?: () => void }
  | { kind: "refused"; message: string };

/** The model a start's card names: its id, its name where the sentence may carry it, `taken` when MOSS chose its line among the same
 *  model's at several providers, and the provider whose stored key it uses, if any. */
export interface AgentStartModel { id: string; name?: string; taken?: true; key?: { provider: string; name?: string } }

/** The start's model and key on its card: always read in its sentence, by their plain names where the sentence may carry those, else by
 *  their ids as they are ("gpt-6-sol of OpenAI, with a key of yours"). An id is whole in a field of its own as well, which the first
 *  look repeats only where the sentence had to shorten it (`said`). */
function startModel(req: MossApprovalRequest, m: AgentStartModel | undefined, labels: Record<string, string>, said: string[]): string {
  if (m === undefined) return "";
  const id = plainOf(m.id), key = m.key, provider = key === undefined ? undefined : plainOf(key.provider);
  // "of OpenAI" says the provider's part of the id.
  const own = provider !== undefined && id.startsWith(`${provider}/`) && id.length > provider.length + 1 ? id.slice(provider.length + 1) : id;
  const model = m.name ?? idInSentence(own);
  if (m.name === undefined || m.taken === true) { req.fields.command = { type: "code", code: id }; labels.command = "Model"; if (model === own) said.push("command"); }
  if (key === undefined || provider === undefined) return ` with ${model}`;
  if (m.name !== undefined && key.name !== undefined) return ` with ${m.name}, with your ${key.name} key,`;
  if (key.name === undefined) { req.fields.host = { type: "code", code: provider }; labels.host = "Provider"; if (idInSentence(provider) === provider) said.push("host"); }
  return ` with ${model} of ${key.name ?? idInSentence(provider)}, with a key of yours,`;
}

/** A start's request names the environment the agent will run on, on its card and in what an "always" keeps; the level that judges
 *  the start stays that of the environment the bot runs on (its ruling: agents/remote.ts). */
function startsOn(req: MossApprovalRequest, computer: string | undefined, ctx: Pick<BotSessionContext, "computer" | "level">, levelOf: ((computer: string) => Level | undefined) | undefined): void {
  if (computer === undefined || computer === ctx.computer) return;
  const level = ctx.level ?? levelOf?.(ctx.computer);
  if (level !== undefined) req.level = level;
  req.computers = [computer];
  req.fields.computer = { type: "code", code: plainOf(computer) };
}

/** The decision on an outside agent's start: the level's or a kept rule's; else the person's yes to an earlier try of this turn
 *  that covers it; else its card. */
async function agentStartDecision(
  start: Extract<AgentStartClass, { kind: "card" }>, req: MossApprovalRequest,
  o: { decideOnly: ((req: MossApprovalRequest) => Promise<ApprovalDecision | undefined>) | undefined; request: () => Promise<ApprovalDecision> },
): Promise<ApprovalDecision> {
  if (o.decideOnly !== undefined) {
    const now = await o.decideOnly(req);
    if (now !== undefined) return now;
    if (start.covered?.() === true) return { allowed: true, by: "card" };
  }
  const decision = await o.request();
  if (decision.allowed && decision.by === "card") start.allowed?.();
  return decision;
}

/** Where a bot's `SendMessage` goes, for the approvals (`sendMessageTarget`). */
export interface MessageTarget {
  /** The session it reaches. */
  session: string;
  /** Whether that session is the bot's own (its conversation, its side threads, the agents it started). */
  own: boolean;
  /** The computer it runs on (its level is that computer's), and how the card names it. */
  computer: string;
  label: string;
  /** An address a plugin added (sessions/plugin-contacts.ts): the message leaves through that plugin, and is judged as a call of its tool. */
  plugin?: { id: string; name: string };
}

/** What MOSS knows of a call beyond its name. */
interface Known {
  effect?: ActionEffect;
  contained?: boolean;
  /** The key an "always" saves, in place of the tool's name. */
  ruleKey?: string;
  /** The card's `what` and `host` lines, as code. */
  what?: string;
  /** What the sentence says it wants to do (`CardWords.act`), in MOSS's own words. */
  act?: string;
  /** With `act`: what the card says it does, where that isn't to message another session. */
  does?: string;
  /** Rows for the card's `source`, when the line says who or what it is about (values are their own text, never part of `what`). */
  source?: { label: string; value: string; name?: true }[];
  host?: string;
  /** A card every time, with no "always" (`MossApprovalRequest.cardAlways`). */
  cardAlways?: boolean;
  /** The card's `command` line, as code: a Browser acting card's act in plain language (`browser-words.ts`). */
  command?: string;
  /** The fetch's place in its turn's budget. */
  budget?: FetchBudget;
}

/** What MOSS knows of a call beyond its name: a core tool's rule (`CORE_TOOL_RULES`, and where a message goes), or
 *  a declared web tool's (a search is a search; a fetch is contained when its address was already seen and the turn's
 *  budget holds, and its "always" holds for its site only). */
function knownEffect(
  ctx: BotSessionContext, tool: string, input: Record<string, unknown>, hostTools: ReadonlySet<string>,
  opts: {
    bundledTool?: (ctx: BotSessionContext, tool: string) => BundledToolKind | undefined; seenUrl?: (ctx: BotSessionContext, url: string) => boolean;
    toolPlugin?: (ctx: BotSessionContext, tool: string) => string | undefined;
    containedTool?: (ctx: BotSessionContext, tool: string) => boolean;
    readOnlyTool?: (ctx: BotSessionContext, tool: string) => boolean;
    fetchBudget?: (ctx: BotSessionContext, url: string) => FetchBudget | undefined;
    messageTarget?: (ctx: BotSessionContext, to: string) => MessageTarget | undefined;
    levelOf?: (computer: string) => Level | undefined;
    browserHost?: (ctx: BotSessionContext) => Promise<string | undefined>;
    /** What the session's last Browser `read` said a ref was (its role and name), for the card's words. */
    browserElement?: (ctx: BotSessionContext, ref: string) => ReadElement | undefined;
  },
): Known | Promise<Known> {
  if (hostTools.has(tool)) {
    if (tool === "SendMessage") return messageKnown(ctx, input, opts);
    const rule = CORE_TOOL_RULES.get(tool);
    return rule === "read" ? { effect: "read" } : rule === "contained" ? { contained: true } : {};
  }
  const bundled = opts.bundledTool?.(ctx, tool);
  if (bundled === "browser") return browserKnown(ctx, tool, input, opts);
  if (bundled === "web-search") return { effect: "search" };
  if (bundled === "web-fetch") {
    const url = typeof input.url === "string" ? input.url : undefined;
    const site = url === undefined ? undefined : normalUrl(url);
    const budget = url === undefined ? undefined : opts.fetchBudget?.(ctx, url);
    const seen = url !== undefined && opts.seenUrl?.(ctx, url) === true;
    // Its kept "Always allow" is keyed with the serving plugin's id as well as the site, as a Browser tool's: another
    // plugin's server and tool of the same names never inherit it. With no plugin to name, no "always".
    const plugin = opts.toolPlugin?.(ctx, tool);
    return {
      effect: "fetch",
      ...(seen && budget?.within === true ? { contained: true } : {}),
      ...(site === null || site === undefined ? {} : plugin === undefined ? { cardAlways: true } : { ruleKey: `${OTHER_TOOL_KEY}${tool}@${plugin}(${new URL(site.full).origin})` }),
      ...(budget === undefined ? {} : {
        budget,
        host: `${budget.domain}: fetch ${budget.toDomain} to this domain this turn (${budget.inAll} in all; without a card, at most ${FETCHES_PER_DOMAIN} to a domain and ${FETCHES_PER_TURN} in all)`,
      }),
    };
  }
  // A plugin's read-only tool (`readOnly` in its OK'd manifest): effect `read`.
  if (opts.readOnlyTool?.(ctx, tool) === true) return { effect: "read" };
  // A plugin's display-only tool (`contained` in its OK'd manifest): effect `other`, contained.
  if (opts.containedTool?.(ctx, tool) === true) return { contained: true };
  return {};
}

/** A Browser call. Looking (tabs, open, navigate, read, a picture, scroll, wait, close, and the tab's own history) is a read:
 *  no card, though the browser's own rules still refuse what they refuse. Acting (click, type, key, select) is screen
 *  control outside a tab the user opened: at read-only it is refused, at automatic it runs, and at the levels between it
 *  asks once for the bot and the site its tab is on ("Always allow" is kept for that bot and site, and listed with its
 *  other kept answers); at "ask" every acting call is a card. With no tab to name the site, a card every time. */
async function browserKnown(
  ctx: BotSessionContext, tool: string, input: Record<string, unknown>,
  opts: { levelOf?: (computer: string) => Level | undefined; browserHost?: (ctx: BotSessionContext) => Promise<string | undefined>; browserElement?: (ctx: BotSessionContext, ref: string) => ReadElement | undefined; toolPlugin?: (ctx: BotSessionContext, tool: string) => string | undefined },
): Promise<Known> {
  const verb = typeof input.verb === "string" ? input.verb : "";
  if (!BROWSER_ACTING_VERBS.has(verb)) return { effect: "read" }; // looking, or a verb the tool refuses itself
  const host = await opts.browserHost?.(ctx).catch(() => undefined);
  // A user's coding session has no bot: its kept rule is keyed by the site alone, so one "Always allow" holds for every
  // coding session of the user's on this computer (the card's sentence says that, from the rule's empty bot).
  // `Browser: …` names the card's tool and what it asks for; the card's sentence reads "<who> wants to click and type on <site>".
  const what = host === undefined ? `Browser: click and type in its browser tab` : `Browser: click and type on ${host}`;
  const level = ctx.level ?? opts.levelOf?.(ctx.computer);
  // The card's own words: what it asks for ("click and type on <site>") and the act, from the element the session's last read listed.
  const ref = typeof input.ref === "string" ? input.ref.trim().toLowerCase() : undefined;
  const element = ref === undefined || ref === "" ? undefined : opts.browserElement?.(ctx, ref);
  const command = browserActionWords(input, element);
  if (host === undefined || level === "ask") return { effect: "screen", what, cardAlways: true, command };
  // Keyed with the serving plugin's id: a third party's server and tool named like the bundled ones (or another plugin's)
  // never inherit this yes. With no plugin to name, a card every time.
  const plugin = opts.toolPlugin?.(ctx, tool);
  if (plugin === undefined) return { effect: "screen", what, cardAlways: true, command };
  return { effect: "screen", what, command, ruleKey: browserRuleKey(tool, plugin, host) };
}

/** A Browser tool's kept "Always allow": the tool as the session sees it, the plugin serving it, and the site. */
export function browserRuleKey(tool: string, plugin: string, host: string): string {
  return `${OTHER_TOOL_KEY}${tool}@${plugin}(${host})`;
}

/** A `SendMessage`: contained to the bot's own sessions and to a session at a level no wider than the bot's; to any
 *  other, a card every time that names where it goes (no "always": one would let every later message through). */
function messageKnown(
  ctx: BotSessionContext, input: Record<string, unknown>,
  opts: { messageTarget?: (ctx: BotSessionContext, to: string) => MessageTarget | undefined; levelOf?: (computer: string) => Level | undefined },
): Known {
  // (Only the notice asked for: nothing goes there, and what it tells stands in ListAgents.)
  const read = readSendMessage(input);
  if (!("refused" in read) && read.message === undefined) return { effect: "read" };
  const to = typeof input.to === "string" ? input.to.trim() : "";
  if (opts.messageTarget === undefined) return {};
  const target = to === "" ? undefined : opts.messageTarget(ctx, to);
  if (target === undefined || target.own) return { contained: true };
  if (target.plugin !== undefined) {
    return {
      ruleKey: `${OTHER_TOOL_KEY}SendMessage@${target.plugin.id}`,
      what: `SendMessage through ${target.plugin.id}`, act: "send a message through a plugin", does: "send this message through a plugin",
      source: [{ label: "To", value: target.label, name: true }, { label: "The plugin", value: target.plugin.name, name: true }],
    };
  }
  const mine = ctx.level ?? opts.levelOf?.(ctx.computer);
  const theirs = opts.levelOf?.(target.computer);
  if (mine !== undefined && theirs !== undefined && LEVELS.indexOf(theirs) <= LEVELS.indexOf(mine)) return { contained: true };
  // The session's title is a bot's or a model's own text: a row (a name), never a word of the engine's line. The level is the engine's.
  return {
    what: "SendMessage to another session",
    act: "send a message to another session",
    source: [{ label: "Its title", value: target.label, name: true }, { label: "Its id", value: target.session }, { label: "Its level", value: theirs ?? "an unknown level" }, { label: "Its environment", value: target.computer }],
    cardAlways: true,
  };
}

/** Whether `path` is `folder` or inside it (both absolute, as `botToolRequest` resolves them). */
function insideFolder(path: string, folder: string): boolean {
  const rel = relative(folder, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** A folder's real path (as `resolveSessionPath` gives the paths it is compared with), or the path as given. */
function realFolder(folder: string): string {
  try {
    return realpathSync.native(folder);
  } catch {
    return folder;
  }
}

/** What a transfer through the folder tree does on this computer's disk for a bot's session (lane XC's C, the
 *  reviewer's block): `read` the paths that leave, or `write` the paths that land. `top` is the command's judgement
 *  (the level and its one card, naming every path); after it, the same command's other paths (each entry of a folder
 *  as it lands) meet the per-path refusals only. */
export type PathsJudgeOp = HereJudgeOp;

/** A plugin's results land on the holder's disk, even when the session names another environment.
 *  Ownership comes from the caller and this MOSS home, never a tool name or a path suffix. The
 *  folder isn't itself overwritten. Every generated child must resolve directly under it. */
async function ownResultFiles(op: PathsJudgeOp, ctx: BotSessionContext, home: string): Promise<Set<string> | undefined> {
  if (!op.top || op.effect !== "write" || !op.resultFolder || op.paths[0] !== op.resultFolder || op.paths.length < 2) return;
  const caller = fenceContextFor(ctx.caller);
  if (!caller.memoryOf || caller.memoryOf !== ctx.botId) return;
  // Only a missing name is a new path. A failure to inspect an existing path is not evidence
  // of ownership. Resolve the home itself before deriving its subfolders, never follow a bot's
  // redirected scratch folder and then treat its destination as the bot's root.
  try {
    const insideOwn = (path: string, base: string) => {
      const own = ownFoldersOf(caller, base);
      return [own.ownScratch, own.ownMemory, own.ownBot].some(root => root && insideFolder(path, root));
    };
    const realHome = await realpath(home);
    if (!insideOwn(op.resultFolder, home) && !insideOwn(op.resultFolder, realHome)) return;
    const folder = await resultDestination(op.resultFolder);
    if (!insideOwn(folder, realHome)) return;
    const files = new Set<string>();
    for (const path of op.paths.slice(1)) {
      if (dirname(path) !== op.resultFolder) return;
      const real = await resultDestination(path);
      if (dirname(real) !== folder || basename(real) !== basename(path)) return;
      files.add(real);
    }
    return files;
  } catch { return; }
}

async function resultDestination(path: string): Promise<string> {
  const rest: string[] = [];
  let at = path;
  for (;;) {
    try {
      await lstat(at);
    } catch (e) {
      const parent = dirname(at);
      if ((e as NodeJS.ErrnoException).code !== "ENOENT" || parent === at) throw e;
      rest.push(basename(at));
      at = parent;
      continue;
    }
    return join(await realpath(at), ...rest.reverse());
  }
}

function resultToolName(command: string, title?: string): string {
  const name = command.split("__").slice(2).join(" ").replace(/[_-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2");
  return toolDisplayTitle(title) ?? toolDisplayTitle(name.charAt(0).toUpperCase() + name.slice(1).toLowerCase()) ?? "Plugin tool";
}

/** The bot's own file tools' judgement for paths a transfer reads or writes here: each path as the runtime's Read (a
 *  read) or Write (a write) of it would be judged by `botApprovalCheck` with the same options (the secret places, the
 *  fence, the run-later places, the privacy-guarded folders, read-only), with the broker held back; then, for a top
 *  write, ONE request to the broker for the whole command (the level, the reviewer, the card), with no saved rule
 *  applied (its key names one file). A write after the top judgement needs that judgement's yes. Throws the refusal. */
export function botPathsJudge(
  broker: Pick<ApprovalBroker, "request">,
  opts: Parameters<typeof botApprovalCheck>[1] = {},
): (ctx: BotSessionContext, origin: () => TurnOrigin | undefined, signal?: AbortSignal) => (op: PathsJudgeOp) => Promise<void> {
  return (ctx, origin, signal) => {
    let decided = false;
    let own: Set<string> | undefined;
    /** How much the level let a write through at the command's judgement (`DECISION_RANK`). */
    let rankAtTop = -1;
    /** The session's level now: its own (a routine's), else its computer's, read at each call. */
    const levelNow = (): Level | undefined => ctx.level ?? opts.levelOf?.(ctx.computer);
    return async (op) => {
      if (op.paths.length === 0) return;
      const held: MossApprovalRequest[] = [];
      const probe: Pick<ApprovalBroker, "request"> = { request: async (req) => { held.push(req as MossApprovalRequest); return { allowed: true, by: "level" }; } };
      if (op.top) own = opts.mossHome && opts.fence && opts.localComputer && op.resultFolder ? await ownResultFiles(op, ctx, opts.mossHome) : undefined;
      // Judge the actual files here, including each path the holder resolves again before opening it.
      // All other operations keep the session's original identity and unresolved-path policy.
      const check = own
        ? botApprovalCheck(probe, { ...opts, [resultFiles]: own })({ ...ctx, computer: opts.localComputer! }, origin)
        : botApprovalCheck(probe, opts)(ctx, origin);
      // A removal (the source of a move) is judged as the bot's Write of each path, as the ruling has it.
      const tool = op.effect === "read" ? "Read" : "Write";
      const paths = own && op.top ? op.paths.slice(1) : op.paths;
      for (const path of paths) {
        if (own && (op.effect !== "write" || !own.has(await resultDestination(path)))) {
          throw new ContractError("refused", "The destination of a result file changed.");
        }
        const r = await check(tool, op.effect === "read" ? { file_path: path } : { file_path: path, content: "" }, { signal: signal ?? new AbortController().signal, toolUseID: "tree-transfer" } as Parameters<CanUseTool>[2]);
        if (r === null || r.behavior !== "allow") throw new ContractError("refused", r !== null && "message" in r && typeof r.message === "string" ? r.message : `${tool} of ${path} was refused`);
      }
      if (own) {
        if (held.length) throw new ContractError("refused", "The result folder could not be verified.");
        return;
      }
      if (op.effect === "read") return;
      if (!op.top) {
        if (!decided) throw new ContractError("refused", "This environment has no approval for this transfer. Run transfer_files again and answer any approval card.");
        // The level read again at each landing (the review's should-fix 2): lowered during a long transfer, the rest
        // that the lower level wouldn't let through without asking doesn't land.
        const now = levelNow();
        if (now !== undefined && DECISION_RANK[levelDecision(now, "edit")] < rankAtTop) {
          throw new ContractError("refused", `this environment's level changed to ${now} while the transfer ran; the rest wasn't written`);
        }
        return;
      }
      if (held.length > 0) {
        const req: MossApprovalRequest = { ...held[0]!, effect: "edit", paths: [...op.paths] };
        delete req.ruleKey;
        delete req.contained;
        req.fields = op.resultFolder !== undefined ? {
          title: { type: "text", text: "Save files" },
          what: { type: "text", text: resultToolName(op.command, opts.resultTitle?.(op.command)) },
          computer: req.fields.computer!,
          paths: { type: "code", code: shortFolder(shownCode(op.resultFolder)) },
        } : {
          ...req.fields,
          title: { type: "text", text: op.effect === "delete" ? TITLES.move : TITLES.edit },
          what: { type: "text", text: "Bash" },
          command: { type: "code", code: clip(shownCode(op.command)), language: "sh" },
          paths: { type: "code", code: op.paths.slice(0, PATHS_MAX).map(plainOf).join("\n") + (op.paths.length > PATHS_MAX ? `\n… and ${op.paths.length - PATHS_MAX} more` : "") },
        };
        delete req.fields.detail;
        if (op.resultFolder !== undefined) req.words = { ...req.words, act: "save files", said: ["title"], labels: { what: "From", paths: "Into" }, title: "Save files?", does: "save files in this folder", described: { text: undefined } };
        const d = await broker.request(req, signal === undefined ? {} : { signal });
        if (!d.allowed) {
          const action = op.resultFolder === undefined ? "The transfer" : "Saving files";
          throw new ContractError("refused", `${action} was refused: ${d.by === "level" ? "this environment's level doesn't allow it" : d.by === "expired" ? "no one answered its card in time" : d.by === "withdrawn" || d.by === "cancelled" ? "the turn was stopped" : "the person declined it"}`);
        }
      }
      decided = true;
      const top = levelNow();
      rankAtTop = top === undefined ? -1 : DECISION_RANK[levelDecision(top, "edit")];
    };
  };
}

/** The options of `botApprovalCheck` that judge a file tool's path (the user's home for the secret places, the fence,
 *  the MOSS home, the level, the run-later places): ONE builder, which the daemon's check for the session's own file
 *  tools spreads and a test of `botPathsJudge` uses too, so "the same options as the file tools" holds there as well. */
export function fileToolCheckOptions(o: {
  /** The user's home, as the daemon names it. */
  userHome: string;
  /** Its real path, for the run-later names. */
  userHomeReal: string;
  mossHome: string;
  localComputer: string;
  fence: Pick<Fence, "check">;
  os: Os;
  levelOf: (computer: string) => Level | undefined;
  /** The session's sandbox `denyWrite` now (`botSandboxSettings`); a throw refuses. Unused when `sandboxOf` is given. */
  denyWriteOf?: (ctx: BotSessionContext) => readonly string[];
  /** The session's whole sandbox now (`botSandboxSettings`): its `denyWrite` for the run-later places (a throw refuses)
   *  and its `allowWrite` as the shell's roots (`shellRoots`; a throw is no roots), from one draw inside one check. */
  sandboxOf?: (ctx: BotSessionContext) => { filesystem?: { denyWrite?: readonly string[]; allowWrite?: readonly string[] } };
  /** The class of paths on the disk (`pathsClassOnDisk`). */
  folderClass: (paths: readonly string[]) => string;
}): Pick<NonNullable<Parameters<typeof botApprovalCheck>[1]>, "home" | "localComputer" | "fence" | "mossHome" | "levelOf" | "runsLaterByName" | "runsLater" | "shellRoots"> {
  const homes = { os: o.os, userHome: o.userHomeReal, mossHome: o.mossHome };
  const sandboxOf = o.sandboxOf;
  const denyWriteOf = o.denyWriteOf;
  const refuse = (): never => { throw new Error("no sandbox to draw the run-later places from"); };
  // Inside one check (`oneCheck`) the session's sandbox is drawn once for all its uses; outside one, at each call.
  const denyNow = (ctx: BotSessionContext): readonly string[] => (sandboxOf !== undefined ? drawnOnce(ctx, sandboxOf).filesystem?.denyWrite ?? []
    : denyWriteOf !== undefined ? drawnOnce(ctx, denyWriteOf) : refuse());
  return {
    home: o.userHome, localComputer: o.localComputer, fence: o.fence, mossHome: o.mossHome, levelOf: o.levelOf,
    runsLaterByName: (_ctx, path) => runLaterByName(path, homes),
    // Fails closed: a sandbox that can't be drawn refuses.
    runsLater: (ctx, path) => {
      const at = isAbsolute(path) ? path : resolve(ctx.paths.scratch, path);
      try { return runsLaterPlace(at, denyNow(ctx), homes, o.folderClass); } catch { return true; }
    },
    ...(sandboxOf === undefined ? {} : {
      shellRoots: (ctx: BotSessionContext) => { try { return drawnOnce(ctx, sandboxOf).filesystem?.allowWrite ?? []; } catch { return []; } },
    }),
  };
}
