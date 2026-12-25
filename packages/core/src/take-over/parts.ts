// The commands and agents a person made for Claude Code and Codex, as MOSS has them: a command becomes a skill, an agent an agent definition. Both
// are written afresh from their words, and an agent with the list of tools it is held to, which MOSS's own agent keeps it to. What gives one more than
// others have there (tools it may use unasked, a mode, a server of its own) is left out. What holds one back there and can't here is why it is not
// taken over, and that is said.
// (Read 2026-12-24: code.claude.com/docs/en/skills, /sub-agents; learn.chatgpt.com/docs/custom-prompts, /docs/agent-configuration/subagents; 2026-12-25: opencode.ai/docs/agents, /commands, /permissions, /migrate-v1.)
import { cleanName } from "@waifucave/moss-plugin-sdk";
import { heldBy, heldLines, inPart, knownTool, type HeldTools } from "../agents/held-tools";
import { tomlOf } from "./formats";

/** Its words as a file of MOSS's, or why it stays. */
export type Part = { name: string; description?: string; /** What is said of its list of tools. */ held?: string; text: string } | { name: string; why: string };

const WHY = {
  unread: "MOSS can't read how it is written.",
  manual: "Only you can start it there. Here an agent could too.",
  tools: "It is held to some tools there. Here it wouldn't be.",
  kept: "It is kept from a tool there that MOSS doesn't know. Here it might have it.",
  connector: "It is kept from a connector there. Here it might have it.",
  filled: "Its words are filled in from elsewhere there.",
  none: "None of the tools it is held to is one MOSS has.",
  asks: "It has to ask before some things there. Here it might not.",
  part: "It may use some tools there only in part. Here it couldn't be kept to that.",
  off: "It is turned off there.",
  twice: "It is described in more than one place there.",
  own: "It changes one of OpenCode's own agents.",
  mode: "It works in a mode of its own there. Here it wouldn't.",
  hooks: "It has hooks of its own, which don't run here.",
  runs: "It runs commands before it is read, which a skill here doesn't.",
  limits: "It has settings of its own there that may hold it back. Here they wouldn't.",
};

/** A Markdown file's fields and its text; no fields when it has none, undefined when they can't be read. */
function fieldsOf(md: string): { fields: Record<string, unknown>; text: string } | undefined {
  const m = /^\ufeff?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(md);
  if (m === null) return { fields: {}, text: md.replace(/^\ufeff/, "") };
  try {
    const v: unknown = Bun.YAML.parse(m[1]!);
    if (v !== null && (typeof v !== "object" || Array.isArray(v))) return undefined;
    return { fields: (v ?? {}) as Record<string, unknown>, text: md.slice(m[0].length) };
  } catch { return undefined; }
}
const word = (v: unknown): string | undefined => (typeof v === "string" && v.trim() !== "" ? v.trim().replace(/\s+/g, " ") : undefined);
const set = (v: unknown): boolean => v !== undefined && v !== null && v !== false && v !== "";
const fileOf = (name: string, description: string, text: string, held?: HeldTools): string => `---\nname: ${JSON.stringify(name)}\ndescription: ${JSON.stringify(description.slice(0, 1000))}\n${held === undefined ? "" : heldLines(held)}---\n${text}`;

/** An agent's list as it goes along, with what is said of it; or why the agent stays. A tool MOSS has nothing for, or that it may use only in part,
 *  leaves the list of those it may use: that only narrows. One it is kept from has to be known here. */
