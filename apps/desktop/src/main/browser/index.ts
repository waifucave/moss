// The MOSS Browser in the app's main process (spec §12.1, lane L; the owner's decisions 92–94). The daemon drives
// it (`app.tab.open`, `app.tab.command`, `app.tab.list`) and it reports back (`browser.report`, `browser.hold`); the
// transport is lane E's always-on pair. Lane E's runtime also tells it where each browser view's frame is
// (`setView`), so the person sees a tab there without it reloading.
//
//   const browser = createBrowserHost({ computer, report, hold, assets });
//   transport.handle("app.tab.open", (p) => browser.open(p));            // and command, list
//   runtime.onViewMoved("browser", (target) => browser.setView("browser", target));
//   app.on("web-contents-created", (_e, wc) => { if (!isBrowserContents(wc)) guardContents(wc); });
//
// Its webContents (tabs, the windows pages open, the viewport pages) get the browser's own policy (`session.ts`), and
// the app's window guards leave them alone: `isBrowserContents` tells them apart from the moment each is made.
import { app, BrowserWindow, dialog, Menu, net, type BaseWindow, type ContextMenuParams, type Rectangle } from "electron";
import { randomBytes } from "node:crypto";
import { AGENT_VIEWPORT, isBrowserUrlAllowed, partitionFor, type AppTabCommand, type AppTabEvent, type BrowserNetworkConfig, type StreamChunk, type TabOwner, type TabPlace, type TabView, type Viewport as Size } from "./contract";
import { browserMenuWords } from "../native-words";
import type { StringTable } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { HostWindow } from "./host-window";
import { choosePopup } from "./popups";
import { ScreenReaderSwitch, type ScreenReaderProbe } from "./screen-reader";
import { NetworkFilter, policyFor, type AddressPolicy, type NetworkFilterOptions, type UpstreamRoutes } from "./network";
import { checkProxySetting, DEFAULT_PROXY_SETTING, type BrowserProxySetting } from "./proxy";
import { appProxyRoutes, resetPacSession, runCommand } from "./system-proxy";
import { PeerOwner } from "./peer-owner";
import { endOldConnections, guardPage, isSessionReady, prepareTabSession, resetViewportSession, watchRequests } from "./session";
import { TabStreamer, type StreamPageAssets, type StreamStats } from "./stream";
import { BrowserTab, HostTab, OffscreenTab, tabWebPreferences, type TabEnv } from "./tab";
import type { Scaled } from "./view-scale";
import { Viewport, type ViewportAssets } from "./viewport";
import { electronInputs, takesTab } from "./tab-input";
import type { TabInputEvent } from "@waifucave/moss-protocol";

export { BROWSER_ASSETS } from "./assets";
export { BROWSER_WEBRTC_POLICY, isBrowserContents, isBrowserTab } from "./session";
export { BOT_LAN_POLICY, BOT_POLICY, PERSON_POLICY, SESSION_POLICY, type AddressPolicy } from "./network";
export type { BrowserProxySetting } from "./proxy";
export type { AppTabCommand, AppTabEvent, BrowserNetworkConfig, StreamChunk, StreamCodec, TabOwner, TabPlace, TabView } from "./contract";
export type { ViewportAssets } from "./viewport";
export type { StreamPageAssets, StreamStats } from "./stream";

/** Where a browser view's frame is: its window, and the frame's rectangle in the window's content. */
export interface ViewTarget extends Scaled {
  window: BaseWindow;
  bounds: Rectangle;
}

/** What the person can do from a tab's menu; the default menu offers them, a test or another menu calls them. */
export interface TabMenuActions {
  copy(): void;
  cut(): void;
  paste(): void;
  selectAll(): void;
  back(): void;
  forward(): void;
  reload(): void;
}

