import { attachFirst } from "../tree/attach-first";
// How MOSS's plugins reach an agent session (spec §9.3 "How plugins reach an ACP agent", [D]): a coding session the
// user started, or a bot's delegation, on any backend.
//
// * **Tools.** The bridge serves the plugins' MCP tools in the session's scope: a plugin whose `scope` covers the
//   session's kind (`agents` or `both`) and whose `onlyBackends` names its backend (`moss` for MOSS's own runtime),
//   listed by this computer's PluginMcp as a bot's are. Each is named `<server>__<tool>` on the bridge (so two servers'
//   tools never share a name); one past `BRIDGE_TOOL_NAME_MAX` takes a short form (`bridgeShortName`) whose
//   description starts with its plugin's and tool's real names, and a name that would be ambiguous or has characters
//   MCP clients refuse is left out. A call is resolved against
//   the live listing at the moment it is made, so a plugin turned off, stopped, refused or not for this computer since
//   the session started answers "no tool named …". It meets the plugins' `tool.before` and `tool.after` hooks under
//   its own name (`mcp__<server>__<tool>`, as a bot's call), then it is judged exactly as the same call would be in the session that owns it
//   (`judge`, the daemon's bot approval check: the user's coding session by its own level and saved rules, a bot's
//   agent by that bot's level and rules, never more than its parent), and runs where its server runs (J's router), as
//   the agent's own session.
// * **Skills and agent definitions.** The parts source gives a session the plugins' skill folders and agent files in the
//   same scope (`partsServe`), for the backends that read their own folders (Claude Code's session
//   plugin, claude-code/placement.ts); `Glossary` on the bridge serves them to every agent. Command hooks are never
//   given: an outside agent can't run one under its plugin's fence.
import type { MakesRoutine, StartsSession } from "../approvals/bot-check";
import { RESOURCES_DESCRIPTION, RESOURCES_NAME, RESOURCES_SCHEMA, runResources, withResources, type ResourceDoor } from "../runtime-sdk/turn-loop/mcp-resources";
import { createHash } from "node:crypto";
import { skillItem } from "@waifucave/moss-plugin-sdk";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import type { CanUseTool } from "@waifucave/clover-agent-sdk";
import type { Caller, Level, TurnOrigin } from "@waifucave/moss-protocol";
import { descriptionDigest } from "../runtime-sdk/turn-loop/description-by-level";
import type { BotSessionContext } from "../bots/service";
import type { HereJudgeOp } from "../tree/here-judge";
import { ContractError } from "../contracts/common";
import { loadAgainMessage, toolOffMessage, type LoadsForgotten } from "../approvals/tool-settings";
import type { PluginRegistry } from "../contracts/plugin-registry";
import { LISTED_LEAD, NOT_LOADED_LEAD, PLUGIN_TEXT_RULE, pluginLine, pluginLines, textInPrompt, textsWithLoad } from "../runtime-sdk/turn-loop/plugin-texts";
import { addsToolsAtEnd } from "../runtime-sdk/search-loads";
import { agentDefinitionOf, glossaryIndex, moreLine, noMatches, parseFrontmatter, resolveGlossary, SKILL_BODY_MAX_CHARS, startingLine, stillAfterWait, type GlossaryItem } from "../runtime-sdk/turn-loop/glossary";
import type { HookSession, HookSource } from "../runtime-sdk/turn-loop/hooks";
import { partsServe } from "../runtime-sdk/turn-loop/only-backends";
import { toolDisplay } from "../runtime-sdk/tool-display";
import { actsOnScreen, endedByPause } from "../runtime-sdk/turn-loop/held-acts";
import { routedMcpServer, type BotMcpServer, type McpRunner } from "../runtime-sdk/turn-loop/servers";
import { withBackgroundStart } from "../plugin-host/background";
import { pageResult, type PageResult } from "../mcp-apps/bridge";
import type { AppSite, McpAppsService } from "../mcp-apps/service";
import type { UiResourceContent } from "../mcp-apps/resource";
import { bridgeToolOf } from "./tool-shows";
import { waitsToLoad, type AgentSessionFacts, type BridgeCallContext, type BridgeToolDef, type BridgeToolSource, type GlossaryAnswer, type PendingApp } from "./bridge/tools";
import { NO_PARTS, type PluginParts, type PluginPartsSource } from "./placement";
import { heldIn, heldLines, mayHave } from "./held-tools";
import { pluginPlace, type PhoneEnvironment, type PluginRunsAt } from "../tree/route";
import type { TreeDirectory } from "../tree/tree";
import {
  RUN_TOOL_DESCRIPTION, RUN_TOOL_NAME, RUN_TOOL_SCHEMA, environmentNameIn, hasOtherEngine, innerOfRunTool, namedEnvironment, otherToolItems, otherToolsOf, prepareRunTool, runToolConcurrent,
  type OtherTool,
} from "../tree/run-tool";

/** The longest bridge tool name: the agent sees `mcp__<bridge server>__<name>`, many clients refuse a full name past
 *  64 characters, and the bridge server's name is `moss_` and 16 hex digits (`BRIDGE_SERVER_PREFIX`): 64 − 30. */
export const BRIDGE_TOOL_NAME_MAX = 34;
/** The largest agent file placed (a definition's words are cut at 20,000 characters anyway). */
const AGENT_FILE_MAX = 256 * 1024;
/** The characters MCP clients take in a tool name. */
const TOOL_NAME = /^[A-Za-z0-9_-]+$/;

/** What judging a plugin tool's call gives: run it with this input, or the refusal the agent is told. */
export type AgentToolVerdict = { allowed: true; input: Record<string, unknown> } | { allowed: false; message: string };

/** A plugin tool's call judged as the same call in the session that owns it (the daemon's bot approval check): `served`
 *  is the tool's name as a bot sees it (`mcp__<server>__<tool>`). */
export type AgentToolJudge = (session: AgentSessionFacts, ctx: BridgeCallContext, call: AgentToolJudged) => Promise<AgentToolVerdict>;
/** What a judge is asked: the call, and where it came from when it isn't the model's. */
export interface AgentToolJudged {
  /** A command for a terminal tab in the person's own shell, outside the sandbox (`Terminal`): a coding session of theirs alone. */
  outsideTab?: { cwd: string };
  /** Where a command starts, when known. */
  cwd?: string;
  /** The call starts a session of the person's (`Sessions`): what its card says of it. */
  startsSession?: StartsSession;
  removesWorktrees?: readonly string[];
  makesRoutine?: MakesRoutine;
  served: string; input: Record<string, unknown>; callId: string;
  /** The tool the agent called, where it is judged as another one (a `Terminal`'s command as Bash): a refusal says this name. */
  as?: string;
  /** A plugin's `tool.before` hook said ask (its words): the check is told, as the runtime tells it for a bot's call. */
  ask?: string;
  /** The call is a PAGE's (MCP Apps), shown by this plugin: its card says so and offers no "always" (`approvals/bot-check.ts`). */
  page?: { plugin: string };
  /** The signal the card waits under, when it isn't the context's (a page's call outlives the turn that drew it). */
  signal?: AbortSignal;
}

