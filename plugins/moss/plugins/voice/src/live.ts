// A recording handed to a listener while it is still being spoken: its entry's `live` handler, called with each new piece in turn (`{ take, audio, format,
// language? }`), answers `{ text }`, the words of this recording so far. The last call carries `end: true` and answers all of them; `drop: true` says the
// recording was thrown away. One call at a time, at most five a second, so a slow listener gets longer pieces and never a queue.
//
// Live words are an extra: when any of those calls fails, the recording goes to the entry's `listen` whole, as if there were no `live`.

/** The least sound a call carries: 200 ms of 16 kHz 16-bit mono. */
export const LIVE_PIECE = 6_400;

export interface LivePiece { audio: Uint8Array; end?: true; drop?: true }

export class LiveTake {
  #waiting: Uint8Array[] = [];
  #held = 0;
  #busy: Promise<void> | undefined;
  #failed = false;
  #over = false;
  constructor(private readonly o: { call(piece: LivePiece): Promise<unknown>; /** The words so far, each time they change. */ said(text: string): void; failed(why: unknown): void }) {}

  push(audio: Uint8Array): void {
    if (this.#failed || this.#over) return;
    this.#waiting.push(audio);
    this.#held += audio.length;
    this.#busy ??= this.#run().finally(() => { this.#busy = undefined; });
  }

  /** All the words, or undefined when the listener failed at it. */
  async end(): Promise<string | undefined> {
    this.#over = true;
    await this.#busy;
    if (this.#failed) return undefined;
    try {
      const text = ((await this.o.call({ audio: this.#take(), end: true })) as { text?: unknown } | undefined)?.text;
      if (typeof text === "string") return text;
      throw new Error("it answered no words");
    } catch (err) {
      this.#fail(err);
      return undefined;
    }
  }

  drop(): void {
    if (this.#over) return;
    this.#over = true;
    if (!this.#failed) void this.o.call({ audio: new Uint8Array(0), drop: true }).catch(() => undefined);
  }

  #take(): Uint8Array {
    const all = new Uint8Array(this.#held);
    let at = 0;
    for (const w of this.#waiting) { all.set(w, at); at += w.length; }
    this.#waiting = [];
    this.#held = 0;
    return all;
  }

  async #run(): Promise<void> {
    let last = "";
    while (!this.#failed && !this.#over && this.#held >= LIVE_PIECE) {
      try {
        const text = ((await this.o.call({ audio: this.#take() })) as { text?: unknown } | undefined)?.text;
        if (typeof text === "string" && text !== last && !this.#over) this.o.said((last = text));
      } catch (err) {
        this.#fail(err);
      }
    }
  }

  #fail(err: unknown): void {
    if (this.#failed) return;
    this.#failed = true;
    this.#waiting = [];
    this.#held = 0;
    this.o.failed(err);
    void this.o.call({ audio: new Uint8Array(0), drop: true }).catch(() => undefined);
  }
}
