// What a hold of MOSS's own microphone records (spec §6.6, item 113): the background part takes the device's microphone turn, opens the microphone and streams
// the recording to its host half, for the bot the hold names. Nothing here sends a message: the host half answers the words to MOSS, which sends them.
import type { PcmHandle, PcmSource } from "./recorder";

/** The hold's own words, when it came to nothing. */
export interface BotHoldWords { refused: string; denied: string; cut: string; tooLong: string }
export interface BotHoldDeps {
  source: PcmSource;
  /** The device's microphone turn; `done` lets it go. */
  take(bot: string): Promise<{ done(): unknown }>;
  /** The recording's stream to the host half, under the hold's id. */
  open(id: string, bot: string): Promise<{ write(piece: Uint8Array): Promise<void>; close(): Promise<void>; abort(why?: unknown): Promise<void> }>;
  /** Why the hold recorded nothing, for the host half to answer with. */
  failed(id: string, why: string): void;
  words: BotHoldWords;
  /** The longest a hold may last: the host half cuts it at a minute, and the microphone closes with it. */
  limitMs: number;
}

interface Hold { id: string; over: boolean; end?: (sent: boolean) => void }

/** One hold at a time: `down` begins it, `up` keeps what was said, `cancel` throws it away. The microphone is closed at each end. */
export class BotHold {
  #now: Hold | undefined;
  constructor(private readonly d: BotHoldDeps) {}

  get recording(): boolean {
    return this.#now !== undefined;
  }

  down(id: string, bot: string): void {
    this.cancel();
    const hold: Hold = { id, over: false };
    this.#now = hold;
    void this.#record(hold, bot);
  }

  up(id: string): void {
    if (this.#now?.id === id) this.#end(this.#now, true);
  }

  /** `id`: that hold alone; without it, whichever is on. */
  cancel(id?: string): void {
    if (this.#now !== undefined && (id === undefined || this.#now.id === id)) this.#end(this.#now, false);
  }

  #end(hold: Hold, sent: boolean): void {
    if (hold.over) return;
    hold.over = true;
    if (this.#now === hold) this.#now = undefined;
    hold.end?.(sent);
  }

  async #record(hold: Hold, bot: string): Promise<void> {
    let sent = false;
    let ended!: () => void;
    const over = new Promise<void>((done) => { ended = done; });
    hold.end = (s) => { sent = s; ended(); };
    let turn: { done(): unknown } | undefined;
    let out: Awaited<ReturnType<BotHoldDeps["open"]>> | undefined;
    let mic: PcmHandle | undefined;
    let limit: ReturnType<typeof setTimeout> | undefined;
    const fail = (why: string): void => { this.d.failed(hold.id, why); this.#end(hold, false); };
    try {
      turn = await this.d.take(bot);
      if (!hold.over) out = await this.d.open(hold.id, bot);
      if (!hold.over && out !== undefined) {
        const to = out;
        limit = setTimeout(() => fail(this.d.words.tooLong), this.d.limitMs);
        const opened = this.d.source({
          chunk: (pcm) => void to.write(pcm).catch(() => { if (!hold.over) fail(this.d.words.cut); }),
          // The device went away: what was said until then counts, as when he lets go.
          end: () => this.#end(hold, true),
        });
        // Let go while the system still asks for the microphone: it is closed as soon as it opens.
        const first = await Promise.race([opened, over]);
        if (first === undefined) void opened.then((m) => m.stop(), () => undefined);
        else mic = first;
      }
      await over;
    } catch (err) {
      fail((err as { name?: unknown } | null)?.name === "NotAllowedError" ? this.d.words.denied : this.d.words.refused);
    } finally {
      clearTimeout(limit);
      mic?.stop();
      if (sent) await out?.close().catch(() => undefined);
      else await out?.abort("the hold ended without a release").catch(() => undefined);
      await Promise.resolve(turn?.done()).catch(() => undefined);
    }
  }
}
