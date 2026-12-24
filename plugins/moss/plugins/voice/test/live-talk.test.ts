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
