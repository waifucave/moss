// A talk (`src/talking.ts`): what is said becomes the session's message, the answer is spoken while it is written, and what was talked over goes along with the
// next message. The provider and the session are stand-ins; no sound is played and nothing is heard.
import { describe, expect, test } from "bun:test";
import { CUT, frame, frames, SOUND } from "../src/frames";
import { Talking, type AnswerPiece, type Said, type TalkState } from "../src/talking";

const until = async (what: () => boolean): Promise<void> => { for (let i = 0; i < 400; i++) { if (what()) return; await Bun.sleep(5); } throw new Error(`it never came: ${what}`); };

function talk(o: { words?: "agent" | "itself"; say?: (s: Said) => Promise<unknown>; now?: () => number; renewMs?: number; gone?: true; takenUp?: true; stop?: (n: number) => Promise<unknown>; lastWordMs?: number; onlyAsked?: true } = {}) {
  const t = {
    opened: [] as [string, boolean][], pieces: [] as (AnswerPiece & { of: string })[], heard: [] as number[], stopped: [] as string[], left: 0, hushed: 0, said: [] as Said[], states: [] as TalkState[], sound: [] as Uint8Array[], over: [] as (string | undefined)[], log: [] as string[],
    out: undefined as unknown as ReadableStreamDefaultController<Uint8Array>, session: (_: Record<string, unknown>): void => {}, hold: undefined as Promise<void> | undefined,
  };
  const event = (e: Record<string, unknown>): void => t.out.enqueue(frame(0, new TextEncoder().encode(JSON.stringify(e))));
  const talking = new Talking({
    provider: {
      open: async (name, again) => { t.opened.push([name, again]); if (o.gone === true && again) return new ReadableStream<Uint8Array>({ start(c) { c.error(new Error("limit")); } }); const s = new ReadableStream<Uint8Array>({ start(c) { t.out = c; }, cancel() { t.left++; } }); if (!again) event({ type: "ready", words: o.words ?? "agent" }); return s; },
      hear: async (_n, audio) => { t.heard.push(audio.length); await t.hold; }, answer: async (of, p) => { t.pieces.push({ ...p, of }); }, stop: async (n) => { t.stopped.push(n); await o.stop?.(t.stopped.length); }, hush: async () => { t.hushed++; }, ...(o.onlyAsked ? { onlyAsked: () => true } : {}),
    },
    sound: (f) => t.sound.push(f), say: async (s) => { t.said.push(s); await o.say?.(s); }, state: (s) => t.states.push(s), over: (why) => t.over.push(why), language: "en", log: (l) => t.log.push(l),
    follow: (l) => { t.session = l; return () => { t.session = () => {}; }; }, ...(o.now !== undefined ? { now: o.now } : {}), ...(o.renewMs !== undefined ? { renewMs: o.renewMs } : {}), ...(o.takenUp ? { takenUp: true as const } : {}), ...(o.lastWordMs !== undefined ? { lastWordMs: o.lastWordMs } : {}), againMs: 5,
  });
  const done = talking.run();
  /** What an agent does with a message: it stands in the session, a turn begins, it writes, the turn ends. */
  const agent = (...es: Record<string, unknown>[]): void => { for (const e of es) t.session(e); };
  /** An answer's text as the voice was given it. */
  const spoken = (name = t.pieces.at(-1)!.answer): string => t.pieces.filter((p) => p.answer === name).map((p) => p.text ?? "").join("");
  return Object.assign(t, { talking, done, event, agent, spoken, ready: () => until(() => t.states.at(-1)?.phase === "listening") });
}
const MESSAGE = { type: "user_message", text: "x", spoken: {}, disposition: "turn" }, BEGAN = { type: "turn_started" }, ENDED = { type: "turn_completed", stopReason: "end_turn" };
const write = (delta: string) => ({ type: "assistant_delta", delta });

