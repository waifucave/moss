// The window's core root (`moss-core://app/`, spec §5.5): core code, no plugin's. It mounts the entry that fills
// `app.root` (a surface window: its one `app.surface` entry) as a frame from that plugin's own layer, and owns what
// the core draws around it: the safe-mode banner (§5.8), the note when nothing fills the window, and the placeholder
// with a reload when the shell's layer stops (S9: detected by the main process's census).
import { startConnection } from "@waifucave/moss-plugin-sdk/start";
import { unmountCreator, showKey, showPlugins, showWelcome, stepAside } from "./pages";
import { faceAccentPaint } from "@waifucave/moss-plugin-sdk/ui/faces";
import { readShard, shardBot } from "@waifucave/moss-plugin-sdk/ui/shards";
import { mountNotices } from "./notices";
import { giveKeyboard } from "./keyboard";
import { EMPTY_STRINGS, setWindowStrings, translate, type LayerBridge, type LayerMessage, type MountInfo, type SpotView, type StringTable } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { markThinBars } from "@waifucave/moss-plugin-sdk/scroll-bars";

interface RootBridge {
  frameMetrics(m: { top: number; start: number; end: number }): void;
  command(name: string): void;
  call(name: string, params?: unknown): Promise<unknown>;
}

declare global {
  interface Window {
    mossRoot?: RootBridge;
  }
  interface Navigator {
    windowControlsOverlay?: EventTarget & { visible: boolean; getTitlebarAreaRect(): DOMRect };
  }
}

// MOSS's thin scroll bars where the OS draws classic ones (Linux, Windows): the core's own pages and the Notices list scroll here.
markThinBars(document.documentElement, navigator.platform);
const bridge = window.mossLayer as LayerBridge;
const root = window.mossRoot as RootBridge;
const stage = document.getElementById("moss-stage")!;
const banner = document.getElementById("moss-banner")!;
const pageHost = document.getElementById("moss-page")!;
const noticesHost = document.getElementById("moss-notices")!;
/** The engine's notices (notices.ts), in the main window only; none in a surface's root. */
let notices: ReturnType<typeof mountNotices> | undefined;
// Default to in-flow, including reloads. A newer placement event wins over the initial read.
let placementReceived = false;

function cssName(token: string): string {
  return `--moss-${token.replace(/-/g, "_").replace(/\./g, "-")}`;
}

/** What is new wears the person's own colour, as every small mark in this window does: their shard's (the shell's person-colour.ts). */
async function personColour(): Promise<void> {
  const kept = await root.call("welcome.shard").catch(() => undefined);
  const paint = faceAccentPaint(shardBot(readShard(kept)).seam);
  if (paint !== undefined) document.documentElement.style.setProperty("--moss-notices-new", `light-dark(${paint.rimLight}, ${paint.rimDark})`);
}

function applyTokens(tokens: Readonly<Record<string, string | number>>): void {
  for (const [name, value] of Object.entries(tokens)) document.documentElement.style.setProperty(cssName(name), String(value));
}

let dawn: ReturnType<typeof startConnection> | undefined;
let localName: string | undefined;
let afterConnection: string | undefined;
function connecting() {
  // A render window is a picture of the window as it is, never of its opening.
  if (new URLSearchParams(location.search).has("render")) return;
  if (!dawn && !stage.querySelector("iframe")) {
    const host = document.getElementById("moss-start") ?? document.body.appendChild(document.createElement("div"));
    dawn = startConnection(host, "MOSS Code", {
      environment: () => localName,
      retry() { root.command("retry-engine"); },
      settings(devices) {
        afterConnection = devices ? "day-devices" : "day-settings";
        const detail = host.querySelector("p");
        if (detail) detail.textContent = t(devices ? "root.devices-next" : "root.settings-next");
      },
    });
  }
}
/** The shell has drawn: the start page goes, and the shell is what is under it. */
function arrive(): void {
  dawn?.stop(true);
  dawn = undefined;
}
function note(lines: string[], action?: { label: string; run: () => void }): void {
  dawn?.stop();
  dawn = undefined;
  stage.replaceChildren();
  const box = document.createElement("div");
  box.className = "moss-core-note";
  box.setAttribute("role", "status");
  for (const line of lines) {
    const p = document.createElement("p");
    p.textContent = line;
    box.append(p);
  }
  if (action !== undefined) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = action.label;
    b.addEventListener("click", action.run);
    box.append(b);
  }
  stage.append(box);
}

