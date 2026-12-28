// A plugin's host half calls a tool of its OWN MCP server outside any session (`tools.read` of the plugin API): a trigger that looks whether something is new
// in the service its plugin reaches, with the sign-in the person gave it there.
//
// * **Its own servers only:** the plugin is the router's, the server is looked up among that plugin's.
// * **Only what reads:** the tool's server marks it (`readOnlyHint: true`), and what the person set for it is "Always allow" (or nothing, which for a
//   connector's reading tool is the same). Off, Ask and Always block all refuse: nobody can be asked here.
// * **Every no is an answer,** with a sentence a routine can pass on, never a card.
import type { McpCaller, McpResult } from "../computers/mcp";
import { afterRunning, type WaitClock } from "../clock/running-time";
import { ContractError, isContractError } from "../contracts/common";
import type { OwnToolAnswer } from "@waifucave/moss-plugin-sdk";
import type { ToolSettingAnswer } from "../approvals/tool-permissions";
import { stringArg, type ApiHandlers } from "./api/router";

export interface OwnToolsDeps {
  clock?: WaitClock;
  /** What the servers list now (`PluginMcp.toolListing`). */
  listing(): readonly { server: string; plugin: string; name: string; tools: readonly { name: string; title?: string; readOnly?: boolean }[] }[];
  /** The person's setting for a tool, by the name a bot calls it (`toolSettingFor`). */
  setting(tool: string): ToolSettingAnswer | undefined;
  call: McpCaller;
  /** Why a server waits for the person's sign-in; undefined where it doesn't. */
  waits(plugin: string, server: string): string | undefined;
  nameOf(plugin: string): string;
}

/** How long one call may take. */
export const OWN_TOOL_MS = 45_000;

const textOf = (r: McpResult): string => r.content.map((c) => (c as { type?: unknown; text?: unknown }).type === "text" ? String((c as { text?: unknown }).text ?? "") : "").filter((t) => t !== "").join("\n");

export async function readOwnTool(d: OwnToolsDeps, plugin: string, server: string, tool: string, input: Record<string, unknown>): Promise<OwnToolAnswer> {
  const name = d.nameOf(plugin);
  const signIn = (): OwnToolAnswer => ({ ok: false, why: "sign-in", says: `the person isn't signed in to ${name} in MOSS, or their sign-in has ended. They sign in under Settings, Keys and sign-ins` });
  if (d.waits(plugin, server) !== undefined) return signIn();
  const l = d.listing().find((x) => x.plugin === plugin && x.name === server);
  if (l === undefined) return { ok: false, why: "later", says: `${name} hasn't said yet which tools it has` };
  const def = l.tools.find((t) => t.name === tool);
  if (def === undefined) return { ok: false, why: "setting", says: `${name} has no tool ${tool} for this sign-in` };
  if (def.readOnly !== true) return { ok: false, why: "setting", says: `${name} doesn't mark its tool ${tool} as one that only reads, so MOSS doesn't call it by itself` };
  const set = d.setting(`mcp__${l.server}__${tool}`)?.setting;
  if (set !== "allow") return { ok: false, why: "setting", says: `${name}'s tool ${tool} isn't at "Always allow" in Settings, Tools, and nobody can be asked each time MOSS looks` };
  const deadline = new AbortController();
  const cancelTimeout = afterRunning(OWN_TOOL_MS, () => deadline.abort(new DOMException("The operation timed out", "TimeoutError")), d.clock);
  try {
    const r = await d.call({ server: l.server, tool, input, as: { kind: "plugin", pluginId: plugin }, session: "", signal: deadline.signal });
    const structured = (r as { structuredContent?: unknown }).structuredContent;
    return { ok: true, text: textOf(r), ...(structured === undefined ? {} : { structured }), ...(r.isError === true ? { failed: true as const } : {}) };
  } catch (err) {
    if (d.waits(plugin, server) !== undefined) return signIn();
    return { ok: false, why: "later", says: `${name} couldn't be asked: ${isContractError(err) || err instanceof Error ? err.message.slice(0, 200) : "no reason given"}` };
  } finally { cancelTimeout(); }
}

const isInput = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** `tools.read`, over the plugins' servers here (read late: they come up after the plugin host). */
export function ownToolsApi(deps: () => OwnToolsDeps | undefined): ApiHandlers {
  return {
    "tools.read": async (ctx, args): Promise<OwnToolAnswer> => {
      const server = stringArg(args, 0, "the server", 128), tool = stringArg(args, 1, "the tool", 256), input = args[2] ?? {};
      if (!isInput(input)) throw new ContractError("invalid", "a tool's input is a set of fields");
      const d = deps();
      return d === undefined ? { ok: false, why: "later", says: "the plugins' servers aren't up yet" } : readOwnTool(d, ctx.pluginId, server, tool, input);
    },
  };
}
