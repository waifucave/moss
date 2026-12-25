// The commands and agents a person made for Claude Code and Codex, as MOSS has them: a command becomes a skill, an agent an agent definition. Both
// are written afresh from their words alone. What gives one more than others have there (tools it may use unasked, a mode, a server of its own) is left
// out. What holds one back there isn't held here, so such a one is not taken over, and why is said.
// (Read 2026-12-24: code.claude.com/docs/en/skills, /sub-agents; learn.chatgpt.com/docs/custom-prompts, /docs/agent-configuration/subagents.)
import { cleanName } from "@waifucave/moss-plugin-sdk";
import { tomlOf } from "./formats";

/** Its words as a file of MOSS's, or why it stays. */
export type Part = { name: string; description?: string; text: string } | { name: string; why: string };

const WHY = {
  unread: "MOSS can't read how it is written.",
  manual: "Only you can start it there. Here an agent could too.",
  tools: "It is held to some tools there. Here it wouldn't be.",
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
const fileOf = (name: string, description: string, text: string): string => `---\nname: ${JSON.stringify(name)}\ndescription: ${JSON.stringify(description.slice(0, 1000))}\n---\n${text}`;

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
  const mode = f.fields["permissionMode"], tools = f.fields["tools"];
  const why = (set(tools) && tools !== "*") || set(f.fields["disallowedTools"]) ? WHY.tools : set(f.fields["hooks"]) ? WHY.hooks
    : set(mode) && !["acceptEdits", "auto", "bypassPermissions"].includes(String(mode)) ? WHY.mode : undefined;
  return why !== undefined ? { name, why } : { name, description, text: fileOf(name, description, f.text) };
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
