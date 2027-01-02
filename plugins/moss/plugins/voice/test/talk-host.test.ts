// The talk's host half (`host/talk.ts`): the engine says that one is open, an entry of `moss.voice.conversations` holds it, and its end is told to the engine.
import { describe, expect, test } from "bun:test";
import type { HostPluginApi, OpenTalk } from "@waifucave/moss-plugin-sdk";
import { CONVERSATIONS, LIVE_VOICE, PHONE_MIC, PHONE_VOICE, TalkHost } from "../host/talk";
import { frame } from "../src/frames";

const until = async (what: () => boolean): Promise<void> => { for (let i = 0; i < 400; i++) { if (what()) return; await Bun.sleep(5); } throw new Error(`it never came: ${what}`); };
const TALK: OpenTalk = { id: "talk_1", session: "s_1", environment: "Studio", plugin: "moss/voice", since: Date.now() + 60_000, until: Date.now() + 120_000 };
const FISH = { pluginId: "moss/fish-audio", entryId: "fish-audio", value: { name: "Fish Audio", talk: "talk", ready: "ready", models: [{ id: "live-3", title: "Live 3", words: "agent", detail: "$1 an hour" }, { id: "mini", title: "Mini", words: "itself", detail: "$1.20 an hour" }] } };
const OPENAI = { pluginId: "moss/model-openai", entryId: "openai", value: { name: "OpenAI", talk: "talk", ready: "ready", models: [{ id: "gpt-live-1.2", title: "GPT Live 1.2", words: "itself", detail: "$3 an hour" }] } };

function world(o: { chosen?: string; notReady?: Record<string, string>; bot?: true; noSound?: true; silent?: true; phone?: true } = {}) {
  const w = {
    charges: [] as unknown[], calls: [] as [string, string, Record<string, unknown>][], played: [] as number[], closed: [] as string[], sent: [] as Record<string, unknown>[], said: [] as unknown[], followed: [] as string[], log: [] as string[],
    talks: (_: OpenTalk[]): void => {}, out: undefined as unknown as ReadableStreamDefaultController<Uint8Array>, mic: undefined as unknown as (s: ReadableStream<Uint8Array>, m: Record<string, unknown>) => void,
  };
  const reads = (name: string) => ({
    follow: () => { w.followed.push(name); return () => undefined; },
    history: async () => ({ events: [{ type: "user_message", text: "Hello" }, { type: "tool_call" }, { type: "assistant_message", text: "Look at `src/a.ts`." }], hasMore: false }),
  });
  const api = {
    recordCost: async (row: unknown) => { w.charges.push(row); },
    talks: { watch: (l: (t: OpenTalk[]) => void) => { w.talks = l; l([]); return () => undefined; }, say: async (_: string, words: unknown) => { w.said.push(words); return { seq: 1 }; }, close: async (id: string) => { w.closed.push(id); } },
    streams: {
      accept: (name: string, l: typeof w.mic) => { if ((name === PHONE_MIC) === (o.phone === true)) w.mic = l; return Object.assign(() => undefined, { opened: Promise.resolve() }); },
      open: async (name: string) => { if (o.noSound === true) throw new Error("none"); expect(name).toBe(o.phone ? PHONE_VOICE : LIVE_VOICE); return { getWriter: () => ({ write: async (f: Uint8Array) => { w.played.push(f[0]!); }, close: async () => undefined }) }; },
    },
    points: {
      entries: async (p: string) => (p === CONVERSATIONS ? [FISH, OPENAI] : []),
      call: async (_p: string, e: { pluginId: string }, field: string, args: Record<string, unknown>, opts?: { method?: string }) => {
        if (field === "ready") { if (o.silent === true) throw new Error("it didn't answer"); const why = o.notReady?.[e.pluginId]; return why === undefined ? { ready: true } : { ready: false, needs: "key", why }; }
        w.calls.push([e.pluginId, opts!.method!, args]);
        return { on: true };
      },
      stream: async (_p: string, e: { pluginId: string }, _f: string, args: Record<string, unknown>, opts?: { method?: string }) => {
        w.calls.push([e.pluginId, opts!.method!, args]);
        return new ReadableStream<Uint8Array>({ start(c) { w.out = c; } });
      },
    },
    settings: { get: async () => o.chosen, set: async (_: string, v: string) => { o.chosen = v; } }, ui: { send: (_: string, s: Record<string, unknown>) => w.sent.push(s) }, conversation: reads("conversation"), sessions: reads("sessions"),
  } as unknown as HostPluginApi;
  const host = new TalkHost({
    api: () => api, whom: async () => (o.bot === true ? { bot: "alpha" } : { code: true }), voice: async () => ({ plugin: "moss/fish-audio", voice: "clara" }), language: async () => "de", wordsLanguage: async () => "de",
    ofMain: () => true, playing: async () => undefined, log: (l) => w.log.push(l),
  });
  host.start();
  const event = (e: Record<string, unknown>): void => w.out.enqueue(frame(0, new TextEncoder().encode(JSON.stringify(e))));
  return Object.assign(w, { host, event });
}

