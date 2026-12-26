// `run_tool` and the tools only another environment has (the owner's decision of 2026-12-18, normal tool mode). An attached
// session's tools are loaded once and never change when it attaches elsewhere: a plugin installed at home answers from home,
// and a tool that only another of the person's environments has is never registered. Instead:
//
// * The tool search (`Glossary`, a bot's and the bridge's) finds such a tool once the session has attached to that environment
//   at least once (one of the person's own apps, a calendar or their mail, without that: `OtherTool.app`), and answers its name, its environment, its description and its input schema as text, marked "run with
//   run_tool". Nothing is loaded.
// * ONE loaded tool, `run_tool {tool, environment, arguments}`, with a constant schema, runs it there: the engine checks
//   `arguments` against the tool's real schema first and names the wrong field; a tool home has is refused ("call it
//   directly"); a phone, an environment that doesn't have the tool or one that is off answers one line. The call goes to that
//   environment's engine as any call of a plugin tool there does (`tool.run` with `mcp__<server>__<tool>`): its level, its
//   cards and the person's choice for that tool there apply, and its result comes back as the tool's ordinary result.
// * Everywhere this engine looks at the call (the approval check and its card, the Tools tab's rule, the read-only class, the
//   plugins' hooks, the logs) it sees the INNER tool (`innerOfRunTool`), never `run_tool` itself.
// * Agent SDK 0.0.120's per-call concurrency answer (`runToolConcurrent` below): a call whose inner tool the owning
//   environment's listing marks read-only may run beside a round's other calls, on the in-process servers that carry
//   `run_tool`; every other call runs alone, as before. Scheduling only, never a permission.
//
// Everything here reads memory only.
import type { BotMcpServer, CoreToolDef, CoreToolResult } from "../runtime-sdk/turn-loop/servers";
import type { ToolUi } from "../computers/mcp";
import type { TreeDirectory } from "./tree";
import type { PhoneEnvironment } from "./route";
import { environmentsOf, matchEnvironment } from "./computer-tools";
import { macPart } from "../registry/connector-list";

export { RUN_TOOL_NAME, innerOfRunTool, isRunTool, otherToolsLine, withInnerArguments } from "./run-tool-call";
import { RUN_TOOL_NAME, innerOfRunTool } from "./run-tool-call";

/** Its schema: the same for every session, whatever it is attached to. */
export const RUN_TOOL_SCHEMA = {
  type: "object",
  properties: {
    tool: { type: "string", description: "The tool's name as the tool search gave it (mcp__<server>__<tool>)." },
    environment_id: { type: "string", description: "The environment that has the tool, by its environment_id from list_environments, or its name." },
    arguments: { type: "object", description: "The tool's own arguments, by the input schema the tool search gave." },
  },
  required: ["tool", "environment_id", "arguments"],
  additionalProperties: false,
} as const;

export const RUN_TOOL_DESCRIPTION = [
  "Runs a tool that only another of your environments has (a plugin installed there and not here): the tool search finds it",
  "once you have attached to that environment (one of the user's own apps, such as their calendar or mail, at once), and gives its name,",
  "environment and input schema. `tool` is that name, `environment_id` that environment, `arguments` the tool's own arguments. It runs on that",
  "environment, under its rules. A tool you have here is called directly, never through run_tool: only one of the user's own apps goes through it,",
  "by the same name, when the user means the one on another environment.",
].join(" ");

/** The search's marking of a tool only another environment has. */
export const RUN_WITH_RUN_TOOL = "run with run_tool";

/** One tool only another environment has, with the environments that run it. */
export interface OtherTool {
  /** `mcp__<server>__<tool>`. */
  full: string;
  server: string;
  tool: string;
  plugin: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  computers: readonly string[];
  /** One of the person's own apps (`macPart`): found without attaching. */
  app?: true;
  /** Home has it too: the search leaves it to home's own, and `run_tool` takes it for another environment named. */
  home?: true;
  /** The owning environment's listing marks this tool read-only (`annotations.readOnlyHint`, as `botServer`
   *  carried it from that listing). It decides only whether a `run_tool` call of this tool may run beside a
   *  round's other calls (`runToolConcurrent` below): never what the tool may do there, where its own rules judge it. */
  readOnlyHint?: boolean;
  /** The page the tool names (MCP Apps). */
  ui?: ToolUi;
}

