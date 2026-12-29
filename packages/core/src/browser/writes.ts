// The requests under way that change something where they go: a form sent, an order, a message. A change of the proxy setting ends the pages' old
// connections, and Chromium sends a request again when a connection it had used before ends without an answer, a POST too (seen live over HTTP/1.1
// and HTTP/2, 2026-12-29). So the old connections to a place such a request is on its way to stay until it is answered, for a while and no longer;
// all others end at once. A page's reads may be asked for twice, and are. Plain Node, the same file in the app and in the engine
// (`packages/core/src/browser/writes.ts`): whoever runs the pages says what begins and ends.
import { placeOf } from "./network";

/** How long a request may keep the old connections to its place, and how long one then given up has to be gone. */
const WAIT_MS = 30_000;
const GONE_MS = 1_000;

interface Write {
  place: string;
  /** The page it is of: giving it up stops all that page is loading. */
  page: unknown;
  /** Which one it is, in the order they began. */
  n: number;
  answered: boolean;
  /** Given up, and gone or not: it holds nothing any more. */
  given: boolean;
  spent: boolean;
  giveUp(): void;
}

export class Writes {
  private readonly open = new Map<string | number, Write>();
  private count = 0;
  private look: (() => void) | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;

  /** A request goes out, or goes on to another address: that one may only read. `giveUp` ends it, so that it fails and isn't sent again. */
  began(id: string | number, method: string, url: string, giveUp: () => void, page?: unknown): void {
    if (/^(GET|HEAD|OPTIONS)$/i.test(method)) return this.over(id);
    this.open.set(id, { place: placeOf(url) ?? "", page, n: this.count++, answered: false, given: false, spent: false, giveUp });
    this.look?.(); // (Sent on: the place before is free.)
  }

  /** Its answer has begun: it is never sent again, and the rest of the answer is waited for like the beginning; `restMs` where
   *  nothing says when that is over. */
  answered(id: string | number, restMs?: number): void {
    const write = this.open.get(id);
    if (write === undefined) return;
    write.answered = true;
    // (Sent on to another address, it is another one by then.)
    if (restMs !== undefined) setTimeout(() => { if (this.open.get(id) === write) this.over(id); }, restMs).unref?.();
  }

  over(id: string | number): void {
    if (this.open.delete(id)) this.look?.();
  }

  /** A browser went, and all it had under way with it. */
  forget(of: (id: string | number) => boolean): void {
    for (const id of [...this.open.keys()]) if (of(id)) this.over(id);
  }

  /** `end` ends the old connections, except those to the places it is told are busy, and says which of these it kept. Called now, and until it keeps none.
   *  A request without an answer that was under way at the change is given up after `waitMs`, unless its page has a younger one on its way, which that
   *  would end too; one begun since then, to a place still kept, has as long. So all end after twice that time at the latest. Another change begins the
   *  wait anew. */
  settle(end: (busy: (place: string) => boolean) => ReadonlySet<string>, waitMs = WAIT_MS, goneMs = GONE_MS): void {
    const atTheChange = this.count;
    /** Those before this one have had their time. */
    let due = 0;
    let last = false;
    const later = (fn: () => void, ms: number): ReturnType<typeof setTimeout> => {
      const t = setTimeout(fn, ms);
      t.unref?.();
      return t;
    };
    const done = (): void => {
      clearTimeout(this.timer);
      this.look = undefined;
    };
    const look = (): void => {
      const writes = [...this.open.values()];
      const kept = end((place) => writes.some((w) => w.place === place && !w.spent && !(w.answered && w.n < due)));
      if (kept.size === 0) return done();
      for (const w of writes) {
        if (w.n >= due || w.answered || w.given || !kept.has(w.place)) continue;
        if (!last && w.page !== undefined && writes.some((o) => o.page === w.page && o.n >= due && !o.answered)) continue;
        w.given = true;
        w.giveUp();
        later(() => { w.spent = true; this.look?.(); }, goneMs);
      }
    };
    clearTimeout(this.timer);
    this.look = look;
    this.timer = later(() => {
      due = atTheChange;
      this.timer = later(() => {
        due = this.count;
        last = true;
        this.timer = later(() => { done(); end(() => false); }, goneMs);
        look();
      }, waitMs);
      look();
    }, waitMs);
    look();
  }
}
