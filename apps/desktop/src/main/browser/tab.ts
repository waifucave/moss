// A tab of the MOSS Browser in the app's main process (spec §12.1, the owner's decisions 92–94). Two kinds:
// * `OffscreenTab` (design B, every bot tab by default): an offscreen `BrowserWindow` that is never shown, drawing at
//   the rate the app sets, its frames CPU bitmaps (stock Electron; GPU frames come later, S7 §7.1). The person sees
//   it through the viewport (`viewport.ts`), and it never reloads to be shown or hidden.
// * `HostTab` (the hybrid, only for tabs made while a screen reader is on): a real `WebContentsView` kept in a hidden
//   host window (`host-window.ts`), moved into the app's window to be shown, so a screen reader reads it.
// Either kind lives in its owner's partition, sandboxed, with no Node and no preload, its dialogs answered at once
// (`disableDialogs`: a dialog would otherwise bring an offscreen tab's window on screen on macOS, S7 §7.6).
import { BrowserWindow, nativeImage, WebContentsView, type BaseWindow, type ContextMenuParams, type NativeImage, type Rectangle, type WebContents, type WebPreferences } from "electron";
import { TabDebugger } from "./cdp";
import { AGENT_VIEWPORT, MAX_VIEWPORT_PIXELS, isBrowserUrlAllowed, partitionFor, type AppTabEvent, type Screenshot, type ScreenshotFormat, type TabOwner, type TabPlace, type TabView, type Viewport } from "./contract";
import { FrameStore } from "./frames";
import { guardPage, hardenSession } from "./session";
import { PageLoads } from "./page-loads";
import { PRESENTING_RESETS } from "./presenting";
import { firstIcon, siteIconData } from "./site-icon";
import type { Scaled } from "./view-scale";

/** Frame rates (S7 §7.1): a bot's tab draws at 10 fps while nobody watches, at 60 while the person does. */
export const BOT_FPS = 10;
export const WATCHED_FPS = 60;
/** The newest frame is the picture while it is younger than this; older, the tab is asked for a fresh one. */
export const FRESH_MS = 250;
/** A tab asked for a frame that gives none in this long has stalled. A slow machine's full repaint can take over a
 *  second (the linux-arm64 runner drew about 2 frames a second). */
export const STALL_MS = 3000;
/** A new or resized tab's first frame can take longer still: seconds on that runner, and over 5 s on a loaded Linux
 *  runner once (#193's merge-queue run). The tab is asked again every `REPAINT_EVERY_MS` until then. */
export const FIRST_FRAME_MS = 15_000;
/** How often a tab that hasn't answered is asked to repaint again (and the compositor for its copy). */
export const REPAINT_EVERY_MS = 1_000;

export interface TabEnv {
  reading?: boolean;
  /** No page of the web: a panel of the app's own, drawn here to be watched as a tab (`BrowserHost.draw`). The app's guards stay on its page. */
  panel?: { title: string };
  computer: string;
  report(event: AppTabEvent): void;
  /** Why a page didn't load, where Chromium's own word only says that its proxy (our network filter) couldn't connect. */
  whyFailed(url: string, said: string): string;
  log?(line: string): void;
  /** A page opened a window: the host decides what becomes of it. */
  windowOpen(tab: BrowserTab, details: { url: string; frameName: string; disposition: string }): ReturnType<Parameters<WebContents["setWindowOpenHandler"]>[0]>;
  /** A page's window was made (cross-site popups stay offscreen tabs). */
  windowCreated(tab: BrowserTab, child: BrowserWindow, details: { url: string }): void;
  /** While the tab is shown: its page asked for its menu, or a file. */
  contextMenu(tab: BrowserTab, params: ContextMenuParams): void;
  fileChooser(tab: BrowserTab, chooser: { backendNodeId: number; mode: string }): void;
  cursor(tab: BrowserTab, type: string): void;
  paint(tab: BrowserTab, dirty: Rectangle, image: NativeImage): void;
  dragIntercepted(tab: BrowserTab, data: unknown): void;
}