/** The tools of other computers' servers (`PluginMcp.remoteOnly`), one entry a tool. */
export function otherToolsOf(servers: readonly BotMcpServer[]): OtherTool[] {
  const out: OtherTool[] = [];
  for (const s of servers) {
    for (const t of s.tools) {
      out.push({
        full: `mcp__${s.server}__${t.name}`, server: s.server, tool: t.name, plugin: s.plugin,
        ...(t.description === undefined ? {} : { description: t.description }), inputSchema: t.inputSchema as Record<string, unknown>,
        computers: s.computers ?? [],
        ...(macPart(s.plugin) === undefined ? {} : { app: true as const }), ...(s.home === true ? { home: true as const } : {}),
        ...(t.annotations?.readOnlyHint === undefined ? {} : { readOnlyHint: t.annotations.readOnlyHint }),
        ...(t.ui === undefined ? {} : { ui: t.ui }),
      });
    }
  }
  return out;
}

/** The text the search answers for one such tool on one environment: its name, environment, description and input schema. */
export function otherToolText(t: OtherTool, environment: string): string {
  let schema = "{}";
  try { schema = JSON.stringify(t.inputSchema); } catch { /* a schema that can't be written is shown empty */ }
  return [
    `${t.full} on ${environment} (${RUN_WITH_RUN_TOOL}: {"tool": ${JSON.stringify(t.full)}, "environment_id": ${JSON.stringify(environment)}, "arguments": {…}})`,
    ...(t.description === undefined || t.description.trim() === "" ? [] : [t.description.trim()]),
    `Input schema: ${schema}`,
  ].join("\n");
}

/** One entry of the search: `plugin` where it is one of the person's own apps on an environment that is on. */
export interface OtherToolItem { name: string; description: string; body: string; searchText: string; plugin?: string }

const listed = (names: readonly string[]): string => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/** One of the person's own apps as the search answers it, wherever it is: the environments that have it, by name, and the ones of them that are off. */
function appItem(t: OtherTool, online: (environment: string) => boolean): OtherToolItem {
  const on = t.computers.filter(online), line = (t.description ?? "").split("\n")[0]!.trim().slice(0, 200);
  const off = `${macPart(t.plugin)?.name ?? t.plugin}: only ${listed(t.computers)} ${t.computers.length === 1 ? "has" : "have"} it, and ${t.computers.length === 1 ? "that environment is" : "those are"} off now`;
  let schema = "";
  try { schema = JSON.stringify(t.inputSchema); } catch { schema = ""; }
  return {
    name: t.full,
    description: (on.length === 0 ? `${off}: say so, it can't run until then${line === "" ? "" : `. ${line}`}` : `on ${listed(on)}, ${RUN_WITH_RUN_TOOL}${line === "" ? "" : `: ${line}`}`).slice(0, 300),
    body: on.length === 0 ? `${off}. It can't run until then: say so in one short sentence.`
      : `${otherToolText(t, on[0]!)}${on.length === 1 ? "" : `\n${listed(on)} each have one of their own: name the environment the user means.`}`,
    searchText: `${t.computers.join(" ")} ${t.plugin} ${t.description ?? ""} ${macPart(t.plugin)?.finds ?? ""} ${schema}`,
    ...(on.length === 0 ? {} : { plugin: t.plugin }),
  };
}

/** The search's items for the tools only other environments have, on the environments the session has attached to
 *  (`visited`, names), each once per environment; one of the person's own apps wherever it is, once. `self`: this computer, never one of them.
 *  `online`: whether an environment is on, from memory. */
export function otherToolItems(tools: readonly OtherTool[], visited: readonly string[], self: string, online: (environment: string) => boolean = () => true): OtherToolItem[] {
  const seen = new Set(visited.filter((v) => v !== self));
  const out: OtherToolItem[] = [];
  for (const t of tools) {
    if (t.home === true) continue;
    if (t.app === true) { if (t.computers.length > 0) out.push(appItem(t, online)); continue; }
    for (const env of t.computers) {
      if (!seen.has(env)) continue;
      const line = (t.description ?? "").split("\n")[0]!.trim().slice(0, 200);
      let schema = "";
      try { schema = JSON.stringify(t.inputSchema); } catch { schema = ""; }
      out.push({
        name: t.full,
        description: `on ${env}, ${RUN_WITH_RUN_TOOL}${line === "" ? "" : `: ${line}`}`.slice(0, 300),
        body: otherToolText(t, env),
        searchText: `${env} ${t.plugin} ${t.description ?? ""} ${schema}`,
      });
    }
  }
  return out;
}


// ---- the arguments against the tool's schema ----

const typeName = (v: unknown): string => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v === "number" ? (Number.isInteger(v) ? "integer" : "number") : typeof v);