function listsOf(held: HeldTools | undefined): { held?: HeldTools; said?: string } | { why: string } {
  if (held === undefined) return {};
  if (held.not?.some((e) => knownTool(e) === "unknown") === true) return { why: WHY.kept };
  // (The connector has another name here, which only MOSS's own agent would match.)
  if (held.not?.some((e) => e.startsWith("mcp__")) === true) return { why: WHY.connector };
  const only = held.only?.filter((e) => knownTool(e) === "here" && !inPart(e)), gone = held.only?.filter((e) => !only!.includes(e)) ?? [];
  if (only?.length === 0) return { why: WHY.none };
  const kept = { ...(only === undefined ? {} : { only }), ...(held.not === undefined ? {} : { not: held.not }) };
  return { held: kept, said: [
    ...(only === undefined ? [] : [`Its tools: ${only.join(", ")}.`]), ...(held.not === undefined ? [] : [`Never ${held.not.join(", ")}.`]),
    ...(gone.length === 0 ? [] : [`Without ${gone.join(", ")}, which MOSS can't give it.`]),
  ].join(" ") };
}
/** An agent of MOSS's from its words and its list. */
function agentOf(name: string, description: string, text: string, held: HeldTools | undefined): Part {
  const lists = listsOf(held);
  return "why" in lists ? { name, why: lists.why } : { name, description, ...(lists.said === undefined ? {} : { held: lists.said }), text: fileOf(name, description, text, lists.held) };
}

/** What holds a skill or a command back there and not here. */
function heldBack(f: Record<string, unknown>): string | undefined {
  return f["disable-model-invocation"] === true ? WHY.manual : set(f["disallowed-tools"]) ? WHY.tools : set(f["hooks"]) ? WHY.hooks : undefined;
}
/** The same of a skill's SKILL.md. (One whose fields can't be read says nothing of it: it is taken as before.) */
export const skillHeldBack = (md: string): string | undefined => { const f = fieldsOf(md); return f === undefined ? undefined : heldBack(f.fields); };

/** A command's file. `path`: its name with the folders it lies in. */
export function commandPart(md: string, path: string): Part {
  const said = path.replace(/\.md$/i, "").split(/[\\/]/).join(":"), name = `/${said}`;
  const f = fieldsOf(md);
  if (f === undefined || f.text.trim() === "") return { name, why: WHY.unread };
  const why = heldBack(f.fields) ?? (/(?:^|\s)!`[^`]+`|^```!/m.test(f.text) ? WHY.runs : undefined);
  if (why !== undefined) return { name, why };
  const its = word(f.fields["description"]), description = its ?? word(f.text.split(/\r?\n/).find((l) => l.trim() !== ""))!;
  const filled = /\$(?:ARGUMENTS|\d|[A-Z][A-Z0-9_]*\b|\{[A-Za-z])/.test(f.text) ? "(Words with a $ in this text, such as $ARGUMENTS or $1, stand for what the person says it is about.)\n\n" : "";
  return { name, ...(its === undefined ? {} : { description: its }), text: fileOf(cleanName(said, 60) || "command", description, filled + f.text) };
}

/** An agent's file of Claude Code. */
export function claudeAgent(md: string, path: string): Part {
  const f = fieldsOf(md), name = word(f?.fields["name"]) ?? path.replace(/\.md$/i, "").split(/[\\/]/).at(-1)!;
  const description = word(f?.fields["description"]);
  if (f === undefined || description === undefined || f.text.trim() === "") return { name, why: WHY.unread };
  const mode = f.fields["permissionMode"];
  const why = set(f.fields["hooks"]) ? WHY.hooks
    : set(mode) && !["acceptEdits", "auto", "bypassPermissions"].includes(String(mode)) ? WHY.mode : undefined;
  return why !== undefined ? { name, why } : agentOf(name, description, f.text, heldBy(f.fields));
}

/** The fields of an agent of Codex that hold nothing back: its words, its model, and what it has besides others. */
const FREE: ReadonlySet<string> = new Set(["name", "description", "developer_instructions", "nickname_candidates", "model", "model_reasoning_effort", "model_reasoning_summary", "model_verbosity", "mcp_servers"]);
/** An agent's file of Codex. */
export function codexAgent(toml: string, path: string): Part {
  const f = tomlOf(toml), name = word(f?.["name"]) ?? path.replace(/\.toml$/i, "");
  const description = word(f?.["description"]), text = f?.["developer_instructions"];
  if (f === undefined || description === undefined || typeof text !== "string" || text.trim() === "") return { name, why: WHY.unread };
  return Object.keys(f).some((k) => !FREE.has(k)) ? { name, why: WHY.limits } : { name, description, text: fileOf(name, description, text) };
}