describe("the agent's own words", () => {
  test("a turn of the person's goes to the session; the answer is spoken while it is written, tables and code named, and ends with the turn", async () => {
    const t = talk();
    await t.ready();
    t.event({ type: "ask", id: "q1", text: "Do the tests pass?" });
    await until(() => t.said.length === 1);
    expect(t.said).toEqual([{ text: "Do the tests pass?" }]);
    expect(t.states.at(-1)!.phase).toBe("thinking");
    t.agent(MESSAGE, BEGAN, write("All forty pass. I ch"));
    await until(() => t.pieces.length > 0);
    // The first sentence sounds while the second is still being written.
    expect([t.pieces[0]!.ask, t.spoken()]).toEqual(["q1", expect.stringContaining("All forty pass.")]);
    expect(t.states.at(-1)!.phase).toBe("speaking");
    t.agent(write("anged `src/a.ts`.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n"), ENDED);
    await until(() => t.pieces.some((p) => p.end === true));
    expect(t.spoken()).toContain("I changed a.ts.");
    expect(t.spoken()).not.toContain("|");
    expect(new Set(t.pieces.map((p) => p.answer)).size).toBe(1);
    expect(t.pieces.filter((p) => p.ask !== undefined)).toHaveLength(1);
    t.event({ type: "answered", id: t.pieces[0]!.answer, how: "heard", heard: "", unheard: "" });
    await until(() => t.states.at(-1)!.phase === "listening");
    t.talking.stop();
    await until(() => t.stopped.length === 1);
    expect(t.states.at(-1)!.phase).toBe("over");
  });

  test("talked over: the sound stops at once, and the next message carries what was heard and what wasn't, also what was written after", async () => {
    const t = talk();
    await t.ready();
    t.event({ type: "ask", id: "q1", text: "Tell me." });
    await until(() => t.said.length === 1);
    t.agent(MESSAGE, BEGAN, write("One is done. Two is done. "));
    await until(() => t.pieces.length > 0);
    const { answer } = t.pieces[0]!;
    t.event({ type: "stop" });
    await until(() => t.sound.some((f) => f[0] === CUT));
    t.event({ type: "answered", id: answer, how: "interrupted", heard: "One is done.", unheard: " Two is done." });
    await Bun.sleep(10);
    t.agent(write("Three is done. "));
    t.event({ type: "ask", id: "q2", text: "Stop, only two." });
    await until(() => t.said.length === 2);
    expect(t.said[1]).toEqual({ text: "Stop, only two.", cut: { heard: "One is done.", unheard: expect.stringMatching(/^ Two is done\.\s*Three is done\.\s*$/) } });
    // The message joins the running turn: what comes now answers it, once.
    t.agent({ ...MESSAGE, disposition: "folded" }, write("Only two then. Fine. "), ENDED);
    await until(() => t.pieces.some((p) => p.ask === "q2") && t.pieces.at(-1)!.end === true);
    expect(t.spoken()).toContain("Only two then.");
    t.event({ type: "ask", id: "q3", text: "Thanks." });
    await until(() => t.said.length === 3);
    expect(t.said[2]).toEqual({ text: "Thanks." });
    t.talking.stop();
  });

  test("the word on what was heard may come after the turn: the message waits a moment for it, and goes without it when none comes", async () => {
    for (const late of [true, false]) {
      const t = talk();
      await t.ready();
      t.event({ type: "ask", id: "q1", text: "Tell me." });
      await until(() => t.said.length === 1);
      t.agent(MESSAGE, BEGAN, write("One is done. Two is done. "));
      await until(() => t.pieces.length > 0);
      t.event({ type: "stop" });
      t.event({ type: "ask", id: "q2", text: "Wait." });
      await Bun.sleep(30);
      expect(t.said).toHaveLength(1);
      if (late) t.event({ type: "answered", id: t.pieces[0]!.answer, how: "interrupted", heard: "One", unheard: " is done." });
      await until(() => t.said.length === 2);
      expect(t.said[1]!.cut).toEqual(late ? { heard: "One", unheard: " is done." } : undefined);
      t.talking.stop();
    }
  });

  test("a turn already running goes on until it ends; what the person said waits for its own turn", async () => {
    const t = talk();
    await t.ready();
    t.agent(BEGAN, write("I am still at the first thing. "));
    t.event({ type: "ask", id: "q1", text: "And then?" });
    await until(() => t.said.length === 1);
    t.agent({ ...MESSAGE, disposition: "queued" }, write("Now it is done. "), ENDED, BEGAN, write("Then the second. It is short. "), ENDED);
    await until(() => t.pieces.filter((p) => p.end === true).length === 2);
    const [first, second] = [...new Set(t.pieces.map((p) => p.answer))];
    expect(t.spoken(first)).toContain("Now it is done.");
    expect(t.pieces.find((p) => p.answer === first)!.ask).toBeUndefined();
    expect(t.pieces.find((p) => p.answer === second)).toMatchObject({ ask: "q1" });
    expect(t.spoken(second)).toContain("Then the second.");
    t.talking.stop();
  });

  test("what the person stops on the screen is spoken no further; a question is said aloud, and what they say next is a message, not its answer", async () => {
    const t = talk();
    await t.ready();
    t.agent({ type: "user_message", text: "typed", disposition: "turn" }, BEGAN, write("One is done. Two is done. "));
    await until(() => t.pieces.length > 0);
    t.agent({ type: "turn_completed", stopReason: "aborted" });
    await until(() => t.pieces.at(-1)!.drop === true);
    t.agent(BEGAN, { type: "question_asked", callId: "c1", questions: [{ question: "Which one?", options: [{ label: "The first" }, { label: "The second" }] }] });
    await until(() => t.spoken().includes("Which one?"));
    expect(t.spoken()).toContain("The first.");
    t.event({ type: "ask", id: "q1", text: "The first." });
    await until(() => t.said.length === 1);
    expect(t.said).toEqual([{ text: "The first." }]);
    t.talking.stop();
  });

  test("a message the session doesn't take is said, and the talk goes on", async () => {
    const t = talk({ say: async () => { throw new Error("This session is being moved."); } });
    await t.ready();
    t.event({ type: "ask", id: "q1", text: "Go on." });
    await until(() => t.pieces.length === 1);
    expect(t.pieces[0]).toMatchObject({ ask: "q1", text: "This session is being moved.", end: true });
    expect(t.states.at(-1)).toMatchObject({ phase: "listening", why: "This session is being moved." });
    expect(t.over).toEqual([]);
    t.talking.stop();
  });
});

