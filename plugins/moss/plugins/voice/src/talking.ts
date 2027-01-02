// A talk with a session, aloud: what the person says goes to it as their message, and what its agent writes is spoken while it is written. The agent is the
// person's own, a chat's, a coding session's or a bot's alike; the conversation's provider hears and speaks.
//
//   Two kinds of provider. One speaks the agent's own words (`agent`). The other talks by itself (`itself`) and hands work over: the person's words since the last
//   time go to the agent, with what the voice asks for beside them, and it retells the answer.
//
//   Talked over, the sound stops at once, and what wasn't heard goes to the agent with the person's next message, as a fact.
//
//   A question or a card is said aloud and answered on the screen: nothing said here answers one.
import type { Unsubscribe } from "@waifucave/moss-plugin-sdk";
import { Aloud } from "./aloud";
import { CUT, EVENT, frame, frames, SOUND } from "./frames";

type Event = Record<string, unknown> & { type: string };
type Line = { who: "person" | "voice"; text: string };
export interface AnswerPiece { answer: string; ask?: string; text?: string; flush?: true; end?: true; drop?: true }
export interface Said { text: string; cut?: { heard?: string; unheard?: string }; through?: { asks: string; said?: string } }

/** What a conversation cost, as far as that is known: a nothing its provider didn't count itself isn't. */
const costOf = (end: Event): number | undefined => (typeof end.costUsd !== "number" || (end.costUsd === 0 && end.exact !== true) ? undefined : end.costUsd);

/** What the window can show of it: the whole state, each time it changes. */
export interface TalkState {
  phase: "starting" | "listening" | "thinking" | "speaking" | "over";
  /** The newest words, as far as they are known. */
  words?: Line;
  /** In a sentence for the person: why it ended, or what didn't work while it goes on. */
  why?: string;
  /** The person switched their microphone off: nothing is heard, and the talk goes on. */
  muted?: true;
  /** Off only because nobody has said yet how it was: the talk was on before this host half. */
  unsure?: true;
  /** What the conversation itself has cost so far, without the agent's work. */
  costUsd?: number;
  /** One of its conversations is over and nobody knows what it cost: its model has no price here. */
  unpriced?: true;
}

export interface TalkingDeps {
  /** Once per provider conversation, including one whose final word comes after Stop. */
  charged?(name: string, cost: unknown): void;
  provider: {
    /** `again`: the same conversation, whose stream ended before it did. */
    open(name: string, again: boolean): Promise<Pick<ReadableStream<Uint8Array>, "getReader">>;
    hear(name: string, audio: Uint8Array): Promise<unknown>;
    answer(name: string, piece: AnswerPiece): Promise<unknown>;
    /** The voice stops speaking now. */
    hush(name: string): Promise<unknown>;
    stop(name: string): Promise<unknown>;
    /** It takes nothing but the answer to what it asked for: what the agent says by itself is only written. */
    onlyAsked?(): boolean;
  };
  /** To the player: frames of sound and cuts. */
  sound(frame: Uint8Array): void;
  /** Sends what was said to the session. */
  say(words: Said): Promise<unknown>;
  /** The session's main thread from now on. */
  follow(listener: (e: Record<string, unknown>) => void): Unsubscribe;
  state(s: TalkState): void;
  /** It is over by itself: the time of its provider aside, which begins it anew. */
  over(why?: string): void;
  language?: string;
  log(line: string): void;
  now?(): number;
  /** When a stream is taken up anew (`RENEW_MS`). */
  renewMs?: number;
  /** The talk was on before this host half: its microphone is off until it is known that it was on (`stays`), or the person presses. */
  takenUp?: true;
  /** How long the last word of a conversation that is over is waited for, and before a provider that didn't take the end is told again. */
  lastWordMs?: number;
  againMs?: number;
}

/** How long a message waits for the word on what was heard of the answer it cut off. */
const RECEIPT_MS = 700;
/** Sound that waits longer than this for a slow provider is let go from the front: 2 s of 24 kHz 16-bit mono. */
const HELD_MAX = 2 * 48_000;
/** The platform ends a stream after ten minutes at the most, with what is on its way in it. It is taken up anew before that, so that nothing is. */
const RENEW_MS = 9 * 60_000;
/** So many streams in a row that broke off with nothing in them: it doesn't come back. */
const EMPTY_MAX = 3;
/** A conversation that lasted less than this doesn't begin anew. */
const TOO_SHORT_MS = 5_000;
/** The last word says what it cost. Whoever reads no longer lets a conversation go, whatever became of the word to end it. */
const LAST_WORD_MS = 5_000;
const AGAIN_MS = 1_000, STOP_TRIES = 3;
const CUT_MAX = 2_000;
const EMPTY = "The agent ended its turn without an answer.", FAILED = "The agent couldn't finish: something went wrong. The screen says what.";

