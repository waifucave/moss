// Plugins' own code served as MCP servers (`mcpServers` entries of `type: "host"`, spec §5.4, §6.7, §9.1), for a
// bot's session: their tools listed, placed and called through lane B's plugin host (`PluginHost.openMcp`). Owner:
// lane A. The web plugin's `mcp__moss__WebSearch` and `WebFetch` are the first such server.
//
// * **One channel per (plugin, server),** shared by every session: the caller is per request. Each `tools/call` goes
//   `as` the session's caller, so the plugin API calls the server makes while serving it act as that caller (R7); the
//   listing goes as the plugin. A channel that closed (a crash, a reload) is opened again at the next use, and a
//   request it left unanswered fails `closed`.
// * **The tools** are listed when the registry changes (`refresh`), each with its loading from the manifest (`preload`
//   or `on-demand`, `"*"` the default for the rest, on-demand when it says nothing). A server not listed yet isn't
//   offered; the MCP block reaches the conversation at the next turn once it is (driver.ts).
// * **Placement** (lane J's `McpRouter`): a `stdio` server, and a `host` one marked `perComputer`, is local: it runs on
//   the computers that tick it, and starts here only when this one does (fail closed with no tick list). Any other
//   only talks to the web and runs where the session does (remote), its tools taking J's optional `saveTo`. The router
//   runs a call here through `call`, and files it returns are saved by the router.
// * **stdio servers** open through lane J's launcher (`stdio`, the fenced process with the plugin's key files), and
//   are otherwise the same as host ones: listing, keys, scope, deferral and the prompt's `<mcp-server>` block. A
//   stopped plugin's server (crashed too often) keeps its last listing, and its calls answer why.
// * **Scope:** a server's own `scope`, else its plugin's, says whether bots get it (`both` by default).
// * **Names:** a bundled plugin's server (registry source `bundled`, top plugin `moss`) is keyed by its plain name
//   (`web`), so channels, ticks and listings stay apart by plugin and server, and today a session sees it under that
//   name: `mcp__web__WebSearch`. §5.3's `mcp__moss__…` waits on the agent runtime, which reserves `moss` for its
//   standing server (docs/research/2026-11-10-agent-sdk-host-tools-in-standing-server.md); `bundledServer` turns it
//   on. Then every bundled server is offered as that one name, a call to it finds its server by the tool's name, and a
//   tool name two bundled servers both give is refused for both, logged with both named, never first wins. Any other
//   plugin's server is served under the key `pluginMcpServerKey`: `<plugin id, its "/" as "-">-<server>`, a namespace
//   that round-trips through a tool name, so it can't take another's tools. A non-bundled server named like a reserved
//   name (`moss`, `moss_core`) or like any bundled plugin's server is refused and logged. Two servers that come to
//   the same key are refused and logged (never first wins): both of them, unless exactly one is bundled, which keeps
//   the key.
// * **Pages** (MCP Apps, `mcp-apps/`): a server may do less for a client that shows pages (GitHub's answers a write with a form to submit), so it
//   is told so per ASKER, never once for all: the current protocol says it on each request; an older server hears it in its greeting, so one that
//   has pages gets a second connection, without the word, for everybody who can't be shown one (a bot, an agent of a bot's, a routine, a phone's
//   turn). A server with no page has the one connection. The same goes for its list: `Listed.tools` as MOSS Code's sessions get it, `plain` for the rest.
// * **http servers** (a remote server the plugin names by url, a pasted MCP URL's included) open through the core's
//   own MCP client (`computers/http-mcp.ts`), to that url only; they only talk to the web, so they run where the
//   session does (remote), like a `host` server that isn't `perComputer`.
import type { Resource } from "./mcp-resources";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { topPluginIdOf, type Caller } from "@waifucave/moss-protocol";
import { OpenCalls } from "../../approvals/card-waits";
import { ContractError, Listeners, type Unsubscribe } from "../../contracts/common";
import { withoutCard } from "../../agent/mcp/connector-sign-in";
import { afterRunning, type WaitClock } from "../../clock/running-time";
import { hostProcessFor, isCrashStop, stopSaid, WHY_ON_PAGE, type McpChannel, type PluginHost } from "../../contracts/plugin-host";
import { listingKey, ownFiles, type KeptListings } from "./kept-listings";
import { START_RANK, type StartLine, type StartRank } from "../../plugin-host/start-line";
import type { Contribution, PluginRecord, PluginRegistry } from "../../contracts/plugin-registry";
import { NAMESPACE_RE, parseInterpolation } from "@waifucave/moss-plugin-sdk";
import { handedFile, dropOutputFiles, keepOutputFiles, mcpToolName, parseMcpToolName, placementFields, saveHandedFiles, type McpCaller, type McpFields, type McpResult, type McpServerPlacement, type McpToolDef, type ToolUi } from "../../computers/mcp";
import { CARD_LINE_MAX, CARD_LINE_META, COSTS_META, FIXED_META, INPUT_FILES_META, INPUT_SIZES_META, PRICE, PRICE_META, REFUSED_META, SENDS_META, SPEND_ASK, SPEND_META, inputRefs, priceLine, readInputFields, readSpend, sendsLine, withInputPaths, type ToolSpend } from "./plugin-extras";
import { isBundledMoss } from "../model-plugins/load";
import { macPart } from "../../registry/connector-list";
import { toolDisplayTitle, displayText } from "../tool-display";
import { hasPageEntry, hasUiMeta, showsPages, toolVisibilityOf, uiResourceUriOf } from "../../mcp-apps/resource";
import type { BotMcpServer, BotMcpTool, McpRunner } from "./servers";
import type { Level, PluginPlace, ToolAvailability } from "@waifucave/moss-protocol";
import { placeOf } from "../../computers/plugin-place";
import { toolOffMessage } from "../../approvals/tool-settings";
import { isConnectorServer } from "../../approvals/connector-tools";
import { scopeOf, servesBackend, servesScope, type PluginScope } from "./only-backends";
import { actsOnScreen } from "./held-acts";
import { DESCRIPTION_SHOWN_META, LEVEL_META, SESSION_META, descriptionAt, descriptionDigest, readDescriptionByLevel } from "./description-by-level";
import { blocking, during, point } from "../../loop-watch";
import type { ConnectorTasks } from "./connector-tasks";
import type { PluginWait } from "../../registry/waits";
import { CURRENT_PROTOCOL, currentParams, headerParams, isCurrentError, PARAM_HEADERS, paramHeaders, SERVER_INFO_META, UNSUPPORTED_VERSION } from "../../agent/mcp/current-protocol";

/** Whether a server's words say that a tool it listed isn't there any more. A remote server is listed once while the engine runs, for
 *  weeks, and its maker changes its tools when they like: that answer is the moment to ask it for its list again. */
const saysToolGone = (words: string): boolean => /unknown tool|no such tool|\btool \S{1,80} (not found|does not exist)\b|\b\S{1,80} tool has been removed\b/i.test(words.slice(0, 2_000));

/** The MCP protocol version the core asks for (the host's servers speak it: the web plugin's `PROTOCOL_VERSIONS`). */
export const PLUGIN_MCP_PROTOCOL_VERSION = "2025-06-18";
const CLIENT_INFO = { name: "moss", version: "1" };
/** How long a listing or the handshake may take. */
const LIST_TIMEOUT_MS = 30_000;
/** The waits after each failed listing before a server is listed again by itself (a computer too busy to answer in time at
 *  start): after the last one it stops trying by itself; the other triggers (`refresh`, `relist`, a plugin's tree) still list it. */
export const LIST_RETRY_MS: readonly number[] = [5_000, 15_000, 30_000, 60_000, 120_000, 300_000];
/** How long a tool call may take at most (the plugin host's own longest call). */
const CALL_TIMEOUT_MS = 10 * 60_000;
/** A call on the screen that was ended from here (`endOnScreen`), with what it answers. */
class EndedOnScreen extends Error {}
/** OpenSky's name for "this session is done with the screen". */
export const SCREEN_ENDED = "notifications/opensky/screen-ended";
/** How often a waiting request looks whether its channel closed (the channel says nothing when it does). */
const CLOSED_POLL_MS = 1_000;
/** How long a question about work that runs already may take. */
const ABOUT_TIMEOUT_MS = 60_000;
/** How long a server that stays silent when asked which protocol it speaks is waited for before it is greeted the older way too. */
const PROBE_QUIET_MS = 1_500;
/** The most an MCP block's instructions may hold (spec §6.1, "about 4 KB"). */
const INSTRUCTIONS_MAX_CHARS = 4_096;
const HELD_SWEEP_MS = 60_000;
/** How long a card waits for the plugin's sentence, and how many fixed cards are remembered at most. */
const CARD_LINE_TIMEOUT_MS = 5_000;
/** The same where the sentence says a price: the makers are asked one after another, and a card that spends money waits for what it costs. */
const PRICE_TIMEOUT_MS = 60_000;
/** How long a card waits for a look at the pictures its call names: one on a slow environment is then of a size nobody knows. */
const LOOK_TIMEOUT_MS = 10_000;
/** How long the answer of a stopped call that may have spent money is waited for: what the maker had already sent is kept. */
const PAID_ANSWER_MS = 20_000;
const FIXED_MAX = 256;
/** The most a tool call's result may hold, as JSON text; past it the content is cut and a marker added. */
export const RESULT_MAX_CHARS = 1_048_576;
/** The server every bundled plugin's tools are to be offered under (§5.3): `mcp__moss__WebSearch`, once the agent
 *  runtime lets a host add tools to its standing `moss` server (`PluginMcpOptions.bundledServer`). */
export const BUNDLED_SERVER = "moss";
/** Server names only the core owns, which no non-bundled plugin may serve under. */
const RESERVED_NAMES: readonly string[] = [BUNDLED_SERVER, "moss_core"];

/** How long a plugin whose tree changed in place waits for its host half to run the new code before its servers are
 *  listed again anyway. */
export const TREE_RELIST_WAIT_MS = 10_000;

/** How long a setting's changes gather before the servers that name it are listed again (one restart for a burst). */
export const MCP_RELIST_DEBOUNCE_MS = 500;

/** The `stdio` servers of a manifest whose command, arguments or environment name the setting or secret `key`
 *  (`${setting:key}`, `${secret:key}`, `${secretFile:key}`): the ones a change to it must start again. */
export function serversNamingSetting(manifest: unknown, key: string): string[] {
  const servers = ((manifest as { contributes?: { mcpServers?: unknown } } | undefined)?.contributes?.mcpServers ?? {}) as Record<string, unknown>;
  const out: string[] = [];
  for (const [name, raw] of Object.entries(servers)) {
    const s = raw as { type?: unknown; command?: unknown; args?: unknown; env?: unknown; url?: unknown; headers?: unknown; oauth?: { clientId?: unknown; clientSecret?: unknown } } | null;
    if (s === null || typeof s !== "object" || (s.type !== "stdio" && s.type !== "http")) continue;
    const fields = (v: unknown): unknown[] => (v !== null && typeof v === "object" ? Object.values(v as Record<string, unknown>) : []);
    const values = s.type === "http" ? [s.url, ...fields(s.headers), s.oauth?.clientId, s.oauth?.clientSecret]
      : [s.command, ...(Array.isArray(s.args) ? s.args : []), ...fields(s.env)];
    const names = values.some((v) => {
      if (typeof v !== "string") return false;
      const r = parseInterpolation(v);
      return r.ok && r.parts.some((p) => (p.kind === "setting" || p.kind === "secret" || p.kind === "secretFile") && p.key === key);
    });
    if (names) out.push(name);
  }
  return out;
}

/** The servers in a manifest that are the plugin's own half: it reads its settings itself, so any of them may decide which tools it has. */
export function hostServersOf(manifest: unknown): string[] {
  const servers = ((manifest as { contributes?: { mcpServers?: unknown } } | undefined)?.contributes?.mcpServers ?? {}) as Record<string, { type?: unknown } | null>;
  return Object.keys(servers).filter((name) => servers[name]?.type === "host");
}

/** The longest server key. */
export const SERVER_KEY_MAX = 64;

/** Whether `key` can name a server: a namespace (the driver's grammar, lower-case letters and digits joined by single
 *  hyphens, so never `__`), at most `SERVER_KEY_MAX` characters, and it comes back whole from a tool name
 *  (`parseMcpToolName(mcpToolName(key, tool))`), so approvals, saved rules and hooks see the server it is. */
export function isServerKey(key: string): boolean {
  if (key.length > SERVER_KEY_MAX || !NAMESPACE_RE.test(key)) return false;
  const parsed = parseMcpToolName(mcpToolName(key, "Tool"));
  return parsed !== null && parsed.server === key && parsed.tool === "Tool";
}

/** The key a plugin's `host` server is served under (settled with lane J, whose node checks a remote listing against
 *  it): a bundled plugin's server keeps its own `name`; any other's is `<plugin id with its "/" as "-">-<name>`. The
 *  name must already be a namespace (`NAMESPACE_RE`): nothing is escaped, so no two names map to one key by spelling.
 *  Undefined when the result can't name a server (`isServerKey`). The key is never parsed back: which plugin and server
 *  it is comes from the registry. A key two plugins reach by the hyphen (`acme` + `x-y`, `acme-x` + `y`), or one that is
 *  a bundled server's name or a reserved one, is refused for every claimant, here and in a remote listing. */
export function pluginMcpServerKey(pluginId: string, name: string, bundled = false): string | undefined {
  if (!NAMESPACE_RE.test(name)) return undefined;
  const key = bundled ? name : `${pluginId.replace("/", "-")}-${name}`;
  return isServerKey(key) ? key : undefined;
}
/** The note a cut result ends with. */
const TRUNCATED_NOTE = "[result truncated: it was over 1 MiB]";

interface HostServerEntry {
  type: "host" | "stdio" | "http";
  name?: string;
  tools?: Record<string, "preload" | "on-demand">;
  preloadWith?: string;
  instructions?: string;
  perComputer?: boolean;
  scope?: "bots" | "agents" | "both";
  place?: PluginPlace;
  /** A `stdio` server with a process of its own for each session that calls it. */
  process?: "session";
}

/** The most processes one such server has at once. Past it the one that has rested longest ends, and its session's next call starts another. */
export const SESSION_PROCESSES_MAX = 32;

/** How a tool is loaded when the person chose nothing for it: on demand, unless a plugin of MOSS's own tree says `preload` (computer use and the web search,
 *  which most conversations need). Any other plugin's `preload` is not followed: its tools would go with every message of every bot. */
function declaredLoad(bundled: boolean, loads: Record<string, "preload" | "on-demand">, tool: string): "preload" | "on-demand" {
  return bundled ? loads[tool] ?? loads["*"] ?? "on-demand" : "on-demand";
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** What this side of a channel answers when the server asks it something (`appAccess`): the capability it declares for it,
 *  and the answer to each `elicitation/create` that carries a question under that name. */
interface ChannelAsks {
  meta: string;
  version: number;
  /** What else this side takes, said beside the version. */
  takes?: Readonly<Record<string, boolean>>;
  answer(question: unknown): Promise<"accept" | "decline" | "cancel" | { accept: Record<string, unknown> }>;
  /** A notification that carries something under that name. */
  notice?(said: unknown, ask: (method: string, params: Record<string, unknown>) => Promise<unknown>): void;
  /** The channel is gone, and what was waited for with it. */
  gone?(): void;
}

/** The answer to a question about an app: the person's, or a refusal of the engine's own with the sentence the model reads for it
 *  (the interface's answer carries no words, so the sentence goes into the call's result: `withRefusals`). */
export type AppAccessReply = "accept" | "decline" | "cancel" | { refused: string } | { /** Yes, with what the server asked to know. */ accept: Record<string, unknown> };

/** The server's own words for a refusal, which name the person and their settings, or behind a locked screen nobody. */
const PERSON_REFUSED = /The person does not allow (?:OpenSky|you) to use [^\n]*? Nothing was done\. Go on without it, or tell them; they can change this in settings\.|The host did not allow this action while the Mac is locked\. Nothing was done\.|The Mac is locked, and this isn't allowed while it is\. Nothing was done\. Until it is unlocked you can still look at an app that is allowed then \(its window's picture and its menus\), press an item in its menus and open it; nothing inside a window can be read, clicked or typed in\. For anything else, ask the person to unlock the Mac\./g;

/** The server's words for an act that would have gone to one of MOSS's own windows, by its name. */
const OWN_WINDOW = /"moss[^"\n]*" is off limits: only the person works there\. Nothing was done\./gi;
/** What it can do instead, so that it doesn't press there again and again. */
export const OWN_WINDOW_LINE = "Trying it again won't help: that window shows the person this conversation. Click in another app's window, which also brings that app to the front for typing, or use the app with cua.getApp. If this window covers the place you need, ask the person in one line to move it, and go on elsewhere.";

/** A call's result with that said after the server's words, once. */
export function withOwnWindow(result: McpResult): McpResult {
  let said = false;
  const content = result.content.map((c) => {
    const text = (c as { type?: unknown; text?: unknown }).type === "text" ? (c as { text?: unknown }).text : undefined;
    if (said || typeof text !== "string") return c;
    const now = text.replace(OWN_WINDOW, (words) => (said ? words : (said = true, `${words} ${OWN_WINDOW_LINE}`)));
    return said ? { ...c, text: now } : c;
  }) as McpResult["content"];
  return said ? { ...result, content } : result;
}

/** A call's result with the engine's own refusals said as they are: in place of the server's words, which would blame the person;
 *  at the end when those words aren't in the result (a script may have caught them). */
export function withRefusals(result: McpResult, refusals: ReadonlySet<string>): McpResult {
  if (refusals.size === 0) return result;
  const line = [...refusals].join(" ");
  let said = false;
  const content = result.content.map((c) => {
    const text = (c as { type?: unknown; text?: unknown }).type === "text" ? (c as { text?: unknown }).text : undefined;
    if (typeof text !== "string") return c;
    const now = text.replace(PERSON_REFUSED, () => line);
    if (now === text) return c;
    said = true;
    return { ...c, text: now };
  }) as McpResult["content"];
  return { ...result, content: said ? content : [...content, { type: "text", text: line }] as McpResult["content"] };
}

/** A JSON-RPC client over one `McpChannel`, opened (and opened again after it closes) on demand. */
class ChannelClient {
  /** What the server said of `asks` in its own capabilities, on the channel open now or the last one. */
  confirmed: Record<string, unknown> | undefined;
  /** It says it has resources (`capabilities.resources`), on the channel open now or the last one. */
  resources = false;
  #channel: McpChannel | undefined;
  /** Whether its server runs for it now, or is being started. */
  get live(): boolean { return this.#opening !== undefined || (this.#channel !== undefined && !this.#channel.closed) || this.#plain?.live === true; }
  #opening: Promise<McpChannel> | undefined;
  #off: Unsubscribe | undefined;
  #next = 1;
  #closed = false;
  readonly #pending = new Map<number, { resolve(v: unknown): void; reject(e: unknown): void; notice?: (params: unknown) => void | Promise<void> }>();

  /** Which protocol the server speaks, once asked (`current-protocol.ts`). */
  #era: "current" | "older" | undefined;

  /** `probe`: ask the server which protocol it speaks; without it, it is spoken to as always (`initialize`). `pages`: an older server hears that
   *  pages can be shown (off for the connection beside, `#plain`). */
  constructor(private readonly open: () => Promise<McpChannel>, private readonly handshakeMs: number = LIST_TIMEOUT_MS, private readonly asks?: ChannelAsks, private readonly probe = false, private readonly pages = true, private readonly clock?: WaitClock) {}

  /** The server has pages: who can't be shown one asks it on a connection of its own (an older server; the current protocol says it each time). */
  hasPages = false;
  #plain: ChannelClient | undefined;

  /** How the server introduced itself (its name, its icons): its own words, to show and for nothing else. */
  introduction: unknown;

  /** It closed the channel when it was asked: it isn't asked again, unless the older way fails as well. */
  #shy = false;

  /** Asks a server whether it speaks the current protocol. Any answer but its own errors means an older one; so does none at all, which the
   *  older greeting then says better (not reached, a sign-in needed). */
  async #discover(channel: McpChannel): Promise<"current" | "older" | "closed"> {
    let said: unknown;
    try {
      said = await this.#send(channel, "server/discover", currentParams({}, CLIENT_INFO, { pages: true }), undefined, undefined, this.handshakeMs);
    } catch (err) {
      const e = err as { code?: unknown; detail?: { rpc?: unknown; data?: unknown } };
      if (e.code === "closed") return "closed";
      if (!isCurrentError(e.detail?.rpc)) return "older";
      if (e.detail?.rpc !== UNSUPPORTED_VERSION) throw err;
      said = { supportedVersions: isObject(e.detail.data) ? e.detail.data.supported : undefined };
    }
    if (isObject(said)) this.introduction = (isObject(said._meta) ? said._meta[SERVER_INFO_META] : undefined) ?? said.serverInfo;
    const versions = isObject(said) && Array.isArray(said.supportedVersions) ? said.supportedVersions : [];
    if (versions.includes(CURRENT_PROTOCOL)) { this.#has(said); return "current"; }
    if (versions.length === 0 || versions.some((v) => typeof v === "string" && v < CURRENT_PROTOCOL)) return "older";
    throw new ContractError("failed", "the plugin's MCP server speaks only newer versions of the protocol than this MOSS");
  }

  #has(said: unknown): void {
    this.resources = isObject(said) && isObject(said.capabilities) && isObject(said.capabilities.resources);
  }