describe("a voice that talks by itself", () => {
  test("the person's own words are the message, with what the voice asks for and said beside them; it always gets an answer", async () => {
    const t = talk({ words: "itself" });
    await t.ready();
    t.event({ type: "words", who: "voice", turn: "v1", text: "Shall I run them?", settled: true });
    t.event({ type: "ask", id: "w1", text: "Run the test suite.", since: [{ who: "voice", text: "Shall I run them?" }, { who: "person", text: "Yes, do." }] });
    await until(() => t.said.length === 1);
    expect(t.said[0]).toEqual({ text: "Yes, do.", through: { asks: "Run the test suite.", said: "Shall I run them?" } });
    t.agent(MESSAGE, BEGAN, ENDED);
    await until(() => t.pieces.length === 1);
    expect(t.pieces[0]).toMatchObject({ ask: "w1", text: "The agent ended its turn without an answer.", end: true });
    t.event({ type: "words", who: "voice", turn: "v2", text: "It is", settled: true, cut: true });
    t.event({ type: "ask", id: "w2", text: "Look again.", since: [] });
    await until(() => t.said.length === 2);
    expect(t.said[1]).toEqual({ text: "Look again.", cut: {}, through: { asks: "Look again." } });
    t.agent(MESSAGE, BEGAN, { type: "agent_error", message: "secret detail" });
    await until(() => t.pieces.length === 2);
    expect(t.pieces[1]!.text).toBe("The agent couldn't finish: something went wrong. The screen says what.");
    t.talking.stop();
  });
});

