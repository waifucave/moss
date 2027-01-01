// The one line a running bot turn shows at the end of its conversation (the owner's words: "just one line ... like
// 'searching the web', 'running commands', 'thinking', 'reading file.txt'; it changes across what's running"). The one
// list for every client: the engine makes a turn's steps with it (`turn_step`), so a phone that doesn't know a tool still
// has its words; the desktop's list of bots reads it too. Pure: the activity state, the tool's wire name and a SAFE detail
// go in, a phrase comes out. Only a file's base name or a site's
// host may ever appear, never a path, a command or any other argument: the line is glanceable and may be
// seen by someone beside the person. `safeDetail` is the only place a detail is made, from the tool call's own input. A
// web search also says what it looks for, in the conversation's own line only (`stepOfTool`): the lists of bots don't.
import { cutText } from "./visible-text";
import type { ActivityState } from "./activity";

/** The phrases, every one through here (the app's strings): `{}` is the detail or the title. */
export const STATUS_WORDS = {
  thinking: "Thinking",
  working: "Working",
  writing: "Writing",
  /** The model MOSS runs itself is being loaded. */
  loading: "Loading the local model",
  search: "Searching the web",
  searchFor: "Searching for {}",
  /** An older engine's: a tool is done, and the bot has it before it. */
  back: "Reading what came back",
  fetch: "Reading {}",
  fetchBare: "Reading a page",
  shell: "Running commands",
  read: "Reading {}",
  readBare: "Reading a file",
  write: "Writing {}",
  writeBare: "Writing a file",
  edit: "Editing {}",
  editBare: "Editing a file",
  browser: "Using the browser",
  computer: "Using the computer",
  bot: "Making a bot",
  routine: "Making a routine",
  memory: "Saving to memory",
  plugin: "Using {}",
  agentModels: "Listing {}'s models",
  agentModelsBare: "Listing the models",
  agentStart: "Starting {}",
  agentStartBare: "Starting an agent",
  /** What a call would cost is asked for, before its card. */
  pricing: "Asking what it costs",
} as const;

/** MOSS's own tools (and the agent SDK's built-in ones) in plain words, by the last name segment. */
const OWN: Readonly<Record<string, string>> = {
  listagents: "Checking the agents", listsessions: "Checking the agents", sendmessage: "Sending a message", taskstop: "Stopping an agent", fork: "Handing on a task",
  listenvironments: "Checking the environments", attachenvironment: "Connecting to an environment", detachenvironment: "Leaving an environment",
  transferfiles: "Copying files between environments", runtool: "Working on another environment",
  glob: "Looking for files", ls: "Looking for files", listdir: "Looking for files", grep: "Searching files",
  execcommand: STATUS_WORDS.shell, writestdin: STATUS_WORDS.shell, monitor: "Watching a command", taskoutput: "Watching a command",
  toolsearch: "Finding the right tool", refreshmcptools: "Checking its tools", waitformcpservers: "Checking its tools",
  listmcpresourcestool: "Checking its tools", readmcpresourcetool: "Checking its tools", readmcpresourcedirtool: "Checking its tools",
  messageperson: STATUS_WORDS.writing, editmessage: "Correcting a message", reacttomessage: "Reacting",
  searchconversation: "Looking through your messages", readconversation: "Looking through your messages",
  generateimage: "Making a picture", glossary: "Looking something up", skill: "Reading a skill", workflow: "Running a workflow",
  todowrite: "Planning the steps", taskcreate: "Planning the steps", taskupdate: "Planning the steps", tasklist: "Planning the steps", taskget: "Planning the steps",
  enterplanmode: "Planning the steps", exitplanmode: "Planning the steps",
  editbotinstructions: "Changing a bot's instructions", askuserquestion: "Asking you a question", requestaccess: "Asking for access",
  settingssearch: "Checking the settings", settingsget: "Checking the settings", settingsset: "Changing a setting", settingsaction: "Changing a setting",
  secrets: "Checking the saved keys", appscreenshot: "Looking at the app", sendfile: "Attaching a file", uploadfiles: "Attaching a file",
  croncreate: STATUS_WORDS.routine, cronlist: "Checking the routines", crondelete: "Removing a routine", schedulewakeup: "Setting a timer",
  pushnotification: "Sending a notification", readnotifications: "Checking the notifications",
  pluginvalidate: "Checking a plugin", pluginstatus: "Checking a plugin", plugininstall: "Installing a plugin",
  enterworktree: "Preparing a work folder", exitworktree: "Tidying up the work folder",
};
/** Every phrase a step can be, `{}` for its detail: each has its key and its Japanese in the kit (`moss.kit.step.*`; `apps/desktop/test/said-words.test.ts` holds them to it). */
export const STEP_PHRASES: readonly string[] = [...new Set([...Object.values(STATUS_WORDS), ...Object.values(OWN)])];