test("a phone talk listens and plays on the dedicated phone streams", async () => {
  const w = world({ phone: true });
  w.talks([{ ...TALK, phone: true }]);
  await until(() => w.calls.length === 1);
  w.event({ type: "ready", words: "agent" });
  await until(() => w.sent.at(-1)?.phase === "listening");
  expect(w.host.state()).toMatchObject({ phone: true, talk: TALK.id });
  w.mic(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(480)); c.close(); } }), { talk: TALK.id });
  await until(() => w.calls.some((c) => c[1] === "hear"));
  w.out.enqueue(frame(1, new Uint8Array(480)));
  await until(() => w.played.length === 1);
  expect(w.played).toEqual([1]);
  w.talks([]);
});

describe("a talk's host half", () => {
  test("the first that speaks the agent's own words holds it, in the bot's voice and the person's language; sound comes in and goes out; the engine ends it", async () => {
    for (const bot of [true, undefined]) {
      const w = world(bot === true ? { bot } : {});
      w.talks([TALK]);
      await until(() => w.calls.length === 1);
      expect(w.host.session).toBe("s_1");
      const [plugin, method, args] = w.calls[0]!;
      expect([plugin, method, args]).toEqual(["moss/fish-audio", "open", { talk: expect.any(String), model: "live-3", voice: "clara", language: "de", sampleRate: 24_000, playbackDelayMs: 150 }]);
      expect(w.followed).toEqual([bot === true ? "conversation" : "sessions"]);
      w.event({ type: "ready", words: "agent" });
      await until(() => w.sent.at(-1)?.phase === "listening");
      expect(w.host.state()).toMatchObject({ talk: "talk_1", session: "s_1", phase: "listening" });
      w.mic(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(480)); } }), { talk: "talk_1" });
      await until(() => w.calls.some((c) => c[1] === "hear"));
      w.out.enqueue(frame(1, new Uint8Array(480)));
      w.event({ type: "stop" });
      await until(() => w.played.length === 2);
      expect(w.played).toEqual([1, 2]);
      w.event({ type: "ask", id: "q1", text: "Hallo?" });
      await until(() => w.said.length === 1);
      expect(w.said).toEqual([{ text: "Hallo?" }]);
      w.talks([]);
      await until(() => w.calls.some((c) => c[1] === "tell" && c[2].stop === true));
      expect([w.host.session, w.sent.at(-1)!.phase]).toEqual([undefined, "over"]);
    }
  });

  test("one that talks by itself is used once it is picked, told its part and what was said before", async () => {
    const w = world({ chosen: "moss/model-openai#openai#gpt-live-1.2" });
    w.talks([TALK]);
    await until(() => w.calls.length === 1);
    const [plugin, , args] = w.calls[0]!;
    expect(plugin).toBe("moss/model-openai");
    expect(args.voice).toBeUndefined();
    expect(args.history).toEqual([{ who: "person", text: "Hello" }, { who: "voice", text: "Look at a.ts." }]);
    expect(args.instructions).toContain("never say that something is done before the agent said so");
    w.talks([]);
  });

  test("nobody set up, one picked that is gone, no microphone, nothing that plays: it ends with a sentence, and the engine is told", async () => {
    const cases: [Parameters<typeof world>[0], string, ((w: ReturnType<typeof world>) => void)?][] = [
      [{ notReady: { "moss/fish-audio": "add your Fish Audio key in Settings first" } }, "Fish Audio: add your Fish Audio key in Settings first."],
      [{ chosen: "moss/gone#x#y" }, "What you picked to talk through isn't installed or is turned off."],
      [{}, "MOSS may not use the microphone.", (w) => w.host.failed("talk_1", "MOSS may not use the microphone.")],
      [{ noSound: true }, "Nothing here can play its voice right now. Try again in a moment."],
    ];
    for (const [o, why, then] of cases) {
      const w = world(o);
      w.talks([TALK]);
      if (then !== undefined) { await until(() => w.calls.length === 1); then(w); }
      await until(() => w.closed.length > 0);
      expect(w.sent.at(-1)).toMatchObject({ phase: "over", why });
      expect([w.closed[0], w.host.session]).toEqual(["talk_1", undefined]);
    }
  });

  test("a model without a price: what it cost isn't known, and is never said or counted as nothing", async () => {
    // A nothing that nobody counted is as unknown.
    for (const cost of [{}, { costUsd: 0 }, { costUsd: 0, exact: false }]) {
      const w = world();
      w.talks([TALK]);
      await until(() => w.calls.length === 1);
      w.event({ type: "ready", words: "itself" });
      await until(() => w.sent.at(-1)?.phase === "listening");
      w.talks([]);
      w.event({ type: "end", why: "stopped", seconds: 40, ...cost });
      await until(() => w.sent.at(-1)?.unpriced === true);
      expect(w.host.state()).toMatchObject({ phase: "over", unpriced: true });
      expect(w.host.state()!.costUsd).toBeUndefined();
      expect(w.charges).toEqual([{ id: expect.any(String), session: TALK.session, label: "Voice" }]);
    }
  });

  test("ended by the person, what it cost comes once the provider let go of it, and goes by itself; a reason stays until it is closed", async () => {
    const w = world();
    w.talks([TALK]);
    await until(() => w.calls.length === 1);
    w.event({ type: "ready", words: "agent" });
    await until(() => w.sent.at(-1)?.phase === "listening");
    w.talks([]);
    expect(w.host.state()).toMatchObject({ phase: "over" });
    expect(w.host.state()!.costUsd).toBeUndefined();
    w.event({ type: "end", why: "closed", costUsd: 0.12 });
    await until(() => w.sent.at(-1)?.costUsd === 0.12);
    w.host.away("talk_old");
    expect(w.host.state()).toMatchObject({ phase: "over", costUsd: 0.12 });
    expect(w.charges).toEqual([{ id: expect.any(String), session: TALK.session, label: "Voice", costUsd: 0.12 }]);
    w.host.away("talk_1");
    expect([w.host.state(), w.sent.at(-1)]).toEqual([undefined, { talk: "talk_1", session: "s_1", phase: "over", gone: true }]);

    const failed = world({ notReady: { "moss/fish-audio": "add your Fish Audio key in Settings first" } });
    failed.talks([TALK]);
    // It leads to Settings, as it is his to set up.
    await until(() => failed.sent.at(-1)?.setUp === true);
    expect(failed.host.state()).toMatchObject({ phase: "over", why: "Fish Audio: add your Fish Audio key in Settings first." });
    const off = world();
    off.talks([TALK]);
    await until(() => off.calls.length === 1);
    off.host.failed("talk_1", "MOSS may not use the microphone.");
    await Bun.sleep(20);
    expect(off.host.state()!.setUp).toBeUndefined();
  });

  test("moved to another session, the last word of the old one doesn't cover the new one's", async () => {
    const w = world();
    w.talks([TALK]);
    await until(() => w.calls.length === 1);
    const old = w.out;
    w.talks([{ ...TALK, id: "talk_2", session: "s_2" }]);
    await until(() => w.calls.filter((c) => c[1] === "open").length === 2);
    old.enqueue(frame(0, new TextEncoder().encode(JSON.stringify({ type: "end", why: "closed", costUsd: 0.2 }))));
    await Bun.sleep(20);
    expect(w.host.state()).toMatchObject({ talk: "talk_2", session: "s_2", phase: "starting" });
    w.talks([]);
  });

  test("the list names each with its price, why one can't and what it waits for, and the one used now; the agent's own words first, then by family", async () => {
    const w = world({ notReady: { "moss/model-openai": "add your OpenAI key in Settings first" } });
    expect(await w.host.holders()).toEqual([
      { id: "moss/fish-audio#fish-audio#live-3", name: "Fish Audio Live 3", ready: true, price: "$1 an hour", used: true, of: { family: { id: "fish-live", name: "Live" }, maker: "Fish Audio", model: "live-3", providerName: "Fish Audio" } },
      { id: "moss/model-openai#openai#gpt-live-1.2", name: "OpenAI GPT Live 1.2", ready: false, needs: "key", why: "add your OpenAI key in Settings first", price: "$3 an hour", of: { family: { id: "gpt-live", name: "GPT Live" }, maker: "OpenAI", model: "gpt-live-1.2", providerName: "OpenAI" } },
      // One the catalog doesn't have: after the others, with no family said.
      { id: "moss/fish-audio#fish-audio#mini", name: "Fish Audio Mini", ready: true, price: "$1.20 an hour" },
    ]);
  });

  test("whether there is somebody to talk through: the pick, else one that speaks the agent's own words; one that couldn't be asked is left to the talk", async () => {
    const key = "add your key in Settings first";
    expect(await world().host.ready()).toBe(true);
    expect(await world({ notReady: { "moss/fish-audio": key } }).host.ready()).toBe(false);
    expect(await world({ chosen: "moss/model-openai#openai#gpt-live-1.2", notReady: { "moss/fish-audio": key } }).host.ready()).toBe(true);
    expect(await world({ chosen: "moss/gone#x#y" }).host.ready()).toBe(false);
    expect(await world({ silent: true }).host.ready()).toBe(true);
  });

  test("the one they give a key for is who they talk through once the key is there, a voice that talks by itself too", async () => {
    const o: Parameters<typeof world>[0] = { notReady: { "moss/model-openai": "add your OpenAI key in Settings first" } };
    const w = world(o);
    expect(await w.host.want("nobody#no#none")).toBe(false);
    expect(await w.host.want("moss/model-openai#openai#gpt-live-1.2")).toBe(true);
    expect((await w.host.holders()).find((h) => h.used)?.name).toBe("Fish Audio Live 3");
    delete o.notReady!["moss/model-openai"];
    expect(await w.host.ready()).toBe(true);
    expect(o.chosen).toBe("moss/model-openai#openai#gpt-live-1.2");
    expect((await w.host.holders()).find((h) => h.used)).toMatchObject({ name: "OpenAI GPT Live 1.2", chosen: true });
  });
});

