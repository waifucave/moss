// What the person says while MOSS's own coding agent works, and a compaction they ask for: both go to the runtime's query itself, beside
// the ACP server, which takes one prompt at a time and knows neither.
//
// * **Said mid-turn** (`steer`): pushed into the query's prompt. The runtime hands it to the model after its next tool call
//   (`host_input_folded`). One still waiting when the runtime's turn ends is run by the runtime as a turn of its own, so that turn's
//   `result` is held back and the ACP turn covers both, as a bot's does (`turn-loop/driver.ts`).
// * **Its own turn** (`ownTurn`): background work that ended makes the runtime begin a turn no prompt asked for. It is held at its start
//   until the session has one for it, so that what it says is recorded and what it asks is answered. The turn asked for that alone
//   (`takeOwn`) sends no prompt; any other prompt goes to the runtime beside it, and the one ACP turn covers both. So it does when the
//   runtime begins it with a prompt already on its way: that prompt's turn comes after it, and its result is the one that ends the ACP turn.
// * **Stopped** (`interrupt`): what the model has not taken is cleared first and answered `refused`, so the session host keeps it.
import type { ContextUsage, PromptImage, PromptInput } from "@waifucave/clover-agent-sdk";
import type { AcpQuery } from "@waifucave/clover-agent-sdk/acp";
import type { SteerOutcome } from "../../contracts/agent-backend";
import { clearQueuedInput, hostInputFoldedCount } from "../../runtime-sdk/fold";

/** In every prompt the runtime writes itself: what ended. */
const NOTICE = "<task-notification>";

interface Said { text: string; settle(outcome: SteerOutcome): void }
type Counted = { usage?: { input_tokens?: number; output_tokens?: number } };

/** The query's own controls this uses; an older runtime may have none of them. */
type Controls = { interrupt?: () => Promise<void>; compact?: () => Promise<{ retainedCount: number }>; clearQueuedInput?: () => Promise<{ cleared: number }>; contextUsage?: () => Promise<ContextUsage | null> };

export class MidTurn {
  #q: (AcpQuery & Controls) | undefined;
  #push: ((text: PromptInput) => void) | undefined;
  /** Pushed and not yet taken by the model, oldest first. */
  #waiting: Said[] = [];
  /** The tokens of the results held back: the ACP turn's own end counts them too. */
  #held = { input: 0, output: 0 };
  /** The person stopped the running turn: what the runtime still runs of it is stopped too. */
  #stopped = false;
  /** Whether a prompt is being answered; the runtime's own turn held at its start; whether the next prompt is only for that one. */
  #open = false;
  #own: { /** The tasks its notice is about. */ tasks: readonly string[]; go(): void; over(): void } | undefined;
  #over = false;
  #takes = false;
  readonly #late = new Set<() => void>();
  /** What was sent that itself holds a notice's mark (someone pasted one): never taken for the runtime's own. */
  readonly #marked = new Set<string>();

  constructor(private readonly log: (line: string) => void = () => {}) {}

