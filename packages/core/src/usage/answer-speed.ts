// How fast the bots' models answer, measured here from the frames a turn's runtime sends anyway: no request of its own and nothing kept but one
// small row for each request, written after the turn's end (`ledger.ts` `answered`).
//
// The model alone is timed, each request by itself. The speed is what it wrote, from its first token to its last; tools, cards and a pause lie
// between two requests, so they never count. The wait for the first word runs from the sending of the request (the runtime's `ttft_ms`, which rides
// the first event) to the first token of the answer, thinking included in the wait. After a failed try it runs from the next one.
//
// What was written is the provider's own count. Two ways lead to an honest speed, by what a family tells:
// * Thinking that is SHOWN as it comes: the whole count over the whole time, from its beginning. Anthropic's wire on every host, Bedrock, and OpenAI
//   Responses (OpenAI, Azure, Codex, xAI) always say when it begins, its words shown or not. Google does where the runtime asks for the thoughts
//   (every Gemini row whose catalog entry says how, once an effort is set), and chat completions where the host streams them.
// * Thinking that is COUNTED APART and never shown: the answer's own tokens over the answer's own time, from its first word to its last. OpenAI
//   Responses and chat completions report it. The runtime hands the count on for a turn, not for a request, so a turn's answers are taken together
//   (`#apart`) and give one speed.
// Neither: no speed, only the wait. That is Google without shown thoughts. Google itself counts thoughts and candidates apart, but the SDK's adapter
// adds them up and drops the parts (`generate-content.ts`, its `usage` event). Once it passes `reasoningTokens` on, the second way serves Google too,
// with no change here.
// A provider that reports no tokens has no speed, never 0.
import type { WinterCatalog } from "@waifucave/clover-provider-catalog";

/** One answer of a model, as its request's stream told it. */
export interface AnswerSpeed {
  model: string;
  /** Absent where the provider gave no count, or its thinking can't be timed. */
  tokensPerSecond?: number;
  firstWordMs?: number;
}

/** A shorter answer says nothing about speed: it comes in a piece or two. */
export const LEAST_TOKENS = 50;
/** One that came sooner than this came all at once (a call in one piece): its time says nothing either. */
export const LEAST_MS = 250;

interface Asked {
  model: string | undefined;
  sentAt?: number;
  firstAt?: number;
  lastAt?: number;
  wordAt?: number;
  thought: boolean;
  /** A thinking block that came whole, at its end: when it began is not known. */
  unseen: boolean;
}

type Frame = {
  type?: unknown; subtype?: unknown; parent_tool_use_id?: unknown; ttft_ms?: unknown; retry_delay_ms?: unknown;
  event?: { type?: unknown; content_block?: { type?: unknown }; delta?: { type?: unknown }; usage?: { output_tokens?: unknown } };
  usage?: { output_tokens_details?: { thinking_tokens?: unknown } };
};
const known = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;

/** Reads one runtime's frames as they come, and hands over a turn's answers at its end. */
export class AnswerMeter {
  #asked: Asked | undefined;
  #sentAgainAt: number | undefined;
  /** The runtime went on with another model than the bot's: whose answers these are isn't said. */
  #another = false;
  #thoughtShown = false;
  #answers: AnswerSpeed[] = [];
  /** All that the turn's requests wrote, short ones too, for the second way of the header; undefined once a part of it can't be timed. */
  #whole: { model: string; tokens: number; ms: number } | undefined | null = null;

  constructor(private readonly o: {
    model(): string | undefined;
    unseenThinking?(model: string): boolean;
    done(answers: AnswerSpeed[]): void;
    now?(): number;
  }) {}

  frame(raw: unknown): void {
    try { this.#read(raw as Frame); } catch { /* a measurement never stops a turn */ }
  }

  #read(m: Frame): void {
    // What an agent the bot sent off streams is its own.
    if (typeof m.parent_tool_use_id === "string" && m.parent_tool_use_id !== "") return;
    if (m.type === "result") return this.#over(m);
    const now = (this.o.now ?? (() => performance.now()))();
    if (m.type === "system") {
      if (m.subtype === "api_retry") this.#sentAgainAt = now + (known(m.retry_delay_ms) ? m.retry_delay_ms : 0);
      else if (m.subtype === "model_refusal_fallback") this.#another = true;
      else if (m.subtype === "reasoning_progress" && this.#asked !== undefined) {
        this.#asked.thought = this.#thoughtShown = true;
        this.#wrote(this.#asked, now);
      }
      return;
    }
    if (m.type !== "stream_event" || m.event === undefined) return;
    const e = m.event;
    if (e.type === "message_start") {
      const sentAt = this.#sentAgainAt ?? (known(m.ttft_ms) ? now - m.ttft_ms : undefined);
      this.#sentAgainAt = undefined;
      this.#asked = { model: this.#another ? undefined : this.o.model(), ...(sentAt === undefined ? {} : { sentAt }), thought: false, unseen: false };
      return;
    }
    const a = this.#asked;
    if (a === undefined) return;
    const kind = e.type === "content_block_start" ? e.content_block?.type : e.type === "content_block_delta" ? e.delta?.type : undefined;
    if (kind === "thinking" || kind === "redacted_thinking" || kind === "thinking_delta") {
      if (!a.thought) a.unseen = true;
      this.#wrote(a, now);
    } else if (kind !== undefined) {
      a.wordAt ??= now;
      this.#wrote(a, now);
    } else if (e.type === "message_delta") {
      this.#asked = undefined;
      this.#answered(a, e.usage?.output_tokens);
    }
  }