export function tabWebPreferences(partition: string, offscreen: boolean): WebPreferences {
  return {
    partition,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    webviewTag: false,
    backgroundThrottling: false,
    disableDialogs: true,
    spellcheck: false,
    ...(offscreen ? { offscreen: { useSharedTexture: false, deviceScaleFactor: 1 } } : {}),
  };
}

export abstract class BrowserTab {
  readonly partition: string;
  place: TabPlace = "headless";
  /** The size it was given: while it is shown, its panel's, in the panel's own pixels. */
  viewport: Viewport = { ...AGENT_VIEWPORT };
  /** The size its page is laid out at, which is what its pictures have: what is told of the tab. */
  protected get laid(): Viewport { return this.viewport; }
  view: string | undefined;
  readonly debugger: TabDebugger;
  private closedBy: "user" | "page" | "crash" | undefined;
  /** The device preview's calls made on this tab (`presenting.ts`), and the view it was shown in then: undone when the
   *  tab leaves that view, so a bot's next use sees a desktop's page. */
  private readonly presented = new Set<string>();
  private presentedIn: string | undefined;
  private touchFromMouse = false;
  /** The site's icon (`site-icon.ts`), the URL it was asked from (asked once per document), and the round of the ask
   *  in flight: an answer from before a navigation is dropped. */
  private icon: string | undefined;
  private iconAsked: string | undefined;
  private iconRound = 0;
  /** Why the page it was sent to didn't load (`TabView.failed`). */
  private failed: string | undefined;
  private readonly loads: PageLoads;
  /** How often it was sent somewhere. */
  private sent = 0;

  /** Whether the person's mouse reaches the page as touch (the device preview's `Emulation.setEmitTouchEventsForMouse`):
   *  the viewport then sends it as touch events itself (`viewport.ts`). */
  get mouseAsTouch(): boolean {
    return this.touchFromMouse;
  }

  protected constructor(readonly id: string, readonly owner: TabOwner, readonly kind: "offscreen" | "host", readonly contents: WebContents, protected readonly env: TabEnv, partition = partitionFor(owner)) {
    this.partition = partition;
    this.loads = new PageLoads(env.whyFailed, env.log);
    this.debugger = new TabDebugger(contents, (method, params) => env.report({ kind: "cdp", id, method, params }));
  }

  /** Wires the page's events; called once by each kind's constructor, after its contents exist. */
  protected wire(): void {
    const c = this.contents;
    if (this.env.panel !== undefined) {
      for (const ev of ["did-start-loading", "did-stop-loading"] as const) c.on(ev as "did-start-loading", () => this.changed());
      c.on("render-process-gone", (_e, details) => { if (details.reason !== "clean-exit") { this.closedBy = "crash"; this.close(); } });
      return;
    }
    hardenSession(c.session); // already done before the tab was made (`prepareTabSession`); a no-op then
    // The URL rule for navigations however they start (the session refuses the requests too), no `beforeunload`
    // prompt, no <webview>, the WebRTC policy.
    guardPage(c);
    c.setWindowOpenHandler((details) => this.env.windowOpen(this, details));
    c.on("did-create-window", (child, details) => this.env.windowCreated(this, child, details));
    // Another document (not a move within the page): its site icon is the new page's to declare; until then, none.
    c.on("did-navigate", () => { this.loads.reached(); this.failed = undefined; this.forgetIcon(); });
    // A page that didn't load: Chromium shows an error page with nothing on it, so whoever reads the tab needs the reason. (An aborted load, -3, leaves the page that
    // was there: a download, or another navigation that took over.)
    c.on("did-fail-load", (_e, code, description, url, isMainFrame) => {
      if (!isMainFrame || code === -3) return;
      if (this.loads.again(url, description)) {
        // At once, before the error page is there to be read; not from inside Chromium's own report.
        const round = this.sent;
        setImmediate(() => { if (!this.closed && this.sent === round) this.contents.loadURL(url).catch(() => undefined); });
        return;
      }
      this.failed = this.env.whyFailed(url, description || `error ${code}`).slice(0, 200);
      this.changed();
    });
    if (!this.env.reading) c.on("page-favicon-updated", (_e, favicons) => this.loadIcon(favicons));
    for (const ev of ["did-start-loading", "did-stop-loading", "page-title-updated", "did-navigate", "did-navigate-in-page"] as const) {
      c.on(ev as "did-start-loading", () => this.changed());
    }
    c.on("render-process-gone", (_e, details) => {
      if (details.reason === "clean-exit") return;
      this.forgetPin();
      this.closedBy = "crash";
      this.close();
    });
    c.on("context-menu", (_e, params) => { if (this.place === "shown") this.env.contextMenu(this, params); });
    c.on("cursor-changed", (_e, type) => { if (this.place === "shown") this.env.cursor(this, type); });
    this.debugger.onDetach = () => {
      // What was set through DevTools went with the debugger: nothing is left to undo.
      this.presented.clear();
      this.touchFromMouse = false;
      this.forgetPin();
    };
    this.debugger.attach();
    // File choosers never open a native dialog on their own: while shown, the person picks through the app's dialog.
    void this.debugger.internal("Page.enable").then(() => this.debugger.internal("Page.setInterceptFileChooserDialog", { enabled: true })).catch(() => undefined);
    this.debugger.on("Page.fileChooserOpened", (p) => {
      if (this.place === "shown" && typeof p.backendNodeId === "number") this.env.fileChooser(this, { backendNodeId: p.backendNodeId, mode: String(p.mode ?? "selectSingle") });
    });
    this.debugger.on("Input.dragIntercepted", (p) => this.env.dragIntercepted(this, p.data));
  }

