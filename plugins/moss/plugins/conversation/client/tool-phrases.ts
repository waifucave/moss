// What a run of tool calls says in one line: "Ran 3 commands (1 stopped), read 2 files", "Running a command".
// Pure, so the sentence a run reads as is tested apart from any view.
import { editVerb, editedFiles } from "./edits";
import { formatTokens } from "./format";
import { S } from "./strings";
import type { ToolCall, ToolStatus } from "./types";

/** A tool's phrase: its verb in three forms and its object, one or many (`#` is the count). */
interface Phrase {
  past: string;
  doing: string;
  base: string;
  one: string;
  many: string;
}

const p = (past: string, doing: string, base: string, one: string, many: string): Phrase => ({ past, doing, base, one, many });

/** What a call of the computer use tools does (`ToolCall.does`): their own names (`js`) say nothing to a person. */
const COMPUTER_USE = { browser: "does:browser", computer: "does:computer", reset: "does:reset" } as const;

/** What a computer use call works with, by its script: a browser's pages, or the computer's apps. Undefined for any other tool. */
export function computerUse(name: string, args: { code?: unknown }): string | undefined {
  const tool = /^(?:mcp__)?opensky(?:__|\.)(js|js_reset)$/.exec(name)?.[1];
  if (tool === undefined) return undefined;
  if (tool === "js_reset") return COMPUTER_USE.reset;
  return typeof args.code === "string" && /\b(?:browsers?|tabs?|chrome|safari|https?:)/i.test(args.code) ? COMPUTER_USE.browser : COMPUTER_USE.computer;
}

/** The tools of a coding session's agent that each take a word for what they do (`do`), as a person reads each. (One that opens a terminal or
 *  starts a session has its own row.) */
const BY_WORD: Record<string, Record<string, Phrase>> = (() => {
  const look = (one: string, many: string) => p("looked up", "looking up", "look up", one, many), sessions = p("looked through", "looking through", "look through", "your sessions", "your sessions # times");
  const session = (past: string, doing: string, base: string) => p(past, doing, base, "a session", "# sessions");
  return {
    Terminal: { list: p("checked", "checking", "check", "the terminals", "the terminals # times"), read: p("read", "reading", "read", "a terminal", "a terminal # times"), open: p("opened", "opening", "open", "a terminal", "# terminals") },
    Panel: { show: p("put", "putting", "put", "something beside the conversation", "# things beside the conversation"), close: p("took", "taking", "take", "back what it showed", "back what it showed # times") },
    Sessions: {
      list: sessions, read: sessions, search: sessions, start: session("tried to start", "starting", "start"), propose: session("proposed", "proposing", "propose"), rename: session("renamed", "renaming", "rename"), pin: session("pinned", "pinning", "pin"),
      unpin: session("unpinned", "unpinning", "unpin"), group: session("grouped", "grouping", "group"), archive: session("archived", "archiving", "archive"), unarchive: session("brought back", "bringing back", "bring back"),
      model: p("changed", "changing", "change", "a session's model", "the model of # sessions"), watch: session("watched", "watching", "watch"), unwatch: session("stopped watching", "ending the watch on", "stop watching"),
    },
    Workspace: {
      awake: p("kept", "keeping", "keep", "this environment awake", "this environment awake # times"), let_sleep: p("let", "letting", "let", "this environment sleep", "this environment sleep # times"),
      open: p("opened", "opening", "open", "a file for you", "# files for you"), pulls: p("checked", "checking", "check", "its pull requests", "its pull requests # times"),
      watch: p("watched", "watching", "watch", "a pull request", "# pull requests"), unwatch: p("stopped watching", "ending the watch on", "stop watching", "a pull request", "# pull requests"),
      worktrees: p("checked", "checking", "check", "the worktrees", "the worktrees # times"), remove_worktrees: p("cleaned up", "cleaning up", "clean up", "worktrees", "worktrees # times"),
    },
    Routines: {
      list: p("checked", "checking", "check", "your routines", "your routines # times"), read: p("read", "reading", "read", "a routine", "# routines"), create: p("made", "making", "make", "a routine", "# routines"),
      change: p("changed", "changing", "change", "a routine", "# routines"), pause: p("paused", "pausing", "pause", "a routine", "# routines"),
    },
    Settings: { search: look("a setting", "# settings"), get: look("a setting", "# settings"), set: p("changed", "changing", "change", "a setting", "# settings") },
  };
})();