describe("a voice that says nothing but what it asked for", () => {
  test("what the agent says by itself isn't given to it, and the next answer to an ask is", async () => {
    const t = talk({ words: "itself", onlyAsked: true });
    await t.ready();
    t.agent(BEGAN, write("The build is done. "), ENDED);
    await Bun.sleep(10);
    expect([t.pieces, t.log, t.states.at(-1)!.phase]).toEqual([[], [], "listening"]);
    t.event({ type: "ask", id: "w1", text: "Run the tests.", since: [] });
    await until(() => t.said.length === 1);
    t.agent(MESSAGE, BEGAN, write("All pass. "), ENDED);
    await until(() => t.pieces.at(-1)?.end === true);
    expect([t.pieces[0]!.ask, t.spoken().trim()]).toEqual(["w1", "All pass."]);
    t.talking.stop();
  });

  test("an ask of a conversation that is over isn't answered in the next one", async () => {
    let now = 0;
    const t = talk({ words: "itself", onlyAsked: true, now: () => now });
    await t.ready();
    t.event({ type: "ask", id: "w1", text: "Run the tests.", since: [] });
    await until(() => t.said.length === 1);
    now = 30 * 60_000;
    t.event({ type: "end", why: "time", seconds: 1_800, costUsd: 0.5 });
    await until(() => t.opened.length === 2);
    t.agent(MESSAGE, BEGAN, write("All pass. "), ENDED);
    await Bun.sleep(10);
    expect(t.pieces).toEqual([]);
    t.talking.stop();
  });
});

describe("the conversation", () => {
  test("a stream that ends before the conversation does is taken up; one that reached its provider's time is followed by another, which says what was left", async () => {
    let now = 0;
    const t = talk({ now: () => now });
    await t.ready();
    t.out.close();
    await until(() => t.opened.length === 2);
    expect(t.opened[1]).toEqual([t.opened[0]![0], true]);
    t.agent(BEGAN, write("One is done. Two is done. "));
    await until(() => t.pieces.length > 0);
    const { answer, of } = t.pieces[0]!;
    now = 30 * 60_000;
    t.event({ type: "answered", id: answer, how: "failed", reason: "ended", heard: "One is done.", unheard: " Two is done." });
    t.event({ type: "end", why: "time", seconds: 1_800, costUsd: 0.5 });
    await until(() => t.opened.length === 3);
    expect(t.opened[2]![0]).not.toBe(of);
    t.agent(write("Three is done. "), ENDED);
    await until(() => t.pieces.at(-1)!.end === true);
    const after = t.pieces.filter((p) => p.of !== of);
    expect(after.map((p) => p.text ?? "").join("")).toMatch(/^ Two is done\.\s*Three is done\./);
    expect(t.states.at(-1)!.costUsd).toBe(0.5);
    t.talking.stop();
  });

  test("a stream is taken up anew before the platform ends it, what is still in the old one comes first, and one that broke off is taken up as well", async () => {
    const t = talk({ renewMs: 30 });
    await t.ready();
    const old = t.out;
    await until(() => t.opened.length === 2);
    expect(t.opened[1]).toEqual([t.opened[0]![0], true]);
    old.enqueue(frame(0, new TextEncoder().encode(JSON.stringify({ type: "ask", id: "q1", text: "First." }))));
    t.event({ type: "ask", id: "q2", text: "Second." });
    await Bun.sleep(5);
    expect(t.said).toEqual([{ text: "First." }]);
    old.close();
    await until(() => t.said.length === 2);
    t.out.error(new Error("limit"));
    await until(() => t.opened.length >= 3);
    expect([t.over, t.states.at(-1)!.phase]).toEqual([[], "thinking"]);
    t.talking.stop();
  });

  test("one that only breaks off comes to an end, with a sentence", async () => {
    const t = talk({ gone: true });
    await t.ready();
    t.out.error(new Error("limit"));
    await t.done;
    expect(t.over).toEqual(["The connection to the voice broke off. Try again."]);
  });

  test("it ends with a sentence when the provider ends it, or can't begin it", async () => {
    const t = talk();
    await t.ready();
    t.event({ type: "end", why: "cut", said: "Your Fish Audio account has no credit left.", seconds: 3, costUsd: 0 });
    await t.done;
    expect(t.over).toEqual(["Your Fish Audio account has no credit left."]);
    expect(t.states.at(-1)).toMatchObject({ phase: "over", why: "Your Fish Audio account has no credit left." });
    // Nothing that comes late does anything.
    t.agent(BEGAN, write("One. Two. Three. "));
    t.talking.hear(new Uint8Array(10));
    await Bun.sleep(10);
    expect([t.pieces, t.heard]).toEqual([[], []]);
  });

  test("the person's sound goes on in one call at a time, and a provider that can't keep up gets the newest", async () => {
    const t = talk();
    await t.ready();
    let free!: () => void;
    t.hold = new Promise((r) => { free = r; });
    t.talking.hear(new Uint8Array(100));
    for (let i = 0; i < 40; i++) t.talking.hear(new Uint8Array(4_800));
    await Bun.sleep(5);
    expect(t.heard).toEqual([100]);
    t.hold = undefined;
    free();
    await until(() => t.heard.length === 2);
    expect(t.heard[1]).toBe(96_000);
    t.talking.stop();
  });
});