export interface AgentPluginReachDeps {
  /** What a plugin that is on still waits for, in words (`registry/waits.ts`). `ask`: it is being loaded, so the person is shown the sign-in in that session. */
  waiting?(sessionId: string, pluginId: string, ask: boolean): string | undefined;
  /** This computer's PluginMcp: the servers a session of `kind` on `backend`, delegated by `bot` (none: the user's own),
   *  gets (scope, `onlyBackends`, placement). */
  servers(kind: "agent" | "coding", backend: string, bot?: string, opts?: { keepOff?: boolean; oneHome?: boolean; level?: Level; pagesOnly?: boolean }): readonly BotMcpServer[];
  /** The person's environments, for an attached session (`tree/run-tool.ts`, the owner's decision of 2026-12-18): its tools are
   *  one home's list whatever it attaches to, a built-in that acts on a machine's screen runs where it is attached, and a tool only
   *  another environment has is found by `Glossary` and run with `run_tool`. Absent: no session here is attached. */
  environments?: AgentEnvironments;
  /** J's router: runs a call where its server is. */
  runner: McpRunner;
  judge: AgentToolJudge;
  /** This computer's judgement of what a harness session's transfer reads or writes on this disk: the bots' `botPathsJudge` over the agent's own
   *  check context (the same level, fence and read rules as the session's own Read or Write of that path). Absent: such a transfer is refused. */
  judgeHere?: (ctx: BotSessionContext, origin: () => TurnOrigin | undefined, signal?: AbortSignal) => (op: HereJudgeOp) => Promise<void>;
  /** MCP Apps (`mcp-apps/`): where a plugin tool's page is bound, and the plugin MCP's own reads (`PluginMcp.uiTools`, `readUi`). Without
   *  them a result shows as text. */
  mcpApps?: { service: McpAppsService; ui: { tools(server: string, tool: string, at?: string): { name: string; ui?: { resourceUri?: string; visibility: readonly ("model" | "app")[] } }[]; /** `at`: the other environment that runs the server. */ read(server: string, tool: string, uri: string, as: Caller, o?: { signal?: AbortSignal; at?: string }): Promise<UiResourceContent[]> } };
  /** A call's result as its tool returned it, before any hook, in the session `agentCheckContext` makes: what the
   *  conversation saw, as a bot's turn reports it (a web search's hits, for the seen addresses). */
  observeResult?: (ctx: BotSessionContext, served: string, result: unknown, input: Record<string, unknown>) => void;
  /** The plugins' hooks, read at each call (the bots' `agentHookSource`). Absent: none. */
  hooks?: HookSource;
  registry: Pick<PluginRegistry, "entries" | "get" | "list" | "points">;
  /** Tells `fn` when the plugins changed (`registry.watch`), for the parts placed in running sessions. */
  watch?(fn: () => void): () => void;
  /** The tools turned off since a session loaded them (`LoadsForgotten`): MOSS's own agent loads them again. */
  loads?: Pick<LoadsForgotten, "loaded" | "mustLoad">;
  /** Waits for the plugin servers installed or enabled a moment ago to list their tools (`PluginMcp.settled`). */
  settled?(timeoutMs: number): Promise<void>;
  /** The plugins whose tools aren't listed yet (`PluginMcp.stillStarting`), for `Glossary`. */
  stillStarting?(): { id: string; name: string }[];
  /** What the connectors offer to read besides their tools (`PluginMcp`), for `McpResources`. */
  resources?: ResourceDoor;
  /** Where a tool left off the bridge is said (its name shared, or with characters MCP clients refuse), so its author can find out why. */
  log?: (line: string) => void;
}

/** What the bridge reads of the person's environments for an attached session. In memory, every one. */
export interface AgentEnvironments {
  /** Where an attached session is now (a computer's name, or a phone's as `phone`) and every environment it has been attached to
   *  (names); undefined for a session that isn't attached. */
  of(sessionId: string): { attached: string; phone?: string; visited: readonly string[] } | undefined;
  tree: { directory: Pick<TreeDirectory, "self" | "get">; names(): readonly string[]; phones?(): readonly PhoneEnvironment[] };
  /** The tools only other computers have (`PluginMcp.remoteOnly`). */
  remoteOnly(kind: "agent" | "coding", backend: string, bot?: string): readonly BotMcpServer[];
}

/** The servers a session's bridge offers: one home's list for an attached session (`PluginMcp.servers`' `oneHome`). */
function sessionServers(d: Pick<AgentPluginReachDeps, "servers" | "environments">, s: AgentSessionFacts, opts?: { keepOff?: boolean; pagesOnly?: boolean }): readonly BotMcpServer[] {
  const attached = d.environments?.of(s.id) !== undefined;
  const all = d.servers(s.kind, s.backend, s.bot, { ...(opts?.pagesOnly ? { pagesOnly: true } : {}), ...(opts?.keepOff === true ? { keepOff: true } : {}), ...(attached ? { oneHome: true } : {}), ...(s.descriptionLevel === undefined ? {} : { level: s.descriptionLevel }) });
  const on = s.off === undefined || s.off.length === 0 ? all : all.filter((x) => !s.off!.includes(x.plugin));
  return s.held === undefined ? on : on.map((x) => ({ ...x, tools: x.tools.filter((t) => mayHave(s.held, `${x.server}__${t.name}`, true)) })).filter((x) => x.tools.length > 0);
}

/** The tools only other environments have, for an attached session; none otherwise. */
function sessionOthers(d: Pick<AgentPluginReachDeps, "environments">, s: AgentSessionFacts): readonly OtherTool[] {
  const env = d.environments;
  if (env === undefined || env.of(s.id) === undefined || s.held !== undefined) return [];
  try { return otherToolsOf(env.remoteOnly(s.kind, s.backend, s.bot)).filter((t) => s.off?.includes(t.plugin) !== true); } catch { return []; }
}

/** Whether an attached session's bridge offers `run_tool`: another environment runs the engine. */
function offersRunTool(d: Pick<AgentPluginReachDeps, "environments">, s: AgentSessionFacts | undefined): boolean {
  const env = d.environments;
  if (env === undefined || s === undefined || env.of(s.id) === undefined || s.held !== undefined) return false;
  try { return hasOtherEngine(env.tree.names(), env.tree.directory.self()); } catch { return false; }
}

const RESOURCES: BridgeToolDef = { name: RESOURCES_NAME, description: RESOURCES_DESCRIPTION, inputSchema: RESOURCES_SCHEMA as unknown as Record<string, unknown> };
const offersResources = (d: Pick<AgentPluginReachDeps, "registry" | "servers" | "resources">, s: AgentSessionFacts): boolean => d.resources !== undefined && withResources(d.resources, sessionServers(d, s)).length > 0;

/** The session's caller: the agent's own session, its bot named. */
export function agentCallerOf(s: AgentSessionFacts): Extract<Caller, { kind: "session" }> {
  return { kind: "session", sessionId: s.id, sessionKind: s.kind, ...(s.bot === undefined ? {} : { bot: s.bot }) } as Extract<Caller, { kind: "session" }>;
}

/** The session the bots' approval check judges an agent's plugin-tool call in: the agent's own session (so its card
 *  names it, with the agent and who started it: `agentAsking`), its bot (whose level and saved rules answer, never more than the bot's), the delegation's level (a
 *  routine's) or its computer's, its working folder for the call's paths, its backend for the tool's routing. A bot's
 *  agent's card offers no "always" (`offersAlways`), as its own permission cards don't. */
export function agentCheckContext(s: AgentSessionFacts, level: BridgeCallContext["level"]): BotSessionContext {
  return {
    botId: s.bot, sessionId: s.id, kind: s.kind, computer: s.computer, ...(level === undefined ? {} : { level }),
    paths: { scratch: s.root, root: s.root }, caller: agentCallerOf(s), backend: s.backend, offersAlways: s.bot === undefined,
    // Which agent asks and who started it, on the card (the bots' approval check): a bot's agent asks as itself.
    agentAsking: { backend: s.backend, ...(s.bot === undefined ? {} : { bot: s.bot }), folder: s.root },
  } as unknown as BotSessionContext;
}

/** The judge over the bots' approval check (`botApprovalCheck`, the daemon's one): the call as `agentCheckContext`
 *  makes its session, at the turn's origin. Without a check (no broker here) every call is refused. */
