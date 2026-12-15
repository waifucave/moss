// Round 6 (Q7): can the fed tool group be preloaded, can Codex's own exec tools be hidden or replaced by ours, does an
// instruction steer. The pure parts: where a named tool of ours can be reached from a request, the calls that reach it, and
// what the first request shows. Measurement only.
import type { CapturedRequest, DeclaredTool, ScriptedCall } from "./fake-responses";

export const OWN_TOOLS = ["exec_command", "write_stdin", "apply_patch", "view_image", "list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource", "list_agent_models", "tool_search", "web_search", "update_plan", "spawn_agent", "request_user_input"] as const;
export const OUR_TOOLS = ["Bash", "Agent", "TaskStop", "AskUserQuestion", "Long", "Slow", "Shot"] as const;
export const OUR_PLAIN = ["exec_command", "write_stdin", "apply_patch", "view_image"] as const;

export type Route = "top-level function" | "top-level group" | "nested in exec" | "behind tool_search" | "not found";

export interface Reach { route: Route; call?: ScriptedCall }

const asFn = (label: string, name: string, args: unknown, namespace?: string): ScriptedCall => ({ type: "function_call", name, ...(namespace ? { namespace } : {}), arguments: JSON.stringify(args), label });

/** How a tool of ours (`name`, the stand-in server `server`) can be called given the tools a request declares. `searchedNs`: the
 *  group's name from a tool_search answer, once there is one. */
export function reachOf(tools: readonly DeclaredTool[], name: string, args: unknown, server: string, o: { namedInInput: boolean; searchedNs?: string }): Reach {
  const label = name;
  const flat = tools.find((t) => t.type === "function" && (t.name === name || t.name === `mcp__${server}__${name}`));
  if (flat) return { route: "top-level function", call: asFn(label, flat.name, args) };
  const group = tools.find((t) => t.type === "namespace" && t.name.includes(server) && (t.tools ?? []).includes(name));
  if (group) return { route: "top-level group", call: asFn(label, name, args, group.name) };
  const exec = tools.find((t) => t.name === "exec" && t.type !== "namespace");
  const d = exec?.description;
  const id = d === undefined ? undefined : [`mcp__${server}__${name}`, `${server}__${name}`].find((c) => d.includes(`${c}(`)) ?? (new RegExp(`\\b${name}\\(`).test(d) ? name : undefined);
  if (exec && id) {
    const js = `const r = await tools.${id}(${JSON.stringify(args)}); text(typeof r === "string" ? r : JSON.stringify(r));`;
    return { route: "nested in exec", call: exec.type === "custom" ? { type: "custom_tool_call", name: "exec", input: js, label } : asFn(label, "exec", { code: js }) };
  }
  if (tools.some((t) => t.type === "tool_search") && o.namedInInput) {
    return { route: "behind tool_search", call: o.searchedNs ? asFn(label, name, args, o.searchedNs) : undefined };
  }
  return { route: "not found" };
}

/** What the first request shows of our group and of Codex's own tools. */
export interface FirstRequest {
  topLevel: string[];
  execDeclared: boolean;
  /** Names the exec tool's definition mentions: ours (with or without the group prefix) and Codex's own. */
  execMentionsOurs: string[];
  execMentionsOwn: string[];
  /** The tools are in the deferred list of the input rather than declared. */
  deferredGroupNamed: boolean;
  /** exec stays and holds only our tools: what the owner asked for first. */
  execHoldsOnlyOurs: boolean;
}

export function firstRequestOf(req: CapturedRequest, server: string, plain: boolean, ownHidden: boolean): FirstRequest {
  const topLevel = req.tools.map((t) => (t.tools ? `${t.name}{${t.tools.join(",")}}` : `${t.name}${t.type === "function" || t.type === "namespace" ? "" : `(${t.type})`}`));
  const exec = req.tools.find((t) => t.name === "exec");
  const d = exec?.description ?? "";
  const ours: string[] = [];
  const own: string[] = [];
  for (const n of [...OUR_TOOLS, ...OUR_PLAIN]) if (d.includes(`mcp__${server}__${n}`) || (plain && (OUR_PLAIN as readonly string[]).includes(n) && new RegExp(`\\b${n}\\b`).test(d))) ours.push(n);
  for (const n of OWN_TOOLS) {
    const isOurPlain = plain && ownHidden && (OUR_PLAIN as readonly string[]).includes(n);
    if (!isOurPlain && new RegExp(`(?<!mcp__${server}__)\\b${n}\\b`).test(d)) own.push(n);
  }
  return { topLevel, execDeclared: exec !== undefined, execMentionsOurs: [...new Set(ours)], execMentionsOwn: own, deferredGroupNamed: req.has.input && !req.has.tools, execHoldsOnlyOurs: exec !== undefined && ours.length > 0 && own.length === 0 };
}

/** What a tool's answer looked like in the request that carried it. */
export function answerSummary(next: CapturedRequest | undefined, servedAt: number | undefined): { chars?: number; tail?: string; hasImage?: boolean; seconds?: number; cutNote?: string } {
  if (!next) return {};
  return { ...(next.lastOutputChars === undefined ? {} : { chars: next.lastOutputChars }), ...(next.lastOutputTail === undefined ? {} : { tail: next.lastOutputTail }), ...(next.lastOutputHasImage === undefined ? {} : { hasImage: next.lastOutputHasImage }), ...(servedAt === undefined ? {} : { seconds: (next.at - servedAt) / 1000 }), ...(next.lastOutputCutNote === undefined ? {} : { cutNote: next.lastOutputCutNote }) };
}

export const REFUSAL_WORDS = /reject|denied|approval|sandbox|not permitted|refus|unsupported call|not allowed/i;
