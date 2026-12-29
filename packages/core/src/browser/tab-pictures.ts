// What a tab looks like to the person who only watches it from another of their devices (`browser.picture`; the owner, 2026-12-15: watching shows pictures, a
// live stream starts only on "Take over"). As with a bot's screen (`screen/bot-screen.ts`), nothing is captured or encoded for it:
//
//   * the pictures are the ones an agent takes of the tab as it works (`BrowserService.screenshot`), and the frames this environment has of a driven tab
//     anyway (`latest`: the window's own live picture, read here and never subscribed to);
//   * a tab that has none, or whose page was loaded anew or used by the person since, is asked for one, once;
//   * one is made small enough for a phone's link only when a device asks, at most once in `PICTURE_MS`, whoever asks.
import { PICTURE_MS, shrinkForLink, type Picture } from "../screen/bot-screen";
import type { TabView } from "./contract";
import type { BrowserEvent } from "./service";

/** The tabs whose agents' pictures are kept; an older one is asked for again when somebody looks. */
const KEPT_MAX = 16;

const RETRY_MS = 5_000;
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
  /** What is older than this is no picture of the page as it is now. */
  since: number;
  /** One was asked for since then; one that couldn't be taken is asked for again after `RETRY_MS`. */
  asked: boolean;
  askAfter?: number;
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

  constructor(private readonly o: TabPicturesOptions) { this.#now = o.now ?? Date.now; }

  /** A picture was taken of the whole tab. */
  took(tab: PageNow, data: string): void {
    const row = this.#row(tab);
    row.taken = { data, at: this.#now() };
    // The newest last.
    this.#rows.delete(tab.id);
    this.#rows.set(tab.id, row);
    const kept = [...this.#rows.values()].filter((r) => r.taken !== undefined);
    for (const old of kept.slice(0, Math.max(0, kept.length - KEPT_MAX))) { delete old.taken; old.asked = false; }
  }

  /** What the service says of its tabs: a page loaded anew, or given back by the person, isn't the one in the picture any more. */
  event(e: BrowserEvent): void {
    if (e.type === "tab_closed") { this.#rows.delete(e.id); return; }
    const row = this.#rows.get(e.tab.id);
    if (row === undefined) return;
    const { url, loading, heldByUser } = e.tab;
    if (row.url !== url || (row.loading && !loading) || (row.held && !heldByUser)) { row.since = this.#now(); row.asked = false; }
    Object.assign(row, { url, loading, held: heldByUser });
  }

  /** The newest picture; undefined where it is the one numbered `after`, or there is none. */
  async newest(tab: PageNow, after?: number): Promise<(Picture & { number: number }) | undefined> {
    const row = this.#row(tab);
    if (row.making === undefined) {
      row.making = this.#make(tab.id, row).finally(() => { delete row.making; });
    }
    await row.making;
    const s = row.shown;
    return s === undefined || s.number === after ? undefined : { number: s.number, width: s.width, height: s.height, data: s.data };
  }

  #row({ id, url, loading, heldByUser }: PageNow): Row {
    let row = this.#rows.get(id);
    if (row === undefined) this.#rows.set(id, row = { since: 0, asked: false, url, loading, held: heldByUser });
    return row;
  }

  #newest(tab: string, row: Row): SeenFrame | undefined {
    const seen = this.o.latest?.(tab), { taken } = row;
    return seen === undefined || (taken !== undefined && taken.at >= seen.at) ? taken : seen;
  }

  async #make(tab: string, row: Row): Promise<void> {
    const { shown } = row;
    if (shown !== undefined && this.#now() - shown.madeAt < (this.o.pictureMs ?? PICTURE_MS)) return;
    let frame = this.#newest(tab, row);
    if ((frame === undefined || frame.at < row.since) && !row.asked && this.#now() >= (row.askAfter ?? 0)) {
      row.asked = true;
      const at = this.#now();
      const asking = this.o.ask(tab).then((data) => {
        // (Its own `took` has it as well, where the asking goes through the service.)
        if (row.taken === undefined || row.taken.at < at) row.taken = { data, at };
      }, () => { row.asked = false; row.askAfter = this.#now() + RETRY_MS; });
      let late: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([asking, new Promise<void>((done) => { late = setTimeout(done, this.o.askWaitMs ?? ASK_WAIT_MS); })]);
      clearTimeout(late);
      frame = this.#newest(tab, row);
    }
    if (frame === undefined || shown?.of === frame) return;
    const small = await (this.o.shrink ?? shrinkForLink)(Buffer.from(frame.data, "base64")).catch(() => undefined);
    if (small !== undefined) row.shown = { ...small, number: ++this.#number, of: frame, madeAt: this.#now() };
  }
}
