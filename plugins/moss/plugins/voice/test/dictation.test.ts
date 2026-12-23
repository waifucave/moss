// A dictation: cut into phrases at the pauses (`src/phrases.ts`), each written down and put into the box in the order spoken (`src/dictation.ts`).
import { describe, expect, test } from "bun:test";
import { Dictation, QUIET_LIMIT_MS, type DictationWorld } from "../src/dictation";
import { Phrases } from "../src/phrases";
import type { PcmSink } from "../src/recorder";

const RATE = 16_000;
/** `seconds` of a tone this loud (0 to 1), as 16-bit PCM. */
function sound(seconds: number, loud: number): Uint8Array {
  const out = new Int16Array(Math.round(RATE * seconds));
  for (let i = 0; i < out.length; i++) out[i] = Math.round(Math.sin((2 * Math.PI * 220 * i) / RATE) * loud * 0x7fff);
  return new Uint8Array(out.buffer);
}
const join = (...parts: Uint8Array[]): Uint8Array => { const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { all.set(p, at); at += p.length; } return all; };
const seconds = (bytes: number): number => bytes / 2 / RATE;

/** The phrases of a recording that arrives in pieces of `piece` bytes, by their length in seconds. */
function cut(pcm: Uint8Array, piece = 2730): number[] {
  const out: number[] = [];
  const p = new Phrases({ begin: () => void out.push(0), piece: (x) => { out[out.length - 1]! += x.length; }, end: () => undefined });
  for (let i = 0; i < pcm.length; i += piece) p.push(pcm.slice(i, i + piece));
  p.finish();
  return out.map((b) => Math.round(seconds(b) * 10) / 10);
}

describe("phrases", () => {
  test("a pause of most of a second ends one; a breath doesn't; what came just before is kept", () => {
    expect(cut(join(sound(1, 0), sound(1.5, 0.2), sound(0.3, 0), sound(1, 0.2), sound(1.2, 0), sound(0.8, 0.2), sound(1, 0)))).toEqual([3.7, 1.7]);
  });
  test("silence, a hum of the room and a click are none", () => {
    expect(cut(sound(5, 0))).toEqual([]);
    expect(cut(sound(5, 0.004))).toEqual([]);
    expect(cut(join(sound(1, 0), sound(0.02, 0.9), sound(1, 0)))).toEqual([]);
  });
  test("someone who never pauses is cut inside the minute a recording may last, and nothing of it is lost", () => {
    const word = join(sound(0.4, 0.2), sound(0.1, 0));
    const got = cut(join(...Array.from({ length: 240 }, () => word)));
    expect(got.every((s) => s <= 51)).toBe(true);
    expect(got.reduce((a, b) => a + b, 0)).toBeCloseTo(120, 0);
  });
  test("a fan that starts while he speaks becomes the room", () => {
    expect(cut(join(sound(1, 0), sound(1, 0.3), sound(10, 0.03), sound(1, 0.3), sound(1.5, 0.03))).length).toBe(2);
  });
});

function world(o: { heard?: (n: number) => Promise<{ text?: string; note?: string }>; refuse?: true } = {}) {
  const box: string[] = [], phases: string[] = [], opened: string[] = [], closed: string[] = [], aborted: string[] = [];
  let sink: PcmSink | undefined, stopped = 0, turns = 0, n = 0;
  const w: DictationWorld = {
    source: async (s) => { if (o.refuse) throw new Error("no microphone"); sink = s; return { stop: () => { stopped++; } }; },
    take: async () => ({ done: () => { turns++; } }),
    open: async (id) => { opened.push(id); return { write: async () => undefined, close: async () => { closed.push(id); }, abort: async () => { aborted.push(id); } }; },
    heard: async (id) => (o.heard ?? (async (i: number) => ({ text: `phrase ${i}.` })))(Number(id)),
    insert: (words) => { box.push(words); },
    changed: (phase, note) => { phases.push(note === undefined ? phase : `${phase}: ${note}`); },
    words: { refused: "refused", quiet: "quiet", long: "long" }, plain: (s) => s.trim(), id: () => String(++n),
  };
  return { d: new Dictation(w), box, phases, opened, closed, aborted, say: (pcm: Uint8Array) => sink!.chunk(pcm), stopped: () => stopped, turns: () => turns };
}
const settle = () => new Promise((r) => setTimeout(r, 20));

describe("a dictation", () => {
  test("puts each phrase into the box while he goes on, and the last one after he stopped", async () => {
    const w = world();
    await w.d.start();
    w.say(join(sound(1, 0.2), sound(1, 0)));
    await settle();
    expect(w.box).toEqual(["", "phrase 1."]);
    expect(w.phases).toEqual(["listening"]);
    w.say(sound(1, 0.2));
    w.d.stop();
    await settle();
    expect(w.box).toEqual(["", "phrase 1.", "phrase 2."]);
    expect(w.phases).toEqual(["listening", "hearing", "idle"]);
    expect([w.stopped(), w.turns()]).toEqual([1, 1]);
  });
  test("keeps the order when an earlier phrase takes longer to write down", async () => {
    const w = world({ heard: async (i) => { await new Promise((r) => setTimeout(r, i === 1 ? 15 : 0)); return { text: `${i}` }; } });
    await w.d.start();
    w.say(join(sound(1, 0.2), sound(1, 0), sound(1, 0.2), sound(1, 0)));
    w.d.stop();
    await new Promise((r) => setTimeout(r, 50));
    expect(w.box).toEqual(["", "1", "2"]);
  });
  test("a cough written down as nothing says nothing; a refusal ends it and is told", async () => {
    const w = world({ heard: async (i) => (i === 1 ? { text: "" } : { note: "No connection." }) });
    await w.d.start();
    w.say(join(sound(1, 0.2), sound(1, 0)));
    await settle();
    expect(w.phases).toEqual(["listening"]);
    w.say(join(sound(1, 0.2), sound(1, 0)));
    await settle();
    expect(w.phases).toEqual(["listening", "hearing", "idle: No connection."]);
    expect(w.stopped()).toBe(1);
  });
  test("the microphone closes by itself after a minute of nothing", async () => {
    const w = world();
    await w.d.start();
    w.say(sound(QUIET_LIMIT_MS / 1000 + 1, 0));
    await settle();
    expect(w.phases).toEqual(["listening", "hearing", "idle: quiet"]);
    expect(w.stopped()).toBe(1);
  });
  test("a microphone that doesn't open is told; its turn is given back", async () => {
    const w = world({ refuse: true });
    await w.d.start();
    expect(w.phases).toEqual(["listening", "idle: refused"]);
    expect(w.turns()).toBe(1);
  });
  test("its box going away ends it, and nothing more is written", async () => {
    const w = world();
    await w.d.start();
    w.say(sound(1, 0.2));
    w.d.drop();
    await settle();
    expect(w.box).toEqual([""]);
    expect(w.aborted).toEqual(["1"]);
    expect(w.stopped()).toBe(1);
  });
});
