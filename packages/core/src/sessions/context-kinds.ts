// What fills a coding session's context, by kind (`session.context` with `kinds`): counted from the session's own records since its
// conversation was last made short. The whole is what the agent measured; the parts are about right, by their length, and what none of them
// explains (the agent's instructions, its tools' descriptions, its skills, a summary) is the rest.
import type { SessionRecord } from "../contracts/session-host";

export interface ContextKinds { messages: number; answers: number; tools: number; rest: number; /** The rest holds a summary of what was said before. */ summarized: boolean }

const CHARS_PER_TOKEN = 4;
/** A measured context this much smaller than the turn before it: the agent made its conversation short itself, and said nothing. */
const SHORTER = 0.7;

const length = (v: unknown): number => {
  if (typeof v === "string") return v.length;
  if (v === undefined || v === null) return 0;
  try { return JSON.stringify(v).length; } catch { return 0; }
};
const measured = (r: SessionRecord): number | undefined => {
  const n = r.type === "turn_ended" ? r.end.usage?.contextTokens : undefined;
  return typeof n === "number" && n > 0 ? n : undefined;
};

/** Counts back from the end; `read` answers no more once the conversation was made short, or it has the whole of it. */
export class ContextKindsCount {
  #chars = { messages: 0, answers: 0, tools: 0 };
  #after: number | undefined;
  #tokens: number | undefined;
  #summarized = false;

  /** One record, the latest first: false once the ones before it are no longer in the context. */
  read(r: SessionRecord): boolean {
    const tokens = measured(r);
    if (tokens !== undefined) {
      if (this.#after !== undefined && this.#after < tokens * SHORTER) { this.#summarized = true; return false; }
      this.#after = tokens;
      this.#tokens ??= tokens;
    }
    // What came after the last measured turn isn't in what was measured.
    if (this.#tokens === undefined) return true;
    if (r.type === "input") {
      if (r.requeues === undefined) this.#chars.messages += length((r.input as { text?: unknown }).text);
    } else if (r.type === "driver") {
      const e = r.event;
      if (e.type === "compaction" && e["phase"] === "ended") { this.#summarized = true; return false; }
      // A subagent's own steps fill its context, not this one.
      if (e["parentCallId"] !== undefined || e["subagent"] !== undefined) return true;
      if (e.type === "text") this.#chars.answers += length(e["text"]);
      else if (e.type === "tool_call") this.#chars.tools += length(e["rawInput"]);
      else if (e.type === "tool_call_update") this.#chars.tools += length(e["output"]);
    }
    return true;
  }

  /** The kinds, together what was measured last. */
  result(): ContextKinds | undefined {
    const total = this.#tokens;
    if (total === undefined) return undefined;
    const parts = Object.values(this.#chars).reduce((a, b) => a + b, 0) / CHARS_PER_TOKEN;
    const scale = parts > total ? total / parts : 1;
    const of = (chars: number) => Math.floor((chars / CHARS_PER_TOKEN) * scale);
    const [messages, answers, tools] = [of(this.#chars.messages), of(this.#chars.answers), of(this.#chars.tools)];
    return { messages, answers, tools, rest: Math.max(0, total - messages - answers - tools), summarized: this.#summarized };
  }
}
