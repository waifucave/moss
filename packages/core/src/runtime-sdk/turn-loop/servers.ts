// The in-process MCP servers a bot's session gets (spec §6.7): the core tools under their plain names, and every
// plugin's MCP server as `mcp__<server>__<Tool>`, each call routed by lane J's MCP router to the computer that runs it.
// Owner: lane A.
//
// * **Core tools** (`SendMessage`, `ListAgents` from lane D; `Agent`, `TaskStop` from lane K; `Glossary` here) come
//   in lane K's neutral `CoreToolDef` shape and are served by one in-process server, `moss_core`, whose tools the
//   model sees under their plain names (the SDK's `toolNames`), preloaded (`anthropic/alwaysLoad`) unless `load` says on-demand.
// * **Plugin MCP servers** are served by one in-process server each, under the server's own name, so a tool reads
//   `mcp__<server>__<Tool>`. Each call goes to `McpRouter.run` (J's `node.mcp.run`) as the session, with its call id
//   and the lease epoch; the router picks the computer, strips the `computer` and `saveTo` fields, and saves files.
//   A tool the manifest marks `preload` is loaded up front; the rest are on-demand, found through `Glossary`.
// * The runtime's own copies of these names (`TaskStop`, `SendMessage`, `ListAgents`, `Agent`) are never offered to a
//   bot's session (driver.ts leaves them out of `tools`), so the plain names never collide.
import { pageResult, type PageResult } from "../../mcp-apps/bridge";
import type { Caller, Level } from "@waifucave/moss-protocol";
import type { McpSdkServerConfigWithInstance, WinterMcpServerInstance } from "@waifucave/clover-agent-sdk";
import { isContractError } from "../../contracts/common";
import type { ToolUi } from "../../computers/mcp";
import type { HereJudge } from "../../tree/here-judge";
import type { PluginRunsAt } from "../../tree/route";
import type { CopyPoint } from "./copied-chat";
import { actsOnScreen, endedByPause, type ActGate } from "./held-acts";
import { descriptionDigest } from "./description-by-level";

/** A core tool in lane K's neutral shape (`agents/tools.ts`, `bots/tools.ts`). */
export interface CoreToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** The tool changes nothing (no write, send, start or stop): listed with `readOnlyHint`, so the runtime runs its calls of one round together. */
  readOnly?: boolean;
  /** `on-demand`: not loaded with every message; found and loaded through `Glossary`. Left out: always loaded. */
  load?: "on-demand";
  /** Agent SDK 0.0.120: a PER-CALL concurrency answer for this tool (`McpSdkServerConfig.concurrentCalls`, keyed by
   *  this tool's name on its server): a synchronous pure function of one call's input, in memory only, returning
   *  exactly `true` only when THAT call may run beside the round's other calls. `coreToolsServer` asks it for the
   *  server's config and never lets a throw or any other answer out as concurrent. A scheduling statement only:
   *  it never marks the tool read-only anywhere (no `readOnlyHint` is listed for it). Only `run_tool` carries one
   *  today (`tree/run-tool.ts`), because whether its call may run beside others depends on the inner tool it names. */
  concurrentWhen?: (input: unknown) => boolean;
  /** `signal`: the runtime's abort of this call (the user's stop, a pause, the turn's end), for a tool whose work can
   *  be stopped part way (the Windows Bash and PowerShell). A tool may ignore it. */
  run(input: unknown, extra?: { signal?: AbortSignal; callId?: string; /** For `Fork`: the step of the conversation it is called in. */ point?: CopyPoint }): Promise<CoreToolResult>;
}

/** A core tool's result. `endTurn`: the runtime's turn ends once this call's result is in, and the driver goes on at
 *  once in a new runtime turn led by `note`, inside the same host turn (lane C's `RequestAccess`: the sandbox a grant
 *  widened only takes when the runtime opens again). */
export interface CoreToolResult {
  text: string;
  isError: boolean;
  /** Pictures after the text, as MCP `image` items (base64 PNG and the like): the model sees each as an image
   *  (`AppScreenshot`; the item-10 probe pins an image item reaching the model's input). */
  images?: readonly { data: string; mimeType: string }[];
  meta?: Record<string, unknown>;
  /** The same answer as fields, for a caller that reads them (a script tool): MCP `structuredContent`. The model reads `text`. */
  fields?: Record<string, unknown>;
  endTurn?: { note: string };
}

/** The core tools' server name; never a plugin's (plugin ids can't hold `_`). */
export const CORE_TOOLS_SERVER = "moss_core";

