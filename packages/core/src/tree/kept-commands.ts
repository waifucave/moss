// A background command of another environment's session, kept while the link to that environment is down (`tool.run` with `keep: true`).
// The holder's side: what the command printed (the newest `KEPT_OUTPUT_MAX` characters), how it ended, and how long it waits for its caller.
//
// * The link drops: the command goes on here. Its caller reads on with `tool.follow` once the link is back, from the first piece it hasn't had.
// * It waits `KEPT_AWAY_MS` for a caller that is away, and `KEPT_BACK_MS` for one whose link is up and that doesn't ask for it: its engine was
//   started again, or it has the end already. Then it is stopped and forgotten. A caller that is no longer paired is not waited for at all.
// * Kept in memory: an engine that starts again here has no such command, and says so (`known: false`).

/** The most output kept for a caller that isn't reading, in characters. */
export const KEPT_OUTPUT_MAX = 4 * 1024 * 1024;
/** How long a caller that is out of reach is waited for. */
export const KEPT_AWAY_MS = 12 * 3_600_000;
/** How long one whose link is up, and that doesn't read on, is waited for. */
export const KEPT_BACK_MS = 2 * 60_000;
/** How long one `tool.follow` waits when there is nothing new. */
export const FOLLOW_WAIT_MS = 20_000;
/** The most output one answer carries, in characters and in pieces. */
const PAGE_MAX = 512 * 1024, PIECES_MAX = 10_000;
/** How often a caller that is away is looked at: whether it is still one of the person's. */
const LOOK_MS = 60_000;

export type Stream = "stdout" | "stderr";
export type CommandAnswer = { output: unknown; isError: boolean };
export interface Followed { known: true; pieces: { chunk: string; stream: Stream }[]; next: number; dropped?: number; end?: CommandAnswer }

export interface KeptTimes { awayMs?: number; backMs?: number; waitMs?: number }

export class KeptCommand {
  readonly #o: KeptTimes & { up(): boolean; paired(): boolean; drop(): void };
  #pieces: { chunk: string; stream: Stream }[] = [];
  /** The number of the oldest piece kept, and the characters of those that went. */
  #first = 0;
  #gone: { n: number; chars: number }[] = [];
  #chars = 0;
  #end: CommandAnswer | undefined;
  #news = new Set<() => void>();
  #reading = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;

  /** `up`: the caller's link is up; `paired`: it is still one of the person's; `drop`: stop the command and forget it. */
  constructor(o: KeptTimes & { up(): boolean; paired(): boolean; drop(): void }) {
    this.#o = o;
  }

  get ended(): boolean { return this.#end !== undefined; }

  /** One piece of output; its number. */
  push(chunk: string, stream: Stream): number {
    const n = this.#first + this.#pieces.length;
    this.#pieces.push({ chunk, stream });
    this.#chars += chunk.length;
    while (this.#chars > KEPT_OUTPUT_MAX && this.#pieces.length > 1) {
      const old = this.#pieces.shift()!;
      this.#chars -= old.chunk.length;
      this.#gone.push({ n: this.#first++, chars: old.chunk.length });
      // Far back they are one number: how much there was before.
      if (this.#gone.length > PIECES_MAX) { const [a, b] = this.#gone.splice(0, 2); this.#gone.unshift({ n: b!.n, chars: a!.chars + b!.chars }); }
    }
    this.#tell();
    return n;
  }

  end(answer: CommandAnswer): void {
    this.#end = answer;
    this.#tell();
    this.wait();
  }

  #tell(): void {
    for (const fn of [...this.#news]) fn();
  }

  /** What came from piece `next` on; waits a while when there is nothing. */
  async read(next: number): Promise<Followed> {
    this.#reading++;
    clearTimeout(this.#timer);
    try {
      if (this.#first + this.#pieces.length <= next && this.#end === undefined) {
        await new Promise<void>((done) => {
          const fin = () => { clearTimeout(t); this.#news.delete(fin); done(); };
          const t = setTimeout(fin, this.#o.waitMs ?? FOLLOW_WAIT_MS);
          this.#news.add(fin);
        });
      }
      const dropped = this.#gone.reduce((sum, g) => (g.n >= next ? sum + g.chars : sum), 0);
      const from = Math.max(0, next - this.#first);
      const pieces: Followed["pieces"] = [];
      for (let i = from, size = 0; i < this.#pieces.length && pieces.length < PIECES_MAX; i++) {
        size += this.#pieces[i]!.chunk.length;
        if (size > PAGE_MAX && pieces.length > 0) break;
        pieces.push(this.#pieces[i]!);
      }
      const at = this.#first + from + pieces.length;
      return { known: true, pieces, next: at, ...(dropped > 0 ? { dropped } : {}), ...(this.#end !== undefined && at >= this.#first + this.#pieces.length ? { end: this.#end } : {}) };
    } finally {
      this.#reading--;
      this.wait();
    }
  }

  /** Nobody reads now (the link moved, a read was answered, the command ended): how long it is waited for starts here. */
  wait(): void {
    clearTimeout(this.#timer);
    // (A read still out when the link went down is nobody's: its end comes here again.)
    if (this.#reading > 0 && this.#o.up()) return;
    const until = Date.now() + (this.#o.up() ? this.#o.backMs ?? KEPT_BACK_MS : this.#o.awayMs ?? KEPT_AWAY_MS);
    const look = () => {
      if (!this.#o.paired() || Date.now() >= until) return this.#o.drop();
      this.#timer = setTimeout(look, Math.max(1, Math.min(LOOK_MS, until - Date.now())));
      (this.#timer as { unref?: () => void }).unref?.();
    };
    look();
  }

  close(): void {
    clearTimeout(this.#timer);
    this.#tell();
  }
}
