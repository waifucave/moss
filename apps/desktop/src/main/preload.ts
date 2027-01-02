// The one preload, in every frame of every app window (sandboxed, in an isolated world). It exposes the layer bridge
// to the core's root (`moss-core://app/`) and to plugin layers (`moss-plugin://<layer>/`), and nothing to any
// other document: an `about:blank` or srcdoc frame a plugin makes, a sealed card. The main process binds every call
// to the frame it came from, so the bridge carries no authority of its own beyond the mount token in the URL.
import { contextBridge, ipcRenderer, webFrame, webUtils } from "electron";
import type { LayerBridge, LayerMessage } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { HELD_CHANNEL, tellHeld } from "./held-press";
import { cardPageScheme } from "./sealed-scheme";
import { TEXT_FACTOR, TEXT_FACTOR_NOW, TEXT_FACTOR_TAKEN } from "./text-size";
import { bridgeWords } from "./ui/bridge-words";

const where = location.protocol;
const isRoot = where === "moss-core:" && location.host === "app" && window.top === window;
const isLayer = where === "moss-plugin:";

// The text size (text-size.ts): the window's own document draws at its window's factor, and every frame in it with it. For this window alone
// (`webFrame`'s zoom is the window's, `webContents`'s is every window's with a page of the same address), asked again at each load, since a
// load takes it back. At Default nothing is set.
if (window.top === window && (isRoot || where === "moss-sealed:")) {
  const draw = (factor: unknown): void => { if (typeof factor === "number" && factor > 0) webFrame.setZoomFactor(factor); };
  const now: unknown = ipcRenderer.sendSync(TEXT_FACTOR_NOW);
  if (now !== 1) draw(now);
  ipcRenderer.on(TEXT_FACTOR, (_event, factor: unknown) => {
    draw(factor);
    ipcRenderer.send(TEXT_FACTOR_TAKEN);
  });
}

// Where a press landed (§5.5): in EVERY frame, sealed cards and a plugin's own about:blank or srcdoc frames too, a trusted
// pointerdown in this frame's own document is reported to the main process, which saw the press itself in the window and binds
// the report to the frame it came from. No payload, nothing on the bridge: a page's script can neither call it nor make the
// event trusted. Capture phase, on the window, so no page stops it first.
window.addEventListener("pointerdown", (event) => {
  if (!event.isTrusted) return;
  ipcRenderer.send("moss:press-seen");
}, { capture: true });
// How long it is held, for the window's shell.
tellHeld(window, (held) => ipcRenderer.send(HELD_CHANNEL, held));

// A held key binding's down and repeats (plugin-keys.ts `hold`): main doesn't handle them in `before-input-event` (Chromium
// would then drop the key's release), so in EVERY frame the key-down that main says is the held binding's is kept from the
// page here: capture phase on the window, before any page listener, so it never types or reaches a page's handler. Asked
// only for a chord with ctrl, meta or alt or a function key, and, after one was kept, for every key-down until main says
// no (a modifier let go first leaves the key repeating alone). A page's own made-up events are never asked about.
let heldHere = false;
const keepHeld = (event: KeyboardEvent): void => {
  if (!event.isTrusted || !(heldHere || event.ctrlKey || event.metaKey || event.altKey || /^F([1-9]|1[0-2])$/.test(event.key))) return;
  heldHere = ipcRenderer.sendSync("moss:held-key", { key: event.key, code: event.code }) === true;
  if (!heldHere) return;
  event.preventDefault();
  event.stopImmediatePropagation();
};
window.addEventListener("keydown", keepHeld, { capture: true });
window.addEventListener("keypress", keepHeld, { capture: true });

