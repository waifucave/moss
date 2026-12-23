// The built-in browser attach (the owner's one-browser ruling): MOSS's built-in browser as another
// browser OpenSky can attach to, beside the person's own through Winter for Chrome. OpenSky's plugin
// process listens on a socket in its own data folder (the direction its fence already allows, as the
// extension socket does); this broker, in the daemon, connects in and serves the daemon browser's own
// tabs over it. Same service, so everything the Browser tool had comes with it: the panel's live view
// and take-over, the phone's watching and taking over, tabs on other environments, a bot's own
// sign-ins (its partition), and the hand-back.
import { stat } from "node:fs/promises";
import { connect, type Socket } from "node:net";
import { checkDangerousDomain, dangerousDomainRefusal } from "../agent/tools/page-core";
import { BrowserError } from "./policy";
import { browserCallerOf, type BrowserCaller, type BrowserService } from "./service";
import type { TabOwner, TabView } from "./contract";

/** What the daemon's setting gate is asked, per attach request. It answers with a refusal sentence, or
 *  undefined to let the request through. `use` is every request; `act` is pointer/keyboard input (the
 *  Browser tool's acting verbs); `navigate` carries the destination host (its looking verbs). */
export interface BrowserAttachQuery {
  session: string;
  bot?: string;
  action: "use" | "act" | "navigate";
  host?: string;
  /** The act in words, for an `act` card ("click", "type", "press a key"). */
  act?: string;
}
export type BrowserAttachGate = (q: BrowserAttachQuery) => Promise<string | undefined>;

export interface BrowserAttachDeps {
  /** The browser service, read at each request (it comes up with the daemon's parts). */
  service: () => BrowserService | undefined;
  /** The bot a session belongs to, when it has one (its tabs and sign-ins are the bot's). */
  botOf: (session: string) => string | undefined;
  /** The Browser tool's setting, as the daemon judges it (off/deny refuse; ask cards per site). */
  gate?: BrowserAttachGate;
  /** The person's added dangerous domains, read at each request. */
  dangerousAdded?: () => readonly string[];
  /** The plugin data folders' attach sockets to connect to, in order (the first that answers serves). */
  socketPaths: readonly string[];
  /** The plugin serving each socket, by the same index (for the tab's live picture). */
  socketPlugins?: readonly string[];
  /** The session drove this tab (its live picture follows, as the Browser tool's did). */
  drives?: (session: string, pluginId: string, tabId: string) => void;
  log?: (line: string) => void;
  retryMs?: number;
  /** How long one act's gate answer is kept for its remaining requests (tests scale it down). */
  actCacheMs?: number;
  /** How long a page is waited for (tests scale it down). */
  pageWaitMs?: number;
}

/** The pipe name a socket path maps to on Windows, hashed from the path string both ends compute
 *  (the OpenSky client's `builtinPipeName` is the same six lines). */
export function builtinPipeName(socketPath: string): string {
  let hash = 0x811c9dc5;
  for (const ch of socketPath.replaceAll("\\", "/")) {
    hash ^= ch.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `\\\\.\\pipe\\moss-opensky-builtin-${hash.toString(16).padStart(8, "0")}`;
}

const INPUT_METHODS: ReadonlySet<string> = new Set([
  "Input.dispatchKeyEvent",
  "Input.dispatchMouseEvent",
  "Input.insertText",
]);
const WORLD_NAME = "moss-browser-attach";

interface World { frameId: string; loaderId: string; contextId: number }
interface Frame { id?: string; loaderId?: string; url?: string; unreachableUrl?: string }

/** How long an opened page, or one the tab goes to, is waited for; a page that isn't done by then is answered with what there is. */
const PAGE_WAIT_MS = 5_000;
/** How long one question to a page that is being waited for may take. One put to it as the tab changes to another page may never be answered: it is asked again. */
const ASK_MS = 1_000;

function within<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  p.catch(() => undefined);
  return Promise.race([p, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("the page didn't answer")), ms); })]).finally(() => clearTimeout(timer));
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Starts the broker: connects out to the plugin's attach socket (retrying until it appears, and
 *  again whenever it drops), and serves tab requests against the browser service. */
