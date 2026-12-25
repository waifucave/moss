// The apps' own pages come from the app itself (`protocol.handle`), and Electron (45.2.3; the same in its newest) sends such an answer by lending a thread of its
// own the answer's memory, for as long as the page takes it in (`NodeStreamLoader`: electron/electron#55988). The app's end frees that memory first, so an app that
// ends while an answer is still going out can crash there: SIGBUS on a Mac, SIGSEGV on Linux, 0xC0000005 on Windows, with no report from the system. A logout, a
// Quit or an update just as a window loads its pages is enough.
//
// So on every way out the windows go first: nothing is asked for any more, nobody takes an answer in, and each one stops. The app ends once none has gone out for
// `SETTLE_MS`, and never later than `LONGEST_MS`.

/** After the last answer stopped. */
export const SETTLE_MS = 30;
/** An answer that never stops doesn't keep the app, nor a logout. */
export const LONGEST_MS = 800;
const LOOK_MS = 10;

interface Request { id: number }
export interface AnsweringSession {
  webRequest: Record<"onResponseStarted" | "onCompleted" | "onErrorOccurred", (listener: (details: Request) => void) => void>;
}

/** The answers that are going out now, of the sessions whose pages the app serves itself. */
export class Answers {
  readonly #sessions = new Set<Set<number>>();
  #cutAt = -Infinity;
  constructor(private readonly now: () => number = Date.now) {}
  watch(ses: AnsweringSession): void {
    const going = new Set<number>(), ended = (d: Request) => { going.delete(d.id); if (going.size === 0) this.#sessions.delete(going); };
    ses.webRequest.onResponseStarted((d) => { going.add(d.id); this.#sessions.add(going); });
    ses.webRequest.onCompleted(ended);
    ses.webRequest.onErrorOccurred((d) => { if (going.has(d.id)) this.#cutAt = this.now(); ended(d); });
  }
  get going(): number { let n = 0; for (const s of this.#sessions) n += s.size; return n; }
  /** None is going out, and none was cut off just now: that one's memory may still be read for a moment. */
  get still(): boolean { return this.going === 0 && this.now() - this.#cutAt >= SETTLE_MS; }
}

interface Clock { now(): number; later(fn: () => void, ms: number): void }
const clock: Clock = { now: Date.now, later: (fn, ms) => void setTimeout(fn, ms) };

/** `done` once no answer has gone out for `SETTLE_MS`, or after `LONGEST_MS`; told how long it took and whether one was still going. */
export function onceSent(going: () => number, done: (ms: number, left: number) => void, c: Clock = clock): void {
  const began = c.now();
  let since: number | undefined;
  const look = () => {
    const now = c.now(), left = going();
    since = left > 0 ? undefined : since ?? now;
    if ((since !== undefined && now - since >= SETTLE_MS) || now - began >= LONGEST_MS) done(now - began, left); else c.later(look, LOOK_MS);
  };
  look();
}

export interface LeavingWindow { isDestroyed(): boolean; destroy(): void }
export interface LeavingApp { exit(code: number): void; on?(event: "will-quit", fn: (e: { preventDefault(): void }) => void): unknown }

/** The one end of an app: `exit` ends it, and a quit that Electron carries out itself (a logout, an update's install) comes past here too. */
export class Leaving {
  #ending = false;
  constructor(private readonly o: { app: LeavingApp; answers: Pick<Answers, "going" | "still">; windows(): LeavingWindow[]; log(line: string): void; clock?: Clock }) {
    // Electron has closed the windows by then and would end the app now, also in the middle of a wait.
    o.app.on?.("will-quit", (e) => {
      if (!this.#ending && o.answers.still) return;
      e.preventDefault();
      if (!this.#ending) this.#wait(0);
    });
  }
  /** It waits for its last answers: that its windows closed asks for nothing more. */
  get ending(): boolean { return this.#ending; }

  exit(code = 0): void {
    if (this.#ending) return;
    const windows = this.o.windows().filter((w) => !w.isDestroyed());
    if (windows.length === 0 && this.o.answers.still) return this.o.app.exit(code);
    this.#ending = true;
    for (const w of windows) w.destroy();
    this.#wait(code);
  }

  #wait(code: number): void {
    this.#ending = true;
    const n = this.o.answers.going;
    onceSent(() => this.o.answers.going, (ms, left) => {
      if (n > 0 || left > 0) this.o.log(`leaving: ${n} answer(s) to the app's pages were still going out; ${left === 0 ? "stopped" : `${left} still are`} after ${ms} ms`);
      this.o.app.exit(code);
    }, this.o.clock);
  }
}