  toView(): TabView {
    const c = this.contents;
    const destroyed = c.isDestroyed();
    return {
      id: this.id,
      computer: this.env.computer,
      owner: this.owner,
      partition: this.partition,
      url: destroyed || this.env.panel !== undefined ? "about:blank" : c.getURL() || "about:blank",
      title: this.env.panel?.title ?? (destroyed ? "" : c.getTitle()),
      place: this.place,
      viewport: { ...this.laid },
      loading: destroyed ? false : c.isLoading(),
      heldByUser: false,
      // lane HS: the view it is shown in, so a report never takes it away (the window half of the browser follows it).
      ...(this.place === "shown" && this.view !== undefined ? { view: this.view } : {}),
      ...(!destroyed && this.icon !== undefined ? { icon: this.icon } : {}),
      ...(!destroyed && this.failed !== undefined ? { failed: this.failed } : {}),
    };
  }

  /** The page declared its icons: the first is fetched once, through this tab's own session (`site-icon.ts`). The same
   *  URL again asks nothing; a failure leaves the tab without one until the page's next declaration or document. */
  private loadIcon(urls: readonly string[]): void {
    const url = firstIcon(urls);
    if (url === undefined || url === this.iconAsked || this.contents.isDestroyed()) return;
    this.iconAsked = url;
    const round = ++this.iconRound;
    const session = this.contents.session;
    void siteIconData(url, (u, init) => session.fetch(u, init)).then(
      (icon) => {
        if (round !== this.iconRound || this.contents.isDestroyed() || icon === this.icon) return;
        this.icon = icon;
        this.changed();
      },
      () => undefined,
    );
  }

  private forgetIcon(): void {
    this.iconRound++;
    this.iconAsked = undefined;
    this.icon = undefined;
  }

  changed(): void {
    if (!this.contents.isDestroyed()) this.env.report({ kind: "changed", tab: this.toView() });
  }

  async navigate(url: string): Promise<void> {
    if (this.env.panel !== undefined) throw new Error("a panel shows no page");
    if (!isBrowserUrlAllowed(url)) throw new Error(`the browser doesn't open ${url}`);
    // Not awaited to the load's end: a slow page shouldn't hold the call (the bot waits for what it needs).
    this.sent++;
    const over = this.loads.asked(url);
    this.contents.loadURL(url).then(over, over);
    this.changed();
  }

  async cdp(method: string, params?: Record<string, unknown>): Promise<unknown> {
    if (this.env.panel !== undefined) throw new Error("a panel has no developer tools");
    const result = await this.debugger.call(method, params);
    if (PRESENTING_RESETS[method] !== undefined) {
      this.presented.add(method);
      this.presentedIn = this.view;
      if (method === "Emulation.setEmitTouchEventsForMouse") this.touchFromMouse = params?.enabled === true;
    }
    return result;
  }