function typeFits(want: string, v: unknown): boolean {
  const got = typeName(v);
  if (want === "number") return got === "number" || got === "integer";
  return want === got;
}

const MAX_DEPTH = 32;

/** The first place `value` breaks `schema` (JSON Schema's common words: type, required, properties, additionalProperties,
 *  items, enum, const, anyOf, oneOf, allOf, minimum, maximum, minLength, maxLength, minItems, maxItems), as one line that
 *  names the field (`arguments.options.depth`); undefined when it fits. Words it doesn't know are not checked: the tool's own
 *  check, on its environment, has the last word. */
export function schemaError(schema: unknown, value: unknown, path = "arguments", depth = 0): string | undefined {
  if (schema === false) return `${path} isn't allowed`;
  if (depth > MAX_DEPTH || schema === true || schema === undefined || schema === null || typeof schema !== "object") return undefined;
  const s = schema as Record<string, unknown>;
  const types = typeof s.type === "string" ? [s.type] : Array.isArray(s.type) ? s.type.filter((t): t is string => typeof t === "string") : [];
  if (types.length > 0 && !types.some((t) => typeFits(t, value))) return `${path} must be ${types.map((t) => (/^[aeiou]/.test(t) ? `an ${t}` : `a ${t}`)).join(" or ")}, not ${typeName(value)}`;
  if (Array.isArray(s.enum) && !s.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))) return `${path} must be one of ${s.enum.map((e) => JSON.stringify(e)).join(", ")}`;
  if ("const" in s && JSON.stringify(s.const) !== JSON.stringify(value)) return `${path} must be ${JSON.stringify(s.const)}`;
  if (Array.isArray(s.allOf)) for (const sub of s.allOf) { const e = schemaError(sub, value, path, depth + 1); if (e !== undefined) return e; }
  for (const key of ["anyOf", "oneOf"] as const) {
    const subs = s[key];
    if (!Array.isArray(subs) || subs.length === 0) continue;
    const errors = subs.map((sub) => schemaError(sub, value, path, depth + 1));
    if (!errors.some((e) => e === undefined)) return errors.find((e) => e !== undefined) ?? `${path} fits none of its allowed shapes`;
  }
  if (typeof value === "number") {
    if (typeof s.minimum === "number" && value < s.minimum) return `${path} must be at least ${s.minimum}`;
    if (typeof s.maximum === "number" && value > s.maximum) return `${path} must be at most ${s.maximum}`;
  }
  if (typeof value === "string") {
    if (typeof s.minLength === "number" && value.length < s.minLength) return `${path} must be at least ${s.minLength} characters`;
    if (typeof s.maxLength === "number" && value.length > s.maxLength) return `${path} must be at most ${s.maxLength} characters`;
  }
  if (Array.isArray(value)) {
    if (typeof s.minItems === "number" && value.length < s.minItems) return `${path} must have at least ${s.minItems} items`;
    if (typeof s.maxItems === "number" && value.length > s.maxItems) return `${path} must have at most ${s.maxItems} items`;
    if (s.items !== undefined && !Array.isArray(s.items)) {
      for (let i = 0; i < value.length; i++) { const e = schemaError(s.items, value[i], `${path}[${i}]`, depth + 1); if (e !== undefined) return e; }
    }
  }
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const v = value as Record<string, unknown>;
    const props = s.properties !== null && typeof s.properties === "object" ? (s.properties as Record<string, unknown>) : {};
    if (Array.isArray(s.required)) for (const r of s.required) if (typeof r === "string" && !Object.prototype.hasOwnProperty.call(v, r)) return `${path}.${r} is required`;
    for (const [k, sub] of Object.entries(props)) {
      if (!Object.prototype.hasOwnProperty.call(v, k)) continue;
      const e = schemaError(sub, v[k], `${path}.${k}`, depth + 1);
      if (e !== undefined) return e;
    }
    const extra = Object.keys(v).filter((k) => !Object.prototype.hasOwnProperty.call(props, k));
    if (s.additionalProperties === false && extra.length > 0) return `${path}.${extra[0]} isn't one of its fields (${Object.keys(props).join(", ") || "none"})`;
    if (s.additionalProperties !== undefined && typeof s.additionalProperties === "object") {
      for (const k of extra) { const e = schemaError(s.additionalProperties, v[k], `${path}.${k}`, depth + 1); if (e !== undefined) return e; }
    }
  }
  return undefined;
}

// ---- the tool ----

/** Where an environment named by a call is (`list_environments`' ids and names): a computer by name, a phone, or why not. */
export type EnvironmentNamed = { computer: string; online: boolean } | { phone: string } | { refused: string };