/** One MCP tool as the MCP host lists it (lane J's `McpToolDef`), with its loading (§6.7). */
export interface BotMcpTool {
  name: string;
  description?: string;
  /** Only on a local tool with a description selected by level. Never in the model's schema. */
  descriptionLevel?: Level;
  inputSchema: { type: "object"; [k: string]: unknown };
  /** `preload` is always visible; `on-demand` is found and loaded through `Glossary` (the default). */
  load?: "preload" | "on-demand";
  /** The user turned it off (the tool setting): only a listing made to say why a call is refused carries it; no model is
   *  ever offered it. */
  off?: true;
  /** The tool's own title, for the conversation and result-save cards. Never in the model listing or permission key. */
  title?: string;
  /** MCP Apps: the page this tool names (its `_meta.ui`), when it has one. */
  ui?: ToolUi;
  /** The owning computer's listing marks this tool read-only (`annotations.readOnlyHint`, reduced to that one
   *  word; `computers/mcp-listing.ts`'s `botServer` carries it from a remote listing). It decides only whether a
   *  `run_tool` call naming this tool may run beside a round's other calls (`tree/run-tool.ts`): a tool registered
   *  as a session's own still lists no annotation, as before. */
  annotations?: { readOnlyHint?: boolean };
  /** A built-in tool that acts on its own machine's screen (a bundled plugin that brings a native helper: computer use): an
   *  attached session's call runs on the environment it is attached to, by that environment's engine and helper, under its
   *  rules; the schema is the one loaded at the start (`PluginMcp.servers`, `oneHome`). On a phone this tool can broker a built-in tab from home. */
  followsAttach?: true;
}

/** A plugin's MCP server as the session sees it (lanes B and D's host, J's placement). */
export interface BotMcpServer {
  /** The server's name: its tools are `mcp__<server>__<Tool>`. */
  server: string;
  /** The plugin that contributes it. */
  plugin: string;
  instructions?: string;
  tools: readonly BotMcpTool[];
  /** The computers it runs on, for a local server. */
  computers?: readonly string[];
  reachable?: boolean;
  /** Home has it too (`PluginMcp.remoteOnly`): one of the person's own apps, here for the other computers that have it. */
  home?: true;
  /** Used only from the session's own environment (`computers/plugin-place.ts`): its calls run there, wherever the session is attached. */
  atHome?: true;
}

/** Lane J's MCP router (`ComputerNode.mcp`, `McpRouter.run`), as the driver calls it. */
export interface McpRunner {
  /** `at`: the computer a local server's call runs on (`McpCallContext.at`): an attached session names it itself. */
  run(server: string, tool: string, input: Record<string, unknown>, ctx: { session: string; as: Caller; callId: string; epoch?: number; signal?: AbortSignal; here?: HereJudge; sessionLevel?: Level; descriptionShown?: string; at?: string; inlineImages?: boolean; /** Who asks can be shown a tool's page, now (`McpCallContext.pages`). */ pages?: boolean }): Promise<{ result: { content: unknown[]; isError?: boolean; structuredContent?: unknown; _meta?: unknown }; computer: string }>;
}

function text(t: string, isError: boolean): { content: unknown[]; isError: boolean } {
  return { content: [{ type: "text", text: t }], isError };
}

/** How long the agent runtime waits on one call of these servers (an SDK server's `timeout`; with none it gives up after
 *  2 minutes and the bot is told the call failed, whatever the call was waiting for): the longest a timer holds (about
 *  24.8 days), so the runtime never gives up on a call first. A call can wait for a person (RequestAccess's card, which
 *  on a person's own turn waits for their answer) and, on Windows, for the sandbox before its command (an account being
 *  reset, the profile grant), then for the command's own limit (`BASH_MAX_TIMEOUT_MS`); each of those waits has its own
 *  end (the answer, the person's stop, which withdraws the card and aborts the call, its own bound), and a plugin tool's
 *  call has the plugin host's (`PLUGIN_CALL_MAX_TIMEOUT_MS`). The bot then gets that tool's own result, never the
 *  runtime's "timed out" while the card stays open or the command runs on. */
export const SERVER_CALL_LIMIT_MS = 2_147_483_647;

