// What the person says while MOSS's own coding agent works, and a compaction they ask for: both go to the runtime's query itself, beside
// the ACP server, which takes one prompt at a time and knows neither.
//
// * **Said mid-turn** (`steer`): pushed into the query's prompt. The runtime hands it to the model after its next tool call
//   (`host_input_folded`). One still waiting when the runtime's turn ends is run by the runtime as a turn of its own, so that turn's
//   `result` is held back and the ACP turn covers both, as a bot's does (`turn-loop/driver.ts`).
// * **Stopped** (`interrupt`): what the model has not taken is cleared first and answered `refused`, so the session host keeps it.
import type { ContextUsage } from "@waifucave/clover-agent-sdk";
import type { AcpQuery } from "@waifucave/clover-agent-sdk/acp";
import type { SteerOutcome } from "../../contracts/agent-backend";
import { clearQueuedInput, hostInputFoldedCount } from "../../runtime-sdk/fold";

interface Said { text: string; settle(outcome: SteerOutcome): void }
type Counted = { usage?: { input_tokens?: number; output_tokens?: number } };

/** The query's own controls this uses; an older runtime may have none of them. */
type Controls = { interrupt?: () => Promise<void>; compact?: () => Promise<{ retainedCount: number }>; clearQueuedInput?: () => Promise<{ cleared: number }>; contextUsage?: () => Promise<ContextUsage | null> };

export class MidTurn {
  #q: (AcpQuery & Controls) | undefined;
  #push: ((text: string) => void) | undefined;
  /** Pushed and not yet taken by the model, oldest first. */
  #waiting: Said[] = [];
  /** The tokens of the results held back: the ACP turn's own end counts them too. */
  #held = { input: 0, output: 0 };
  /** The person stopped the running turn: what the runtime still runs of it is stopped too. */
  #stopped = false;

  constructor(private readonly log: (line: string) => void = () => {}) {}

  /** The ACP server's prompts and what is said between them, in the order they come. */
  prompts(from: AsyncIterable<unknown>): AsyncIterable<unknown> {
    const queue: unknown[] = [];
    let wake: (() => void) | undefined;
    let ended = false;
    const next = () => { wake?.(); wake = undefined; };
    this.#push = (text) => { if (!ended) { queue.push(text); next(); } };
    void (async () => {
      try { for await (const p of from) { queue.push(p); next(); } } finally { ended = true; next(); }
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
  watch(q: AcpQuery): AcpQuery {
    this.#q = q as AcpQuery & Controls;
    const self = this;
    return new Proxy(q, {
      get(target, prop, recv) {
        if (prop === Symbol.asyncIterator) return () => self.#frames(target);
        if (prop === "interrupt") return () => self.#interrupt();
        const v = Reflect.get(target, prop, recv) as unknown;
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    });
  }

  async *#frames(q: AcpQuery): AsyncGenerator<unknown> {
    try {
      for await (const m of q as AsyncIterable<unknown>) {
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

  /** Whether the runtime can take back what it hasn't read, which a stop needs. */
  get can(): boolean { return this.#push !== undefined && typeof this.#q?.clearQueuedInput === "function"; }

  /** The person's words into the running turn; answers once the model has them, or hasn't. */
  steer(text: string): Promise<SteerOutcome> {
    const push = this.#push;
    if (push === undefined || !this.can) return Promise.resolve("refused");
    return new Promise((settle) => {
      this.#waiting.push({ text, settle });
      push(text);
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