/** The environment a call names, read as `list_environments` gives them (`TreeDoor.environmentNameOf`: an environment_id or a
 *  name), then whether it is a phone or a computer and whether that computer is online. In memory. */
export function namedEnvironment(o: { nameOf(id: string): { name: string } | { refused: string }; phones?(): readonly { name: string }[]; directory: Pick<TreeDirectory, "get"> }, named: string): EnvironmentNamed {
  const n = o.nameOf(named);
  if ("refused" in n) return n;
  const phone = o.phones?.().find((p) => p.name.toLowerCase() === n.name.toLowerCase());
  if (phone !== undefined) return { phone: phone.name };
  const c = o.directory.get(n.name);
  if (c === undefined) return { refused: `There is no environment ${named}: list_environments gives each one's environment_id and name.` };
  return { computer: c.name, online: c.online === true };
}

/** A call's `environment` as an environment's name, as `TreeDoor.environmentNameOf` reads it (`matchEnvironment`, not strict), for a
 *  caller with no door (the bridge's). In memory. */
export function environmentNameIn(tree: { directory: Pick<TreeDirectory, "self" | "get">; names(): readonly string[]; phones?(): readonly PhoneEnvironment[] }, id: string): { name: string } | { refused: string } {
  const all = environmentsOf({ directory: tree.directory, names: () => tree.names(), ...(tree.phones === undefined ? {} : { phones: tree.phones() }) });
  const m = matchEnvironment(all, id, false);
  if ("found" in m) return { name: m.found.entry.name };
  if ("ambiguous" in m) return { refused: `environment ${id} fits ${m.ambiguous.length} environments: ${m.ambiguous.map((e) => `${e.entry.name} (${e.device ?? e.entry.environment_id})`).join(", ")}; name one by its full id` };
  return { name: id };
}

/** Whether this computer has another environment that runs the engine (`run_tool` is offered only then): the tree's names are
 *  the person's computers (each runs the engine); a phone is never one of them. */
export function hasOtherEngine(names: readonly string[], self: string): boolean {
  const me = self.toLowerCase();
  return names.some((n) => n.toLowerCase() !== me);
}

export interface RunToolDeps {
  /** This computer's name. */
  self(): string;
  /** The tools this session has here, by full name (`mcp__<server>__<tool>`): never run through `run_tool`. */
  home(): ReadonlySet<string>;
  /** The tools only other environments have (`otherToolsOf(PluginMcp.remoteOnly)`), read at the call. */
  others(): readonly OtherTool[];
  /** The environment a call names (its environment_id or name). */
  environment(named: string): EnvironmentNamed;
  /** Runs the tool on `at` (`McpRunner.run` with `at`): the call goes to that environment's engine and is judged there. */
  run(call: { server: string; tool: string; at: string; input: Record<string, unknown>; signal?: AbortSignal; callId?: string }): Promise<{ content: unknown[]; isError?: boolean }>;
}

/** An MCP result as a core tool's: its text items in order, its pictures as images, anything else said in a short line. */
export function coreResultOf(r: { content: unknown[]; isError?: boolean }): CoreToolResult {
  const text: string[] = [];
  const images: { data: string; mimeType: string }[] = [];
  for (const c of Array.isArray(r.content) ? r.content : []) {
    const item = c as { type?: unknown; text?: unknown; data?: unknown; mimeType?: unknown; uri?: unknown };
    if (item.type === "text" && typeof item.text === "string") text.push(item.text);
    else if (item.type === "image" && typeof item.data === "string" && typeof item.mimeType === "string") images.push({ data: item.data, mimeType: item.mimeType });
    else if (item.type === "resource_link" && typeof item.uri === "string") text.push(`[a file: ${item.uri}]`);
    else if (typeof item.type === "string") text.push(`[${item.type} content]`);
  }
  return { text: text.join("\n"), isError: r.isError === true, ...(images.length > 0 ? { images } : {}) };
}

/** A `run_tool` call checked before anything runs: the tool, the environment that runs it and its arguments, or the one line the
 *  model is told (nothing ran). The same for a bot's call and an agent's (the bridge's). */
export type RunToolPrepared = { error: string } | { tool: OtherTool; at: string; arguments: Record<string, unknown> };