/** What was asked, and in which conversation: another one knows nothing of it. */
interface Ask { id: string; of: string }
interface Turn { name: string; ask?: Ask; aloud: Aloud; /** Some of it went to the voice. */ said: boolean; asked: boolean }

export class Talking {
  #name = "";
  #count = 0;
  #over = false;
  #ready = false;
  #itself = false;
  /** What the provider said is asked and hasn't become a message in the session yet, in order. */
  readonly #asks: Ask[] = [];
  /** The message that was said is in the session, and its turn hasn't begun. */
  #next: { ask?: Ask } | undefined;
  #turn: Turn | undefined;
  /** The answers the voice is still busy with, by name; those that are over keep collecting what they would have said. */
  readonly #open = new Set<string>();
  readonly #cutOff = new Set<string>();
  #cut: { heard?: string; unheard?: string } | undefined;
  #receipt: (() => void) | undefined;
  #stopped = false;
  #state: TalkState = { phase: "starting" };
  #spent = 0;
  #unpriced = false;
  #off: Unsubscribe | undefined;
  readonly #pieces: AnswerPiece[] = [];
  #giving = false;
  /** There is a conversation that takes answers. */
  #takes = false;
  /** What a conversation that reached its time hadn't said. */
  readonly #left: { name: string; rest: string }[] = [];
  #held: Uint8Array[] = [];
  #heldSize = 0;
  #hearing = false;

