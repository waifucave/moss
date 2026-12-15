// What a coding harness (Claude Code, Codex, Grok, OpenCode and the rest of the agents registry) is told about an attached
// session, written ONCE here, and the door each harness takes it through.
//
// The point: while the session is attached to another of the person's computers, the harness must run commands and make file
// edits with MOSS's own tools (the group the bridge serves), which act on the attached computer, and not with its built-in
// shell, patch and image tools, which always act on this computer. Nothing of the harness's is hidden, disabled or
// rerouted: it is told, and the one guard (`ownCallNote`) shows plainly when it used its own tool anyway.
//
// THE DOORS (what each harness reads, from its quirks file `systemPromptChannel` and what MOSS builds for it):
//
// | Door                                   | Harnesses                                                                                         |
// | :------------------------------------- | :------------------------------------------------------------------------------------------------ |
// | `developer_instructions` in the session's `CODEX_CONFIG` | Codex                                                                           |
// | the system prompt, appended (`_meta.systemPrompt`)       | Claude Code (MOSS's own coding agent too)                                       |
// | the system prompt, appended (`_meta.antigravity.systemPrompt.append`, when the adapter offers it) | Antigravity (and its group description, for when it doesn't) |
// | none: the group's own description (the tools' descriptions and the MCP server's instructions)    | Copilot, Cursor, DeepSeek, Devin, Devin Cloud, Gemini, Grok, Kimi, OpenCode, Qwen |
//
// A harness a plugin adds takes the door its own quirks file names (`systemPromptChannel`), else the group's description.
import type { AgentQuirks } from "../../contracts/agent-backend";

/** The names the group's tools go by, first present wins: the shell, and the file edits. */
export const GROUP_SHELL_TOOLS: readonly string[] = ["exec_command", "Bash"];
export const GROUP_EDIT_TOOLS: readonly string[] = ["apply_patch", "Edit", "Write"];
/** The tools of the group that say how to work while attached: their descriptions carry the instruction where a harness has no door. */
export const GROUP_ATTACH_TOOLS: readonly string[] = [...GROUP_SHELL_TOOLS, ...GROUP_EDIT_TOOLS, "attach_computer", "list_computers", "transfer_files"];

/** The instruction, with the names the group REALLY exposes (`tools`, the group's tool names, `server` its name); undefined when
 *  the group has no shell or edit tool, because then there is nothing to tell the harness to use. */
export function attachedInstruction(a: { server: string; tools: readonly string[] }): string | undefined {
  const shell = GROUP_SHELL_TOOLS.find((t) => a.tools.includes(t));
  const edits = GROUP_EDIT_TOOLS.filter((t) => a.tools.includes(t));
  if (shell === undefined && edits.length === 0) return undefined;
  const names = [...(shell === undefined ? [] : [shell]), ...edits].join(", ");
  return [
    "You are running inside MOSS.",
    `While this session is attached to another of the person's computers, run every command and make every file edit with the MOSS tools (${names} of the "${a.server}" server): they act on the attached computer.`,
    "Your built-in shell, patch and image tools always act on this computer, so do not use them while attached.",
    "When the session is not attached, use your built-in tools as usual.",
  ].join(" ");
}

/** One clause the attach result adds for a harness: its own tools stay on this computer. */
export const ATTACH_BUILTINS_CLAUSE = "Your own built-in shell, patch and image tools still act on this computer: use this server's tools for the attached computer.";
/** And the reverse, once detached. */
export const DETACH_BUILTINS_CLAUSE = "Your own built-in tools act here too.";

/** How a harness is given the instruction. */
export type InstructionDoor =
  /** `developer_instructions` in Codex's session config. */
  | "codex-config"
  /** The adapter's system-prompt append (`_meta.systemPrompt`, or Antigravity's). */
  | "system-prompt"
  /** No door: the group's own description. */
  | "group";

export function instructionDoorOf(backend: string, quirks: Pick<AgentQuirks, "mcp">): InstructionDoor {
  if (backend === "codex") return "codex-config";
  const channel = quirks.mcp.systemPromptChannel;
  return channel === "_meta.systemPrompt" || channel === "_meta.antigravity.systemPrompt.append" ? "system-prompt" : "group";
}

/** Whether the instruction also goes into the group's description: for a harness with no door, and for Antigravity, whose door
 *  depends on what the adapter offers at its start. */
export function needsGroupDescription(backend: string, quirks: Pick<AgentQuirks, "mcp">): boolean {
  return instructionDoorOf(backend, quirks) === "group" || quirks.mcp.systemPromptChannel === "_meta.antigravity.systemPrompt.append";
}

/** The group's tool descriptions with the instruction added to the tools that carry it, once each. */
export function withInstructionInDescriptions<T extends { name: string; description: string }>(tools: readonly T[], instruction: string): T[] {
  return tools.map((t) => (GROUP_ATTACH_TOOLS.includes(t.name) && !t.description.includes(instruction) ? { ...t, description: `${t.description}\n\n${instruction}` } : t));
}

/** Codex's session settings for our group, as `CODEX_CONFIG` takes them (JSON merged into the session's config: nothing is
 *  written to the person's `~/.codex`): our server's tools are not deferred and need no second card (MOSS's card is the one
 *  card), and the instruction goes in as `developer_instructions`. */
export function codexGroupConfig(a: { server: string; instruction?: string }): Record<string, unknown> {
  return {
    mcp_servers: { [a.server]: { omit_tools_from: ["deferred"], default_tools_approval_mode: "approve" } },
    ...(a.instruction === undefined ? {} : { developer_instructions: a.instruction }),
  };
}

/** `CODEX_CONFIG` with `ours` merged over what it held (JSON, deep for objects); a value that isn't JSON is replaced. */
export function mergeCodexConfig(existing: string | undefined, ours: Record<string, unknown>): string {
  let held: unknown;
  try { held = existing === undefined ? {} : JSON.parse(existing); } catch { held = {}; }
  const merge = (a: unknown, b: unknown): unknown => {
    if (a !== null && typeof a === "object" && !Array.isArray(a) && b !== null && typeof b === "object" && !Array.isArray(b)) {
      const out: Record<string, unknown> = { ...(a as Record<string, unknown>) };
      for (const [k, v] of Object.entries(b as Record<string, unknown>)) out[k] = k in out ? merge(out[k], v) : v;
      return out;
    }
    return b;
  };
  return JSON.stringify(merge(held !== null && typeof held === "object" && !Array.isArray(held) ? held : {}, ours));
}