  /** After a place change: the device preview is the view's that set it, and is undone when the tab leaves that view
   *  (hidden, resting, drawing for its bot, or shown in another view). */
  protected leftPresentingView(): void {
    if (this.presented.size === 0 || (this.place === "shown" && this.view === this.presentedIn)) return;
    const undo = [...this.presented];
    this.presented.clear();
    this.presentedIn = undefined;
    this.touchFromMouse = false;
    if (this.contents.isDestroyed()) return;
    for (const method of undo) void this.debugger.internal(method, { ...PRESENTING_RESETS[method] }).catch(() => undefined);
  }

  /** The debugger let go or the renderer is gone: what was set through DevTools is gone too. */
  protected forgetPin(): void {}

  abstract setPlace(place: TabPlace, viewport: Viewport, target?: { window: BaseWindow; bounds: Rectangle }): void;
  protected abstract picture(): Promise<{ image: NativeImage; contentAgeMs: number } | undefined>;
  protected abstract destroy(): void;

  async screenshot(format: ScreenshotFormat, quality?: number): Promise<Screenshot> {
    const takenAt = Date.now();
    if (format === "webp") {
      // Electron's images encode PNG and JPEG only: the page's compositor does WebP.
      const r = (await this.debugger.internal("Page.captureScreenshot", { format: "webp", ...(quality !== undefined ? { quality } : {}) })) as { data: string };
      return { format, data: r.data, ...this.laid, takenAt };
    }
    const pic = await this.picture();
    if (pic === undefined || pic.image.isEmpty()) {
      this.env.report({ kind: "stalled", id: this.id, sinceMs: STALL_MS });
      throw new Error("the tab stopped drawing, so there's no fresh picture of it");
    }
    const { width, height } = pic.image.getSize();
    const data = format === "jpeg" ? pic.image.toJPEG(quality ?? 80) : pic.image.toPNG();
    return { format, data: data.toString("base64"), width, height, takenAt, contentAgeMs: pic.contentAgeMs };
  }

  close(): void {
    if (this.contents.isDestroyed()) return;
    this.debugger.detach();
    this.destroy();
    this.env.report({ kind: "closed", id: this.id, by: this.closedBy ?? "user" });
  }

  get closed(): boolean {
    return this.contents.isDestroyed();
  }
}

/** Design B: never shown, drawing offscreen. */
export class OffscreenTab extends BrowserTab {
  readonly window: BrowserWindow;
  /** Frames at the tab's current size only: one painted before a resize is never a picture of the page now. */
  readonly frames = new FrameStore();
  /** A frame at the current size has come since the tab was made or resized. */
  private drawn = false;
  private streamFps = 0;

  private constructor(id: string, owner: TabOwner, window: BrowserWindow, env: TabEnv, partition: string) {
    super(id, owner, "offscreen", window.webContents, env, partition);
    this.window = window;
  }

  static create(id: string, owner: TabOwner, env: TabEnv, partition = partitionFor(owner)): OffscreenTab {
    const window = new BrowserWindow({
      show: false,
      width: AGENT_VIEWPORT.width,
      height: AGENT_VIEWPORT.height,
      useContentSize: true,
      title: "MOSS Code",
      skipTaskbar: true,
      webPreferences: tabWebPreferences(partition, true),
    });
    return OffscreenTab.adopt(id, owner, window, env, partition);
  }

  /** A window Electron already made (a page's cross-site popup, made offscreen by the open handler). */
  static adopt(id: string, owner: TabOwner, window: BrowserWindow, env: TabEnv, partition = partitionFor(owner)): OffscreenTab {
    // macOS lists every window in the Window and Dock menus unless told not to, shown or not (S7 check2).
    if (process.platform === "darwin") window.excludedFromShownWindowsMenu = true;
    // Windows fits a new window to the screen's work area: the page's size is set after it is made (S7 §7.1).
    sizeContent(window, AGENT_VIEWPORT.width, AGENT_VIEWPORT.height);
    const tab = new OffscreenTab(id, owner, window, env, partition);
    tab.contents.setFrameRate(BOT_FPS);
    tab.contents.on("paint", (_e, dirty, image) => {
      const fitted = tab.fit(image);
      if (fitted !== undefined) {
        tab.drawn = true;
        tab.frames.put(fitted, Date.now());
      }
      // Everything downstream sees the picture at the viewport's size, whatever scale the display is at.
      if (fitted !== undefined && fitted !== image) {
        const k = fitted.getSize().width / Math.max(1, image.getSize().width);
        env.paint(tab, { x: Math.floor(dirty.x * k), y: Math.floor(dirty.y * k), width: Math.ceil(dirty.width * k), height: Math.ceil(dirty.height * k) }, fitted);
      } else env.paint(tab, dirty, image);
    });
    tab.wire();
    return tab;
  }

