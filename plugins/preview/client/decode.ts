// Turns baguette's AVCC chunks into pictures: the avcC description configures an H.264 decoder, key and delta frames feed it, a JPEG seed paints
// at once. NOTHING is drawn until a key frame has come in this stream: a delta frame needs the frame before it, and after a restart the new run
// starts from a key frame, so deltas, and seeds, that come first are dropped.
import type { Decoders } from "@waifucave/moss-plugin-sdk/screen-viewer";
import { AVCC_TAG, type AvccChunk } from "../shared/avcc";

export interface Drawn { source: CanvasImageSource; width: number; height: number; close(): void }

export class FrameDecoder {
  readonly #d: Decoders;
  readonly #draw: (p: Drawn) => void;
  readonly #fail: (message: string) => void;
  #decoder: VideoDecoder | undefined;
  #keyed = false;
  #n = 0;

  constructor(decoders: Decoders, draw: (p: Drawn) => void, fail: (message: string) => void) {
    this.#d = decoders;
    this.#draw = draw;
    this.#fail = fail;
  }

  /** Whether a key frame has been decoded in this stream. */
  get keyed(): boolean {
    return this.#keyed;
  }

  push(c: AvccChunk): void {
    if (c.tag === AVCC_TAG.config) return this.#configure(c.payload);
    if (c.tag === AVCC_TAG.key) {
      this.#keyed = true;
      return this.#decode("key", c.payload);
    }
    if (!this.#keyed) return;
    if (c.tag === AVCC_TAG.delta) return this.#decode("delta", c.payload);
    if (c.tag === AVCC_TAG.seed) {
      void this.#d.decodeImage(c.payload).then((p) => this.#draw({ source: p.image, width: p.width, height: p.height, close: () => p.close() }), () => undefined);
    }
  }

  #configure(avcC: Uint8Array): void {
    const { VideoDecoder: Dec } = this.#d;
    if (Dec === undefined || this.#d.EncodedVideoChunk === undefined) return this.#fail("no decoder");
    if (avcC.byteLength < 4) return;
    const hex = (n: number) => n.toString(16).padStart(2, "0");
    this.#decoder?.close();
    this.#keyed = false;
    this.#decoder = new Dec({
      output: (f) => this.#draw({ source: f, width: f.displayWidth, height: f.displayHeight, close: () => f.close() }),
      error: (e) => this.#fail(e.message),
    });
    this.#decoder.configure({ codec: `avc1.${hex(avcC[1]!)}${hex(avcC[2]!)}${hex(avcC[3]!)}`, description: avcC });
  }

  #decode(type: "key" | "delta", data: Uint8Array): void {
    const Chunk = this.#d.EncodedVideoChunk;
    if (this.#decoder === undefined || Chunk === undefined) return;
    try {
      this.#decoder.decode(new Chunk({ type, timestamp: this.#n++ * 33_333, data }));
    } catch (err) {
      this.#fail(err instanceof Error ? err.message : String(err));
    }
  }

  close(): void {
    try { this.#decoder?.close(); } catch { /* already closed */ }
    this.#decoder = undefined;
  }
}
