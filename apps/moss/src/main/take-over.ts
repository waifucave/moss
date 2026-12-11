// Taking a bot's browser tab over, MOSS's main process half (the owner's ruling of 2026-12-10, "take over the browser the agent
// is controlling"): the window's side panel draws the bot's tab as a picture and sends the person's input here; main finds the
// tab behind the picture, checks the input is the person's own, and sends it on the engine's own door for a window's view of a tab
// (`browser.view.open`, `browser.view.input`), where the engine forwards it to the background host that runs the page. The
// host holds the tab at the person's first press; the person gives it back with `browser.hold` (`held: false`), which the engine
// takes from a window that has a view of the tab. The bot is told by the engine (`browser/handback.ts`), never here.
//
// What main checks, since the window cannot:
//   * which tab: only the one tab of a bot behind a Browser tool's picture (a bot with several open has none to take: the
//     picture carries no tab id yet, so a guess would take the wrong one);
//   * what takes it: a press, a key or typed text takes the tab only with the person's own press in the window (`pressed`, the
//     press record: one press, once), and while this window holds the tab the rest of the person's input (moves, releases, keys
//     up, the wheel) goes on without a press each; before it, only a taking event counts, and anything else is dropped;
//   * what goes on: events the protocol's `TabInputEvent` accepts, at most 256 a batch, in the order they came.
// Taking and giving back are the engine's to confirm: the held state the window shows comes from the engine's `tab_changed`, and
// a take main refuses is told to the window at once (held false), so it never shows a tab as the person's that is not.
import { TabInputEvent } from "@waifucave/moss-protocol";
import { takes, type TabTakeOver, type TakeOverTab } from "../shared/take-over";

/** The plugin that publishes a bot's browser tab as a live picture. */
export const BROWSER_PUBLISHER = "moss/browser";
/** The size a view of a tab asks for (the pictures come from the tab as it is; this is only the view's own size) and its rate. */
export const VIEW_SIZE = { width: 640, height: 400 } as const;
export const VIEW_MAX_FPS = 1;
export const INPUT_BATCH_MAX = 256;

/** The parts of a tab main reads (the engine's `TabView`). */
export interface TabLite {
  id: string;
  owner: { kind: string; bot?: string };
  title: string;
  heldByUser: boolean;
}

export type TabEvent = { type: "tab_changed"; tab: TabLite } | { type: "tab_closed"; id: string };

export interface TakeOverDeps {
  /** One request to the engine; rejects with the engine's refusal. */
  request<T = unknown>(method: string, params: unknown, timeoutMs?: number): Promise<T>;
  /** The bot and publisher behind a picture MOSS listed, if it did. */
  picture(id: string): { bot: string; publisher: string } | undefined;
  /** Whether the person just pressed in the window (the press record's, spent by asking): the only thing that takes a tab. */
  pressed(): boolean;
  /** A view stream's pictures are not the window's: its `picture.frame`s are left alone. */
  viewOpened(stream: string): void;
  viewClosed(stream: string): void;
}

export class BotTabTakeOver implements TabTakeOver {
  readonly #tabs = new Map<string, TabLite>();
  /** The tab each picture was resolved to. */
  readonly #pictures = new Map<string, string>();
  /** The tabs this window has taken (a press the check took), until given back, let go by the engine, or closed. */
  readonly #taken = new Set<string>();
  readonly #views = new Map<string, Promise<string | undefined>>();
  readonly #queue = new Map<string, Promise<void>>();
  readonly #held = new Set<(tab: string, held: boolean) => void>();

  constructor(private readonly deps: TakeOverDeps) {}

  async tab(pictureId: string): Promise<TakeOverTab | undefined> {
    const info = this.deps.picture(pictureId);
    if (info === undefined || info.publisher !== BROWSER_PUBLISHER) return undefined;
    let tabs: TabLite[];
    try {
      tabs = (await this.deps.request<{ tabs: TabLite[] }>("browser.tabs", { owner: { kind: "bot", bot: info.bot } }, 10_000)).tabs;
    } catch {
      return undefined;
    }
    const mine = tabs.filter((t) => t.owner.kind === "bot" && t.owner.bot === info.bot);
    if (mine.length !== 1) return undefined;
    const t = mine[0]!;
    this.#tabs.set(t.id, t);
    this.#pictures.set(pictureId, t.id);
    return { tab: t.id, title: t.title, held: t.heldByUser };
  }

  onHeld(fn: (tab: string, held: boolean) => void): () => void {
    this.#held.add(fn);
    return () => this.#held.delete(fn);
  }