  setPlace(place: TabPlace, viewport: Viewport): void {
    if (viewport.width * viewport.height > MAX_VIEWPORT_PIXELS || !(viewport.width > 0) || !(viewport.height > 0)) throw new Error(`a viewport is at most ${MAX_VIEWPORT_PIXELS} pixels, 7680x4320`);
    this.place = place;
    this.viewport = { ...viewport };
    const [w, h] = this.window.getContentSize();
    if (w !== viewport.width || h !== viewport.height) {
      this.unpinPageSize();
      sizeContent(this.window, viewport.width, viewport.height);
      this.frames.clear();
      this.drawn = false;
    }
    this.applyRate();
    this.leftPresentingView();
    if (place !== "resting") this.contents.invalidate();
    this.changed();
  }

  /** While the tab streams to another device (`stream.ts`) it paints at least this fast, even resting; 0 when no
   *  stream runs, and the tab is back at its place's own rate. */
  setStreamRate(fps: number): void {
    this.streamFps = fps;
    this.applyRate();
    if (fps > 0 && !this.contents.isDestroyed()) this.contents.invalidate();
  }

  /** The place's rate (resting: none; a bot's: 10 fps; watched: 60), raised to a stream's while one runs. */
  private applyRate(): void {
    if (this.contents.isDestroyed()) return;
    const own = this.place === "resting" ? 0 : this.place === "shown" ? WATCHED_FPS : BOT_FPS;
    const fps = Math.max(own, this.streamFps);
    if (fps === 0) {
      this.contents.stopPainting();
      return;
    }
    if (!this.contents.isPainting()) this.contents.startPainting();
    this.contents.setFrameRate(fps);
  }

  protected async picture(): Promise<{ image: NativeImage; contentAgeMs: number } | undefined> {
    const painting = this.contents.isPainting();
    const newest = this.frames.get();
    const now = Date.now();
    // A still page sends no frames, so an old frame can still be the page as it is; ask for a fresh one to be sure.
    if (painting) {
      if (newest !== undefined && now - newest.at < FRESH_MS) return { image: newest.image, contentAgeMs: now - newest.at };
      // Asked again every second, with the compositor's copy tried between (a repaint request can be lost while a
      // loaded machine catches up), until the tab has had its time.
      const deadline = now + (this.drawn ? STALL_MS : FIRST_FRAME_MS);
      while (Date.now() < deadline && !this.contents.isDestroyed()) {
        const next = this.frames.next(Math.min(REPAINT_EVERY_MS, Math.max(1, deadline - Date.now())));
        this.contents.invalidate();
        const frame = await next;
        if (frame !== undefined) return { image: frame.image, contentAgeMs: Date.now() - frame.at };
        const copy = await withTimeout(this.contents.capturePage(), REPAINT_EVERY_MS).catch(() => undefined);
        const fittedCopy = copy === undefined ? undefined : this.fit(copy);
        if (fittedCopy !== undefined) return { image: fittedCopy, contentAgeMs: 0 };
      }
      return undefined;
    }
    // Painting stopped (a resting tab), or no frame came: the compositor's own copy (about one frame's wait).
    try {
      const image = await withTimeout(this.contents.capturePage(), STALL_MS);
      // Linux can hand back the compositor's last frame from before a resize: that one isn't the page now.
      const fitted = this.fit(image);
      if (fitted !== undefined) return { image: fitted, contentAgeMs: 0 };
    } catch {
      // Below.
    }
    if (painting) return undefined;
    // Linux gives no copy while painting is stopped (M1's CI; Windows does): wake the tab for one frame.
    const next = this.frames.next(this.drawn ? STALL_MS : FIRST_FRAME_MS);
    this.contents.startPainting();
    this.contents.invalidate();
    const frame = await next;
    if (!this.contents.isDestroyed()) this.applyRate(); // resting again (unless a stream started meanwhile)
    return frame !== undefined ? { image: frame.image, contentAgeMs: Date.now() - frame.at } : undefined;
  }