// ---- OpenCode ---------------------------------------------------------------------------------------------------------------

/** A command or an agent as OpenCode has it, in a file or among its settings. */
export interface Described { id: string; fields: Record<string, unknown>; text: string; /** Its words name a file or a variable. */ filled?: true }

/** One of its files; undefined when it can't be read. `path`: its name with the folders it lies in. */
export function openCodeFile(md: string, path: string): Described | undefined {
  const f = fieldsOf(md);
  return f === undefined ? undefined : { id: word(f.fields["name"]) ?? path.replace(/\.md$/i, "").split(/[\\/]/).join("/"), fields: f.fields, text: f.text };
}
/** Those among its settings: `commands` or `agents`, and version 1's singular ones. `text`: the field that has the words. */
export function openCodeEntries(settings: Record<string, unknown>, keys: readonly string[], text: readonly string[]): Described[] {
  return keys.flatMap((key) => Object.entries((settings[key] ?? {}) as Record<string, unknown>)).flatMap(([id, v]) => {
    if (v === null || typeof v !== "object" || Array.isArray(v)) return [];
    const fields = v as Record<string, unknown>, words = text.map((k) => fields[k]).find((x) => x !== undefined);
    return [{ id, fields: Object.fromEntries(Object.entries(fields).filter(([k]) => !text.includes(k))), text: typeof words === "string" ? words : "", ...(typeof words === "string" && /\{(?:file|env):/.test(words) ? { filled: true as const } : {}) }];
  });
}

/** Its own agents that hold nothing back. */
const FULL: ReadonlySet<unknown> = new Set([undefined, null, "", "build", "general"]);
export function openCodeCommand(d: Described): Part {
  const name = `/${d.id}`;
  if (d.filled === true) return { name, why: WHY.filled };
  if (d.text.trim() === "") return { name, why: WHY.unread };
  if (!FULL.has(d.fields["agent"])) return { name, why: WHY.mode };
  const made = commandPart(`---\n${JSON.stringify({ description: word(d.fields["description"]) ?? "" })}\n---\n${d.text}`, d.id);
  return { ...made, name };
}

/** What each of its actions is here. `[]`: MOSS has nothing of the kind. */
const ACTIONS: Record<string, readonly string[]> = {
  read: ["Read"], edit: ["Edit", "Write", "NotebookEdit"], glob: ["Glob"], grep: ["Grep"], shell: ["Bash", "PowerShell", "Monitor"], subagent: ["Agent"], skill: ["Skill"], webfetch: ["WebFetch"], websearch: ["WebSearch"],
  question: ["AskUserQuestion"], generate_image: [], execute: [], lsp: [], doom_loop: [], todowrite: ["TodoWrite"], todoread: [],
};
const ACTION_WAS: Record<string, string> = { bash: "shell", task: "subagent", write: "edit", patch: "edit" };
interface Rule { action: string; resource: string; effect: string }

/** Its rules in order, whichever version wrote them; undefined when they can't be read. */
function rulesOf(f: Record<string, unknown>): Rule[] | undefined {
  const out: Rule[] = [], was = (a: string) => (Object.hasOwn(ACTION_WAS, a) ? ACTION_WAS[a]! : a);
  const { tools, permission: one, permissions: list } = f;
  if (set(tools)) {
    if (typeof tools !== "object" || Array.isArray(tools)) return undefined;
    for (const [tool, on] of Object.entries(tools as object)) { if (typeof on !== "boolean") return undefined; out.push({ action: was(tool), resource: "*", effect: on ? "allow" : "deny" }); }
  }
  if (typeof one === "string") out.push({ action: "*", resource: "*", effect: one });
  else if (set(one)) {
    if (typeof one !== "object" || Array.isArray(one)) return undefined;
    for (const [action, v] of Object.entries(one as object)) {
      if (typeof v === "string") out.push({ action: was(action), resource: "*", effect: v });
      else if (v !== null && typeof v === "object") for (const [resource, effect] of Object.entries(v as object)) out.push({ action: was(action), resource, effect: String(effect) });
      else return undefined;
    }
  }
  if (set(list)) {
    if (!Array.isArray(list)) return undefined;
    for (const r of list as Partial<Rule>[]) { if (typeof r?.action !== "string" || typeof r.resource !== "string" || typeof r.effect !== "string") return undefined; out.push(r as Rule); }
  }
  return out;
}

/** The list its rules come to: the last one that fits wins there. Only whole tools can be held here, so a rule for a part of one either narrows
 *  by its going altogether (some of it allowed, the rest not) or keeps the agent there. `all`: those for every agent, which come first there. Only
 *  what they deny or allow whole counts: the page says of each of the others that it doesn't hold here. */
function heldOf(all: readonly Rule[], rules: readonly Rule[]): HeldTools | { why: string } | undefined {
  const may = new Map(Object.keys(ACTIONS).map((a) => [a, true]));
  let closed = false;
  const first = all.filter((r) => r.resource === "*" && (r.effect === "deny" || r.effect === "allow") && (r.action === "*" || may.has(r.action)));
  for (const { action, resource, effect } of [...first, ...rules]) {
    if (!["allow", "deny", "ask"].includes(effect)) return { why: WHY.unread };
    const whole = resource === "*", named = action === "*" ? [...may.keys()] : may.has(action) ? [action] : undefined;
    if (effect === "allow") { if (whole) { for (const a of named ?? []) may.set(a, true); if (action === "*") closed = false; } continue; }
    // (What is closed already can't be closed further.)
    if (named === undefined ? closed : named.every((a) => may.get(a) === false)) continue;
    if (effect === "ask") return { why: WHY.asks };
    if (!whole) return { why: WHY.part };
    if (named === undefined) return { why: WHY.kept };
    for (const a of named) may.set(a, false);
    if (action === "*") closed = true;
  }
  const of = (on: boolean) => [...may].filter(([, m]) => m === on).flatMap(([a]) => ACTIONS[a]!);
  return closed ? { only: of(true) } : of(false).length === 0 ? undefined : { not: of(false) };
}

const OWN: ReadonlySet<string> = new Set(["build", "plan", "general", "explore", "compaction", "title", "summary"]);
const FREE_THERE: ReadonlySet<string> = new Set(["name", "description", "mode", "model", "variant", "color", "request", "temperature", "top_p", "options", "hidden", "disabled", "disable", "tools", "permission", "permissions"]);
/** `settings`: its settings files, whose own rules stand before every agent's. */
export function openCodeAgent(d: Described, settings: readonly Record<string, unknown>[] = []): Part {
  const name = d.id.split("/").join("-"), f = d.fields;
  if (f["disabled"] === true || f["disable"] === true) return { name, why: WHY.off };
  if (OWN.has(d.id)) return { name, why: WHY.own };
  if (d.filled === true) return { name, why: WHY.filled };
  if (d.text.trim() === "") return { name, why: WHY.unread };
  if (f["hidden"] === true) return { name, why: WHY.manual };
  if (Object.keys(f).some((k) => !FREE_THERE.has(k))) return { name, why: WHY.limits };
  const rules = rulesOf(f), held = rules === undefined ? { why: WHY.unread } : heldOf(settings.flatMap((s) => rulesOf(s) ?? []), rules);
  if (held !== undefined && "why" in held) return { name, why: held.why };
  return agentOf(name, word(f["description"]) ?? word(d.text.split(/\r?\n/).find((l) => l.trim() !== ""))!, d.text, held);
}
/** One name in two places is put together there, in an order MOSS doesn't follow: such a one stays. */
export function once<T extends Described>(all: readonly T[], read: (d: T) => Part): Part[] {
  const count = new Map<string, number>();
  for (const d of all) count.set(d.id, (count.get(d.id) ?? 0) + 1);
  return all.filter((d, i) => all.findIndex((x) => x.id === d.id) === i).map((d) => { const p = read(d); return count.get(d.id)! > 1 ? { name: p.name, why: WHY.twice } : p; });
}