export function prepareRunTool(d: Omit<RunToolDeps, "run">, input: unknown): RunToolPrepared {
  const i = (input ?? {}) as Record<string, unknown>;
  if (typeof i.tool !== "string" || i.tool === "") return { error: "run_tool takes tool: the tool's name as the tool search gave it." };
  const wanted = i.environment_id ?? i.environment;
  if (typeof wanted !== "string" || wanted === "") return { error: "run_tool takes environment_id: the environment that has the tool, by its id or name." };
  if (i.arguments === null || typeof i.arguments !== "object" || Array.isArray(i.arguments)) return { error: "run_tool takes arguments: an object with the tool's own arguments." };
  const name = i.tool;
  const args = i.arguments as Record<string, unknown>;
  const env = d.environment(wanted);
  // One of the person's own apps runs on another environment too, when that one is named.
  const elsewhere = "computer" in env && env.computer !== d.self() && d.home().has(name) && d.others().some((t) => t.full === name && t.home === true && t.computers.includes(env.computer));
  if (!elsewhere && d.home().has(name)) return { error: `${name} is one of your tools here: call it directly, not through run_tool.` };
  if ("refused" in env) return { error: env.refused };
  if ("phone" in env) return { error: `${env.phone} is a phone, which runs no plugin's tools: ${name} doesn't run there. Nothing ran.` };
  if (env.computer === d.self()) return { error: `${name} isn't one of this environment's tools. Nothing ran.` };
  const others = d.others();
  const tool = others.find((t) => t.full === name && t.computers.includes(env.computer));
  if (tool === undefined) {
    const there = others.filter((t) => t.computers.includes(env.computer)).map((t) => t.full);
    return { error: `${env.computer} has no tool ${name}${there.length > 0 ? ` (it has: ${there.slice(0, 20).join(", ")}${there.length > 20 ? ", …" : ""})` : ""}. Nothing ran.` };
  }
  if (!env.online) return { error: `environment offline: ${env.computer} is offline, so ${name} didn't run.` };
  const wrong = schemaError(tool.inputSchema, args);
  if (wrong !== undefined) {
    let schema = "{}";
    try { schema = JSON.stringify(tool.inputSchema); } catch { /* shown empty */ }
    return { error: `${name} wasn't run: ${wrong}. Its input schema: ${schema}` };
  }
  return { tool, at: env.computer, arguments: args };
}

/** Whether one `run_tool` call may run beside a round's other calls: agent SDK 0.0.120's per-call answer
 *  (`McpSdkServerConfig.concurrentCalls`), declared for `run_tool` on the in-process servers that carry it
 *  (`runtime-sdk/turn-loop/servers.ts`'s `coreToolsServer` and the agents' in-process bridge). True only when
 *  the call names an inner tool the environment it names lists read-only (`readOnlyHint` in that environment's
 *  listing, as the tools above carry it): an inner tool not so marked, an unknown tool, a tool this environment
 *  has (never among the others), an unknown or phone environment, an offline one, or a listing not loaded yet
 *  (no such tool among the others) is serial, exactly as every `run_tool` call ran before. A scheduling
 *  statement only: the call itself is still checked and judged on its environment exactly as before.
 *
 *  Synchronous and pure: it reads only the call's input and what the engine already holds in memory (the
 *  listing and the tree, through the same deps a call is checked with), asking for no network and no disk, and
 *  it never throws out: anything it cannot read is serial. */
export function runToolConcurrent(d: Pick<RunToolDeps, "self" | "others" | "environment">, input: unknown): boolean {
  try {
    const inner = innerOfRunTool(input);
    if (inner === undefined) return false;
    const env = d.environment(inner.environment);
    if ("refused" in env || "phone" in env || env.computer === d.self() || !env.online) return false;
    return d.others().find((t) => t.full === inner.tool && t.computers.includes(env.computer))?.readOnlyHint === true;
  } catch {
    return false;
  }
}

/** The `run_tool` core tool. */
export function runToolDef(d: RunToolDeps): CoreToolDef {
  return {
    name: RUN_TOOL_NAME,
    description: RUN_TOOL_DESCRIPTION,
    inputSchema: RUN_TOOL_SCHEMA as unknown as Record<string, unknown>,
    concurrentWhen: (input) => runToolConcurrent(d, input),
    async run(input, extra) {
      const p = prepareRunTool(d, input);
      if ("error" in p) return { text: p.error, isError: true };
      try {
        const r = await d.run({ server: p.tool.server, tool: p.tool.tool, at: p.at, input: p.arguments, ...(extra?.signal === undefined ? {} : { signal: extra.signal }), ...(extra?.callId === undefined ? {} : { callId: extra.callId }) });
        return coreResultOf(r);
      } catch (err) {
        const code = (err as { code?: unknown }).code;
        return { text: `${err instanceof Error ? err.message : String(err)}${typeof code === "string" ? ` (${code})` : ""}`, isError: true };
      }
    },
  };
}
