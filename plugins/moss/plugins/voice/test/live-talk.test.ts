// The background part's side of a talk (`client/live.ts`): the microphone is open while the person is heard, the voice plays, and both go with the talk.
import { expect, test } from "bun:test";
import type { PluginApi } from "@waifucave/moss-plugin-sdk";
import { liveTalk } from "../client/live";
import { frame, SOUND } from "../src/frames";
import type { PcmSink } from "../src/recorder";

const until = async (what: () => boolean): Promise<void> => { for (let i = 0; i < 400; i++) { if (what()) return; await Bun.sleep(5); } throw new Error(`it never came: ${what}`); };

test("it opens with the talk, closes while the microphone is off, and is all gone when it is over", async () => {
  const w = { open: 0, sinks: [] as PcmSink[], heard: 0, streams: 0, turns: [] as string[], on: [] as boolean[], calls: [] as unknown[] };
  let voice!: (s: ReadableStream<Uint8Array>, m: Record<string, unknown>) => void;
  const api = {
    turns: { take: async (name: string) => { w.turns.push(name); return { done: () => { w.turns.splice(w.turns.indexOf(name), 1); }, lost: new Promise(() => {}) }; } },
    streams: {
      accept: (_: string, l: typeof voice) => { voice = l; return () => undefined; },
      open: async () => { w.streams++; return { getWriter: () => ({ write: async (b: Uint8Array) => { w.heard += b.length; }, close: async () => { w.streams--; } }) }; },
    },
    host: { call: async (...a: unknown[]) => { w.calls.push(a); } },
  } as unknown as PluginApi;
  const live = liveTalk({
    api, audio: () => ({ currentTime: 0, destination: {}, createBuffer: (_c: number, n: number) => ({ getChannelData: () => new Float32Array(n), duration: n / 24_000 }), createBufferSource: () => ({ buffer: null, onended: null, connect: () => undefined, start: () => undefined, stop: () => undefined }) }) as never,
    source: () => async (sink) => { w.sinks.push(sink); w.open++; return { stop: () => { w.open--; } }; }, cues: { frames: () => undefined, cut: () => undefined } as never, on: (o) => w.on.push(o), changed: () => undefined,
  });
  const state = (s: Record<string, unknown>) => live.tell({ talk: "talk_1", session: "s_1", ...s });
  state({ phase: "starting" });
  state({ phase: "listening" });
  await until(() => w.open === 1);
  w.sinks[0]!.chunk(new Uint8Array(100));
  await until(() => w.heard === 100);
  voice(new ReadableStream({ start(c) { c.enqueue(frame(SOUND, new Uint8Array(new Int16Array(2_400).fill(9_000).buffer))); } }), { talk: "talk_1" });
  await until(() => w.turns.includes("device/speech"));
  state({ phase: "listening", muted: true });
  await until(() => w.open === 0);
  state({ phase: "listening" });
  await until(() => w.open === 1 && w.sinks.length === 2);
  live.tell({ talk: "talk_old", session: "s_1", phase: "over" });
  expect(w.open).toBe(1);
  state({ phase: "over" });
  await until(() => w.open === 0 && w.turns.length === 0 && w.streams === 0);
  expect([w.on, w.calls]).toEqual([[true, false], []]);
  live.close();
});

/** A talk's part with a host half that can go: while it is gone no stream opens and no call answers. */
function part() {
  const w = { open: 0, sinks: [] as PcmSink[], turns: [] as string[], on: [] as boolean[], asked: 0, stays: [] as unknown[], gone: false, /** The next piece isn't taken. */ broken: false, talk: undefined as unknown, writers: 0 };
  const api = {
    turns: { take: async (name: string) => { w.turns.push(name); return { done: () => { w.turns.splice(w.turns.indexOf(name), 1); }, lost: new Promise(() => {}) }; } },
    streams: {
      accept: () => () => undefined,
      open: async () => { if (w.gone) throw new Error("no host half accepts it"); w.writers++; return { getWriter: () => ({ write: async () => { if (w.broken) { w.broken = false; throw new Error("the reader went"); } if (w.gone) throw new Error("the reader went"); }, close: async () => undefined }) }; },
    },
    host: { call: async (name: string, args: unknown) => { if (name === "talkStays") w.stays.push(args); if (name === "talkNow") w.asked++; if (w.gone) throw new Error("the plugin crashed"); return w.talk; } },
  } as unknown as PluginApi;
  const live = liveTalk({
    api, audio: () => { throw new Error("nothing is played here"); }, source: () => async (sink) => { w.sinks.push(sink); w.open++; return { stop: () => { w.open--; } }; },
    cues: { frames: () => undefined, cut: () => undefined } as never, on: (o) => w.on.push(o), changed: () => undefined,
  });
  return Object.assign(w, { live, speak: () => { w.sinks.at(-1)!.chunk(new Uint8Array(100)); } });
}
const ON = { talk: "talk_1", session: "s_1", phase: "listening" };