/** The outside agents by their own names: an agent named in a call is said by this list, and no other word of the call. */
const AGENTS: Readonly<Record<string, string>> = {
  antigravity: "Antigravity", "claude-code": "Claude Code", codex: "Codex", copilot: "Copilot", cursor: "Cursor", deepseek: "DeepSeek", devin: "Devin",
  "devin-cloud": "Devin", gemini: "Gemini", grok: "Grok", kimi: "Kimi", moss: "MOSS Code", "moss-code": "MOSS Code", opencode: "OpenCode", qwen: "Qwen",
};
const AGENT_CALLS: readonly string[] = ["agent", "agentmodels"];

const fill = (words: string, detail: string | undefined, bare: string): string => (detail === undefined ? bare : words.replace("{}", detail));

/** One line of plain text, at most `max` UTF-16 units and never half a character at its end: control, bidirectional and zero-width characters dropped. */
export function oneLine(text: string, max: number): string {
  // eslint-disable-next-line no-control-regex
  return cutText(text.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g, " ").replace(/\s+/g, " ").trim(), max);
}

/** A tool's last name segment (`mcp__moss_browser__Open` → `Open`), lower case, with `_` and `-` taken out. */
function leaf(wire: string): string {
  const parts = wire.split("__");
  return (parts[parts.length - 1] ?? wire).replace(/[_\-\s]/g, "").toLowerCase();
}

/** The tool's server segment (`mcp__moss_browser__Open` → `mossbrowser`), or "" for a built-in tool. */
function server(wire: string): string {
  const parts = wire.split("__");
  return parts[0] === "mcp" && parts.length >= 3 ? (parts[1] ?? "").replace(/[_\-\s]/g, "").toLowerCase() : "";
}

export interface StatusInput {
  state: ActivityState;
  /** The tool's wire name while `working`. */
  tool?: string;
  /** A file's base name or a site's host (from `safeDetail`), nothing else. */
  detail?: string;
  /** A plugin tool's own display title. */
  title?: string;
}

/** What the bot is doing, in a phrase, or undefined when no turn is running (idle, listening, asking, stuck, done, asleep). */
export function statusPhrase(i: StatusInput): string | undefined {
  if (i.state === "thinking") return STATUS_WORDS.thinking;
  if (i.state !== "working") return undefined;
  const wire = i.tool;
  if (wire === undefined || wire === "") return STATUS_WORDS.working;
  const t = leaf(wire);
  const s = server(wire);
  const d = i.detail;
  if (["websearch", "search", "searchweb", "websearchtool"].includes(t)) return STATUS_WORDS.search;
  if (["webfetch", "fetch", "readpage", "fetchpage", "fetchurl"].includes(t)) return fill(STATUS_WORDS.fetch, d, STATUS_WORDS.fetchBare);
  if (["bash", "shell", "run", "runcommand", "exec", "powershell", "terminal"].includes(t)) return STATUS_WORDS.shell;
  const own = s === "" || s === "moss" || s === "builtin" || s === "core" || s === "mosscore";
  if (own) {
    if (t === "agentmodels") return fill(STATUS_WORDS.agentModels, d, STATUS_WORDS.agentModelsBare);
    if (t === "agent") return fill(STATUS_WORDS.agentStart, d, STATUS_WORDS.agentStartBare);
    if (Object.hasOwn(OWN, t)) return OWN[t];
    if (["read", "readfile", "view", "cat", "notebookread"].includes(t)) return fill(STATUS_WORDS.read, d, STATUS_WORDS.readBare);
    if (["write", "writefile", "create", "createfile"].includes(t)) return fill(STATUS_WORDS.write, d, STATUS_WORDS.writeBare);
    if (["edit", "multiedit", "notebookedit", "applypatch", "patch", "strreplace"].includes(t)) return fill(STATUS_WORDS.edit, d, STATUS_WORDS.editBare);
  }
  if (/createbot|makebot|newbot|spawnbot/.test(t)) return STATUS_WORDS.bot;
  if (/routine/.test(t)) return STATUS_WORDS.routine;
  if (/memory/.test(t)) return STATUS_WORDS.memory;
  if (/browser/.test(s) || (s === "moss" && t === "browser")) return STATUS_WORDS.browser;
  if (/opensky|computeruse|computer/.test(s) || t === "computer" || t === "computerv2") return STATUS_WORDS.computer;
  if (!own) {
    const name = i.title !== undefined && oneLine(i.title, 40) !== "" ? oneLine(i.title, 40) : oneLine((wire.split("__").at(-1) ?? "").replace(/[_\-]+/g, " "), 40);
    return name === "" ? STATUS_WORDS.working : STATUS_WORDS.plugin.replace("{}", name);
  }
  return STATUS_WORDS.working;
}

/** The only detail a tool call may give: a file's base name (read, write, edit), a site's host (fetch) or a known outside
 *  agent's name (`AGENTS`), from the call's own JSON input. Everything else, and anything that doesn't parse, gives nothing. */