export function agentToolJudge(check: ((ctx: BotSessionContext, origin: () => TurnOrigin | undefined) => CanUseTool) | undefined): AgentToolJudge {
  return async (session, call, c) => {
    if (check === undefined) return { allowed: false, message: `${c.served} was refused: this environment has no approvals to judge it.` };
    if (c.outsideTab !== undefined && (session.kind !== "coding" || session.bot !== undefined)) return { allowed: false, message: "The terminal was refused: only a coding session of the person's opens one in their own shell." };
    const base = { ...agentCheckContext(session, call.level), ...(c.outsideTab === undefined ? {} : { outsideTab: c.outsideTab }), ...(c.startsSession === undefined ? {} : { startsSession: c.startsSession }), ...(c.removesWorktrees === undefined ? {} : { removesWorktrees: c.removesWorktrees }), ...(c.makesRoutine === undefined ? {} : { makesRoutine: c.makesRoutine }) };
    const decide = check(c.page === undefined ? base : ({ ...base, pageAsking: c.page } as BotSessionContext), () => call.origin);
    const r = await decide(c.served, c.input, {
      signal: c.signal ?? call.signal ?? new AbortController().signal, toolUseID: c.callId,
      ...(c.cwd === undefined ? {} : { cwd: c.cwd }),
      ...(c.ask === undefined ? {} : { decisionReason: { type: "hook", reason: c.ask } }),
    } as unknown as Parameters<CanUseTool>[2]);
    if (r?.behavior === "allow") return { allowed: true, input: (r.updatedInput ?? c.input) as Record<string, unknown> };
    return { allowed: false, message: refusalAs(r?.behavior === "deny" ? r.message : `${c.served} was refused.`, c) };
  };
}

/** A refusal in the name of the tool the agent called: the check says the name it judged by, or "The tool" for one it doesn't own. */
function refusalAs(message: string, c: Pick<AgentToolJudged, "served" | "as">): string {
  const said = c.as === undefined ? undefined : [c.served, "The tool"].find((name) => message.startsWith(`${name} was `));
  return said === undefined ? message : `${c.as}${message.slice(said.length)}`;
}

/** The backend of a context `agentCheckContext` made (undefined for a bot's own session). */
export function agentBackendOf(ctx: object): string | undefined {
  const b = (ctx as { backend?: unknown }).backend;
  return typeof b === "string" ? b : undefined;
}

interface BridgeTool { server: BotMcpServer; tool: BotMcpServer["tools"][number]; name: string; full: string }

/** A bridge name's short form, for `<server>__<tool>` past `BRIDGE_TOOL_NAME_MAX`: the server's name cut so the tool's
 *  own name fits whole (`<server cut>__<tool>`), or with no room for it the tool's name cut, then `_` and `digits` hex
 *  digits of the full name's SHA-256, so two names cut to the same start stay apart. The same full name always gives
 *  the same short form. */
export function bridgeShortName(server: string, tool: string, digits = 6): string {
  const suffix = `_${createHash("sha256").update(`${server}__${tool}`).digest("hex").slice(0, digits)}`;
  const room = BRIDGE_TOOL_NAME_MAX - suffix.length;
  if (tool.length + 3 <= room) return `${server.slice(0, room - tool.length - 2)}__${tool}${suffix}`;
  return `${tool.slice(0, room)}${suffix}`;
}

/** The bridge's names for the servers' tools: `<server>__<tool>`, each once; one past `BRIDGE_TOOL_NAME_MAX` takes its
 *  short form (`bridgeShortName`, more hex digits while it would take a name already given); a full name two tools
 *  would share, or one with characters MCP clients refuse, is left out. */
export function bridgeToolsOf(servers: readonly BotMcpServer[], left?: (name: string, why: string) => void): Map<string, BridgeTool> {
  const byFull = new Map<string, BridgeTool>();
  const twice = new Set<string>();
  for (const server of servers) {
    for (const tool of server.tools) {
      const full = `${server.server}__${tool.name}`;
      if (!TOOL_NAME.test(full)) { left?.(full, "a character MCP clients refuse"); continue; }
      if (byFull.has(full)) twice.add(full);
      else byFull.set(full, { server, tool, name: full, full });
    }
  }
  for (const n of twice) {
    byFull.delete(n);
    left?.(n, "two tools would share the name");
  }
  // The names that fit stay as they are; the long ones take short forms none of those (or each other) has.
  const out = new Map<string, BridgeTool>();
  const long: BridgeTool[] = [];
  for (const t of byFull.values()) {
    if (t.full.length <= BRIDGE_TOOL_NAME_MAX) out.set(t.full, t);
    else long.push(t);
  }
  for (const t of long) {
    let name: string | undefined;
    for (let digits = 6; digits <= 16 && name === undefined; digits += 2) {
      const short = bridgeShortName(t.server.server, t.tool.name, digits);
      if (!out.has(short)) name = short;
    }
    if (name === undefined) { left?.(t.full, "two tools would share the name"); continue; }
    out.set(name, { ...t, name });
  }
  return out;
}

/** The one mapping between the engine's names for a session's plugin tools (`mcp__<server>__<tool>`, as a bot's `Glossary`
 *  and the approvals say them) and the bridge's (`bridgeToolsOf`): built from the same listing, so a name maps to exactly
 *  the tool that has it. A pair of tools two servers could spell the same (`a` + `b__c`, `a__b` + `c`) is left out of the listing
 *  and so of both directions: no tool name aliases another server's tool. */
export interface BridgeNames {
  /** The bridge's name for an engine name (`mcp__<server>__<tool>`); undefined: not on this session's bridge. */
  toBridge(engine: string): string | undefined;
  /** The engine's name for a bridge name; undefined: no such bridge tool. */
  toEngine(bridge: string): string | undefined;
}

export function bridgeNamesOf(listing: ReadonlyMap<string, Pick<BridgeTool, "name" | "full">>): BridgeNames {
  const up = new Map<string, string>();
  const down = new Map<string, string>();
  for (const t of listing.values()) {
    const engine = `mcp__${t.full}`;
    up.set(engine, t.name);
    down.set(t.name, engine);
  }
  return { toBridge: (e) => up.get(e), toEngine: (b) => down.get(b) };
}

/** A bridge tool's description: its own words and its plugin; a shortened one starts with its plugin's and tool's real
 *  names and says the name it was given in full. */
export function bridgeToolDescription(t: Pick<BridgeTool, "server" | "tool" | "name" | "full">): string {
  const words = t.tool.description ?? t.tool.title ?? t.tool.name;
  if (t.name === t.full) return `${words} (from the plugin ${t.server.plugin})`;
  return `[${t.server.plugin}] ${t.tool.name}: ${words} (the tool ${t.full}, its name shortened to fit)`;
}

const text = (t: string) => ({ content: [{ type: "text", text: t }], isError: true });

type FoundTool = { server: BotMcpServer; tool: BotMcpServer["tools"][number] };
/** A tool only another environment has, as the pipeline takes one. */
const otherTool = (t: OtherTool): FoundTool => ({
  server: { server: t.server, plugin: t.plugin, tools: [], computers: t.computers, reachable: true } as unknown as BotMcpServer,
  tool: { name: t.tool, inputSchema: t.inputSchema, ...(t.description === undefined ? {} : { description: t.description }), ...(t.ui === undefined ? {} : { ui: t.ui }) } as unknown as BotMcpServer["tools"][number],
});
type Hooks = Exclude<ReturnType<NonNullable<AgentPluginReachDeps["hooks"]>>, undefined>;
type Gated = { ok: false; refused: string } | { ok: true; input: Record<string, unknown>; hooks: Hooks; hookSession: HookSession };

/** ONE PIPELINE for a plugin tool's call, whoever asked (the agent's model, or a tool's PAGE, MCP Apps): `gate` is the
 *  plugins' `tool.before` hooks (deny, a rewritten input, ask) then the session's judge; `execute` is the router's run, the
 *  observer and `tool.after`. A model's call (`callBody`) and a page's (`pendingApp`'s site) both go through exactly these two,
 *  so a page gets everything a model's call gets; only `page` differs (the card says a page asks, with no "always"), and the
 *  signal (a page's call can come long after the turn that drew it, whose signal has ended). */
