// HOW OFTEN THE ENGINE IS STARTED ANEW WHEN IT KEEPS ENDING WHILE IT ANSWERS. A start reads the whole model, and a session asks again by itself for
// minutes. So the engine's own ends are counted, where they happen: not when a chat asks, for a chat may find an engine that has just died still ready, and
// one that waits in the runtime's line starts it again without asking here (2026-12-30: a fourth start with two chats).
//
//   * An end counts when the process went by itself after it was given to a turn. One that is stopped, or that never came up, doesn't.
//   * A whole answer begins the count anew, and so does a while without an end.
//   * At the most the next start is refused, and each chat whose answer broke off hears so once. After that a message begins anew.
import type { ChildProcess } from "node:child_process";
import { LocalEngineError } from "@waifucave/clover-provider-runtime";

/** Said in place of a further start (the agent SDK's door says the same of the one before). */
export const STOPPED_TEXT = "The local model stopped while it was answering.";

export class EngineStarts {
  readonly #most: number;
  /** An end this long ago has nothing to do with the next. */
  readonly #forgetMs: number;
  #ended = 0;
  #last = 0;
  #refused = false;
  /** The process now, and whether a turn has had it. */
  #now: { used: boolean } = { used: false };
  /** The chats whose answer broke off and who haven't heard that it is no use. */
  readonly #broken = new Set<string | undefined>();

  constructor(most: number, forgetMs: number) { this.#most = most; this.#forgetMs = forgetMs; }

  /** Every start of the process goes through here, whoever asked for it. */
  start(launch: () => ChildProcess): ChildProcess {
    if (this.#keepsEnding()) { this.#refused = true; throw this.#why(); }
    const mine = (this.#now = { used: false });
    const child = launch();
    child.once("exit", () => {
      if (child.killed || !mine.used) return;
      this.#ended = this.#recent() ? this.#ended + 1 : 1;
      this.#last = Date.now();
    });
    return child;
  }

  /** A chat asks. Refused where another chat's asking has already shown that it is no use. */
  asks(chat: string | undefined): void {
    if (!this.#refused) return;
    if (this.#keepsEnding() && this.#broken.has(chat)) throw this.#why();
    this.#anew();
  }

  /** It has the engine for its turn. */
  has(): void { this.#now.used = true; }

  /** The turn is over; `whole`: its answer came to its end. */
  over(chat: string | undefined, whole: boolean): void { if (whole) this.#anew(); else this.#broken.add(chat); }

  /** It has heard that it is no use. */
  told(chat: string | undefined): void { this.#broken.delete(chat); }

  #recent(): boolean { return Date.now() - this.#last < this.#forgetMs; }
  #keepsEnding(): boolean { return this.#ended >= this.#most && this.#recent(); }
  #why(): LocalEngineError { return new LocalEngineError("stopped", STOPPED_TEXT); }
  #anew(): void { this.#ended = 0; this.#refused = false; this.#broken.clear(); }
}