export interface BrowserHostOptions {
  strings?(): StringTable;
  /** This computer's name, for the tabs' views. */
  computer: string;
  /** A headless run: no tab opens a real window. */
  headless?: boolean;
  /** To the daemon (`browser.report`), batched. */
  report(events: AppTabEvent[]): void;
  /** To the daemon (`browser.hold`): the person took a tab in the view. */
  hold?(id: string, held: boolean): void;
  /** A tab chord (new, close, next, previous tab) pressed in a shown page: the window's own, never the page's. `escape` is the plain Escape key: the page gets it too,
   *  and the window's shell may use it to put the split back while the panel fills the area. */
  tabChord?(chord: "new" | "close" | "next" | "prev" | "escape"): void;
  assets: ViewportAssets;
  screenReader?: { override?: boolean; probes?: ScreenReaderProbe[]; pollMs?: number };
  /** The tab's menu while it's shown; by default a native menu at the point. */
  contextMenu?(tab: TabView, params: ContextMenuParams, actions: TabMenuActions, at: { window: BaseWindow; x: number; y: number }): void;
  /** Files the person picks for a page's file chooser; by default the OS's open dialog. */
  pickFiles?(window: BaseWindow, multiple: boolean): Promise<string[]>;
  newId?(): string;
  /** Which addresses an owner's tabs may reach (R13; by default `policyFor`: no loopback or private address for a bot,
   *  its LAN too when its setting is on, loopback for a coding session, never the metadata address), the routes a
   *  proxy setting gives (by default `appProxyRoutes`, R14), and the filter's resolver and dialer, for tests. */
  network?: {
    policyFor?(owner: TabOwner, lanBots: ReadonlySet<string>): AddressPolicy;
    routes?(setting: BrowserProxySetting): UpstreamRoutes | undefined;
    /** For tests: how long an old connection is kept for a form or an order on its way (`writes.ts`). */
    writeWaitMs?: number;
  } & Pick<NetworkFilterOptions, "lookup" | "dial" | "log" | "acceptPeer">;
  /** The network settings to start with (the core sends them again with `configure` as soon as it connects). */
  config?: BrowserNetworkConfig;
  /** A streamed tab's chunks, to the daemon (spec §12.1 "From another device"), tagged with the stream the core
   *  named in its `stream` command: a `config`, then frames, then `ended`. Lane E carries them over the pair. Without
   *  this and `streamAssets` the app refuses to stream. */
  streamData?(stream: string, chunk: StreamChunk): void;
  /** The encoder page's built files (`BROWSER_ASSETS.streamPreload`/`streamHtml`). */
  streamAssets?: StreamPageAssets;
}

export class BrowserHost {
  private readonly reads = new Set<string>();
  private readonly tabs = new Map<string, BrowserTab>();
  private readonly views = new Map<string, { target?: ViewTarget; viewport?: Viewport; tab?: string }>();
  private readonly hostWindow = new HostWindow();
  private readonly screenReader: ScreenReaderSwitch;
  private pending: AppTabEvent[] = [];
  private flushing = false;
  private readonly env: TabEnv;
  private readonly network: NetworkFilter;
  private readonly streamer: TabStreamer | undefined;
  private lanBots: ReadonlySet<string> = new Set();
  private proxy: BrowserProxySetting = DEFAULT_PROXY_SETTING;

  constructor(private readonly opts: BrowserHostOptions) {
    this.screenReader = new ScreenReaderSwitch({ electron: app, ...opts.screenReader });
    // The filter takes connections only from this app's own network process (the second review's should-fix 1).
    const owner = new PeerOwner({ platform: process.platform, run: runCommand, allowedPids: networkProcesses, ...(opts.network?.log !== undefined ? { log: opts.network.log } : {}) });
    this.network = new NetworkFilter({
      lookup: opts.network?.lookup, dial: opts.network?.dial, log: opts.network?.log,
      acceptPeer: opts.network?.acceptPeer ?? ((peer, port) => owner.accepts(peer, port)),
    });
    if (opts.config !== undefined) void this.configure(opts.config);
    const { streamData, streamAssets } = opts;
    this.streamer = streamData !== undefined && streamAssets !== undefined ? new TabStreamer({ assets: streamAssets, send: (stream, chunk) => streamData(stream, chunk) }) : undefined;
    const host = this;
    this.env = {
      computer: opts.computer,
      report: (event) => host.queue(event),
      ...(opts.network?.log !== undefined ? { log: opts.network.log } : {}),
      whyFailed: (url, said) => {
        const why = host.network.reasonFor(url, said);
        // With no network at all no name resolves: that is the reason worth saying.
        return why === "ERR_NAME_NOT_RESOLVED" && !net.isOnline() ? "ERR_INTERNET_DISCONNECTED" : why;
      },
      windowOpen: (tab, details) => host.windowOpen(tab, details),
      windowCreated: (tab, child, details) => host.windowCreated(tab, child, details),
      contextMenu: (tab, params) => host.contextMenu(tab, params),
      fileChooser: (tab, chooser) => void host.fileChooser(tab, chooser),
      cursor: (tab, type) => { if (tab instanceof OffscreenTab) host.viewportOf(tab)?.cursor(tab, type); },
      paint: (tab, dirty, image) => {
        if (tab instanceof OffscreenTab && tab.place === "shown") host.viewportOf(tab)?.paint(tab, dirty, image);
        host.streamer?.paint(tab, dirty, image);
      },
      dragIntercepted: (tab, data) => { if (tab instanceof OffscreenTab) host.viewportOf(tab)?.dragIntercepted(tab, data); },
    };
  }