test("the person's microphone off: nothing is heard and the talk goes on; hushed, the voice stops at once", async () => {
  const t = talk();
  await t.ready();
  t.talking.mute(true);
  t.talking.hear(new Uint8Array(100));
  expect(t.states.at(-1)).toEqual({ phase: "listening", muted: true });
  t.event({ type: "words", who: "person", turn: "t1", text: "", settled: true });
  await until(() => t.states.at(-1)!.words !== undefined);
  expect(t.states.at(-1)!.muted).toBe(true);
  t.talking.mute(false);
  t.talking.hear(new Uint8Array(200));
  t.talking.hush();
  await until(() => t.heard.length === 1 && t.hushed === 1);
  expect([t.heard, t.states.at(-1)!.muted, t.sound.at(-1)![0]]).toEqual([[200], undefined, CUT]);
  t.talking.stop();
});

test("frames come out as they went in, however they were cut", async () => {
  const all = [frame(0, new Uint8Array([1, 2, 3])), frame(CUT), frame(SOUND, new Uint8Array(1_000).fill(7))];
  const bytes = new Uint8Array(all.reduce((n, f) => n + f.length, 0));
  let at = 0;
  for (const f of all) { bytes.set(f, at); at += f.length; }
  for (const size of [1, 7, 4_000]) {
    const got: [number, number][] = [];
    for await (const f of frames(new ReadableStream<Uint8Array>({ start(c) { for (let i = 0; i < bytes.length; i += size) c.enqueue(bytes.slice(i, i + size)); c.close(); } }))) got.push([f.kind, f.body.length]);
    expect(got).toEqual([[0, 3], [2, 0], [1, 1_000]]);
  }
});

describe("around the opening of a conversation", () => {
  /** A provider that opens when it is told to. */
  function slow() {
    const t = { heard: [] as number[], stopped: [] as string[], opens: [] as string[], outs: [] as ReadableStreamDefaultController<Uint8Array>[], go: [] as (() => void)[] };
    const talking = new Talking({
      provider: {
        open: async (name) => { t.opens.push(name); await new Promise<void>((r) => { t.go.push(r); }); return new ReadableStream<Uint8Array>({ start(c) { t.outs.push(c); } }); },
        hear: async (_n, audio) => { t.heard.push(audio.length); }, answer: async () => undefined, hush: async () => undefined, stop: async (n) => { t.stopped.push(n); },
      },
      sound: () => undefined, say: async () => undefined, follow: () => () => undefined, state: () => undefined, over: () => undefined, log: () => undefined,
    });
    const event = (e: Record<string, unknown>): void => t.outs.at(-1)!.enqueue(frame(0, new TextEncoder().encode(JSON.stringify(e))));
    return Object.assign(t, { talking, done: talking.run(), event });
  }

  test("ended while it still opens: the provider is told once it is open, so that nobody pays for a conversation nobody hears", async () => {
    const t = slow();
    await until(() => t.go.length === 1);
    t.talking.stop();
    const before = t.stopped.length;
    t.go[0]!();
    await until(() => t.stopped.length > before);
    expect(new Set(t.stopped)).toEqual(new Set(t.opens));
    t.event({ type: "end", why: "stopped" });
    await t.done;
  });

  test("what the person says while the next conversation takes over from one that reached its time is heard by it", async () => {
    let clock = 0;
    const real = Date.now;
    Date.now = () => real() + clock;
    try {
      const t = slow();
      await until(() => t.go.length === 1);
      t.go[0]!();
      await until(() => t.outs.length === 1);
      t.event({ type: "ready", words: "agent" });
      await Bun.sleep(5);
      t.talking.hear(new Uint8Array(480));
      await until(() => t.heard.length === 1);
      clock = 60_000;
      t.event({ type: "end", why: "time" });
      await until(() => t.go.length === 2);
      t.talking.hear(new Uint8Array(960));
      t.go[1]!();
      await until(() => t.outs.length === 2);
      expect(t.heard).toEqual([480]);
      t.event({ type: "ready", words: "agent" });
      await until(() => t.heard.length === 2);
      expect(t.heard).toEqual([480, 960]);
      t.talking.stop();
      t.event({ type: "end", why: "stopped" });
      await t.done;
    } finally { Date.now = real; }
  });
});

