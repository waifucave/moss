// The microphone of a talk: open for as long as it lasts, its sound handed on as it comes. The device's microphone turn ends after ten minutes at the most, so it is
// taken anew before that; who waited for it meanwhile gets it first, and the talk hears nothing until it has it back.
import type { PcmHandle, PcmSource } from "./recorder";

export const MIC_TURN_MS = 9 * 60_000;

export interface LiveMicDeps {
  source: PcmSource;
  take(): Promise<{ done(): Promise<void> | void; readonly lost: Promise<unknown> }>;
  sound(pcm: Uint8Array): void;
  /** It can't be heard: `denied` when the system lets MOSS have no microphone. */
  failed(denied: boolean): void;
  /** How long one turn is held. */
  turnMs?: number;
}

export class LiveMic {
  #over = false;
  #end: (() => void) | undefined;

  constructor(private readonly d: LiveMicDeps) {}

  async run(): Promise<void> {
    while (!this.#over) {
      let turn: Awaited<ReturnType<LiveMicDeps["take"]>> | undefined;
      let mic: PcmHandle | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let closed = false;
      try {
        turn = await this.d.take();
        if (this.#over) return;
        const ended = new Promise<"gone" | "over">((done) => {
          this.#end = () => done("over");
          timer = setTimeout(() => done("over"), this.d.turnMs ?? MIC_TURN_MS);
          void turn!.lost.then(() => done("over"), () => undefined);
          void this.d.source({ chunk: (pcm) => { if (!this.#over) this.d.sound(pcm); }, end: () => done("gone") }).then((m) => { mic = m; if (closed) m.stop(); }, (err: unknown) => {
            if (this.#over || closed) return;
            this.#over = true;
            this.d.failed((err as { name?: unknown } | null)?.name === "NotAllowedError");
            done("over");
          });
        });
        // The device went away (a headset taken off): the next one is opened, but not in a rush.
        if ((await ended) === "gone" && !this.#over) await new Promise((r) => setTimeout(r, 500));
      } catch {
        if (!this.#over) { this.#over = true; this.d.failed(false); }
      } finally {
        clearTimeout(timer);
        closed = true;
        mic?.stop();
        await Promise.resolve(turn?.done()).catch(() => undefined);
      }
    }
  }

  stop(): void {
    this.#over = true;
    this.#end?.();
  }
}
