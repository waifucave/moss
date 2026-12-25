// How long each step of an agent's start took, as ONE line in the engine's log (`[agents] <session>: start took 5512 ms:
// provide 2, detect 640, ...`). The owner measured 21.6 s for "hi" on a Codex session, of which about 5.5 s passed in MOSS
// before the first request to the adapter; this says where. Real time (`performance.now`), never the injected clock:
// a step is what a person waited. A step that waits for the person (a card) is named so, and is not a cost of MOSS's.
export class StepTimer {
  readonly #now: () => number;
  readonly #began: number;
  #last: number;
  readonly #steps: { step: string; ms: number }[] = [];

  constructor(now: () => number = () => performance.now()) {
    this.#now = now;
    this.#began = now();
    this.#last = this.#began;
  }

  /** The step that ends now: the time since the one before. */
  mark(step: string): void {
    const at = this.#now();
    this.#steps.push({ step, ms: Math.round(at - this.#last) });
    this.#last = at;
  }

  /** The steps, in order, and the total. */
  line(): string {
    const total = Math.round(this.#last - this.#began);
    return `start took ${total} ms: ${this.#steps.map((s) => `${s.step} ${s.ms}`).join(", ")}`;
  }

  get steps(): readonly { step: string; ms: number }[] {
    return this.#steps;
  }
}

/** What passes between a start and the first words of its first turn, as one line of its own (`first turn took 9120 ms: ...`): the start's line ends where the
 *  runtime is only asked for. "the message came" is the wait for the person's message, no cost of MOSS's when the session was opened ahead of it. */
export class FirstTurn {
  readonly #timer: StepTimer;
  readonly #done = new Set<string>();
  #over = false;

  constructor(private readonly say: (line: string) => void, now?: () => number) { this.#timer = new StepTimer(now); }

  /** The step that ends now, counted the first time only. */
  once(step: string): void {
    if (this.#over || this.#done.has(step)) return;
    this.#done.add(step);
    this.#timer.mark(step);
  }

  /** The person's messages on their way to the runtime. */
  async *prompts<T>(all: AsyncIterable<T>): AsyncGenerator<T> {
    for await (const one of all) { this.once("the message came"); yield one; }
  }

  /** What the runtime says: its first sign, and the first words of an answer, with which the line is written. */
  frame(m: unknown): void {
    if (this.#over) return;
    this.once("the runtime answered");
    const type = (m as { type?: unknown } | null)?.type;
    if (type !== "stream_event" && type !== "assistant") return;
    this.once("first words");
    this.#over = true;
    this.say(this.#timer.line().replace(/^start took/, "first turn took"));
  }
}