/** What such a call does (`ToolCall.does`). Undefined for any other tool, and for a word it doesn't have. */
export function doesByWord(name: string, args: { do?: unknown }): string | undefined {
  const tool = /^mcp__([A-Z][A-Za-z]*)$/.exec(name)?.[1];
  return tool !== undefined && typeof args.do === "string" && Object.hasOwn(BY_WORD, tool) && Object.hasOwn(BY_WORD[tool]!, args.do) ? `does:${tool}:${args.do}` : undefined;
}

/** The core tools (spec §6.7) and the tools we ship under `mcp__moss__` (spec §5.3). */
const PHRASES: Record<string, Phrase> = {
  "does:startFailed": p("couldn't start", "starting", "start", "a session", "# sessions"),
  "does:taskUnsent": p("couldn't send", "sending", "send", "the task to the new session", "tasks to # new sessions"),
  exec: p("ran", "running", "run", "a script", "# scripts"),
  Bash: p("ran", "running", "run", "a command", "# commands"),
  PowerShell: p("ran", "running", "run", "a PowerShell command", "# PowerShell commands"),
  Read: p("read", "reading", "read", "a file", "# files"),
  Write: p("wrote", "writing", "write", "a file", "# files"),
  Edit: p("made", "making", "make", "an edit", "# edits"),
  Glob: p("looked for", "looking for", "look for", "files", "files # times"),
  Grep: p("searched", "searching", "search", "files", "files # times"),
  SendMessage: p("messaged", "messaging", "message", "an agent", "an agent # times"),
  Agent: p("started", "running", "start", "an agent", "# agents"),
  Workflow: p("sent off", "sending off", "send off", "many agents", "many agents # times"),
  TaskStop: p("stopped", "stopping", "stop", "an agent", "# agents"),
  ListAgents: p("checked", "checking", "check", "running sessions", "running sessions # times"),
  ListSessions: p("checked", "checking", "check", "running sessions", "running sessions # times"),
  NotifyPerson: p("sent", "sending", "send", "you a notification", "you # notifications"),
  Suggest: p("looked for", "looking for", "look for", "a connector", "a connector # times"),
  McpResources: p("looked through", "looking through", "look through", "a connector", "connectors # times"),
  Routine: p("wrote", "writing", "write", "a routine", "# routines"),
  Glossary: p("searched", "searching", "search", "the glossary", "the glossary # times"),
  EnterPlanMode: p("started", "starting", "start", "to plan", "to plan # times"),
  ExitPlanMode: p("wrote", "writing", "write", "a plan", "# plans"),
  AskUserQuestion: p("asked", "asking", "ask", "a question", "# questions"),
  TaskCreate: p("added", "adding", "add", "a task", "# tasks"),
  TaskUpdate: p("updated", "updating", "update", "a task", "# tasks"),
  TaskList: p("checked", "checking", "check", "the task list", "the task list # times"),
  TaskGet: p("checked", "checking", "check", "a task", "# tasks"),
  TaskOutput: p("checked", "checking", "check", "a command's output", "command output # times"),
  Monitor: p("watched", "watching", "watch", "a command", "# commands"),
  ListMcpResources: p("listed", "listing", "list", "resources", "resources # times"),
  ReadMcpResource: p("read", "reading", "read", "a resource", "# resources"),
  mcp__moss__WebSearch: p("searched", "searching", "search", "the web", "the web # times"),
  mcp__moss__WebFetch: p("fetched", "fetching", "fetch", "a page", "# pages"),
  mcp__moss__Browser: p("used", "using", "use", "the browser", "the browser # times"),
  [COMPUTER_USE.browser]: p("used", "using", "use", "your browser", "your browser # times"),
  [COMPUTER_USE.computer]: p("used", "using", "use", "the computer", "the computer # times"),
  [COMPUTER_USE.reset]: p("cleared", "clearing", "clear", "its computer use", "its computer use # times"),
};

/** The tool a call's name says: itself when it is one of ours, or its first word when an agent put what it touches after it. */
export function knownTool(name: string): string | undefined {
  if (Object.hasOwn(PHRASES, name)) return name;
  // Codex's own word for an edit, of one file or many.
  if (name === "Editing files") return "Edit";
  const word = /^([A-Za-z]+)\s/.exec(name)?.[1];
  return word !== undefined && Object.hasOwn(PHRASES, word) ? word : undefined;
}