describe("a talk that was on before this host half", () => {
  const OLD = { ...TALK, since: 1 };
  test("begins with the microphone off until the background part says it was on; a phone's keeps its own", async () => {
    const w = world();
    w.talks([OLD]);
    await until(() => w.sent.some((s) => s.phase === "starting"));
    expect(w.host.state()).toMatchObject({ talk: "talk_1", muted: true, unsure: true });
    w.host.stays("talk_other");
    expect(w.host.state()).toMatchObject({ muted: true });
    w.host.stays("talk_1");
    expect(w.host.state()!.muted).toBeUndefined();
    w.talks([]);
    const p = world({ phone: true });
    p.talks([{ ...OLD, phone: true }]);
    await until(() => p.sent.some((s) => s.phase === "starting"));
    expect(p.host.state()!.muted).toBeUndefined();
    p.talks([]);
  });

  test("a press that switched it off before the talk was taken up counts", async () => {
    const w = world();
    w.host.mute("talk_1", true);
    w.talks([TALK]);
    await until(() => w.sent.some((s) => s.phase === "starting"));
    expect(w.host.state()).toMatchObject({ muted: true });
    expect(w.host.state()!.unsure).toBeUndefined();
    w.host.stays("talk_1");
    expect(w.host.state()).toMatchObject({ muted: true });
    w.talks([]);
  });
});

test("sound that still comes after its talk is over is told so", async () => {
  const w = world();
  w.talks([TALK]);
  await until(() => w.calls.length === 1);
  let left: unknown, more!: ReadableStreamDefaultController<Uint8Array>;
  w.mic(new ReadableStream<Uint8Array>({ start(c) { more = c; }, cancel(why) { left = why; } }), { talk: "talk_1" });
  await Bun.sleep(5);
  w.talks([]);
  more.enqueue(new Uint8Array(480));
  await until(() => left !== undefined);
  expect(left).toBe("the talk is over");
});