test("the plugin's host half went, and with it the talk: the microphone closes by itself", async () => {
  const w = part();
  w.live.tell(ON);
  await until(() => w.open === 1);
  w.speak();
  await until(() => w.writers === 1);
  w.gone = true;
  w.speak();
  await until(() => w.open === 0);
  expect([w.turns, w.on]).toEqual([[], [true, false]]);
  w.live.close();
});

test("a host half started anew knows of no talk: the microphone closes; one that only lost the stream goes on being heard", async () => {
  for (const goes of [false, true]) {
    const w = part();
    w.live.tell(ON);
    await until(() => w.open === 1);
    w.speak();
    await until(() => w.writers === 1);
    w.broken = true;
    w.talk = goes ? ON : null;
    w.speak();
    await until(() => w.asked === 1);
    await Bun.sleep(10);
    expect(w.open).toBe(goes ? 1 : 0);
    if (goes) { w.speak(); await until(() => w.writers === 2); }
    w.live.close();
    await until(() => w.open === 0);
  }
});

test("a host half that says no talk is on ends the one this part still has", async () => {
  const w = part();
  w.live.tell({ ...ON, muted: true });
  expect(w.on).toEqual([true]);
  w.live.tell({ none: true });
  expect(w.on).toEqual([true, false]);
  w.live.close();
});

test("a talk taken up by a host half started anew: a microphone he switched off stays off; one that was on is said to be; of one this part never had it says nothing", async () => {
  for (const was of ["off", "on", "unknown"]) {
    const w = part();
    if (was !== "unknown") w.live.tell({ ...ON, ...(was === "off" ? { muted: true } : {}) });
    if (was === "on") await until(() => w.open === 1);
    const opened = w.sinks.length;
    w.live.tell({ none: true });
    await until(() => w.open === 0);
    w.live.tell({ ...ON, phase: "starting", muted: true, unsure: true });
    await Bun.sleep(10);
    expect([was, w.sinks.length, w.stays]).toEqual([was, opened, was === "on" ? [{ talk: "talk_1" }] : []]);
    if (was === "on") { w.live.tell(ON); await until(() => w.open === 1); }
    w.live.close();
  }
});

test("a microphone stream that opens after mute and unmute sends only new sound", async () => {
  const sinks: PcmSink[] = [], sent: number[] = [];
  let release!: () => void;
  const opening = new Promise<void>(resolve => { release = resolve; });
  const api = {
    turns: { take: async () => ({ done() {}, lost: new Promise(() => {}) }) },
    streams: {
      accept: () => () => undefined,
      open: async () => { await opening; return { getWriter: () => ({
        write: async (bytes: Uint8Array) => { sent.push(bytes[0]!); }, close: async () => undefined,
      }) }; },
    },
  } as unknown as PluginApi;
  const live = liveTalk({
    api, audio: () => { throw new Error("no playback"); },
    source: () => async sink => { sinks.push(sink); return { stop() {} }; },
    cues: { frames() {}, cut() {} } as never, on() {}, changed() {},
  });
  try {
    live.tell(ON);
    await until(() => sinks.length === 1);
    sinks[0]!.chunk(new Uint8Array([5, 0]));
    live.tell({ ...ON, muted: true });
    live.tell(ON);
    await until(() => sinks.length === 2);
    sinks[1]!.chunk(new Uint8Array([9, 0]));
    release();
    await until(() => sent.length > 0);
    expect(sent).toEqual([9]);
  } finally { release(); live.close(); }
});