  /** Starts watching for a screen reader. Call once the app is ready. */
  async start(): Promise<void> {
    await this.screenReader.start();
  }

  /** Whether a bot's new tab would start as a real view (the hybrid). */
  get screenReaderOn(): boolean {
    return this.screenReader.on;
  }

  // -----------------------------------------------------------------------------------------------
  // From the daemon
  // -----------------------------------------------------------------------------------------------

  /** `app.tab.open`. */
  async open(args: { id: string; owner: TabOwner; url?: string; place: TabPlace; publicPage?: string[] }): Promise<TabView> {
    if (this.tabs.has(args.id)) throw new Error(`there's already a tab ${args.id}`);
    const ordinary = partitionFor(args.owner); // refuses a bad owner before anything is made
    const read = args.publicPage !== undefined;
    if (read && ((args.owner.kind !== "plugin" && args.owner.kind !== "bot") || args.url !== undefined || args.place !== "headless")) throw new Error("a page watch starts in a blank hidden tab");
    const temporary = args.owner.kind === "plugin" ? args.publicPage : undefined;
    const partition = temporary ? `page-${args.id}` : ordinary;
    if (args.url !== undefined && !isBrowserUrlAllowed(args.url)) throw new Error(`the browser doesn't open ${args.url}`);
    // Locked down, its traffic through the network filter for its owner (R13), before the tab exists: `isBrowserTab`
    // holds from `web-contents-created` on, and no page loads before its proxy is set.
    const proxy = temporary ? await this.network.publicPageProxy(temporary) : await this.network.proxyFor(this.policyOf(args.owner), botOf(args.owner));
    const session = await prepareTabSession(partition, proxy, temporary);
    if (this.tabs.has(args.id)) throw new Error(`there's already a tab ${args.id}`);
    // The switch decides where a NEW tab starts, and never moves one (decision 93).
    // A one-use page has no view, popup or icon. Only its document's response goes back to the reader.
    const env: TabEnv = read ? {
      ...this.env, reading: true, windowOpen: () => ({ action: "deny" }),
      report: (e) => {
        if (e.kind === "closed" || (e.kind === "cdp" && (e.method === "Page.frameNavigated" ||
          (e.method === "Network.responseReceived" && (e.params as { type?: string }).type === "Document")))) this.queue(e);
      },
    } : this.env;
    const tab = !read && this.screenReader.on
      ? HostTab.create(args.id, args.owner, this.hostWindow.get(), this.env)
      : OffscreenTab.create(args.id, args.owner, env, partition);
    this.tabs.set(args.id, tab);
    if (read) {
      this.reads.add(args.id);
      if (!temporary) watchRequests(tab.contents, args.publicPage!);
      // The core closes it first in ordinary use. A disconnected core can't leave a page running.
      const end = setTimeout(() => tab.close(), 20_000);
      tab.contents.once("destroyed", () => {
        clearTimeout(end);
        this.reads.delete(args.id);
        if (!temporary) return;
        void session.closeAllConnections().catch(() => {});
        void session.clearStorageData().catch(() => {});
      });
    }
    tab.contents.once("destroyed", () => this.forget(args.id));
    if (tab instanceof HostTab) this.hostWindow.tabStarting(tab.contents);
    if (args.url !== undefined) await tab.navigate(args.url);
    if (args.place === "resting") tab.setPlace("resting", AGENT_VIEWPORT);
    return tab.toView();
  }

