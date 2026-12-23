// A turn of an agent, said aloud while it is being written: each finished sentence as soon as there is one, in the order they were written.
//
// What is one sentence and then a tool is a step on the way ("Let me look."), not the answer, and isn't said: a text begins to sound with its second sentence, or
// when the turn ends. Only where the person asked aloud (`remarks`) the first step is said, so that he hears at once that he was heard.
import { sentences, Spoken } from "./spoken";
import { wordsIn } from "./words";

/** One voice's utterance, which its words are added to as they come. */
export interface Utterance { say(text: string): void; end(): void }

export interface AloudOptions {
  /** Begins an utterance. `next`: it waits for the one before it in this turn, instead of taking its place. */
  open(next: boolean): Utterance;
  language?: string;
  remarks?: boolean;
}
export interface Asked { question: string; options?: readonly { label: string }[] }

/** How long a card stands before it is said: many are answered at once, by a rule or by the reviewer. */
const CARD_MS = 700;

export class Aloud {
  #raw = "";
  #spoken: Spoken;
  /** Said by nobody yet. */
  #held = "";
  #now: Utterance | undefined;
  #any = false;
  #over = false;
  readonly #cards = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #o: AloudOptions;

  constructor(o: AloudOptions) {
    this.#o = o;
    this.#spoken = new Spoken(o.language);
  }

  /** An event of the session's main thread, as `follow` tells it. */
  hear(e: Record<string, unknown>): void {
    if (this.#over) return;
    const id = String(e.callId);
    if (e.type === "assistant_delta" && typeof e.delta === "string") this.#write(e.delta);
    else if (e.type === "assistant_message" && typeof e.text === "string") this.#written(e.text);
    // A step: the one sentence before it was only on the way to it.
    else if (e.type === "tool_call") { this.#close(); this.#held = ""; }
    else if (typeof e.childSessionId === "string") return;
    else if (e.type === "question_asked" && Array.isArray(e.questions)) this.#aside((e.questions as Asked[]).map(({ question, options = [] }) => [question, ...options.map((o) => `${o.label}.`)].join("\n")).join("\n"));
    else if (e.type === "approval_requested") this.#cards.set(id, setTimeout(() => { this.#cards.delete(id); this.#aside(wordsIn(this.#o.language)?.card ?? ""); }, CARD_MS));
    else if (e.type === "approval_resolved") { clearTimeout(this.#cards.get(id)); this.#cards.delete(id); }
  }

  /** The turn is over; what it ended with is its answer. */
  end(answered: boolean): void {
    if (this.#over) return;
    if (answered) { this.#take(this.#spoken.end()); if (this.#held.trim() !== "") this.#sound(); }
    this.#close();
    this.#over = true;
    for (const t of this.#cards.values()) clearTimeout(t);
  }

  #write(more: string): void {
    this.#raw += more;
    this.#take(this.#spoken.push(more));
  }

  /** The text as it was kept. Whatever of it wasn't told while it was written comes now. */
  #written(text: string): void {
    if (text.startsWith(this.#raw)) this.#write(text.slice(this.#raw.length));
    else if (this.#now === undefined) { this.#spoken = new Spoken(this.#o.language); this.#held = ""; this.#take(this.#spoken.push(text)); }
    this.#take(this.#spoken.end());
    this.#raw = "";
    this.#spoken = new Spoken(this.#o.language);
    if (this.#now !== undefined) this.#close();
    else if (this.#held.trim() !== "") {
      this.#held = `${this.#held.trimEnd()}\n`;
      if (this.#ripe()) { this.#sound(); this.#close(); }
    }
  }

  #ripe(): boolean {
    return sentences(this.#held) >= (this.#o.remarks === true && !this.#any ? 1 : 2);
  }

  #take(text: string): void {
    if (text === "") return;
    if (this.#now !== undefined) return this.#now.say(text);
    this.#held += text;
    if (this.#ripe()) this.#sound();
  }

  #sound(): void {
    this.#now = this.#o.open(this.#any);
    this.#any = true;
    this.#now.say(this.#held);
    this.#held = "";
  }

  #close(): void {
    this.#now?.end();
    this.#now = undefined;
  }

  /** Something the person is asked: he hears it, and answers it on the screen. */
  #aside(text: string): void {
    if (this.#over || text.trim() === "") return;
    if (this.#held.trim() !== "") this.#sound();
    this.#close();
    this.#held = text;
    this.#sound();
    this.#close();
  }
}

/** A text on its way to a voice: whoever speaks it takes the sentences that are finished, as many as there are, each time it is done with the ones before. */
export class Sentences implements Utterance, AsyncIterable<string> {
  #text = "";
  #ended = false;
  #wake: (() => void) | undefined;

  say(text: string): void {
    if (this.#ended) return;
    this.#text += text;
    this.#wake?.();
  }

  end(): void {
    this.#ended = true;
    this.#wake?.();
  }

  /** What can be spoken now: up to the last finished sentence, or all of it at the end. */
  #ready(): string {
    let at = this.#text.length;
    if (!this.#ended) for (at = 0; ; ) {
      const next = /[.!?…]+["')»”’]*\s|[。！？]|\n/g;
      next.lastIndex = at;
      if (next.exec(this.#text) === null) break;
      at = next.lastIndex;
    }
    const out = this.#text.slice(0, at);
    this.#text = this.#text.slice(at);
    return out.trim();
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<string> {
    for (;;) {
      const text = this.#ready();
      if (text !== "") { yield text; continue; }
      if (this.#ended) return;
      await new Promise<void>((r) => { this.#wake = r; });
    }
  }
}