/** A connector's name as a person reads it: `google-drive` is "Google drive". One added by its address goes by its plugin's name and its
 *  server's, which are the same word (`mcp-notion-notion`): it is said once. */
export const connectorName = (namespace: string): string => { const words = (namespace.replace(/^mcp-+|-+mcp$/g, "") || namespace).replace(/^(.+)-\1$/, "$1").replace(/-+/g, " ").trim(); return words.charAt(0).toUpperCase() + words.slice(1); };

const owner = (name: string): string => (/s$/i.test(name) ? `${name}'` : `${name}'s`);

/** `mcp__<namespace>__<Tool>` split, or null for any other name. */
export function splitPluginTool(name: string): { namespace: string; tool: string } | null {
  const m = /^mcp__([a-z0-9-]+)__(.+)$/.exec(name);
  return m ? { namespace: m[1] ?? "", tool: m[2] ?? "" } : null;
}

/** Whether a tool is a connector's: not one of MOSS's own. */
export function isConnectorTool(name: string): boolean {
  const plugin = splitPluginTool(name);
  return plugin !== null && plugin.namespace !== "moss";
}

/** A tool of the bot's own plugin (the plugin's name is the bot's id, or starts with it and a dash: `alpha`, `alpha-stage`). */
export function isOwnTool(name: string, botId: string): boolean {
  const plugin = splitPluginTool(name);
  return plugin !== null && botId !== "" && (plugin.namespace === botId || plugin.namespace.startsWith(`${botId}-`));
}

/** A plugin tool's title for a row or a chip, never bare outside its own bot: a bot's own plugin's tools show the title alone,
 *  any other plugin's tool shows its plugin's name with it ("tarot: Draw a card"), so a plugin's "Read" is never taken for MOSS's. */
export function titleFor(call: { name: string; displayTitle?: string }, botId: string): string | undefined {
  const plugin = splitPluginTool(call.name);
  if (!plugin || !call.displayTitle) return undefined;
  return isOwnTool(call.name, botId) ? call.displayTitle : `${plugin.namespace}: ${call.displayTitle}`;
}

/** Old steps can have only the bridge spelling. Its short form fills exactly 34 places and ends in 6, 8, …, 16
 *  hex digits (agents/plugin-reach.ts). Only for drawing: the name on the call still identifies its result and page. */
export function bridgeLabel(name: string): string | undefined {
  const raw = /^mcp__(?:moss_[0-9a-f]{16}__)?([A-Za-z0-9_-]{34})$/.exec(name)?.[1];
  if (!raw || !/_(?:[a-f0-9]{2}){3,8}$/.test(raw)) return undefined;
  return raw.slice(0, raw.lastIndexOf("_")).replace(/^.*?__/, "").replace(/_+/g, " ");
}

/** The listing's words take the place of the internal spelling. Keep the source beside a third party's title.
 *  A single "Edit <source>" already names it. A stopped or failed edit mustn't claim it finished. */
export function pluginStep(call: ToolCall): string | undefined {
  if (call.does !== undefined || call.tool !== undefined) return undefined;
  const plugin = splitPluginTool(call.name);
  const short = bridgeLabel(call.name);
  const title = call.displayTitle || short;
  if (!title) return undefined;
  if (!plugin) return short ? title : undefined;
  const source = connectorName(plugin.namespace);
  const edit = /^Edit (?:the )?(.+)$/i.exec(title)?.[1];
  if (edit && edit.toLowerCase() === source.toLowerCase()) {
    if (call.status === "succeeded") return `Edited the ${edit}`;
    if (formOf(call.status) === "doing") return `Editing the ${edit}`;
  }
  return `${source} · ${title}`;
}

/** A plugin tool's name as words: `set_scene` reads "set scene". */
export function toolWords(name: string): string {
  const short = bridgeLabel(name);
  if (short) return short;
  const plugin = splitPluginTool(name);
  return (plugin ? plugin.tool : name).replace(/[_-]+/g, " ");
}

/** A long ABSOLUTE file path inside a tool's name (an agent that names its call "Read /a/b/c/d.ts") as the last two parts:
 *  `…/c/d.ts`, the way a result's path line reads. A relative path (`src/a/b/c.ts`, `./a/b/c`, `~/a/b/c`) and a URL
 *  (`https://host/a/b`) are left as they are, as is a name without a path. */
