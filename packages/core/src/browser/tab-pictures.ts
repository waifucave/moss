// What a tab looks like to the person who only watches it from another of their devices (`browser.picture`; the owner, 2026-12-15: watching shows pictures, a
// live stream starts only on "Take over"). As with a bot's screen (`screen/bot-screen.ts`), nothing is captured or encoded for it:
//
//   * the pictures are the ones an agent takes of the tab as it works (`BrowserService.screenshot`), and the frames this environment has of a driven tab
//     anyway (`latest`: the window's own live picture, read here and never subscribed to);
//   * a tab that has none, or whose page was loaded anew or used by the person since, is asked for one; and while somebody looks, one is asked for again when none
//     came by itself for `LOOK_MS` (a page changes in place, or draws after its load ended), at most one a second for all tabs. Nobody looks: nothing is asked;
//   * the picture of a page the tab has left is never shown as the page it is on;
//   * one is made small enough for a phone's link only when a device asks, at most once in `PICTURE_MS`, whoever asks.
import { PICTURE_MS, shrinkForLink, type Picture } from "../screen/bot-screen";
import type { TabView } from "./contract";
import type { BrowserEvent } from "./service";

/** The tabs whose agents' pictures are kept; an older one is asked for again when somebody looks. */
const KEPT_MAX = 16;

/** A picture older than this is made anew while somebody looks. */
export const LOOK_MS = 3_000;
/** One is asked for at most this often, whichever tab it is of. */
const ASK_MS = 1_000;
/** Whoever looks waits this long at most for the one that is asked for; it is there at their next look, if it comes later. */
export const ASK_WAIT_MS = 5_000;

/** A frame this environment has of a tab: the image in base64, and when it was made. */
export interface SeenFrame { data: string; at: number }

export interface TabPicturesOptions {
  /** One picture of the tab now, base64. */
  ask(tab: string): Promise<string>;
  /** The newest frame this environment has of the tab, if it has any. */
  latest?(tab: string): SeenFrame | undefined;
  shrink?(bytes: Uint8Array): Promise<Picture | undefined>;
  now?(): number;
  pictureMs?: number;
  askWaitMs?: number;
}

interface Row {
  taken?: SeenFrame;
  /** What is older than this shows the page as it isn't any more: it was loaded anew, or the person used it. */
  since: number;
  /** What is older than this is of another page: the tab went to a new address then. */
  arrived: number;
  /** One is being asked for, and when the next may be. */
  asking?: Promise<void>;
  askAfter: number;
  /** What the devices get, and the frame it was made of. */
  shown?: Picture & { number: number; of: SeenFrame; madeAt: number };
  making?: Promise<void>;
  /** The page as it was last told of. */
  url: string;
  loading: boolean;
  held: boolean;
}

/** The tab as the service has it now. */
type PageNow = Pick<TabView, "id" | "url" | "loading" | "heldByUser">;

export class TabPictures {
  readonly #rows = new Map<string, Row>();
  readonly #now: () => number;
  #number = 0;
  #askedAt = -Infinity;

  constructor(private readonly o: TabPicturesOptions) { this.#now = o.now ?? Date.now; }

  /** A picture was taken of the whole tab; `at`: when it was begun, for the page can be another one by the time it is here. */
  took(tab: PageNow, data: string, at = this.#now()): void {
    const row = this.#row(tab);
    if (row.taken !== undefined && row.taken.at > at) return;
    row.taken = { data, at };
    // The newest last.
    this.#rows.delete(tab.id);
    this.#rows.set(tab.id, row);
    const kept = [...this.#rows.values()].filter((r) => r.taken !== undefined);
    for (const old of kept.slice(0, Math.max(0, kept.length - KEPT_MAX))) delete old.taken;
  }

  /** What the service says of its tabs: a page loaded anew, or given back by the person, isn't the one in the picture any more. */
  event(e: BrowserEvent): void {
    if (e.type === "tab_closed") { this.#rows.delete(e.id); return; }
    const row = this.#rows.get(e.tab.id);
    if (row === undefined) return;
    const { url, loading, heldByUser } = e.tab;
    if (row.url !== url) row.arrived = this.#now();
    if (row.url !== url || (row.loading && !loading) || (row.held && !heldByUser)) { row.since = this.#now(); row.askAfter = 0; }
    Object.assign(row, { url, loading, held: heldByUser });
  }

  /** The newest picture; undefined where it is the one numbered `after`, "loading" where there is none yet of the page the tab is on. */
  async newest(tab: PageNow, after?: number): Promise<(Picture & { number: number }) | "loading" | undefined> {
    const row = this.#row(tab);
    if (row.making === undefined) {
      row.making = this.#make(tab.id, row).finally(() => { delete row.making; });
    }
    await row.making;
    const s = row.shown;
    if (s === undefined) return "loading";
    return s.number === after ? undefined : { number: s.number, width: s.width, height: s.height, data: s.data };
  }

  #row({ id, url, loading, heldByUser }: PageNow): Row {
    let row = this.#rows.get(id);
    if (row === undefined) this.#rows.set(id, row = { since: 0, arrived: 0, askAfter: 0, url, loading, held: heldByUser });
    return row;
  }

  /** The newest of the page the tab is on. */
  #newest(tab: string, row: Row): SeenFrame | undefined {
    return [row.taken, this.o.latest?.(tab)].filter((f) => f !== undefined && f.at >= row.arrived).sort((a, b) => b!.at - a!.at)[0];
  }

  #ask(tab: string, row: Row): void {
    const now = this.#now();
    if (row.asking !== undefined || now < row.askAfter || now - this.#askedAt < ASK_MS) return;
    this.#askedAt = now;
    row.askAfter = now + LOOK_MS;
    row.asking = this.o.ask(tab).then((data) => {
      // (Its own `took` has it as well, where the asking goes through the service.)
      if (row.taken === undefined || row.taken.at < now) row.taken = { data, at: now };
    }, () => { /* It is asked again. */ }).finally(() => { delete row.asking; });
  }

  async #make(tab: string, row: Row): Promise<void> {
    if (row.shown !== undefined && row.shown.of.at < row.arrived) delete row.shown;
    const { shown } = row;
    if (shown !== undefined && this.#now() - shown.madeAt < (this.o.pictureMs ?? PICTURE_MS)) return;
    let frame = this.#newest(tab, row);
    if (frame === undefined || frame.at < row.since || this.#now() - frame.at >= LOOK_MS) this.#ask(tab, row);
    // Waited for only where what there is shows something else than the page as it is; a newer one of the same is there at the next look.
    if (row.asking !== undefined && (frame === undefined || frame.at < row.since)) {
      let late: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([row.asking, new Promise<void>((done) => { late = setTimeout(done, this.o.askWaitMs ?? ASK_WAIT_MS); })]);
      clearTimeout(late);
    }
    frame = this.#newest(tab, row);
    if (frame === undefined || shown?.of === frame) return;
    const small = await (this.o.shrink ?? shrinkForLink)(Buffer.from(frame.data, "base64")).catch(() => undefined);
    // (The tab went on while it was made.)
    if (small === undefined || frame.at < row.arrived) return;
    // A page that stands still is sent once.
    const number = shown !== undefined && shown.data === small.data ? shown.number : ++this.#number;
    row.shown = { ...small, number, of: frame, madeAt: this.#now() };
  }
}
