// The voice of a talk, played as it comes (`frames.ts`: sound and cuts). A conversation's sound has no end of its own, and some providers send their silence too: a
// stretch that is heard takes the device's speech turn, and lets it go when nothing was heard for a while, so nobody waits for a voice that says nothing.
import { HOP, measure, type HopFrame } from "./levels";
import { SAMPLE_RATE, type AudioContextLike, type AudioSourceLike, type DeviceTurn } from "./player";

/** Quieter than this is silence. */
const HEARD = 0.004;
/** How long nothing may be heard before the turn is let go. */
export const QUIET_MS = 1_500;
/** A turn is taken anew before the platform ends it (`limitMs`, ten minutes at most). */
export const TURN_MS = 9 * 60_000;
/** Before the first piece of a stretch, so that one that comes late leaves no gap. */
const LEAD_SECONDS = 0.08;
/** What waits for the device longer than this is no conversation any more: 10 s. */
const WAITING_MAX = 10 * SAMPLE_RATE * 2;

export interface LiveVoiceDeps {
  audio(): AudioContextLike;
  take(): Promise<DeviceTurn>;
  cues?: { frames(frames: readonly HopFrame[], audioNow: number): void; cut(): void };
  changed?(sounding: boolean): void;
  now?(): number;
}

export class LiveVoice {
  #ctx: AudioContextLike | undefined;
  #turn: DeviceTurn | undefined;
  #since = 0;
  #taking = false;
  #waiting: Uint8Array[] = [];
  #size = 0;
  readonly #sources = new Set<AudioSourceLike>();
  #cursor = 0;
  /** When sound was last heard to come (epoch ms), and the timer that lets the turn go. */
  #timer: ReturnType<typeof setTimeout> | undefined;
  #over = false;
  /** Bytes played, for the run's counters. */
  played = 0;

  constructor(private readonly d: LiveVoiceDeps) {}

  /** 16-bit mono at 24 kHz, in whole samples. */
  push(bytes: Uint8Array): void {
    if (this.#over || bytes.length < 2) return;
    const heard = loud(bytes);
    if (this.#turn === undefined) {
      // Silence before anything is said is no sound.
      if (!heard && !this.#taking) return;
      this.#waiting.push(bytes);
      this.#size += bytes.length;
      while (this.#size > WAITING_MAX) this.#size -= this.#waiting.shift()!.length;
      if (!this.#taking) void this.#take();
      return;
    }
    this.#play(bytes);
    if (heard) this.#quiet();
  }

  /** The voice was cut off: nothing of it sounds any more. */
  cut(): void {
    this.#waiting = [];
    this.#size = 0;
    if (this.#sources.size > 0) this.d.cues?.cut();
    for (const s of this.#sources) {
      s.onended = null;
      try { s.stop(); } catch { /* it has ended */ }
      s.disconnect?.();
    }
    this.#sources.clear();
    this.#cursor = 0;
  }

  close(): void {
    this.#over = true;
    this.cut();
    this.#let();
  }

  async #take(): Promise<void> {
    this.#taking = true;
    try {
      const turn = await this.d.take();
      if (this.#over) return void Promise.resolve(turn.done()).catch(() => undefined);
      this.#turn = turn;
      this.#since = this.#now();
      void turn.lost.then(() => { if (this.#turn === turn) { this.#turn = undefined; this.cut(); this.#told(); } }, () => undefined);
      this.#told();
      const all = this.#waiting;
      this.#waiting = [];
      this.#size = 0;
      for (const b of all) this.#play(b);
      this.#quiet();
    } catch {
      // Refused: nothing sounds, and the next words ask again.
      this.#waiting = [];
      this.#size = 0;
    } finally {
      this.#taking = false;
    }
  }

  #now(): number { return (this.d.now ?? Date.now)(); }
  #told(): void { this.d.changed?.(this.#turn !== undefined); }

  /** The turn goes once nothing is left to hear, or anew when it is old. */
  #quiet(): void {
    clearTimeout(this.#timer);
    const left = this.#ctx === undefined ? 0 : Math.max(0, this.#cursor - this.#ctx.currentTime) * 1000;
    this.#timer = setTimeout(() => this.#let(), left + QUIET_MS);
    if (this.#now() - this.#since > TURN_MS && !this.#taking) {
      const old = this.#turn;
      this.#turn = undefined;
      void Promise.resolve(old?.done()).catch(() => undefined);
      void this.#take();
    }
  }

  #let(): void {
    clearTimeout(this.#timer);
    const turn = this.#turn;
    this.#turn = undefined;
    if (turn === undefined) return;
    void Promise.resolve(turn.done()).catch(() => undefined);
    this.#told();
  }

  #play(bytes: Uint8Array): void {
    const n = bytes.length >> 1;
    const samples = new Float32Array(n);
    const view = new DataView(bytes.buffer, bytes.byteOffset, n * 2);
    for (let i = 0; i < n; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
    const ctx = (this.#ctx ??= this.d.audio());
    void ctx.resume?.();
    const buffer = ctx.createBuffer(1, n, SAMPLE_RATE);
    buffer.getChannelData(0).set(samples);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);
    const start = this.#cursor > ctx.currentTime ? this.#cursor : ctx.currentTime + LEAD_SECONDS;
    this.#cursor = start + buffer.duration;
    src.onended = () => { this.#sources.delete(src); src.disconnect?.(); };
    this.#sources.add(src);
    src.start(start);
    this.played += bytes.length;
    this.d.cues?.frames(measure(samples, SAMPLE_RATE, start + (ctx.outputLatency ?? ctx.baseLatency ?? 0), HOP), ctx.currentTime);
  }
}

/** Whether there is anything to hear in it. */
function loud(bytes: Uint8Array): boolean {
  const n = bytes.length >> 1, view = new DataView(bytes.buffer, bytes.byteOffset, n * 2);
  for (let i = 0; i < n; i += 4) if (Math.abs(view.getInt16(i * 2, true)) > HEARD * 32768) return true;
  return false;
}
