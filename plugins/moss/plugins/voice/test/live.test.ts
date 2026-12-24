// A talk's voice and microphone (`src/live-voice.ts`, `src/live-mic.ts`) on a stand-in for the browser's audio: no sound is played, no device is opened.
import { describe, expect, test } from "bun:test";
import { LiveMic } from "../src/live-mic";
import { LiveVoice, QUIET_MS } from "../src/live-voice";
import type { AudioContextLike, AudioSourceLike } from "../src/player";
import type { PcmSink } from "../src/recorder";

const until = async (what: () => boolean): Promise<void> => { for (let i = 0; i < 400; i++) { if (what()) return; await Bun.sleep(5); } throw new Error(`it never came: ${what}`); };
/** `ms` of sound at 24 kHz, as loud as `level`. */
const pcm = (ms: number, level = 0.5): Uint8Array => new Uint8Array(new Int16Array(24 * ms).fill(Math.round(level * 32_767)).buffer);

function audio() {
  const a = { currentTime: 0, started: [] as { at: number; seconds: number; stopped: boolean }[] };
  const ctx: AudioContextLike = {
    get currentTime() { return a.currentTime; }, destination: {},
    createBuffer: (_c, length, rate) => { const data = new Float32Array(length); return { getChannelData: () => data, duration: length / rate }; },
    createBufferSource: () => {
      let me: (typeof a.started)[number] | undefined;
      const s: AudioSourceLike = { buffer: null, onended: null, connect: () => undefined, start: (at = 0) => { me = { at, seconds: (s.buffer as { duration: number }).duration, stopped: false }; a.started.push(me); }, stop: () => { me!.stopped = true; } };
      return s;
    },
  };
  return Object.assign(a, { ctx });
}
function turns() {
  const t = { taken: 0, done: 0, lose: (_: string): void => {}, wait: undefined as Promise<void> | undefined };
  return Object.assign(t, { take: async () => { await t.wait; t.taken++; return { done: () => { t.done++; }, lost: new Promise<string>((r) => { t.lose = r; }) }; } });
}

describe("the voice", () => {
  test("silence takes no turn; what is heard takes the device's and is played piece after piece; it is let go once nothing is heard", async () => {
    const a = audio(), t = turns(), told: boolean[] = [];
    const v = new LiveVoice({ audio: () => a.ctx, take: t.take, changed: (s) => told.push(s) });
    v.push(pcm(100, 0));
    await Bun.sleep(5);
    expect([t.taken, a.started]).toEqual([0, []]);
    v.push(pcm(100));
    v.push(pcm(100));
    await until(() => a.started.length === 2);
    v.push(pcm(100, 0));
    expect(a.started.map((s) => Number(s.at.toFixed(2)))).toEqual([0.08, 0.18, 0.28]);
    expect([t.taken, told]).toEqual([1, [true]]);
    a.currentTime = 1;
    await Bun.sleep(QUIET_MS + 400);
    expect([t.done, told]).toEqual([1, [true, false]]);
    v.close();
  });

  test("cut off: nothing of it sounds any more, and what comes after it does", async () => {
    const a = audio(), t = turns();
    const v = new LiveVoice({ audio: () => a.ctx, take: t.take });
    v.push(pcm(200));
    await until(() => a.started.length === 1);
    v.push(pcm(200));
    v.cut();
    expect(a.started.map((s) => s.stopped)).toEqual([true, true]);
    v.push(pcm(50));
    expect(a.started.at(-1)).toMatchObject({ at: 0.08, stopped: false });
    v.close();
    expect([a.started.at(-1)!.stopped, t.done]).toEqual([true, 1]);
  });

  test("cut off while it waits for another's voice: none of it is played", async () => {
    const a = audio(), t = turns();
    let free!: () => void;
    t.wait = new Promise((r) => { free = r; });
    const v = new LiveVoice({ audio: () => a.ctx, take: t.take });
    v.push(pcm(200));
    v.cut();
    free();
    await until(() => t.taken === 1);
    await Bun.sleep(5);
    expect(a.started).toEqual([]);
    v.close();
  });

  test("a turn that has grown old is taken anew, and one the platform ends stops the sound until there is more", async () => {
    const a = audio(), t = turns();
    let now = 0;
    const v = new LiveVoice({ audio: () => a.ctx, take: t.take, now: () => now });
    v.push(pcm(100));
    await until(() => a.started.length === 1);
    now = 10 * 60_000;
    v.push(pcm(100));
    v.push(pcm(100));
    await until(() => t.taken === 2 && a.started.length === 3);
    expect(t.done).toBe(1);
    t.lose("limit");
    await Bun.sleep(5);
    expect(a.started.every((s) => s.stopped)).toBe(true);
    v.push(pcm(100));
    await until(() => t.taken === 3 && a.started.length === 4);
    v.close();
  });
});

describe("the microphone", () => {
  function mic(o: { refuse?: Error; turnMs?: number } = {}) {
    const m = { sinks: [] as PcmSink[], open: 0, heard: 0, failed: [] as boolean[] }, t = turns();
    const live = new LiveMic({
      take: t.take, sound: (b) => { m.heard += b.length; }, failed: (d) => { m.failed.push(d); }, ...(o.turnMs !== undefined ? { turnMs: o.turnMs } : {}),
      source: async (sink) => { if (o.refuse !== undefined) throw o.refuse; m.sinks.push(sink); m.open++; return { stop: () => { m.open--; } }; },
    });
    return Object.assign(m, { t, live, done: live.run() });
  }

  test("it stays open while the talk lasts, and is closed with it", async () => {
    const m = mic();
    await until(() => m.open === 1);
    m.sinks[0]!.chunk(new Uint8Array(100));
    m.live.stop();
    await m.done;
    m.sinks[0]!.chunk(new Uint8Array(100));
    expect([m.heard, m.open, m.t.taken, m.t.done, m.failed]).toEqual([100, 0, 1, 1, []]);
  });

  test("its turn is taken anew before the platform ends it, and a device that went away is opened again", async () => {
    const m = mic({ turnMs: 30 });
    await until(() => m.t.taken >= 2 && m.open === 1);
    expect(m.t.done).toBe(m.t.taken - 1);
    m.live.stop();
    await m.done;
    expect(m.open).toBe(0);
    const gone = mic();
    await until(() => gone.open === 1);
    gone.sinks[0]!.end();
    await until(() => gone.sinks.length === 2);
    gone.live.stop();
    await gone.done;
    expect(gone.failed).toEqual([]);
  });

  test("one that isn't allowed, or doesn't open, says so once", async () => {
    const no = Object.assign(new Error("no"), { name: "NotAllowedError" });
    for (const [err, denied] of [[no, true], [new Error("busy"), false]] as const) {
      const m = mic({ refuse: err });
      await m.done;
      expect([m.failed, m.t.done]).toEqual([[denied], 1]);
    }
  });
});
