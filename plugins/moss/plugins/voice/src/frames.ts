// What comes out of a conversation, in one stream: a byte for the kind, four for the length (little-endian), then the frame. 1 is sound (16-bit mono at 24 kHz),
// 0 an event as JSON, 2 the voice cut off: what waits to be played goes. A provider's `talk` answers the first two (`speechConversationHandlers` of the runtime
// package); the host half hands sound and cuts on to the player the same way.
export const EVENT = 0, SOUND = 1, CUT = 2;
/** No event or piece of sound is near this long: a stream that says so isn't one of these. */
const MOST = 4 * 1024 * 1024;

export function frame(kind: number, body: Uint8Array = new Uint8Array(0)): Uint8Array {
  const out = new Uint8Array(5 + body.length);
  out[0] = kind;
  new DataView(out.buffer).setUint32(1, body.length, true);
  out.set(body, 5);
  return out;
}

/** The frames of a stream, however its pieces were cut. */
export async function* frames(stream: Pick<ReadableStream<Uint8Array>, "getReader">): AsyncGenerator<{ kind: number; body: Uint8Array }> {
  const reader = stream.getReader();
  let held: Uint8Array = new Uint8Array(0);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      const all = new Uint8Array(held.length + value.length);
      all.set(held);
      all.set(value, held.length);
      const view = new DataView(all.buffer);
      let at = 0;
      while (all.length - at >= 5) {
        const size = view.getUint32(at + 1, true);
        if (size > MOST) throw new Error("this isn't a conversation's stream");
        if (all.length - at < 5 + size) break;
        yield { kind: all[at]!, body: all.slice(at + 5, at + 5 + size) };
        at += 5 + size;
      }
      held = all.slice(at);
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}
