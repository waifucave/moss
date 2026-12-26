// What a code session's (or a bot's agent's) plugin tool calls show in the conversation beside their names, as a bot's
// turn shows them (runtime-sdk/tool-display.ts): the tool's declared title on its `tool_call`, and what its successful
// result showed on its `tool_result`. General: any plugin tool the bridge serves, on any ACP agent.
//
// The bridge's call and the agent's own record of it are two messages with no shared id (the bridge's call id is its
// own), so a result's display waits here under the bridge tool's name and input, and the agent's call takes it when it
// ends: by the tool its title names (`mcp__<bridge server>__<tool>`, or any title that holds the tool's bridge name)
// and, of two calls of one tool, the one with the same input first. Display only: nothing here decides anything.
import type { ToolDisplay } from "@waifucave/moss-protocol";
import type { ToolApp } from "@waifucave/moss-protocol";
import { bridgeLabel, connectorName } from "@waifucave/moss-plugin-sdk/plain";
import type { AgentToolShows } from "./driver";
import type { BridgeToolDef, PendingApp } from "./bridge/tools";
import { RUN_TOOL_NAME, runToolRowTitle } from "../tree/run-tool-call";
import { toolDisplayTitle } from "../runtime-sdk/tool-display";

/** The most results kept waiting for their call's end (a call the agent never reported ending). */
export const AGENT_DISPLAYS_MAX = 64;

/** The bridge tool a call's title names: `mcp__moss_<16 hex>__<tool>` (MOSS's own agent and Claude Code), its first word. */
const BRIDGE_TITLE = /^mcp__moss_[0-9a-f]{16}__(\S+)/;

type Listed = Pick<BridgeToolDef, "name" | "full" | "displayTitle">;

/** The listing knows exactly which names were shortened. Display a missing title from the original tool, even
 *  when its bridge name had no room left for the server. Keep the bridge spelling for matching calls and pages. */
function listedTitle(t: Listed): string | undefined {
  const title = toolDisplayTitle(t.displayTitle);
  if (t.full === undefined) {
    // A real name can happen to fill the bridge's allowance and end in digits. A current listing knows that
    // nothing was shortened, so keep its exact last word for the display too.
    if (!title && bridgeLabel("mcp__" + t.name)) return toolDisplayTitle(t.name.replace(/^.*?__/, "").replace(/_+/g, " "));
    return title;
  }
  const at = t.full.indexOf("__");
  const words = title ?? t.full.slice(at + 2).replace(/_+/g, " ");
  const source = connectorName(t.full.slice(0, at));
  const same = t.name.includes("__") && connectorName(t.name.split("__")[0]!) === source;
  return toolDisplayTitle(same ? words : `${source.slice(0, 24)} · ${words}`);
}

/** A notice compares identities, including for two tools with identical titles. Keep the old titles to name removals. */
export function noticeTools(tools: readonly Listed[]): Map<string, string> {
  return new Map(tools.map((t) => {
    const full = t.full ?? t.name, at = full.indexOf("__");
    const title = toolDisplayTitle(t.displayTitle);
    const label = at < 0 ? title ?? full : `${title ?? full.slice(at + 2).replace(/_+/g, " ")} from ${connectorName(full.slice(0, at))}`;
    return [full, label];
  }));
}

/** The arguments of a call as the agent reports it: codex-acp wraps them as `{server, tool, arguments}`; any other agent gives them as they are. */
export function argumentsOf(v: unknown): unknown {
  if (v !== null && typeof v === "object" && typeof (v as { tool?: unknown }).tool === "string" && typeof (v as { server?: unknown }).server === "string" && "arguments" in (v as object)) {
    return (v as { arguments?: unknown }).arguments;
  }
  return v;
}

function inputKey(v: unknown): string {
  try {
    return JSON.stringify(argumentsOf(v) ?? {}) ?? "{}";
  } catch {
    return "";
  }
}

/** The bridge tool a call is of, by its title. */
export function bridgeToolOf(callTitle: string, known: Iterable<string>): string | undefined {
  const m = BRIDGE_TITLE.exec(callTitle);
  if (m !== null) return m[1];
  // Another agent's title: the longest bridge name it holds.
  let best: string | undefined;
  for (const t of known) if (callTitle.includes(t) && (best === undefined || t.length > best.length)) best = t;
  return best;
}

export class AgentToolDisplays implements AgentToolShows {
  /** The bridge tools' declared titles, by bridge name, as the session's last listing gave them. */
  #titles = new Map<string, string>();
  readonly #waiting: { tool: string; input: string; display: ToolDisplay }[] = [];
  /** The pages (MCP Apps) successful results named, waiting the same way. */
  readonly #pages: { tool: string; input: string; app: PendingApp }[] = [];

  /** The session's bridge listing now (its plugin tools' titles). */
  listed(tools: readonly Listed[]): void {
    this.#titles = new Map(tools.flatMap((t) => {
      const title = listedTitle(t);
      return title === undefined ? [] : [[t.name, title] as const];
    }));
  }

  /** A bridge call's successful result showed this. */
  put(tool: string, input: unknown, display: ToolDisplay): void {
    this.#waiting.push({ tool, input: inputKey(input), display });
    while (this.#waiting.length > AGENT_DISPLAYS_MAX) this.#waiting.shift();
  }

  /** A bridge call's successful result named a page. */
  putApp(tool: string, input: unknown, app: PendingApp): void {
    this.#pages.push({ tool, input: inputKey(input), app });
    while (this.#pages.length > AGENT_DISPLAYS_MAX) this.#pages.shift();
  }

  /** The agent's call `callId` ended: the page its bridge call named, bound under that id, taken once. */
  takeApp(callTitle: string, rawInput: unknown, callId: string): ToolApp | undefined {
    const tool = bridgeToolOf(callTitle, this.#pages.map((w) => w.tool));
    if (tool === undefined) return undefined;
    const key = inputKey(rawInput);
    let at = this.#pages.findIndex((w) => w.tool === tool && w.input === key);
    if (at < 0) at = this.#pages.findIndex((w) => w.tool === tool);
    if (at < 0) return undefined;
    return this.#pages.splice(at, 1)[0]!.app.bind(callId);
  }


  title(callTitle: string, rawInput?: unknown): string | undefined {
    const tool = bridgeToolOf(callTitle, [...this.#titles.keys(), RUN_TOOL_NAME]);
    if (tool === undefined) return undefined;
    // `run_tool`: the row names the tool it ran and where, as a bot's row does (`projector/conversation.ts`).
    if (tool === RUN_TOOL_NAME) return toolDisplayTitle(runToolRowTitle(argumentsOf(rawInput)));
    return this.#titles.get(tool);
  }

  take(callTitle: string, rawInput: unknown): ToolDisplay | undefined {
    const tool = bridgeToolOf(callTitle, this.#waiting.map((w) => w.tool));
    if (tool === undefined) return undefined;
    const key = inputKey(rawInput);
    let at = this.#waiting.findIndex((w) => w.tool === tool && w.input === key);
    if (at < 0) at = this.#waiting.findIndex((w) => w.tool === tool);
    if (at < 0) return undefined;
    return this.#waiting.splice(at, 1)[0]!.display;
  }
}
