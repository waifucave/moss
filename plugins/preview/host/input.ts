// Baguette v0.5.9 docs/wire.md: newline JSON, one ordered acknowledgement per gesture.
// Never replay an unacknowledged gesture: the device may already have received it.
import { BAGUETTE, type Done } from "../shared/protocol";
import type { SpawnOutside } from "./stream-source";

export class Input {
  #writer?: WritableStreamDefaultWriter<Uint8Array>;
  #pending: ((answer: Done) => void)[] = [];
  #closed = false;
  #starting?: Promise<boolean>;
  #timer?: ReturnType<typeof setTimeout>;
  constructor(private outside: SpawnOutside, readonly udid: string) {}

  start(): Promise<boolean> {
    return this.#starting = this.#spawn();
  }

  async #spawn(): Promise<boolean> {
    try {
      const child = await this.outside.spawn(BAGUETTE, ["input", "--udid", this.udid], { name: "input", restart: true });
      if (this.#closed) return false;
      const writer = child.stdin.getWriter();
      this.#writer = writer;
      const lost = () => {
        if (writer !== this.#writer) return;
        this.#reset();
        if (!this.#closed) this.#timer = setTimeout(() => void this.start(), 250);
      };
      void child.exited.then(lost, lost);
      void writer.closed.catch(lost);
      void this.#answers(child.stdout, writer).then(lost, lost);
      return true;
    } catch { return false; }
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
      if (buffer.length > 65536) return;
      for (const line of lines) {
        const ack = JSON.parse(line);
        this.#pending.shift()?.(ack.ok === true ? { ok: true } : { ok: false, message: String(ack.error ?? "Input refused") });
      }
    }
  }

  send(data: object): Promise<Done> | undefined {
    const writer = this.#writer;
    if (!writer) return undefined;
    return new Promise((resolve) => {
      this.#pending.push(resolve);
      void writer.write(new TextEncoder().encode(JSON.stringify(data) + "\n")).catch(() => {
        if (writer === this.#writer) void this.outside.stop("input").catch(() => {});
      });
    });
  }

  #reset() {
    this.#writer = undefined;
    for (const resolve of this.#pending.splice(0)) resolve({ ok: false, message: "Simulator input stopped." });
  }

  async stop() {
    this.#closed = true;
    clearTimeout(this.#timer);
    this.#reset();
    await this.#starting;
    await this.outside.stop("input").catch(() => {});
  }
}