/** The core tools as one in-process server, each under its plain name. */
export function coreToolsServer(tools: () => readonly CoreToolDef[]): McpSdkServerConfigWithInstance {
  const initial = tools();
  const toolNames: Record<string, string> = {};
  // Agent SDK 0.0.120 (`McpSdkServerConfig.concurrentCalls`, keyed by the server's own tool name): each tool that
  // carries a per-call answer (`CoreToolDef.concurrentWhen`) declares one here. The answer is asked again here at
  // scheduling time, and only an exact `true` is concurrent: a throw, any other answer, or a tool that has since
  // gone from the list is serial, so a predicate that cannot answer never fails the call it was judging (the
  // runtime swallows the same way). The tools are read once, as `toolNames` is: a tool that joins the list later
  // reaches the runtime when its server is rebuilt, as its listing does.
  const concurrentCalls: Record<string, (input: unknown) => boolean> = {};
  for (const t of initial) {
    toolNames[t.name] = t.name;
    if (t.concurrentWhen === undefined) continue;
    concurrentCalls[t.name] = (input) => {
      try {
        return tools().find((d) => d.name === t.name)?.concurrentWhen?.(input) === true;
      } catch {
        return false;
      }
    };
  }
  const instance: WinterMcpServerInstance = {
    listTools: () => tools().map((t) => ({
      name: t.name, description: t.description, inputSchema: t.inputSchema,
      ...(t.readOnly === true ? { annotations: { readOnlyHint: true } } : {}),
      ...(t.load === "on-demand" ? {} : { _meta: { "anthropic/alwaysLoad": true } }),
    })),
    async callTool(name, args, extra) {
      const def = tools().find((t) => t.name === name);
      if (def === undefined) return text(`unknown tool: ${name}`, true);
      try {
        const callId = toolUseIdOf(extra as { _meta?: Record<string, unknown> } | undefined);
        const r = await def.run(args, extra?.signal === undefined && callId === undefined ? undefined : { ...(extra?.signal === undefined ? {} : { signal: extra.signal }), ...(callId === undefined ? {} : { callId }) });
        const images = (r.images ?? []).filter((i) => /^image\/[a-z0-9.+-]+$/i.test(i.mimeType) && /^[A-Za-z0-9+/=]+$/.test(i.data)).map((i) => ({ type: "image", data: i.data, mimeType: i.mimeType.toLowerCase() }));
        const out = text(r.text, r.isError);
        return { content: [...out.content, ...images], isError: out.isError, ...(r.fields === undefined ? {} : { structuredContent: r.fields }), ...(r.meta === undefined ? {} : { _meta: r.meta }) };
      } catch (err) {
        return text(err instanceof Error ? err.message : String(err), true);
      }
    },
  };
  return { type: "sdk", name: CORE_TOOLS_SERVER, instance, toolNames, timeout: SERVER_CALL_LIMIT_MS, ...(Object.keys(concurrentCalls).length > 0 ? { concurrentCalls } : {}) };
}

/** The key the agent runtime (0.0.93) puts the call's own id under in a tool call's `_meta`: the `tool_use_id` its
 *  PreToolUse hook saw, so a routed call carries the id its approval and its files are keyed by, whatever order a
 *  round's calls (whose hooks now start together) reach the server in. */
export const TOOL_USE_ID_META = "clover/toolUseId";

/** The call's id from `extra._meta`, or undefined when the runtime gave none. */
export function toolUseIdOf(extra: { _meta?: Record<string, unknown> } | undefined): string | undefined {
  const id = extra?._meta?.[TOOL_USE_ID_META];
  return typeof id === "string" && id !== "" ? id : undefined;
}