export function safeDetail(wire: string, argsJson: string): string | undefined {
  if (argsJson.length > 200_000) return undefined;
  const t = leaf(wire);
  const file = ["read", "readfile", "view", "cat", "notebookread", "write", "writefile", "create", "createfile", "edit", "multiedit", "notebookedit", "strreplace"].includes(t);
  const web = ["webfetch", "fetch", "readpage", "fetchpage", "fetchurl"].includes(t);
  const agent = AGENT_CALLS.includes(t);
  if (!file && !web && !agent) return undefined;
  let args: unknown;
  try { args = JSON.parse(argsJson); } catch { return undefined; }
  if (typeof args !== "object" || args === null) return undefined;
  const a = args as Record<string, unknown>;
  if (file) {
    const p = [a.file_path, a.path, a.filePath, a.notebook_path, a.filename].find((v) => typeof v === "string" && v !== "");
    if (typeof p !== "string") return undefined;
    const base = oneLine(p.split(/[\\/]/).filter((x) => x !== "").at(-1) ?? "", 60);
    return base === "" ? undefined : base;
  }
  if (agent) {
    // `worker` is "<agent>" or "<agent>/<model>"; only the agent's own name, and only one this list has.
    const named = [a.worker, a.agent, a.backend].find((v) => typeof v === "string" && v !== "");
    const id = typeof named === "string" ? named.split("/")[0]! : "";
    return Object.hasOwn(AGENTS, id) ? AGENTS[id] : undefined;
  }
  const u = a.url;
  if (typeof u !== "string") return undefined;
  try {
    const host = new URL(u).hostname.replace(/^www\./, "");
    return /^[A-Za-z0-9.\-]+$/.test(host) && host !== "" ? host.slice(0, 60) : undefined;
  } catch { return undefined; }
}

/** Words that say nothing of what is being done, beside the verb a title opens with. */
const EMPTY_WORDS: ReadonlySet<string> = new Set(("a an the this that these those it its them they him her he she me my you your we us our i user person their his and or but then so if as at in into on onto of for from to "
  + "with about up out over by well too also again more further next now first quickly briefly carefully just still really some any all something anything everything thing things stuff what which who how why where when "
  + "do does doing done be is are was were will would should could can may might must need needs needed want wants have has had get got go going make sure let see look looking try trying "
  + "request question message answer response reply task problem situation matter issue step steps way approach best options details context").split(" "));

/** The longest step a client is given (UTF-16 units): it is written out letter by letter, so a long one would lag. */
export const STEP_MAX = 60;

/** A reasoning title as a step, or undefined when it can't be one, so that the tool's words or "Thinking" stand instead:
 *  * it carries a path, code or an address (a slash, a backslash, a backquote, `@`, or `=`, `<`, `>`, `{`, `}`, `$`, `|`, `;`,
 *    `--`, or a number with three dots): a file's name alone may stand in it, as in a tool's words;
 *  * it says nothing: fewer than two words ("Asking"), or nothing beside its first word but words like "into that as well"
 *    (`EMPTY_WORDS`). A title without spaces (Chinese, Japanese) needs four characters. */
export function stepOfTitle(title: string): string | undefined {
  const line = oneLine(title, 400).replace(/[.\u2026:]+$/, "").trim();
  if (/[/\\`@=<>{}$|;]|--|\d+\.\d+\.\d+\.\d+/.test(line)) return undefined;
  if (/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(line)) return line.length < 4 ? undefined : clip(line);
  const words = line.toLowerCase().split(" ").map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")).filter((w) => w !== "");
  if (words.length < 2 || words.slice(1).every((w) => EMPTY_WORDS.has(w.replace(/'(s|re|ll|ve|d)$/, "")))) return undefined;
  return clip(line);
}

/** Cut after the last whole word that fits (never "…"). */
function clip(line: string): string {
  if (line.length <= STEP_MAX) return line;
  const at = line.lastIndexOf(" ", STEP_MAX);
  return line.slice(0, at > STEP_MAX / 2 ? at : STEP_MAX).replace(/[\ud800-\udbff]$/, "").trimEnd();
}

/** What a web search looks for, from its call; none when the call doesn't say, or says an address. */
function searchedFor(tool: string, argsJson: string | undefined): string | undefined {
  if (argsJson === undefined || argsJson.length > 200_000 || statusPhrase({ state: "working", tool }) !== STATUS_WORDS.search) return undefined;
  let a: unknown;
  try { a = JSON.parse(argsJson); } catch { return undefined; }
  if (typeof a !== "object" || a === null) return undefined;
  const { query, q, search_query } = a as Record<string, unknown>;
  const words = [query, q, search_query].find((v) => typeof v === "string" && v.trim() !== "");
  const line = typeof words === "string" ? oneLine(words, 400) : "";
  return line === "" || /:\/\/|\\/.test(line) ? undefined : line;
}

/** A running tool as a step: its words, with the one detail its call may give (`safeDetail`), or what a search looks for. */
export function stepOfTool(tool: string, argsJson?: string, title?: string): string {
  const wanted = searchedFor(tool, argsJson);
  if (wanted !== undefined) return clip(STATUS_WORDS.searchFor.replace("{}", () => wanted));
  const detail = argsJson === undefined ? undefined : safeDetail(tool, argsJson);
  return clip(statusPhrase({ state: "working", tool, ...(detail !== undefined ? { detail } : {}), ...(title !== undefined ? { title } : {}) }) ?? STATUS_WORDS.working);
}