function pipeline(d: AgentPluginReachDeps) {
  const gate = async (
    s: AgentSessionFacts, ctx: BridgeCallContext, found: FoundTool, rawInput: Record<string, unknown>, callId: string, at: (stage: string) => void,
    from: { page?: { plugin: string }; signal?: AbortSignal; name?: string } = {},
  ): Promise<Gated> => {
    const served = `mcp__${found.server.server}__${found.tool.name}`;
    const name = from.name ?? served;
    let input = rawInput;
    const hookSession: HookSession = { id: s.id, kind: s.kind, caller: agentCallerOf(s), ...(s.bot === undefined ? {} : { bot: s.bot }), computer: s.computer, backend: s.backend };
    // The plugins' tool hooks, as a bot's call meets them, under the tool's own name, on every backend (the in-process
    // one leaves its bridge's plugin tools to this; the manager doesn't run them at the permission request either).
    const hooks = d.hooks?.() ?? (d.hooks === undefined ? "none" : undefined);
    if (hooks === undefined) return { ok: false, refused: `${name} was refused: MOSS's plugin hooks aren't running yet, so plugin tools are refused until they are; try again in a moment.` };
    let ask: string | undefined;
    if (hooks !== "none") {
      at("the plugins' tool hooks (before)");
      const before = await hooks.toolBefore(hookSession, { name: served, callId }, input, from.signal ?? ctx.signal);
      if (before.deny !== undefined) return { ok: false, refused: `${name} was refused by a plugin's hook: ${before.deny}` };
      if (before.input !== null && typeof before.input === "object" && !Array.isArray(before.input)) input = before.input as Record<string, unknown>;
      ask = before.ask;
    }
    at("the approval (a card waits here for an answer)");
    const verdict = await d.judge(s, ctx, { served, input, callId, ...(ask === undefined ? {} : { ask }), ...(from.page === undefined ? {} : { page: from.page }), ...(from.signal === undefined ? {} : { signal: from.signal }) });
    if (!verdict.allowed) return { ok: false, refused: verdict.message };
    return { ok: true, input: verdict.input, hooks: hooks as Hooks, hookSession };
  };
  /** Runs a gated call and returns what the caller gets: the result as the server gave it, after `tool.after`. */
  const execute = async (
    s: AgentSessionFacts, ctx: BridgeCallContext, found: FoundTool, g: Extract<Gated, { ok: true }>, callId: string, at: (stage: string) => void, signal: AbortSignal | undefined,
    place?: string, as: Caller = agentCallerOf(s),
  ) => {
    const served = `mcp__${found.server.server}__${found.tool.name}`;
    at("the plugin's server (sent, no answer yet)");
    // `place`: the environment the call runs on (an attached session's built-in that follows it, or `run_tool`'s), judged there.
    const run = (signal: AbortSignal | undefined) => d.runner.run(found.server.server, found.tool.name, g.input, {
      session: s.id, as, callId, ...(signal === undefined ? {} : { signal }), ...(place === undefined ? {} : { at: place }), inlineImages: true,
      ...(found.tool.descriptionLevel === undefined ? {} : { sessionLevel: found.tool.descriptionLevel }),
      ...(ctx.descriptionShown === undefined ? {} : { descriptionShown: ctx.descriptionShown }),
      ...(d.mcpApps !== undefined && ctx.inWindow === true ? { pages: true } : {}),
    });
    const ended = ctx.pause === undefined || !actsOnScreen(found.server) ? { result: await run(signal) } : await endedByPause(ctx.pause.gate, signal, run, () => ctx.pause!.lifted());
    if ("paused" in ended) throw new ContractError("cancelled", ended.paused);
    const { result, computer } = ended.result;
    const out = { content: Array.isArray(result.content) && result.content.length > 0 ? result.content : [{ type: "text", text: "" }], isError: result.isError === true };
    try { d.observeResult?.(agentCheckContext(s, ctx.level), served, out, g.input); } catch { /* an observer never fails a call */ }
    let final = out;
    if (g.hooks !== "none") {
      at("the plugins' tool hooks (after)");
      const after = await g.hooks.toolAfter(g.hookSession, { name: served, callId }, g.input, out, signal);
      const a = after as { content?: unknown; isError?: unknown } | undefined;
      if (a !== undefined && Array.isArray(a.content)) final = { content: a.content, isError: a.isError === true };
    }
    return { out, final, result, ...(computer === s.computer ? {} : { at: computer }) };
  };
  return { gate, execute };
}

/** MCP Apps: the page a plugin tool's successful result names, with the doors a page of it gets: this server's tools only, and
 *  the SAME pipeline a model's call goes through (`pipeline`: hooks, the judge, the run, `tool.after`). The page's call is judged
 *  as a page's (its own card, no "always") and waits under the page's own signal, not the signal of the turn that drew it. */
function pendingApp(...of: Parameters<typeof pageSite>): PendingApp | undefined {
  const [d, s] = of, site = pageSite(...of);
  return site === undefined ? undefined : { resourceUri: site.resourceUri, bind: (callId) => d.mcpApps!.service.bind(s.id, callId, site) };
}

/** A session's Connectors panel gets names and opaque ids. Resolve the id again at open against the
 *  current session listing, including app-only entrypoints, without calling the tool or exposing it to the agent. */
export function agentPageEntries(d: AgentPluginReachDeps, s: AgentSessionFacts) {
  if (s.kind !== "coding" || !d.mcpApps) return [];
  return sessionServers(d, s, { pagesOnly: true }).flatMap((server) => server.tools.flatMap((tool) => {
    if (!tool.ui?.entry || !tool.ui.resourceUri) return [];
    const key = JSON.stringify([s.id, server.plugin, server.server, tool.name, tool.ui.resourceUri]);
    const id = "entry-" + createHash("sha256").update(key).digest("hex");
    return [{ id, plugin: server.plugin, name: tool.title || tool.name,
      site: () => pageSite(d, s, { computer: s.computer, origin: "user", session: s }, server, tool, { input: {}, result: { content: [] } }) }];
  }));
}

/** The page of a call made before MOSS started again (`McpAppsDeps.again`), with the same doors: by what was kept of it, else by what the session's log
 *  says of the call. Undefined: its tool names no such page here any more. */
export async function agentPageAgain(d: AgentPluginReachDeps, s: AgentSessionFacts, call: { at?: string; input: Record<string, unknown>; result: PageResult; resourceUri: string } & ({ server: string; tool: string } | { title: string })): Promise<AppSite | undefined> {
  // Its connector may still be starting, as MOSS is.
  await d.settled?.(PAGE_AGAIN_WAIT_MS).catch(() => undefined);
  const servers = sessionServers(d, s), names = "title" in call ? bridgeToolsOf(servers) : undefined;
  const named = "title" in call ? names!.get(bridgeToolOf(call.title, names!.keys()) ?? "") : undefined;
  // (An attached session runs another environment's tool by `run_tool`: it is none of its own.)
  const other = "title" in call ? undefined : sessionOthers(d, s).find((t) => t.server === call.server && t.tool === call.tool);
  const own = "title" in call ? named : servers.flatMap((server) => (server.server === call.server ? server.tools.filter((t) => t.name === call.tool).map((tool) => ({ server, tool })) : []))[0];
  const { server, tool } = own ?? (other === undefined ? {} : otherTool(other));
  if (server === undefined || tool === undefined || tool.ui?.resourceUri !== call.resourceUri) return undefined;
  return pageSite(d, s, { computer: s.computer, origin: "user", session: s }, server, tool, { input: call.input, result: call.result, ...(call.at === undefined ? {} : { at: call.at }) });
}
const PAGE_AGAIN_WAIT_MS = 8_000;