/** A plugin's MCP server as an in-process server whose calls lane J's router runs. */
export function routedMcpServer(o: {
  server: BotMcpServer;
  runner: McpRunner;
  session: string;
  as: Caller;
  epoch?: () => number | undefined;
  /** The session's approval level now, read at each call: a plugin server is told it in the call's `_meta`
   *  (`moss/level`). Left out or undefined: the call carries none. */
  level?: () => Level | undefined;
  /** Whether who asked, this turn, can be shown a tool's page (`mcp-apps/window-words.ts`): the server is told, live, at each call. */
  pages?: () => boolean;
  /** How a line of text in a result reads to this session (`sessions/file-by-id.ts`: an id beside each file it saved). */
  says?(line: string): string;
  /** Called once a routed call answers, with the computer that ran it. */
  onRan?(call: { server: string; tool: string; computer: string }): void;
  /** An attached session's say on where each call runs (`McpCallContext.at`), asked at each call: a computer by name, or the
   *  one line the agent gets instead when the environment it is attached to can't serve the tool (nothing runs). Undefined:
   *  the router picks, as before. `ran`: a line said after the answer, for a call that runs on another environment than the one in use. */
  place?(tool: string): PluginRunsAt | undefined;
  /** This computer's judgement for where the call saves files here (lane XC's C, the driver's). */
  here?(command: string, signal?: AbortSignal): HereJudge | undefined;
  /** Where a result's `structuredContent` waits, by call id, for the projector's `tool_result.display`
   *  (`ToolDisplays`, which keeps only a success's valid display). The runtime, and so the model, gets the content
   *  alone, as before. */
  displays?: { put(callId: string, result: { isError?: unknown; structuredContent?: unknown }): void; drop(callId: string): void };
  /** MCP Apps: a call that succeeded, by call id, with the tool and its input, so a tool that names a page can be bound to
   *  its page (`mcp-apps/`); a call that failed or was cancelled is dropped. */
  apps?: { /** What the model is told beside the result of a call that drew a page; undefined: it drew none, or there is nothing to do with it. */ put(callId: string, call: { tool: string; input: Record<string, unknown>; result: PageResult }): string | undefined; drop(callId: string): void };
  /** The pause, which ends a running computer use call (held-acts.ts); `lifted` as there. */
  pause?: { gate: ActGate; lifted(signal: AbortSignal | undefined): Promise<boolean> };
}): McpSdkServerConfigWithInstance {
  const { server } = o;
  const names = new Set(server.tools.map((t) => t.name));
  const shown = new Map<string, string>();
  const instance: WinterMcpServerInstance = {
    listTools: () => server.tools.map((t) => {
      if (t.load === "preload" && t.descriptionLevel !== undefined && t.description) shown.set(t.name, descriptionDigest(t.descriptionLevel, t.description));
      return {
        name: t.name,
        ...(t.description === undefined ? {} : { description: t.description }),
        inputSchema: t.inputSchema,
        ...(t.load === "preload" ? { _meta: { "anthropic/alwaysLoad": true } } : {}),
      };
    }),
    async callTool(name, args, extra) {
      if (!names.has(name)) return text(`unknown tool: ${name}`, true);
      // The runtime's own id for this very call (`_meta`, agent SDK 0.0.93): never inferred from arrival order.
      const callId = toolUseIdOf(extra) ?? `mcp-${crypto.randomUUID()}`;
      const epoch = o.epoch?.();
      const sessionLevel = o.level?.();
      const place = o.place?.(name);
      if (place !== undefined && "line" in place) return text(place.line, true);
      try {
        const here = o.here?.(`mcp__${server.server}__${name}`, extra?.signal);
        const run = (signal: AbortSignal | undefined) => o.runner.run(server.server, name, args, {
          session: o.session, as: o.as, callId, ...(epoch === undefined ? {} : { epoch }), ...(signal === undefined ? {} : { signal }),
          ...(here === undefined ? {} : { here }),
          ...(sessionLevel === undefined ? {} : { sessionLevel }),
          ...(shown.has(name) ? { descriptionShown: shown.get(name)! } : {}),
          ...(place === undefined ? {} : { at: place.at }),
          // A picture in the result reaches the model as the picture (a screenshot), here or from another environment.
          inlineImages: true,
          ...(o.pages?.() === true ? { pages: true } : {}),
        });
        const ended = o.pause === undefined || !actsOnScreen(server) ? { result: await run(extra?.signal) } : await endedByPause(o.pause.gate, extra?.signal, run, () => o.pause!.lifted(extra?.signal));
        if ("paused" in ended) {
          o.displays?.drop(callId);
          o.apps?.drop(callId);
          return text(ended.paused, true);
        }
        const { result, computer } = ended.result;
        o.onRan?.({ server: server.server, tool: name, computer });
        let page: string | undefined;
        // A call cancelled while it ran shows nothing: its result never reaches the conversation as a success.
        if (extra?.signal?.aborted === true) { o.displays?.drop(callId); o.apps?.drop(callId); }
        else {
          o.displays?.put(callId, result);
          if (result.isError === true) o.apps?.drop(callId);
          else page = o.apps?.put(callId, { tool: name, input: args as Record<string, unknown>, result: pageResult(result.content, false, result) });
        }
        const got = Array.isArray(result.content) && result.content.length > 0 ? result.content : [{ type: "text", text: "" }];
        const content = o.says === undefined ? got : got.map((c) => { const line = c as { type?: unknown; text?: unknown }; return line.type === "text" && typeof line.text === "string" && line.text.startsWith("Saved a") ? { ...line, text: o.says!(line.text) } : c; });
        const after = [page, place?.ran].filter((t): t is string => t !== undefined).map((t) => ({ type: "text", text: t }));
        return { content: after.length === 0 ? content : [...content, ...after], isError: result.isError === true };
      } catch (err) {
        // A call that failed, timed out or was cancelled: nothing of it waits to be shown.
        o.displays?.drop(callId);
        o.apps?.drop(callId);
        const msg = err instanceof Error ? err.message : String(err);
        return text(isContractError(err) ? `${msg} (${err.code})` : msg, true);
      }
    },
  };
  return { type: "sdk", name: server.server, instance, timeout: SERVER_CALL_LIMIT_MS };
}
