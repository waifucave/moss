// Baguette v0.5.9 docs/wire.md: newline JSON, one ordered acknowledgement per gesture.
// Never replay an unacknowledged gesture: the device may already have received it.
import { BAGUETTE, type Done } from "../shared/protocol";
import type { SpawnOutside } from "./stream-source";

/** A whole screen's tree is one line: far above the largest seen, and a bound all the same. */
const LINE_MAX = 16 * 1024 * 1024;
export type Answer = Record<string, unknown>;
const STOPPED = "Simulator input stopped.";

export class Input {
  #writer?: WritableStreamDefaultWriter<Uint8Array>;
  #pending: ((answer: Answer) => void)[] = [];
  #closed = false;
  #starting?: Promise<boolean>;
  #timer?: ReturnType<typeof setTimeout>;
  /** Why the last start failed. */
  problem?: string;
  /** `name`: the manifest's process it runs as. `again: false`: a process that ended isn't started again by itself (`live` says so). */
  constructor(private outside: SpawnOutside, readonly udid: string, readonly name = "input", private again = true) {}

  get live(): boolean { return this.#writer !== undefined; }

  start(): Promise<boolean> {
    return this.#starting = this.#spawn();
  }

  async #spawn(): Promise<boolean> {
    try {
      const child = await this.outside.spawn(BAGUETTE, ["input", "--udid", this.udid], { name: this.name, restart: true });
      if (this.#closed) return false;
      const writer = child.stdin.getWriter();
      this.#writer = writer;
      const lost = () => {
        if (writer !== this.#writer) return;
        this.#reset();
        if (!this.#closed && this.again) this.#timer = setTimeout(() => void this.start(), 250);
      };
      void child.exited.then(lost, lost);
      void writer.closed.catch(lost);
      void this.#answers(child.stdout, writer).then(lost, lost);
      return true;
    } catch (err) {
      this.problem = err instanceof Error ? err.message : String(err);
      return false;
    }
  }

  async #answers(stdout: ReadableStream<Uint8Array>, writer: WritableStreamDefaultWriter<Uint8Array>) {
    const reader = stdout.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done || writer !== this.#writer) return;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop()!;
      if (buffer.length > LINE_MAX) return;
      for (const line of lines) {
        this.#pending.shift()?.(JSON.parse(line));
      }
    }
  }

  send(data: object): Promise<Done> | undefined {
    return this.ask(data)?.then((a) => (a.ok === true ? { ok: true } : { ok: false, message: String(a.error ?? "Input refused") }));
  }

  /** One line and the whole answer to it. */
  ask(data: object): Promise<Answer> | undefined {
    const writer = this.#writer;
    if (!writer) return undefined;
    return new Promise((resolve) => {
      this.#pending.push(resolve);
      void writer.write(new TextEncoder().encode(JSON.stringify(data) + "\n")).catch(() => {
        if (writer === this.#writer) void this.outside.stop(this.name).catch(() => {});
      });
    });
  }

  #reset() {
    this.#writer = undefined;
    for (const resolve of this.#pending.splice(0)) resolve({ ok: false, error: STOPPED });
  }

  async stop() {
    this.#closed = true;
    clearTimeout(this.#timer);
    this.#reset();
    await this.#starting;
    await this.outside.stop(this.name).catch(() => {});
  }
}
