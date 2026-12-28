// The engine's side of MCP Apps (spec §5.5): the page a tool result names, read from the tool's own server, and the bridge
// its frame talks through. GENERAL: any plugin's MCP server (host, stdio or http), on any session that runs its tools
// through the plugin path (a bot's, MOSS's own coding agent's, any ACP agent's through the bridge). Nothing here is
// specific to one server.
//
// HOW A PAGE GETS TO A RESULT. Every plugin tool call goes through the plugin MCP path (`PluginMcp`, the router, the
// bridge), whose listing keeps a tool's `_meta.ui` (`McpToolDef.ui`). At the place a call's result comes back to the engine,
// when the tool names a page and the call succeeded, the session's driver builds a SITE (the doors of that one server, as
// closures of the host) and `bind`s it under (session, call id); the event carries only the page's address
// (`tool_result.app`). After a restart of MOSS nothing is bound: the site is made again from what was kept of the page (`kept.ts`), else from the
// session's log, by the same code (`McpAppsDeps.again`). The window asks for the page by (session, call id) alone (`open`): what is read is the binding's
// address, checked against the server's live listing first, never what an event or a page says.
//
// THE BINDING IS THE HOST'S, NEVER THE PAGE'S. A page can only name a tool; the server it is called on is the site's, so
// it can never reach another server's tool. A call from a page asks the session's OWN approval (`site.approve`, the same
// door a model's call to that tool meets: its level, the tool setting, the saved answers, the card), so what the
// person sees and can refuse is what they see for the model.
import { MCP_APP_HEIGHT_MAX, type McpAppOpen, type McpAppReply, type ToolApp } from "@waifucave/moss-protocol";
import { AppBridge, type BridgeHost, type BridgeTool, type PageResult } from "./bridge";
import type { KeptPage, KeptPages } from "./kept";
import { McpAppRefusal, parseUiResource, uiCspHeader, uiResourceUriOf, type UiResourceContent } from "./resource";

/** One page's doors to its own server, made at the place its result came back. */
export interface AppSite {
  /** The plugin whose server it is (a page's `ui/message` is that plugin's message, never the user's), the server's name as the
   *  session names it, and the tool and page. */
  pluginId: string;
  server: string;
  tool: string;
  resourceUri: string;
  /** The call the page belongs to: its input, and its result's content (the page's first messages). */
  input: Record<string, unknown>;
  result: PageResult;
  /** The environment its server runs on, when it isn't this one. */
  at?: string;
  /** What the page tells the agent goes with the person's next message (`McpAppsService.takeContext`). */
  hears?: true;
  /** The server's own tool listing now (`_meta.ui` kept), never another server's. */
  listTools(): Promise<readonly BridgeTool[]>;
  /** `resources/read` on the same connection that serves the tool. */
  readResource(uri: string): Promise<readonly UiResourceContent[]>;
  /** Runs a tool of the server (called only after `approve` allowed it). */
  callTool(name: string, args: Record<string, unknown>, signal: AbortSignal, ticket?: unknown): Promise<PageResult>;
  /** The session's own approval for that tool call: what a model's call gets, with `callId` as the card's id. */
  approve(name: string, args: Record<string, unknown>, signal: AbortSignal, callId: string): Promise<{ allowed: true; input?: Record<string, unknown>; ticket?: unknown } | { allowed: false; message: string }>;
}

export interface McpAppsDeps {
  entry?(sessionId: string, id: string): AppSite | undefined;
  sampler?(sessionId: string, plugin: string): BridgeHost["sample"];
  version: string;
  /** A connector's name as the person knows it (its plugin's); undefined: the server's own is said. */
  name?(pluginId: string): string | undefined;
  /** `ui/message`: the page's words, delivered to the session as its plugin's message (`from: "plugin"`, with the call that
   *  drew the page), which is never the user's. */
  deliver(sessionId: string, message: { pluginId: string; callId: string; text: string }): Promise<void>;
  /** The pages kept across a start of MOSS; without it none is. */
  kept?: Pick<KeptPages, "may" | "read" | "write">;
  /** The site of a page that isn't bound: MOSS started again since its call. `kept`: what was kept of it. Undefined: it can't be made. */
  again?(sessionId: string, callId: string, kept: KeptPage | undefined): Promise<AppSite | undefined>;
  log?: (line: string) => void;
}