  async #open(): Promise<McpChannel> {
    const channel = await this.open();
    if (this.#closed) {
      if (!channel.closed) channel.close();
      throw new ContractError("closed", "the plugin's MCP channel was closed");
    }
    this.#off = channel.onMessage((m) => blocking("plugin MCP: an answer taken", () => { if (!this.#asked(channel, m)) this.#answer(m); }));
    this.#channel = channel;
    return channel;
  }

  #initialize(channel: McpChannel): Promise<unknown> {
    const asks = this.asks;
    return this.#send(channel, "initialize", { protocolVersion: PLUGIN_MCP_PROTOCOL_VERSION, capabilities: { ...(this.pages ? { extensions: showsPages() } : {}), ...(asks === undefined ? {} : { experimental: { [asks.meta]: { version: asks.version, ...asks.takes } } }) }, clientInfo: CLIENT_INFO }, undefined, undefined, this.handshakeMs);
  }

  /** Greets a new channel: "current", or what an older server answered to `initialize`. A silent server is greeted both ways after a
   *  moment: one still starting then answers both, and an older one that ignores what it doesn't know costs no more than that moment. */
  async #greet(channel: McpChannel): Promise<{ current: true } | { hello: unknown }> {
    if (!this.probe || this.#era === "older" || this.#shy) return { hello: await this.#initialize(channel) };
    let current = false;
    const asked = this.#discover(channel).then((era) => { current = era === "current"; return era; });
    asked.catch(() => {});
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const quick = await Promise.race([asked, new Promise<undefined>((resolve) => { quiet = setTimeout(() => resolve(undefined), Math.min(this.handshakeMs / 4, PROBE_QUIET_MS)); })]).finally(() => clearTimeout(quiet));
    if (quick === "current") return { current: true };
    if (quick === "closed") throw new ContractError("closed", "the plugin's MCP channel closed during the call");
    const hello = this.#initialize(channel).then(async (said) => {
      // Both answers may come at once: the first question's counts.
      await new Promise((resolve) => setTimeout(resolve, 0));
      return current ? { current: true as const } : { hello: said };
    }, async (err: unknown) => {
      if (quick === undefined && await asked === "current") return { current: true as const };
      throw err;
    });
    if (quick === "older") return hello;
    hello.catch(() => {});
    return Promise.race([hello, asked.then((era) => (era === "current" ? { current: true as const } : hello))]);
  }

  async #ready(): Promise<McpChannel> {
    if (this.#channel !== undefined && !this.#channel.closed) return this.#channel;
    if (this.#closed) throw new ContractError("closed", "the plugin's MCP channel was closed");
    this.#drop(new ContractError("closed", "the plugin's MCP channel closed"));
    this.#opening ??= (async () => {
      let channel = await this.#open();
      try {
        const greeted = await this.#greet(channel).catch(async (err: unknown) => {
          // An older server may end at a question it doesn't know: it is started again and greeted the older way alone.
          if (!this.probe || this.#shy || this.#era === "older" || !channel.closed) throw err;
          this.#shy = true;
          this.#drop(err);
          channel = await this.#open();
          return this.#greet(channel);
        });
        this.#era = "current" in greeted ? "current" : "older";
        if ("current" in greeted) return channel;
        const asks = this.asks, hello = greeted.hello;
        this.#has(hello);
        this.introduction = isObject(hello) ? hello.serverInfo : undefined;
        const said = asks === undefined ? undefined : ((hello as { capabilities?: { experimental?: Record<string, unknown> } } | null)?.capabilities?.experimental)?.[asks.meta];
        this.confirmed = isObject(said) && said.version === asks?.version ? said : undefined;
        channel.send({ jsonrpc: "2.0", method: "notifications/initialized" });
      } catch (err) {
        // Asked again at the next try: the server may be another by then.
        this.#era = undefined;
        this.#shy = false;
        this.#drop(err);
        throw err;
      }
      return channel;
    })().finally(() => { this.#opening = undefined; });
    return this.#opening;
  }

  /** Lets go of the channel, failing what waits on it. */
  #drop(err: unknown): void {
    const channel = this.#channel;
    this.#channel = undefined;
    this.#off?.();
    this.#off = undefined;
    for (const p of this.#pending.values()) p.reject(err);
    this.#pending.clear();
    if (channel !== undefined && !channel.closed) channel.close();
    if (channel !== undefined) this.asks?.gone?.();
  }

  /** A request of the server's own (it has a `method`; its ids are its own and may equal one of ours): a question this side said it
   *  answers. Anything else it asks is left alone, as before. */
  #asked(channel: McpChannel, m: Record<string, unknown>): boolean {
    if (typeof m.method !== "string") return false;
    // What a call says it costs, told while it runs, so that it is known of a call that never answers.
    if (m.method === SPEND_ASK && (typeof m.id === "number" || typeof m.id === "string")) {
      const call = isObject(m.params) && typeof m.params.requestId === "number" ? this.#pending.get(m.params.requestId)?.notice : undefined;
      const answer = (o: Record<string, unknown>) => { try { if (!channel.closed) channel.send({ jsonrpc: "2.0", id: m.id, ...o }); } catch { /* the server went */ } };
      void Promise.resolve().then(() => { if (call === undefined) throw new Error("no such call"); return call(m.params); })
        .then(() => answer({ result: {} }), () => answer({ error: { code: -32000, message: "it couldn't be written down" } }));
      return true;
    }
    const asks = this.asks;
    const question = isObject(m.params) && isObject(m.params._meta) && asks !== undefined ? m.params._meta[asks.meta] : undefined;
    if (asks !== undefined && question !== undefined && m.id === undefined && m.method.startsWith("notifications/")) { asks.notice?.(question, (method, params) => this.#send(channel, method, params, undefined, undefined, LIST_TIMEOUT_MS)); return true; }
    if (asks === undefined || m.method !== "elicitation/create" || (typeof m.id !== "number" && typeof m.id !== "string") || question === undefined) return true;
    void asks.answer(question).catch(() => "cancel" as const).then((action) => {
      try { if (!channel.closed) channel.send({ jsonrpc: "2.0", id: m.id, result: typeof action === "string" ? { action } : { action: "accept", content: action.accept } }); } catch { /* the server went */ }
    });
    return true;
  }

  #answer(m: Record<string, unknown>): void {
    if (typeof m.id !== "number" || (!("result" in m) && !("error" in m))) return;
    const p = this.#pending.get(m.id);
    if (p === undefined) return;
    this.#pending.delete(m.id);
    if (isObject(m.error)) p.reject(new ContractError("failed", typeof m.error.message === "string" ? m.error.message : "the plugin's MCP server answered with an error", { rpc: m.error.code, data: m.error.data }));
    else p.resolve(m.result);
  }

  #send(channel: McpChannel, method: string, params: Record<string, unknown>, as: Caller | undefined, signal: AbortSignal | undefined, timeoutMs: number, headers?: Readonly<Record<string, string>>, notice?: (params: unknown) => void | Promise<void>, late?: () => ((answer: unknown) => void) | undefined): Promise<unknown> {
    const id = this.#next++;
    return new Promise<unknown>((resolve, reject) => {
      const done = () => {
        cancelTimeout();
        clearInterval(watch);
        signal?.removeEventListener("abort", onAbort);
        this.#pending.delete(id);
      };
      const onAbort = () => {
        done();
        // The call ends for who made it now. What it may have paid for is still taken, for a while.
        const take = late?.();
        if (take !== undefined) {
          const over = afterRunning(PAID_ANSWER_MS, () => { this.#pending.delete(id); take(undefined); }, this.clock);
          const end = (v: unknown) => { over(); take(v); };
          this.#pending.set(id, { resolve: end, reject: () => end(undefined) });
        }
        if (!channel.closed) channel.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id, reason: "cancelled" } });
        reject(new ContractError("cancelled", "the call was cancelled"));
      };
      const watch = setInterval(() => {
        if (!channel.closed) return;
        done();
        reject(new ContractError("closed", "the plugin's MCP channel closed during the call"));
      }, CLOSED_POLL_MS);
      (watch as { unref?: () => void }).unref?.();
      const cancelTimeout = afterRunning(timeoutMs, () => {
        done();
        // Given up here, it goes no further there either.
        if (method === "tools/call" && !channel.closed) channel.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id, reason: "timeout" } });
        reject(new ContractError("timeout", `the plugin's MCP server didn't answer ${method} in ${Math.round(timeoutMs / 1000)} s`));
      }, this.clock);
      this.#pending.set(id, { resolve: (v) => { done(); resolve(v); }, reject: (e) => { done(); reject(e); }, ...(notice === undefined ? {} : { notice }) });
      if (signal?.aborted) return onAbort();
      signal?.addEventListener("abort", onAbort, { once: true });
      try {
        channel.send({ jsonrpc: "2.0", id, method, params, ...(headers === undefined ? {} : { [PARAM_HEADERS]: headers }) }, as);
      } catch (err) {
        done();
        reject(err);
      }
    });
  }

  /** `tasks`: the caller can wait for a task or an answer of the person's. `schema`: the called tool's, for the headers it asks for. `pages`: a page
   *  can be shown to who asks. */
  async request(method: string, params: Record<string, unknown>, o: { as?: Caller; signal?: AbortSignal; timeoutMs: number; tasks?: boolean; schema?: unknown; pages?: boolean; notice?: (params: unknown) => void | Promise<void>; late?: () => ((answer: unknown) => void) | undefined }): Promise<unknown> {
    if (this.hasPages && o.pages !== true && this.#era === "older") return (this.#plain ??= new ChannelClient(this.open, this.handshakeMs, undefined, false, false, this.clock)).request(method, params, o);
    const channel = await this.#ready();
    if (this.#era !== "current") return this.#send(channel, method, params, o.as, o.signal, o.timeoutMs, undefined, o.notice, o.late);
    return this.#send(channel, method, currentParams(params, CLIENT_INFO, { tasks: o.tasks === true, pages: o.pages === true }), o.as, o.signal, o.timeoutMs, o.schema === undefined ? undefined : paramHeaders(o.schema, params.arguments), o.notice, o.late);
  }

  /** Whether the server speaks the current protocol; undefined before it was asked. */
  get current(): boolean | undefined {
    return this.#era === undefined ? undefined : this.#era === "current";
  }

  /** Lets go of the connection for who can't be shown a page; the next one who asks opens it again. */
  restPlain(): void {
    this.#plain?.close();
    this.#plain = undefined;
  }

  /** Tells the server something it doesn't answer; nothing where it doesn't run. */
  tell(method: string, params: Record<string, unknown>): void {
    const channel = this.#channel;
    this.#plain?.tell(method, params);
    if (channel === undefined || channel.closed) return;
    // It may be closing: nothing depends on this.
    try { channel.send({ jsonrpc: "2.0", method, params }); } catch { /* gone */ }
  }

  close(): void {
    this.#closed = true;
    this.restPlain();
    this.#drop(new ContractError("closed", "the plugin's MCP channel was closed"));
  }
}

export interface PluginMcpOptions {
  clock?: WaitClock;
  /** Called after each successful listing of a server (the Tools tab drops values for tools a listing no longer names). */
  onListed?: () => void;
  /** Prepare the cleanup before publishing, so the common read-only case never waits on disk in the listener. */
  prepareListed?: () => Promise<() => void>;
  registry: Pick<PluginRegistry, "entries" | "get" | "watch"> & Partial<Pick<PluginRegistry, "watchTrees">>;
  /** The plugin host; its `status`, when it has one, says why a server's plugin went (a failed listing's log line), and
   *  its `watch` when a plugin whose tree changed in place runs its new code (its servers are listed again then). */
  host: Pick<PluginHost, "openMcp"> & Partial<Pick<PluginHost, "status" | "watch">>;
  /** This computer's name: where a `perComputer` server runs. */
  self(): string;
  /** This computer's system, for a server's `when.os`; this process's by default. */
  os?: "macos" | "windows" | "linux";
  log?(line: string): void;
  /** How long one server's listing may take, its `open()` included (default 30 s). */
  listTimeoutMs?: number;
  /** How long a server may take to answer a tool's call (default 10 min); a test's seam. */
  callTimeoutMs?: number;
  /** A session's outputs folder, where a file marked `moss/output` goes (`plugin-extras.ts`). Without it such a file is saved as any other. */
  outputs?(session: string): { real: string; tree?: string };
  /** A small copy of a picture, for the model. */
  preview?(path: string): Promise<string | undefined>;
  /** Puts the files that wait for room where they belong (`computers/held-files.ts`); asked once a minute. */
  sweepHeld?(): Promise<void>;
  /** What a call cost, as its plugin estimates it. */
  spend?(session: string, callId: string, spend: ToolSpend | null, estimate: boolean): void | Promise<void>;
  /** Whether the engine has the session. One it had as the call began and has no more was deleted: nothing is kept for it. */
  has?(session: string): boolean;
  /** Shows files a stopped call had made in its conversation. */
  showLate?(session: string, paths: readonly string[]): Promise<void>;
  /** Copies of the session's pictures a call names (`moss/inputFiles`), in `into`; `by` names each copy. */
  inputFiles?(o: { as: Caller; session: string; refs: readonly string[]; into: string; signal?: AbortSignal }): Promise<{ by: ReadonlyMap<string, string>; shown?: ReadonlyMap<string, { width: number; height: number }> } | { refused: string }>;
  /** How large each such picture is shown, before anything is copied, or why the call can't have it. */
  inputSizes?(o: { as: Caller; session: string; refs: readonly string[]; signal?: AbortSignal }): Promise<{ shown: ReadonlyMap<string, { width: number; height: number }> } | { refused: string }>;
  /** For tests: `LOOK_TIMEOUT_MS`. */
  lookTimeoutMs?: number;
  /** The waits after each failed listing before it is tried again by itself (default `LIST_RETRY_MS`); empty turns it off. */
  listRetryMs?: readonly number[];
  /** The computers that run a `perComputer` server (lane J's node: each computer ticks its own, `mcpComputers`), none
   *  when none ticks it. Read at each placement, so the prompt's `computer` field follows its next refresh and the
   *  router checks the live list meanwhile. Its process starts here only when this computer is on the list, and it
   *  fails closed: with no list (the option left out, or no node yet), no per-computer server starts here. The host
   *  calls `refresh()` when the ticks change. */
  computers?(server: string): readonly string[];
  /** Per-computer servers another computer runs and lists (lane J's node, `mcpRemoteServers`), ready for the prompt:
   *  placement fields, scope applied, `load` set. They fill only names this computer doesn't list itself. */
  remoteServers?(kind: "bot" | "side-thread" | "agent" | "coding", bot?: string, o?: { raw?: boolean }): readonly BotMcpServer[];
  /** The same listings as `remoteServers`, each tool with its own schema (`raw`), for `remoteOnly` alone: what an attached
   *  session finds through `Glossary` and runs with `run_tool`, never registered as its tools. Falls back to `remoteServers`. */
  otherServers?(kind: "bot" | "side-thread" | "agent" | "coding", bot?: string): readonly BotMcpServer[];
  /** The door to the plugins' `stdio` servers (lane J's `StdioMcpLauncher`: each open spawns the server fenced, a close
   *  stops it and releases what it held). Left out, `stdio` entries aren't served here. */
  stdio?: { openMcp(pluginId: string, server: string, session?: string): Promise<McpChannel> };
  /** The line plugins start in by themselves (`plugin-host/start-line.ts`); without it every listing starts at once. */
  starts?: Pick<StartLine, "run" | "ask">;
  /** What the plugins last answered (`kept-listings.ts`): one that doesn't run is listed by it and isn't started for that. Without it each is asked. */
  kept?(): Promise<Pick<KeptListings, "get" | "put"> | undefined>;
  /** This environment by its device's own id, which stands from the engine's first moment and stays when the person renames it (`self` does neither). */
  device?(): string;
  /** What a plugin may offer its tools by besides its files: its settings, and which keys and sign-ins it holds (never a value of those). */
  besides?(pluginId: string): Promise<string>;
  /** Whether a plugin's program is to run though nobody calls it (OpenSky's, once the person connected their own browser to it). */
  awake?(pluginId: string): boolean;
  /** The door to the plugins' remote `http` servers (`HttpMcpOpener`: each open is a session with the server, through
   *  the core's pinned fetch, to the url its OK named only). Left out, `http` entries aren't served here. */
  http?: Pick<PluginHost, "openMcp">;
  /** The sentence for an `http` server that waits for the person's sign-in (`ConnectorSignIns.waits`). One that listed before keeps its
   *  listing, its calls answering that sentence; it is not tried again by itself, but listed again once the sign-in is there (`relist`). */
  signInNeeded?(pluginId: string, server: string): string | undefined;
  /** Holds a call that a connector answers later (a task, a question first); read at each call. */
  tasks?(): Pick<ConnectorTasks, "holds" | "hold"> | undefined;
  /** A remote server of a plugin's was listed: how it introduced itself (`plugin-host/connector-icons.ts` takes its icon from there). */
  onIntroduced?(at: { pluginId: string; server: string; info: unknown }): void;
  /** A call of a session's ran into it: the session is shown the sign-in (once; `connector-sign-in-card.ts`). */
  onSignInNeeded?(at: { pluginId: string; server: string; as: Caller }): boolean | void;
  /** Why a `host` server can't work in this build, when it can't (its plugin needs `net.fetch`, which can't cross the
   *  plugin host yet: `NET_FETCH_CROSSES_PLUGIN_HOST`). Such a server is neither started nor listed nor waited for;
   *  the reason is logged once, here and in its plugin's own log (`pluginLog`, shown on its Settings page). */
  notServed?(server: { pluginId: string; name: string; type: string }): string | undefined;
  pluginLog?(pluginId: string, line: string): void;
  /** The one server name every bundled plugin's tools are offered under (§5.3's `moss`, `BUNDLED_SERVER`), each call
   *  finding its server by the tool's name. Left out (today), each bundled server is offered under its own key: the
   *  agent runtime 0.0.76 reserves `moss` for its standing server and exits before init when a host server takes it. */
  bundledServer?: string;
  /** Whether a bot's own setting of a plugin differs from its default (a server's `preloadWith`). */
  picked?(pluginId: string, key: string, bot: string): boolean;
  /** The user's tool setting (spec §6.7, `approvals/tool-settings.ts`): what the user chose for one tool, by the name its
   *  server is offered under, or undefined when they chose nothing (the plugin's declaration then stands). THE one input to
   *  what a model is offered: `off` leaves the tool out of `servers()`, so no bot, side thread, agent or bridge lists it or
   *  indexes it in `Glossary`, and a call to it is refused (`call`); `always` preloads it; `on-demand` puts it behind
   *  `Glossary`. Read at each listing and each call, so a change reaches the next turn and the next call. */
  availability?(server: string, tool: string): ToolAvailability | undefined;
  /** The person's answers about apps (`approvals/app-access.ts`), for a stdio server of the build's own copy that asks about
   *  them itself (`opensky/access`): each question, with the call of the session it names that runs there now. Left out: no
   *  server is told that this side answers any, and none asks. */
  appAccess?: {
    meta: string;
    version: number;
    takes?: Readonly<Record<string, boolean>>;
    answer(question: unknown, call: { as: Caller; session: string; icon(id: string): Promise<string | null>; /** A request of this side's to the same server, also once the call is over. */ request(method: string, params: Record<string, unknown>): Promise<unknown> }): Promise<AppAccessReply>;
    /** The server's word about a session that asked before; no call of it runs now. */
    notice?(said: unknown, ask: (method: string, params: Record<string, unknown>) => Promise<unknown>): void;
    /** The server these sessions asked is gone. */
    gone?(sessions: readonly string[]): void;
    /** Who makes a call that may work with the screen, for the sign that names them (`approvals/screen-use.ts`): more of the call's `_meta`. */
    who?(call: { as: Caller; session: string }): Promise<Record<string, unknown>>;
    /** A call is about to go to such a server; what it answers is the call's whole result, and nothing is sent. */
    before?(call: { as: Caller; session: string; input: unknown }): Promise<string | undefined>;
    /** What a call of a session on such a server gave back. */
    answered?(call: { as: Caller; session: string; content: readonly unknown[] }): void;
    /** The last call of a session that ran on such a server is over, however it ended. */
    over?(call: { as: Caller; session: string }): void;
  };
  /** Yields one event-loop turn between starting or publishing servers (default `setTimeout(..., 0)`). */
  turn?(): Promise<void>;
}

/** One per-computer server as this computer lists it, for lane J's node to serve to the others (`mcp.list`): the raw
 *  tools (the node adds the placement fields), their loading, its instructions and scope. */
export interface PluginMcpListing {
  server: string;
  plugin: string;
  /** The server's own name, as its plugin declares it: `server` is `pluginMcpServerKey(plugin, name)`, or `name` itself
   *  for a bundled plugin's server; either way `isServerKey(server)`. */
  name: string;
  /** The name a session sees it under: `bundledServer` for a bundled plugin's server when that is set, else `server`. */
  exposed: string;
  tools: (McpToolDef & { load: "preload" | "on-demand" })[];
  instructions?: string;
  scope: "bots" | "agents" | "both";
}

interface Listed {
  plugin: string;
  /** A bundled plugin's server: offered under `bundledServer` when that is set, its tools found by name. */
  bundled: boolean;
  /** The server's own name, as its plugin knows it (`server` in `openMcp`); the served key may differ. */
  name: string;
  entry: HostServerEntry;
  /** As a session of MOSS Code gets them, whose window shows pages. */
  tools: McpToolDef[];
  /** As everybody else gets them, of a server that has pages (`hasPages`); absent: the same. */
  plain?: McpToolDef[];
  instructions?: string;
  /** Its plugin is stopped (a stdio server that crashed too often, §5.1): its last listing is kept, and its calls
   *  answer this reason. */
  stopped?: string;
  /** It waits for the person's sign-in: its last listing is kept, and its calls answer this sentence. */
  signIn?: string;
  /** It says of none of its tools whether it only reads (no `readOnlyHint` at all, true or false): a connector's page says so (`toolListing`). */
  unmarked?: true;
  /** It says it has resources. */
  resources?: true;
  /** What its files of now last answered, its plugin not running: asked once it runs, and before a call to one of its tools. */
  kept?: true;
  /** It said that it asks the person itself, app by app (`asksPerApp`). */
  asks?: { modules: boolean; locked?: true };
}

/** A server that runs on the computers that tick it (local): a `stdio` one always, a `host` one marked `perComputer`
 *  (spec §5.4). */
function isLocal(entry: HostServerEntry): boolean {
  return entry.perComputer === true || entry.type === "stdio";
}

/** The session that asks, whichever environment it lives on. */
const sessionOf = (as: Caller): string | undefined => (as.kind === "session" || as.kind === "peer" ? as.sessionId : undefined);

/** A server's tools as a session of `kind` is offered them. */
const allTools = (l: Listed): McpToolDef[] => (l.plain === undefined ? l.tools : [...l.tools, ...l.plain.filter((p) => !l.tools.some((t) => t.name === p.name))]);
/** A bot's own conversation has all of a server's tools as a coding session does (its page and any tool only a page may call, `modelTools` below
 *  leaves out for the model): whether the server is told a page can be shown stays decided at the call itself (`pages` of `runner.run`). */
const toolsOf = (l: Listed, kind: "bot" | "side-thread" | "agent" | "coding"): McpToolDef[] => (kind === "coding" || kind === "bot" || kind === "side-thread" ? l.tools : l.plain ?? l.tools);

/** How long a bot's turn waits, at its start, for the first listing of a server just installed or enabled. */
export const MCP_FIRST_LISTING_WAIT_MS = 5_000;

/** How long a listing that failed with "closed" waits for the host to say why (a stop, a crash) before it reads the state. */
const HOST_STATE_WAIT_MS = 250;

/** How long the listing that follows a worker's loss waits for the host to say the plugin runs again, before it lists anyway. */
const HOST_RUNNING_WAIT_MS = 3_000;

/** How many times a listing is made, in all, after a worker went: a worker that keeps going fails the listing (and says why). */
const RELIST_TRIES = 3;

/** How long a turn waits, at its start, for a plugin the host reports as still STARTING to list its tools, when nothing
 *  of it is being listed yet (its last listing failed on the way up, or its servers came with it): a couple of seconds,
 *  then the turn goes ahead without them (logged once per plugin) and the session is opened again with the tools when
 *  they arrive. This is a bound on the starting-plugin wait alone; the first-listing wait above keeps its own. No
 *  plugin starting, no wait. */
export const MCP_STARTING_PLUGIN_WAIT_MS = 2_000;

/** How long the FIRST turn after an engine start is held, in all, for the bundled plugins' tool lists (the web plugin's
 *  WebSearch and WebFetch): a bot's first message right after a start was answered with no web tools, because their
 *  listing came a few seconds later. Then the turn goes ahead without them (one log line) and the session opens again with
 *  the tools once they are listed. Only the first turn after a start: later turns never wait on this. */
export const MCP_FIRST_TURN_BUNDLED_WAIT_MS = 3_000;

/** The one line a first turn that went ahead without some bundled plugins' tools carries: which are still loading. */
export function toolsLoadingNote(names: readonly string[]): string {
  return `Tools still loading: ${names.join(", ")}. They will be available from your next turn.`;
}

/** The words the turn is given when plugins asked anew after a change haven't answered within its wait. */
export function toolsNotAnsweredNote(names: readonly string[]): string {
  return `Asked for their tools again after a change, no answer yet: ${names.join(", ")}. You have their tools as they last were, if there were any; what is new comes with a later turn.`;
}

/** The plugins' `host` MCP servers for bots: listed, placed and called through the plugin host. */
/** The most characters of resource body `readUi` passes on (twice the page and result bound, for a base64 blob). */
const READ_UI_MAX = 2_000_000;

export class PluginMcp {
  readonly #o: PluginMcpOptions;
  readonly #turn: () => Promise<void>;
  #startQueue: Promise<void> = Promise.resolve();
  #publishQueue: Promise<void> = Promise.resolve();
  readonly #clients = new Map<string, { plugin: string; name: string; client: ChannelClient }>();
  #listed = new Map<string, Listed>();
  /** Servers a setting's or key's change is listing again now (`relist`): `settled` waits for these even when their last listing failed. */
  readonly #relisting = new Set<string>();
  /** Servers a setting's or key's change was heard for whose `relist` has not run yet (the daemon gathers a burst for a moment before it
   *  calls it): `expectRelist`. Each holds what `settled` waits on until its relist has listed it, or `cancelExpected` let it go. */
  readonly #expected = new Map<string, { done: Promise<void>; resolve: () => void }>();
  /** The servers wanted now, by key, with their latest contribution: what each server's listing task reads. */
  #want = new Map<string, Contribution>();
  /** Each server's listing in flight (one per server at a time, so a slow one holds up only itself). */
  readonly #inflight = new Map<string, Promise<void>>();
  /** A turn can ask while a listing is still checking its saved answer, before it joins the start line. */
  readonly #requested = new WeakSet<Promise<void>>();
  /** A server asked to list again while its listing ran: it lists once more when that one ends. */
  readonly #againKeys = new Set<string>();
  /** Servers whose last listing failed: `settled` doesn't wait for them (a server that never answers would hold every
   *  turn). */
  readonly #failed = new Set<string>();
  /** Servers that wait for a key or a setting the person hasn't set, by the name the server asked for. */
  readonly #unset = new Map<string, string>();
  /** Servers whose failed listing is tried again by itself: the tries made so far and the timer for the next one. */
  readonly #retries = new Map<string, { n: number; timer?: ReturnType<typeof setTimeout> }>();
  /** Servers whose retry timer is calling `#listOne` now, so that listing doesn't reset the count the way another trigger's does. */
  readonly #retryFiring = new Set<string>();
  /** The reason last logged for each server not served (`notServed`), so it's said once, not at each refresh. */
  readonly #notServedSaid = new Map<string, string>();
  /** The bundled tool names refused for a clash, as last logged. */
  #clashSaid = "";
  #closed = false;
  /** Plugins whose slow start a turn has been told about in the log (`#startingSettled`): once each. */
  readonly #startingSaid = new Set<string>();
  /** Plugins a turn waited the bound for and gave up on, until the host says they left `starting` (or they list). */
  readonly #startingGaveUp = new Set<string>();
  /** Servers a call needs now: asked whatever is kept, and at once. */
  readonly #needed = new Set<string>();
  /** Servers something was changed for that their tools may depend on: asked, and a turn waits for them. */
  readonly #changedFor = new Set<string>();
  /** Those of them a turn has waited for in vain: no turn waits for the same change again. */
  readonly #waitedOut = new Set<string>();
  /** What each server's listing was answered for (`listingKey`). */
  readonly #listedFor = new Map<string, string>();
  /** The servers wanted when the first of them was listed: one that comes later was just added, and goes before the rest. */
  #firstWant: Set<string> | undefined;
  /** The first turn after this start has been held (or not needed holding) for the bundled plugins' listings. */
  #firstTurnHeld = false;
  /** The bundled plugins' ids the first turn's hold ended without, until a session's turn takes them (`takeFirstTurnLeft`). */
  #firstTurnLeft: string[] = [];
  readonly #off: Unsubscribe;
  /** Told when what the servers list changed (a listing published, a server dropped or stopped): `watchListing`. */
  readonly #listingWatchers = new Listeners<void>();
  /** Plugins whose tree changed in place while their host half ran the old one: listed again once it runs the new code
   *  (`went`: the old one stopped since), or after `TREE_RELIST_WAIT_MS` whatever the host said. */
  readonly #treeWaits = new Map<string, { went: boolean; timer: ReturnType<typeof setTimeout> }>();

  constructor(o: PluginMcpOptions) {
    // A file that waits for room is put away once there is some, also one from before this start.
    if (o.sweepHeld !== undefined) {
      this.#heldSweep = setInterval(() => void o.sweepHeld!().catch(() => {}), HELD_SWEEP_MS);
      (this.#heldSweep as { unref?: () => void }).unref?.();
    }
    this.#o = o;
    this.#turn = o.turn ?? (() => new Promise<void>((resolve) => { setTimeout(resolve, 0); }));
    const offWatch = o.registry.watch((change) => {
      if (change.type !== "entries" || change.point === "mcpServers") void this.refresh();
    });
    // A tree changed under a running plugin (an update applied, a workshop plugin's edit in place): the registry's
    // `watch` says nothing, and the plugin host reloads its host half; its servers are listed again on the new code, so
    // a tool's changed description or a new tool reaches the bots, and no channel stays open to the old module.
    const offTrees = o.registry.watchTrees?.(({ id }) => this.#treeChanged(id));
    const offHost = o.host.watch?.((s) => {
      if (s.state !== "starting") this.#startingGaveUp.delete(s.pluginId);
      // Up, for whatever it was started: its own answer takes the kept one's place.
      if (s.state === "running") for (const [key, l] of this.#listed) if (l.plugin === s.pluginId && l.kept === true) void this.#listOne(key);
      const w = this.#treeWaits.get(s.pluginId);
      if (w === undefined) {
        // Running again after its listing failed or found it stopped (the crash rules' stop, then its builder's fix
        // restarting it): listed again now, or its tools keep answering the old stop until something else changes.
        if (s.state === "running" && this.#stale(s.pluginId)) this.#relistPlugin(s.pluginId);
        return;
      }
      if (s.state !== "running") w.went = true;
      else if (w.went) this.#relistPlugin(s.pluginId);
    });
    this.#off = () => {
      offWatch();
      offTrees?.();
      offHost?.();
      for (const w of this.#treeWaits.values()) clearTimeout(w.timer);
      this.#treeWaits.clear();
    };
  }

  #treeChanged(pluginId: string): void {
    if (this.#closed) return;
    const running = this.#o.host.status?.(pluginId).state === "running";
    // Not running (or no host to watch): a listing starts it on the new tree now.
    if (!running || this.#o.host.watch === undefined) return void this.#relistPlugin(pluginId);
    clearTimeout(this.#treeWaits.get(pluginId)?.timer);
    const timer = setTimeout(() => this.#relistPlugin(pluginId), TREE_RELIST_WAIT_MS);
    (timer as { unref?: () => void }).unref?.();
    this.#treeWaits.set(pluginId, { went: false, timer });
  }

  /** Whether a server of `pluginId` this computer serves holds a failed or stopped listing. */
  #stale(pluginId: string): boolean {
    for (const [key, c] of this.#want) {
      if (c.pluginId !== pluginId) continue;
      if (this.#failed.has(key) || this.#listed.get(key)?.stopped !== undefined) return true;
    }
    return false;
  }

  /** Every server of `pluginId` this computer serves: its channel closed and listed again. */
  #relistPlugin(pluginId: string): void {
    const w = this.#treeWaits.get(pluginId);
    if (w !== undefined) clearTimeout(w.timer);
    this.#treeWaits.delete(pluginId);
    if (this.#closed) return;
    const keys = [...this.#want].filter(([, c]) => c.pluginId === pluginId).map(([key]) => key);
    if (keys.length > 0) this.#o.log?.(`plugin MCP ${pluginId}: its tree changed; its servers are listed again`);
    for (const key of keys) {
      this.#closeClients(key);
    }
    for (const key of keys) void this.#listOne(key);
  }

  /** The processes of the servers that have one for each session (`process: "session"`), by server and session. */
  readonly #own = new Map<string, { key: string; session: string; client: ChannelClient; calls: number; at: number }>();
  #ownKey(key: string, session: string): string { return `${key}\0${session}`; }

  /** Closes what is open to a server here: its channel, and each session's own. */
  #closeClients(key: string): void {
    this.#clients.get(key)?.client.close();
    this.#clients.delete(key);
    for (const [id, c] of this.#own) if (c.key === key) { c.client.close(); this.#own.delete(id); }
  }

  /** A session is over (removed, or ended): the processes that were its own end with it. */
  sessionEnded(session: string): void {
    for (const [id, c] of this.#own) if (c.session === session) { c.client.close(); this.#own.delete(id); }
  }

  /** Runs `ask` on the channel this server answers `session` on: its own process, where the server has one for each session, else the one all share. */
  async #on<T>(key: string, l: Listed, session: string | undefined, ask: (client: ChannelClient) => Promise<T>): Promise<T> {
    if (l.entry.type !== "stdio" || l.entry.process !== "session" || session === undefined || this.#o.stdio === undefined) return ask(this.#client(key, l.plugin, l.name, l.entry.type));
    const id = this.#ownKey(key, session), stdio = this.#o.stdio;
    let c = this.#own.get(id);
    if (c === undefined) {
      const resting = [...this.#own].filter(([, x]) => x.key === key).sort(([, a], [, b]) => a.at - b.at);
      for (const [old, x] of resting.slice(0, Math.max(0, resting.length - SESSION_PROCESSES_MAX + 1))) if (x.calls === 0) { x.client.close(); this.#own.delete(old); }
      c = { key, session, calls: 0, at: 0, client: new ChannelClient(() => stdio.openMcp(l.plugin, l.name, session), this.#o.listTimeoutMs ?? LIST_TIMEOUT_MS, undefined, !l.bundled, true, this.#o.clock) };
      this.#own.set(id, c);
    }
    c.calls++;
    try { return await ask(c.client); } finally { c.calls--; c.at = performance.now(); }
  }

  #client(key: string, plugin: string, name: string, type: HostServerEntry["type"] = "host"): ChannelClient {
    let c = this.#clients.get(key);
    if (c !== undefined && (c.plugin !== plugin || c.name !== name)) {
      c.client.close();
      c = undefined;
    }
    if (c === undefined) {
      const door: Pick<PluginHost, "openMcp"> = type === "stdio" && this.#o.stdio !== undefined ? this.#o.stdio : type === "http" && this.#o.http !== undefined ? this.#o.http : this.#o.host;
      const record = this.#o.registry.get(plugin);
      const access = type === "stdio" && record !== undefined && isBundledMoss(record) ? this.#o.appAccess : undefined;
      // MOSS's own servers and a plugin's host half speak what MOSS speaks: only somebody's own server is asked which protocol it knows.
      const probe = type !== "host" && !(record !== undefined && isBundledMoss(record));
      const asked = new Set<string>();
      const client: ChannelClient = new ChannelClient(() => door.openMcp(plugin, name), this.#o.listTimeoutMs ?? LIST_TIMEOUT_MS, access === undefined ? undefined : {
        meta: access.meta, version: access.version, ...(access.takes === undefined ? {} : { takes: access.takes }), notice: (said, ask) => access.notice?.(said, ask), gone: () => { access.gone?.([...asked]); asked.clear(); },
        answer: async (question) => {
          // The session is one the server heard from this side; the caller is this side's own record of the call that runs for it now.
          const session = isObject(question) && typeof question.session === "string" ? question.session : undefined;
          const running = session === undefined ? undefined : this.#calling.get(key)?.get(session);
          if (session === undefined || running === undefined) return "cancel";
          asked.add(session);
          const said = await this.#cards.under(`${key}\0${session}`, () => access.answer(question, { as: running.as, session, icon: async (id) => {
            const r = await client.request("opensky/icon", { id }, { timeoutMs: 5_000 });
            return isObject(r) && typeof r.png === "string" ? r.png : null;
          }, request: async (method, params) => {
            // (The server as it is when this is asked: it may have been started anew since, or be another version's.)
            if (this.#closed || this.#want.get(key) === undefined) throw new ContractError("closed", "the plugin is off");
            return this.#client(key, plugin, name, type).request(method, params, { timeoutMs: 30_000 });
          } }));
          if (typeof said === "string" || "accept" in said) return said;
          running.refusals.add(said.refused);
          return "decline";
        },
      }, probe, true, this.#o.clock);
      c = { plugin, name, client };
      this.#clients.set(key, c);
    }
    return c.client;
  }

  #hostEntries(entries: Contribution[]): Contribution[] {
    const os = this.#o.os ?? (process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux");
    return entries.filter((c) => {
      if (c.state !== "active" || !isObject(c.value)) return false;
      // `when.os` (§5.1): a server for other systems isn't served on this one.
      const only = (c.value as { when?: { os?: unknown } }).when?.os;
      if (Array.isArray(only) && only.length > 0 && !only.includes(os)) return false;
      const type = (c.value as { type?: unknown }).type;
      return type === "host" || (type === "stdio" && this.#o.stdio !== undefined) || (type === "http" && this.#o.http !== undefined);
    });
  }

  #nameOf(c: Contribution): string {
    return (c.value as HostServerEntry).name ?? c.entryId ?? c.ref.split("/").pop()!;
  }

  /** The manifest's instructions file, read asynchronously inside the plugin's folder, capped. */
  async #instructions(c: Contribution): Promise<string | undefined> {
    const path = (c.value as HostServerEntry).instructions;
    const record = this.#o.registry.get(c.pluginId);
    const folder = record?.folder;
    if (path === undefined || folder === undefined) return undefined;
    // Read once per installed tree (a slow folder held the listing on it): the tree hash names the files, so an update
    // reads again. A development folder (no tree hash) is read every time.
    const key = record?.treeHash !== undefined ? `${c.pluginId}\0${record.treeHash}\0${folder}\0${path}` : undefined;
    if (key !== undefined && this.#instructionsRead.has(key)) return this.#instructionsRead.get(key);
    let out: string | undefined;
    try {
      const root = await realpath(folder);
      const file = await realpath(join(root, path));
      const rel = relative(root, file);
      if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) out = undefined;
      else {
        const text = (await readFile(file, "utf8")).trim();
        out = text === "" ? undefined : text.slice(0, INSTRUCTIONS_MAX_CHARS);
      }
    } catch {
      out = undefined;
    }
    if (key !== undefined) this.#instructionsRead.set(key, out);
    return out;
  }

  /** Starts one server's listing per loop turn so concurrent refreshes never block the main thread together. */
  async #onStartTurn<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.#startQueue;
    let release!: () => void;
    this.#startQueue = new Promise<void>((r) => { release = r; });
    let started: Promise<T>;
    try {
      await prev;
      await this.#turn();
      started = blocking("plugin MCP: a server's listing started", () => fn());
    } finally {
      release();
    }
    return started;
  }

  /** Runs one server's post-listing synchronous work per loop turn so simultaneous answers never pile up in one tick. */
  async #onPublishTurn<T>(fn: () => T | Promise<T>): Promise<T> {
    const prev = this.#publishQueue;
    let release!: () => void;
    this.#publishQueue = new Promise<void>((r) => { release = r; });
    try {
      await prev;
      await this.#turn();
      return await fn();
    } finally {
      release();
    }
  }

  /** Each server's instructions as read, by its plugin's tree (`#instructions`). */
  readonly #instructionsRead = new Map<string, string | undefined>();

  /** The key each active `host` server is served under, and the ones refused (with why). */
  #keys(): { served: { key: string; c: Contribution }[]; refused: { c: Contribution; why: string }[] } {
    // Both passes need the same registry snapshot. Keep nothing across looks: a plugin
    // may change while a turn waits for its listing.
    const entries = this.#o.registry.entries("mcpServers");
    const origins = new Map<string, boolean>();
    const bundled = (c: Contribution): boolean => {
      const known = origins.get(c.pluginId);
      if (known !== undefined) return known;
      const record = this.#o.registry.get(c.pluginId);
      const result = record !== undefined && isBundledMoss(record);
      origins.set(c.pluginId, result);
      return result;
    };
    const bundledNames = new Set<string>();
    for (const c of entries) if (bundled(c)) bundledNames.add(this.#nameOf(c));
    const refused: { c: Contribution; why: string }[] = [];
    const groups = new Map<string, { c: Contribution; bundled: boolean }[]>();
    for (const c of this.#hostEntries(entries)) {
      const name = this.#nameOf(c);
      const isBundled = bundled(c);
      let key = name;
      if (isBundled) {
        if (pluginMcpServerKey(c.pluginId, name, true) === undefined) {
          refused.push({ c, why: `the name ${name} can't name a server (lower-case letters and digits, single hyphens)` });
          continue;
        }
      } else {
        if (RESERVED_NAMES.includes(name) || bundledNames.has(name)) {
          refused.push({ c, why: `the name ${name} is reserved` });
          continue;
        }
        const minted = pluginMcpServerKey(c.pluginId, name);
        if (minted === undefined) {
          refused.push({ c, why: `the name ${name} gives no server key (it must be lower-case letters and digits, single hyphens)` });
          continue;
        }
        if (RESERVED_NAMES.includes(minted) || bundledNames.has(minted)) {
          refused.push({ c, why: `its key ${minted} is reserved` });
          continue;
        }
        key = minted;
      }
      const group = groups.get(key) ?? [];
      group.push({ c, bundled: isBundled });
      groups.set(key, group);
    }
    const served: { key: string; c: Contribution }[] = [];
    for (const [key, group] of groups) {
      const winners = group.filter((g) => g.bundled);
      if (group.length === 1 || winners.length === 1) {
        const winner = group.length === 1 ? group[0]! : winners[0]!;
        served.push({ key, c: winner.c });
        for (const g of group) if (g !== winner) refused.push({ c: g.c, why: `the key ${key} is taken by a bundled server` });
      } else {
        for (const g of group) refused.push({ c: g.c, why: `the key ${key} is also used by another server` });
      }
    }
    return { served, refused };
  }

  /** The tools whose by-level texts were refused, as told already (a relist or a retry lists the same server again). */
  readonly #levelTextsSaid = new Set<string>();

  #sayLevelTexts(c: Contribution, tool: string, why: string): void {
    const said = `${c.pluginId}\u0000${this.#nameOf(c)}\u0000${tool}\u0000${why}`;
    if (this.#levelTextsSaid.has(said)) return;
    this.#levelTextsSaid.add(said);
    const line = `MCP server ${this.#nameOf(c)}: the tool ${tool.slice(0, 80)} is served with its plain description: ${why}`;
    this.#o.log?.(`plugin MCP ${c.pluginId}/${this.#nameOf(c)}: ${line}`);
    try { this.#o.pluginLog?.(c.pluginId, line); } catch { /* its log is best effort */ }
  }

  async #list(key: string, c: Contribution): Promise<Listed> {
    const name = this.#nameOf(c);
    const timeoutMs = this.#o.listTimeoutMs ?? LIST_TIMEOUT_MS;
    const client = this.#client(key, c.pluginId, name, (c.value as HostServerEntry).type);
    let cancelTimeout: (() => void) | undefined;
    const timeout = new Promise<never>((_, reject) => {
      cancelTimeout = afterRunning(timeoutMs, () => {
        client.close();
        this.#clients.delete(key);
        reject(new ContractError("timeout", `the plugin's MCP server didn't answer in ${Math.round(timeoutMs / 1000)} s`));
      }, this.#o.clock);
    });
    try {
      const r = await during("plugin MCP: waiting for listing", () => Promise.race([client.request("tools/list", {}, { timeoutMs, pages: true }), timeout]));
      point("plugin MCP: a server answered its listing");
      if ((c.value as HostServerEntry).type === "http" && client.introduction !== undefined) this.#o.onIntroduced?.({ pluginId: c.pluginId, server: name, info: client.introduction });
      // The listing's tools read (sliced one server per loop turn and named in the loop watch).
      const read = (r: unknown) => this.#onPublishTurn(() => blocking("plugin MCP: a listing's tools read", () => {
        // A tool offered only while its plugin holds a capability (its server's `needs`, any plugin's): one that could only
        // refuse without it isn't listed (the web plugin's WebFetch reads any public page through `network:public`).
        const needs = (c.value as { needs?: Readonly<Record<string, string>> }).needs;
        const granted = needs === undefined ? [] : (this.#o.registry.get(c.pluginId)?.granted ?? []);
        return (isObject(r) && Array.isArray(r.tools) ? r.tools : []).filter((t): t is Record<string, unknown> => isObject(t) && typeof t.name === "string").filter((t) => {
          // Over HTTP a tool of the current protocol may ask for arguments as headers too; one that asks wrongly isn't offered.
          if (client.current === true && (c.value as HostServerEntry).type === "http" && headerParams(t.inputSchema) === undefined) {
            this.#o.log?.(`plugin MCP ${c.pluginId}/${name}: a tool isn't offered: it names its header arguments wrongly`);
            return false;
          }
          const need = needs?.[t.name as string];
          return need === undefined || granted.includes(need);
        }).map((t) => {
          // The tool's `title`, for display only (plain, one line, 60 at most). Of its MCP `annotations` only
          // `readOnlyHint` is read, and only `true` is kept: it says which group the tool stands in on its page and what a
          // connector's tool starts at (`approvals/connector-tools.ts`), and it rides this computer's listing to another
          // computer, where it decides only whether a `run_tool` call of this tool may run beside a round's
          // other calls (`tree/run-tool.ts`); every other annotation is never read.
          const title = toolDisplayTitle(t.title);
          // MCP Apps: the page the tool names and who may call it (`_meta.ui`), read once here, checked, and kept small.
          const resourceUri = uiResourceUriOf(t);
          const visibility = toolVisibilityOf(t);
          const ui = resourceUri === undefined && visibility.length === 2 ? undefined : { ...(resourceUri === undefined ? {} : { resourceUri }), visibility, ...(hasPageEntry(t) ? { entry: true as const } : {}) };
          // The texts a session at each level is offered (`_meta["moss/descriptionByLevel"]`): a field the engine refuses is
          // ignored for this tool (its plain description is served) and said once in the plugin's log.
          const byLevel = readDescriptionByLevel(t._meta);
          if (byLevel.refused !== undefined) this.#sayLevelTexts(c, t.name as string, byLevel.refused);
          const marks = (c.value as HostServerEntry).type === "host" && isObject(t._meta) ? t._meta : undefined;
          const cardLine = typeof marks?.[CARD_LINE_META] === "string" ? marks[CARD_LINE_META] : undefined;
          const inputFiles = readInputFields(marks?.[INPUT_FILES_META]);
          const costs = marks?.[COSTS_META] === true;
          return {
            name: t.name as string,
            ...(typeof t.description === "string" ? { description: t.description } : {}),
            inputSchema: (isObject(t.inputSchema) ? { ...t.inputSchema, type: "object" } : { type: "object" }) as McpToolDef["inputSchema"],
            ...(title === undefined ? {} : { title }),
            ...(ui === undefined ? {} : { ui }),
            ...(isObject(t.annotations) && t.annotations.readOnlyHint === true ? { annotations: { readOnlyHint: true } } : {}),
            ...(byLevel.texts === undefined ? {} : { descriptionByLevel: byLevel.texts }),
            ...(cardLine === undefined ? {} : { cardLine }),
            ...(inputFiles === undefined ? {} : { inputFiles }),
            ...(costs ? { costs: true as const } : {}),
          };
        });
      }));
      const tools = await read(r);
      // A server with pages is asked once more, as somebody who can't be shown one: it may offer other tools then, or other words.
      client.hasPages = tools.some((t) => t.ui?.resourceUri !== undefined);
      const plain = !client.hasPages ? undefined : await during("plugin MCP: waiting for listing", () => Promise.race([client.request("tools/list", {}, { timeoutMs }), timeout])).then(read).catch((err: unknown) => {
        this.#o.log?.(`plugin MCP ${c.pluginId}/${name}: its list for who can't be shown a page didn't come (${err instanceof Error ? err.message : String(err)}); they get the other one`);
        return undefined;
      });
      client.restPlain();
      cancelTimeout?.();
      point("plugin MCP: listing tools ready");
      const marks = isObject(r) && Array.isArray(r.tools) && r.tools.some((t) => isObject(t) && isObject(t.annotations) && typeof t.annotations.readOnlyHint === "boolean");
      const instructions = await during("plugin MCP: a server's instructions read", () => this.#instructions(c));
      point("plugin MCP: listing instructions ready");
      const record = blocking("plugin MCP: listing registry lookup", () => this.#o.registry.get(c.pluginId));
      // One with a process for each session was started for its list alone: no call goes to that process.
      if ((c.value as HostServerEntry).process === "session") { client.close(); this.#clients.delete(key); }
      return { plugin: c.pluginId, bundled: record !== undefined && isBundledMoss(record), name, entry: c.value as HostServerEntry, tools, ...(marks ? {} : { unmarked: true as const }), ...(plain === undefined ? {} : { plain }), ...(instructions === undefined ? {} : { instructions }), ...(client.resources ? { resources: true as const } : {}) };
    } finally {
      cancelTimeout?.();
    }
  }

  /** Lists every active `host` server's tools, each on its own, within its own time, and publishes each listing as
   *  it comes: a server installed or enabled since is served as soon as it answers, never behind one that hangs.
   *  Servers that went away or were refused are dropped at once, their channels closed; one that didn't answer is
   *  dropped when it fails. Resolves when every listing this call started (or joined) has ended. */
  refresh(): Promise<void> {
    // The part before the first await (the listings start here, each bundled host with them) is named in the loop watch.
    return blocking("plugin MCP: refresh", () => this.#refreshNow());
  }

  #refreshNow(): Promise<void> {
    if (this.#closed) return Promise.resolve();
    const { served, refused } = this.#keys();
    for (const { c, why } of refused) this.#o.log?.(`plugin MCP ${c.pluginId}/${this.#nameOf(c)}: refused, ${why}`);
    // A per-computer server's process starts only on a computer that ticks it: one this computer doesn't is neither
    // listed (a listing starts it) nor called here, and a channel left open to it is closed below.
    const want = new Map(served.filter(({ key, c }) => this.#runsHere(key, c) && !this.#notServed(key, c)).map(({ key, c }) => [key, c] as const));
    this.#want = want;
    let dropped = false;
    for (const key of [...this.#listed.keys()]) if (!want.has(key)) { this.#listed.delete(key); dropped = true; }
    if (dropped) this.#emitListing();
    for (const key of new Set([...this.#clients.keys(), ...[...this.#own.values()].map((c) => c.key)])) if (!want.has(key)) this.#closeClients(key);
    for (const key of [...this.#failed]) if (!want.has(key)) this.#failed.delete(key);
    for (const key of [...this.#retries.keys()]) if (!want.has(key)) this.#clearRetry(key);
    this.#sayClashes();
    return Promise.all([...want.keys()].map((key) => this.#listOne(key))).then(() => {});
  }

  /** A change to a setting or key that these servers of `pluginId` name was heard: their `relist` is about to come (after the
   *  daemon's gathering time). From now, until it has listed them, `settled` waits for them, so a turn the person sends right after
   *  saving the key is offered the plugin's tools, not only one that starts after the gathering time. */
  expectRelist(pluginId: string, servers: readonly string[]): void {
    if (this.#closed) return;
    for (const [key, c] of this.#want) {
      if (c.pluginId !== pluginId || !servers.includes(this.#nameOf(c)) || this.#expected.has(key)) continue;
      let resolve: () => void = () => {};
      const done = new Promise<void>((r) => { resolve = r; });
      this.#expected.set(key, { done, resolve });
      this.#waitedOut.delete(key);
    }
  }

  /** What `expectRelist` held for these servers, let go (the daemon stopped watching, or their relist found them gone). */
  cancelExpected(pluginId: string, servers?: readonly string[]): void {
    for (const [key] of [...this.#expected]) if (this.#keyOf(key, pluginId, servers)) this.#release(key);
  }

  #keyOf(key: string, pluginId: string, servers: readonly string[] | undefined): boolean {
    const c = this.#want.get(key);
    return c === undefined || (c.pluginId === pluginId && (servers === undefined || servers.includes(this.#nameOf(c))));
  }

  #release(key: string): void {
    const e = this.#expected.get(key);
    if (e === undefined) return;
    this.#expected.delete(key);
    this.#waitedOut.delete(key);
    e.resolve();
  }

  /** Lists again the servers of `pluginId` named in `servers` (its manifest's names): a server whose arguments or
   *  environment name a setting or a secret that just changed. Its open channel closes first, so a stdio process starts
   *  again with the new value. Only servers this computer serves now; nothing else is touched. */
  relist(pluginId: string, servers: readonly string[]): Promise<void> {
    if (this.#closed || servers.length === 0) { this.cancelExpected(pluginId, servers); return Promise.resolve(); }
    const keys = [...this.#want].filter(([, c]) => c.pluginId === pluginId && servers.includes(this.#nameOf(c))).map(([key]) => key);
    // What was expected and is not listed again here (its server left meanwhile) is let go; the rest is let go as its listing ends.
    for (const [key] of [...this.#expected]) if (!keys.includes(key) && this.#keyOf(key, pluginId, servers)) this.#release(key);
    for (const key of keys) {
      this.#closeClients(key);
      this.#relisting.add(key);
    }
    return Promise.all(keys.map((key) => this.#listOne(key).finally(() => { this.#relisting.delete(key); this.#release(key); }))).then(() => {});
  }

  /** Whether a server can't work in this build (`notServed`): logged once per reason, here and in its plugin's log. */
  #notServed(key: string, c: Contribution): boolean {
    const entry = c.value as HostServerEntry;
    let why: string | undefined;
    try {
      why = entry.type === "host" ? this.#o.notServed?.({ pluginId: c.pluginId, name: this.#nameOf(c), type: entry.type }) : undefined;
    } catch {
      why = undefined;
    }
    if (why === undefined) {
      this.#notServedSaid.delete(key);
      return false;
    }
    if (this.#notServedSaid.get(key) !== why) {
      this.#notServedSaid.set(key, why);
      const line = `MCP server ${this.#nameOf(c)} isn't served: ${why}`;
      this.#o.log?.(`plugin MCP ${c.pluginId}/${this.#nameOf(c)}: not served: ${why}`);
      try { this.#o.pluginLog?.(c.pluginId, line); } catch { /* its log is best effort */ }
    }
    return true;
  }

  /** Whether the host has stopped the plugin on purpose (a removal, a switch-off), as against a worker that failed. */
  #stoppedOnPurpose(pluginId: string): boolean {
    try { return this.#o.host.status?.(pluginId)?.state === "stopped"; } catch { return false; }
  }

  /** Whether a stopped plugin was stopped by the crash rules (as against a removal or switch-off). */
  #isCrashStopped(pluginId: string): boolean {
    try {
      const s = this.#o.host.status?.(pluginId);
      if (s?.state !== "stopped") return false;
      return isCrashStop(s.reason?.replace(/^plugin stopped:\s*/, ""));
    } catch { return false; }
  }

  /** Gives the host the instant it needs to say what happened to a plugin whose channel just closed: until its state changes (a stop
   *  marks "stopped", a crash "restarting") or `HOST_STATE_WAIT_MS` passes. */
  async #hostStateSettled(pluginId: string): Promise<void> {
    const state = (): string | undefined => { try { return this.#o.host.status?.(pluginId)?.state; } catch { return undefined; } };
    const before = state();
    if (before === "stopped" || this.#o.host.watch === undefined) return;
    await new Promise<void>((resolve) => {
      let off: Unsubscribe | undefined;
      const timer = setTimeout(done, HOST_STATE_WAIT_MS);
      function done() { clearTimeout(timer); off?.(); resolve(); }
      off = this.#o.host.watch!((s) => { if (s.pluginId === pluginId && s.state !== before) done(); });
    });
  }

  /** What the host says of a plugin that isn't running (`restarting: the worker failed: …`), for a log line. */
  /** `#why` as a call's answer may say it: the state, never what the plugin threw or printed (that is in the logs and on its page). */
  #whySaid(pluginId: string): string {
    try {
      const s = this.#o.host.status?.(pluginId);
      return s === undefined || s.state === "running" || s.state === "idle" ? "" : ` (the plugin is ${s.state}${s.reason ? `; ${WHY_ON_PAGE}` : ""})`;
    } catch {
      return "";
    }
  }

  #why(pluginId: string): string {
    try {
      const s = this.#o.host.status?.(pluginId);
      return s === undefined || s.state === "running" || s.state === "idle" ? "" : ` (the plugin is ${s.state}${s.reason ? `: ${(s.reason.match(/^\s*[A-Za-z]*Error: .*$/m)?.[0] ?? s.reason.split("\n")[0]!).trim()}`.slice(0, 300) : ""})`;
    } catch {
      return "";
    }
  }

  /** `#list` for the try after a worker went, kept on the plugin's host state. A stop, a restart or a reload closes the plugin's channels
   *  FIRST and changes its state only after its worker has answered the stop, which on a busy computer is later than `HOST_STATE_WAIT_MS`:
   *  a channel opened in between is never closed by it and would wait out the whole listing limit for a worker that is not coming back.
   *  So the try is given up the moment the host says the plugin left `running` (or was stopped); stopped on purpose ends it (the caller
   *  reads that), anything else waits (at most `HOST_RUNNING_WAIT_MS`) for the plugin to run again and lists once more, up to
   *  `RELIST_TRIES` times. */
  async #listWhileHosted(key: string, c: Contribution): Promise<Listed> {
    const watch = this.#o.host.watch;
    const state = (): string | undefined => { try { return this.#o.host.status?.(c.pluginId)?.state; } catch { return undefined; } };
    if (watch === undefined) return this.#list(key, c);
    for (let tries = 1; ; tries++) {
      const wasRunning = state() === "running";
      const sub: { off?: Unsubscribe } = {};
      const left = new Promise<string>((resolve) => {
        sub.off = watch.call(this.#o.host, (s) => { if (s.pluginId === c.pluginId && (s.state === "stopped" || (wasRunning && s.state !== "running"))) resolve(s.state); });
      });
      const listing = this.#list(key, c);
      listing.catch(() => {});
      let outcome: string | undefined;
      try {
        outcome = await Promise.race([listing.then(() => undefined), left]);
        if (outcome === undefined) return await listing;
      } finally {
        sub.off?.();
      }
      // The plugin left `running` under this try: its channel (if one opened) is let go.
      this.#closeClients(key);
      if (outcome === "stopped" || this.#stoppedOnPurpose(c.pluginId)) throw new ContractError("plugin_stopped", `plugin stopped: ${stopSaid(this.#o.host.status?.(c.pluginId)?.reason)}`);
      if (tries >= RELIST_TRIES || this.#closed || this.#want.get(key) === undefined) throw new ContractError("closed", "the plugin's worker went again during the listing");
      await this.#hostRunning(c.pluginId);
    }
  }

  /** Until the host says the plugin runs, or it is stopped, or `HOST_RUNNING_WAIT_MS` passes. */
  async #hostRunning(pluginId: string): Promise<void> {
    const state = (): string | undefined => { try { return this.#o.host.status?.(pluginId)?.state; } catch { return undefined; } };
    if (state() === "running" || state() === "stopped" || this.#o.host.watch === undefined) return;
    await new Promise<void>((resolve) => {
      let off: Unsubscribe | undefined;
      const timer = setTimeout(done, HOST_RUNNING_WAIT_MS);
      function done() { clearTimeout(timer); off?.(); resolve(); }
      off = this.#o.host.watch!((s) => { if (s.pluginId === pluginId && (s.state === "running" || s.state === "stopped")) done(); });
    });
  }

  /** What an answer of this server now counts for. */
  async #keyFor(c: Contribution): Promise<string | undefined> {
    const record = this.#o.registry.get(c.pluginId), access = (c.value as HostServerEntry).type === "stdio" && record !== undefined && isBundledMoss(record) ? this.#o.appAccess : undefined;
    const besides = await this.#o.besides?.(c.pluginId).catch(() => undefined);
    // (It can't be told what its tools depend on now: nothing is kept.)
    if (this.#o.besides !== undefined && besides === undefined) return undefined;
    return listingKey(this.#o.registry, c, this.#o.device?.() ?? this.#o.self(), JSON.stringify([besides ?? null, access === undefined ? null : [access.version, access.takes ?? null]]));
  }

  /** Whether nothing of a server runs, and nothing says it should: its plugin's host half rests, or its own program isn't started. */
  #rests(key: string, c: Contribution): boolean {
    if (this.#needed.has(key) || this.#relisting.has(key) || this.#failed.has(key) || this.#o.awake?.(c.pluginId) === true) return false;
    return (c.value as HostServerEntry).type === "stdio" ? this.#clients.get(key)?.client.live !== true : this.#stateOf(c.pluginId) === "idle";
  }

  /** Lists a server whose plugin doesn't run by what its files of now last answered, and starts nothing. False: it is to be asked. */
  async #listKept(key: string, c: Contribution, by: string | undefined): Promise<boolean> {
    if (this.#o.kept === undefined || by === undefined || !this.#rests(key, c)) return false;
    const now = this.#listed.get(key);
    if (now !== undefined && now.stopped === undefined && this.#listedFor.get(key) === by) return true;
    const kept = (await this.#o.kept().catch(() => undefined))?.get(key, by);
    const wanted = this.#want.get(key);
    if (kept === undefined || (wanted !== undefined && await this.#keyFor(wanted) !== by)) return false;
    let started = false;
    await this.#onPublishTurn(() => {
      if (this.#closed || this.#want.get(key) === undefined || (started = !this.#rests(key, c))) return;
      const record = this.#o.registry.get(c.pluginId);
      this.#listed.set(key, { plugin: c.pluginId, bundled: record !== undefined && isBundledMoss(record), name: this.#nameOf(c), entry: c.value as HostServerEntry, ...kept, kept: true });
      this.#listedFor.set(key, by);
      const names = kept.tools.map((t) => t.name).join(", ");
      this.#o.log?.(`plugin MCP ${c.pluginId}/${this.#nameOf(c)}: listed ${kept.tools.length} tool(s)${names === "" ? "" : `: ${names}`} (as it last said; it isn't started for that)`);
      this.#emitListing();
      this.#sayClashes();
    });
    return !started;
  }

  /** Something its tools may depend on was changed (a setting, a key, a sign-in; the person connected their browser): each server of `pluginId` that is
   *  listed by its own files is asked now, whatever is kept (`servers`: those named alone). Its channel stays: a call under way goes on. */
  async askAgain(pluginId: string, servers?: readonly string[]): Promise<void> {
    if (this.#closed) return;
    await Promise.all([...this.#want].filter(([, c]) => c.pluginId === pluginId && (servers === undefined || servers.includes(this.#nameOf(c))) && ownFiles(c.value)).map(async ([key]) => {
      if (!this.#expected.has(key)) this.#waitedOut.delete(key);
      this.#changedFor.add(key);
      this.#needed.add(key);
      try { await this.#listOne(key); } finally { this.#needed.delete(key); this.#changedFor.delete(key); this.#waitedOut.delete(key); this.#release(key); }
    }));
  }

  #stateOf(pluginId: string): string | undefined {
    try { return this.#o.host.status?.(pluginId)?.state; } catch { return undefined; }
  }

  /** A call to a tool that is listed as its plugin last answered: the plugin is started and says itself which tools it has. */
  async #askedNow(key: string, l: Listed, tool: string, signal: AbortSignal | undefined): Promise<Listed> {
    this.#needed.add(key);
    try {
      const aborted = new Promise<void>((done) => signal?.addEventListener("abort", () => done(), { once: true }));
      await Promise.race([this.#listOne(key), aborted]);
    } finally { this.#needed.delete(key); }
    signal?.throwIfAborted();
    const now = this.#listed.get(key), name = this.#o.registry.get(l.plugin)?.manifest?.name, plugin = typeof name === "string" ? name : name?.en ?? l.plugin;
    if (now === undefined) throw new ContractError("failed", `${plugin} didn't start${this.#whySaid(l.plugin)}, so ${tool} can't be used now. Nothing was done.`);
    if (now.stopped === undefined && !allTools(now).some((t) => t.name === tool)) throw new ContractError("not_found", `${plugin} has no tool ${tool} any more. Nothing was done. The tools it has now are offered from the next turn.`);
    return now;
  }

  /** One server's listing task: lists it, again while it was asked to, and publishes each result. */
  #listOne(key: string): Promise<void> {
    // A listing any trigger but the retry timer starts counts the tries from the beginning.
    if (!this.#retryFiring.delete(key)) this.#clearRetry(key);
    const running = this.#inflight.get(key);
    if (running !== undefined) {
      this.#againKeys.add(key);
      return running;
    }
    const task = (async () => {
      do {
        this.#againKeys.delete(key);
        const c = this.#want.get(key);
        if (c === undefined || this.#closed) return;
        const by = this.#o.kept === undefined ? undefined : await this.#keyFor(c);
        if (await this.#listKept(key, c, by)) continue;
        // Its program is started for this question alone, and let go once it answered.
        const letGo = (): boolean => this.#o.awake?.(c.pluginId) !== true && (!this.#needed.has(key) || this.#changedFor.has(key));
        const forThis = (c.value as HostServerEntry).type === "stdio" && by !== undefined && this.#clients.get(key)?.client.live !== true && letGo();
        try {
          let listed: Listed | undefined;
          let relisted = false;
          try {
            const list = () => this.#onStartTurn(() => {
              const latest = this.#want.get(key);
              if (latest === undefined || this.#closed || (this.#stoppedOnPurpose(latest.pluginId) && !this.#isCrashStopped(latest.pluginId))) return Promise.resolve(undefined);
              return this.#list(key, latest);
            });
            const pending = this.#inflight.get(key);
            const rank = pending && this.#requested.has(pending) ? undefined : this.#wakes(key, c);
            listed = await (rank === undefined || this.#o.starts === undefined ? list() : this.#o.starts.run(`mcp:${key}`, rank, list, c.pluginId));
          } catch (err) {
            // The channel closed under the listing: its plugin's worker went (a crash, a reload; the host closes its
            // channels then). Once more, on the worker that replaces it; a plugin that keeps failing fails here.
            if ((err as { code?: unknown } | null)?.code !== "closed" || this.#closed || this.#want.get(key) === undefined) throw err;
            // Stopped on purpose (being removed, switched off): nothing crashed, the server isn't wanted any more or its
            // last listing stands, so the listing ends quietly instead of retrying against a worker that won't come back.
            // The host closes a plugin's channels BEFORE it marks the plugin stopped, so a listing that fails with "closed" can
            // see the plugin still "running" for an instant: the host's state is given that instant before it is read.
            await this.#hostStateSettled(c.pluginId);
            if (this.#stoppedOnPurpose(c.pluginId) || this.#closed || this.#want.get(key) === undefined) return;
            // What the host said when the worker went, as it is now: the line is written once the second listing has an outcome (below).
            const went = `plugin MCP ${c.pluginId}/${this.#nameOf(c)}: ${(c.value as HostServerEntry).type === "stdio" ? "its program ended" : "its plugin's worker went"} during the listing${this.#why(c.pluginId)}; listing again`;
            try {
              listed = await this.#listWhileHosted(key, c);
            } catch (again) {
              // Removed or switched off while the second listing ran: not a failure either, and no line (the worker did not go
              // under a server that was still wanted; its plugin was being stopped, slower than the host's state wait).
              if (this.#stoppedOnPurpose(c.pluginId) || this.#closed || this.#want.get(key) === undefined) return;
              this.#o.log?.(went);
              throw again;
            }
            this.#o.log?.(went);
            relisted = true;
          }
          if (listed === undefined || this.#closed || this.#want.get(key) === undefined) return;
          const published = listed, word = this.#wordOf(key);
          if (word !== undefined) published.asks = word;
          await this.#onPublishTurn(async () => {
            const onListed = this.#o.prepareListed === undefined ? this.#o.onListed
              : await during("plugin MCP: prepare listing cleanup", this.#o.prepareListed).catch(() => this.#o.onListed);
            if (this.#closed || this.#want.get(key) === undefined) return;
            blocking("plugin MCP: a listing published", () => {
              const tries = this.#retries.get(key)?.n ?? 0;
              this.#clearRetry(key);
              const names = published.tools.map((t) => t.name).join(", ");
              const before = this.#listed.get(key);
              if (relisted || before === undefined || before.stopped !== undefined || before.tools.map((t) => t.name).join(", ") !== names) {
                this.#o.log?.(`plugin MCP ${c.pluginId}/${this.#nameOf(c)}: listed ${published.tools.length} tool(s)${names === "" ? "" : `: ${names}`}${tries > 0 ? ` (after ${tries} ${tries === 1 ? "try" : "tries"})` : ""}`);
              }
              this.#listed.set(key, published);
              this.#failed.delete(key);
              this.#unset.delete(key);
              if (forThis && letGo()) { published.kept = true; this.#clients.get(key)?.client.close(); this.#clients.delete(key); }
              void this.#keep(key, c, by, published);
              this.#emitListing();
              blocking("plugin MCP: tool clashes checked", () => this.#sayClashes());
              try { blocking("plugin MCP: onListed", () => onListed?.()); } catch { /* a listener never fails a listing */ }
            });
          });
        } catch (err) {
          if (this.#closed) return;
          // Its plugin went while the listing was on (removed, switched off; the host closes its channels then): the server
          // isn't wanted any more, so nothing failed and there is nothing to say (refresh already dropped what it had).
          if (this.#want.get(key) === undefined) return;
          // Stopped on purpose (being removed, switched off) while the listing was queued or opening: end quietly with no
          // failure log (a crash-stop keeps its listing marked stopped below).
          if (this.#stoppedOnPurpose(c.pluginId) && !this.#isCrashStopped(c.pluginId)) return;
          const said = err instanceof Error ? err.message : String(err);
          // A server whose command, arguments or environment name a key or setting the user hasn't set yet isn't broken:
          // it waits for the user (the re-list starts it once they set it, `relist`).
          // A web server's opener names it in the error's detail; a local program's says it in these words.
          const named = (err as { detail?: { unset?: unknown } } | null)?.detail?.unset;
          const unset = typeof named === "string" ? named : /^(?:secret|setting) (\S+) is not set$/.exec(said)?.[1];
          if (unset === undefined) this.#unset.delete(key);
          else this.#unset.set(key, unset);
          const signIn = (c.value as HostServerEntry).type === "http" ? this.#o.signInNeeded?.(c.pluginId, this.#nameOf(c)) : undefined;
          // Listed again by itself unless it waits for the user, its plugin was stopped on purpose, or it was stopped.
          const retryable = unset === undefined && signIn === undefined && (err as { code?: unknown } | null)?.code !== "plugin_stopped" && !this.#stoppedOnPurpose(c.pluginId);
          const wait = retryable ? this.#nextRetry(key) : undefined;
          if (!retryable) this.#clearRetry(key);
          const tail = !retryable ? "" : wait !== undefined ? `; trying again in ${Math.round(wait / 1000)} s` : "; it isn't tried again by itself now";
          this.#o.log?.(signIn !== undefined
            ? `plugin MCP ${c.pluginId}/${this.#nameOf(c)}: waits for the person to sign in; it is listed once they have`
            : unset !== undefined
            ? `plugin MCP ${c.pluginId}/${this.#nameOf(c)}: waits for the user${typeof named === "string" ? `: ${said}` : ` to set ${said.replace(/ is not set$/, "")}`}; it starts once they do`
            : `plugin MCP ${c.pluginId}/${this.#nameOf(c)}: its tools couldn't be listed: ${said}${this.#why(c.pluginId)}${tail}`);
          this.#failed.add(key);
          // A stopped plugin's server keeps its last listing, its calls answering why (§5.1); any other failure
          // drops it until a listing succeeds.
          const before = this.#listed.get(key);
          if (signIn !== undefined && before !== undefined) {
            this.#listed.set(key, { ...before, signIn });
            this.#emitListing();
            this.#closeClients(key);
          } else if ((err as { code?: unknown } | null)?.code === "plugin_stopped" && before !== undefined) {
            this.#listed.set(key, { ...before, stopped: err instanceof Error ? err.message : "plugin stopped" });
            this.#emitListing();
          } else {
            this.#listed.delete(key);
            this.#emitListing();
            this.#closeClients(key);
          }
        }
      } while (this.#againKeys.has(key));
    })().finally(() => { this.#inflight.delete(key); });
    this.#inflight.set(key, task);
    return task;
  }

  /** Remembers what a plugin answered for the files (and settings) it answered from, for the next start. */
  async #keep(key: string, c: Contribution, by: string | undefined, l: Listed): Promise<void> {
    if (by === undefined) return void this.#listedFor.delete(key);
    this.#listedFor.set(key, by);
    const answer = { tools: l.tools, ...(l.plain === undefined ? {} : { plain: l.plain }), ...(l.instructions === undefined ? {} : { instructions: l.instructions }), ...(l.resources === undefined ? {} : { resources: l.resources }), ...(l.asks === undefined ? {} : { asks: l.asks }) };
    try {
      const kept = await this.#o.kept?.();
      // (Changed while it was asked: it is asked again, and that answer is kept.)
      if (this.#closed || await this.#keyFor(c) !== by) { if (this.#listedFor.get(key) === by) this.#listedFor.delete(key); return; }
      kept?.put(key, c.pluginId, by, answer, (id) => this.#o.registry.get(id) !== undefined);
    } catch { /* the next start asks it */ }
  }

  /** Tells the listing's watchers (each running session's tool list follows it), as a named step. */
  #emitListing(): void {
    blocking("plugin MCP: listing watchers told", () => this.#listingWatchers.emit());
  }

  /** Forgets a server's retries: its timer stopped and its count back to none. */
  #clearRetry(key: string): void {
    const r = this.#retries.get(key);
    if (r === undefined) return;
    if (r.timer !== undefined) clearTimeout(r.timer);
    this.#retries.delete(key);
  }

  /** Sets the timer for a server's next listing by itself and returns its wait; undefined when the waits are used up
   *  (the count is dropped: the next listing any trigger starts counts afresh). */
  #nextRetry(key: string): number | undefined {
    const r = this.#retries.get(key) ?? { n: 0 };
    const wait = (this.#o.listRetryMs ?? LIST_RETRY_MS)[r.n];
    if (r.timer !== undefined) clearTimeout(r.timer);
    if (wait === undefined || this.#closed) { this.#retries.delete(key); return undefined; }
    r.n += 1;
    r.timer = setTimeout(() => {
      r.timer = undefined;
      const c = this.#want.get(key);
      if (this.#closed || c === undefined || this.#stoppedOnPurpose(c.pluginId)) return void this.#clearRetry(key);
      if (this.#inflight.has(key)) return;
      this.#retryFiring.add(key);
      void this.#listOne(key);
    }, wait);
    (r.timer as { unref?: () => void }).unref?.();
    this.#retries.set(key, r);
    return wait;
  }

  /** The place in line of a listing that wakes something (`StartLine`): a plugin's worker that doesn't run yet, or a program of its own.
   *  Undefined where nothing starts here: a web address, a server listed before, a worker that is up. */
  #wakes(key: string, c: Contribution): StartRank | undefined {
    const type = (c.value as HostServerEntry).type;
    if (type === "http" || this.#needed.has(key) || this.#listed.has(key)) return undefined;
    if (type === "host") { try { if (this.#o.host.status?.(c.pluginId)?.state === "running") return undefined; } catch { /* unknown to the host: it starts */ } }
    this.#firstWant ??= new Set(this.#want.keys());
    if (!this.#firstWant.has(key)) return START_RANK.added;
    const record = this.#o.registry.get(c.pluginId);
    if (type === "stdio" || record === undefined) return START_RANK.own;
    const { runtime, process } = record.manifest?.host ?? {};
    return hostProcessFor({ id: record.id, source: record.source, ...(runtime === undefined ? {} : { runtime }), ...(process === undefined ? {} : { process }) }) === "moss" ? START_RANK.moss : START_RANK.own;
  }

  /** Bring forward only the current listings. Keep using any valid saved answer and leave later background starts alone. */
  requestListings(): void {
    for (const task of this.#inflight.values()) this.#requested.add(task);
    this.#o.starts?.ask((id) => id.startsWith("mcp:"));
  }

  /** Waits, at most `timeoutMs`, for the first listing of every server wanted but not yet listed (one just installed
   *  or enabled), so a turn that starts right after it sees its tools. A server whose last listing failed isn't
   *  waited for. Answers the plugins asked anew after a change that haven't answered by then: the turn goes on, and is told. */
  async settled(timeoutMs: number, signal?: AbortSignal): Promise<{ id: string; name: string }[]> {
    if (signal?.aborted) return [];
    // A turn needs them: what still stands in line is listed now.
    this.requestListings();
    const began = Date.now();
    await this.#startingSettled(Math.min(timeoutMs, MCP_STARTING_PLUGIN_WAIT_MS), signal);
    if (signal?.aborted) return [];
    await this.#settledListings(timeoutMs, signal);
    // The first turn after the start only: the bundled plugins' lists, inside what is left of the first-turn bound.
    if (!this.#firstTurnHeld) {
      this.#firstTurnHeld = true;
      await this.#bundledFirstTurn(MCP_FIRST_TURN_BUNDLED_WAIT_MS - (Date.now() - began), signal);
    }
    return this.#namesOf([...this.#waitedOut].flatMap((key) => this.#want.get(key)?.pluginId ?? []));
  }

  #namesOf(ids: readonly string[]): { id: string; name: string }[] {
    return [...new Set(ids)].map((id) => {
      const name = this.#o.registry.get(id)?.manifest?.name;
      return { id, name: typeof name === "string" ? name : name?.en ?? id };
    });
  }

  /** The plugins with a server here that has not listed its tools yet and has not failed: starting, or listing now. In memory. */
  stillStarting(): { id: string; name: string }[] {
    const ids = new Set(this.#bundledLeft());
    for (const [key, c] of this.#want) if (!this.#listed.has(key) && (!this.#failed.has(key) || this.#relisting.has(key))) ids.add(c.pluginId);
    return this.#namesOf([...ids]);
  }

  /** The display names of the bundled plugins the first turn went ahead without that are still unlisted now, handed out once:
   *  a session's turn takes them, and a second call (or a turn after they are all listed) gets none. */
  takeFirstTurnLeft(): string[] {
    const ids = this.#firstTurnLeft;
    this.#firstTurnLeft = [];
    const unlisted = new Set(this.#bundledLeft());
    return ids.filter((id) => unlisted.has(id)).map((id) => {
      const name = this.#o.registry.get(id)?.manifest?.name;
      return typeof name === "string" ? name : name?.en ?? id;
    });
  }

  async #settledListings(timeoutMs: number, signal?: AbortSignal): Promise<void> {
    // A server that failed is not waited for (one that never answers would hold every turn), except while the user's own setting or
    // key is starting it: it failed because that was not set (`waits for the user to set …`), they have just set it, and a turn
    // sent now is theirs, offered its tools (`relist`).
    const pending = [...this.#inflight].filter(([key]) => !this.#waitedOut.has(key) && (this.#changedFor.has(key) || !this.#listed.has(key) && (!this.#failed.has(key) || this.#relisting.has(key)))).map(([, p]) => p);
    for (const [key, e] of this.#expected) if (!this.#waitedOut.has(key)) pending.push(e.done);
    if (pending.length === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const aborted = new Promise<void>((r) => signal?.addEventListener("abort", () => r(), { once: true }));
    await Promise.race([Promise.all(pending), aborted, new Promise<void>((r) => {
      timer = setTimeout(() => { for (const key of [...this.#changedFor, ...this.#expected.keys()]) this.#waitedOut.add(key); r(); }, timeoutMs);
    })]);
    clearTimeout(timer);
  }

  /** The bundled plugins' servers this computer serves that hold no listing yet and did not fail (one that failed is waited for only
   *  while its plugin is starting: `#startingSettled`). Read from the registry, so one whose first refresh has not run yet counts. */
  #bundledUnlisted(): { key: string; pluginId: string }[] {
    const out: { key: string; pluginId: string }[] = [];
    let served: { key: string; c: Contribution }[];
    try { served = this.#keys().served; } catch { return out; }
    for (const { key, c } of served) {
      if (this.#listed.has(key) || this.#failed.has(key) || !this.#runsHere(key, c) || this.#notServed(key, c)) continue;
      const record = this.#o.registry.get(c.pluginId);
      // A plugin switched off (or not running) lists nothing and never costs a turn its wait.
      if (record === undefined || !isBundledMoss(record) || record.enabled === false) continue;
      out.push({ key, pluginId: c.pluginId });
    }
    return out;
  }

  /** The first turn after a start: waits, at most `boundMs`, until every bundled server is listed, then goes ahead and says so once.
   *  The plugins still unlisted when it goes ahead are kept for `takeFirstTurnLeft`. */
  async #bundledFirstTurn(boundMs: number, signal?: AbortSignal): Promise<void> {
    if (this.#closed) return;
    // A server not wanted yet (the first refresh has not run) starts listing now; one already listing is joined.
    if (this.#bundledUnlisted().some(({ key }) => !this.#want.has(key))) this.refresh().catch((err: unknown) => this.#o.log?.(`plugin MCP: the first turn's listing failed: ${err instanceof Error ? err.message : String(err)}`));
    // The hold, with what is left of the bound: none when the waits before it used the bound up (a slow start), and none when no bundled
    // server is still listing (one still starting had its own wait, `#startingSettled`).
    if (boundMs > 0 && this.#bundledUnlisted().length > 0) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let offs: Unsubscribe[] = [];
      await new Promise<void>((resolve) => {
        const check = () => { if (this.#closed || this.#bundledUnlisted().length === 0) resolve(); };
        offs = [this.#listingWatchers.add(check)];
        if (signal?.aborted) return resolve();
        signal?.addEventListener("abort", () => resolve(), { once: true });
        timer = setTimeout(resolve, boundMs);
      });
      clearTimeout(timer);
      for (const off of offs) off();
    }
    if (signal?.aborted || this.#closed) return;
    // Whatever cut the hold short, the turn goes ahead without these tools, and is told so (the line here, the note for its session).
    const left = this.#bundledLeft();
    if (left.length > 0) this.#o.log?.(`plugin MCP: the first turn after the start went ahead without the tools of ${left.join(", ")} (not listed within the first turn's ${MCP_FIRST_TURN_BUNDLED_WAIT_MS} ms hold); the session opens again with them once they are listed`);
    this.#firstTurnLeft = left;
  }

  /** The bundled plugins a first turn goes without: those with a server here that holds no listing, still listing or not yet asked
   *  (`#bundledUnlisted`), or refused while the host still reports the plugin as starting. */
  #bundledLeft(): string[] {
    const ids = new Set(this.#bundledUnlisted().map((x) => x.pluginId));
    for (const [key, c] of this.#want) {
      if (this.#listed.has(key) || !this.#failed.has(key) || ids.has(c.pluginId)) continue;
      const record = this.#o.registry.get(c.pluginId);
      if (record === undefined || !isBundledMoss(record) || record.enabled === false) continue;
      let state: string | undefined;
      try { state = this.#o.host.status?.(c.pluginId)?.state; } catch { state = undefined; }
      if (state === "starting") ids.add(c.pluginId);
    }
    return [...ids];
  }

  /** Servers this computer serves that hold no listing, whose plugin the host says is starting (`HostedState`). */
  #unlistedStarting(): { key: string; pluginId: string }[] {
    const out: { key: string; pluginId: string }[] = [];
    // A plugin given up on that has listed everything since is waited for again if it ever starts again unlisted.
    for (const id of [...this.#startingGaveUp]) if (![...this.#want].some(([key, c]) => c.pluginId === id && !this.#listed.has(key))) this.#startingGaveUp.delete(id);
    for (const [key, c] of this.#want) {
      if (this.#listed.has(key)) continue;
      let state: string | undefined;
      try { state = this.#o.host.status?.(c.pluginId)?.state; } catch { state = undefined; }
      // A plugin a wait already gave up on stays unwaited for until its state changes or it lists (`#startingGaveUp`).
      if (state === "starting" && !this.#startingGaveUp.has(c.pluginId)) out.push({ key, pluginId: c.pluginId });
    }
    return out;
  }

  /** Waits, at most `boundMs`, while a plugin the host reports as starting has a server without a listing, ending as
   *  soon as each is listed or its plugin is no longer starting. At the bound it goes ahead and says so, once per
   *  plugin (`#startingSaid`). Returns at once when no plugin is starting. */
  async #startingSettled(boundMs: number, signal?: AbortSignal): Promise<void> {
    const first = this.#unlistedStarting();
    if (this.#closed || first.length === 0) return;
    const end = Date.now() + boundMs;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let offs: Unsubscribe[] = [];
    await new Promise<void>((resolve) => {
      const check = () => { if (this.#closed || this.#unlistedStarting().length === 0) resolve(); };
      offs = [this.#listingWatchers.add(check), ...(this.#o.host.watch === undefined ? [] : [this.#o.host.watch(check)])];
      if (signal?.aborted) return resolve();
      signal?.addEventListener("abort", () => resolve(), { once: true });
      timer = setTimeout(resolve, boundMs);
    });
    clearTimeout(timer);
    for (const off of offs) off();
    // A cancelled turn does not wait for the relisting.
    if (signal?.aborted) return;
    // A plugin that came up has its servers listed again at once (`#relistPlugin`): that listing, inside what is left of the bound.
    const listing = first.map(({ key }) => this.#inflight.get(key)).filter((p): p is Promise<void> => p !== undefined);
    if (listing.length > 0 && Date.now() < end) {
      let t: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([Promise.all(listing), new Promise<void>((r) => { t = setTimeout(r, end - Date.now()); })]);
      clearTimeout(t);
    }
    // A turn that was cancelled, or one whose wait ended because the plugin came up, gave up on nothing.
    if (signal?.aborted) return;
    for (const { pluginId } of this.#unlistedStarting()) {
      // Not waited for again until it leaves `starting` or lists: a plugin stuck there costs one turn the bound, not every turn.
      this.#startingGaveUp.add(pluginId);
      if (this.#startingSaid.has(pluginId)) continue;
      this.#startingSaid.add(pluginId);
      this.#o.log?.(`plugin MCP ${pluginId}: still starting after ${boundMs} ms; a turn went ahead without its tools, and the session opens again with them once they are listed`);
    }
  }

  /** The bundled tools by name, each with its server's key, and the names two or more bundled servers give (refused
   *  for all of them: `mcp__moss__<name>` must be one server's). */
  #bundledTools(): { byName: Map<string, string>; clashes: Map<string, string[]> } {
    const claims = new Map<string, string[]>();
    if (this.#o.bundledServer === undefined) return { byName: new Map(), clashes: new Map() };
    for (const [key, l] of this.#listed) {
      if (!l.bundled) continue;
      for (const t of l.tools) claims.set(t.name, [...(claims.get(t.name) ?? []), key]);
    }
    const byName = new Map<string, string>();
    const clashes = new Map<string, string[]>();
    for (const [name, keys] of claims) (keys.length === 1 ? byName.set(name, keys[0]!) : clashes.set(name, keys));
    return { byName, clashes };
  }

  /** Logs the bundled tool names refused for a clash, once each time the set changes, naming every server that gives one. */
  #sayClashes(): void {
    const { clashes } = this.#bundledTools();
    const lines = [...clashes].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([name, keys]) =>
      `the tool ${mcpToolName(this.#o.bundledServer!, name)} is refused: ${keys.map((k) => `${this.#listed.get(k)!.plugin}/${this.#listed.get(k)!.name}`).join(" and ")} both give it`);
    const said = lines.join("\n");
    if (said === this.#clashSaid) return;
    this.#clashSaid = said;
    for (const line of lines) this.#o.log?.(`plugin MCP: ${line}`);
  }

  /** The name a session sees `key`'s server under. */
  #exposed(key: string, bundled: boolean): string {
    return bundled && this.#o.bundledServer !== undefined ? this.#o.bundledServer : key;
  }

  /** The key of the server that runs `server`'s `tool` as a session names them: with `bundledServer` set, that name and
   *  a bundled tool's name give its bundled server, and a bundled server's own key is never a session's name; any other
   *  name is its key. */
  #resolve(server: string, tool: string | undefined): string | undefined {
    const shared = this.#o.bundledServer;
    if (shared === undefined) return server;
    if (server === shared) return tool === undefined ? undefined : this.#bundledTools().byName.get(tool);
    return this.#listed.get(server)?.bundled === true ? undefined : server;
  }

  /** Where `server`'s `tool` runs, as a session names them (`mcp__web__WebSearch` is `web` and `WebSearch`): lane J's
   *  router asks per tool, since bundled servers can share one name (`bundledServer`). */
  placement(server: string, tool?: string): McpServerPlacement | undefined {
    const key = this.#resolve(server, tool);
    return key === undefined ? undefined : this.#placementOf(key, server);
  }

  #placementOf(key: string, name: string = key): McpServerPlacement | undefined {
    const l = this.#listed.get(key);
    if (l === undefined) return undefined;
    const home = this.#atHome(l.plugin, l.entry);
    if (!isLocal(l.entry)) return { name, kind: "remote", computers: [] };
    // Exactly the computers that tick it: none ticked (no OK card answered on any computer), or no list, runs it nowhere.
    const computers = this.#o.computers?.(key) ?? [];
    // (Used at home only: this one, whatever others have a copy.)
    return home ? { name, kind: "local", computers: computers.filter((c) => c === this.#o.self()), home } : { name, kind: "local", computers: [...computers] };
  }

  /** Whether a server is used only from the environment its sessions live on (`computers/plugin-place.ts`), now. */
  #atHome(plugin: string, entry: HostServerEntry): true | undefined {
    return isLocal(entry) && placeOf(this.#o.registry, plugin, entry) === "home" ? true : undefined;
  }

  /** The `perComputer` servers the plugins declare, with their plugin, whether this computer ticks them or not: what
   *  lane J's node ticks per computer (`localServers`). Read from the registry, so naming one starts nothing. */
  localServers(): { server: string; plugin: string; bundled: boolean }[] {
    // Only plugins installed, enabled and OK'd HERE (a synced plugin not OK'd here is never offered for a tick, so J's
    // first-run adoption can't tick it), whether their servers run yet or not.
    return this.#keys().served.filter(({ c }) => {
      if (!isLocal(c.value as HostServerEntry)) return false;
      const record = this.#o.registry.get(c.pluginId);
      return record !== undefined && record.enabled === true && this.#okd(record);
    }).map(({ key, c }) => {
      const record = this.#o.registry.get(c.pluginId);
      // A bundled plugin's server: the node ticks it here by rule, unless the user unticked it (lane J's ticks).
      return { server: key, plugin: c.pluginId, bundled: record !== undefined && isBundledMoss(record) };
    });
  }

  /** Whether `key`'s process may run on this computer: any server but a per-computer one, and a per-computer one only
   *  while its plugin is enabled with the user's OK covering its tree as it is now (no switch-off, revoked OK, changed
   *  tree), and while it's ticked here (lane J's `computers`). With no list it fails closed: no per-computer server
   *  starts. Asked at every refresh, so one that stops qualifying is closed there, its process stopped with it (a
   *  stdio server's channel close ends its process group, `computers/stdio-mcp.ts`). */
  #runsHere(key: string, c: Contribution): boolean {
    if (!isLocal(c.value as HostServerEntry)) return true;
    const record = this.#o.registry.get(c.pluginId);
    if (record === undefined || record.enabled !== true || !this.#okd(record)) return false;
    return this.#o.computers?.(key).includes(this.#o.self()) ?? false;
  }

  /** The fields `server`'s `tool` carries, as a session names them. */
  fields(server: string, tool?: string): McpFields {
    const key = this.#resolve(server, tool);
    const l = key === undefined ? undefined : this.#listed.get(key);
    const p = key === undefined ? undefined : this.#placementOf(key);
    return l === undefined || p === undefined ? {} : placementFields(p, l.tools).fields;
  }

  /** The plugin, server (its own name, as its manifest has it) and tool that a session of `kind`'s call `call`
   *  (`mcp__<served key>__<tool>`) is routed to, from this computer's own listing: found by comparing each tool's full
   *  served name with the call's, never by splitting the call's name, so a crafted name borrows nothing, and only a
   *  name served exactly once routes anywhere. A server
   *  another computer lists isn't one (its plugin's tree is that computer's). For the approval policy's declared
   *  lists (`pluginToolReadOnly`, `pluginToolContained`), asked at each call. */
  routedTool(kind: "bot" | "side-thread" | "agent" | "coding", call: string, backend?: string, bot?: string): { plugin: string; server: string; tool: string } | undefined {
    const { clashes } = this.#bundledTools();
    // Every full name this computer serves, wherever it routes: a name served twice (two servers, or one listing a
    // tool twice) routes to none, so a declared list never answers for a call that could reach something else.
    let found: { plugin: string; server: string; tool: string } | undefined;
    let times = 0;
    for (const [key, l] of this.#listed) {
      const serves = servesScope(this.#scopeOf(l.plugin, l.entry), { kind, ...(bot === undefined ? {} : { bot }) }, l.plugin);
      if (!serves || !servesBackend(this.#o.registry, l.plugin, kind, backend)) continue;
      const served = this.#exposed(key, l.bundled);
      const shared = l.bundled && this.#o.bundledServer !== undefined;
      for (const t of toolsOf(l, kind)) {
        if (shared && clashes.has(t.name)) continue;
        if (`mcp__${served}__${t.name}` !== call) continue;
        times++;
        found = { plugin: l.plugin, server: l.name, tool: t.name };
      }
    }
    return times === 1 ? found : undefined;
  }

  /** Listed servers in the registry's deterministic wanted order (async listings may finish out of order). */
  #orderedListed(): [string, Listed][] {
    const out: [string, Listed][] = [];
    const seen = new Set<string>();
    for (const key of this.#want.keys()) {
      const l = this.#listed.get(key);
      if (l !== undefined) { out.push([key, l]); seen.add(key); }
    }
    for (const [key, l] of this.#listed) if (!seen.has(key)) out.push([key, l]);
    return out;
  }

  /** The servers a session of `kind` gets, as the driver lists them (`BotDriverDeps.mcp.servers`); an agent's or a
   *  coding session's only from plugins whose `onlyBackends` name its `backend` (default MOSS's own). */
  /** An attached session registers a stable list. Calls use its current environment.
   *  Tools only other environments have are searchable through `remoteOnly`. */
  servers(kind: "bot" | "side-thread" | "agent" | "coding", backend?: string, bot?: string, opts?: { keepOff?: boolean; level?: Level | undefined; oneHome?: boolean; pagesOnly?: boolean }): BotMcpServer[] {
    const out: BotMcpServer[] = [];
    const { clashes } = this.#bundledTools();
    for (const [key, l] of this.#orderedListed()) {
      const serves = servesScope(this.#scopeOf(l.plugin, l.entry), { kind, ...(bot === undefined ? {} : { bot }) }, l.plugin);
      if (!serves || !servesBackend(this.#o.registry, l.plugin, kind, backend)) continue;
      const server = this.#exposed(key, l.bundled);
      const p = this.#placementOf(key, server)!;
      const loads = l.entry.tools ?? {};
      const shared = l.bundled && this.#o.bundledServer !== undefined;
      // A tool only an MCP App's page may call (`_meta.ui.visibility` without `model`) is never offered to a model.
      const candidates = toolsOf(l, kind).filter((t) => opts?.pagesOnly ? t.ui?.entry === true : t.ui === undefined || t.ui.visibility.includes("model"));
      const offered = shared ? candidates.filter((t) => !clashes.has(t.name)) : candidates;
      if (shared && offered.length === 0) continue;
      const oneHome = opts?.oneHome === true && p.kind === "local";
      const follows = oneHome && this.#followsAttach(l.plugin);
      // One home: the tool's own schema, the same wherever the session is attached (no `computer` field).
      const placed = oneHome ? { ...p, computers: [] } : p;
      // (`preloadWith`: the bot has picked what these tools are for.)
      const withPick = l.bundled && bot !== undefined && (kind === "bot" || kind === "side-thread") && l.entry.preloadWith !== undefined && this.#o.picked?.(l.plugin, l.entry.preloadWith, bot) === true;
      const tools: BotMcpTool[] = this.#withSetting(server, placementFields(placed, offered).tools.map((t) => {
        // The text for the session's level (`_meta["moss/descriptionByLevel"]`), else `*`, else its own description.
        const description = descriptionAt(t.description, t.descriptionByLevel, opts?.level);
        return {
          name: t.name,
          ...(opts?.level !== undefined && t.descriptionByLevel !== undefined ? { descriptionLevel: opts.level } : {}),
          ...(description === undefined ? {} : { description }),
          inputSchema: t.inputSchema,
          load: withPick ? "preload" : declaredLoad(l.bundled, loads, t.name),
          ...(t.title === undefined ? {} : { title: t.title }),
          ...(t.ui === undefined ? {} : { ui: t.ui }),
          ...(follows ? { followsAttach: true as const } : {}),
        };
      }), opts?.keepOff === true);
      // Every tool of it turned off: the server is not offered at all (no empty block, no instructions about nothing).
      if (tools.length === 0 && offered.length > 0) continue;
      out.push({ server, plugin: l.plugin, tools, ...(l.instructions === undefined ? {} : { instructions: l.instructions }), ...(p.kind === "local" ? { computers: p.computers } : {}), ...(p.home === true ? { atHome: true as const } : {}), reachable: true });
    }
    // Servers other computers run fill the names this one doesn't list. This computer's own listing wins, a server it
    // lists but scopes out for this kind included; a reserved name, or one this computer's registry gives to another
    // plugin, is never taken from a remote listing. With `bundledServer` set, a bundled plugin's server another computer
    // lists comes under that name: taken only for a plugin this computer's registry says is bundled, and only for tool
    // names no bundled server listed here gives.
    // One home: another computer's servers are never registered (`remoteOnly` lists them for `Glossary` and `run_tool`).
    if (opts?.oneHome === true || opts?.pagesOnly) return out;
    out.push(...this.#remoteFill(kind, bot, out, opts?.keepOff === true, false));
    return out;
  }

  /** What a plugin that is on still waits for before all its tools can be had; undefined: nothing. */
  waitsFor(pluginId: string): PluginWait | undefined {
    const mine = [...this.#want].filter(([, c]) => c.pluginId === pluginId);
    const signIn = mine.find(([, c]) => (c.value as HostServerEntry).type === "http" && this.#o.signInNeeded?.(pluginId, this.#nameOf(c)) !== undefined);
    if (signIn !== undefined) return { why: "sign-in", server: this.#nameOf(signIn[1]) };
    for (const [key] of mine) { const name = this.#unset.get(key); if (name !== undefined) return { why: "value", name }; }
    const unlisted = mine.filter(([key]) => this.#failed.has(key) && !this.#listed.has(key));
    return unlisted.length === 0 ? undefined : { why: "unlisted", ...(unlisted.some(([key]) => this.#retries.get(key)?.timer !== undefined) ? { retrying: true } : {}) };
  }

  /** The remote servers a session of this kind would get that wait for the person's sign-in, listed before or never. */
  signInsNeeded(kind: "bot" | "side-thread" | "agent" | "coding", backend?: string, bot?: string): { plugin: string; server: string }[] {
    return [...this.#want.values()].filter((c) => {
      const entry = c.value as HostServerEntry;
      return entry.type === "http" && this.#o.signInNeeded?.(c.pluginId, this.#nameOf(c)) !== undefined
        && servesScope(this.#scopeOf(c.pluginId, entry), { kind, ...(bot === undefined ? {} : { bot }) }, c.pluginId) && servesBackend(this.#o.registry, c.pluginId, kind, backend);
    }).map((c) => ({ plugin: c.pluginId, server: this.#nameOf(c) }));
  }

  /** The servers other computers run that fill names this computer doesn't list itself, by the rules of `servers`. */
  #remoteFill(kind: "bot" | "side-thread" | "agent" | "coding", bot: string | undefined, have: readonly BotMcpServer[], keepOff: boolean, raw: boolean): BotMcpServer[] {
    const listed = raw && this.#o.otherServers !== undefined ? this.#o.otherServers(kind, bot) : this.#o.remoteServers?.(kind, bot, raw ? { raw: true } : undefined) ?? [];
    const out: BotMcpServer[] = [];
    const { clashes } = this.#bundledTools();
    const declared = new Map(this.#keys().served.map(({ key, c }) => [key, c.pluginId] as const));
    const ownBundled = new Set([...this.#listed.values()].filter((l) => l.bundled).flatMap((l) => l.tools.map((t) => t.name)));
    for (const r of listed) {
      if (this.#o.bundledServer !== undefined && r.server === this.#o.bundledServer) {
        const record = this.#o.registry.get(r.plugin);
        if (record === undefined || !isBundledMoss(record)) continue;
        const tools = this.#withSetting(r.server, r.tools.filter((t) => !ownBundled.has(t.name) && !clashes.has(t.name)), keepOff);
        if (tools.length > 0) out.push({ ...r, tools });
        continue;
      }
      if (this.#listed.has(r.server) || have.some((s) => s.server === r.server) || out.some((s) => s.server === r.server)) continue;
      if (RESERVED_NAMES.includes(r.server) || !isServerKey(r.server)) continue;
      const owner = declared.get(r.server);
      if (owner !== undefined && owner !== r.plugin) continue;
      const tools = this.#withSetting(r.server, r.tools, keepOff);
      if (tools.length === 0 && r.tools.length > 0) continue;
      out.push({ ...r, tools });
    }
    return out;
  }

  /** The tools only other computers have (their servers this computer doesn't list itself), for an attached session: never
   *  registered as its tools, found through `Glossary` and run with `run_tool` on the environment named. Each tool with its
   *  own schema (no placement field) and the computers that run it (`computers`). In memory.
   *  The person's own apps (`macPart`) that home has too are among them, marked `home`, with the other computers alone: home's answer first, and
   *  `run_tool` reaches another Mac's when the person names it. */
  remoteOnly(kind: "bot" | "side-thread" | "agent" | "coding", backend?: string, bot?: string): BotMcpServer[] {
    const have = this.servers(kind, backend, bot, { oneHome: true, keepOff: true }), self = this.#o.self();
    const apps = this.servers(kind, backend, bot, { oneHome: true }).flatMap((s): BotMcpServer[] => {
      const computers = macPart(s.plugin) === undefined ? [] : (s.computers ?? []).filter((c) => c !== self);
      return computers.length === 0 || s.tools.length === 0 ? [] : [{ ...s, computers, home: true }];
    });
    return [...this.#remoteFill(kind, bot, have, false, true), ...apps];
  }

  /** A built-in tool that acts on its own machine's screen: a bundled plugin's server whose plugin brings a native helper of its own
   *  (its manifest's `helper`). Its calls follow an attached session (`BotMcpTool.followsAttach`). One that only borrows another's helper
   *  (`helper.of`: the person's own apps, through MOSS Connect) does not serve phone tabs. No plugin is named here. */
  #followsAttach(pluginId: string): boolean {
    const record = this.#o.registry.get(pluginId);
    if (record === undefined || !isBundledMoss(record)) return false;
    const helper = (record.manifest as { helper?: { of?: unknown } | null } | undefined)?.helper;
    return helper !== undefined && helper !== null && helper.of === undefined;
  }

  /** The user's tool setting applied to one server's tools as they are offered (the one place it is read for a list):
   *  `off` leaves a tool out (kept, marked `off`, only for a caller that must say why a call is refused), `always`
   *  preloads it, `on-demand` puts it behind `Glossary`. A tool the user chose nothing for stays exactly as it was. */
  #withSetting<T extends BotMcpTool>(server: string, tools: readonly T[], keepOff: boolean): T[] {
    const get = this.#o.availability;
    if (get === undefined) return [...tools];
    const out: T[] = [];
    for (const t of tools) {
      const a = get(server, t.name);
      if (a === undefined) out.push(t);
      else if (a === "off") { if (keepOff) out.push({ ...t, off: true }); }
      else out.push({ ...t, load: a === "always" ? "preload" : "on-demand" });
    }
    return out;
  }

  /** MCP Apps: every tool of the server as the session names it, with the page it names and who may call it, whether a
   *  model is offered it or not (an app-only tool is not). Empty for a server this computer doesn't serve. */
  uiTools(server: string, tool?: string): { name: string; ui?: ToolUi }[] {
    const key = this.#resolve(server, tool);
    const l = key === undefined ? undefined : this.#listed.get(key);
    return l === undefined ? [] : l.tools.map((t) => ({ name: t.name, ...(t.ui === undefined ? {} : { ui: t.ui }) }));
  }

  /** MCP Apps: `resources/read` of a page, on the connection that already serves the tool (the plugin's own channel or the
   *  core's client to its url), as the session's caller. Only a server this computer runs: another computer's is refused. */
  async readUi(server: string, tool: string, uri: string, as: Caller, o: { signal?: AbortSignal } = {}): Promise<{ uri: string; mimeType?: string; text?: string; blobBase64?: string; _meta?: unknown }[]> {
    const key = this.#resolve(server, tool);
    const l = key === undefined ? undefined : this.#listed.get(key);
    if (key === undefined || l === undefined) throw new ContractError("not_found", "this environment doesn't serve that plugin's server");
    if (!this.#runsHere(key, { pluginId: l.plugin, value: l.entry } as Contribution)) throw new ContractError("not_found", "that plugin's server runs on another environment");
    const r = await this.#on(key, l, sessionOf(as), (client) => client.request("resources/read", { uri }, { as, pages: true, ...(o.signal === undefined ? {} : { signal: o.signal }), timeoutMs: 15_000 }));
    const contents = isObject(r) && Array.isArray(r.contents) ? r.contents : [];
    // The client caps one message at 8 MiB as it reads (http: `HTTP_MCP_MESSAGE_MAX`, stdio: `STDIO_MCP_LINE_MAX`); a page the
    // reader and the bridge take is far smaller, so a body over this is refused here before anything copies it.
    let total = 0;
    for (const c of contents) if (isObject(c)) total += (typeof c.text === "string" ? c.text.length : 0) + (typeof c.blob === "string" ? c.blob.length : 0);
    if (total > READ_UI_MAX) throw new ContractError("invalid", "that resource is bigger than a page may be");
    // What a page needs (its domains, its ways to be shown) stands on it or on its entry in the server's list; what stands on the page counts.
    const bare = contents.find((c) => isObject(c) && c.uri === uri && c.mimeType !== undefined && !hasUiMeta(c._meta)) as Record<string, unknown> | undefined;
    if (bare !== undefined && uri === l.tools.find((t) => t.name === tool)?.ui?.resourceUri) {
      const said = await this.#on(key, l, sessionOf(as), (client) => this.#listedMeta(client, uri, as)).catch(() => undefined);
      if (said !== undefined) bare._meta = said;
    }
    return contents.filter(isObject).slice(0, 8).map((c) => ({
      uri: typeof c.uri === "string" ? c.uri : "",
      ...(typeof c.mimeType === "string" ? { mimeType: c.mimeType } : {}),
      ...(typeof c.text === "string" ? { text: c.text } : {}),
      ...(typeof c.blob === "string" ? { blobBase64: c.blob } : {}),
      ...(c._meta !== undefined ? { _meta: c._meta } : {}),
    }));
  }

  /** What the server's list of resources says of a page. */
  async #listedMeta(client: ChannelClient, uri: string, as: Caller): Promise<unknown> {
    let cursor: string | undefined, pages = 0;
    do {
      const r = await client.request("resources/list", cursor === undefined ? {} : { cursor }, { as, pages: true, timeoutMs: 5_000 });
      for (const x of isObject(r) && Array.isArray(r.resources) ? r.resources : []) if (isObject(x) && x.uri === uri) return hasUiMeta(x._meta) ? x._meta : undefined;
      cursor = isObject(r) && typeof r.nextCursor === "string" ? r.nextCursor : undefined;
    } while (cursor !== undefined && ++pages < RESOURCE_PAGES);
    return undefined;
  }

  /** What this computer's own registry says of `plugin`'s server `name`, for lane J's node to check a remote listing
   *  against: its key here and its scope here. It answers only when the plugin is installed HERE, enabled, running (or
   *  stopped, still on), OK'd for its folder as it is now (a bundled one is the core's own), and its manifest declares
   *  a per-computer `host` server of exactly that name, served under a key no other plugin here also reaches (`#keys`
   *  refuses every claimant of a shared key: `a-b/c`'s and `a/b-c`'s `x` are both `a-b-c-x`). The key always comes
   *  from this registry, never from the peer's strings. Undefined otherwise. */
  known(plugin: string, name: string): { server: string; exposed: string; scope: "bots" | "agents" | "both"; home?: true } | undefined {
    const record = this.#o.registry.get(plugin);
    if (record === undefined || record.enabled !== true || (record.state !== "running" && record.state !== "stopped")) return undefined;
    if (!this.#okd(record)) return undefined;
    const hit = this.#keys().served.find(({ c }) => c.pluginId === plugin && this.#nameOf(c) === name);
    if (hit === undefined || !isLocal(hit.c.value as HostServerEntry)) return undefined;
    // A server scoped to its own bot isn't another computer's to serve: a listing can't carry whose bot it is.
    const scope = this.#scopeOf(plugin, hit.c.value as HostServerEntry);
    if (scope === "own-bot") return undefined;
    // (`home`: another computer's copy of it is none of a session's here, so nothing of it is listed.)
    return { server: hit.key, exposed: this.#exposed(hit.key, isBundledMoss(record)), scope, ...(this.#atHome(plugin, hit.c.value as HostServerEntry) ? { home: true as const } : {}) };
  }

  /** Whether the user's OK covers the plugin's folder as it is now: a bundled one is the core's own; a child carries
   *  no OK of its own when its tree's covers it, so a child without one is judged by its tree's top-level plugin. */
  #okd(record: PluginRecord): boolean {
    if (isBundledMoss(record)) return true;
    const own = record.okHash !== undefined ? record : this.#o.registry.get(topPluginIdOf(record.id));
    return own !== undefined && own.okHash !== undefined && own.okHash === own.treeHash;
  }

  /** A server's scope: its entry's, else its plugin's, else its tree's (`scopeOf`, the one rule's). */
  #scopeOf(plugin: string, entry: HostServerEntry): PluginScope {
    return scopeOf(this.#o.registry, plugin, entry.scope);
  }

  /** Every server listed here with the tools it gives, local or not, by the key a bot sees it under: the Tools tab's list. */
  toolListing(): { server: string; plugin: string; name: string; connector?: boolean; unmarked?: boolean; tools: { name: string; title?: string; declared: "preload" | "on-demand"; readOnly?: boolean }[] }[] {
    return this.#orderedListed().map(([key, l]) => {
      const loads = l.entry.tools ?? {};
      return {
        server: this.#exposed(key, l.bundled), plugin: l.plugin, name: l.name,
        // Whether it is a connector (`approvals/connector-tools.ts`), and each tool as its server marks it: what its tools start at.
        ...(isConnectorServer(this.#o.registry.get(l.plugin), l.entry) ? { connector: true, ...(l.unmarked === true ? { unmarked: true } : {}) } : {}),
        // `declared`: what the manifest says, which is the tool setting's default.
        tools: allTools(l).map((t) => ({ name: t.name, ...(t.title === undefined ? {} : { title: t.title }), declared: declaredLoad(l.bundled, loads, t.name), ...(t.annotations?.readOnlyHint === true ? { readOnly: true } : {}) })),
      };
    });
  }

  /** The per-computer servers listed here, for lane J's node to serve to the other computers (`mcp.list`; the node
   *  keeps only what's ticked here). */
  listing(): PluginMcpListing[] {
    const out: PluginMcpListing[] = [];
    for (const [server, l] of this.#orderedListed()) {
      // One used at home only is no other computer's to see: a session there has its own copy or none.
      if (!isLocal(l.entry) || this.#atHome(l.plugin, l.entry)) continue;
      const scope = this.#scopeOf(l.plugin, l.entry);
      // Scoped to its own bot: served here only (a listing can't carry whose bot it is).
      if (scope === "own-bot") continue;
      const loads = l.entry.tools ?? {};
      out.push({
        server, plugin: l.plugin, name: l.name, exposed: this.#exposed(server, l.bundled),
        // The by-level texts are this computer's own: the wire carries the plain description alone.
        tools: l.tools.map(({ descriptionByLevel: _texts, ...t }) => ({ ...t, load: declaredLoad(l.bundled, loads, t.name) })),
        ...(l.instructions === undefined ? {} : { instructions: l.instructions }),
        // Always stated: a remote listing with no scope serves no one (lane J's node).
        scope,
      });
    }
    return out;
  }

  /** Whether the server behind `served` (a tool as a session is offered it, by its server's key and name) asks the person itself,
   *  app by app (`appAccess`): the build's own, and it confirmed that on the channel it was listed on; one that rests, when it last answered (the
   *  same files, and the same words from this side), which its next call holds it to (`call`). `modules`: whether its scripts have imports and the
   *  network. Undefined: it doesn't, and its calls are judged as any tool's. */
  asksPerApp(server: string, tool: string): { modules: boolean } | undefined {
    const key = this.#resolve(server, tool);
    const l = key === undefined ? undefined : this.#listed.get(key);
    if (key === undefined || l === undefined || !l.bundled || l.stopped !== undefined) return undefined;
    return this.#wordOf(key) ?? (l.kept === true ? l.asks : undefined);
  }

  #wordOf(key: string): { modules: boolean; locked?: true } | undefined {
    const said = this.#clients.get(key)?.client.confirmed;
    return said === undefined ? undefined : { modules: said.modules !== false, ...(said.locked === true ? { locked: true } : {}) };
  }

  /** Whether a server that asks app by app says which of its acts work while the screen is locked (`locked` in a question). */
  worksWhileLocked(): boolean {
    return [...this.#listed].some(([key, l]) => l.bundled && l.stopped === undefined && (this.#wordOf(key) ?? (l.kept === true ? l.asks : undefined))?.locked === true);
  }

  /** Whether an attached session's call of that tool runs on the environment it is attached to (`BotMcpTool.followsAttach`). */
  followsAttach(server: string, tool: string): boolean {
    const key = this.#resolve(server, tool);
    const l = key === undefined ? undefined : this.#listed.get(key);
    return l !== undefined && this.#followsAttach(l.plugin);
  }

  /** The calls that run on each server now, by session: whose question a server's own request is. */
  readonly #calling = new Map<string, Map<string, { as: Caller; n: number; refusals: Set<string> }>>();
  /** A question of the server's doesn't say which of a session's calls it is for: its card is for all that aren't over. */
  readonly #cards = new OpenCalls();
  /** `refusals`: what the engine itself refused the session's calls there (`AppAccessReply`), for their results. */
  #calls(server: string, session: string, as: Caller): { refusals: ReadonlySet<string>; over(): void } {
    let of = this.#calling.get(server);
    if (of === undefined) this.#calling.set(server, of = new Map());
    let at = of.get(session);
    if (at === undefined) of.set(session, at = { as, n: 1, refusals: new Set() });
    else { at.n++; at.as = as; }
    const call = this.#cards.begin(`${server}\0${session}`);
    return {
      refusals: at.refusals,
      over: () => {
        const now = of.get(session);
        call.over();
        if (now === undefined || --now.n > 0) return;
        of.delete(session);
        if (this.#clients.get(server)?.client.confirmed !== undefined) this.#o.appAccess?.over?.({ as, session });
      },
    };
  }

  /** The sessions that used the screen here since they were last done with it, and through which servers. */
  readonly #onScreen = new Map<string, Set<string>>();

  screenSessions(): readonly string[] { return [...this.#onScreen.keys()]; }

  /** A session is done with the screen (its turn ended, the person's stop, the pause, its end, the permission taken back): OpenSky lets go of what it kept
   *  for it, such as the area its pictures were held to. An older OpenSky doesn't know the word. Said once. */
  screenEnded(session: string): void {
    const servers = this.#onScreen.get(session);
    if (servers === undefined) return;
    this.#onScreen.delete(session);
    for (const server of servers) this.#clients.get(server)?.client.tell(SCREEN_ENDED, { _meta: { [SESSION_META]: session } });
  }

  readonly #running = new Map<string, Set<AbortController>>();
  /** Ends what a session runs now on the servers that work with the screen; each such call answers `why`. */
  endOnScreen(session: string, why: string): void { for (const c of this.#running.get(session) ?? []) c.abort(new EndedOnScreen(why)); }

  /** Runs one tool call on this computer (lane J's `McpCaller`), as the session's caller. */
  readonly call: McpCaller = async ({ server: named, tool, input, as, signal, session, sessionLevel, descriptionShown, pages, callId: toolUse }) => {
    const server = this.#resolve(named, tool);
    if (server === undefined && named === this.#o.bundledServer) throw new ContractError("not_found", `no tool ${mcpToolName(named, tool)}`);
    let l = server === undefined ? undefined : this.#listed.get(server);
    if (l === undefined || server === undefined) throw new ContractError("not_installed", `no MCP server ${named}`);
    // Its tick may have gone since the listing: then nothing starts it here, and its channel closes.
    if (isLocal(l.entry) && !(this.#o.computers?.(server).includes(this.#o.self()) ?? false)) {
      this.#closeClients(server);
      throw new ContractError("not_installed", `the MCP server ${server} isn't ticked on this environment`);
    }
    if (l.stopped !== undefined) throw new ContractError("plugin_stopped", l.stopped);
    if (l.signIn !== undefined) {
      throw new ContractError("refused", this.#showSignIn(l, l.signIn, as));
    }
    if (!allTools(l).some((t) => t.name === tool)) throw new ContractError("not_found", `the MCP server ${server} has no tool ${tool}`);
    // A tool the user turned off is refused whoever calls it and however the caller learned its name (a running session's
    // cached list, a bridge's, a remote computer's call), read now and not as the session's list had it.
    if (this.#o.availability?.(this.#exposed(server, l.bundled), tool) === "off") throw new ContractError("refused", toolOffMessage(mcpToolName(this.#exposed(server, l.bundled), tool)));
    if (l.kept === true) {
      // Its call may have had no card because it said that it asks app by app: it has to say so again now that it runs.
      const asks = l.asks;
      l = await this.#askedNow(server, l, tool, signal);
      if (asks !== undefined && l.stopped === undefined && this.#wordOf(server)?.modules !== asks.modules) throw new ContractError("refused", `${tool} no longer asks about each app in the way it did. Nothing was done. Call it again: the call itself is asked about now.`);
    }
    if (l.stopped !== undefined) throw new ContractError("plugin_stopped", l.stopped);
    const who = session && actsOnScreen(l) ? await this.#o.appAccess?.who?.({ as, session }).catch(() => ({})) : undefined;
    const meta: Record<string, unknown> = { ...(sessionLevel === undefined ? {} : { [LEVEL_META]: sessionLevel }), ...(session ? { [SESSION_META]: session } : {}), ...who };
    if (session && actsOnScreen(l)) this.#onScreen.set(session, (this.#onScreen.get(session) ?? new Set<string>()).add(server));
    const running = session ? this.#calls(server, session, as) : undefined;
    // Only a session of this environment's own can be told later: for any other caller the server isn't offered that.
    const tasks = session !== undefined && as.kind === "session" && l.entry.type !== "host" && !l.bundled ? this.#o.tasks?.() : undefined;
    const later = tasks !== undefined && tasks.holds(session!) ? tasks : undefined;
    // Where nobody can be shown a page the server isn't told that one can; a tool it has only for who can is asked as it is offered.
    const shown = pages === true || (l.plain !== undefined && !l.plain.some((t) => t.name === tool));
    const def = (shown ? l.tools : l.plain ?? l.tools).find((t) => t.name === tool);
    if (session && descriptionShown && sessionLevel && def?.descriptionByLevel) {
      const current = descriptionAt(def.description, def.descriptionByLevel, sessionLevel);
      if (current && descriptionDigest(sessionLevel, current) === descriptionShown) meta[DESCRIPTION_SHOWN_META] = descriptionShown;
    }
    // A plugin's own tool: what its card fixed comes back with the call, and the pictures it names are copied to where it can read them.
    const own = l.entry.type === "host";
    const tmp = own ? (this.#o.host as { tempFolderOf?(pluginId: string): string | undefined }).tempFolderOf?.(l.plugin) : undefined;
    let given = input;
    let copies: string | undefined;
    if (own && session !== undefined) {
      const key = toolUse === undefined ? undefined : `${session}\0${toolUse}`;
      const fixed = key === undefined ? undefined : this.#fixed.get(key);
      if (key !== undefined && fixed !== undefined) {
        this.#fixed.delete(key);
        meta[FIXED_META] = fixed;
      }
      const refs = def?.inputFiles === undefined ? [] : inputRefs(input, def.inputFiles);
      if (refs.length > 0) {
        if (as.kind !== "session" || tmp === undefined || this.#o.inputFiles === undefined) {
          running?.over();
          return { content: [{ type: "text", text: "Pictures of yours can't be handed to this tool from here." }], isError: true };
        }
        let read: Awaited<ReturnType<NonNullable<PluginMcpOptions["inputFiles"]>>>;
        try {
          copies = await mkdtemp(join(tmp, "in-"));
          read = await this.#o.inputFiles({ as, session, refs, into: copies, ...(signal === undefined ? {} : { signal }) });
        } catch (err) {
          // The environment that has one went away, or there is no room for the copies.
          this.#o.log?.(`plugin MCP: the pictures a call names couldn't be copied: ${(err as NodeJS.ErrnoException | undefined)?.code ?? (err instanceof Error ? err.name : typeof err)}`);
          read = { refused: signal?.aborted === true ? "Stopped." : "That picture couldn't be read." };
        }
        if ("refused" in read) {
          if (copies !== undefined) await rm(copies, { recursive: true, force: true }).catch(() => {});
          running?.over();
          return { content: [{ type: "text", text: read.refused }], isError: true };
        }
        const { by, shown } = read;
        meta[INPUT_SIZES_META] = refs.map((ref) => shown?.get(ref) ?? null);
        given = withInputPaths(input, def!.inputFiles!, (ref) => by.get(ref) ?? "");
      }
    }
    const callId = randomUUID();
    // What it costs is written down before the plugin asks for the money, and settled by its answer; with no answer the estimate stands.
    let noted = false;
    const spend = own && session !== undefined ? this.#o.spend : undefined;
    const note = spend === undefined ? undefined : async (said: unknown) => {
      const estimate = readSpend(said);
      if (estimate === undefined || estimate === null) throw new Error("no spend");
      await spend(session!, callId, estimate, true);
      noted = true;
    };
    const settle = (answer: unknown) => {
      const said = readSpend(isObject(answer) && isObject(answer._meta) ? answer._meta[SPEND_META] : undefined);
      if (spend === undefined || said === undefined || (said === null && !noted)) return;
      void Promise.resolve().then(() => spend(session!, callId, said, false)).catch(() => {});
    };
    const outputs = own && session !== undefined && as.kind === "session" ? session : undefined;
    const had = outputs !== undefined && this.#o.has?.(outputs) === true;
    const params = { name: tool, arguments: given, ...(Object.keys(meta).length === 0 ? {} : { _meta: meta }) };
    let r: unknown;
    const end = session !== undefined && actsOnScreen(l) ? new AbortController() : undefined;
    if (end !== undefined) this.#running.set(session!, (this.#running.get(session!) ?? new Set<AbortController>()).add(end));
    const until = end === undefined ? signal : signal === undefined ? end.signal : AbortSignal.any([signal, end.signal]);
    try {
      const stopped = session !== undefined && running !== undefined && this.#wordOf(server) !== undefined ? await this.#o.appAccess?.before?.({ as, session, input }) : undefined;
      if (stopped !== undefined) return { content: [{ type: "text", text: stopped }], isError: true };
      r = await this.#on(server, l, session, (client) => client.request("tools/call", params, { pages: shown, tasks: later !== undefined, schema: def?.inputSchema, as, ...(until === undefined ? {} : { signal: until }), timeoutMs: this.#o.callTimeoutMs ?? CALL_TIMEOUT_MS, ...(note === undefined ? {} : { notice: note, late: () => (noted ? (answer) => { settle(answer); void this.#keepLate(answer, outputs, had, callId, tmp); } : undefined) }) }));
      settle(r);
    } catch (err) {
      if (end?.signal.reason instanceof EndedOnScreen && signal?.aborted !== true) return { content: [{ type: "text", text: end.signal.reason.message }], isError: true };
      if (l.entry.type === "http" && saysToolGone(err instanceof Error ? err.message : "")) void this.#listOne(server);
      // The server asked for a sign-in at this call (the first one, or the person's has ended).
      const signIn = l.entry.type === "http" ? this.#o.signInNeeded?.(l.plugin, l.name) : undefined;
      if (signIn === undefined) throw err;
      throw new ContractError("refused", this.#showSignIn(l, signIn, as));
    } finally {
      if (copies !== undefined) await rm(copies, { recursive: true, force: true }).catch(() => {});
      if (end !== undefined) { const all = this.#running.get(session!); all?.delete(end); if (all?.size === 0) this.#running.delete(session!); }
      running?.over();
    }
    if (!isObject(r)) return { content: [{ type: "text", text: "" }], isError: true };
    if (r.resultType === "task" || r.resultType === "input_required") {
      return later?.hold({ session: session!, plugin: l.plugin, server: l.name, params, result: r }) ?? { content: [{ type: "text", text: "The connector answered later than this call can wait." }], isError: true };
    }
    const answered: McpResult = { ...(r as McpResult), content: Array.isArray(r.content) ? r.content as McpResult["content"] : [] };
    if (l.entry.type === "http" && answered.isError === true && answered.content.some((c) => c.type === "text" && saysToolGone(String(c.text)))) void this.#listOne(server);
    if (session !== undefined && running !== undefined && actsOnScreen(l)) this.#o.appAccess?.answered?.({ as, session, content: answered.content });
    const capped = capResult(running === undefined ? answered : withOwnWindow(withRefusals(answered, running.refusals)));
    // A file handed back by path (a `resource_link` to a `file:` address) is checked here, where the plugin and its temp
    // folder are known; only a `host` half's own process's folder counts. The router (or `localMcpRunner`) moves what passed.
    const checked = { ...capped, content: capped.content.map((c) => handedFile(c, tmp)) };
    if (outputs === undefined) return checked;
    const made = await this.#keepMade(checked, outputs, had, callId);
    // Stopped while they were put away: nobody hears this answer any more.
    if (noted && signal?.aborted === true) await this.#showMade(outputs, made.paths);
    return made.result;
  };

  /** Puts what a call made in its session's outputs folder; answers where each file is now. A session deleted meanwhile keeps nothing: its files go with it. */
  async #keepMade(result: McpResult, session: string, had: boolean, callId: string): Promise<{ result: McpResult; paths: string[] }> {
    const gone = () => had && this.#o.has?.(session) === false;
    const drop = async (): Promise<{ result: McpResult; paths: string[] }> => ({ result: await dropOutputFiles(result), paths: [] });
    if (gone()) return drop();
    const folder = this.#o.outputs?.(session);
    if (folder === undefined) return { result, paths: [] };
    const paths: string[] = [];
    const kept = await keepOutputFiles(result, folder, { session, callId: callId.slice(0, 8), preview: async (path) => this.#o.preview?.(path), kept: (path) => void paths.push(path) });
    if (!gone()) return { result: kept, paths };
    await Promise.all(paths.map((p) => rm(p, { force: true }).catch(() => {})));
    return drop();
  }

  /** The answer of a call that was stopped, when it had paid already: its files are kept, and shown in its conversation. */
  async #keepLate(answer: unknown, session: string | undefined, had: boolean, callId: string, tmp: string | undefined): Promise<void> {
    if (session === undefined || !isObject(answer) || !Array.isArray(answer.content)) return;
    try {
      const { paths } = await this.#keepMade({ content: (answer.content as McpResult["content"]).map((c) => handedFile(c, tmp)) }, session, had, callId);
      await this.#showMade(session, paths);
    } catch (err) {
      this.#o.log?.(`plugin MCP: what a stopped call had made couldn't be kept: ${err instanceof Error ? err.name : typeof err}`);
    }
  }

  async #showMade(session: string, paths: readonly string[]): Promise<void> {
    if (paths.length === 0) return;
    try { await this.#o.showLate?.(session, paths); } catch (err) {
      this.#o.log?.(`plugin MCP: what a stopped call had made couldn't be shown: ${err instanceof Error ? err.name : typeof err}`);
    }
  }

  #heldSweep: ReturnType<typeof setInterval> | undefined;

  /** What the calls' cards fixed, by each call's own id, until it takes it: two equal calls never share one, and a refused one's is nobody's. */
  readonly #fixed = new Map<string, unknown>();

  /** A tool's marks, by the name a session calls it by (`mcp__<server>__<tool>`); undefined where it has none. */
  cardMarks(wire: string): { server: string; tool: string; plugin: string; cardLine?: string; inputFiles?: readonly string[]; costs?: true } | undefined {
    const name = parseMcpToolName(wire);
    const server = name ? this.#resolve(name.server, name.tool) : undefined;
    const l = server === undefined ? undefined : this.#listed.get(server);
    const def = l === undefined || !name ? undefined : allTools(l).find((t) => t.name === name.tool);
    if (l === undefined || server === undefined || def === undefined || (def.cardLine === undefined && def.inputFiles === undefined && def.costs !== true)) return undefined;
    return { server, tool: def.name, plugin: l.plugin, ...(def.cardLine === undefined ? {} : { cardLine: def.cardLine }), ...(def.inputFiles === undefined ? {} : { inputFiles: def.inputFiles }), ...(def.costs === true ? { costs: true as const } : {}) };
  }

  /** The rows a call's card has from its tool's marks: what it costs, the plugin's sentence, and, where the call names the session's pictures, who they
   *  go to. Or why the plugin says the call can't be made: then there is nothing to ask. */
  cardRows(wire: string, input: Record<string, unknown>, as: Caller, callId?: string): { first: boolean; costs: boolean; ask(signal?: AbortSignal): Promise<{ field: "host" | "source"; label: string; text: string }[] | { refused: string }> } | undefined {
    const marks = this.cardMarks(wire);
    if (marks === undefined) return undefined;
    const pictures = marks.inputFiles === undefined ? 0 : new Set(inputRefs(input, marks.inputFiles)).size;
    const name = this.#o.registry.get(marks.plugin)?.name;
    const by = displayText(typeof name === "string" ? name : name?.en, 60) ?? marks.plugin;
    return {
      first: pictures > 0,
      costs: marks.costs === true,
      ask: async (signal) => {
        const said = await this.cardLine(wire, input, as, signal, callId);
        if (said?.refused !== undefined) return { refused: said.refused };
        return [
          ...(pictures === 0 ? [] : [{ field: "host" as const, label: "Leaves your environment", text: sendsLine(pictures, said?.sendsTo ?? by) }]),
          ...(marks.costs !== true ? [] : [{ field: "source" as const, label: PRICE, text: priceLine(said?.price) }]),
          ...(said?.text === undefined ? [] : [{ field: "source" as const, label: `${by} says`, text: said.text }]),
        ];
      },
    };
  }

  /** How large the pictures a call names are shown, or why it can't have them; undefined where that can't be learnt in time. */
  async #look(as: Extract<Caller, { kind: "session" }>, refs: readonly string[], signal?: AbortSignal): Promise<{ shown: ReadonlyMap<string, { width: number; height: number }> } | { refused: string } | undefined> {
    if (this.#o.inputSizes === undefined) return undefined;
    const late = AbortSignal.timeout(this.#o.lookTimeoutMs ?? LOOK_TIMEOUT_MS), until = signal === undefined ? late : AbortSignal.any([signal, late]);
    const over = new Promise<undefined>((resolve) => { until.addEventListener("abort", () => resolve(undefined), { once: true }); });
    return Promise.race([this.#o.inputSizes({ as, session: as.sessionId, refs, signal: until }).catch(() => undefined), over]);
  }

  /** What the plugin says a call would do, in one sentence of its own, what it would cost, and who its files go to. Asked with a limit; no answer: nothing. */
  async cardLine(wire: string, input: Record<string, unknown>, as: Caller, signal?: AbortSignal, callId?: string): Promise<{ text?: string; sendsTo?: string; price?: unknown; refused?: string } | undefined> {
    const marks = this.cardMarks(wire);
    if (marks?.cardLine === undefined || as.kind !== "session") return undefined;
    const l = this.#listed.get(marks.server)!;
    try {
      const refs = marks.inputFiles === undefined ? [] : inputRefs(input, marks.inputFiles);
      const looked = refs.length === 0 ? undefined : await this.#look(as, refs, signal);
      if (looked !== undefined && "refused" in looked) return looked;
      const sizes = refs.length === 0 ? {} : { [INPUT_SIZES_META]: refs.map((ref) => looked?.shown.get(ref) ?? null) };
      const r = await this.#on(marks.server, l, as.sessionId, (client) => client.request("tools/call", { name: marks.cardLine, arguments: input, _meta: { [SESSION_META]: as.sessionId, ...sizes } }, { as, ...(signal === undefined ? {} : { signal }), timeoutMs: marks.costs === true ? PRICE_TIMEOUT_MS : CARD_LINE_TIMEOUT_MS }));
      if (!isObject(r)) return undefined;
      const meta = isObject(r._meta) ? r._meta : {};
      if (r.isError === true && meta[REFUSED_META] !== true) return undefined;
      if (meta[FIXED_META] !== undefined && callId !== undefined) {
        this.#fixed.set(`${as.sessionId}\0${callId}`, meta[FIXED_META]);
        while (this.#fixed.size > FIXED_MAX) this.#fixed.delete(this.#fixed.keys().next().value!);
      }
      const first = Array.isArray(r.content) ? r.content.find((c) => isObject(c) && c.type === "text") : undefined;
      const text = displayText(isObject(first) ? first.text : undefined, CARD_LINE_MAX);
      const sendsTo = displayText(meta[SENDS_META], 60);
      if (r.isError === true) return text === undefined ? undefined : { refused: text };
      return { ...(meta[PRICE_META] === undefined ? {} : { price: meta[PRICE_META] }), ...(text === undefined ? {} : { text }), ...(sendsTo === undefined ? {} : { sendsTo }) };
    } catch {
      return undefined;
    }
  }

  /** Whether this server runs here and says it has resources (`McpResources`). In memory. */
  offersResources(server: string): boolean {
    const key = this.#resolve(server, undefined);
    const l = key === undefined ? undefined : this.#listed.get(key);
    return key !== undefined && l !== undefined && l.stopped === undefined && this.#runsHere(key, { pluginId: l.plugin, value: l.entry } as Contribution) && (this.#clients.get(key)?.client.resources === true || ((l.kept === true || l.entry.process === "session") && l.resources === true));
  }

  async listResources(server: string, as: Caller, signal?: AbortSignal): Promise<{ resources: Resource[]; more: boolean }> {
    const out: Resource[] = [];
    let cursor: string | undefined, pages = 0;
    do {
      const r = await this.#askResources(server, "resources/list", cursor === undefined ? {} : { cursor }, as, signal);
      for (const x of isObject(r) && Array.isArray(r.resources) ? r.resources : []) if (isObject(x) && typeof x.uri === "string") out.push(resourceOf(x, x.uri));
      cursor = isObject(r) && typeof r.nextCursor === "string" ? r.nextCursor : undefined;
    } while (cursor !== undefined && ++pages < RESOURCE_PAGES);
    // Not every server with resources has templates, or knows the question.
    const t = await this.#askResources(server, "resources/templates/list", {}, as, signal).catch(() => undefined);
    for (const x of isObject(t) && Array.isArray(t.resourceTemplates) ? t.resourceTemplates : []) if (isObject(x) && typeof x.uriTemplate === "string") out.push({ ...resourceOf(x, x.uriTemplate), template: true });
    // A page for the window (MCP Apps) is no reading for a model.
    return { resources: out.filter((x) => !x.uri.startsWith("ui://")), more: cursor !== undefined };
  }

  async readResource(server: string, uri: string, as: Caller, signal?: AbortSignal): Promise<{ uri: string; mimeType?: string; text?: string; blob?: string }[]> {
    const r = await this.#askResources(server, "resources/read", { uri }, as, signal);
    return (isObject(r) && Array.isArray(r.contents) ? r.contents : []).filter(isObject).slice(0, 32).map((c) => ({
      uri: typeof c.uri === "string" ? c.uri : "", ...(typeof c.mimeType === "string" ? { mimeType: c.mimeType } : {}),
      ...(typeof c.text === "string" ? { text: c.text } : {}), ...(typeof c.blob === "string" ? { blob: c.blob } : {}),
    }));
  }

  /** One question about a server's resources, as a tool's call is asked: only where it runs, a missing sign-in offered to the session. */
  async #askResources(server: string, method: string, params: Record<string, unknown>, as: Caller, signal: AbortSignal | undefined): Promise<unknown> {
    const key = this.#resolve(server, undefined);
    const l = key === undefined ? undefined : this.#listed.get(key);
    if (key === undefined || l === undefined || !this.offersResources(server)) throw new ContractError("not_found", `the connector ${server} offers no resources here`);
    try {
      if (l.signIn !== undefined) throw new ContractError("refused", l.signIn);
      return await this.#on(key, l, sessionOf(as), (client) => client.request(method, params, { as, ...(signal === undefined ? {} : { signal }), timeoutMs: ABOUT_TIMEOUT_MS }));
    } catch (err) {
      const signIn = l.entry.type === "http" ? this.#o.signInNeeded?.(l.plugin, l.name) : undefined;
      if (signIn === undefined) throw err;
      throw new ContractError("refused", this.#showSignIn(l, signIn, as));
    }
  }

  /** The caller's session is shown the sign-in; what the call then says, which promises a card only where one is there. */
  #showSignIn(l: { plugin: string; name: string }, sentence: string, as: Caller): string {
    return this.#o.onSignInNeeded?.({ pluginId: l.plugin, server: l.name, as }) === false ? withoutCard(sentence) : sentence;
  }

  /** One more request about a call of this session's that the server didn't answer at once (`connector-tasks.ts`). */
  async askAbout(o: { plugin: string; server: string; session: string; method: string; params: Record<string, unknown> }): Promise<unknown> {
    const found = [...this.#want].find(([, c]) => c.pluginId === o.plugin && this.#nameOf(c) === o.server);
    if (found === undefined) throw new ContractError("not_installed", "its connector isn't here now");
    const [key, c] = found;
    const as = { kind: "session", sessionId: o.session } as Caller;
    const schema = o.method === "tools/call" ? this.#listed.get(key)?.tools.find((t) => t.name === o.params.name)?.inputSchema : undefined;
    try {
      const l = this.#listed.get(key) ?? { plugin: c.pluginId, name: this.#nameOf(c), entry: c.value as HostServerEntry } as Listed;
      return await this.#on(key, l, o.session, (client) => client.request(o.method, o.params, { tasks: true, as, schema, timeoutMs: o.method === "tools/call" ? CALL_TIMEOUT_MS : ABOUT_TIMEOUT_MS }));
    } catch (err) {
      const signIn = (c.value as HostServerEntry).type === "http" ? this.#o.signInNeeded?.(c.pluginId, this.#nameOf(c)) : undefined;
      if (signIn === undefined) throw err;
      this.#o.onSignInNeeded?.({ pluginId: c.pluginId, server: this.#nameOf(c), as });
      throw new ContractError("refused", signIn);
    }
  }

  /** Tells `fn` whenever what the servers list changed: a server's tools published, a server dropped, a plugin stopped. A
   *  running session's tool list follows it (the agent manager's `refreshBridgeTools`); the registry's own changes come
   *  before the listing they cause, so they alone are too early to read the tools by. */
  watchListing(fn: () => void): Unsubscribe {
    return this.#listingWatchers.add(() => fn());
  }

  /** The daemon is stopping: from here a listing in flight ends quietly. The host stops the plugins' workers (their channels
   *  close) before `close()` runs, so a listing caught by that is no crash and nothing to retry or say. */
  beginShutdown(): void {
    this.#closed = true;
    for (const key of [...this.#retries.keys()]) this.#clearRetry(key);
  }

  close(): void {
    this.#closed = true;
    clearInterval(this.#heldSweep);
    for (const key of [...this.#retries.keys()]) this.#clearRetry(key);
    for (const [key] of [...this.#expected]) this.#release(key);
    this.#off();
    for (const c of this.#clients.values()) c.client.close();
    this.#clients.clear();
    for (const c of this.#own.values()) c.client.close();
    this.#own.clear();
    this.#listed.clear();
  }
}

/** The longest a link to a file may be and stay in a capped result. */
const LINK_MAX_CHARS = 8192;

/** A result held to `RESULT_MAX_CHARS` of JSON: items past the cap are dropped, a text item is cut where it crosses it,
 *  and a note says so. A `resource_link` (a file handed back by path) is kept whatever else was cut. */
/** The most pages of one server's list that are asked for. */
const RESOURCE_PAGES = 5;
const resourceOf = (x: Record<string, unknown>, uri: string): Resource => {
  const word = (v: unknown): string => (typeof v === "string" ? v : "");
  return { uri, name: word(x.title) || word(x.name) || uri, about: word(x.description), ...(typeof x.mimeType === "string" ? { type: x.mimeType } : {}), ...(typeof x.size === "number" && x.size >= 0 ? { size: x.size } : {}) };
};

function capResult(r: McpResult): McpResult {
  if (JSON.stringify(r.content).length <= RESULT_MAX_CHARS) return r;
  const content: McpResult["content"] = [];
  let left = RESULT_MAX_CHARS - TRUNCATED_NOTE.length - 64;
  let full = false;
  for (const item of r.content) {
    // A link to a file is small and is the result's point: it stays whatever the cap cut (a very long one doesn't).
    if (item.type === "resource_link") {
      if (JSON.stringify(item).length <= LINK_MAX_CHARS) content.push(item);
      continue;
    }
    if (full) continue;
    const size = JSON.stringify(item).length;
    if (size <= left) {
      content.push(item);
      left -= size;
      continue;
    }
    const text = (item as { text?: unknown }).text;
    if (typeof text === "string") {
      let keep = Math.min(text.length, left);
      let cut = { ...item, text: text.slice(0, keep) } as McpResult["content"][number];
      while (keep > 0 && JSON.stringify(cut).length > left) {
        keep = Math.floor(keep / 2);
        cut = { ...item, text: text.slice(0, keep) } as McpResult["content"][number];
      }
      content.push(cut);
    }
    full = true;
  }
  content.push({ type: "text", text: TRUNCATED_NOTE });
  return { ...r, content };
}

/** Runs the plugins' host servers on this computer when there is no computer node (no links): lane J's `McpRunner`
 *  without the router, so no `computer` choice and no files saved elsewhere; a remote server's `saveTo` is dropped. A file a host half
 *  hands back by path is moved into `files.scratch`'s folder (its real path, and the tree path the result names it by). */
export function localMcpRunner(mcp: PluginMcp, self: () => string, files?: { scratch(session: string): { real: string; tree?: string } }): McpRunner {
  return {
    async run(server, tool, input, ctx) {
      // No node, no other computer: a call that must run elsewhere runs nowhere.
      if (ctx.at !== undefined && ctx.at !== self()) throw new ContractError("not_installed", `${server}'s ${tool} isn't on ${ctx.at}`, { computer: ctx.at });
      const args = { ...input };
      const saveTo = mcp.fields(server, tool).saveTo;
      if (saveTo !== undefined) delete args[saveTo];
      const result = await mcp.call({ server, tool, input: args, as: ctx.as, session: ctx.session, callId: ctx.callId, ...(ctx.signal === undefined ? {} : { signal: ctx.signal }), ...(ctx.sessionLevel === undefined ? {} : { sessionLevel: ctx.sessionLevel }), ...(ctx.descriptionShown ? { descriptionShown: ctx.descriptionShown } : {}), ...(ctx.pages === true ? { pages: true } : {}) });
      // A file handed back by path goes into the session's scratch folder (`files.scratch`, a real folder on this disk), or
      // is said not to be saved; a `file:` link never reaches the model.
      return { result: await saveHandedFiles(result, files === undefined ? undefined : () => files.scratch(ctx.session), ctx.callId), computer: self() };
    },
  };
}
