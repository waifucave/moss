// The requests under way that change something where they go: a form sent, an order, a message. A change of the proxy setting ends the pages' old
// connections, and Chromium sends a request again when a connection it had used before ends without an answer, a POST too (seen live over HTTP/1.1
// and HTTP/2, 2026-12-29). So the old connections to a place such a request is on its way to stay until it is answered, for a while and no longer;
// all others end at once. A page's reads may be asked for twice, and are. Plain Node: the session says what begins and ends.
import { placeOf } from "./network";

/** How long the old connections to a place are kept for a request that isn't finished, and how long what then gives up has to be gone. */
const WAIT_MS = 30_000;
const GONE_MS = 1_000;

interface Write { place: string; answered: boolean; giveUp(): void }

export class Writes {
  private readonly open = new Map<number, Write>();
  private look: (() => void) | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;

  /** A request goes out, or goes on to another address: that one may only read. `giveUp` ends it, so that it fails and isn't sent again. */
  began(id: number, method: string, url: string, giveUp: () => void): void {
    if (/^(GET|HEAD|OPTIONS)$/i.test(method)) return this.over(id);
    this.open.set(id, { place: placeOf(url) ?? "", answered: false, giveUp });
    this.look?.(); // (Sent on: the place before is free.)
  }

  /** Its answer has begun: it is never sent again, and the rest of the answer is waited for like the beginning. */
  answered(id: number): void {
    const write = this.open.get(id);
    if (write !== undefined) write.answered = true;
  }

  over(id: number): void {
    if (this.open.delete(id)) this.look?.();
  }

  /** `end` ends the old connections, except those to the places it is told are busy, and says which of these it kept. Called now, and until it keeps none:
   *  after `waitMs` a request without an answer to a place still kept is given up, and then all end. Another change begins the wait anew. */
  settle(end: (busy: (place: string) => boolean) => ReadonlySet<string>, waitMs = WAIT_MS, goneMs = GONE_MS): void {
    let kept: ReadonlySet<string> = new Set();
    let late = false;
    const done = (): void => {
      clearTimeout(this.timer);
      this.look = undefined;
    };
    const look = (): void => {
      kept = end((place) => [...this.open.values()].some((w) => w.place === place && !(late && w.answered)));
      if (kept.size === 0) done();
    };
    clearTimeout(this.timer);
    this.look = look;
    look();
    if (kept.size === 0) return;
    this.timer = setTimeout(() => {
      late = true;
      for (const write of [...this.open.values()]) if (!write.answered && kept.has(write.place)) write.giveUp();
      this.timer = setTimeout(() => { done(); end(() => false); }, goneMs);
      this.timer.unref?.();
      look();
    }, waitMs);
    this.timer.unref?.();
  }
}