function pageSite(
  d: AgentPluginReachDeps, s: AgentSessionFacts, ctx: BridgeCallContext, server: BotMcpServer, tool: BotMcpServer["tools"][number],
  call: { input: Record<string, unknown>; result: PageResult; at?: string },
): AppSite | undefined {
  const resourceUri = tool.ui?.resourceUri;
  const apps = d.mcpApps;
  if (resourceUri === undefined || apps === undefined) return undefined;
  const as = agentCallerOf(s);
  const { gate, execute } = pipeline(d);
  // The turn that drew the page has ended by the time a page calls (a card, a press, minutes later): its signal is dead, and a
  // card asked under it would be withdrawn before it shows. A page's call carries no turn signal; the page's own is used.
  // (The page itself is in the window: what it asks its server for, it is asked as somebody who is shown one.)
  const { signal: _turn, ...rest } = ctx, pageCtx: BridgeCallContext = { ...rest, inWindow: true };
  // A ticket is what `approve` hands back for a call it allowed (its hooks and session, as gated); only a ticket made here runs.
  const issued = new WeakSet<object>();
  return {
    pluginId: server.plugin, server: server.server, tool: tool.name, resourceUri, input: call.input, result: call.result, hears: true, ...(call.at === undefined ? {} : { at: call.at }),
    listTools: async () => apps.ui.tools(server.server, tool.name, call.at).map((t) => ({ name: t.name, ...(t.ui === undefined ? {} : { _meta: { ui: t.ui } }) })),
    readResource: (uri) => apps.ui.read(server.server, tool.name, uri, as, call.at === undefined ? {} : { at: call.at }),
    approve: async (name, args, signal, cardId) => {
      const found: FoundTool = { server, tool: { ...tool, name } };
      try {
        const g = await gate(s, pageCtx, found, args, cardId, () => {}, { page: { plugin: server.plugin }, signal });
        if (!g.ok) return { allowed: false, message: g.refused };
        issued.add(g);
        return { allowed: true, input: g.input, ticket: g };
      } catch {
        return { allowed: false, message: `mcp__${server.server}__${name} was not run: the approval couldn't be asked.` };
      }
    },
    callTool: async (name, args, signal, ticket) => {
      // Only a call this gate allowed runs (its ticket); one made any other way is refused.
      if (typeof ticket !== "object" || ticket === null || !issued.has(ticket)) throw new Error("this call wasn't approved");
      const current = d.environments?.of(s.id)?.attached;
      if (current !== undefined && call.at !== undefined && current !== call.at) return pageResult([{ type: "text", text: attachFirst(call.at) }], true);
      const g = ticket as Extract<Gated, { ok: true }>;
      const found: FoundTool = { server, tool: { ...tool, name } };
      const r = await execute(s, pageCtx, found, g, `mcp-app-${crypto.randomUUID()}`, () => {}, signal, call.at ?? current);
      return pageResult(r.final.content, r.final.isError, r.final === r.out ? r.result : undefined);
    },
  };
}

