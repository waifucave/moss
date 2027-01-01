// The tools an agent definition is held to: its file's `tools` (only these) and `disallowedTools` (all but these), in Claude Code's words, which
// are the runtime's own names too (code.claude.com/docs/en/sub-agents, /tools-reference, read 2026-12-25). A list only narrows: the session's
// level, its cards and its read rules stand above it.
//
// A name with a pattern (`Bash(git *)`) names a part of a tool. In `disallowedTools` it takes the whole tool, as it does there; in `tools` it
// gives nothing, since the part can't be kept to. What only MOSS has and what does one of those tools' work under another name (`exec`, a
// terminal, a tool of another environment) is never a held agent's.
import { ContractError } from "../contracts/common";

export interface HeldTools { only?: string[]; not?: string[] }

const LIST_MAX = 200;
const NOTHING: HeldTools = { only: [] };

/** One list as its file has it: words with commas between them, or a YAML list. Undefined when it says nothing; `null` when it can't be read. */
function listOf(v: unknown): string[] | undefined | null {
  if (v === undefined || v === null || v === "") return undefined;
  const all = typeof v === "string" ? [v.replace(/^\s*\[([\s\S]*)\]\s*$/, "$1")] : Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : undefined;
  if (all === undefined) return null;
  const names = all.flatMap((x) => x.split(/,(?![^(]*\))/)).map((x) => x.trim().replace(/^(["'])(.*)\1$/, "$2")).filter((x) => x !== "");
  return names.length > LIST_MAX || names.some((n) => n.length > 200) ? null : [...new Set(names)];
}

/** What these fields hold an agent to; undefined for nothing. Lists that can't be read hold it to no tool at all. */
export function heldBy(fields: Record<string, unknown>): HeldTools | undefined {
  const only = listOf(fields["tools"]), not = listOf(fields["disallowedTools"]);
  if (only === null || not === null) return NOTHING;
  const held = { ...(only === undefined || only.includes("*") ? {} : { only }), ...(not === undefined || not.length === 0 ? {} : { not }) };
  return Object.keys(held).length === 0 ? undefined : held;
}

/** The same of a definition's whole file. */
export function heldIn(md: string): HeldTools | undefined {
  const head = /^\ufeff?---[ \t]*\r?\n([\s\S]*?)\r?\n---/.exec(md)?.[1];
  if (head === undefined || !/tools/i.test(head)) return undefined;
  try {
    const v: unknown = Bun.YAML.parse(head);
    if (v !== null && typeof v === "object" && !Array.isArray(v)) return heldBy(v as Record<string, unknown>);
  } catch { /* read by its lines below */ }
  return /^\s*["']?(?:tools|disallowedTools)["']?\s*:/m.test(head) ? NOTHING : undefined;
}

/** Its lists as lines of a definition's file. */
export const heldLines = (held: HeldTools): string => `${held.only === undefined ? "" : `tools: ${JSON.stringify(held.only)}\n`}${held.not === undefined ? "" : `disallowedTools: ${JSON.stringify(held.not)}\n`}`;

/** A definition's file as Claude Code gets it: it keeps to the list itself, and is told of the tools on the session's bridge `server` that a denied
 *  one stands for. (A list of those it may use says so by itself.) */
export function forClaudeCode(md: string, server: string): string {
  const held = heldIn(md), m = /^\ufeff?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(md);
  if (held?.not === undefined || m === null) return md;
  const fields = Bun.YAML.parse(m[1]!) as Record<string, unknown>;
  const also = [...NEVER_HELD, ...new Set(Object.values(ALSO).flat())].filter((n) => !mayHave(held, n)).map((n) => `mcp__${server}__${n}`);
  return `---\n${Object.entries({ ...fields, disallowedTools: [...held.not, ...also] }).map(([k, v]) => `${k}: ${JSON.stringify(v)}\n`).join("")}---\n${md.slice(m[0].length)}`;
}

/** Its list as a record has it, or what a broken one comes to: no tool. */
export function heldKept(v: unknown): HeldTools | undefined {
  if (v === undefined) return undefined;
  const o = (v ?? {}) as { only?: unknown; not?: unknown };
  return heldBy({ tools: o.only, disallowedTools: o.not }) ?? NOTHING;
}

/** Names that have another here. */
const SAME: Record<string, readonly string[]> = { Task: ["Agent"], TodoWrite: ["TaskCreate", "TaskUpdate", "TaskList", "TaskGet"], Skill: ["Glossary"], ToolSearch: ["Glossary"], WebFetch: ["web__WebFetch", "moss__WebFetch"], WebSearch: ["web__WebSearch", "moss__WebSearch"] };
/** What goes with one that is denied: another shell and a monitor run commands too, an attached session's tools on the bridge and a chat's
 *  `delete_file` do the same work. */
const ALSO: Record<string, readonly string[]> = { Bash: ["PowerShell", "Monitor", "exec_command", "write_stdin", "delete_file"], Edit: ["apply_patch", "delete_file"], Write: ["apply_patch", "delete_file"] };
/** MOSS's own tools that do the work of others: never a held agent's. */
export const NEVER_HELD: readonly string[] = ["exec", "run_tool", "transfer_files", "Terminal", "Panel", "Sessions", "Workspace", "Settings", "CreateRoutine", "EditRoutine", "ListRoutines", "DeleteRoutine"];
/** What a session says and finds things with: a held one keeps these unless its list takes them away by name. (A session that plans ends its plan
 *  with ExitPlanMode: it puts the plan to the person, who starts it, and gives the session no tool.) */
const SPEECH: ReadonlySet<string> = new Set(["AskUserQuestion", "ExitPlanMode", "SendMessage", "ListSessions", "Glossary", "NotifyPerson", "WrapUp"]);
/** The runtime's tools MOSS's coding agent has, on one system or another. */
const HERE: ReadonlySet<string> = new Set(["Bash", "PowerShell", "Read", "Write", "Edit", "Glob", "Grep", "NotebookEdit", "Monitor", "Agent", "TaskCreate", "TaskUpdate", "TaskList", "TaskGet", "TaskOutput", "TaskStop", "Workflow", "EnterPlanMode", ...SPEECH, ...Object.keys(SAME)]);
/** The other tools Claude Code documents: nothing here does their work. */
const NOT_HERE: ReadonlySet<string> = new Set(["Artifact", "CodeHost", "CronCreate", "CronDelete", "CronList", "EndConversation", "EnterWorktree", "ExitWorktree", "ListAgents", "ListConnectors", "ListMcpResourcesTool", "ListPlugins", "ListSkills", "LSP", "McpEvents", "MultiEdit", "PushNotification", "ReadMcpResourceTool", "ReadNotifications", "RemoteTrigger", "REPL", "ReportFindings", "ScheduleWakeup", "SearchMcpRegistry", "SearchPlugins", "SearchSkills", "SendFeedback", "SendUserFile", "ShareOnboardingGuide", "SubagentHandback", "SuggestConnectors", "SuggestPluginInstall", "SuggestSkills", "WaitForMcpServers"]);

const bareOf = (entry: string): string => entry.replace(/\(.*\)$/s, "").trim();
/** What MOSS has for an entry of a list: a tool, nothing, or it can't tell. */
export function knownTool(entry: string): "here" | "not-here" | "unknown" {
  const bare = bareOf(entry);
  return HERE.has(bare) || bare.startsWith("mcp__") ? "here" : NOT_HERE.has(bare) ? "not-here" : "unknown";
}
/** Whether it names only a part of a tool. */
export const inPart = (entry: string): boolean => bareOf(entry) !== entry.trim();

/** A connector's name may be spelled anew when it is added here ("My Server", `my-server`), and a second one of a name gets a number. */
const plain = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, "");
/** Whether an entry of a list names the tool `name`, as MOSS has it: the runtime's name, or a connector's on the session's bridge (`github__search`). */
function names(entry: string, name: string, denies: boolean): boolean {
  if (inPart(entry) && !denies) return false;
  const bare = bareOf(entry);
  if (bare === name || SAME[bare]?.includes(name) === true) return true;
  if (denies && ALSO[bare]?.includes(name) === true) return true;
  if (!bare.startsWith("mcp__") || !name.includes("__")) return false;
  const at = bare.slice("mcp__".length), all = at.endsWith("*");
  if (at === "*") return denies;
  const [server, tool] = [name.slice(0, name.indexOf("__")), name.slice(name.indexOf("__") + 2)];
  if (denies) return (all || !at.includes("__")) ? plain(name).startsWith(plain(at)) : plain(name) === plain(at) || (plain(server).startsWith(plain(at.slice(0, at.indexOf("__")))) && at.endsWith(`__${tool}`));
  const cut = at.lastIndexOf("__");
  return all ? plain(server) === plain(at) : cut > 0 && plain(server) === plain(at.slice(0, cut)) && plain(tool) === plain(at.slice(cut + 2));
}

/** Whether an agent held to `held` may have the tool `name`. `session`: it is a whole session, which also speaks for itself. */
export function mayHave(held: HeldTools | undefined, name: string, session = false): boolean {
  if (held === undefined) return true;
  if (NEVER_HELD.includes(name) || held.not?.some((e) => names(e, name, true)) === true) return false;
  return held.only === undefined || (session && SPEECH.has(name)) || held.only.some((e) => names(e, name, false));
}

/** A tool of the session's bridge: the name it has there, and its connector's whole one where that was too long. */
export interface BridgeName { name: string; full?: string }

/** What the runtime is told of a helper held so. `own`: the runtime's tools and those served under their plain names; `bridge`: those on the
 *  session's bridge `server`. Undefined when none of its tools is here. */
export function heldForRuntime(held: HeldTools, o: { own: readonly string[]; server?: string; bridge: readonly BridgeName[] }): { tools?: string[]; disallowedTools?: string[] } | undefined {
  const on = (name: string) => (o.server === undefined ? [] : [`mcp__${o.server}__${name}`]);
  const all = [...o.own.map((name) => ({ said: name, as: [name] })), ...o.bridge.map((t) => ({ said: t.full ?? t.name, as: on(t.name) }))];
  const has = all.filter((t) => mayHave(held, t.said)).flatMap((t) => t.as);
  if (has.length === 0) return undefined;
  return { ...(held.only === undefined ? {} : { tools: has }), disallowedTools: [...new Set([...NEVER_HELD, ...NEVER_HELD.flatMap(on), ...all.filter((t) => !mayHave(held, t.said)).flatMap((t) => t.as)])] };
}

/** Its list in words, for the bot that would start it. */
export const heldWords = (held: HeldTools): string => [
  ...(held.only === undefined ? [] : [held.only.length === 0 ? "no tools" : `only ${held.only.join(", ")}`]), ...(held.not === undefined ? [] : [`never ${held.not.join(", ")}`]),
].join(", ");

/** The one agent that keeps a whole session to a list. */
const KEEPS = "moss-code";
/** Throws why a session can't be started from a definition with a list. */
export function checkHeldStart(held: HeldTools | undefined, o: { backend: string; elsewhere?: string }): void {
  if (held === undefined) return;
  if (o.elsewhere !== undefined) throw new ContractError("refused", `This agent is held to some tools, which only a session on this environment keeps to yet, not one on ${o.elsewhere}.`);
  if (o.backend !== KEEPS) throw new ContractError("refused", `This agent is held to some tools, which ${o.backend} doesn't keep to. Start it with MOSS Code's own agent (${KEEPS}).`);
  if (held.only?.length === 0) throw new ContractError("refused", "This agent's list of tools is empty or can't be read, so it could do nothing.");
}