  input(tab: string, events: readonly unknown[]): void {
    if (!this.#tabs.has(tab) || !Array.isArray(events)) return;
    const ok = events.slice(0, INPUT_BATCH_MAX).filter((e): e is TabInputEvent => TabInputEvent.safeParse(e).success);
    if (ok.length === 0) return;
    this.#chain(tab, async () => {
      if (!this.#taken.has(tab)) {
        // Not the person's yet: only an event that takes it counts, and it needs their own press.
        if (!ok.some(takes)) return;
        if (!this.deps.pressed()) { this.#say(tab, false); return; }
        this.#taken.add(tab);
      }
      const stream = await this.#view(tab);
      if (stream === undefined) { this.#taken.delete(tab); this.#say(tab, false); return; }
      try {
        await this.deps.request("browser.view.input", { stream, events: ok }, 10_000);
      } catch {
        // The view is gone (the tab closed, the host restarted): the next press opens another.
        this.#dropView(tab);
        this.#taken.delete(tab);
        this.#say(tab, false);
      }
    });
  }

  async giveBack(tab: string): Promise<boolean> {
    if (!this.#tabs.has(tab)) return false;
    return this.#chain(tab, async () => {
      const stream = await this.#view(tab);
      if (stream === undefined) return false;
      try {
        await this.deps.request("browser.hold", { id: tab, held: false }, 10_000);
      } catch {
        return false;
      }
      this.#taken.delete(tab);
      return true;
    });
  }

  /** The panel stopped showing the picture (closed, another bot opened): a tab this window holds is given back first, which
   *  tells the bot, then the view goes. */
  async release(pictureId: string): Promise<void> {
    const tab = this.#pictures.get(pictureId);
    this.#pictures.delete(pictureId);
    if (tab === undefined) return;
    if ([...this.#pictures.values()].includes(tab)) return;
    // The entry as it was when the panel let go: a picture of the same tab that arrives while this waits brings a fresh one,
    // which this release must not drop.
    const entry = this.#tabs.get(tab);
    await this.#chain(tab, () => this.#letGo(tab));
    if (this.#tabs.get(tab) === entry && ![...this.#pictures.values()].includes(tab)) this.#tabs.delete(tab);
  }

  /** The window closed or the app is quitting: every tab this window holds is given back (the bots are told) and every view of
   *  a tab closed, so no bot is left waiting on a tab nobody can give back. */
  async releaseAll(): Promise<void> {
    const tabs = [...this.#tabs.keys()];
    this.#pictures.clear();
    await Promise.all(tabs.map((tab) => this.#chain(tab, () => this.#letGo(tab))));
    for (const tab of tabs) this.#tabs.delete(tab);
  }

  /** A held tab given back (the engine needs the view for it), then the view closed. */
  async #letGo(tab: string): Promise<void> {
    if (this.#taken.has(tab)) {
      try { await this.deps.request("browser.hold", { id: tab, held: false }, 10_000); } catch { /* the tab is gone */ }
      this.#taken.delete(tab);
    }
    const stream = await this.#views.get(tab);
    this.#dropView(tab);
    if (stream !== undefined) await this.deps.request("browser.view.close", { stream }, 5_000).catch(() => undefined);
  }

  /** The engine's `tab_changed` and `tab_closed` (the whole stream: only a bot's tab this window resolved is read). */
  tabEvent(e: TabEvent): void {
    if (e.type === "tab_closed") {
      if (!this.#tabs.has(e.id)) return;
      this.#tabs.delete(e.id);
      this.#taken.delete(e.id);
      this.#dropView(e.id);
      for (const [p, t] of [...this.#pictures]) if (t === e.id) this.#pictures.delete(p);
      return;
    }
    const known = this.#tabs.get(e.tab.id);
    if (known === undefined) return;
    this.#tabs.set(e.tab.id, e.tab);
    if (known.heldByUser !== e.tab.heldByUser) {
      if (!e.tab.heldByUser) this.#taken.delete(e.tab.id);
      this.#say(e.tab.id, e.tab.heldByUser);
    }
  }

  #say(tab: string, held: boolean): void {
    for (const fn of [...this.#held]) { try { fn(tab, held); } catch { /* a listener's own */ } }
  }

  #chain<T>(tab: string, work: () => Promise<T>): Promise<T> {
    const before = this.#queue.get(tab) ?? Promise.resolve();
    const run = before.then(work, work);
    this.#queue.set(tab, run.then(() => undefined, () => undefined));
    return run;
  }

  #view(tab: string): Promise<string | undefined> {
    let v = this.#views.get(tab);
    if (v === undefined) {
      v = this.deps.request<{ stream: string }>("browser.view.open", { tab, viewport: VIEW_SIZE, maxFps: VIEW_MAX_FPS }, 10_000).then(
        (r) => { this.deps.viewOpened(r.stream); return r.stream; },
        () => { this.#views.delete(tab); return undefined; },
      );
      this.#views.set(tab, v);
    }
    return v;
  }

  #dropView(tab: string): void {
    const v = this.#views.get(tab);
    this.#views.delete(tab);
    void v?.then((s) => { if (s !== undefined) this.deps.viewClosed(s); });
  }
}