export function startBrowserAttach(deps: BrowserAttachDeps): { close(): Promise<void> } {
  let closed = false;
  let socket: Socket | undefined;
  const worlds = new Map<string, World>();
  const retryMs = deps.retryMs ?? 1_000;
  const pageWaitMs = deps.pageWaitMs ?? PAGE_WAIT_MS;

  const svc = () => {
    const service = deps.service();
    if (service === undefined) throw new BrowserError("no_app", "MOSS's built-in browser isn't running on this environment");
    return service;
  };

  const actor = (session: string): { caller: BrowserCaller; owner: TabOwner; bot?: string } => {
    const bot = deps.botOf(session);
    const caller = browserCallerOf({ kind: "session", sessionId: session, ...(bot !== undefined ? { bot } : {}) });
    const owner: TabOwner = bot !== undefined ? { kind: "bot", bot } : { kind: "session", session };
    return { caller, owner, ...(bot !== undefined ? { bot } : {}) };
  };

  const gate = async (session: string, bot: string | undefined, action: BrowserAttachQuery["action"], host?: string, act?: string): Promise<void> => {
    if (deps.gate === undefined) return;
    const refusal = await deps.gate({ session, ...(bot !== undefined ? { bot } : {}), action, ...(host !== undefined ? { host } : {}), ...(act !== undefined ? { act } : {}) });
    if (refusal !== undefined) throw new BrowserError("not_yours", refusal);
  };

  // One act of the model is at most one card, decided before anything of it is sent: the client tags
  // every DevTools request of one click/type/press with the same act number, and the gate's answer
  // for that act is kept here (a mover, a press and a release are one act, never three cards; a
  // refusal at its first request means its press is never sent, so no button is left down). The
  // entry's time is when the answer was given, never when the act started — a card can wait on the
  // person past any window. The key carries this connection's generation: act numbers start again
  // when the plugin process or the connection does, and an old run's answer must never answer a new
  // run's act.
  const actsSeen = new Map<string, { refusal: string | undefined; at: number }>();
  let connectionGen = 0;
  const actCacheMs = deps.actCacheMs ?? 60_000;
  const gateAct = async (session: string, bot: string | undefined, host: string | undefined, actId: number | undefined, actWord: string): Promise<void> => {
    if (deps.gate === undefined) return;
    if (actId === undefined) {
      await gate(session, bot, "act", host, actWord);
      return;
    }
    const key = `${connectionGen}\0${session}\0${actId}`;
    const cached = actsSeen.get(key);
    if (cached !== undefined) {
      if (cached.refusal !== undefined) throw new BrowserError("not_yours", cached.refusal);
      return;
    }
    let refusal: string | undefined;
    try {
      await gate(session, bot, "act", host, actWord);
    } catch (e) {
      refusal = e instanceof Error ? e.message : String(e);
      actsSeen.set(key, { refusal, at: Date.now() });
      throw e;
    }
    actsSeen.set(key, { refusal, at: Date.now() });
    const now = Date.now();
    for (const [seenKey, seen] of actsSeen) {
      if (now - seen.at > actCacheMs || actsSeen.size > 512) actsSeen.delete(seenKey);
      else break;
    }
  };

  const dangerous = (url: string): void => {
    const match = checkDangerousDomain(url, deps.dangerousAdded?.() ?? []);
    if (match !== null) throw new BrowserError("url_refused", dangerousDomainRefusal(url, match, "tell the person instead of opening it"));
  };

  const facts = (view: TabView): { url: string; title: string } => ({ url: view.url, title: view.title });

  const viewOf = (caller: BrowserCaller, id: string): TabView | undefined => {
    if (caller.kind !== "agent") return undefined;
    const owner: TabOwner | undefined = caller.bot !== undefined ? { kind: "bot", bot: caller.bot } : caller.session !== undefined ? { kind: "session", session: caller.session } : undefined;
    return owner === undefined ? undefined : svc().ownTabs(caller, owner).find((t) => t.id === id);
  };

  const ownView = (caller: BrowserCaller, owner: TabOwner, id: string): TabView => {
    const view = svc().ownTabs(caller, owner).find((t) => t.id === id);
    if (view === undefined) throw new BrowserError("no_tab", `Tab not found: ${id}.`);
    return view;
  };

  const cdp = async <T>(caller: BrowserCaller, tab: string, method: string, params?: Record<string, unknown>): Promise<T> =>
    await svc().cdp(caller, tab, method, params) as T;

  const contextGone = (e: unknown): boolean =>
    /Cannot find context|Execution context was destroyed|context with specified id|Inspected target navigated/i.test(e instanceof Error ? e.message : String(e));

  const frameOf = async (caller: BrowserCaller, tab: string): Promise<Frame> =>
    (await cdp<{ frameTree?: { frame?: Frame } }>(caller, tab, "Page.getFrameTree"))?.frameTree?.frame ?? {};

  /** A tab that stands on a page that didn't load has an empty document in it: what reads it is told that it failed and why, never "an empty page". */
  const failure = async (caller: BrowserCaller, tab: string, url: string): Promise<BrowserError> => {
    // The app's report of the reason comes beside the document: given a moment.
    let why: string | undefined;
    for (let i = 0; i < 10 && why === undefined; i++) {
      if (i > 0) await sleep(50);
      why = viewOf(caller, tab)?.failed;
    }
    return new BrowserError("page_failed", `The page ${url.length > 200 ? `${url.slice(0, 200)}…` : url} didn't load${why !== undefined ? `: ${why}` : ""}. The tab shows nothing of it.`);
  };

  const world = async (caller: BrowserCaller, tab: string): Promise<World> => {
    const frame = await frameOf(caller, tab);
    if (frame.unreachableUrl) throw await failure(caller, tab, frame.unreachableUrl);
    if (typeof frame.id !== "string") throw new BrowserError("no_tab", "The tab has no page loaded yet.");
    const loaderId = typeof frame.loaderId === "string" ? frame.loaderId : "";
    const known = worlds.get(tab);
    if (known !== undefined && known.frameId === frame.id && known.loaderId === loaderId) return known;
    const made = await cdp<{ executionContextId?: number }>(caller, tab, "Page.createIsolatedWorld", { frameId: frame.id, worldName: WORLD_NAME });
    if (typeof made?.executionContextId !== "number") throw new BrowserError("app_failed", "The browser didn't make a place in the page for the attach's script.");
    const made_world: World = { frameId: frame.id, loaderId, contextId: made.executionContextId };
    worlds.set(tab, made_world);
    return made_world;
  };

  interface EvaluateReply { result?: { value?: unknown }; exceptionDetails?: { text?: string; exception?: { description?: string } } }

  const evalOnce = async (caller: BrowserCaller, tab: string, worldNow: World, expression: string): Promise<EvaluateReply> =>
    await cdp<EvaluateReply>(caller, tab, "Runtime.evaluate", { expression, contextId: worldNow.contextId, returnByValue: true, awaitPromise: true, silent: true });

  const evalIn = async (caller: BrowserCaller, tab: string, expression: string): Promise<unknown> => {
    let reply: EvaluateReply;
    try {
      reply = await evalOnce(caller, tab, await world(caller, tab), expression);
    } catch (e) {
      if (!contextGone(e)) throw e;
      worlds.delete(tab);
      reply = await evalOnce(caller, tab, await world(caller, tab), expression);
    }
    if (reply.exceptionDetails !== undefined) {
      const d = reply.exceptionDetails;
      throw new BrowserError("app_failed", `The page's script failed: ${d.exception?.description ?? d.text ?? "unknown error"}`);
    }
    return reply.result?.value;
  };

  /** Waits until the page that was asked for is there, or says that it failed. `arrived`: whether the tab's document is that page's, not the one before it. */
  const settle = async (caller: BrowserCaller, tab: string, arrived: (frame: Frame) => boolean): Promise<void> => {
    const until = Date.now() + pageWaitMs;
    for (;;) {
      const ask = () => Math.max(50, Math.min(ASK_MS, until - Date.now()));
      try {
        // While the tab says it loads, the page isn't done and isn't asked.
        if (viewOf(caller, tab)?.loading !== true && arrived(await within(frameOf(caller, tab), ask())) && (await within(evalIn(caller, tab, "document.readyState"), ask())) === "complete") return;
      } catch (e) {
        if (e instanceof BrowserError && (e.code === "page_failed" || e.code === "tab_closed")) throw e;
        // Between documents the page can't answer for a moment.
      }
      if (Date.now() >= until) return;
      await sleep(100);
    }
  };
  const loaderOf = async (caller: BrowserCaller, tab: string): Promise<string> => (await within(frameOf(caller, tab), ASK_MS).catch(() => ({}) as Frame)).loaderId ?? "";
  const anotherThan = (before: string) => (frame: Frame): boolean => before === "" || (frame.loaderId ?? "") !== before;
  /** The tab's first page: until it comes, the tab has the empty document it was made with. */
  const firstPage = (f: Frame): boolean => f.url === undefined || f.unreachableUrl !== undefined || (f.url !== "" && f.url !== "about:blank");

  const handle = async (req: Record<string, unknown>, pluginId: string | undefined): Promise<unknown> => {
    const method = typeof req.method === "string" ? req.method : "";
    if (method === "ping") return {};
    const session = typeof req.session === "string" && req.session ? req.session : undefined;
    if (session === undefined) throw new BrowserError("not_yours", "The built-in browser attach needs the calling session.");
    const { caller, owner, bot } = actor(session);
    await gate(session, bot, "use");
    const tabId = typeof req.tab === "string" ? req.tab : undefined;
    switch (method) {
      case "create": {
        const url = typeof req.url === "string" && req.url ? req.url : undefined;
        if (url !== undefined) {
          dangerous(url);
          await gate(session, bot, "navigate", hostOf(url));
        }
        const place = svc().placeOf(session);
        const view = await svc().open(caller, {
          owner,
          ...(url !== undefined ? { url } : {}),
          ...(place !== svc().computerName ? { computer: place } : {}),
        });
        if (pluginId !== undefined) deps.drives?.(session, pluginId, view.id);
        if (url !== undefined && !url.startsWith("about:")) {
          try {
            await settle(caller, view.id, firstPage);
          } catch (e) {
            // Nobody has its id: a tab left behind on a failed page would only pile up.
            if (e instanceof BrowserError && e.code === "page_failed") await svc().close(caller, view.id).catch(() => undefined);
            throw e;
          }
        }
        return { tab: view.id, ...facts(viewOf(caller, view.id) ?? view), viewport: view.viewport };
      }
      case "list":
        return { tabs: svc().ownTabs(caller, owner).map((v) => ({ id: v.id, ...facts(v) })) };
      case "close": {
        const id = tabId ?? "";
        await svc().close(caller, id);
        worlds.delete(id);
        return {};
      }
      case "facts": {
        const view = ownView(caller, owner, tabId ?? "");
        return { tab: facts(view) };
      }
      case "navigate": {
        const url = typeof req.url === "string" ? req.url : "";
        dangerous(url);
        await gate(session, bot, "navigate", hostOf(url));
        const id = tabId ?? "";
        const from = ownView(caller, owner, id).url;
        // A tab opened with no page (OpenSky opens it so, then sends it here) has no document to ask about yet: the question would only be answered once it goes somewhere.
        const before = from === "about:blank" ? "" : await loaderOf(caller, id);
        const view = await svc().navigate(caller, id, url);
        if (pluginId !== undefined) deps.drives?.(session, pluginId, view.id);
        // A move within the page it is on (only the part after # differs) brings no new document.
        if (!(url.includes("#") && from.split("#")[0] === url.split("#")[0])) await settle(caller, id, before === "" ? firstPage : anotherThan(before));
        return { tab: facts(ownView(caller, owner, id)) };
      }
      case "back":
      case "forward": {
        const step = method === "back" ? -1 : 1;
        const history = await cdp<{ currentIndex?: number; entries?: { id: number; url?: string }[] }>(caller, tabId ?? "", "Page.getNavigationHistory");
        const entry = history?.entries?.[(history.currentIndex ?? 0) + step];
        if (entry === undefined) throw new BrowserError("no_tab", step < 0 ? "There's no page before this one in the tab." : "There's no page after this one in the tab.");
        if (entry.url !== undefined) dangerous(entry.url);
        const before = worlds.get(tabId ?? "")?.loaderId ?? "";
        await cdp(caller, tabId ?? "", "Page.navigateToHistoryEntry", { entryId: entry.id });
        await settle(caller, tabId ?? "", anotherThan(before));
        return { tab: facts(ownView(caller, owner, tabId ?? "")) };
      }
      case "reload": {
        // Asked of the tab, not taken from the last read: a page that failed was never read.
        const before = await loaderOf(caller, tabId ?? "");
        await cdp(caller, tabId ?? "", "Page.reload", {});
        await settle(caller, tabId ?? "", anotherThan(before));
        return { tab: facts(ownView(caller, owner, tabId ?? "")) };
      }
      case "eval": {
        const expression = typeof req.expression === "string" ? req.expression : "";
        if (expression.length > 1_000_000) throw new BrowserError("not_yours", "That script is too long for the built-in browser attach.");
        const value = await evalIn(caller, tabId ?? "", expression);
        return { value, tab: facts(ownView(caller, owner, tabId ?? "")) };
      }
      case "cdp": {
        const cdpMethod = typeof req.cdpMethod === "string" ? req.cdpMethod : "";
        if (!INPUT_METHODS.has(cdpMethod)) {
          throw new BrowserError("method_refused", `${cdpMethod || "that call"} isn't one the built-in browser attach passes; it passes only keyboard and pointer input.`);
        }
        const view = ownView(caller, owner, tabId ?? "");
        const params = typeof req.params === "object" && req.params !== null ? req.params as Record<string, unknown> : undefined;
        const actId = typeof req.act === "number" ? req.act : undefined;
        // Scrolling and hovering only look (the old tool's scroll was free of cards at every level);
        // a wheel or a bare move is never an act. Everything else input-shaped is, grouped by act.
        const looking = cdpMethod === "Input.dispatchMouseEvent" && (params?.type === "mouseWheel" || params?.type === "mouseMoved") && actId === undefined;
        if (!looking) {
          const actWord = cdpMethod === "Input.insertText" ? "type"
            : cdpMethod === "Input.dispatchKeyEvent" ? "press a key"
            : "click";
          await gateAct(session, bot, hostOf(view.url), actId, actWord);
        }
        await svc().cdp(caller, tabId ?? "", cdpMethod, params);
        if (pluginId !== undefined) deps.drives?.(session, pluginId, tabId ?? "");
        return { tab: facts(view) };
      }
      case "screenshot": {
        if (pluginId !== undefined) deps.drives?.(session, pluginId, tabId ?? "");
        const frame = await frameOf(caller, tabId ?? "").catch(() => ({}) as Frame);
        if (frame.unreachableUrl) throw await failure(caller, tabId ?? "", frame.unreachableUrl);
        const shot = await svc().screenshot(caller, tabId ?? "", { format: "png" });
        return { data: shot.data, width: shot.width, height: shot.height, mimeType: "image/png" };
      }
      default:
        throw new BrowserError("not_yours", `Unknown built-in browser attach method ${method.slice(0, 64)}.`);
    }
  };

  const serve = (conn: Socket, pluginId: string | undefined): void => {
    connectionGen++;
    socket = conn;
    conn.setEncoding("utf8");
    let buffer = "";
    conn.on("data", (chunk: string) => {
      buffer += chunk;
      let at: number;
      while ((at = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, at).trim();
        buffer = buffer.slice(at + 1);
        if (!line) continue;
        void (async () => {
          let req: Record<string, unknown>;
          try { req = JSON.parse(line) as Record<string, unknown>; } catch { return; }
          const id = req.id;
          try {
            const result = await handle(req, pluginId);
            conn.write(`${JSON.stringify({ id, ok: true, result })}\n`);
          } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            const code = e instanceof BrowserError ? e.code : "driver_error";
            conn.write(`${JSON.stringify({ id, ok: false, error: { code, message } })}\n`);
          }
        })();
      }
    });
    conn.on("error", () => {});
    conn.on("close", () => { if (socket === conn) socket = undefined; });
  };

  const loop = async (): Promise<void> => {
    while (!closed) {
      let served = false;
      let attempted = false;
      for (const [index, candidate] of deps.socketPaths.entries()) {
        if (closed) return;
        // No plugin listening here costs a stat, not a connection attempt a second: only a socket
        // that is there is connected to (on Windows the pipe's refusal is the only signal there is).
        if (process.platform !== "win32" && !(await stat(candidate).then(() => true).catch(() => false))) continue;
        attempted = true;
        const target = process.platform === "win32" ? builtinPipeName(candidate) : candidate;
        const conn: Socket | undefined = await new Promise((resolve) => {
          const attempt = connect(target);
          attempt.once("connect", () => resolve(attempt));
          attempt.once("error", () => resolve(undefined));
        });
        if (conn === undefined) continue;
        served = true;
        serve(conn, deps.socketPlugins?.[index]);
        await new Promise<void>((resolve) => conn.once("close", () => resolve()));
        break;
      }
      if (!closed) await sleep(served ? 250 : retryMs);
    }
  };
  void loop();

  return {
    async close(): Promise<void> {
      closed = true;
      socket?.destroy();
      socket = undefined;
    },
  };
}

function hostOf(url: string): string | undefined {
  try { return new URL(url).hostname || undefined; } catch { return undefined; }
}