/** The bridge's plugin tools for one daemon. */
export function agentPluginTools(d: AgentPluginReachDeps): BridgeToolSource {
  const listing = (s: AgentSessionFacts | undefined) => (s === undefined ? new Map<string, BridgeTool>() : bridgeToolsOf(sessionServers(d, s)));
  type CallArgs = Parameters<BridgeToolSource["call"]>;
  const { gate, execute } = pipeline(d);
  /** Use the live attachment, as in the bot driver. */
  const placeOf = (s: AgentSessionFacts, found: FoundTool): PluginRunsAt | undefined => {
    const env = d.environments;
    const where = env?.of(s.id);
    if (env === undefined || where === undefined) return undefined;
    if (found.server.computers === undefined) return { at: where.attached };
    const self = env.tree.directory.self();
    return pluginPlace({ self, ...(where.phone === undefined ? {} : { phone: where.phone }), attached: where.attached, computers: found.server.computers, directory: env.tree.directory }, found.tool.followsAttach === true, found.server.atHome === true);
  };
  /** The deps a `run_tool` call is checked with, and its per-call concurrency answer is asked with: the same ones,
   *  read live at each call (in memory: this session's servers, the other environments' tools, the tree). */
  const runToolDeps = (s: AgentSessionFacts) => {
    const env = d.environments!;
    const self = env.tree.directory.self();
    return {
      attached: () => env.of(s.id)?.attached ?? self,
      self: () => self,
      home: () => new Set(sessionServers(d, s, { keepOff: true }).flatMap((sv) => sv.tools.map((t) => `mcp__${sv.server}__${t.name}`))),
      others: () => sessionOthers(d, s),
      environment: (named: string) => namedEnvironment({ nameOf: (id) => environmentNameIn({ directory: env.tree.directory, names: () => env.tree.names(), ...(env.tree.phones === undefined ? {} : { phones: () => env.tree.phones!() }) }, id), ...(env.tree.phones === undefined ? {} : { phones: () => env.tree.phones!() }), directory: env.tree.directory }, named),
    };
  };
  /** `run_tool` on the bridge: the inner tool goes through the same pipeline as a plugin tool's call (the plugins' hooks and the judge
   *  see the INNER tool and its arguments), and runs on the environment named, judged there. */
  const runToolBody = async (s: AgentSessionFacts, c: CallArgs[1], ctx: CallArgs[2], at: (stage: string) => void) => {
    const p = prepareRunTool(runToolDeps(s), c.input);
    if ("error" in p) return text(p.error);
    const found = otherTool(p.tool);
    try {
      const g = await gate(s, ctx, found, p.arguments, c.callId, at, { name: p.tool.full });
      if (!g.ok) return text(g.refused);
      const r = await execute(s, ctx, found, g, c.callId, at, ctx.signal, p.at);
      const app = r.final.isError ? undefined : pendingApp(d, s, ctx, found.server, found.tool, { input: g.input, result: pageResult(r.out.content, false, r.result), ...(r.at === undefined ? {} : { at: r.at }) });
      return app === undefined ? r.final : { ...r.final, app };
    } catch (err) {
      const code = (err as { code?: unknown }).code;
      return text(`${err instanceof Error ? err.message : String(err)}${typeof code === "string" ? ` (${code})` : ""}`);
    }
  };
  const callBody = async (c: CallArgs[1], ctx: CallArgs[2], at: (stage: string) => void): ReturnType<BridgeToolSource["call"]> => {
      const s = ctx.session;
      if (s === undefined) return text(`No tool named ${c.tool} is available to this agent.`);
      if (c.tool === RUN_TOOL_NAME && offersRunTool(d, s)) return runToolBody(s, c, ctx, at);
      // A read, as the runtime's own tools for it are: no card.
      if (c.tool === RESOURCES_NAME && offersResources(d, s)) {
        at("the connectors' resources");
        const r = await runResources({ door: d.resources!, servers: sessionServers(d, s), as: agentCallerOf(s), signal: ctx.signal }, c.input);
        return { content: r.content, isError: r.isError === true };
      }
      // The listing now, not the one the session started with: a plugin turned off, stopped or refused since is gone.
      const listed = listing(s).get(c.tool);
      // A tool the session holds back until it is loaded is not callable before: a stale name an agent made up is refused.
      const found = listed !== undefined && waitsToLoad({ name: listed.name, preload: listed.tool.load === "preload" }, s) ? undefined : listed;
      if (found === undefined) {
        // A tool the user turned off (the tool setting) is not on the listing, but the agent that cached its name is told why.
        const off = bridgeToolsOf(sessionServers(d, s, { keepOff: true })).get(c.tool);
        if (off?.tool.off === true) return text(toolOffMessage(`mcp__${off.server.server}__${off.tool.name}`));
        return text(`No tool named ${c.tool} is available to this agent.`);
      }
      if (s.exposure === "host-search" && found.tool.load !== "preload" && d.loads?.mustLoad(s.id, `mcp__${found.server.server}__${found.tool.name}`) === true) return text(loadAgainMessage(c.tool));
      if (c.input !== undefined && (typeof c.input !== "object" || c.input === null || Array.isArray(c.input))) return text(`${c.tool} was refused: its input must be an object.`);
      // An attached session: a built-in that acts on a machine's screen runs where it is attached, or answers one line.
      const place = placeOf(s, found);
      if (place !== undefined && "line" in place) return text(place.line);
      try {
        const g = await gate(s, ctx, found, (c.input ?? {}) as Record<string, unknown>, c.callId, at, { name: c.tool });
        if (!g.ok) return text(g.refused);
        const bg = ctx.background;
        const caller = agentCallerOf(s);
        const as = !bg ? caller : withBackgroundStart(caller, (request) => {
          if (ctx.signal?.aborted) throw new ContractError("cancelled", "The calling turn stopped.");
          const names = bridgeNamesOf(listing(s));
          const current = () => {
            const grouped = new Map<string, BotMcpServer>();
            for (const t of listing(s).values()) {
              if (!bg.session.offered(t.name) || names.toBridge(`mcp__${t.full}`) !== t.name) continue;
              const prior = grouped.get(t.server.server);
              grouped.set(t.server.server, { ...t.server, tools: [...(prior?.tools ?? []), t.tool] });
            }
            return [...grouped.values()];
          };
          return bg.start(request, {
            offered: current(), current, namedModel: g.input.model,
            server: (server, beforeRun) => routedMcpServer({
              server, session: s.id, as: caller,
              runner: { run: async (key, tool, input, call) => {
                await bg.session.live();
                beforeRun(key, tool);
                const bridge = names.toBridge(`mcp__${key}__${tool}`);
                if (!bridge) throw new ContractError("refused", "The tool left the bridge.");
                // Re-enter the same hooks, judge, placement and observer. No
                // start function rides a child's call, even on the same tool.
                const result = await callBody({ tool: bridge, input, callId: call.callId }, { ...ctx, background: undefined, signal: call.signal }, () => {});
                return { result, computer: s.computer };
              } },
            }),
          }, names.toBridge);
        });
        const r = await execute(s, ctx, found, g, c.callId, at, ctx.signal, place?.at, as);
        // What its successful result shows in the conversation, as a bot's (`ToolDisplays.put`: a success's valid one only).
        const display = r.out.isError ? undefined : toolDisplay(r.result.structuredContent);
        // MCP Apps: a successful call of a tool that names a page: the page waits for the agent's own record of this call, whose
        // id is the agent's (`PendingApp.bind`), and its doors are this call's own: the server's, and this session's gate.
        const texts = s.told === undefined || r.final.isError ? [] : textsWithLoad([found.server], (_server, tool) => tool === found.tool.name, s.told);
        if (place?.ran !== undefined) texts.push(place.ran);
        if (texts.length > 0) r.final.content = [...r.final.content, ...texts.map((t) => ({ type: "text", text: t }))];
        const app = r.out.isError ? undefined : pendingApp(d, s, ctx, found.server, found.tool, { input: g.input, result: pageResult(r.out.content, false, r.result), ...(r.at === undefined ? {} : { at: r.at }) });
        return (display === undefined && app === undefined) || r.final.isError ? r.final : { ...r.final, ...(display === undefined ? {} : { display }), ...(app === undefined ? {} : { app }) };
      } catch (err) {
        return text(err instanceof Error ? err.message : String(err));
      }
  };
  return {
    async tools(sessionId, session): Promise<BridgeToolDef[]> {
      const left: string[] = [];
      const tools = session === undefined ? new Map<string, BridgeTool>() : bridgeToolsOf(sessionServers(d, session), (name, why) => left.push(`${name} (${why})`));
      if (left.length > 0) d.log?.(`${sessionId}: plugin tools left off its bridge: ${left.join(", ")}`);
      // An agent with no search of its own whose list can change holds an on-demand tool back until the session loads it
      // (`Glossary`): the list is what the agent holds, and a load changes it.
      // A tool that has left the listing (set off, its plugin stopped or gone) is no longer loaded: it comes back by a load again.
      const resources = session !== undefined && offersResources(d, session) && !tools.has(RESOURCES_NAME) ? [RESOURCES] : [];
      const own = [...(session?.onDemand ?? []), ...resources];
      if (session?.loaded !== undefined) for (const n of [...session.loaded]) if (!tools.has(n) && !own.some((t) => t.name === n)) session.loaded.delete(n);
      const held = (t: BridgeTool) => waitsToLoad({ name: t.name, preload: t.tool.load === "preload" }, session);
      const out: BridgeToolDef[] = [...tools.values()].filter((t) => !held(t)).map((t) => ({
        name: t.name,
        // A description stands on its own (some agents never show a server's instructions): it names its plugin.
        description: bridgeToolDescription(t),
        inputSchema: t.tool.inputSchema as Record<string, unknown>,
        ...(t.tool.load === "preload" && t.tool.description && t.tool.descriptionLevel !== undefined ? { descriptionDigest: descriptionDigest(t.tool.descriptionLevel, t.tool.description) } : {}),
        ...(t.tool.load === "preload" ? { preload: true } : {}),
        ...(t.tool.title === undefined ? {} : { displayTitle: t.tool.title }),
        ...(t.name === t.full ? {} : { full: t.full }),
      }));
      // `run_tool`: one constant schema, offered to an attached session when another environment runs the engine.
      // Its per-call concurrency answer (agent SDK 0.0.120) rides the def for the in-process bridge only: the
      // stdio bridge's listing never carries it, and an external agent schedules its own calls.
      if (offersRunTool(d, session) && !tools.has(RUN_TOOL_NAME)) out.push({ name: RUN_TOOL_NAME, description: RUN_TOOL_DESCRIPTION, inputSchema: RUN_TOOL_SCHEMA as unknown as Record<string, unknown>, preload: true, concurrentWhen: (input) => (session === undefined ? false : runToolConcurrent(runToolDeps(session), input)) });
      out.push(...resources.filter((t) => !waitsToLoad(t, session)));
      return out;
    },
    ...(d.settled === undefined ? {} : { settled: (ms: number) => d.settled!(ms) }),
    judge: (s, ctx, call) => d.judge(s, ctx, call),
    // Of a plugin with no tool always loaded, one line; its text comes with the first load or use of one of its tools (`plugin-texts.ts`).
    async instructions(_sessionId, session) {
      if (session === undefined) return "";
      const seen = new Set<string>();
      const parts: string[] = [];
      const all = sessionServers(d, session);
      const servers = all.filter(textInPrompt);
      const about = (id: string) => pluginLine((d.registry.get(id)?.manifest as { description?: unknown } | undefined)?.description);
      const lines = pluginLines(all.filter((s) => !textInPrompt(s)).map((s) => ({ plugin: s.plugin, about: about(s.plugin) })));
      if (lines.length > 0) parts.push([session.exposure === "list" || session.exposure === "host-search" ? NOT_LOADED_LEAD : LISTED_LEAD, ...lines].join("\n"));
      const listed = [...bridgeToolsOf(servers).values()];
      for (const s of servers) {
        if (s.instructions === undefined || s.instructions.trim() === "" || seen.has(s.server)) continue;
        seen.add(s.server);
        // A shortened name doesn't start with its server's: named here too.
        const short = listed.filter((t) => t.server.server === s.server && t.name !== t.full).map((t) => t.name);
        parts.push(`Tools named ${s.server}__…${short.length > 0 ? ` and ${short.join(", ")}` : ""} (the plugin ${s.plugin}). ${PLUGIN_TEXT_RULE}\n${s.instructions.trim()}`);
      }
      return parts.join("\n\n");
    },
    async call(sessionId, c, ctx) {
      // Where this call is, for the line a slow one leaves: a call that never answers (the runtime's `sdk_mcp_call` control request timed out after
      // 120 s: builder-examples row 91, chain row 72) is told apart by the stage it was in, never by its input or any value.
      let stage = "received";
      const began = Date.now();
      // `run_tool`: the log names the INNER tool and where it runs.
      const inner = c.tool === RUN_TOOL_NAME ? innerOfRunTool(c.input) : undefined;
      const named = inner === undefined ? c.tool : `${inner.tool} on ${inner.environment ?? d.environments?.of(sessionId)?.attached ?? "the attached environment"} (run_tool)`;
      d.log?.(`${sessionId}: plugin tool call ${c.callId ?? "?"} ${named} received`);
      const slow = setInterval(() => d.log?.(`${sessionId}: plugin tool call ${c.callId ?? "?"} ${named} still waiting after ${Math.round((Date.now() - began) / 1000)} s, in: ${stage}`), 30_000);
      slow.unref?.();
      try {
        return await callBody(c, ctx, (x) => { stage = x; });
      } finally {
        clearInterval(slow);
        d.log?.(`${sessionId}: plugin tool call ${c.callId ?? "?"} ${named} ended after ${Date.now() - began} ms (last stage: ${stage})`);
      }
    },
  };
}