/** While a card waits, nothing of this document may stand over the shell's frame: the browser then calls every card button inside it covered. MOSS's
 *  own shell draws the bell meanwhile, at the same place inside that frame, so nothing moves; with another shell it goes under the stage. */
function placeBell(floating: boolean): void {
  noticesHost.toggleAttribute("data-floating", floating);
  const inShell = !floating && stage.querySelector('iframe[data-moss-layer="moss"]') !== null;
  noticesHost.toggleAttribute("data-in-shell", inShell);
  // Its list doesn't come back by itself with it.
  if (inShell) notices?.close();
}

/** What the app says of its release (the main process's `ReleaseNotice`, release.ts): the words, and "Switch now" while a newer app waits. */
interface ReleaseNoticeView { kind: string; phase?: string; needs?: string; incoming?: string; turns?: number; agents?: number; command?: string; way?: string; from?: string; folder?: string; why?: string }
function releaseWords(n: ReleaseNoticeView): { text: string; action?: { label: string; run: () => void } } {
  const p = { needs: n.needs ?? "", incoming: n.incoming ?? "", turns: n.turns ?? 0, agents: n.agents ?? 0, command: n.command ?? "", from: n.from ?? "", folder: n.folder ?? "", why: n.why ?? "" };
  if (n.kind === "cannot" && n.way === "back") {
    const text = t("release.cannot-back", p);
    return { text: n.command === undefined ? text : t("release.back-command", { text, command: n.command }), action: { label: t("release.install"), run: () => void root.call("release.install") } };
  }
  if (n.kind === "cannot" && n.way !== undefined) return { text: t(`release.cannot-${n.way}`, p) };
  if (n.kind === "cannot" && n.command !== undefined) return { text: t("release.cannot-reset", p) };
  if (n.kind === "updating") return { text: t(`release.${n.phase ?? "checking"}`, p) };
  if (n.kind === "waiting") {
    return { text: t(p.turns + p.agents > 0 ? "release.waiting-for" : "release.waiting", p), action: { label: t("release.switch-now"), run: () => void root.call("release.switchNow") } };
  }
  if (n.kind === "engine-down") return { text: t("release.engine-down", p), action: { label: t("release.retry"), run: () => void root.call("release.retry") } };
  return { text: t(`release.${n.kind}`, p) };
}
const releaseBanner = document.getElementById("moss-release")!;
/** The release notice as a banner over a shell that is showing (the older app that is already open, updating itself). */
async function drawRelease(): Promise<void> {
  const state = await root.call("registry.state").catch(() => undefined) as { release?: ReleaseNoticeView; away?: boolean; down?: boolean } | undefined;
  releaseBanner.replaceChildren();
  // With no shell mounted the stage's note says it (renderOrNote); the banner is for a shell that is showing.
  if (state?.release === undefined && state?.away === true && shown !== undefined && info.context.surface === undefined) {
    // The engine went while the window was at work: the window can't know what happened since.
    releaseBanner.hidden = false;
    releaseBanner.append(t(state.down === true ? "root.down" : "root.away"));
    return;
  }
  if (state?.release === undefined || shown === undefined) { releaseBanner.hidden = true; return; }
  const w = releaseWords(state.release);
  releaseBanner.hidden = false;
  releaseBanner.append(w.text);
  if (w.action !== undefined) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = w.action.label;
    b.addEventListener("click", w.action.run);
    releaseBanner.append(b);
  }
}

let info: MountInfo;
let shown: { mount: string; url: string } | undefined;
let stopped: string | undefined;
let strings: StringTable = EMPTY_STRINGS;
/** The core's own text, in the app's language (`moss.core.…`, core-strings.ts). */
const t = (key: string, params?: Record<string, string | number>) => translate(strings, `moss.core.${key}`, params);