  /** A panel of the app's own (`app.panel.open`), in a window that is never shown, watched and used as a tab from another of the person's devices. */
  draw(args: { id: string; owner: TabOwner; window: BrowserWindow; title: string; viewport: Size }): TabView {
    if (this.tabs.has(args.id)) throw new Error(`there's already a tab ${args.id}`);
    const tab = OffscreenTab.adopt(args.id, args.owner, args.window, { ...this.env, panel: { title: args.title } });
    this.tabs.set(args.id, tab);
    this.drawnUse.set(args.id, Date.now());
    tab.contents.once("destroyed", () => { this.drawnUse.delete(args.id); this.forget(args.id); });
    tab.setPlace("headless", args.viewport);
    return tab.toView();
  }
  resize(id: string, viewport: Size): TabView {
    const tab = this.tabs.get(id);
    if (tab === undefined || tab.closed) throw new Error(`there's no tab ${id}`);
    this.drawnUse.set(id, Date.now());
    tab.setPlace("headless", viewport);
    return tab.toView();
  }
  /** When each drawn panel was last asked for something. */
  private readonly drawnUse = new Map<string, number>();

  /** How long nobody has watched or used a drawn panel. */
  idle(id: string): number {
    if (this.streams().some((s) => s.tab === id)) this.drawnUse.set(id, Date.now());
    return Date.now() - (this.drawnUse.get(id) ?? Date.now());
  }

  /** `app.tab.command`. */
  async command(id: string, command: AppTabCommand): Promise<unknown> {
    const tab = this.tabs.get(id);
    if (tab === undefined || tab.closed) throw new Error(`there's no tab ${id}`);
    if (this.drawnUse.has(id)) this.drawnUse.set(id, Date.now());
    switch (command.kind) {
      case "close":
        tab.close();
        return null;
      case "navigate":
        await tab.navigate(command.url);
        return null;
      case "place":
        this.place(tab, command.place, command.view, command.viewport);
        return null;
      case "screenshot":
        return tab.screenshot(command.format, command.quality);
      case "cdp":
        return tab.cdp(command.method, command.params);
      case "stream":
        if (this.streamer === undefined) throw new Error("this app doesn't stream tabs");
        if (command.on) await this.streamer.start(tab, command);
        else this.streamer.stop(command.stream, "stopped");
        return null;
      case "stream-control":
        if (this.streamer === undefined) throw new Error("this app doesn't stream tabs");
        this.streamer.control(command);
        return null;
    }
  }

  /** `host.tab.input` (lane HS): the person's input, forwarded from a window's panel (MOSS Code's, or MOSS's for a bot's
   *  tab), into one tab's page. A press, a wheel turn, a key or typed text takes the tab from the agent, as the panel's
   *  own viewport does; a move or a release that follows one does not, so a tab the person has given back stays given
   *  back until their next press. */
  input(id: string, events: readonly TabInputEvent[]): void {
    const tab = this.tabs.get(id);
    if (tab === undefined || tab.closed) throw new Error(`there's no tab ${id}`);
    if (events.some(takesTab)) this.took(id);
    // An Enter that comes as a down alone is followed by its `char`, so the page submits and breaks the line (`electronInputs`).
    for (const e of electronInputs(events)) {
      if (e.type === "insertText") void tab.contents.insertText(e.text);
      else tab.contents.sendInputEvent(e as Parameters<typeof tab.contents.sendInputEvent>[0]);
    }
  }

  /** `app.tab.list`. */
  list(): TabView[] {
    return [...this.tabs.values()].filter((t) => !t.closed && !this.reads.has(t.id)).map((t) => t.toView());
  }