export function shortenPaths(text: string): string {
  return text.replace(/(?<![\w:/.~\\-])(?:[A-Za-z]:)?[\\/](?:[^\s\\/]+[\\/])+[^\s\\/]+/g, (path) => {
    const parts = path.split(/[\\/]/).filter(Boolean);
    return parts.length <= 2 ? path : `…/${parts.slice(-2).join("/")}`;
  });
}

function phraseFor(name: string, full = false): Phrase {
  const [, tool, word] = /^does:([A-Z][a-z]*):(\w+)$/.exec(name) ?? [];
  const known = tool === undefined ? PHRASES[name] : BY_WORD[tool]?.[word!];
  if (known) return known;
  // A core tool an agent session reaches through its bridge arrives as `mcp__<Tool>` (no server part): the core tool's phrase.
  const bridged = /^mcp__([A-Z][A-Za-z]*)$/.exec(name);
  if (bridged) return PHRASES[bridged[1]!] ?? p("used", "using", "use", bridged[1]!, `${bridged[1]!} # times`);
  const plugin = splitPluginTool(name);
  // An unknown connector's tool: whose it is, and its name. One of MOSS's own needs no owner.
  const thing = plugin ? (plugin.namespace === "moss" ? toolWords(name) : `${owner(connectorName(plugin.namespace))} ${bridgeLabel(name) ?? plugin.tool.replace(/_+/g, " ")}`) : bridgeLabel(name) ?? (full ? name : shortenPaths(name));
  return p("used", "using", "use", thing, `${thing} # times`);
}

/** Done, still going (one held for the user's OK too: what it waits for, its card says), or cut off by an interrupt (it may have run in part). */
export type PhraseForm = "done" | "doing" | "stopped";

export function formOf(status: ToolStatus): PhraseForm {
  if (status === "running" || status === "waiting") return "doing";
  if (status === "interrupted") return "stopped";
  return "done";
}

/** The verbs of a call on one file, whose row names the file. */
const FILE_VERBS: Record<string, { done: string; doing: string }> = {
  Read: { done: "Read", doing: "Reading" },
  Edit: { done: "Edited", doing: "Editing" },
  Write: { done: "Wrote", doing: "Writing" },
};

/** The verbs agents start a step's few words with ("Create an empty file"), as they read while it goes on. */
const GOING_ON: Record<string, string> = Object.fromEntries("add build bump check clean clear clone collect commit compare compile convert copy count create decode delete deploy download edit enable exercise export extract fetch filter find fix format generate get grep group import inspect install kill launch lint list load locate look make measure merge mount move open parse patch poll print probe publish pull push query read rebase rebuild record remove rename render replace rerun reset restart restore resume rewrite run save scan search see send set show sort split squash stage start stop summarize switch sync tag tail test trace try type uninstall update upgrade upload validate verify view wait watch write"
  .split(" ").map((v) => [v, `${/(?:[^aeiou]|^)[aeiou][^aeiouwxy]$/.test(v) && !["edit", "open", "render", "filter", "deploy", "commit"].includes(v) || v === "commit" ? v + v.at(-1) : /[^e]e$/.test(v) ? v.slice(0, -1) : v}ing`]));

/** An agent's words for a step under way: "Creating an empty file". Words that start with no verb it knows stay as they are. */
export function goingOn(about: string): string {
  const [, verb, rest] = /^([A-Za-z]+)(.*)$/s.exec(about) ?? [];
  const now = verb === undefined || !Object.hasOwn(GOING_ON, verb.toLowerCase()) ? undefined : GOING_ON[verb.toLowerCase()];
  return now === undefined ? about : now + rest;
}

/** One call in words, when it says enough of itself: what the agent said it is for, or a file tool's verb and its file.
 *  Undefined after it was stopped (the general sentence says that), and for any other call. */