function frameFor(item: { mount: string; url: string; ref: string; name?: string; layer: string; isolated?: true; autoplay?: true; microphone?: true }): HTMLIFrameElement {
  const frame = document.createElement("iframe");
  frame.src = item.url;
  // Its name, for a screen reader only: a `title` would come up as a tooltip wherever the pointer rests in the window.
  frame.setAttribute("aria-label", item.name ?? "MOSS Code");
  frame.dataset.mossEntry = item.ref;
  frame.dataset.mossLayer = item.layer;
  frame.dataset.mossMount = item.mount;
  // Only a plugin whose manifest asks (`client.isolated`) gets a cross-origin isolated frame. A plugin's page is placed inside
  // the `moss` layer's frames (the shell, the main spot), and a frame is isolated only when every frame above it passes the
  // permission down: so the `moss` layer's frames carry it too (the delegation only; they isolate no plugin).
  // A frame may open the microphone when a plugin of its own layer holds `microphone` (the runtime's `microphone` flag; main's
  // permission handler answers by the same layer).
  const allow = [
    item.isolated === true || item.layer === "moss" ? "cross-origin-isolated" : "",
    item.microphone === true ? "microphone" : "",
    item.autoplay === true ? "autoplay" : "",
  ];
  frame.setAttribute("allow", allow.filter((a) => a !== "").join("; "));
  frame.referrerPolicy = "no-referrer";
  return frame;
}

/** A reload's new document, waiting to take the old one's place: called when it has drawn all it shows (`child-drawn`), or didn't in time (`late`). */
const rendered = new Map<string, (late: boolean) => void>();

/** The same mount's document loaded again (a layer installed after it was served, which it may now frame): the new
 *  frame loads unseen and inert over the one showing (no input, no focus, nothing of it seen: a card it draws shows
 *  only once it is the page), and takes its place once nothing in it waits any more for what it shows (`child-drawn`: its
 *  sidebar, its page, its message box), so the window never shows an empty stage, a part filling in or a first page that isn't the
 *  user's (the parts keep their place with `useKept`). The old one is inert meanwhile, but for a field being typed in: main let it go already. A new one that
 *  takes too long takes the place anyway (main holds that limit and logs it), but never before it has loaded (a document that
 *  hasn't is the blank one). */
function reloadIn(item: { mount: string; url: string; ref: string; name?: string; layer: string; isolated?: true; autoplay?: true; microphone?: true }): void {
  const frames = Array.from(stage.querySelectorAll("iframe")).filter((f) => f.dataset.mossMount === item.mount);
  // A load still pending from an earlier reload is for a token main has spent: it goes, and the frame showing stays.
  for (const f of frames) if (f.dataset.mossPending !== undefined) f.remove();
  const old = frames.filter((f) => f.isConnected);
  if (old.length === 0) return mount(item);
  // The one the person types in keeps the keyboard: it makes itself inert but for that field (the SDK's hand-over.ts).
  for (const f of old) f.inert = f !== document.activeElement;
  // The old document takes no press meanwhile (it is let go in main): the pointer says it is not ready, over the window as a whole
  // (nothing is faded or covered, so a sealed card frame inside it is drawn as it was).
  stage.style.cursor = "progress";
  const frame = frameFor(item);
  // Seen through, not hidden: the browser draws nothing in the frames of a hidden one, and a plugin's frame made in there stayed undrawn, and heard
  // no animation frame, after the change (macOS: the conversation of a plugin showed no new message). Nothing see-through counts as visible to a sealed button.
  // Not quite nothing: at 0 the compositor skips it, and the first picture after the change was an older one of it (macOS: the message box out of its place).
  frame.style.opacity = "0.001";
  frame.inert = true;
  frame.dataset.mossPending = "";
  let swapped = false;
  let loaded = false;
  let overdue = false;
  const drawn = (late: boolean) => {
    if (swapped || !frame.isConnected) return;
    if (late && !loaded) { overdue = true; return; }
    swapped = true;
    if (rendered.get(item.mount) === drawn) rendered.delete(item.mount);
    // Somebody in one of the core's cards stays there. Otherwise the new one takes the keyboard first, with the words of a field being typed in, while the old
    // one still stands (the SDK's hand-over.ts): keys sent to a frame that has no field to give them to would be lost.
    if (!old.some((f) => f === document.activeElement) && document.activeElement !== document.body) {
      change();
      return frame.contentWindow?.postMessage("moss:here", "*");
    }
    giveKeyboard(frame, change);
  };
  const change = () => {
    frame.style.opacity = "";
    frame.style.pointerEvents = "";
    frame.inert = false;
    delete frame.dataset.mossPending;
    if (stage.querySelector("iframe[data-moss-pending]") === null) stage.style.cursor = "";
    for (const f of old) f.remove();
  };
  rendered.set(item.mount, drawn);
  frame.addEventListener("load", () => {
    loaded = true;
    if (overdue) drawn(true);
  }, { once: true });
  stage.append(frame);
  shown = { mount: item.mount, url: item.url };
}

