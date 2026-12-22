// Web page entries (spec §5.5 "Web pages"): a UI part that shows a web page, a URL or a page inside the plugin's
// folder, in an isolated view with its own session, with no Node, no plugin API and no reach to sealed cards. Each
// view is a WebContentsView the core draws over the place its part reports, clipped to the part's frame like the
// browser's live view, and gone with the part.
//
// The session is the plugin's own (`persist:moss-web-<layer>-<partition>`, so two plugins never share one), with the
// app's hardening: no permission, no download, no spellchecker, an explicit proxy. The page keeps to its own origin:
// popups are refused, and a navigation elsewhere is too. A folder page is served on `moss-web://<layer>/`, from that
// plugin's folder only.
import { session as sessions, WebContentsView, type BaseWindow, type Session, type WebContents } from "electron";
import type { Rect } from "./brokers";
import { mediaType, pluginFile } from "./files";
import type { UiPlugin } from "./model";
import { APP_SCHEME, WEB_SCHEME, webHeaders } from "./documents";
import { hardenSession } from "./electron";
import { APP_RELAY_MAX, appNavigationAllowed, appAllowedOrigins, appRequestAllowed, HOST_SCRIPT, hostDocument, hostHeaders, pageHeaders } from "./app-page";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

export { WEB_SCHEME };

/** What a `web` entry asks for (lane B's manifest: `url` or `entry`, and a `partition`). */
export interface WebSpec {
  url?: string;
  entry?: string;
  partition: string;
}

export function webSpec(raw: Readonly<Record<string, unknown>> | undefined): WebSpec | undefined {
  if (raw === undefined) return undefined;
  const partition = typeof raw.partition === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(raw.partition) ? raw.partition : undefined;
  if (partition === undefined) return undefined;
  const url = typeof raw.url === "string" ? raw.url : undefined;
  const entry = typeof raw.entry === "string" ? raw.entry : undefined;
  if ((url === undefined) === (entry === undefined)) return undefined;
  if (url !== undefined) {
    try {
      const u = new URL(url);
      if (u.protocol !== "https:" && u.protocol !== "http:") return undefined;
    } catch {
      return undefined;
    }
  }
  return { ...(url !== undefined ? { url } : {}), ...(entry !== undefined ? { entry } : {}), partition };
}

/** The page's address: the URL, or the folder page on the plugin's own `moss-web` origin. */
export function webAddress(plugin: Pick<UiPlugin, "layer">, spec: WebSpec): string {
  if (spec.url !== undefined) return spec.url;
  return `${WEB_SCHEME}://${plugin.layer}/${spec.entry!.split("/").map(encodeURIComponent).join("/")}`;
}

/** The session partition a plugin's web page gets: its own, by its layer label and the entry's partition. */
export function webPartition(plugin: Pick<UiPlugin, "layer">, spec: WebSpec): string {
  return `persist:moss-web-${plugin.layer}-${spec.partition}`;
}

const webSessions = new WeakSet<Session>();

/** Whether a webContents is a web page entry's (the window guards leave those to this module). */
export function isWebViewContents(wc: WebContents): boolean {
  return webSessions.has(wc.session);
}

interface View {
  view: WebContentsView;
  windowId: number;
  window: BaseWindow;
  address: string;
}

/** What an MCP Apps view needs of the engine (`mcpApp.open`, `mcpApp.request`): the page, and the answer to one message. */
export interface AppEngine {
  open(session: string, callId: string): Promise<{ csp: string; html: string; prefersBorder?: boolean; maxHeight: number }>;
  request(session: string, callId: string, message: unknown, pressed: boolean): Promise<{ messages: Record<string, unknown>[]; size?: { width: number; height: number }; openLink?: string }>;
}

/** What the window hears of one view: its content height, or that no page could be shown. */
export type AppNote = { state: "shown"; height?: number } | { state: "unavailable"; why: string };

interface AppViewRecord {
  view?: WebContentsView;
  window: BaseWindow;
  windowId: number;
  session: string;
  callId: string;
  /** The last user input the view's own contents saw (a press or a key), for `ui/open-link`. */
  lastInput: number;
  height?: number;
  closed: boolean;
  wanted: Rect | undefined;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
/** A page's message to the agent or link out counts only within this long of the person's own press in the view. */
export const APP_LINK_WINDOW_MS = 1_500;

export class WebViews {
  private readonly views = new Map<string, View>();
  private readonly prepared = new Map<string, Promise<Session>>();

  private readonly apps = new Map<string, AppViewRecord>();