  #wrote(a: Asked, now: number): void {
    a.firstAt ??= now;
    a.lastAt = now;
  }

  #answered(a: Asked, tokens: unknown): void {
    if (a.model === undefined || a.wordAt === undefined || a.firstAt === undefined || a.lastAt === undefined) return;
    const counted = known(tokens) && tokens > 0;
    const ms = a.lastAt - a.firstAt;
    const all = this.#whole ?? { model: a.model, tokens: 0, ms: 0 };
    this.#whole = this.#whole === undefined || !counted || ms < LEAST_MS || all.model !== a.model ? undefined : { ...all, tokens: all.tokens + tokens, ms: all.ms + ms };
    if (counted && tokens < LEAST_TOKENS) return;
    const timed = counted && ms >= LEAST_MS && !a.unseen && (a.thought || this.o.unseenThinking?.(a.model) !== true);
    const waited = a.sentAt === undefined ? undefined : Math.max(0, Math.round(a.wordAt - a.sentAt));
    if (!timed && waited === undefined) return;
    this.#answers.push({ model: a.model, ...(timed ? { tokensPerSecond: tokens / (ms / 1000) } : {}), ...(waited === undefined ? {} : { firstWordMs: waited }) });
  }

  #over(m: Frame): void {
    const thinking = m.usage?.output_tokens_details?.thinking_tokens;
    const hidden = known(thinking) && thinking > 0 && !this.#thoughtShown;
    const apart = hidden ? this.#apart(thinking) : undefined;
    const answers = this.#answers.flatMap(({ tokensPerSecond, ...a }): AnswerSpeed[] =>
      tokensPerSecond !== undefined && !hidden ? [{ ...a, tokensPerSecond }] : a.firstWordMs === undefined ? [] : [a]);
    if (apart !== undefined && answers[0] !== undefined) answers[0].tokensPerSecond = apart;
    this.#answers = [];
    this.#whole = null;
    this.#asked = this.#sentAgainAt = undefined;
    this.#another = this.#thoughtShown = false;
    if (answers.length > 0) this.o.done(answers);
  }

  /** The answers' own tokens a second, the turn's thinking taken off. A request cut off was counted by nobody, so its turn has none. */
  #apart(thinking: number): number | undefined {
    if (this.#whole == null || this.#asked !== undefined) return undefined;
    const own = this.#whole.tokens - thinking;
    return own < LEAST_TOKENS ? undefined : own / (this.#whole.ms / 1000);
  }
}

/** Whether a model's provider counts thinking without a word of it (the header's Google). */
export function unseenThinking(catalog: Pick<WinterCatalog, "providers">, model: string): boolean {
  return catalog.providers.find((p) => p.id === model.slice(0, model.indexOf("/")))?.protocols.includes("google-generate-content") === true;
}

/** Makes the meter of one session's runtime. */
export type SessionMeter = (session: string, model: () => string | undefined) => AnswerMeter;

/** For a bot's own conversations and the MOSS agents it sent off; another session's answers are nobody's here. The answers go to the ledger, which keeps neither the session nor the time of day, and to the optional reporting, which hears nothing of a private chat. */
export function sessionMeter(o: {
  view(id: string): { private?: boolean; bot?: string; parent?: string } | undefined;
  ledger(): { answered(answers: readonly AnswerSpeed[]): void } | undefined;
  unseenThinking?(model: string): boolean;
  report?(answer: AnswerSpeed): void;
}): SessionMeter {
  return (session, model) => new AnswerMeter({
    model, ...(o.unseenThinking === undefined ? {} : { unseenThinking: o.unseenThinking }),
    done: (answers) => {
      const current = o.view(session);
      if (current?.bot === undefined) return;
      o.ledger()?.answered(answers);
      // (An agent that a private chat sent off is as private.)
      if (current.private !== true && (current.parent === undefined || o.view(current.parent)?.private !== true)) for (const a of answers) o.report?.(a);
    },
  });
}

/** The middle one, which a single slow turn doesn't move. */
export function median(values: readonly number[]): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b), at = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[at] : (sorted[at - 1]! + sorted[at]!) / 2;
}
