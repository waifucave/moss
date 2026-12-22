// What the watched computer plays, played here (protocol `SCREEN_FRAME_SOUND`): Opus packets of 20 ms, decoded by the page's own decoder and laid one after the
// other on its clock. A little is kept in hand so an uneven link isn't heard; what comes too late to stay near the picture is left out.

/** What plays the packets: the page's own by default (`browserSound`), a fake in tests. */
export interface SoundOut {
  packet(opus: Uint8Array, timestampUs: number): void;
  close(): void;
}

/** Kept in hand when the sound begins or begins again, and the most it may lag behind. Seconds. */
export const SOUND_IN_HAND_S = 0.08;
export const SOUND_LAG_MAX_S = 0.35;

/** Where each piece goes on the player's clock: right after the last, or a little ahead when there was a gap; undefined: left out. */
export class Playhead {
  #next = 0;

  place(now: number, seconds: number): number | undefined {
    if (this.#next < now) this.#next = now + SOUND_IN_HAND_S;
    if (this.#next > now + SOUND_LAG_MAX_S) return undefined;
    const at = this.#next;
    this.#next += seconds;
    return at;
  }
}

/** The page's own decoder and player, or undefined where it has none. A page may not sound before the person pressed something in it: opened from elsewhere, it
 *  is heard from his first press or key here. */
export function browserSound(): SoundOut | undefined {
  if (typeof AudioDecoder !== "function" || typeof AudioContext !== "function") return undefined;
  const context = new AudioContext({ sampleRate: 48_000, latencyHint: "interactive" });
  const head = new Playhead();
  let decoder: AudioDecoder | undefined;
  const open = (): AudioDecoder => {
    const d = new AudioDecoder({
      output: (data) => {
        try {
          const at = head.place(context.currentTime, data.numberOfFrames / data.sampleRate);
          if (at === undefined || context.state === "closed") return;
          const buffer = context.createBuffer(data.numberOfChannels, data.numberOfFrames, data.sampleRate);
          for (let c = 0; c < data.numberOfChannels; c++) data.copyTo(buffer.getChannelData(c), { planeIndex: c, format: "f32-planar" });
          const source = context.createBufferSource();
          source.buffer = buffer;
          source.connect(context.destination);
          source.start(at);
        } finally {
          data.close();
        }
      },
      // A packet it can't read: the next one gets a new decoder.
      error: () => { decoder = undefined; },
    });
    d.configure({ codec: "opus", sampleRate: 48_000, numberOfChannels: 2 });
    return d;
  };
  const wake = (): void => { void context.resume().catch(() => undefined); };
  const asleep = (on: boolean): void => { for (const e of ["pointerdown", "keydown"]) (on ? addEventListener : removeEventListener)(e, wake, true); };
  context.onstatechange = () => asleep(context.state === "suspended");
  asleep(context.state === "suspended");
  wake();
  return {
    packet: (opus, timestamp) => {
      try {
        decoder ??= open();
        decoder.decode(new EncodedAudioChunk({ type: "key", timestamp, data: opus as Uint8Array<ArrayBuffer> }));
      } catch {
        decoder = undefined;
      }
    },
    close: () => {
      if (decoder !== undefined && decoder.state !== "closed") decoder.close();
      decoder = undefined;
      context.onstatechange = null;
      asleep(false);
      void context.close().catch(() => undefined);
    },
  };
}