export function callWords(call: ToolCall): { words: string; file?: string } | undefined {
  const form = formOf(call.status);
  if (form !== "done" && form !== "doing") return undefined;
  // What it did is known: the one file by its name; several are counted (`toolSentence`).
  if (form === "done" && call.edits !== undefined && call.children === undefined) {
    if (call.edits.length !== 1) return undefined;
    const verb = editVerb(call.edits);
    return { words: verb.charAt(0).toUpperCase() + verb.slice(1), file: call.edits[0]!.path.split(/[\\/]/).filter(Boolean).pop() ?? call.edits[0]!.path };
  }
  if (call.about) {
    const words = form === "doing" ? goingOn(call.about) : call.about;
    return { words: words.charAt(0).toUpperCase() + words.slice(1) };
  }
  const verbs = FILE_VERBS[call.tool ?? call.name];
  const file = call.detail?.split(/[\\/]/).filter(Boolean).pop();
  return verbs !== undefined && file !== undefined ? { words: verbs[form], file } : undefined;
}

/** A short account of a folded run. Prefer the descriptions the agent supplied, then the files or familiar operations.
 *  No raw command arguments in the heading. The counts, failures and the full steps stay available. */
export function foldedPurpose(calls: readonly ToolCall[]): string | undefined {
  if (calls.length < 2) return undefined;
  const purposes = new Set<string>();
  const files = new Set<string>();
  for (const c of calls) {
    const words = callWords(c);
    if (words?.file) files.add(words.file);
    else if (words?.words) purposes.add(words.words.replace(/\s+/g, " ").trim());
    else if (c.command) {
      // Only a named operation, never a guess at the contents of a script.
      const op = /^\s*(git (?:status|diff|log|show|fetch|pull|push|commit|add)|(?:npm|bun|pnpm|yarn|cargo|swift|go)(?: run)? (?:test|build|lint|check|typecheck)|pytest|rg|grep|ls|pwd)(?:\s|$)/.exec(c.command)?.[1];
      if (op) purposes.add(op);
    }
    if (purposes.size >= 2) break;
  }
  const parts = [...(purposes.size ? purposes : files)].slice(0, 2);
  if (!parts.length) return undefined;
  return parts.map((p) => p.length <= 40 ? p : p.slice(0, 41).replace(/\s+\S*$/, "").slice(0, 40)).join(" · ");
}

/** One stretch of same-named calls in one form, as a lowercase fragment. */
export function toolFragment(name: string, count: number, form: PhraseForm = "done", full = false): string {
  const phrase = phraseFor(name, full);
  const object = count === 1 ? phrase.one : phrase.many.replace("#", String(count));
  return `${form === "doing" ? phrase.doing : phrase.past} ${object}`;
}

/** The kind of every finished call that changed files. */
const EDITED = "\u0000edited";

/** The calls that changed files, by the files: "edited 4 files". */
function editsFragment(calls: readonly ToolCall[]): string {
  const files = editedFiles(calls);
  return `${editVerb(files)} ${files.length === 1 ? "a file" : `${files.length} files`}`;
}

/** The calls of a run by tool, what is over apart from what goes on, each kind once, in the order it first came: a run says how much of each it
 *  did. What was cut off counts with the rest of its kind, and is told after it (`stopped`). */
export function stretches(calls: readonly ToolCall[], atWork?: ReadonlySet<string>): { name: string; form: "done" | "doing"; calls: ToolCall[]; stopped: number; over?: number }[] {
  const out: { name: string; form: "done" | "doing"; calls: ToolCall[]; stopped: number; over?: number }[] = [];
  // Agents sent off together are one thing that goes on until the last of them is back, also those in the background, whose calls are over.
  const works = (c: ToolCall) => atWork?.has(c.callId) === true || formOf(c.status) === "doing";
  const sent = calls.some((c) => sendsAgent(c) && works(c));
  for (const call of calls) {
    const cut = formOf(call.status) === "stopped", together = sent && sendsAgent(call) && !cut, form = together || formOf(call.status) === "doing" ? "doing" : "done";
    // Whatever tool it was, a call that changed files is one kind of step.
    const name = form === "done" && !cut && call.edits !== undefined ? EDITED : call.does ?? call.tool ?? call.name;
    const kind = out.find((s) => s.name === name && s.form === form);
    if (kind) { kind.calls.push(call); if (cut) kind.stopped++; }
    else out.push({ name, form, calls: [call], stopped: cut ? 1 : 0 });
    if (together && !works(call)) { const mine = kind ?? out.at(-1)!; mine.over = (mine.over ?? 0) + 1; }
  }
  return out;
}