function mount(item: { mount: string; url: string; ref: string; name?: string; layer: string; isolated?: true; autoplay?: true; microphone?: true }): void {
  if (shown?.mount === item.mount && shown.url === item.url && stage.querySelector("iframe") !== null) return;
  const frame = frameFor(item);
  if (afterConnection) frame.addEventListener("load", () => {
    if (afterConnection && frame.isConnected) { root.command(afterConnection); afterConnection = undefined; }
  }, { once: true });
  stage.replaceChildren(frame);
  placeBell(noticesHost.hasAttribute("data-floating"));
  // The start page stays over the empty frame until its first size report (onMessage), or five seconds, as a reload waits.
  if (dawn !== undefined) setTimeout(() => { if (frame.isConnected) arrive(); }, 5_000);
  shown = { mount: item.mount, url: item.url };
}

async function render(): Promise<void> {
  let view: SpotView;
  try {
    view = await bridge.resolve(info.mount, info.spot);
  } catch (err) {
    note([t("root.failed", { error: err instanceof Error ? err.message : String(err) })]);
    return;
  }
  const item = view.items.find((i) => i.kind === "frame");
  // Resolving a stopped child returns its spent address. Only Reload asks for a fresh one.
  if (stopped !== undefined && item?.mount === stopped) return;
  stopped = undefined;
  if (item === undefined || item.kind !== "frame") {
    shown = undefined;
    syncDrag();
    // Not yet: the daemon is still opening its registry (a cold start), and a nudge will draw the shell. The fallback is for
    // a daemon that answered with its registry open and nothing to fill the window.
    if (!info.context.safeMode && info.context.surface === undefined) {
      const state = await root.call("registry.state").catch(() => undefined);
      const release = (state as { release?: ReleaseNoticeView } | undefined)?.release;
      if (release !== undefined) {
        // Behind or ahead of the engine's release: that, and not "Starting MOSS…", is what the window is waiting for.
        const w = releaseWords(release);
        note([w.text], w.action);
        syncDrag();
        return;
      }
      if ((state as { ready?: unknown } | undefined)?.ready !== true) {
        // "Starting MOSS…" is never the end: after a long time with no daemon the root says so, and what to do (the
        // app keeps trying, and draws the shell as soon as a daemon answers).
        connecting();
        const engine = state as { down?: boolean; unverified?: boolean; environment?: string } | undefined;
        localName = engine?.environment;
        if (engine?.down) dawn?.fail(engine.unverified ? t("root.unverified") : undefined);
        syncDrag();
        return;
      }
    }
    note(info.context.safeMode ? [t("root.empty-safe")] : [t("root.empty")], info.context.safeMode ? undefined : { label: t("root.restart-safe"), run: () => root.command("restart-safe-mode") });
    syncDrag();
    return;
  }
  mount(item);
  syncDrag();
}

/** A window in which nothing can take the keyboard's focus never ends a Tab: Chromium's sequential focus walks this document and
 *  each frame in it, finds nothing, hands the focus to the window, and the window (macOS: WebContentsViewMac::TakeFocus) walks the
 *  page again at once, for ever, between the processes and drawing nothing (lane HC: the background host's island spun about 55% of
 *  a core in its main process and 35% in each of two renderers for 37 minutes; one Tab into such a window does it). The root's own
 *  stop, last in its order, ends every walk: in a surface window always (an overlay such as the island's strip often holds nothing
 *  to focus) and in any window while no plugin frame fills it (a note); a window the shell fills has its own stops, so it gains none.
 *  The stop is invisible and takes no pointer; the person's Tab lands on it once per round in a surface window. */
