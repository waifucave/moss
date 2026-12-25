// The apps' own pages come from the app itself (`protocol.handle`), and Electron (45.2.3; the same in its newest) sends such an answer by lending a thread of its
// own the answer's memory, for as long as the page takes it in (`NodeStreamLoader`: electron/electron#55988). The app's end frees that memory first, so an app that
// ends while an answer is still going out can crash there: SIGBUS on a Mac, SIGSEGV on Linux, 0xC0000005 on Windows, with no report from the system. A logout, a
// Quit or an update just as a window loads its pages is enough.
//
// So every way out looks whether an answer is still going out. None is, nearly always: the app ends at once. Else its windows go first (nobody takes the answers in
// any more, and each stops), and the app ends once they have, some milliseconds later, never more than `LONGEST_MS`.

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
  watch(ses: AnsweringSession): void {
    const going = new Set<number>(), ended = (d: Request) => { going.delete(d.id); if (going.size === 0) this.#sessions.delete(going); };
    ses.webRequest.onResponseStarted((d) => { going.add(d.id); this.#sessions.add(going); });
    ses.webRequest.onCompleted(ended);
    ses.webRequest.onErrorOccurred(ended);
  }
  get going(): number { let n = 0; for (const s of this.#sessions) n += s.size; return n; }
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

export interface LeavingWindow { isDestroyed(): boolean; destroy(): void; webContents: { isLoading(): boolean } }
export interface LeavingApp { exit(code: number): void; on?(event: "will-quit", fn: (e: { preventDefault(): void }) => void): unknown }

/** The one end of an app: `exit` ends it, and a quit that Electron carries out itself (a logout, an update's install) comes past here too. */
export class Leaving {
  #ending = false;
  constructor(private readonly o: { app: LeavingApp; answers: Pick<Answers, "going">; windows(): LeavingWindow[]; log(line: string): void; clock?: Clock }) {
    // Electron has closed the windows by then and would end the app now.
    o.app.on?.("will-quit", (e) => {
      if (this.#ending || o.answers.going === 0) return;
      e.preventDefault();
      this.#wait(0);
    });
  }
  /** It waits for its last answers: that its windows closed asks for nothing more. */
  get ending(): boolean { return this.#ending; }

  exit(code = 0): void {
    if (this.#ending) return;
    const windows = this.o.windows().filter((w) => !w.isDestroyed());
    // (A page that loads may have asked for something whose answer hasn't begun.)
    if (this.o.answers.going === 0 && !windows.some((w) => w.webContents.isLoading())) return this.o.app.exit(code);
    this.#ending = true;
    for (const w of windows) w.destroy();
    this.#wait(code);
  }

  #wait(code: number): void {
    this.#ending = true;
    const n = this.o.answers.going;
    onceSent(() => this.o.answers.going, (ms, left) => {
      this.o.log(`leaving: ${n} answer(s) to the app's pages were still going out; ${left === 0 ? "stopped" : `${left} still are`} after ${ms} ms`);
      this.o.app.exit(code);
    }, this.o.clock);
  }
}