/** How many fragments a summary line names before it says "and N more". */
export const SUMMARY_FRAGMENTS = 3;

const scriptNames = new Map(Object.keys(PHRASES).map((name) => [name.toLowerCase(), name]));

/** A bot uses host spellings ("read"), a coding session runtime spellings ("Read"). */
export function scriptAction({ name, status, callId, edits, does, displayTitle }: ToolCall): ToolCall {
  return { name: scriptNames.get(name.toLowerCase()) ?? name, status, callId, ...(displayTitle ? { displayTitle } : {}), ...(does !== undefined ? { does } : {}), ...(edits !== undefined ? { edits } : {}) };
}

/** A call that sends off an agent: the steps under it are that agent's, not a script's. */
export const sendsAgent = (call: Pick<ToolCall, "name" | "tool">): boolean => ["Agent", "Task"].includes(call.tool ?? call.name);

/** A task of many agents that runs (`SessionView.manyAgents`): the call that began it, and how it stands. */
export interface ManyAtWork { call: string; running: number; finished: number; tokens?: number }
const manyFragment = (m: ManyAtWork): string => `${S.runningAgents(m.running + m.finished, m.finished)}${m.tokens === undefined || m.tokens === 0 ? "" : ` · ${formatTokens(m.tokens)}`}`;

/** The whole run as one summary line, first letter capitalized: "Ran 2 commands (1 stopped), edited 2 files,
 *  read a file"; past three kinds, the rest count as calls ("…, and 3 more"). */
export function toolSentence(calls: readonly ToolCall[], full = false, /** The calls whose agent works on in the background. */ atWork?: ReadonlySet<string>, many?: ManyAtWork): string {
  const manyOf = (list: readonly ToolCall[]) => (many !== undefined && list.some((c) => c.callId === many.call) ? many : undefined);
  if (calls.length === 1 && manyOf(calls) !== undefined) return manyFragment(many!);
  const children = calls.length === 1 && !sendsAgent(calls[0]!) ? calls[0]?.children : undefined;
  if (children?.length) {
    // Both the host's lower-case names and the coding bridge's runtime
    // names describe the same actions. Never use script text as a heading.
    return `Script · ${toolSentence(children.map(scriptAction), full)}`;
  }
  const alone = calls.length === 1 ? callWords(calls[0]!) : undefined;
  if (alone) return alone.file === undefined ? alone.words : `${alone.words} ${alone.file}`;
  const all = stretches(calls, atWork);
  const named = all.length > SUMMARY_FRAGMENTS ? all.slice(0, SUMMARY_FRAGMENTS - 1) : all;
  const parts = named.map((s) => {
    const label = pluginStep(s.calls[0]!);
    const words = manyOf(s.calls) !== undefined ? `r${manyFragment(many!).slice(1)}` : s.name === EDITED ? editsFragment(s.calls)
      : label === undefined ? toolFragment(s.name, s.calls.length, s.form, full) : s.calls.length === 1 ? label : `${label} × ${s.calls.length}`;
    return words + (s.stopped > 0 ? ` (${s.stopped} stopped)` : "") + (s.over === undefined ? "" : ` (${s.over} finished)`);
  });
  const rest = all.slice(named.length).reduce((n, s) => n + s.calls.length, 0);
  if (rest > 0) parts.push(`and ${rest} more`);
  const sentence = parts.join(", ");
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

/** The one status a collapsed run shows: anything still going outranks a failure, which outranks an
 *  interruption. */
export function runStatus(calls: readonly ToolCall[]): ToolStatus {
  const has = (s: ToolStatus) => calls.some((c) => c.status === s);
  if (has("waiting")) return "waiting";
  if (has("running")) return "running";
  if (has("failed")) return "failed";
  if (has("interrupted")) return "interrupted";
  return "succeeded";
}

/** A run's steps: every call but the loads of the tools it then used. A run that only loaded has those. */
export function runSteps(calls: readonly ToolCall[]): readonly ToolCall[] {
  const steps = calls.filter((c) => c.loads !== true);
  return steps.length === 0 || steps.length === calls.length ? calls : steps;
}

/** The computer every call ran on, when they share one. */
export function sharedComputer(calls: readonly ToolCall[]): string | undefined {
  const first = calls[0]?.computer;
  return first !== undefined && calls.every((c) => c.computer === first) ? first : undefined;
}
