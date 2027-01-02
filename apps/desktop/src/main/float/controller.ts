// The floating picture's life: one at a time, from the panel's sign to the cross, the press that leads back, or the end of what it shows.
//
// * A tab's pictures are the engine's (`browser.view.open`, only watched: no input, no hold), at most FLOAT_FPS a second and one on its way to
//   the page at a time; a screen's are a session of this window's own, decoded in its page (`core/float.ts`).
// * Hidden, covered, or the display asleep: the tab's pictures stop coming and the screen's viewer lets go, so nothing is drawn.
// * It never takes the keyboard and answers nothing: a waiting card or question of its session is a dot whose press leads to the session.
// * The window shows once it has a picture. What can't be shown says so in the panel, and no window comes.
import type { RemoteDisplays, RemoteWatch } from "@waifucave/moss-plugin-sdk/screen-viewer";
import { sameFloating, type Floating } from "./model";

/** Enough to follow a page, and little enough to draw (the limit on what MOSS draws with). */
export const FLOAT_FPS = 12;
/** How long the first picture may take. */
export const FIRST_PICTURE_MS = 12_000;

/** What the page is told. */
export type ToFloatPage =
  | { type: "picture"; seq: number; format: string; width: number; height: number; data: Uint8Array }
  | { type: "screen"; computer: string; display: { id: number; width: number; height: number; os?: string } }
  | { type: "waiting"; on: boolean }
  | { type: "screen-data"; session: string; bytes: Uint8Array }
  | { type: "screen-end"; session: string; why: string };

/** What the page says. */
export type FromFloatPage =
  | { op: "ready" }
  | { op: "drawn"; seq: number }
  /** The screen's viewer has its first picture, of this size, or a new one. */
  | { op: "size"; width: number; height: number }
  | { op: "seen"; on: boolean }
  | { op: "ended"; why?: string }
  | { op: "close" }
  | { op: "waiting" };

/** The small window: Electron's in the app, a fake in the rows. */
export interface FloatWindow {
  send(m: ToFloatPage): void;
  /** Shown without taking the focus, at the shape of the picture. */
  show(size: { width: number; height: number }): void;
  destroy(): void;
}

export interface FloatHooks { said(m: FromFloatPage): void; pressed(): void; closed(): void }

export interface FloatDeps {
  makeWindow(f: Floating, name: string, hooks: FloatHooks): FloatWindow;
  request(method: string, params: unknown, timeoutMs?: number): Promise<unknown>;
  /** This app's way to another environment's screen (`RemoteScreens`). */
  screens: { watch(computer: string, display?: number, main?: true, codecs?: readonly string[]): Promise<RemoteWatch | RemoteDisplays>; stop(session: string): Promise<void> };
  /** The tab as the engine last said it. */
  tab(id: string): { title?: string; viewport: { width: number; height: number } } | undefined;
  /** Whether a card or a question of this session waits for the person. */
  waits(session: string): boolean;
  /** MOSS Code comes forward: at the panel's tab, or at the session alone (a waiting card or question). */
  back(f: Floating, to: "panel" | "session"): void;
  /** What floats now, or why nothing does, for the windows' shells. */
  told(now: Floating | undefined, problem?: string): void;
  log?(line: string): void;
  firstPictureMs?: number;
}

interface Live {
  f: Floating;
  win: FloatWindow;
  ready: boolean;
  shown: boolean;
  seen: boolean;
  stream?: string;
  opening: boolean;
  /** The picture on its way to the page, and the newest one after it. */
  onWay?: number;
  next?: Extract<ToFloatPage, { type: "picture" }>;
  early: Map<string, unknown>;
  seq: number;
  shape?: string;
  timer?: ReturnType<typeof setTimeout>;
  screen?: string;
}

const why = (err: unknown, lead: string): string => {
  const m = err instanceof Error ? err.message.trim() : "";
  return m === "" ? lead : `${lead} ${m}`;
};

export class FloatingPicture {
  #now: Live | undefined;

  constructor(private readonly deps: FloatDeps) {}

  get now(): Floating | undefined {
    return this.#now?.f;
  }