  /** `app.browser.configure`: the proxy setting (R14) and the bots whose LAN setting is on. Every connection takes
   *  the proxy at once, an open page's too (once a form or an order it is sending is answered), and no page loads again for it; a bot whose LAN setting changed has its partition pointed at its
   *  new policy's filter, and its open connections closed, before this returns. A bad setting is refused whole. */
  async configure(config: BrowserNetworkConfig): Promise<void> {
    const proxy = checkProxySetting(config.proxy);
    if (!Array.isArray(config.lanBots) || config.lanBots.length > 10_000) throw new Error("lanBots is a list of bots' ids");
    for (const bot of config.lanBots) partitionFor({ kind: "bot", bot }); // refuses anything that isn't a bot's id
    // This ends the open connections to public addresses, so only for a proxy that changed.
    if (JSON.stringify(proxy) !== JSON.stringify(this.proxy)) {
      this.network.setUpstream(this.opts.network?.routes !== undefined ? this.opts.network.routes(proxy) : appProxyRoutes(proxy, this.opts.network?.log));
      endOldConnections((busy) => this.network.endOld(busy), this.opts.network?.writeWaitMs);
    }
    this.proxy = proxy;
    const before = this.lanBots;
    this.lanBots = new Set(config.lanBots);
    // Off is off at once, also for what a page holds open: a WebSocket or an event stream, which closing the session's connections leaves.
    for (const bot of before) if (!this.lanBots.has(bot)) this.network.endLan(bot);
    const changed = new Map<string, TabOwner>();
    for (const tab of this.tabs.values()) {
      if (tab.closed || tab.owner.kind !== "bot") continue;
      if (before.has(tab.owner.bot) !== this.lanBots.has(tab.owner.bot)) changed.set(tab.partition, tab.owner);
    }
    await Promise.all([...changed].map(async ([partition, owner]) => prepareTabSession(partition, await this.network.proxyFor(this.policyOf(owner), botOf(owner)))));
  }

  /** The network filter's listener ports on 127.0.0.1, for lane C's fence (denied to fenced commands). */
  get filterPorts(): number[] {
    return this.network.listenerPorts();
  }

  /** The proxy setting in force. */
  get proxySetting(): BrowserProxySetting {
    return this.proxy;
  }

  // -----------------------------------------------------------------------------------------------
  // From lane E's runtime: where a browser view's frame is
  // -----------------------------------------------------------------------------------------------

  /** A browser view's frame appeared, moved or went away (undefined). A tab shown there follows it. */
  setView(view: string, target: ViewTarget | undefined): void {
    const slot = this.views.get(view) ?? {};
    this.views.set(view, slot);
    slot.target = target;
    const tab = slot.tab !== undefined ? this.tabs.get(slot.tab) : undefined;
    if (tab === undefined || tab.closed) return;
    if (target === undefined) {
      slot.viewport?.detach();
      if (tab instanceof HostTab) tab.setPlace("shown", tab.viewport); // stays laid out; back in the host until it returns
      return;
    }
    this.show(tab, view, tab.viewport);
  }

  /** The streams running now: codec, encoder, bitrate and what was sent (diagnostics). */
  streams(): StreamStats[] {
    return this.streamer?.stats() ?? [];
  }

  shutdown(): void {
    this.screenReader.stop();
    this.streamer?.shutdown();
    for (const tab of this.tabs.values()) tab.close();
    for (const slot of this.views.values()) slot.viewport?.destroy();
    this.views.clear();
    this.hostWindow.closeIfEmpty();
    resetViewportSession();
    resetPacSession();
    void this.network.close();
  }

  private policyOf(owner: TabOwner): AddressPolicy {
    return this.opts.network?.policyFor?.(owner, this.lanBots) ?? policyFor(owner, this.lanBots);
  }

  // -----------------------------------------------------------------------------------------------

  private place(tab: BrowserTab, place: TabPlace, view: string | undefined, viewport: Size | undefined): void {
    if (place === "shown") {
      if (view === undefined || viewport === undefined) throw new Error("showing a tab needs a view and its size");
      this.show(tab, view, viewport);
      return;
    }
    this.unshow(tab);
    tab.setPlace(place, viewport ?? AGENT_VIEWPORT);
  }

  private show(tab: BrowserTab, view: string, viewport: Size): void {
    // One tab per view: the one there before goes back to drawing for its bot.
    const slot = this.views.get(view) ?? {};
    this.views.set(view, slot);
    if (slot.tab !== undefined && slot.tab !== tab.id) {
      const before = this.tabs.get(slot.tab);
      if (before !== undefined && !before.closed) {
        this.unshow(before);
        before.setPlace("headless", AGENT_VIEWPORT);
      }
    }
    if (tab.view !== undefined && tab.view !== view) this.unshow(tab);
    slot.tab = tab.id;
    tab.view = view;
    if (tab instanceof OffscreenTab) {
      tab.setPlace("shown", viewport);
      if (slot.target !== undefined) {
        slot.viewport ??= new Viewport(this.opts.assets, { took: (t) => this.took(t.id), chord: (c) => this.opts.tabChord?.(c) });
        slot.viewport.attach(tab, slot.target);
      }
    } else {
      tab.setPlace("shown", viewport, slot.target);
    }
  }