  /** The ACP server's prompts and what is said between them, in the order they come. */
  prompts(from: AsyncIterable<unknown>): AsyncIterable<unknown> {
    const queue: unknown[] = [];
    let wake: (() => void) | undefined;
    let ended = false;
    const next = () => { wake?.(); wake = undefined; };
    this.#push = (text) => { if (!ended) { this.#sent(text); queue.push(text); next(); } };
    void (async () => {
      try {
        for await (const p of from) {
          const own = this.#own;
          const only = own !== undefined && this.#takes;
          this.#own = undefined;
          this.#takes = false;
          this.#open = true;
          // Its result is held back for this prompt's, unless the runtime takes the prompt into that turn.
          if (own !== undefined && !only) this.#waiting.push({ text: "", settle: () => {} });
          if (!only) { this.#sent(p); queue.push(p); next(); }
          own?.go();
        }
      } finally { ended = true; next(); }
    })().catch((err: unknown) => this.log(`moss-code: the prompts ended: ${err instanceof Error ? err.name : "unknown"}`));
    return (async function* () {
      for (;;) {
        while (queue.length > 0) yield queue.shift();
        if (ended) return;
        await new Promise<void>((r) => { wake = r; });
      }
    })();
  }

  /** The query as the ACP server reads it. */
  watch(q: AcpQuery, seen?: (m: unknown) => void): AcpQuery {
    this.#q = q as AcpQuery & Controls;
    const self = this;
    return new Proxy(q, {
      get(target, prop, recv) {
        if (prop === Symbol.asyncIterator) return () => self.#frames(target, seen);
        if (prop === "interrupt") return () => self.#interrupt();
        const v = Reflect.get(target, prop, recv) as unknown;
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    });
  }

  async *#frames(q: AcpQuery, seen?: (m: unknown) => void): AsyncGenerator<unknown> {
    try {
      for await (const m of q as AsyncIterable<unknown>) {
        seen?.(m);
        const folded = hostInputFoldedCount(m);
        if (folded !== undefined) for (const s of this.#waiting.splice(0, folded)) s.settle("delivered");
        const msg = m as { type?: unknown; parent_tool_use_id?: unknown } & Counted;
        if (msg?.type === "result" && !(typeof msg.parent_tool_use_id === "string" && msg.parent_tool_use_id !== "")) {
          const own = this.#waiting.shift();
          if (own !== undefined) {
            // The runtime runs it next, as a turn of its own.
            own.settle("delivered");
            this.#held.input += msg.usage?.input_tokens ?? 0;
            this.#held.output += msg.usage?.output_tokens ?? 0;
            if (this.#stopped) void this.#q?.interrupt?.().catch(() => {});
            continue;
          }
          this.#stopped = false;
          this.#open = false;
          if (this.#held.input > 0 || this.#held.output > 0) {
            const usage = { ...msg.usage, input_tokens: (msg.usage?.input_tokens ?? 0) + this.#held.input, output_tokens: (msg.usage?.output_tokens ?? 0) + this.#held.output };
            this.#held = { input: 0, output: 0 };
            yield { ...(m as object), usage };
            continue;
          }
        }
        yield m;
      }
    } finally {
      for (const s of this.#waiting.splice(0)) s.settle("refused");
    }
  }

  async #interrupt(): Promise<void> {
    const q = this.#q;
    if (q === undefined) return;
    this.#stopped = this.#waiting.length > 0;
    if (this.#waiting.length > 0) {
      const cleared = await clearQueuedInput(q as never, this.log);
      // The runtime drops its newest.
      if (cleared > 0) for (const s of this.#waiting.splice(Math.max(0, this.#waiting.length - cleared))) s.settle("refused");
    }
    await q.interrupt?.();
  }

  /** At the start of every turn of the runtime: one no prompt asked for waits here for the session's. */
  async ownTurn(words: unknown, signal: AbortSignal): Promise<"go" | "over"> {
    if (typeof words !== "string" || !words.includes(NOTICE) || this.#marked.has(words) || signal.aborted) return "go";
    // A prompt is on its way and runs after this one.
    if (this.#open) { this.#waiting.unshift({ text: "", settle: () => {} }); return "go"; }
    if (this.#over) return "over";
    return await new Promise((resolve) => {
      const own = { tasks: [...words.matchAll(/<task-id>([^<]+)<\/task-id>/g)].map((m) => m[1]!), go: () => resolve("go"), over: () => resolve("over") };
      this.#own = own;
      signal.addEventListener("abort", () => { if (this.#own === own) this.#own = undefined; own.over(); }, { once: true });
      for (const fn of [...this.#late]) fn();
    });
  }

  /** The session ends: a turn of the runtime's own that waits is given up, or the runtime would wait for it. */
  end(): void {
    this.#over = true;
    const own = this.#own;
    this.#own = undefined;
    own?.over();
  }

  #sent(p: unknown): void {
    const text = typeof p === "string" ? p : (p as { text?: unknown } | null)?.text;
    if (typeof text === "string" && text.includes(NOTICE)) this.#marked.add(text);
  }

  onLate(fn: () => void): () => void { this.#late.add(fn); return () => { this.#late.delete(fn); }; }
  hasLate(): boolean { return this.#own !== undefined; }
  /** What ended, that the turn which waits is about. */
  lateTasks(): readonly string[] { return this.#own?.tasks ?? []; }
  /** The next prompt is there only for the turn that waits. */
  takeOwn(): void { this.#takes = this.#own !== undefined; }

  /** Whether the runtime can take back what it hasn't read, which a stop needs. */
  get can(): boolean { return this.#push !== undefined && typeof this.#q?.clearQueuedInput === "function"; }

  /** The person's words into the running turn; answers once the model has them, or hasn't. */
  steer(text: string, images?: readonly PromptImage[]): Promise<SteerOutcome> {
    const push = this.#push;
    if (push === undefined || !this.can) return Promise.resolve("refused");
    return new Promise((settle) => {
      this.#waiting.push({ text, settle });
      push(images?.length ? { text, images } : text);
    });
  }

  /** Compacts the idle conversation now. */
  async compact(signal: AbortSignal): Promise<{ compacted: boolean; nothing?: true }> {
    const q = this.#q;
    if (typeof q?.compact !== "function") return { compacted: false };
    const stop = () => { void q.interrupt?.().catch(() => {}); };
    signal.addEventListener("abort", stop, { once: true });
    try {
      await q.compact();
      return { compacted: true };
    } catch (err) {
      if ((err as { code?: unknown } | null)?.code === "nothing_to_compact") return { compacted: false, nothing: true };
      throw err;
    } finally {
      signal.removeEventListener("abort", stop);
    }
  }

  /** What fills the context now, as the runtime says it; null while it has laid out no request, or can't say. */
  async contextUsage(): Promise<ContextUsage | null> { return await this.#q?.contextUsage?.() ?? null; }
}