  /** The person pressed the sign: this floats, in place of whatever did. */
  open(f: Floating): void {
    if (this.#now !== undefined && sameFloating(this.#now.f, f)) return;
    const tab = f.of.kind === "page" ? this.deps.tab(f.of.tab) : undefined;
    if (f.of.kind === "page" && tab === undefined) return this.deps.told(this.now, "This page isn't open any more.");
    this.#end();
    const name = f.of.kind === "page" ? tab!.title?.trim() || "Browser" : `${f.of.computer}'s screen`;
    const live: Live = { f, ready: false, shown: false, seen: true, opening: false, early: new Map(), seq: 0, win: undefined as never };
    live.win = this.deps.makeWindow(f, name, {
      said: (m) => { if (this.#now === live) this.#said(live, m); },
      pressed: () => { if (this.#now === live) this.#back(live, "panel"); },
      closed: () => { if (this.#now === live) this.#end(); },
    });
    this.#now = live;
    live.timer = setTimeout(() => this.#fail(live, f.of.kind === "page" ? "The page gave no picture." : `${f.of.computer} gave no picture.`), this.deps.firstPictureMs ?? FIRST_PICTURE_MS);
    (live.timer as { unref?: () => void }).unref?.();
    this.#stream(live);
    this.deps.told(f);
  }

  /** The cross, the panel's own way to end it, and the end of the app. */
  close(): void {
    this.#end();
  }

  /** A `picture.frame` of this connection: drawn if its stream is the floating one's. */
  frame(p: { stream?: unknown; format?: unknown; width?: unknown; height?: unknown; data?: unknown }): void {
    const live = this.#now;
    if (live === undefined || live.f.of.kind !== "page" || typeof p.stream !== "string" || typeof p.data !== "string" || typeof p.format !== "string") return;
    if (live.stream !== p.stream) {
      // The newest picture can come before the answer that names its stream, and a page at rest sends no other.
      if (live.opening && live.early.size < 8) live.early.set(p.stream, p);
      return;
    }
    const width = Number(p.width) || 0, height = Number(p.height) || 0;
    if (width < 1 || height < 1) return;
    live.next = { type: "picture", seq: ++live.seq, format: p.format, width, height, data: new Uint8Array(Buffer.from(p.data, "base64")) };
    this.#shape(live, width, height);
    this.#push(live);
  }

  tabClosed(id: string): void {
    if (this.#now?.f.of.kind === "page" && this.#now.f.of.tab === id) this.#end();
  }

  /** The session's own word on what waits for the person changed; or the session is gone. */
  sessionChanged(id: string): void {
    if (this.#now?.f.session === id) this.#now.win.send({ type: "waiting", on: this.deps.waits(id) });
  }

  sessionRemoved(id: string): void {
    if (this.#now?.f.session === id) this.#end();
  }

  /** The program that runs the pages, or the connection to the engine, went: its pages and pictures went with it. */
  lost(what: "pages" | "engine"): void {
    if (this.#now !== undefined && (what === "engine" || this.#now.f.of.kind === "page")) this.#end();
  }

  // ---- a screen: the page's viewer speaks to the engine through here ---------------------------------------------------

  /** The page watches the screen it was opened for, and no other; a session that began after the window went is ended. */
  async watch(codecs?: readonly string[]): Promise<RemoteWatch | RemoteDisplays> {
    const live = this.#now;
    if (live === undefined || live.f.of.kind !== "screen" || live.screen !== undefined) return { ok: false, why: "There is no screen to show." };
    const w = await this.deps.screens.watch(live.f.of.computer, live.f.of.display.id, undefined, codecs);
    if (!("session" in w)) return w;
    if (this.#now !== live) { await this.deps.screens.stop(w.session); return { ok: false, why: "The window was closed." }; }
    live.screen = w.session;
    return w;
  }

  /** Whether this session is the floating one's: its page may speak to no other. */
  holds(session: unknown): session is string {
    return typeof session === "string" && this.#now?.screen === session;
  }

  data(session: string, bytes: Uint8Array): void {
    this.#now?.win.send({ type: "screen-data", session, bytes });
  }

  screenOver(session: string, reason: string): void {
    this.#now?.win.send({ type: "screen-end", session, why: reason });
  }

  // ---- the parts -------------------------------------------------------------------------------------------------------

  #said(live: Live, m: FromFloatPage): void {
    switch (m.op) {
      case "ready":
        live.ready = true;
        live.win.send({ type: "waiting", on: this.deps.waits(live.f.session) });
        if (live.f.of.kind === "screen") live.win.send({ type: "screen", computer: live.f.of.computer, display: live.f.of.display });
        return this.#push(live);
      case "drawn":
        if (live.onWay !== m.seq) return;
        live.onWay = undefined;
        return this.#push(live);
      case "size":
        return this.#shape(live, m.width, m.height);
      case "seen":
        if (!live.shown || live.seen === m.on) return;
        live.seen = m.on;
        if (live.f.of.kind === "page") { if (m.on) this.#stream(live); else this.#unstream(live); }
        return;
      case "ended":
        // Before its first picture it never showed: the panel says why. After it, what it showed is over.
        return live.shown ? this.#end() : this.#fail(live, m.why ?? "The screen stopped.");
      case "close":
        return this.#end();
      case "waiting":
        return this.#back(live, "session");
    }
  }

  /** The window has a picture of this shape: it shows, or takes the new shape. */
  #shape(live: Live, width: number, height: number): void {
    const shape = `${width}x${height}`;
    if (live.shape === shape || !(width > 0) || !(height > 0)) return;
    live.shape = shape;
    clearTimeout(live.timer);
    live.shown = true;
    live.win.show({ width, height });
  }

  /** One picture on its way at a time; the newest waits, the ones between are never drawn. */
  #push(live: Live): void {
    if (!live.ready || live.onWay !== undefined || live.next === undefined) return;
    const p = live.next;
    live.next = undefined;
    live.onWay = p.seq;
    live.win.send(p);
  }

  #stream(live: Live): void {
    const of = live.f.of;
    if (of.kind !== "page" || live.stream !== undefined || live.opening) return;
    const tab = this.deps.tab(of.tab);
    if (tab === undefined) return this.#fail(live, "This page isn't open any more.");
    live.opening = true;
    this.deps.request("browser.view.open", { tab: of.tab, viewport: tab.viewport, maxFps: FLOAT_FPS, watch: true }).then((r) => {
      live.opening = false;
      const stream = (r as { stream?: unknown } | undefined)?.stream;
      const early = live.early;
      live.early = new Map();
      if (typeof stream !== "string") return this.#now === live ? this.#fail(live, "The page couldn't be shown.") : undefined;
      if (this.#now !== live || !live.seen) return void this.deps.request("browser.view.close", { stream }).catch(() => undefined);
      live.stream = stream;
      const first = early.get(stream);
      if (first !== undefined) this.frame(first as never);
    }, (err: unknown) => {
      live.opening = false;
      if (this.#now === live) this.#fail(live, why(err, "The page couldn't be shown."));
    });
  }

  #unstream(live: Live): void {
    const stream = live.stream;
    live.stream = undefined;
    live.next = undefined;
    if (stream !== undefined) void this.deps.request("browser.view.close", { stream }).catch(() => undefined);
  }

  #back(live: Live, to: "panel" | "session"): void {
    const f = live.f;
    // The panel shows it again, so the small one goes; a waiting card leaves it where it is.
    if (to === "panel") this.#end();
    this.deps.back(f, to);
  }

  #fail(live: Live, reason: string): void {
    if (this.#now !== live) return;
    this.deps.log?.(`float: nothing to show (${live.f.of.kind})`);
    this.#end(reason);
  }

  #end(problem?: string): void {
    const live = this.#now;
    if (live === undefined) return;
    this.#now = undefined;
    clearTimeout(live.timer);
    this.#unstream(live);
    if (live.screen !== undefined) void this.deps.screens.stop(live.screen).catch(() => undefined);
    live.win.destroy();
    this.deps.told(undefined, problem);
  }
}