  /** The image of the tab at its current size, or undefined if it is of another one (a frame from before a resize). On a
   *  display at another scale (Windows at 150 %, 200 %) the compositor hands back device pixels: that picture, scaled
   *  down to the viewport, is the tab's picture all the same (lane L-M3, §3). */
  fit(image: NativeImage): NativeImage | undefined {
    if (image.isEmpty()) return undefined;
    const { width, height } = image.getSize();
    const { width: w, height: h } = this.viewport;
    if (width === w && height === h) {
      // As asked: nothing needs pinning, and a pin left from another size would only be in the way.
      if (this.pinned !== undefined && this.pinned !== `${w}x${h}`) this.unpinPageSize();
      return image;
    }
    // The scale is read off the picture itself (the display's own scale may be forced by a flag and not reported):
    // the same shape as the viewport, at a whole 1.x to 5x (Windows scales to 500 %), within a pixel or two of rounding, is the same picture.
    // The cap on a viewport's pixels does not bound this source picture: at 5x it is 25 times the viewport's pixels,
    // and Chromium's own texture limits are what stop it (a window past them never draws, and is refused here).
    const r = width / w;
    if (r > 1 && r <= 5 && Math.abs(height - h * r) <= Math.max(2, h * r * 0.01)) {
      this.pinPageSize();
      return image.resize({ width: w, height: h, quality: "best" });
    }
    return undefined;
  }

  /** The size the page is pinned to now (`"WxH"`), or undefined when it is not. */
  private pinned: string | undefined;
  /** At a display scale the system rounds the window to a pixel or two over (Windows at 150 %: 1282x801 for 1280x800),
   *  and the page would lay out at that: the page's own size is pinned to the viewport's through DevTools. Set again
   *  whenever the viewport changes, cleared when the picture fits as it is, and forgotten when the debugger detaches or
   *  the renderer is gone (a new page has none). */
  private pinPageSize(): void {
    const { width, height } = this.viewport;
    const key = `${width}x${height}`;
    if (this.pinned === key || this.contents.isDestroyed()) return;
    this.pinned = key;
    void this.debugger.internal("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: false }).catch(() => {
      if (this.pinned === key) this.pinned = undefined;
    });
  }

  private unpinPageSize(): void {
    if (this.pinned === undefined) return;
    this.pinned = undefined;
    if (!this.contents.isDestroyed()) void this.debugger.internal("Emulation.clearDeviceMetricsOverride").catch(() => undefined);
  }

  protected override forgetPin(): void {
    this.pinned = undefined;
  }

  protected destroy(): void {
    this.window.destroy();
  }
}

/** The hybrid: a real view in the hidden host window, moved into the app's window to be shown. */
export class HostTab extends BrowserTab {
  readonly webView: WebContentsView;
  private parent: BaseWindow;
  /** The window the view stands in now: its `parent`, or the host's for a picture while the parent is hidden (`picture`). */
  private standsIn: BaseWindow;
  /** The panel's text size: this view has no zoom of its own, so its page is laid out at the window's points. */
  private scale = 1;

  private constructor(id: string, owner: TabOwner, webView: WebContentsView, private readonly host: BaseWindow, env: TabEnv) {
    super(id, owner, "host", webView.webContents, env);
    this.webView = webView;
    this.parent = this.standsIn = host;
  }

  static create(id: string, owner: TabOwner, host: BaseWindow, env: TabEnv): HostTab {
    const webView = new WebContentsView({ webPreferences: tabWebPreferences(partitionFor(owner), false) });
    host.contentView.addChildView(webView);
    webView.setBounds({ x: 0, y: 0, width: AGENT_VIEWPORT.width, height: AGENT_VIEWPORT.height });
    const tab = new HostTab(id, owner, webView, host, env);
    tab.wire();
    return tab;
  }