describe("a microphone that is off", () => {
  test("a talk taken up again begins with it off, and hears once it is known that it was on, or by a press", async () => {
    for (const how of ["stays", "press"]) {
      const t = talk({ takenUp: true });
      await t.ready();
      expect(t.states.every((s) => s.muted === true && s.unsure === true)).toBe(true);
      t.talking.hear(new Uint8Array(480));
      await Bun.sleep(5);
      expect(t.heard).toEqual([]);
      if (how === "stays") t.talking.stays(); else t.talking.mute(false);
      expect([t.states.at(-1)!.muted, t.states.at(-1)!.unsure]).toEqual([undefined, undefined]);
      t.talking.hear(new Uint8Array(960));
      await until(() => t.heard.length === 1);
      expect(t.heard).toEqual([960]);
      t.talking.stop();
    }
  });

  test("his press counts before what was: switched off meanwhile, it stays off", async () => {
    const t = talk({ takenUp: true });
    await t.ready();
    t.talking.mute(true);
    expect([t.states.at(-1)!.muted, t.states.at(-1)!.unsure]).toEqual([true, undefined]);
    t.talking.stays();
    expect(t.states.at(-1)!.muted).toBe(true);
    t.talking.stop();
  });

  test("what was kept and not sent yet is forgotten when he switches it off", async () => {
    const t = talk();
    await t.ready();
    let go!: () => void;
    t.hold = new Promise((r) => { go = r; });
    t.talking.hear(new Uint8Array(480));
    await until(() => t.heard.length === 1);
    t.talking.hear(new Uint8Array(960));
    t.talking.mute(true);
    go();
    await Bun.sleep(10);
    expect(t.heard).toEqual([480]);
    t.talking.stop();
  });
});

describe("a talk that is over is over at its provider", () => {
  test("a session that can't be read any more: the provider is told", async () => {
    const t = talk();
    await t.ready();
    t.agent({ type: "follow_ended" });
    await until(() => t.stopped.length === 1);
    expect(t.over).toEqual(["This session can't be read any more."]);
  });

  test("one that isn't told at once is told again", async () => {
    const t = talk({ stop: async (n) => { if (n < 3) throw new Error("it didn't answer"); } });
    await t.ready();
    t.talking.stop();
    await until(() => t.stopped.length === 3);
    await Bun.sleep(20);
    expect(t.stopped).toHaveLength(3);
  });

  test("its last word is waited for a moment, then nobody reads it any more, and it isn't taken up again", async () => {
    const t = talk({ lastWordMs: 20, renewMs: 40, stop: () => new Promise(() => {}) });
    await t.ready();
    t.talking.stop();
    await t.done;
    expect(t.left).toBe(1);
    await Bun.sleep(60);
    expect(t.opened).toHaveLength(1);
  });

  test("the provider ends the original stream while a replacement is opening: both are released", async () => {
    const t = talk({ renewMs: 20 });
    const first = t.out;
    await until(() => t.opened.length === 2);
    first.enqueue(frame(0, new TextEncoder().encode(JSON.stringify({ type: "end", why: "done" }))));
    await t.done;
    await Bun.sleep(0);
    expect(t.left).toBe(2);
    expect(t.opened).toHaveLength(2);
  });

  test("one that is taken up anew as it ends is let go too", async () => {
    const t = talk({ lastWordMs: 5, renewMs: 5 });
    await t.ready();
    await until(() => t.opened.length === 2);
    t.talking.stop();
    await t.done;
    await until(() => t.left >= 1);
  });
});