  private unshow(tab: BrowserTab): void {
    const view = tab.view;
    tab.view = undefined;
    if (view === undefined) return;
    const slot = this.views.get(view);
    if (slot?.tab !== tab.id) return;
    slot.tab = undefined;
    if (slot.viewport?.attached === tab) slot.viewport.detach();
  }

  private viewportOf(tab: BrowserTab): Viewport | undefined {
    if (tab.view === undefined) return undefined;
    const vp = this.views.get(tab.view)?.viewport;
    return vp?.attached === tab ? vp : undefined;
  }

  private took(id: string): void {
    try {
      this.opts.hold?.(id, true);
    } catch {
      // The daemon hears it again on the next input.
    }
  }

  private forget(id: string): void {
    const tab = this.tabs.get(id);
    if (tab === undefined) return;
    this.streamer?.tabClosed(id);
    this.unshow(tab);
    this.tabs.delete(id);
    if (tab instanceof HostTab) this.hostWindow.closeIfEmpty();
  }

  private queue(event: AppTabEvent): void {
    this.pending.push(event);
    if (this.flushing) return;
    this.flushing = true;
    setImmediate(() => {
      this.flushing = false;
      const events = this.pending;
      this.pending = [];
      // Only the newest change of each tab matters.
      const newest = new Map<string, number>();
      events.forEach((e, i) => { if (e.kind === "changed") newest.set(e.tab.id, i); });
      const batch = events.filter((e, i) => e.kind !== "changed" || newest.get(e.tab.id) === i);
      for (let i = 0; i < batch.length; i += 1000) {
        try {
          this.opts.report(batch.slice(i, i + 1000));
        } catch {
          // The daemon asks for `app.tab.list` when it comes back.
        }
      }
    });
  }

  // Popups (popups.ts)

  private windowOpen(tab: BrowserTab, details: { url: string }): ReturnType<Parameters<Electron.WebContents["setWindowOpenHandler"]>[0]> {
    // A window opens in its opener's session, which must already take the filter's path (it does: the opener does).
    if (!isBrowserUrlAllowed(details.url) || !isSessionReady(tab.contents.session)) return { action: "deny" };
    // A headless run opens no real window, whatever place the tab is in.
    const choice = choosePopup(tab.contents.getURL(), details.url, tab.place === "shown" && this.opts.headless !== true);
    if (choice === "offscreen-tab") {
      return { action: "allow", overrideBrowserWindowOptions: { show: false, width: AGENT_VIEWPORT.width, height: AGENT_VIEWPORT.height, useContentSize: true, skipTaskbar: true, webPreferences: tabWebPreferences(tab.partition, true) } };
    }
    if (choice === "real-window") {
      return { action: "allow", overrideBrowserWindowOptions: { show: true, autoHideMenuBar: true, webPreferences: tabWebPreferences(tab.partition, false) } };
    }
    // Same-site with a bot alone: the page's window can't be offscreen on stock Electron (#55565), so its address
    // opens as a tab of its own, without its opener.
    void this.adoptUrl(tab.owner, details.url);
    return { action: "deny" };
  }

  private windowCreated(tab: BrowserTab, child: BrowserWindow, details: { url: string }): void {
    if (!isSessionReady(child.webContents.session)) {
      child.destroy();
      return;
    }
    if (!child.webContents.isOffscreen()) {
      // A real window the person uses (a same-site window while they watch, item 94): in the tab's partition, so the
      // session's rules hold; the page's guards here, and any window it opens in turn becomes a tab of the owner's.
      guardPage(child.webContents);
      child.webContents.setWindowOpenHandler((d) => {
        if (isBrowserUrlAllowed(d.url)) void this.adoptUrl(tab.owner, d.url);
        return { action: "deny" };
      });
      return;
    }
    const id = this.newId();
    const popup = OffscreenTab.adopt(id, tab.owner, child, this.env);
    this.tabs.set(id, popup);
    popup.contents.once("destroyed", () => this.forget(id));
    popup.changed();
    // Check the guess: a child that shares its opener's renderer is the same-site case Electron can't paint.
    popup.contents.once("did-stop-loading", () => {
      setTimeout(() => {
        if (popup.closed || popup.frames.get() !== undefined) return;
        const url = popup.contents.getURL() || details.url;
        popup.close();
        void this.adoptUrl(tab.owner, url);
      }, 1500);
    });
  }