  constructor(
    private readonly windowOf: (windowId: number) => BaseWindow | undefined,
    private readonly log: (line: string) => void,
    private readonly appHooks?: { engine: () => AppEngine | undefined; openLink: (url: string) => void },
  ) {}

  /** The plugin's session, hardened, with its folder served when the page is a folder page. */
  private session(plugin: UiPlugin, spec: WebSpec): Promise<Session> {
    const partition = webPartition(plugin, spec);
    let p = this.prepared.get(partition);
    if (p === undefined) {
      const ses = sessions.fromPartition(partition);
      webSessions.add(ses);
      p = (async () => {
        await hardenSession(ses, this.log);
        ses.protocol.handle(WEB_SCHEME, (request) => {
          const url = new URL(request.url);
          if (url.host !== plugin.layer) return new Response("forbidden", { status: 403, headers: webHeaders() });
          let file: string;
          try {
            file = pluginFile(plugin, decodeURIComponent(url.pathname.slice(1)) || "index.html");
          } catch {
            return new Response("not found", { status: 404, headers: webHeaders() });
          }
          const type = mediaType(file) ?? (file.endsWith(".html") ? "text/html; charset=utf-8" : undefined);
          // `pluginFile` already holds the real path to the real folder; comparing it with the unresolved `assetBase` refused every page under a linked home (macOS temp folders).
          if (type === undefined) return new Response("not found", { status: 404, headers: webHeaders() });
          try {
            return new Response(readFileSync(file), { headers: { ...webHeaders(), "Content-Type": type } });
          } catch {
            return new Response("not found", { status: 404, headers: webHeaders() });
          }
        });
        return ses;
      })();
      this.prepared.set(partition, p);
    }
    return p;
  }

  /** Places a web part's view (bounds in the window's content), or hides it (undefined). */
  async place(windowId: number, mount: string, plugin: UiPlugin, spec: WebSpec, bounds: Rect | undefined): Promise<void> {
    let v = this.views.get(mount);
    if (v === undefined) {
      if (bounds === undefined) return;
      const window = this.windowOf(windowId);
      if (window === undefined) return;
      const ses = await this.session(plugin, spec);
      // The part may have gone, or another report placed it, while the session was made.
      if (this.views.has(mount)) return this.place(windowId, mount, plugin, spec, bounds);
      const view = new WebContentsView({
        webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, webviewTag: false, spellcheck: false, safeDialogs: true },
      });
      const address = webAddress(plugin, spec);
      guardWebPage(view.webContents, address, this.log);
      v = { view, windowId, window, address };
      this.views.set(mount, v);
      window.contentView.addChildView(view);
      const wc = view.webContents;
      // A page that fails to load is said so and asked for once more (a first load can fail while the session's network
      // service is still settling); a page whose renderer went is said so too. An aborted load (-3) is a newer one's.
      let retried = false;
      wc.on("did-fail-load", (_e, code, description, _url, isMainFrame) => {
        if (!isMainFrame || code === -3 || wc.isDestroyed()) return;
        this.log(`web: ${plugin.id}'s page failed to load (${description}, ${code})${retried ? "" : "; asking once more"}`);
        if (retried) return;
        retried = true;
        void wc.loadURL(address).catch(() => undefined);
      });
      wc.on("render-process-gone", (_e, details) => this.log(`web: ${plugin.id}'s page's process went (${details.reason})`));
      void wc.loadURL(address).catch((err: unknown) => this.log(`web: ${plugin.id}'s page didn't load: ${err instanceof Error ? err.message : String(err)}`));
    }
    if (bounds === undefined) {
      v.view.setVisible(false);
      return;
    }
    v.view.setBounds({ x: Math.round(bounds.x), y: Math.round(bounds.y), width: Math.max(0, Math.round(bounds.width)), height: Math.max(0, Math.round(bounds.height)) });
    v.view.setVisible(true);
  }