function syncFocusStop(): void {
  const stop = document.getElementById("moss-focus-stop");
  if (stop === null) return;
  const needed = info?.context.surface !== undefined || stage.querySelector("iframe") === null;
  stop.tabIndex = needed ? 0 : -1;
}

/** The core's own drawing (the note, a page) is in this main frame, which is where Chromium honors a drag region: a strip
 *  over the title area drags the window. With the shell's frame showing, the strip is off (the shell's own drag goes through
 *  the main process, which checks it), and so it is while a page has stepped aside for a card: nothing of this document is
 *  drawn over the shell's frame then (a strip over it makes the browser read a sealed button in it as not visible). With a page
 *  open over the frame the strip is on: the page covers the frame by design. The banner's buttons stay clickable (they sit
 *  above the strip). */
function syncDrag(): void {
  syncFocusStop();
  const drag = document.getElementById("moss-drag");
  if (drag === null) return;
  drag.hidden = info?.context.surface !== undefined || (stage.querySelector("iframe") !== null && (page === null || pageHost.dataset.aside !== undefined));
}

function onMessage(m: LayerMessage): void {
  if (m.type === "respot") { void render(); void drawRelease(); void notices?.retry(); if (notices !== undefined) void personColour(); }
  if (m.type === "rect-query") {
    // The menu broker asks where the frame is in the window.
    const el = Array.from(stage.querySelectorAll("iframe")).find((f) => f.dataset.mossMount === m.child);
    const b = el?.getBoundingClientRect();
    bridge.rectReply(m.id, b === undefined ? null : { x: b.x, y: b.y, width: b.width, height: b.height });
  }
  if (m.type === "tokens" && m.tokens[info.mount] !== undefined) applyTokens(m.tokens[info.mount]!);
  if (m.type === "strings") {
    strings = m.strings;
    setWindowStrings(strings);
    document.documentElement.lang = strings.lang;
    drawBanner();
    if (shown === undefined) void render();
    if (page !== null) void showPage(page);
  }
  if (m.type === "core-notices") { void personColour(); void notices?.refresh(); }
  if (m.type === "core-notices-placement") {
    placementReceived = true;
    placeBell(m.floating);
  }
  // A key's origin or a sign-in changed: the setup guide's rows read again (key sync).
  if (m.type === "core-keys") pageHost.dispatchEvent(new Event("moss-keys-changed"));
  if (m.type === "core-page") void showPage(m.page);
  // A card waits in this window: the page steps aside (kept, at its step) and is back once none waits.
  if (m.type === "core-page-aside") { stepAside(pageHost, m.aside); syncDrag(); }
  if (m.type === "child-size" && m.child === shown?.mount) arrive();
  // A reload's new document stands there: it takes the old one's place (the old one is let go in main, so this is the new one's).
  if (m.type === "child-drawn") rendered.get(m.child)?.(m.late === true);
  if (m.type === "child-reload" && m.child === shown?.mount) {
    const frame = stage.querySelector("iframe");
    // The new frame gets the flags main sends with the reload: its `allow` as main has it now, as a first load's item gives it.
    const again = { mount: m.child, url: m.url, ref: frame?.dataset.mossEntry ?? "", layer: frame?.dataset.mossLayer ?? "", ...(m.isolated === true ? { isolated: true as const } : {}), ...(m.autoplay === true ? { autoplay: true as const } : {}), ...(m.microphone === true ? { microphone: true as const } : {}) };
    if (m.gone !== true) return reloadIn(again);
    // Its page is gone (its process ended): what stands there is the browser's own sign for that, not something to keep until the new one has drawn.
    rendered.delete(m.child);
    stage.style.cursor = "";
    mount(again);
  }
  if (m.type === "child-gone" && m.child === shown?.mount) {
    const child = m.child;
    stopped = child;
    rendered.delete(child);
    stage.style.cursor = "";
    note([t("root.stopped")], {
      label: t("root.reload"),
      run: () => void bridge.reload(child).then((url) => {
        if (url === undefined || stopped !== child) return;
        stopped = undefined;
        shown = undefined;
        void render();
      }),
    });
    syncDrag();
  }
}