  /** What reads the conversation now, the timer that takes it up anew, and the one that stops reading once it is over. */
  #reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  #renew: ReturnType<typeof setTimeout> | undefined;
  #last: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly d: TalkingDeps) {
    if (d.takenUp === true) this.#state = { phase: "starting", muted: true, unsure: true };
  }

  /** Runs until the talk is over. */
  async run(): Promise<void> {
    const now = this.d.now ?? Date.now;
    this.#off = this.d.follow((e) => { if (!this.#over) this.#hear(e); });
    let again = false, began = now(), empty = 0;
    let next: ReturnType<TalkingDeps["provider"]["open"]> | undefined;
    this.#name = this.#named();
    this.#show({ phase: "starting" });
    while (!this.#over) {
      let stream: Awaited<NonNullable<typeof next>>;
      try {
        stream = await (next ?? this.d.provider.open(this.#name, again));
      } catch (err) {
        return this.#end((err instanceof Error ? err.message : String(err)).slice(0, 300));
      }
      next = undefined;
      // Ended while it opened: what it was told then may have come before there was a conversation.
      if (this.#over) void this.#letGo();
      this.#takes = true;
      void this.#hand();
      if (!this.#over) this.#renew = setTimeout(() => {
        const taken = this.d.provider.open(this.#name, true);
        next = taken;
        taken.catch(() => { if (next === taken) next = undefined; });
      }, this.d.renewMs ?? RENEW_MS);
      const { end, frames: had } = await this.#read(stream);
      if (end || this.#over) this.d.charged?.(this.#name, end === undefined ? undefined : costOf(end));
      clearTimeout(this.#renew);
      if (this.#over || end !== undefined || (!had && empty + 1 >= EMPTY_MAX)) {
        void (next as ReturnType<TalkingDeps["provider"]["open"]> | undefined)?.then((s) => s.getReader().cancel()).catch(() => undefined);
        next = undefined;
      }
      if (this.#over) {
        // What the last conversation cost is known once its provider let go of it.
        if (end !== undefined) { this.#cost(end); this.#show({}); }
        return;
      }
      // The stream ended, or broke off; the conversation didn't.
      if (end === undefined) {
        empty = had ? 0 : empty + 1;
        if (empty >= EMPTY_MAX) {
          this.d.charged?.(this.#name, undefined);
          return this.#end("The connection to the voice broke off. Try again.");
        }
        again = true;
        continue;
      }
      next = undefined;
      this.#cost(end);
      if (end.why !== "time" || now() - began < TOO_SHORT_MS) return this.#end(typeof end.said === "string" ? end.said : undefined, true);
      // It lasted as long as the provider lets one: another goes on where it was.
      this.d.log("the conversation reached its provider's time; another begins");
      this.#ready = this.#takes = false;
      this.#open.clear();
      this.#name = this.#named();
      // What it was in the middle of is said by the next one.
      for (const { name, rest } of this.#left.splice(0)) this.#pieces.unshift({ answer: name, text: rest, ...(name === this.#turn?.name ? {} : { end: true as const }) });
      again = false;
      began = now();
    }
  }

  /** The person's sound. What comes before a conversation is ready waits for it, the newest of it. */
  hear(audio: Uint8Array): void {
    if (this.#over || this.#state.muted === true) return;
    this.#held.push(audio);
    this.#heldSize += audio.length;
    while (this.#heldSize > HELD_MAX && this.#held.length > 1) this.#heldSize -= this.#held.shift()!.length;
    if (this.#ready && !this.#hearing) void this.#listen();
  }

  /** The person's microphone, off or on again. */
  mute(on: boolean): void {
    if (this.#over || (on === (this.#state.muted === true) && this.#state.unsure !== true)) return;
    const { muted: _, unsure: __, ...rest } = this.#state;
    this.#state = rest;
    // Nor does what was heard before and hasn't gone yet.
    if (on) { this.#held = []; this.#heldSize = 0; }
    this.#show(on ? { muted: true } : {});
  }

  /** It was on when the host half before this one went. The person's own press since counts more. */
  stays(): void { if (this.#state.unsure === true) this.mute(false); }

  /** The voice stops now; what wasn't heard goes along with the next message, as when the person talks over it. */
  hush(): void {
    if (this.#over || !this.#ready) return;
    this.d.sound(frame(CUT));
    void this.d.provider.hush(this.#name).catch(() => undefined);
  }

  /** The talk is over: the person, the plugin or the engine ended it. */
  stop(): void {
    if (this.#over) return;
    this.#close();
    void this.#letGo();
    this.#show({ phase: "over" });
  }

  /** `there`: the provider ended it itself. */
  #end(why?: string, there = false): void {
    if (this.#over) return;
    this.#close();
    if (!there) void this.#letGo();
    this.#show({ phase: "over", ...(why !== undefined ? { why } : {}) });
    this.d.over(why);
  }

  /** The provider is told that it is over, again when it didn't take it. */
  async #letGo(): Promise<void> {
    const name = this.#name;
    for (let n = 1; ; n++) {
      try { await this.d.provider.stop(name); return; } catch (err) {
        if (n >= STOP_TRIES) return this.d.log(`the provider didn't take the end of a conversation: ${String(err).slice(0, 200)}`);
        await new Promise((r) => setTimeout(r, this.d.againMs ?? AGAIN_MS));
      }
    }
  }

  #lastWord(): void { this.#last = setTimeout(() => void this.#reader?.cancel().catch(() => undefined), this.d.lastWordMs ?? LAST_WORD_MS); }

  #close(): void {
    this.#over = true;
    clearTimeout(this.#renew);
    if (this.#reader !== undefined) this.#lastWord();
    this.#off?.();
    this.#turn?.aloud.end(false);
    this.#receipt?.();
    this.d.sound(frame(CUT));
  }

  #named(): string { return `t${Date.now().toString(36)}-${(++this.#count).toString(36)}`; }

  /** Seconds and no cost: it has no price. One that never began cost nothing, and there is nothing to say. */
  #cost(end: Event): void {
    const cost = costOf(end);
    if (cost !== undefined) this.#spent += cost;
    else if (typeof end.seconds === "number" && end.seconds > 0) this.#unpriced = true;
  }

  #show(s: Partial<TalkState>): void {
    const { why: _, costUsd: __, ...was } = this.#state;
    this.#state = { ...was, ...s, ...(this.#unpriced ? { unpriced: true as const } : this.#spent > 0 ? { costUsd: this.#spent } : {}) };
    this.d.state(this.#state);
  }

  // ---- the provider ----

  /** Reads a stream to its end, or to the conversation's. */
  async #read(stream: Pick<ReadableStream<Uint8Array>, "getReader">): Promise<{ end?: Event; frames: boolean }> {
    let had = false;
    const reader = stream.getReader();
    this.#reader = reader;
    if (this.#over) this.#lastWord();
    try {
      for await (const { kind, body } of frames({ getReader: () => reader } as Pick<ReadableStream<Uint8Array>, "getReader">)) {
        if (this.#over && kind !== EVENT) continue;
        had = true;
        if (kind === SOUND) { this.d.sound(frame(SOUND, body)); continue; }
        if (kind !== EVENT) continue;
        const e = JSON.parse(new TextDecoder().decode(body)) as Event;
        if (e.type === "end") return { end: e, frames: had };
        if (this.#over) continue;
        this.#told(e);
      }
    } catch (err) {
      this.d.log(`a stream of the conversation broke off: ${String(err).slice(0, 200)}`);
    } finally {
      clearTimeout(this.#last);
      this.#reader = undefined;
    }
    return { frames: had };
  }

  #told(e: Event): void {
    if (e.type === "ready") {
      this.#ready = true;
      this.#itself = e.words === "itself";
      this.#show({ phase: "listening" });
      if (!this.#hearing) void this.#listen();
    } else if (e.type === "stop") {
      this.#stopped = true;
      this.d.sound(frame(CUT));
    } else if (e.type === "words") {
      const line: Line = { who: e.who === "voice" ? "voice" : "person", text: String(e.text ?? "") };
      // Nothing tells how much of it was heard.
      if (line.who === "voice" && e.cut === true) this.#cut = {};
      this.#show({ words: line, ...(this.#itself ? { phase: line.who === "voice" && e.settled !== true ? "speaking" : this.#asks.length > 0 ? "thinking" : "listening" } : {}) });
    } else if (e.type === "ask") void this.#asked(e);
    else if (e.type === "answered") this.#answered(e);
    else if (e.type === "trouble" && typeof e.why === "string") this.d.log(e.why);
  }

  #answered(e: Event): void {
    const name = String(e.id);
    this.#open.delete(name);
    if (e.how === "failed" && e.reason === "ended") this.#left.push({ name, rest: String(e.unheard ?? "") });
    else if (e.how !== "heard") {
      this.#cutOff.add(name);
      const heard = String(e.heard ?? ""), unheard = String(e.unheard ?? "");
      // More than one can be cut off before he is done speaking.
      this.#cut = { heard: this.#cut?.heard ?? heard, unheard: `${this.#cut?.unheard ?? ""}${unheard}`.slice(0, CUT_MAX) };
    }
    this.#receipt?.();
    if (this.#open.size === 0 && this.#state.phase === "speaking") this.#show({ phase: "listening" });
  }

  /** A turn of the person's: it goes to the session, with what they didn't hear of the answer before. */
  async #asked(e: Event): Promise<void> {
    const ask: Ask = { id: String(e.id), of: this.#name }, asks = String(e.text ?? "").trim();
    const since = (Array.isArray(e.since) ? e.since : []) as Line[];
    const by = (who: Line["who"]): string => since.filter((l) => l.who === who).map((l) => l.text.trim()).filter((t) => t !== "").join(" ");
    const text = this.#itself ? by("person") || asks : asks;
    if (this.#stopped && this.#open.size > 0) await new Promise<void>((r) => { this.#receipt = r; setTimeout(r, RECEIPT_MS); });
    this.#receipt = undefined;
    this.#stopped = false;
    if (this.#over) return;
    if (text === "") { if (this.#itself) this.#give({ answer: this.#named(), ask: ask.id, text: "Nothing was heard.", end: true }); return; }
    const cut = this.#cut, said = by("voice");
    this.#cut = undefined;
    this.#asks.push(ask);
    this.#show({ phase: "thinking" });
    try {
      await this.d.say({ text, ...(cut !== undefined ? { cut } : {}), ...(this.#itself ? { through: { asks: asks || text, ...(said !== "" ? { said: said.slice(-CUT_MAX) } : {}) } } : {}) });
    } catch (err) {
      const at = this.#asks.indexOf(ask);
      if (at >= 0) this.#asks.splice(at, 1);
      const why = (err instanceof Error ? err.message : String(err)).slice(0, 300);
      this.d.log(`what was said didn't reach the session: ${why}`);
      if (this.#over) return;
      this.#show({ phase: "listening", why });
      this.#give({ answer: this.#named(), ...this.#to(ask), text: why, end: true });
    }
  }

  // ---- the session ----

  #hear(e: Record<string, unknown>): void {
    if (e.type === "follow_ended") return this.#end("This session can't be read any more.");
    if (e.type === "user_message") {
      const ask = e.spoken !== undefined ? this.#asks.shift() : undefined;
      const next = ask !== undefined ? { ask } : {};
      // It joins the running turn, or begins one: what is written from here on answers it. Otherwise that is so once its turn begins.
      if (e.disposition === "queued" || e.disposition === "interrupted") this.#next = next;
      else this.#begin(next);
    } else if (e.type === "turn_started") {
      if (this.#next !== undefined) this.#begin(this.#next);
      else this.#turn ??= this.#made({});
    } else if (e.type === "turn_completed" || e.type === "agent_error") this.#done(e.type === "agent_error" ? "error" : String(e.stopReason));
    else this.#turn?.aloud.hear(e);
  }

  /** Nothing of this turn can be said: the voice didn't ask for it, and takes no other. */
  #unsayable(turn: Turn): boolean { return !turn.asked && this.#to(turn.ask).ask === undefined && this.d.provider.onlyAsked?.() === true; }

  #to(ask: Ask | undefined): { ask?: string } { return ask?.of === this.#name ? { ask: ask.id } : {}; }

  #begin(next: { ask?: Ask }): void {
    this.#next = undefined;
    // What was still being said ends with what there is of it.
    if (this.#turn !== undefined) this.#finish(this.#turn, true);
    this.#turn = this.#made(next);
  }

  #made({ ask }: { ask?: Ask }): Turn {
    const turn: Turn = { name: this.#named(), ...(ask !== undefined ? { ask } : {}), said: false, asked: false, aloud: new Aloud({
      ...(this.d.language !== undefined ? { language: this.d.language } : {}), ...(this.#itself ? {} : { remarks: true }),
      // One answer holds all of a turn: between two of its texts a tool runs, and what there is is spoken then.
      open: (next) => ({ say: (text) => { this.#speak(turn, next ? ` ${text}` : text); next = false; }, end: () => { if (turn.said) this.#give({ answer: turn.name, flush: true }); } }),
    }) };
    return turn;
  }

  #speak(turn: Turn, text: string): void {
    // It was talked over: the person won't hear this either.
    if (this.#cutOff.has(turn.name)) { if (this.#cut?.unheard !== undefined) this.#cut.unheard = `${this.#cut.unheard}${text}`.slice(0, CUT_MAX); return; }
    if (this.#unsayable(turn)) return;
    this.#open.add(turn.name);
    this.#give({ answer: turn.name, ...(turn.asked ? {} : this.#to(turn.ask)), text });
    turn.said = turn.asked = true;
    if (!this.#itself && this.#state.phase !== "speaking") this.#show({ phase: "speaking" });
  }

  #finish(turn: Turn, answered: boolean): void {
    turn.aloud.end(answered);
    if (turn.said) return this.#give({ answer: turn.name, end: true });
    // One that hands work over waits for the answer, whatever came of it.
    if (this.#itself && turn.ask !== undefined && !this.#unsayable(turn)) this.#give({ answer: turn.name, ...this.#to(turn.ask), text: answered ? EMPTY : FAILED, end: true });
  }

  #done(stop: string): void {
    const turn = this.#turn;
    this.#turn = undefined;
    if (turn === undefined) return;
    if (stop === "aborted") {
      turn.aloud.end(false);
      if (turn.said) this.#give({ answer: turn.name, drop: true });
    } else this.#finish(turn, stop === "end_turn");
    if (!turn.said) this.#show({ phase: "listening" });
  }

  // ---- calls that keep their order ----

  #give(p: AnswerPiece): void {
    if (this.#over) return;
    const last = this.#pieces.at(-1);
    // What waits for the call before it goes in one.
    if (last !== undefined && last.answer === p.answer && last.flush === undefined && last.end === undefined && last.drop === undefined) {
      Object.assign(last, p, { ...(last.ask !== undefined ? { ask: last.ask } : {}), ...(last.text !== undefined || p.text !== undefined ? { text: `${last.text ?? ""}${p.text ?? ""}` } : {}) });
    } else this.#pieces.push({ ...p });
    void this.#hand();
  }

  async #hand(): Promise<void> {
    if (this.#giving || !this.#takes) return;
    this.#giving = true;
    // The rest of this moment's pieces come first.
    await Promise.resolve();
    while (this.#pieces.length > 0 && this.#takes && !this.#over) {
      const p = this.#pieces.shift()!;
      await this.d.provider.answer(this.#name, p).catch((err: unknown) => this.d.log(`an answer wasn't taken: ${String(err).slice(0, 200)}`));
    }
    this.#giving = false;
  }

  async #listen(): Promise<void> {
    this.#hearing = true;
    while (this.#held.length > 0 && this.#ready && !this.#over) {
      const all = new Uint8Array(this.#heldSize);
      let at = 0;
      for (const p of this.#held) { all.set(p, at); at += p.length; }
      this.#held = [];
      this.#heldSize = 0;
      await this.d.provider.hear(this.#name, all).catch(() => undefined);
    }
    this.#hearing = false;
  }
}
