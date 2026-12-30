// MOSS Code's browser panel while the background host runs the pages (spec revision 19 §12.1, item 111; lane HS): the
// window half. The pages stay in the host; the window shows a tab from the engine's `picture.frame` notifications on
// its own `browser.view.open` stream, drawn by the same viewport page a local tab uses, and sends the person's input as
// `browser.view.input` on that stream (`remote-input.ts` says which input is the person's own).
//
// * Which tab shows where: the tab whose `view` is the panel's view name and whose place is `shown` (the engine's
//   `tab_changed`), in the place the view's frame has in the window now (`ViewFrames`). Whose tabs MOSS Code's window
//   may show is the engine's one rule (`host/door.ts` `viewMayShow`, by lane BT's bot switch): a refused view stays empty.
// * Nothing of a plugin reaches it: the viewport is the app's own view (its own partition, no network, its page only),
//   its input comes in on its own contents only, and `browser.view.input` leaves from the main process's own connection.
// * `RemoteViews` is the logic, over `RemoteViewDeps`; `electronRemoteViewport` makes the drawn view (Electron).
import { AWAY_TAB_PREFIX, type TabInputEvent, type TabView } from "@waifucave/moss-protocol";
import { RealInput, tabInputOf } from "./remote-input";
import { pageSize, type Scaled } from "./view-scale";
import type { ViewportInput } from "./viewport";

export interface RemoteTarget extends Scaled { windowId: number; bounds: { x: number; y: number; width: number; height: number } }

/** The drawn view of one panel: Electron's in the app, a fake in the tests. */
export interface RemoteViewport {
  place(target: RemoteTarget): void;
  /** One picture (a jpeg, png or webp, base64). `whole`: of a page `width` by `height` that keeps its own size, so all of it is fitted into the view. */
  draw(frame: { format: string; width: number; height: number; data: string; whole?: boolean }): void;
  /** A quiet bar at the top of the page area while the tab is loading, over whatever picture there is. */
  setLoading?(on: boolean): void;
  /** "Take over" at the foot of the picture, while the person can take the page over and has not. */
  setTake?(on: boolean): void;
  /** The page's input, with whether it has the keyboard focus. */
  onInput(fn: (ev: ViewportInput, focused: boolean) => void): void;
  /** The real input the main process saw on the view's own contents. */
  real: RealInput;
  /** A test-marked build's press seam (`MOSS_TEST_VIEWPORT_PRESS_FILE`): the main process sends a click into the view's
   *  own contents, as the OS does for the person's (its `before-mouse-event` sees it). Absent in a real build. */
  press?(x: number, y: number, typed?: string): void;
  destroy(): void;
}

export interface RemoteViewDeps {
  request(method: string, params: unknown): Promise<unknown>;
  makeViewport(): RemoteViewport;
  /** The text on the person's clipboard, read when they paste into a page of another environment. */
  clipboardText?(): Promise<string>;
  /** How long a view waits for a tab's place to settle (default 150 ms; 0 in the unit tests). */
  settleMs?: number;
  log?(line: string): void;
}

interface Picture { stream?: unknown; format?: unknown; width?: unknown; height?: unknown; data?: unknown }
interface Open { view: string; tab: string; stream?: string; vp: RemoteViewport; opening: boolean; closed: boolean; pictured?: boolean; /** Input waiting for the call before it. */ typed: TabInputEvent[]; sending?: boolean }

const SHOWN_HERE = (t: TabView) => t.place === "shown";
/** A tab that runs in another environment's browser: shown here as its live picture whoever runs this computer's own pages. */
const isAway = (id: string) => id.startsWith(AWAY_TAB_PREFIX);
/** A page of another environment is seen in pictures until the person takes it over; a tab of this one is taken by using it. */
const canTake = (t: TabView): boolean => isAway(t.id) && !t.heldByUser;
/** How much pasted text goes in one input event (a line on the link is at most 4 KiB), and at most. */
const PASTE_PIECE = 600, PASTE_MAX = 100_000;
/** How much text, and how many events, go in one call (its schema takes 256 events). */
const CALL_TEXT = 24_000, CALL_EVENTS = 200;

export class RemoteViews {
  readonly #tabs = new Map<string, TabView>();
  readonly #targets = new Map<string, RemoteTarget>();
  readonly #open = new Map<string, Open>(); // by view name
  readonly #byStream = new Map<string, Open>();
  /** The newest picture of each stream no view has yet, kept while a view is opening: the engine gives a tab's newest picture as it
   *  opens the view, before the answer that names the stream, and a page at rest sends no other. */
  readonly #early = new Map<string, Picture>();
  #on = false;

  constructor(private readonly deps: RemoteViewDeps) {}

