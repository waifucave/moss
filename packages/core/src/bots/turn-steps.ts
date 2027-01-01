// What a bot is doing right now, in plain words, for the clients that follow its conversation (`turn_step`): the line they
// write out while its turn runs. One reader per followed conversation, fed with the records and live events that connection
// is already given; nothing of it is kept in the log.
//
// The newest step stands until something new is said, also once its tool is done (the owner, 2026-12-27: no filler between two steps). It is, whichever came last:
// * the reasoning's live title, when it says something (`stepOfTitle`);
// * the tool that starts, in the words of the one list (`stepOfTool`). "Running commands" and "Working" say less than a
//   title: they never take a title's place, since the title says what those commands are for;
// * a tool that ends while another runs: the other one's words;
// * "Writing", as soon as the bot writes after a tool and after each bubble of an answer that isn't complete (`reply_bubble`);
//   after "Thinking" or a title only when they have stood for `THINK_AGAIN_MS`: a short answer comes without it;
// * that the model MOSS runs itself is being loaded, for exactly as long as it is (`local-model/loading.ts`);
// * "Thinking", at the turn's start, and again when the bot reasons without a usable title, no tool runs and the last words
//   have stood for `THINK_AGAIN_MS`.
// `null`: the bot answered, and the line goes until the next step. After its last message a bot is asked once more and ends its turn by itself: that it thinks
// is said again only when it still does after `ANSWERED_MS`, so that the line doesn't come back for those moments. A tool that starts is said at once.
import { STATUS_WORDS, stepOfTitle, stepOfTool } from "@waifucave/moss-protocol/status-line";
import type { SessionRecord } from "../contracts/session-host";
import { MODEL_LOADS_EVENT } from "../sync/live-turns";

export const THINK_AGAIN_MS = 2_000;
/** How long thinking after an answer waits before it is said: the one wait there is, no words come between two steps. */
export const ANSWERED_MS = 3_000;
const SAYS_LITTLE: ReadonlySet<string> = new Set([STATUS_WORDS.working, STATUS_WORDS.shell]);

export interface TurnStepsOptions {
  session: string;
  now(): number;
  /** Runs `fn` after `ms`; what it returns takes that back. */
  later(ms: number, fn: () => void): () => void;
  /** `own`: the words are the one list's, not a title the model gave its work. */
  say(text: string | null, own: boolean): void;
}

export class TurnSteps {
  #inTurn = false;
  #text: string | null = null;
  #from: "title" | "tool" | "thinking" = "thinking";
  #at = 0;
  /** When the bot last answered in this turn. */
  #answered = -Infinity;
  /** Takes back the thinking that waits to be said. */
  #off: (() => void) | undefined;
  /** The tools that run, by call, in the order they started, with their words. */
  #running = new Map<string, string>();
  #live = false;

  constructor(private readonly o: TurnStepsOptions) {}

  /** The records there are already (the turn running now may have begun in them), then says where it stands. */
  begin(records: readonly SessionRecord[], running: boolean): void {
    this.#inTurn = running;
    if (running) this.#text = STATUS_WORDS.thinking;
    for (const r of records) this.record(r);
    if (!running) { this.#inTurn = false; this.#text = null; }
    this.#live = true;
    if (this.#inTurn) this.o.say(this.#text, this.#from !== "title");
  }

  /** Nobody follows any more. */
  close(): void { this.#still(); }

  record(r: SessionRecord): void {
    if (r.type === "turn_started") {
      this.#inTurn = true;
      this.#answered = -Infinity;
      this.#running.clear();
      this.#set(STATUS_WORDS.thinking, "thinking");
    } else if (r.type === "turn_ended") {
      // The turn's own end tells the clients.
      this.#still();
      this.#inTurn = false;
      this.#running.clear();
      this.#text = null;
    } else if (r.type === "driver") this.event(r.event);
  }

  event(e: { type: string; [key: string]: unknown }): void {
    // A helper of the bot's has its own thread: the line is about the bot.
    const thread = e["threadId"];
    if (!this.#inTurn || (typeof thread === "string" && thread !== "main" && thread !== this.o.session)) return;
    if (e.type === MODEL_LOADS_EVENT) {
      if (e["on"] === true) this.#set(STATUS_WORDS.loading, "thinking");
      else if (this.#text === STATUS_WORDS.loading) this.#set(STATUS_WORDS.thinking, "thinking");
      return;
    }
    const call = typeof e["callId"] === "string" ? e["callId"] : undefined;
    if (e.type === "tool_call" && call !== undefined && typeof e["name"] === "string") {
      const words = stepOfTool(e["name"], typeof e["argsJson"] === "string" ? e["argsJson"] : undefined, typeof e["displayTitle"] === "string" ? e["displayTitle"] : undefined);
      this.#running.set(call, words);
      if (this.#from !== "title" || this.#text === null || !SAYS_LITTLE.has(words)) this.#set(words, "tool");
    } else if (e.type === "tool_pricing" && call !== undefined && this.#running.has(call)) {
      this.#set(e["on"] === true ? STATUS_WORDS.pricing : this.#running.get(call)!, "tool");
    } else if (e.type === "tool_result" && call !== undefined) {
      if (!this.#running.delete(call) || this.#from !== "tool") return;
      const others = [...this.#running.values()];
      if (others.length > 0 && !others.includes(this.#text ?? "")) this.#set(others.at(-1)!, "tool");
    } else if (e.type === "assistant_message" || (e.type === "reply_files" && e["of"] === undefined)) { this.#set(null, "thinking"); this.#answered = this.o.now(); }
    else if (e.type === "reply_bubble") this.#set(STATUS_WORDS.writing, "thinking");
    else if (e.type === "assistant_delta") {
      const done = this.#running.size === 0 && this.#from === "tool";
      if (done || this.o.now() - this.#at >= THINK_AGAIN_MS) this.#set(STATUS_WORDS.writing, "thinking");
    } else if (e.type === "thinking_delta" || e.type === "thinking_block") {
      const title = typeof e["title"] === "string" ? stepOfTitle(e["title"]) : undefined;
      const wait = this.#text === null ? this.#answered + ANSWERED_MS - this.o.now() : 0;
      if (wait > 0) {
        if (title === undefined && this.#off !== undefined) return;
        this.#still();
        this.#off = this.o.later(wait, () => { this.#off = undefined; if (this.#inTurn && this.#text === null) this.#set(title ?? STATUS_WORDS.thinking, title === undefined ? "thinking" : "title"); });
      } else if (title !== undefined) this.#set(title, "title");
      else if (e.type === "thinking_delta" && this.#running.size === 0 && (this.#text === null || this.o.now() - this.#at >= THINK_AGAIN_MS)) this.#set(STATUS_WORDS.thinking, "thinking");
    }
  }

  #still(): void { this.#off?.(); this.#off = undefined; }

  #set(text: string | null, from: "title" | "tool" | "thinking"): void {
    this.#still();
    this.#from = from;
    if (this.#text === text) return;
    this.#text = text;
    this.#at = this.o.now();
    if (this.#live) this.o.say(text, from !== "title");
  }
}