  /** An MCP Apps page's view (§5.5): where the component that places it says (undefined: hidden), for the tool call's page.
   *  The first call with a place opens the page through the engine and makes the view; a page the engine refuses has no
   *  view at all, and `note` says so once. `key` names this placement (the part and the call). */
  placeApp(windowId: number, key: string, call: { session: string; callId: string }, bounds: Rect | undefined, note: (n: AppNote) => void): "pending" | "shown" | "hidden" {
    let rec = this.apps.get(key);
    if (rec === undefined) {
      if (bounds === undefined) return "hidden";
      const window = this.windowOf(windowId);
      const engine = this.appHooks?.engine();
      if (window === undefined || engine === undefined) return "hidden";
      rec = { window, windowId, session: call.session, callId: call.callId, lastInput: 0, closed: false, wanted: bounds };
      this.apps.set(key, rec);
      const made = rec;
      void (async () => {
        try {
          const page = await engine.open(call.session, call.callId);
          if (made.closed) return;
          await this.makeAppView(key, made, engine, page, note);
        } catch (err) {
          if (made.closed) return;
          // Refused or unreachable: no view; the tool's text is what shows.
          this.log(`mcp-apps: a page wasn't shown (${err instanceof Error ? err.message : String(err)})`);
          note({ state: "unavailable", why: err instanceof Error ? err.message.slice(0, 200) : "the page couldn't be shown" });
        }
      })();
      return "pending";
    }
    rec.wanted = bounds;
    const view = rec.view;
    if (view === undefined) return "pending";
    if (bounds === undefined) {
      view.setVisible(false);
      return "hidden";
    }
    view.setBounds({ x: Math.round(bounds.x), y: Math.round(bounds.y), width: Math.max(0, Math.round(bounds.width)), height: Math.max(0, Math.round(bounds.height)) });
    view.setVisible(true);
    return "shown";
  }