  /** Whether the window shows the host's tabs (no browser of its own runs here). */
  enable(on: boolean): void {
    if (on === this.#on) return;
    this.#on = on;
    for (const view of new Set([...this.#targets.keys(), ...this.#open.keys()])) this.#sync(view);
  }

  setTarget(view: string, target: RemoteTarget | undefined): void {
    if ((target === undefined) !== !this.#targets.has(view)) this.deps.log?.(`browser: view ${view} ${target === undefined ? "has no place in the window now" : "has a place in the window"}`);
    if (target === undefined) this.#targets.delete(view); else this.#targets.set(view, target);
    this.#sync(view);
  }

  tabChanged(tab: TabView): void {
    const before = this.#tabs.get(tab.id)?.view;
    if (tab.view !== before) this.deps.log?.(`browser: the host's tab ${tab.id} is ${tab.view !== undefined ? `placed in view ${tab.view}` : `out of any view (${tab.place})`}`);
    this.#tabs.set(tab.id, tab);
    // A view already showing this tab follows its loading at once (no settling: the bar is not a place).
    for (const o of this.#open.values()) if (o.tab === tab.id && !o.closed) { o.vp.setLoading?.(tab.loading); o.vp.setTake?.(canTake(tab)); }
    for (const view of new Set([before, tab.view].filter((v): v is string => v !== undefined))) this.#sync(view);
  }

  tabClosed(id: string): void {
    const view = this.#tabs.get(id)?.view;
    this.#tabs.delete(id);
    if (view !== undefined) this.#sync(view);
  }

  /** A `picture.frame` notification: drawn in the view whose stream it is. */
  frame(p: Picture): void {
    if (typeof p.stream !== "string" || typeof p.data !== "string" || typeof p.format !== "string") return;
    const o = this.#byStream.get(p.stream);
    if (o === undefined) {
      if ([...this.#open.values()].some((v) => v.opening)) this.#early.set(p.stream, p);
      return;
    }
    if (o.closed) return;
    if (o.pictured !== true) { o.pictured = true; this.deps.log?.(`browser: view ${o.view} has its first picture`); }
    o.vp.draw({ format: p.format, width: Number(p.width) || 0, height: Number(p.height) || 0, data: p.data, ...(isAway(o.tab) ? { whole: true } : {}) });
  }

  /** The test seam's click, in every view showing a tab (a test-marked build only; see `RemoteViewport.press`). */
  testPress(x: number, y: number, typed?: string): number {
    let n = 0;
    for (const o of this.#open.values()) if (!o.closed && o.vp.press !== undefined) { o.vp.press(x, y, typed); n++; }
    return n;
  }

  /** A tab as the engine last said it. */
  tab(id: string): TabView | undefined {
    return this.#tabs.get(id);
  }

  /** The views showing a tab now (diagnostics and tests). */
  showing(): { view: string; tab: string; stream?: string }[] {
    return [...this.#open].map(([view, o]) => ({ view, tab: o.tab, ...(o.stream !== undefined ? { stream: o.stream } : {}) }));
  }

  dispose(): void {
    for (const t of this.#pending.values()) clearTimeout(t);
    this.#pending.clear();
    for (const view of [...this.#open.keys()]) this.#close(view);
  }

  /** The browser re-places a tab several times in a few milliseconds (the panel's own show, the engine's place): a view
   *  follows the place it settles on, `settleMs` after the last change, never each step (an open and a close racing). */
  readonly #pending = new Map<string, ReturnType<typeof setTimeout>>();
  #sync(view: string): void {
    const settle = this.deps.settleMs ?? 150;
    if (settle <= 0) { this.#syncNow(view); return; }
    const t = this.#pending.get(view);
    if (t !== undefined) clearTimeout(t);
    const next = setTimeout(() => { this.#pending.delete(view); this.#syncNow(view); }, settle);
    (next as { unref?: () => void }).unref?.();
    this.#pending.set(view, next);
  }

  #syncNow(view: string): void {
    const target = this.#targets.get(view);
    const tab = target !== undefined ? [...this.#tabs.values()].find((t) => t.view === view && SHOWN_HERE(t) && (this.#on || isAway(t.id))) : undefined;
    const open = this.#open.get(view);
    if (open !== undefined && (tab === undefined || open.tab !== tab.id)) this.#close(view);
    if (tab === undefined || target === undefined) return;
    const now = this.#open.get(view);
    if (now !== undefined) { now.vp.place(target); return; }
    const vp = this.deps.makeViewport();
    vp.place(target);
    vp.setLoading?.(tab.loading);
    vp.setTake?.(canTake(tab));
    const o: Open = { view, tab: tab.id, vp, opening: true, closed: false, typed: [] };
    this.#open.set(view, o);
    vp.onInput((ev, focused) => this.#input(o, ev, focused));
    const { width, height } = pageSize(target.bounds, target.scale), size = { width: Math.max(16, width), height: Math.max(16, height) };
    this.deps.request("browser.view.open", { tab: tab.id, viewport: size }).then((r) => {
      const stream = (r as { stream?: unknown }).stream;
      o.opening = false;
      if (typeof stream !== "string") return;
      if (o.closed) { void this.deps.request("browser.view.close", { stream }).catch(() => undefined); return; }
      o.stream = stream;
      this.#byStream.set(stream, o);
      this.deps.log?.(`browser: view ${view} shows the host's tab ${tab.id}`);
      const early = this.#early.get(stream);
      if (early !== undefined) this.frame(early);
    }, (e: unknown) => {
      o.opening = false;
      this.deps.log?.(`browser: the host's tab ${tab.id} didn't open in view ${view}: ${(e as Error).message}`);
    }).finally(() => { if (![...this.#open.values()].some((v) => v.opening)) this.#early.clear(); });
  }

  #close(view: string): void {
    const o = this.#open.get(view);
    if (o === undefined) return;
    this.#open.delete(view);
    o.closed = true;
    o.vp.destroy();
    this.deps.log?.(`browser: view ${view} lets the host's tab ${o.tab} go`);
    if (o.stream !== undefined) {
      this.#byStream.delete(o.stream);
      void this.deps.request("browser.view.close", { stream: o.stream }).catch(() => undefined);
    }
  }

  #input(o: Open, ev: ViewportInput, focused: boolean): void {
    if (o.closed || o.stream === undefined) return;
    if ("kind" in ev && ev.kind === "take") {
      const tab = this.#tabs.get(o.tab);
      const as: TabInputEvent = ev.by === "press" ? { kind: "mouse", type: "down", x: 0, y: 0 } : { kind: "key", type: "down", key: "Enter" };
      // Empty text takes the page over like any press on it, and says nothing to the page.
      if (tab !== undefined && canTake(tab) && o.vp.real.takes(as, focused, ev.pressedAt)) this.#send(o, [{ kind: "ime", text: "" }]);
      return;
    }
    if ("kind" in ev && ev.kind === "paste" && isAway(o.tab)) { this.#paste(o, focused); return; }
    const t = tabInputOf(ev);
    if (t === undefined) return;
    // The person's own press in the panel's own frame, or nothing (remote-input.ts).
    if (!o.vp.real.takes(t, focused, "type" in ev && ev.type === "mouseDown" ? ev.pressedAt : undefined)) {
      const late = o.vp.real.lateBy(t);
      this.deps.log?.(`browser: input to the host's tab ${o.tab} refused (${t.kind}: ${late === undefined ? "no real press in the panel" : `reported ${late} ms after the real one`})`);
      return;
    }
    this.#send(o, [t]);
  }

  /** One call at a time, and what comes meanwhile goes together in the next: the engine may take up two calls at once, and a letter would
   *  overtake the one before it. A pointer that only moves on needs its last place alone. */
  #send(o: Open, events: readonly TabInputEvent[]): void {
    for (const e of events) {
      const last = o.typed.at(-1);
      if (e.kind === "mouse" && e.type === "move" && last?.kind === "mouse" && last.type === "move") o.typed.pop();
      o.typed.push(e);
    }
    if (o.sending === true) return;
    o.sending = true;
    void (async () => {
      while (o.typed.length > 0 && !o.closed && o.stream !== undefined) {
        let n = 0, text = 0;
        while (n < Math.min(o.typed.length, CALL_EVENTS)) {
          const e = o.typed[n]!;
          text += e.kind === "ime" ? e.text.length : 0;
          if (n > 0 && text > CALL_TEXT) break;
          n++;
        }
        await this.deps.request("browser.view.input", { stream: o.stream, events: o.typed.splice(0, n) }).catch(() => undefined);
      }
    })().finally(() => { o.sending = false; });
  }

  /** The person's paste into a page of another environment, whose own clipboard isn't theirs: the text of theirs, as if typed. */
  #paste(o: Open, focused: boolean): void {
    if (!focused || !o.vp.real.pasted()) { this.deps.log?.(`browser: a paste into the tab ${o.tab} refused (no real key in the panel)`); return; }
    void this.deps.clipboardText?.().then((text) => {
      const all = text.slice(0, PASTE_MAX);
      const events: TabInputEvent[] = [];
      for (let at = 0; at < all.length;) {
        // Never between the two halves of one character.
        let end = Math.min(all.length, at + PASTE_PIECE);
        if (end < all.length && /[\uD800-\uDBFF]/.test(all[end - 1]!)) end--;
        events.push({ kind: "ime", text: all.slice(at, end) });
        at = end;
      }
      if (events.length > 0 && !o.closed && o.stream !== undefined) this.#send(o, events);
    }).catch(() => undefined);
  }
}