  setPlace(place: TabPlace, viewport: Viewport, target?: { window: BaseWindow; bounds: Rectangle } & Scaled): void {
    this.place = place;
    this.viewport = { ...viewport };
    const next = place === "shown" && target !== undefined ? target.window : this.host;
    this.parent = next;
    this.standIn(next);
    // (The panel's pixels are the window's points only at the text size Default.)
    const at = place === "shown" ? target : undefined;
    // (Out of sight while its panel is hidden it keeps the size it had there.)
    if (at !== undefined || place !== "shown") this.scale = at?.scale ?? 1;
    this.webView.setBounds({ x: Math.round(at?.bounds.x ?? 0), y: Math.round(at?.bounds.y ?? 0), ...this.laid });
    this.leftPresentingView();
    this.changed();
  }

  protected override get laid(): Viewport {
    return { width: Math.round(this.viewport.width * this.scale), height: Math.round(this.viewport.height * this.scale) };
  }

  /** Moving a view between windows keeps its page: no reload (S7 §1). */
  private standIn(window: BaseWindow, under?: number): void {
    if (window === this.standsIn) return;
    if (!this.standsIn.isDestroyed()) this.standsIn.contentView.removeChildView(this.webView);
    if (under === undefined) window.contentView.addChildView(this.webView); else window.contentView.addChildView(this.webView, under);
    this.standsIn = window;
  }

  protected async picture(): Promise<{ image: NativeImage; contentAgeMs: number } | undefined> {
    // A view in a hidden window doesn't draw at all. One in the host's does, as every tab that isn't shown: it stands there for the picture.
    const { parent } = this;
    if (parent === this.host || (parent.isVisible() && !parent.isMinimized())) return this.pageDraws();
    const bounds = this.webView.getBounds(), at = parent.contentView.children.indexOf(this.webView);
    this.standIn(this.host);
    this.webView.setBounds({ ...bounds, x: 0, y: 0 });
    try {
      return await this.pageDraws();
    } finally {
      // (Placed anew meanwhile: it stands where that put it.)
      if (this.parent === parent && this.standsIn === this.host && !parent.isDestroyed() && !this.contents.isDestroyed()) {
        this.standIn(parent, at < 0 ? undefined : at);
        this.webView.setBounds(bounds);
      }
    }
  }

  private async pageDraws(): Promise<{ image: NativeImage; contentAgeMs: number } | undefined> {
    // Asked of the page itself, which draws a frame for it. The system's own copy of the view (`capturePage`) is of what stands on its surface, and
    // a view that has just moved or changed its size has nothing there until its page next draws: a still page may not for long.
    try {
      const { data } = (await withTimeout(this.debugger.internal("Page.captureScreenshot", { format: "png" }), STALL_MS)) as { data: string };
      const image = nativeImage.createFromBuffer(Buffer.from(data, "base64"));
      if (image.isEmpty()) return undefined;
      // In the view's own points, whatever scale its display is at.
      const { width, height } = this.webView.getBounds(), size = image.getSize();
      return { image: size.width === width && size.height === height ? image : image.resize({ width, height, quality: "best" }), contentAgeMs: 0 };
    } catch {
      return undefined;
    }
  }

  protected destroy(): void {
    this.standsIn.contentView.removeChildView(this.webView);
    this.contents.close();
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timed out")), ms);
    p.then((v) => { clearTimeout(timer); resolve(v); }, (e: unknown) => { clearTimeout(timer); reject(e); });
  });
}

/** Sets a window's content size and corrects what the system rounds it to (Windows at a scale that isn't a whole number
 *  hands back a pixel or two more), so the page's own size is exactly the viewport's. What is measured is the content
 *  view's own bounds, which is the page's, not `getContentSize`, which rounds the same way the window did. */
function sizeContent(window: BrowserWindow, width: number, height: number): void {
  window.setContentSize(width, height);
  for (let i = 0; i < 4; i++) {
    const { width: w, height: h } = window.contentView.getBounds();
    if ((w === width && h === height) || w <= 0 || h <= 0) return;
    const [cw = width, ch = height] = window.getContentSize();
    window.setContentSize(cw - (w - width), ch - (h - height));
  }
}