if (isRoot && location.pathname === "/menu.html") {
  document.addEventListener("DOMContentLoaded", () => {
    if (process.argv.includes("--moss-solid-panel")) document.documentElement.classList.add("solid-panel");
    if (process.platform === "linux") document.documentElement.style.opacity = "0";
  }, { once: true });
  if (process.platform === "linux") ipcRenderer.on("moss:panel-alpha", (_, alpha: number) => {
    document.documentElement.style.opacity = String(alpha);
  });
  const active = () => (navigator as { userActivation?: { isActive: boolean } }).userActivation?.isActive === true;
  const menu: import("../code-menu").CodeMenuBridge = {
    read: () => ipcRenderer.invoke("moss:code-menu", { action: "read" }),
    resize: (height, reduced) => { void ipcRenderer.invoke("moss:code-menu", { action: "resize", height, reduced }); },
    open: id => ipcRenderer.invoke("moss:code-menu", { action: "open", active: active(), id }),
    stop: id => ipcRenderer.invoke("moss:code-menu", { action: "stop", active: active(), id }),
  };
  contextBridge.exposeInMainWorld("codeMenu", menu);
} else if (isRoot && location.pathname === "/float.html") {
  // The floating picture's page (float/): its picture and its few signs, and nothing else of the app.
  const paused = (on: unknown): void => { document.documentElement?.toggleAttribute("data-moss-paused", on === true); document.dispatchEvent(new Event("moss:visibilitychange")); };
  ipcRenderer.on("moss:window-paused", (_event, on: unknown) => paused(on));
  const bridge: import("../float").FloatBridge = {
    ownCorner: process.platform !== "win32",
    say: (m) => ipcRenderer.send("moss:float", m),
    onMessage: (fn) => { ipcRenderer.on("moss:float", (_event, m) => fn(m)); },
    watch: (codecs) => ipcRenderer.invoke("moss:float-watch", codecs),
    write: (session, bytes) => ipcRenderer.invoke("moss:float-write", session, bytes),
    consumed: (session, bytes) => ipcRenderer.send("moss:float-consumed", session, bytes),
  };
  contextBridge.exposeInMainWorld("mossFloat", bridge);
} else if (isRoot || isLayer) {
  const mark = (attribute: "data-moss-paused" | "data-moss-resting") => (said: unknown): void => {
    const on = said === true;
    const set = (): void => {
      const prev = document.documentElement.hasAttribute(attribute);
      document.documentElement.toggleAttribute(attribute, on);
      if (prev !== on) document.dispatchEvent(new Event("moss:visibilitychange"));
    };
    if (document.documentElement !== null) set(); else document.addEventListener("DOMContentLoaded", set, { once: true });
  };
  const markPaused = mark("data-moss-paused"), markResting = mark("data-moss-resting");
  markPaused(ipcRenderer.sendSync("moss:window-paused-now"));
  ipcRenderer.on("moss:window-paused", (_event, paused: unknown) => markPaused(paused));
  ipcRenderer.on("moss:window-resting", (_event, resting: unknown) => markResting(resting));
  const activated = (): boolean => (navigator as { userActivation?: { isActive: boolean } }).userActivation?.isActive === true;
  const token = isLayer ? new URLSearchParams(location.search).get("mount") ?? undefined : undefined;
  const listeners = new Set<(m: LayerMessage) => void>();
  ipcRenderer.on("moss:message", (_event, message: LayerMessage) => {
    for (const l of listeners) {
      try {
        l(message);
      } catch (err) {
        console.error(err);
      }
    }
  });
  /** A call to the main process: one that fails says why, without the bridge's own words before it (`bridgeWords`). */
  const ask = async (channel: string, args?: unknown, more?: unknown): Promise<any> => {
    try { return await (more === undefined ? ipcRenderer.invoke(channel, args) : ipcRenderer.invoke(channel, args, more)); } catch (err) { throw new Error(bridgeWords(err instanceof Error ? err.message : String(err))); }
  };
  const bridge: LayerBridge = {
    token,
    describe: () => ask("moss:describe", { token }),
    resolve: (mount, spot, key, hints) => ask("moss:resolve", { mount, spot, key, hints }),
    entries: (mount, spot, key, bot, session) => ask("moss:entries", { mount, spot, key, ...(bot !== undefined ? { bot } : {}), ...(session !== undefined ? { session } : {}) }),
    setProps: (child, props) => ipcRenderer.send("moss:props", { child, props }),
    callback: (id, args) => ipcRenderer.send("moss:callback", { id, args }),
    reportSize: (height) => ipcRenderer.send("moss:size", { height }),
    reportDrawn: () => ipcRenderer.send("moss:drawn", {}),
    holdAwake: (held, opts) => ipcRenderer.send("moss:hold", { held, ...(opts?.survivesQuit === true ? { survivesQuit: true } : opts?.kept === true || opts?.kept === "older" ? { kept: opts.kept } : {}) }),
    typing: (on) => ipcRenderer.send("moss:typing", { on }),
    release: (mounts) => ipcRenderer.send("moss:release", { mounts: [...mounts] }),
    reload: (child) => ask("moss:reload", { child }),
    sleep: (child) => ask("moss:sleep", { child }),
    wake: (child) => ask("moss:wake", { child }),
    rectReply: (id, rect) => ipcRenderer.send("moss:rect-reply", { id, rect }),
    menu: (mount, items, x, y) => ask("moss:menu", { mount, items, x, y }),
    surface: (request) => ipcRenderer.send("moss:surface", request),
    surfaceEnvironment: () => ask("moss:surface-environment", {}),
    open: (mount, target) => ask("moss:open", { mount, target, active: activated() }),
    openLink: (mount, url) => ask("moss:open-link", { mount, url, active: activated() }),
    viewFrame: (mount, name, rect, used) => ipcRenderer.send("moss:view-frame", { mount, name, rect, used: used === true }),
    webFrame: (mount, rect) => ipcRenderer.send("moss:web-frame", { mount, rect }),
    activeSession: (mount, session) => ipcRenderer.send("moss:active-session", { mount, session }),
    windowDrag: (mount) => ipcRenderer.send("moss:window-drag", { mount }),
    // The frame's OWN transient user activation, read here in the preload (a page's script can't set it or this read): a
    // key press or click that came to another frame does not activate this one, so it can't unlock a gated call here.
    composer: (mount, op, args) => ask("moss:composer", { mount, op, args, active: activated() }),
    userSend: (mount, to, message) => ask("moss:user-send", { mount, to, message, active: activated() }),
    talk: (mount, session, environment) => ask("moss:talk", { mount, session, ...(environment !== undefined ? { environment } : {}), active: activated() }),
    shell: (mount, method, args) => ask("moss:shell", { mount, method, args, active: activated() }),
    shellReport: (mount, report) => ipcRenderer.send("moss:shell-report", { mount, report }),
    sessionWindow: (mount, ask) => ipcRenderer.send("moss:session-window", { mount, ask }),
    kept: (mount) => ipcRenderer.sendSync("moss:kept", { mount }) as ReturnType<NonNullable<LayerBridge["kept"]>>,
    keep: (mount, what) => ipcRenderer.send("moss:keep", { mount, what }),
    sentBox: (mount, session, words, files) => {
      ipcRenderer.send("moss:keep", { mount, what: { sent: session, words, files } });
      return true;
    },
    // Where a file of the person's lies is known only here, and goes to the main process alone; a File a page made up has no place.
    keepFile: async (mount, file) => {
      if (typeof file === "string") return ask("moss:keep-file", { mount, token: file });
      let path = "";
      try { path = webUtils.getPathForFile(file); } catch { /* not a file of the OS's */ }
      return path === "" ? undefined : ask("moss:keep-file", { mount, path });
    },
    keptFiles: (mount, box) => ask("moss:kept-files", { mount, box }),
    api: (mount, method, params) => ask("moss:api", { mount, method, params, active: activated() }),
    terminalInput: (mount, terminalId, input) => ask("moss:terminal-input", { mount, terminalId, input }),
    dragOffer: (mount, offer) => ask("moss:drag-offer", { mount, offer }),
    dragClaim: (mount, token) => ask("moss:drag-claim", { mount, token }),
    appView: (mount, call, rect, gone, larger) => ask("moss:app-view", { mount, session: call.session, callId: call.callId, rect, ...(gone === true ? { gone } : {}), ...(larger !== undefined ? { larger } : {}) }),
    sealedFrame: (mount, cardId, element, look, tokens) => ask("moss:sealed-frame", { mount, cardId, element, ...(look !== undefined ? { look } : {}), ...(tokens !== undefined ? { tokens } : {}) }),
    cardKey: (mount, cardId) => ask("moss:card-key", { mount, cardId }),
    cardNote: (mount, cardId, text) => ask("moss:card-note", { mount, cardId, text }),
    cardPage: (mount, cardId) => ask("moss:card-page", { mount, cardId, active: activated() }),
    onMessage: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  contextBridge.exposeInMainWorld("mossLayer", bridge);
  // A file dropped on a plugin's page: the path of a REAL dropped file is known only here (`webUtils`), never to the page, whose
  // script can't make one: a made-up event isn't trusted, and a File it builds has no path. The paths go to the main process,
  // which turns them into tokens for a plugin that holds `files` and tells this frame's page (`files-dropped`).
  if (isLayer) {
    window.addEventListener("drop", (event) => {
      if (!event.isTrusted) return;
      const paths: string[] = [];
      // One extra path lets main reject an oversized drop before issuing any grant.
      for (const file of event.dataTransfer?.files ?? []) {
        try {
          const p = webUtils.getPathForFile(file);
          if (p !== "") paths.push(p);
          if (paths.length > 64) break;
        } catch { /* not a file of the OS's */ }
      }
      if (paths.length > 0) ipcRenderer.send("moss:drop-files", { paths });
    }, true);
  }
  if (isRoot) {
    contextBridge.exposeInMainWorld("mossRoot", {
      frameMetrics: (m: { top: number; start: number; end: number }) => ipcRenderer.send("moss:frame-metrics", m),
      command: (name: string) => ipcRenderer.send("moss:root-command", { name }),
      // The core's own pages (the welcome guide, the plugin manager): a fixed set of calls, by name.
      call: (name: string, params?: unknown) => ipcRenderer.invoke("moss:root-call", { name, params }),
    });
  }
} else if (where === "moss-sealed:" && location.host === "card") {
  // (A render window's placeholder, `moss-sealed://placeholder/…`, gets nothing: it answers no card.)
  // A sealed frame's page: the token is its own (a single-use channel the store minted), and its answer goes back
  // through the main process's own path — signed there with the answer key, never a plugin's connection's.
  const token = new URLSearchParams(location.search).get("token") ?? "";
  // The scheme the app says (sealed-scheme.ts): on the root as `data-scheme`, which the page's CSS follows. The app PUSHES it (when this
  // frame has loaded and at each Theme change); the page never asks and never waits for it: until it comes, the page draws by
  // `prefers-color-scheme`, then switches, so a card's page never depends on the main process answering in time.
  const page = cardPageScheme(() => document.documentElement);
  ipcRenderer.on("moss:scheme", (_event, scheme: unknown) => page.hear(scheme));
  document.addEventListener("DOMContentLoaded", () => page.apply());
  contextBridge.exposeInMainWorld("mossSealed", {
    answer: (option: string, children?: readonly string[], press?: unknown, unlock?: unknown) => ipcRenderer.invoke("moss:sealed-answer", { token, option, children, press, ...(unlock !== undefined ? { unlock } : {}) }),
    // The key that allows a card (Command or Ctrl with Return), handed over by the main process once it saw it go down itself.
    onKey: (press: () => void) => void ipcRenderer.on("moss:sealed-key", () => press()),
    visible: (visible: boolean, terms?: unknown) => void ipcRenderer.send("moss:sealed-visible", { token, visible, terms }),
    // The report a press asked for (a new observer made at the press): whether the button showed whole and uncovered right then, and how
    // long the report took. The answer that follows is taken only on this.
    fresh: (seen: boolean, ms: number, press?: unknown) => void ipcRenderer.send("moss:sealed-fresh", { token, seen, ms, press }),
    // A press the page saw, in one word of a fixed set (what it did with it); the app logs it with the card's id.
    pressed: (what: string, press?: unknown) => void ipcRenderer.send("moss:sealed-press", { token, what, press }),
    size: (height: number) => void ipcRenderer.send("moss:sealed-size", { token, height }),
    // The boxes ticked on the app's own card page, at each change: kept while the card waits, for the page it is drawn on next.
    ticked: (children: readonly string[]) => void ipcRenderer.send("moss:sealed-ticks", { token, children }),
    // The Review on the app's own card page (a plugin's OK or update card): advice the app fetches for its own page,
    // never an answer.
    review: (peek?: boolean) => ipcRenderer.invoke("moss:sealed-review", { token, ...(peek === true ? { peek: true } : {}) }),
  });
}