  private async makeAppView(key: string, rec: AppViewRecord, engine: AppEngine, page: { csp: string; html: string; maxHeight: number }, note: (n: AppNote) => void): Promise<void> {
    // ONE SESSION AND ONE ORIGIN PER VIEW: in memory (no `persist:`), so nothing a page stores outlives it, and the origin
    // `moss-app://<id>` is this view's alone.
    const id = randomBytes(12).toString("hex");
    const token = randomBytes(16).toString("hex");
    const ses = sessions.fromPartition(`moss-app-${id}`);
    webSessions.add(ses);
    await hardenSession(ses, this.log);
    if (rec.closed) return;
    const origins = appAllowedOrigins(page.csp);
    ses.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !appRequestAllowed(details.url, origins) }));
    ses.protocol.handle(APP_SCHEME, async (request) => {
      const url = new URL(request.url);
      const refuse = (status: number) => new Response(status === 404 ? "not found" : "forbidden", { status, headers: webHeaders() });
      if (url.host !== id) return refuse(403);
      if (request.method === "GET") {
        if (url.pathname === "/") return new Response(hostDocument(id, token), { headers: hostHeaders("text/html; charset=utf-8") });
        if (url.pathname === "/host.js") return new Response(HOST_SCRIPT, { headers: hostHeaders("text/javascript; charset=utf-8") });
        if (url.pathname === "/view") return new Response(page.html, { headers: pageHeaders(page.csp) });
        return refuse(404);
      }
      if (request.method === "POST" && url.pathname === "/_bridge") {
        // Only the host page's own script holds the token (the page is in a frame of an opaque origin and has no way to it).
        if (request.headers.get("x-moss-app-token") !== token) return refuse(403);
        const length = Number(request.headers.get("content-length") ?? "0");
        if (!Number.isFinite(length) || length > APP_RELAY_MAX * 3) return refuse(403);
        let message: unknown;
        try { message = JSON.parse(await request.text()); } catch { return refuse(403); }
        try {
          // THE PRESS RULE. A page's message to the agent and its link out are the person's act, so the engine takes them only
          // when this process saw the person's own press (a mouse down or a key down, a real input event of THIS view's
          // contents, never a page's synthetic one) within APP_LINK_WINDOW_MS, and one press pays for one such message. The
          // page can't set `pressed`: it is made here, from what the page didn't send.
          const wantsPress = isRecord(message) && (message["method"] === "ui/message" || message["method"] === "ui/open-link");
          const pressed = wantsPress && Date.now() - rec.lastInput <= APP_LINK_WINDOW_MS;
          if (wantsPress) rec.lastInput = 0;
          const reply = await engine.request(rec.session, rec.callId, message, pressed);
          if (reply.size !== undefined && reply.size.height !== rec.height) {
            rec.height = reply.size.height;
            note({ state: "shown", height: Math.min(reply.size.height, page.maxHeight) });
          }
          if (reply.openLink !== undefined) {
            if (pressed) this.appHooks?.openLink(reply.openLink);
            else this.log("mcp-apps: a page asked to open a link with no press just before; it didn't");
          }
          return new Response(JSON.stringify({ messages: reply.messages }), { headers: { ...webHeaders(), "Content-Type": "application/json" } });
        } catch (err) {
          this.log(`mcp-apps: a page's message was refused (${err instanceof Error ? err.message : String(err)})`);
          return new Response("{}", { status: 502, headers: webHeaders() });
        }
      }
      return refuse(404);
    });
    const view = new WebContentsView({
      webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, webviewTag: false, spellcheck: false, safeDialogs: true },
    });
    const wc = view.webContents;
    const home = `${APP_SCHEME}://${id}/`;
    guardWebPage(wc, home, this.log);
    // Any frame of the view (the page's own included) stays in the view's two documents: no navigation away, nothing in a popup.
    wc.on("will-frame-navigate", (e) => {
      if (!appNavigationAllowed(id, e.url)) {
        this.log("mcp-apps: a page tried to navigate away; it stays");
        e.preventDefault();
      }
    });
    wc.on("before-input-event", (_e, input) => {
      if (input.type === "mouseDown" || input.type === "keyDown") rec.lastInput = Date.now();
    });
    wc.on("render-process-gone", (_e, details) => this.log(`mcp-apps: a page's process went (${details.reason})`));
    rec.view = view;
    rec.window.contentView.addChildView(view);
    const b = rec.wanted;
    view.setBounds(b === undefined ? { x: 0, y: 0, width: 0, height: 0 } : { x: Math.round(b.x), y: Math.round(b.y), width: Math.max(0, Math.round(b.width)), height: Math.max(0, Math.round(b.height)) });
    view.setVisible(b !== undefined);
    void wc.loadURL(home).catch((err: unknown) => this.log(`mcp-apps: a page didn't load: ${err instanceof Error ? err.message : String(err)}`));
    note({ state: "shown" });
  }

  /** A placement gone: the page is told to tear down (the extension's `ui/resource-teardown`, bounded), then the view closes. */
  dropApp(key: string): void {
    const rec = this.apps.get(key);
    if (rec === undefined) return;
    this.apps.delete(key);
    rec.closed = true;
    const view = rec.view;
    if (view === undefined) return;
    const close = () => {
      try { rec.window.contentView.removeChildView(view); } catch { /* the window went first */ }
      if (!view.webContents.isDestroyed()) view.webContents.close();
    };
    view.setVisible(false);
    if (view.webContents.isDestroyed()) return close();
    void Promise.race([view.webContents.executeJavaScript("window.__mossTeardown ? window.__mossTeardown() : undefined", true).catch(() => undefined), new Promise((r) => setTimeout(r, 400))]).finally(close);
  }

  /** The keys of every placement of a part (a part's frame gone drops its views). */
  appKeysOf(prefix: string): string[] {
    return [...this.apps.keys()].filter((k) => k.startsWith(prefix));
  }

  /** A part gone: its view and page with it. */
  drop(mount: string): void {
    for (const k of this.appKeysOf(`${mount}|`)) this.dropApp(k);
    const v = this.views.get(mount);
    if (v === undefined) return;
    this.views.delete(mount);
    try {
      v.window.contentView.removeChildView(v.view);
    } catch {
      // The window went first.
    }
    // A view whose page is already gone (lane CE12): closing it again would throw out of the caller.
    if (!v.view.webContents.isDestroyed()) v.view.webContents.close();
  }

  dropWindow(windowId: number): void {
    for (const [mount, v] of [...this.views]) if (v.windowId === windowId) this.drop(mount);
    for (const [key, a] of [...this.apps]) if (a.windowId === windowId) this.dropApp(key);
  }

  /** What the smoke run reports: each view's page and whether it shows. */
  list(): { mount: string; windowId: number; address: string; url: string; visible: boolean; contents: WebContents }[] {
    return [...this.views].map(([mount, v]) => ({ mount, windowId: v.windowId, address: v.address, url: v.view.webContents.getURL(), visible: v.view.getVisible(), contents: v.view.webContents }));
  }
}

/** A URL's scheme, host and port (the folder pages' scheme is the app's own, which WHATWG gives no origin). */
export function originOf(url: string): string | undefined {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}`;
  } catch {
    return undefined;
  }
}

/** A web page keeps to its own origin: no popups, no navigation away, no `<webview>`, WebRTC's UDP only through a
 *  proxy, as the app's own windows. */
export function guardWebPage(wc: WebContents, address: string, log: (line: string) => void): void {
  const origin = originOf(address);
  const sameOrigin = (url: string) => originOf(url) === origin;
  wc.setWindowOpenHandler(() => ({ action: "deny" }));
  wc.on("will-navigate", (e) => {
    if (!sameOrigin(e.url)) {
      log(`web: a page tried to leave ${origin} for another site; it stays`);
      e.preventDefault();
    }
  });
  wc.on("will-attach-webview", (e) => e.preventDefault());
  wc.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
}
