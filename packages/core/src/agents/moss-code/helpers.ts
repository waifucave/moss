// The plugins' agent definitions as helpers of a MOSS Code session: what its `Agent` tool can send off beside the runtime's own. Each brings its
// words and the tools it is held to (held-tools.ts), and nothing else of its file: no mode, no server and no hook of its own. The runtime gives a
// helper no tool its session doesn't have, and every step of one is judged as the session's own are.
import type { AgentDefinition } from "@waifucave/clover-agent-sdk";
import { parseFrontmatter } from "../../runtime-sdk/turn-loop/glossary";
import { heldForRuntime, heldIn, type BridgeName } from "../held-tools";
import type { PluginParts } from "../placement";

export function helpersOf(agents: PluginParts["agents"], o: { own: readonly string[]; server?: string; bridge: readonly BridgeName[]; log?: (line: string) => void }): Record<string, AgentDefinition> | undefined {
  const out: Record<string, AgentDefinition> = {};
  for (const a of agents) {
    const { description, body } = parseFrontmatter(a.markdown), held = heldIn(a.markdown);
    if (body.trim() === "") continue;
    const lists = held === undefined ? {} : heldForRuntime(held, o);
    if (lists === undefined) { o.log?.(`moss-code: the agent ${a.name} isn't offered: none of its tools is here`); continue; }
    out[a.name] = { description: (description ?? a.name).slice(0, 1000), prompt: body.trim().slice(0, 20_000), ...lists };
  }
  return Object.keys(out).length === 0 ? undefined : out;
}