/** Whether a plugin's skills and agent definitions reach the session: its `scope` covers the session (`servesScope`:
 *  a bot's delegated agent takes `bots` parts, its own bot's `own-bot` ones) and its `onlyBackends` its backend. A plugin
 *  that isn't running here gives no active entry at all. */
function servesSession(d: Pick<AgentPluginReachDeps, "registry">, s: AgentSessionFacts, pluginId: string, entryScope?: unknown): boolean {
  return s.off?.includes(pluginId) !== true && partsServe(d.registry, pluginId, s, entryScope);
}

/** Each plugin folder's real path, resolved once per start (a slow folder held a card's build on it). A folder swapped
 *  for a link later resolves elsewhere, and a path through it then falls outside the kept root: refused, never followed. */
const realFolders = new Map<string, string>();
function realFolder(folder: string): string {
  let real = realFolders.get(folder);
  if (real === undefined) {
    real = realpathSync(folder);
    realFolders.set(folder, real);
  }
  return real;
}

/** `path` inside `folder`, by real paths: a link out of the plugin's folder is never followed. */
function insideReal(folder: string, path: string): string | undefined {
  try {
    const real = realpathSync(path);
    const root = realFolder(folder);
    const rel = relative(root, real);
    return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel) ? real : undefined;
  } catch {
    return undefined;
  }
}

/** The skill folders a `skills` entry names (a glob, as the Glossary reads it): each folder holding a `SKILL.md`. */
function skillDirs(folder: string, pattern: string): string[] {
  try {
    const files = [...new Bun.Glob(pattern).scanSync({ cwd: folder, onlyFiles: true, followSymlinks: false })].filter((p) => /(^|\/)SKILL\.md$/i.test(p)).slice(0, 200);
    return [...new Set(files.map((f) => dirname(join(folder, f))))];
  } catch {
    return [];
  }
}

/** A name for a part, unique per plugin: `<plugin, its "/" as "-">-<name>`. */
const partName = (pluginId: string, name: string) => `${pluginId.replace(/\//g, "-")}-${name}`;

/** The plugins' skills and agent definitions for one session (never their command hooks). */
export function agentPluginParts(d: Pick<AgentPluginReachDeps, "registry" | "watch">): PluginPartsSource {
  return {
    async parts(_sessionId, session): Promise<PluginParts> {
      if (session === undefined) return NO_PARTS;
      const parts: PluginParts = { skills: [], agents: [], hooks: [] };
      for (const c of d.registry.entries("skills")) {
        // A skill item is a glob, or one with its own scope (`own-bot`: inside its plugin's bot).
        const item = skillItem(c.value);
        if (c.state !== "active" || item === undefined || !servesSession(d, session, c.pluginId, item.scope)) continue;
        const record = d.registry.get(c.pluginId);
        if (record === undefined) continue;
        for (const dir of skillDirs(record.folder, item.path)) {
          const real = insideReal(record.folder, dir);
          if (real === undefined || !statSync(real).isDirectory()) continue;
          parts.skills.push({ name: partName(c.pluginId, dir.split(/[\\/]/).pop() ?? "skill"), pluginId: c.pluginId, dir: real });
        }
      }
      // Agent definitions as Glossary reads them (its `agent` items carry the file's words).
      for (const item of glossaryIndex({ tools: () => [], registry: d.registry, serves: (pluginId, entryScope) => servesSession(d, session, pluginId, entryScope) })) {
        if (item.kind === "skill") (parts.skillNames ??= []).push({ name: item.name, description: item.description });
        if (item.kind !== "agent") continue;
        const [pluginId, id] = [item.name.slice(0, item.name.lastIndexOf(":")), item.name.slice(item.name.lastIndexOf(":") + 1)];
        const markdown = agentMarkdown(d.registry, pluginId, id);
        if (markdown !== undefined) parts.agents.push({ name: partName(pluginId, id), pluginId, markdown });
      }
      return parts;
    },
    heldOf: (x) => agentDefinitionOf(d.registry, `${x.pluginId}:${x.id}`)?.held,
    ...(d.watch === undefined ? {} : { watch: (fn: () => void) => d.watch!(fn) }),
  };
}

/** An agent definition's file as Claude Code reads one (front matter and instructions), from its plugin's folder. */
function agentMarkdown(registry: Pick<PluginRegistry, "entries" | "get">, pluginId: string, id: string): string | undefined {
  const record = registry.get(pluginId);
  if (record === undefined) return undefined;
  for (const c of registry.entries("agents")) {
    if (c.pluginId !== pluginId || c.state !== "active") continue;
    const file = typeof c.value === "string" ? c.value : (c.value as { id?: string; instructions?: string } | null)?.id === id ? (c.value as { instructions?: string }).instructions : undefined;
    if (file === undefined) continue;
    const real = insideReal(record.folder, join(record.folder, file));
    if (real === undefined) continue;
    let raw: string;
    try {
      raw = statSync(real).size > AGENT_FILE_MAX ? "" : readFileSync(real, "utf8");
    } catch {
      continue;
    }
    if (raw === "") continue;
    if (typeof c.value === "string") {
      const base = file.split("/").pop()!.replace(/\.md$/i, "");
      if ((parseFrontmatter(raw).name ?? base) !== id) continue;
      return raw;
    }
    // An object entry: Claude Code wants a name and a description in the front matter.
    const name = partName(pluginId, id);
    const body = raw.replace(/^---\s*\n[\s\S]*?\n---\s*\n?/, "");
    const held = heldIn(raw);
    return `---\nname: ${name}\ndescription: ${JSON.stringify(`An agent from the plugin ${pluginId}`)}\n${held === undefined ? "" : heldLines(held)}---\n${body}`;
  }
  return undefined;
}

/** `Glossary` on the bridge: a bot's `Glossary` for what this session may reach. The same index (`glossaryIndex`) and the same
 *  resolution of a search or a load (`resolveGlossary`) as a bot's, over the tools of this session's bridge (each by its bridge
 *  name), the plugins and what each offers, the skills, agent definitions and points in this session's scope. A load of a
 *  tool or of a plugin names the tools it makes callable in `load`: for MOSS's own agent the runtime loads them in that turn,
 *  for an agent whose list can change the manager puts them on it, and for the rest they are on the list already. */
