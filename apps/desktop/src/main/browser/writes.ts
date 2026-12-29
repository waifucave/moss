// The requests under way that change something where they go: a form sent, an order, a message. A change of the proxy setting ends the pages' old
// connections, and Chromium sends a request again when a connection it had used before ends without an answer, a POST too (seen live over HTTP/1.1
// and HTTP/2, 2026-12-29). So the old connections stay until these are answered. A page's reads may be asked for twice, and are. Plain Node: the
// session says what begins and ends.

/** How long the pages stay on the old way for one that isn't finished. */
const WAIT_MS = 30_000;

export class Writes {
  private readonly open = new Map<number, { answered: boolean; there: () => boolean }>();
  private readonly waiting = new Set<() => void>();

  constructor(private readonly waitMs = WAIT_MS) {}

  /** A request goes out, or goes on to another address: that one may only read. `there`: whether the page that sent it still is. */
  began(id: number, method: string, there: () => boolean = () => true): void {
    if (!/^(GET|HEAD|OPTIONS)$/i.test(method)) this.open.set(id, { answered: false, there });
    else this.over(id);
  }

  /** Its answer has begun: it is never sent again. */
  answered(id: number): void {
    const write = this.open.get(id);
    if (write === undefined) return;
    write.answered = true;
    this.look();
  }

  over(id: number): void {
    if (this.open.delete(id)) this.look();
  }

  /** Calls `end` once none is under way: now, if so. After `waitMs` one whose answer has begun, or whose page is gone, is waited for no longer; if others
   *  have no answer yet, `late` is called, once, and `end` still waits for them. */
  after(end: () => void, late: () => void): void {
    let isLate = false;
    const look = (): void => {
      if ([...this.open.values()].some((w) => !isLate || (w.there() && !w.answered))) return;
      this.waiting.delete(look);
      clearInterval(timer);
      end();
    };
    const timer = setInterval(() => {
      const first = !isLate;
      isLate = true;
      look();
      if (first && this.waiting.has(look)) late();
    }, this.waitMs);
    timer.unref?.();
    this.waiting.add(look);
    look();
  }

  private look(): void {
    for (const fn of [...this.waiting]) fn();
  }
}