  private async adoptUrl(owner: TabOwner, url: string): Promise<void> {
    try {
      const view = await this.open({ id: this.newId(), owner, url, place: "headless" });
      this.queue({ kind: "changed", tab: view });
    } catch {
      // A page's window that can't be opened is simply not opened.
    }
  }

  private newId(): string {
    return this.opts.newId?.() ?? `tab_${randomBytes(9).toString("base64url")}`;
  }

  // The person's side of a shown tab

  private contextMenu(tab: BrowserTab, params: ContextMenuParams): void {
    const target = tab.view !== undefined ? this.views.get(tab.view)?.target : undefined;
    if (target === undefined) return;
    const c = tab.contents;
    const actions: TabMenuActions = {
      copy: () => c.copy(), cut: () => c.cut(), paste: () => c.paste(), selectAll: () => c.selectAll(),
      back: () => c.navigationHistory.goBack(), forward: () => c.navigationHistory.goForward(), reload: () => c.reload(),
    };
    // A real view's page has points for its pixels; a drawn one's are as large as its window's text size makes them.
    const by = tab instanceof OffscreenTab ? target.scale ?? 1 : 1;
    const at = { window: target.window, x: Math.round(target.bounds.x + params.x * by), y: Math.round(target.bounds.y + params.y * by) };
    if (this.opts.contextMenu !== undefined) {
      this.opts.contextMenu(tab.toView(), params, actions, at);
      return;
    }
    const f = params.editFlags;
    const words = browserMenuWords(this.opts.strings?.());
    const menu = Menu.buildFromTemplate([
      { label: words.back, enabled: c.navigationHistory.canGoBack(), click: actions.back },
      { label: words.forward, enabled: c.navigationHistory.canGoForward(), click: actions.forward },
      { label: words.reload, click: actions.reload },
      { type: "separator" },
      { label: words.cut, enabled: f.canCut, click: actions.cut },
      { label: words.copy, enabled: f.canCopy, click: actions.copy },
      { label: words.paste, enabled: f.canPaste, click: actions.paste },
      { label: words.selectAll, enabled: f.canSelectAll, click: actions.selectAll },
    ]);
    menu.popup({ window: at.window as BrowserWindow, x: at.x, y: at.y });
  }

  private async fileChooser(tab: BrowserTab, chooser: { backendNodeId: number; mode: string }): Promise<void> {
    const target = tab.view !== undefined ? this.views.get(tab.view)?.target : undefined;
    if (target === undefined) return;
    const multiple = chooser.mode === "selectMultiple";
    const files = this.opts.pickFiles !== undefined
      ? await this.opts.pickFiles(target.window, multiple)
      : (await dialog.showOpenDialog(target.window as BrowserWindow, { properties: multiple ? ["openFile", "multiSelections"] : ["openFile"] })).filePaths;
    if (files.length === 0 || tab.closed) return;
    // The person picked these files themselves; the API can never set a file input (the core refuses it).
    await tab.debugger.internal("DOM.setFileInputFiles", { files, backendNodeId: chooser.backendNodeId }).catch(() => undefined);
  }
}

/** The processes that make this app's network connections: Chromium's network service, and the main process for an
 *  Electron whose network runs in it. */
const botOf = (owner: TabOwner): string | undefined => (owner.kind === "bot" ? owner.bot : undefined);

function networkProcesses(): number[] {
  const pids = app.getAppMetrics().filter((m) => m.type === "Utility" && /network/i.test(`${m.serviceName ?? ""} ${m.name ?? ""}`)).map((m) => m.pid);
  return pids.length > 0 ? pids : [process.pid];
}

export function createBrowserHost(opts: BrowserHostOptions): BrowserHost {
  return new BrowserHost(opts);
}