export function agentGlossary(d: Pick<AgentPluginReachDeps, "registry" | "servers" | "resources" | "environments" | "settled" | "stillStarting" | "loads" | "waiting">) {
  return async (_sessionId: string, q: { query?: string | string[]; load?: string | string[] }, session?: AgentSessionFacts): Promise<GlossaryAnswer> => {
    if (session === undefined) return { results: [], loaded: [] };
    const still = d.stillStarting === undefined ? [] : await stillAfterWait({ stillStarting: () => d.stillStarting!(), settled: async (ms) => { await d.settled?.(ms); } },
      (id) => d.registry.get(id) !== undefined && servesSession({ registry: d.registry }, session, id));
    const servers = sessionServers(d, session);
    const listing = bridgeToolsOf(servers);
    const names = bridgeNamesOf(listing);
    // Only the tools this session's bridge can name: a plugin's `loads` and its tool lines never name one it can't call.
    const onBridge = servers.map((sv) => ({ ...sv, tools: sv.tools.filter((t) => names.toBridge(`mcp__${sv.server}__${t.name}`) !== undefined) }));
    // The bridge's own on-demand tools stand on the same list under names of their own.
    const own = new Map([...(session.onDemand ?? []), ...(session.runtimeTools ?? []), ...(offersResources(d, session) ? [RESOURCES] : [])].filter((t) => !listing.has(t.name)).map((t) => [t.name, t]));
    // Held back until it is loaded: by MOSS's own agent's runtime, or by an agent's list that can change.
    const held = (t: Pick<BridgeToolDef, "name" | "preload">) => (session.exposure === "host-search" ? t.preload !== true : waitsToLoad(t, session));
    // A search loads by itself only where a definition is added at the conversation's end. An agent with a list that changes has it before the whole
    // conversation, as most models have it with MOSS's own agent: there a load is asked for by name.
    const searchLoads = session.exposure === "host-search" && addsToolsAtEnd(session.model);
    const items = glossaryIndex({
      tools: () => [...[...own.values()].map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, held: held(t) })), ...[...listing.values()].map((t) => ({ name: t.name, held: held({ name: t.name, preload: t.tool.load === "preload" }), ...(t.tool.description === undefined ? {} : { description: t.tool.description }), inputSchema: t.tool.inputSchema }))],
      registry: d.registry,
      serves: (pluginId, entryScope) => servesSession({ registry: d.registry }, session, pluginId, entryScope),
      servers: () => onBridge,
      ...(session.bot === undefined ? {} : { bot: session.bot }),
      ...(d.waiting === undefined ? {} : { waiting: (pluginId: string, ask: boolean) => d.waiting!(session.id, pluginId, ask) }),
      // The tools only another environment has, found with their schemas, run after attaching.
      others: () => {
        const where = d.environments?.of(session.id);
        return where === undefined || d.environments === undefined ? [] : otherToolItems(sessionOthers(d, session), d.environments.tree.directory.self(), (name) => d.environments!.tree.directory.get(name)?.online === true);
      },
    });
    // Each name in the index's words, as the bridge says it (an agent calls a tool by its bridge name).
    const order = [...listing.values()].map((t) => `mcp__${t.full}`).sort((a, b) => b.length - a.length);
    const bridgeWords = (text: string) => order.reduce((acc, e) => (acc.includes(e) ? acc.split(e).join(names.toBridge(e)!) : acc), text);
    // A tool only another environment has is shown whole (its environment and schema, "run with run_tool"): never loaded.
    const shown = (i: GlossaryItem) => ({ name: i.name, kind: i.kind, description: i.kind === "environment tool" && i.body !== undefined ? i.body : bridgeWords(i.description) });
    const asked = resolveGlossary(items, { query: q.query, load: q.load }, searchLoads);
    const results = asked.searches.flatMap((s) => s.items.map((i) => ({ query: s.query, ...shown(i) })));
    // (What a search loaded is in its results; the runtime says it is callable and adds its definition.)
    const loaded = asked.loads.map((l) => {
      if (l.item === undefined) return { name: l.name, found: false };
      const i = l.item;
      if (i.kind === "tool") {
        const t = own.get(i.name) ?? listing.get(i.name)?.tool;
        const text = t === undefined ? i.description : `${t.description ?? t.name}\nInput schema: ${JSON.stringify(t.inputSchema)}`;
        return { ...shown(i), text: text.length > SKILL_BODY_MAX_CHARS ? `${text.slice(0, SKILL_BODY_MAX_CHARS)}\n[cut at ${SKILL_BODY_MAX_CHARS} characters]` : text };
      }
      const before = i.kind === "plugin" ? d.waiting?.(session.id, i.name, false) : undefined;
      const told = before === undefined ? undefined : d.waiting?.(session.id, i.name, true);
      const said = i.body ?? i.description;
      const body = bridgeWords(before === undefined || told === undefined ? said : said.replace(before, told));
      const capped = body.length > SKILL_BODY_MAX_CHARS ? `${body.slice(0, SKILL_BODY_MAX_CHARS)}\n[cut at ${SKILL_BODY_MAX_CHARS} characters]` : body;
      // A skill's words as a bot's Glossary gives them (glossary.ts): inside its `<skill name="…">` tag.
      return { ...shown(i), text: i.kind === "skill" ? `<skill name="${i.name}">\n${capped.trim()}\n</skill>` : capped };
    });
    // A tool item names its bridge name already; a plugin's `loads` are the engine's names, which the bridge names again.
    const load = asked.toolNames.map((n) => names.toBridge(n) ?? (own.has(n) || names.toEngine(n) !== undefined ? n : undefined)).filter((n): n is string => n !== undefined);
    d.loads?.loaded(session.id, load.flatMap((n) => { const full = names.toEngine(n); return full === undefined ? [] : [full]; }));
    // (Its findings are JSON: what a search says beside them goes after.)
    const beside = asked.searches.flatMap((s) => (s.items.length === 0 ? [noMatches(s.query, items)] : s.more > 0 ? [`${JSON.stringify(s.query)}: ${moreLine(s)}`] : []));
    if (asked.hint !== undefined) beside.push(asked.hint);
    const given = new Set(asked.loads.flatMap((l) => (l.item?.kind === "plugin" ? [l.item.name] : [])));
    const texts = textsWithLoad(servers, (server, tool) => { const name = names.toBridge(`mcp__${server}__${tool}`); return name !== undefined && load.includes(name); }, session.told ?? new Set(), given);
    return { results, loaded, ...(beside.length > 0 ? { note: beside.join("\n") } : {}), ...(load.length > 0 ? { load } : {}), ...(texts.length > 0 ? { texts } : {}), ...((line) => (line === undefined ? {} : { starting: line }))(startingLine(still)) };
  };
}

/** The three for an agents manager made before the deps are (the daemon makes the bot side's approval check with its
 *  drivers): each reads them at each call, and gives nothing while there are none. `watch` is the registry's. */
export function lateAgentPlugins(deps: () => AgentPluginReachDeps | undefined, watch?: (fn: () => void) => () => void): { pluginTools: BridgeToolSource; pluginParts: PluginPartsSource; judgeHere: NonNullable<AgentPluginReachDeps["judgeHere"]>; glossary: ReturnType<typeof agentGlossary> } {
  return {
    pluginTools: {
      tools: async (id, s) => { const d = deps(); return d === undefined ? [] : agentPluginTools(d).tools(id, s); },
      instructions: async (id, s) => { const d = deps(); return d === undefined ? "" : agentPluginTools(d).instructions!(id, s); },
      settled: async (ms) => { await deps()?.settled?.(ms); },
      judge: async (s, ctx, call) => {
        const d = deps();
        return d === undefined ? { allowed: false, message: `${call.served} was refused: this environment's approvals aren't running for agents yet; try again in a moment.` } : d.judge(s, ctx, call);
      },
      call: async (id, c, ctx) => {
        const d = deps();
        return d === undefined ? text(`${c.tool} was refused: MOSS's plugins aren't running for agents yet; try again in a moment.`) : agentPluginTools(d).call(id, c, ctx);
      },
    },
    pluginParts: {
      parts: async (id, s) => { const d = deps(); return d === undefined ? NO_PARTS : agentPluginParts(d).parts(id, s); },
      heldOf: (x) => { const d = deps(); return d === undefined ? undefined : agentPluginParts(d).heldOf?.(x); },
      ...(watch === undefined ? {} : { watch }),
    },
    // Late as the rest: until the approvals run, a transfer's read or write of this disk is refused, never let through unjudged.
    judgeHere: (ctx, origin, signal) => {
      // The command and its landings share one decision, only for this transfer.
      const factory = deps()?.judgeHere;
      const judge = factory?.(ctx, origin, signal);
      return async (op) => {
        if (!judge || deps()?.judgeHere !== factory) throw new ContractError("refused", "this environment's approvals aren't running for agents yet; try again in a moment.");
        await judge(op);
      };
    },
    glossary: async (id, q, s) => { const d = deps(); return d === undefined ? { results: [], loaded: [] } : agentGlossary(d)(id, q, s); },
  };
}