const BINDINGS_MAX = 64;
const READ_MS = 15_000;

/** `bridge` is made by the first open and lives as long as the binding: later opens (a view that woke, a re-mounted conversation, a
 *  second holder part) attach to it. `opens` counts the attachments; `late` holds answers that landed after a newer view attached. */
interface Binding {
  site: AppSite; bridge?: AppBridge; approvals: number; budget: { sent: number }; opens: number; late: Record<string, unknown>[];
  /** What the page saved for itself, and what it last told the agent (`told`: with a message already). */
  state: Record<string, unknown> | null;
  context?: { text: string; told: boolean; /** It can't be kept (a secret in it): the rest of the page is. */ unkept?: true };
  /** Whether the page is kept: tried when it is first shown. */
  kept?: Promise<boolean>;
  /** The page's last write: the next one waits for it, so the newest is what stays. */
  writing?: Promise<unknown>;
  /** Made again after a start of MOSS: a window that stayed open still shows its page. */
  again?: true;
}

/** What a driver keeps between a call's result and its projected `tool_result`: the page's address, taken once. */
export class ToolApps {
  readonly #pending = new Map<string, ToolApp>();
  put(callId: string, app: ToolApp): void {
    this.#pending.delete(callId);
    this.#pending.set(callId, app);
    while (this.#pending.size > BINDINGS_MAX) this.#pending.delete(this.#pending.keys().next().value!);
  }
  drop(callId: string): void { this.#pending.delete(callId); }
  take(callId: string): ToolApp | undefined {
    const a = this.#pending.get(callId);
    if (a !== undefined) this.#pending.delete(callId);
    return a;
  }
  clear(): void { this.#pending.clear(); }
}

export class McpAppsService {
  readonly #sessions = new Map<string, Map<string, Binding>>();

  constructor(private readonly deps: McpAppsDeps) {}

  /** A successful call's result names a page: keeps its site under (session, call id) and answers the event's stamp. */
  bind(sessionId: string, callId: string, site: AppSite): ToolApp {
    let mine = this.#sessions.get(sessionId);
    if (mine === undefined) this.#sessions.set(sessionId, (mine = new Map()));
    mine.get(callId)?.bridge?.close();
    mine.delete(callId);
    mine.set(callId, { site, approvals: 0, budget: { sent: 0 }, opens: 0, late: [], state: null });
    while (mine.size > BINDINGS_MAX) {
      const oldest = mine.keys().next().value!;
      mine.get(oldest)?.bridge?.close();
      mine.delete(oldest);
    }
    return { resourceUri: site.resourceUri };
  }

  /** A bot sends the page of `callId` with a message: whose it is, or undefined where this session has no such page. It is kept from now on, not only once
   *  somebody saw it: MOSS may start again before they do. */
  async sent(sessionId: string, callId: string): Promise<string | undefined> {
    const b = await this.#binding(sessionId, callId).catch(() => undefined);
    if (b !== undefined) await this.#keep(sessionId, callId, b);
    return b === undefined ? undefined : this.#from(b.site);
  }

  /** Whose page it is, in words: plain, on one line, no longer than its field. */
  #from(site: AppSite): string {
    const name = (this.deps.name?.(site.pluginId) ?? "").replace(/[\p{C}\p{Z}\s]+/gu, " ").trim();
    return (name === "" ? site.server : name).slice(0, 255);
  }

  /** What can't be kept of it (a private chat, a secret in it, too much) is said to the page and to nobody else. */
  #keep(sessionId: string, callId: string, b: Binding): Promise<boolean> {
    return b.kept ??= this.#write(sessionId, callId, b).then(() => true, (err: unknown) => {
      if (this.deps.kept?.may(sessionId) === true) this.deps.log?.(`a page of ${b.site.pluginId} isn't kept (${err instanceof McpAppRefusal ? err.code : "error"})`);
      return false;
    });
  }

  /** The session ended: its pages' calls stop. */
  detach(sessionId: string): void {
    for (const b of this.#sessions.get(sessionId)?.values() ?? []) b.bridge?.close();
    this.#sessions.delete(sessionId);
  }

  readonly #making = new Map<string, Promise<Binding | undefined>>();

  async #binding(sessionId: string, callId: string): Promise<Binding> {
    const b = this.#sessions.get(sessionId)?.get(callId) ?? await this.#again(sessionId, callId);
    // Not bound and not to be made again (its connector is gone, or nothing here ever named it): said plainly; the result shows as text.
    if (b === undefined) throw new McpAppRefusal("not_here", "this page can't be shown any more (its connector isn't here, or nothing is known of it)");
    return b;
  }

  /** A page from before MOSS started. One at a time for a page: two views of it ask at once. */
  #again(sessionId: string, callId: string): Promise<Binding | undefined> {
    const key = JSON.stringify([sessionId, callId]);
    let made = this.#making.get(key);
    if (made === undefined) {
      made = (async () => {
        const kept = await this.deps.kept?.read(sessionId, callId);
        const site = await this.deps.again?.(sessionId, callId, kept);
        if (site === undefined) return undefined;
        this.bind(sessionId, callId, site);
        const b = this.#sessions.get(sessionId)!.get(callId)!;
        b.again = true;
        if (kept !== undefined) { b.state = kept.state; b.kept = Promise.resolve(true); if (kept.context !== undefined) b.context = kept.context; }
        return b;
      })().finally(() => this.#making.delete(key));
      this.#making.set(key, made);
    }
    return made;
  }

  /** Writes what is known of a page then, after its writes before; `state`: the one it asks to save, which counts once it is written. */
  #write(sessionId: string, callId: string, b: Binding, state?: { to: Record<string, unknown> | null }): Promise<void> {
    const done = (b.writing ?? Promise.resolve()).then(async () => {
      const { site } = b, { content, isError, structuredContent, _meta } = site.result;
      if (this.deps.kept === undefined) throw new McpAppRefusal("unsupported", "nothing is kept here");
      await this.deps.kept.write(sessionId, callId, {
        v: 1, plugin: site.pluginId, server: site.server, tool: site.tool, resourceUri: site.resourceUri, ...(site.at === undefined ? {} : { at: site.at }),
        input: site.input, result: { content, ...(isError === true ? { isError } : {}), structuredContent, _meta },
        state: state === undefined ? b.state : state.to, ...(b.context === undefined || b.context.unkept === true ? {} : { context: { text: b.context.text, told: b.context.told } }),
      });
      if (state !== undefined) b.state = state.to;
    });
    b.writing = done.catch(() => undefined);
    return done;
  }

  /** What the session's pages told the agent since it was last told, each once: for the person's next message, or a page's. */
  takeContext(sessionId: string): { pluginId: string; tool: string; text: string }[] {
    const out: { pluginId: string; tool: string; text: string }[] = [];
    for (const [callId, b] of this.#sessions.get(sessionId) ?? []) {
      if (b.context === undefined || b.context.told) continue;
      b.context = { ...b.context, told: true };
      out.push({ pluginId: b.site.pluginId, tool: b.site.tool, text: b.context.text });
      void b.kept?.then((kept) => (kept ? this.#write(sessionId, callId, b) : undefined)).catch(() => undefined);
    }
    return out;
  }

  /** `mcpApp.open`: reads the page and starts its bridge. */
  async open(sessionId: string, callId: string): Promise<McpAppOpen> {
    const direct = /^entry-[a-f0-9]{64}$/.test(callId);
    if (direct) {
      const current = this.deps.entry?.(sessionId, callId);
      if (!current) throw new McpAppRefusal("not_found", "this connector no longer offers the page");
      if (!this.#sessions.get(sessionId)?.has(callId)) this.bind(sessionId, callId, current);
    }
    const b = await this.#binding(sessionId, callId);
    const { site } = b;
    // The server must still list the tool with this very page: what the event said, or a changed server, proves nothing.
    const tool = (await withTimeout(site.listTools(), READ_MS)).find((t) => t.name === site.tool);
    if (tool === undefined || uiResourceUriOf(tool) !== site.resourceUri) throw new McpAppRefusal("not_found", "the server no longer names this page for that tool");
    const page = parseUiResource(site.resourceUri, await withTimeout(site.readResource(site.resourceUri), READ_MS));
    // ONE BRIDGE PER BINDING, for the binding's life: a second open (an ordinary event here: a far frame sleeps and wakes, the
    // conversation re-mounts, the shell reloads) attaches another view to it, so a call waiting for its card is never cut off.
    // Only the binding's end (`detach`, `bind` of the same call again, the cap) closes it.
    // Shown now, so kept from now on.
    const kept = !direct && await this.#keep(sessionId, callId, b);
    b.bridge ??= new AppBridge({ ...this.#hostFor(sessionId, callId, b, tool, kept), direct });
    b.opens++;
    return { from: this.#from(site), csp: uiCspHeader(page.csp), html: page.html, ...(page.prefersBorder !== undefined ? { prefersBorder: page.prefersBorder } : {}), ...(page.modes === undefined ? {} : { modes: page.modes }), maxHeight: MCP_APP_HEIGHT_MAX };
  }

  /** `mcpApp.request`: one message from the page's frame. */
  async request(sessionId: string, callId: string, message: unknown, pressed = false): Promise<McpAppReply> {
    const b = await this.#binding(sessionId, callId);
    if (b.bridge === undefined && b.again === true) await this.open(sessionId, callId);
    if (b.bridge === undefined) throw new McpAppRefusal("not_here", "this page isn't open");
    const at = b.opens;
    const reply = await b.bridge.handle(message, pressed);
    // Answers that landed while a newer view was attached, to the view that is there now: the one asking next gets them first.
    if (b.opens !== at && b.late.length < 8) b.late.push(...reply.messages.filter((m) => m["id"] !== undefined).slice(0, 8 - b.late.length));
    if (b.late.length > 0 && b.opens === at) {
      const parked = b.late.splice(0);
      return { ...reply, messages: [...parked, ...reply.messages].slice(0, 8) };
    }
    return reply;
  }

  #hostFor(sessionId: string, callId: string, b: Binding, tool: BridgeTool, kept: boolean): BridgeHost {
    const { site } = b;
    const context = (text: string | undefined): void => {
      if (text === b.context?.text) return;
      if (text === undefined) delete b.context; else b.context = { text, told: false };
      const said = b.context;
      if (kept) void this.#write(sessionId, callId, b).catch(() => { if (said !== undefined) said.unkept = true; });
    };
    const save = async (state: Record<string, unknown> | null): Promise<void> => {
      try { await this.#write(sessionId, callId, b, { to: state }); } catch (err) {
        if (err instanceof McpAppRefusal) throw err;
        throw new McpAppRefusal("not_now", "the state can't be stored now");
      }
    };
    return {
      hostInfo: { name: site.hears === true ? "MOSS" : "MOSS Code", version: this.deps.version },
      tool, input: site.input, result: site.result,
      sample: this.deps.sampler?.(sessionId, site.pluginId),
      listTools: () => site.listTools(),
      callTool: (name, args, signal, ticket) => site.callTool(name, args, signal, ticket),
      readResource: (uri) => site.readResource(uri),
      // A card of its own (an id no model call has), so it is placed and answered as any card is.
      approve: (name, args, signal) => site.approve(name, args, signal, `app-${callId}-${++b.approvals}`),
      message: async (text) => {
        await this.deps.deliver(sessionId, { pluginId: site.pluginId, callId, text });
      },
      // Counted by the binding, so closing and opening the same page again never earns a fresh allowance.
      budget: b.budget,
      log: this.deps.log,
      ...(site.hears === true ? { context } : {}),
      ...(kept ? { view: { state: b.state, save } } : {}),
    };
  }
}

async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([p, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new McpAppRefusal("timeout", "the server didn't answer in time")), ms); })]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
