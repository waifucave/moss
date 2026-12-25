// What MOSS's plugins give an agent beyond the bridge (spec §9.3 "How plugins reach an ACP agent"): skills, agent
// definitions and hooks, for the plugins scoped to `agents` or `both` (§5.1). Every agent reaches skills through the
// bridge's `Glossary`; a backend that reads its own folders also gets them placed there (Claude Code: skills, agent
// definitions, and command hooks through MOSS's shim). Lane B's registry (B-M2) fills `PluginPartsSource`; until then
// there are none.

import type { AgentSessionFacts } from "./bridge/tools";

/** The `hooks` point's events (the plugin SDK's `HOOK_EVENT_NAMES`, which the core doesn't depend on). */
export type HookEvent = "tool.before" | "tool.after" | "message.in" | "message.out" | "turn.start" | "turn.end" | "compact.before" | "compact.after";

export interface PluginParts {
  /** Skill folders, each holding a `SKILL.md`. */
  skills: { name: string; pluginId: string; dir: string }[];
  /** Those skills as the session's Glossary names them, each with its sentence: for the person's menu (`session.offers`). */
  skillNames?: { name: string; description: string }[];
  /** Claude-style agent files (`agents/*.md`, front matter and instructions). */
  agents: { name: string; pluginId: string; markdown: string }[];
  /** Hooks with a `command`, which speaks Claude Code's hook protocol (§5.3). */
  hooks: { id: string; pluginId: string; on: readonly HookEvent[]; tools?: readonly string[]; command: string; args?: readonly string[]; timeoutMs?: number }[];
}

export const NO_PARTS: PluginParts = { skills: [], agents: [], hooks: [] };

export interface PluginPartsSource {
  /** The parts in one agent session's scope. */
  parts(sessionId: string, session?: AgentSessionFacts): Promise<PluginParts>;
  /** Tells `fn` when the parts may have changed (a plugin turned on, off, removed or updated), so the sessions running
   *  place theirs again. */
  watch?(fn: () => void): () => void;
  /** The tools an agent definition holds its agent to (held-tools.ts); undefined for none, or a definition that isn't here. */
  heldOf?(definition: { pluginId: string; id: string }): import("./held-tools").HeldTools | undefined;
}