/** The title bar's area, where the OS draws the window's own controls over the page (Windows and Linux), for the
 *  frame's variables. macOS's traffic lights are a fixed inset, which the main process knows. */
function reportTitlebar(): void {
  const wco = navigator.windowControlsOverlay;
  if (wco === undefined || !wco.visible) return;
  const r = wco.getTitlebarAreaRect();
  const m = { top: r.height, start: r.x, end: Math.max(0, window.innerWidth - (r.x + r.width)) };
  const said = JSON.stringify(m);
  if (said === titlebarSaid) return;
  titlebarSaid = said;
  root.frameMetrics(m);
}
let titlebarSaid = "";

function drawBanner(): void {
  if (!info.context.safeMode || info.context.surface !== undefined) return;
  banner.hidden = false;
  banner.textContent = t("safe.banner");
  const manage = document.createElement("button");
  manage.type = "button";
  manage.textContent = t("safe.manage");
  manage.addEventListener("click", () => void showPage("plugins"));
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = t("safe.restart-normally");
  b.addEventListener("click", () => root.command("restart-normally"));
  banner.append(manage, b);
}

/** The core's own page over the window, if any: the welcome guide, the plugin manager (core code; pages.ts). */
let page: "welcome" | "plugins" | "key" | null = null;
/** One page drawn at a time, in the order asked (a second ask while one draws waits for it). */
let pageRun: Promise<void> = Promise.resolve();
function showPage(which: "welcome" | "plugins" | "key" | null): Promise<void> {
  pageRun = pageRun.then(() => drawPage(which)).catch(() => undefined);
  return pageRun;
}
async function drawPage(which: "welcome" | "plugins" | "key" | null): Promise<void> {
  page = which;
  if (which === null || info.context.surface !== undefined) {
    pageHost.hidden = true;
    unmountCreator(pageHost);
    pageHost.replaceChildren();
    syncDrag();
    // Nothing under the page yet: the start page is back until the shell comes.
    if (which === null && shown === undefined && info.context.surface === undefined) void render();
    return;
  }
  const close = () => void showPage(null);
  if (which === "welcome") await showWelcome(pageHost, t, root.call, close, undefined, true, () => root.command("join-computer"));
  else if (which === "key") await showKey(pageHost, t, root.call, close);
  else await showPlugins(pageHost, t, root.call, close);
  // A page of the core's own is something to see: the start page gives way to it, whether or not the shell has drawn.
  arrive();
  syncDrag();
}

async function start(): Promise<void> {
  if (document.getElementById("moss-start") !== null) connecting();
  info = await bridge.describe();
  strings = info.strings ?? EMPTY_STRINGS;
  setWindowStrings(strings);
  document.documentElement.lang = strings.lang;
  applyTokens(info.tokens);
  document.documentElement.dataset.material = info.context.material;
  if (typeof (info.props as { session?: unknown } | undefined)?.session === "string") document.documentElement.dataset.oneSession = "";
  drawBanner();
  bridge.onMessage(onMessage);
  // A page the main process wants shown before this document was ready (the welcome guide on a first start).
  if (info.context.surface === undefined) void root.call("page.current").then((r) => {
    if (!placementReceived && (r as { noticesFloating?: boolean } | undefined)?.noticesFloating === true) {
      placeBell(true);
    }
    const current = (r as { page?: unknown } | undefined)?.page;
    if ((current === "welcome" || current === "plugins" || current === "key") && page === null) void showPage(current);
  }, () => undefined);
  if (info.context.surface === undefined) {
    notices = mountNotices(noticesHost, t, root.call);
    // The floating bell stands in the shell's first row, which a banner over the stage moves down.
    const stageTop = () => document.documentElement.style.setProperty("--moss-stage-top", `${stage.getBoundingClientRect().top}px`);
    stageTop();
    if (typeof ResizeObserver === "function") new ResizeObserver(stageTop).observe(stage);
    void notices.refresh();
    void personColour();
  }
  reportTitlebar();
  navigator.windowControlsOverlay?.addEventListener("geometrychange", reportTitlebar);
  // The same area is another number of the page's own pixels when the text size changes, which moves the page's width, not the area.
  if (navigator.windowControlsOverlay !== undefined) window.addEventListener("resize", reportTitlebar);
  await render();
}

void start();
