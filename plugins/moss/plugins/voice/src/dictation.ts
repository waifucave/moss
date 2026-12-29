// A dictation: the microphone from the press that starts it to the press that ends it, cut into phrases at the pauses (`phrases.ts`), each sent to the host half
// to be written down and put where the cursor is, in the order they were spoken. Nothing is sent to anybody: the words are the person's to read and change.
//
// It ends at his press, at Escape, when the microphone goes away, after a minute in which nothing was said, and at ten minutes (the device's longest turn). What
// was said until then is still written down. `drop` ends it with nothing more written (its box went away).
import { Phrases } from "./phrases";
import type { PcmHandle, PcmSource } from "./recorder";

/** Nothing said for this long: the microphone doesn't stay open for nobody. */
export const QUIET_LIMIT_MS = 60_000;
/** The device's longest turn is ten minutes. */
export const DICTATION_LIMIT_MS = 595_000;

export interface PhraseWriter {
  write(pcm: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort(why?: unknown): Promise<void>;
}
export interface DictationWorld {
  source: PcmSource;
  /** The microphone's turn on this device. */
  take(): Promise<{ done(): Promise<void> | void; lost?: Promise<unknown> }>;
  open(utterance: string): Promise<PhraseWriter>;
  heard(utterance: string): Promise<{ text?: string; note?: string }>;
  /** Puts the words where the cursor is. */
  insert(words: string): void;
  /** `listening`, then `hearing` while the last words are written down, then `idle`, with why when something went wrong. */
  changed(phase: "listening" | "hearing" | "idle", note?: string): void;
  words: { refused: string; quiet: string; long: string };
  /** One line, as it may stand in the box. */
  plain(raw: string): string;
  id(): string;
}

export class Dictation {
  #handle: PcmHandle | undefined;
  #turn: { done(): Promise<void> | void } | undefined;
  #phrases: Phrases;
  /** The phrase being spoken: its pieces wait for its stream to open. */
  #now: { id: string; writer: Promise<PhraseWriter>; written: Promise<void> } | undefined;
  /** The phrases before, written down one after the other. */
  #before: Promise<void> = Promise.resolve();
  #over = false;
  #dropped = false;
  #note: string | undefined;
  #limit: ReturnType<typeof setTimeout> | undefined;
  constructor(private readonly w: DictationWorld) {
    this.#phrases = new Phrases({ begin: () => this.#begin(), piece: (p) => this.#piece(p), end: () => this.#end() });
  }

  async start(): Promise<void> {
    this.w.changed("listening");
    this.w.insert("");
    try {
      const turn = await this.w.take();
      if (this.#over) return void turn.done();
      this.#turn = turn;
      void turn.lost?.then(() => this.stop(), () => undefined);
      const handle = await this.w.source({
        chunk: (pcm) => {
          if (this.#over) return;
          this.#phrases.push(pcm);
          if (this.#phrases.silence >= QUIET_LIMIT_MS) this.stop(this.w.words.quiet);
        },
        end: () => this.stop(),
      });
      if (this.#over) return handle.stop();
      this.#handle = handle;
      this.#limit = setTimeout(() => this.stop(this.w.words.long), DICTATION_LIMIT_MS);
    } catch {
      // He had stopped it before.
      if (this.#over) return;
      this.#over = true;
      this.#close();
      this.w.changed("idle", this.w.words.refused);
    }
  }

  /** The microphone closes; what was said is still written down. */
  stop(note?: string): void {
    if (this.#over) return;
    this.#over = true;
    if (note !== undefined) this.#note = note;
    this.#close();
    this.#phrases.finish();
    this.w.changed("hearing");
    void this.#before.then(() => { if (!this.#dropped) this.w.changed("idle", this.#note); });
  }

  drop(): void {
    this.#dropped = true;
    this.#over = true;
    this.#close();
    void this.#now?.writer.then((x) => x.abort("the dictation's box went away")).catch(() => undefined);
    this.#now = undefined;
  }

  #close(): void {
    clearTimeout(this.#limit);
    this.#handle?.stop();
    this.#handle = undefined;
    void Promise.resolve(this.#turn?.done()).catch(() => undefined);
    this.#turn = undefined;
  }

  #begin(): void {
    const id = this.w.id();
    const writer = this.w.open(id);
    writer.catch(() => undefined);
    this.#now = { id, writer, written: Promise.resolve() };
  }

  #piece(pcm: Uint8Array): void {
    const p = this.#now;
    if (p === undefined) return;
    p.written = p.written.then(async () => (await p.writer).write(pcm));
    p.written.catch(() => undefined);
  }

  #end(): void {
    const p = this.#now;
    this.#now = undefined;
    if (p === undefined) return;
    // Heard at once, put into the box in the order spoken.
    const heard = (async () => {
      await p.written;
      await (await p.writer).close();
      return this.w.heard(p.id);
    })().catch((err: unknown) => ({ note: err instanceof Error ? err.message : String(err) }) as { text?: string; note?: string });
    this.#before = this.#before.then(async () => {
      const r = await heard;
      if (this.#dropped) return;
      const words = typeof r.text === "string" ? this.w.plain(r.text) : "";
      if (words !== "") this.w.insert(words);
      // A cough written down as nothing isn't a mistake to tell him; a refusal is, and the next phrase would meet it too.
      else if (typeof r.note === "string") {
        this.#note = r.note;
        this.stop();
      }
    });
  }
}
