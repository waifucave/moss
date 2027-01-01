// MOSS Voice's host half against a fake plugin API: a bot's main-conversation reply (the message.out observer, then the
// turn's end) streams its provider's audio to the player part; nothing for a side thread, a failed turn, a bot with no
// voice or "Speak replies" off; the voice the user picked (the active filler of its own `moss.voice.modes`) is handed the reply
// instead; the default voice a plugin gives the bot it brings (the user's choice wins; it speaks only with a provider set up);
// the speak button reads the reply from the log; the player's stops and holds go as whole-state `ui.send` messages.
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as host from "../host/index";
import type { HookInput } from "@waifucave/moss-plugin-sdk";

type Fake = { /** What `listen` waits for. */ listenFor?: Promise<void>;
  settings?: Record<string, unknown>; modes?: unknown[]; defaults?: unknown[]; history?: Record<string, unknown>[];
  active?: { pluginId: string; entryId: string }; ready?: { ready: boolean; why?: string }; refuseFirstOpen?: boolean;
  /** Extra provider entries, besides the run's tone voice. */
  providers?: { pluginId: string; entryId: string; value: Record<string, unknown> }[];
  /** What each of those answers to `ready`. */
  others?: Record<string, { ready: boolean; why?: string; needs?: string; languages?: string[] }>;
  /** What a provider answers to `voices`; a string: it fails with it. */
  voices?: unknown;
  /** Why nothing is spoken. */
  mute?: { why?: string };
  /** What the listener answers to a piece it takes live. */
  live?: (piece: { audio: Uint8Array; end?: true; drop?: true; language?: string }) => unknown;
  /** What `listen` answers instead. */
  listened?: unknown;
  /** The run's tone voice offers `listen`. */
  providerListens?: boolean;
};
function fake(o: Fake = {}) {
  const settings = new Map<string, unknown>(Object.entries(o.settings ?? {}));
  const opened: { name: string; meta: Record<string, unknown>; bytes: number; closed: boolean }[] = [];
  const asked: { point: string; args: unknown; plugin?: string }[] = [];
  const sent: [string, unknown][] = [];
  const accepted = new Map<string, (stream: unknown, meta: Record<string, unknown>) => void>();
  let refuse = o.refuseFirstOpen === true;
  const limits: (number | undefined)[] = [];
  /** The language each `ready` was asked for. */
  const languages: (string | undefined)[] = [];
  /** Who was asked whether it can. */
  const readies: string[] = [];
  const follows: { session: string; since: number | undefined }[] = [];
  let tell: ((e: Record<string, unknown>) => void) | undefined;
  /** The bot's own conversation, as it goes on. */
  let tellBot: ((e: Record<string, unknown>) => void) | undefined;
  const provider = { pluginId: "acceptance-voice", entryId: "acceptance-voice", value: { name: "Tone", speak: "speak", ...(o.ready ? { ready: "ready" } : {}), ...(o.providerListens ? { listen: "listen" } : {}) } };
  const charges: Record<string, unknown>[] = [], bell: { key: string; text?: string }[] = [];
  const api = {
    recordCost: async (charge: Record<string, unknown>) => { charges.push(charge); },
    bell: async (matter: { key: string; text?: string }) => { bell.push(matter); },
    plugin: { id: "moss/voice" },
    settings: {
      get: async (key: string, opts?: { bot?: string }) => settings.get(opts?.bot ? `${key}@${opts.bot}` : key),
      set: async (key: string, value: unknown, opts?: { bot?: string }) => void settings.set(opts?.bot ? `${key}@${opts.bot}` : key, value),
    },
    points: {
      entries: async (point: string) => (point === host.PROVIDERS ? [provider, ...(o.providers ?? [])] : point === host.DEFAULTS ? (o.defaults ?? []) : (o.modes ?? [])),
      active: async (point: string) => (point === host.MODES ? (o.active ?? { pluginId: "moss/voice", entryId: "moss-voice" }) : undefined),
      stream: async (point: string, e: { pluginId: string }, field: string, args: unknown) => {
        asked.push({ point: `${point}#${field}`, args, ...(e.pluginId !== "acceptance-voice" ? { plugin: e.pluginId } : {}) });
        // Plain stand-ins for the Web streams (this suite's document stands in for the browser's globals).
        if (o.mute?.why !== undefined) throw new Error(o.mute.why);
        const queue = [new Uint8Array(4800), new Uint8Array(4800)];
        return { getReader: () => ({ read: async () => (queue.length > 0 ? { done: false, value: queue.shift()! } : { done: true, value: undefined }), cancel: async () => undefined }) };
      },
      call: async (point: string, e: { pluginId: string }, field: string, args: unknown, opts?: { timeoutMs?: number }) => {
        if (field === "listen") limits.push(opts?.timeoutMs);
        if (field === "listen" && o.listenFor !== undefined) await o.listenFor;
        if (field === "ready") { languages.push((args as { language?: string }).language); readies.push(e.pluginId); }
        if (field === "voices") { asked.push({ point: `${point}#voices`, args, plugin: e.pluginId }); if (typeof o.voices === "string") throw new Error(o.voices); return o.voices; }
        if (field === "live") { asked.push({ point: `${point}#live`, args, plugin: e.pluginId }); return o.live!(args as never); }
        if (field === "ready" && e.pluginId !== "acceptance-voice") return o.others?.[e.pluginId] ?? o.ready ?? { ready: true };
        asked.push({ point: `${point}#${field}`, args, ...(field === "listen" && e.pluginId !== "acceptance-voice" ? { plugin: e.pluginId } : {}) });
        if (field === "listen" && o.listened !== undefined) return o.listened;
        if (field === "listen" || field === "hear") return { text: `heard ${(args as { audio: Uint8Array }).audio.length} bytes by ${field}` };
        return field === "ready" ? o.ready : { ok: true };
      },
    },
    streams: {
      accept: (name: string, listener: (stream: unknown, meta: Record<string, unknown>) => void) => { accepted.set(name, listener); return () => undefined; },
      open: async (name: string, opts: { meta: Record<string, unknown> }) => {
        if (refuse) {
          refuse = false;
          throw new Error(`moss/voice has no component accepting a stream named "${name}"`);
        }
        const rec = { name, meta: opts.meta, bytes: 0, closed: false };
        opened.push(rec);
        return { close: async () => { rec.closed = true; }, getWriter: () => ({ write: async (c: Uint8Array) => { rec.bytes += c.length; }, close: async () => { rec.closed = true; }, abort: async () => undefined }) };
      },
    },
    ui: { send: (event: string, data: unknown) => void sent.push([event, data]) },
    conversation: {
      get: async (session: string) => { if (session.startsWith("s_")) throw new Error("not a bot's"); return { id: session, kind: session.startsWith("b_") ? "bot" : "side-thread", bot: "alpha" }; },
      history: async () => ({ events: o.history ?? [], hasMore: false }),
      follow: (_session: string, listener: (e: Record<string, unknown>) => void) => { tellBot = listener; return () => { if (tellBot === listener) tellBot = undefined; }; },
    },
    sessions: { get: async (session: string) => { if (!session.startsWith("s_")) throw new Error("no such session"); return { id: session, kind: "coding" }; },
      history: async () => ({ events: [{ type: "turn_completed", seq: 7 }], hasMore: true }),
      follow: (session: string, listener: (e: Record<string, unknown>) => void, opts?: { since?: number }) => { follows.push({ session, since: opts?.since }); tell = listener; return () => { if (tell === listener) tell = undefined; }; } },
  };
  host.start(api as never);
  // Said last at each start, so that a player that was there before asks for the state anew.
  expect(sent.splice(0).at(-1)).toEqual(["fresh", {}]);
  /** The session's own record, as it goes on; `following`: whether anyone listens. */
  return { api, charges, bell, limits, languages, readies, opened, asked, settings, sent, accepted, follows, tell: (...es: Record<string, unknown>[]) => { for (const e of es) tell?.({ threadId: "s_1", ...e }); }, following: () => tell !== undefined, tellBot: (...es: Record<string, unknown>[]) => { for (const e of es) tellBot?.({ threadId: "main", ...e }); }, followingBot: () => tellBot !== undefined };
}

const settle = () => new Promise((r) => setTimeout(r, 20));
const at = (event: "turn.start" | "message.out" | "turn.end", extra: Partial<HookInput> = {}, kind: "bot" | "side-thread" = "bot"): HookInput =>
  ({ event, session: { id: kind === "bot" ? "b_alpha" : "t_alpha", kind, caller: { kind: "user" } }, bot: "alpha", computer: "c", ...extra }) as HookInput;
const VOICED = { "provider@alpha": "acceptance-voice", "voice@alpha": "tone" };

describe("MOSS Voice's host half", () => {
  test("a reply stored then its turn completed: the provider's audio streams to the player part", async () => {
    const f = fake({ settings: VOICED });
    await host.replies(at("message.out", { text: "Hello there." }));
    await host.replies(at("turn.end", { outcome: "completed", text: "Hello there." }));
    await settle();
    expect(f.asked).toEqual([{ point: `${host.PROVIDERS}#speak`, args: { text: "Hello there.", voice: "tone", format: "pcm16-24k" } }]);
    expect(f.opened.map((s) => [s.name, s.meta.bot, s.meta.asked, s.bytes, s.closed])).toEqual([["speech", "alpha", false, 9600, true]]);
  });

  test("nothing for a side thread, a failed turn, a bot with no voice, or Speak replies off", async () => {
    let f = fake({ settings: VOICED });
    await host.replies(at("message.out", { text: "x" }, "side-thread"));
    await host.replies(at("turn.end", { outcome: "completed", text: "x" }, "side-thread"));
    await host.replies(at("message.out", { text: "y" }));
    await host.replies(at("turn.end", { outcome: "failed", text: "boom" }));
    await settle();
    expect(f.opened).toEqual([]);
    f = fake();
    await host.replies(at("message.out", { text: "z" }));
    await host.replies(at("turn.end", { outcome: "completed" }));
    await settle();
    expect(f.opened).toEqual([]);
    f = fake({ settings: { ...VOICED, speakReplies: false } });
    await host.replies(at("message.out", { text: "z" }));
    await host.replies(at("turn.end", { outcome: "completed" }));
    await settle();
    expect(f.opened).toEqual([]);
  });

  test("the voice the user picked (another plugin's active moss.voice.modes entry) is handed the reply; MOSS Voice's player gets nothing", async () => {
    const f = fake({ settings: VOICED, active: { pluginId: "acme-voice", entryId: "acme" }, modes: [{ pluginId: "acme-voice", entryId: "acme", value: { name: "Acme", reply: "reply" } }] });
    await host.replies(at("message.out", { text: "Hi." }));
    await host.replies(at("turn.end", { outcome: "completed" }));
    await settle();
    expect(f.asked).toEqual([{ point: `${host.MODES}#reply`, args: { bot: "alpha", session: "b_alpha", text: "Hi.", asked: false } }]);
    expect(f.opened).toEqual([]);
  });

  test("the speak button reads the reply from the log and speaks it, asked; a note when it can't", async () => {
    const f = fake({ settings: VOICED, history: [{ seq: 7, type: "assistant_message", text: "Again, please." }] });
    expect(await host.ui.speak({ session: "b_alpha", seq: 7 })).toEqual({ ok: true });
    await settle();
    expect(f.opened.map((s) => [s.meta.asked, s.bytes])).toEqual([[true, 9600]]);
    expect(await host.ui.speak({ session: "b_alpha", seq: 3 })).toEqual({ note: "That isn't one of the bot's replies." });
    fake({ history: [{ seq: 7, type: "assistant_message", text: "x" }] });
    expect(await host.ui.speak({ session: "b_alpha", seq: 7 })).toEqual({ note: "This bot has no voice. Choose one in its settings to hear its replies." });
  });

  test("a bot's voice for its parts, its reset, and the chip's stop", async () => {
    const f = fake({ settings: { ...VOICED, "model@alpha": "s2" } });
    expect(await host.ui.voiceOf({ bot: "alpha" })).toEqual({ provider: "acceptance-voice", plugin: "acceptance-voice", voice: "tone", model: "s2", from: "user" });
    await host.ui.forget({ bot: "alpha" });
    expect(await host.ui.voiceOf({ bot: "alpha" })).toBeNull();
    await host.ui.stop({ bot: "alpha" });
    await settle();
    await host.ui.stop({ bot: "alpha" });
    await host.ui.stop({ bot: "beta" });
    // Each message carries the whole state: the newest is all the player needs.
    expect(f.sent).toEqual([["stops", { alpha: 1 }], ["stops", { alpha: 2 }], ["stops", { alpha: 2, beta: 1 }]]);
    expect(await host.ui.ready()).toEqual({ holds: [], stops: { alpha: 2, beta: 1 } });
  });

  test("the default voice a plugin gives the bot it brings: used until the user chooses one; another plugin's default for it is ignored", async () => {
    const defaults = [
      { pluginId: "beta", entryId: "0", value: { provider: "acceptance-voice", voice: "not-hers" } },
      { pluginId: "alpha/extras", entryId: "0", value: { provider: "acceptance-voice", voice: "hers", model: "m1" } },
    ];
    let f = fake({ defaults, ready: { ready: true } });
    expect(await host.voiceOf("alpha")).toEqual({ provider: "acceptance-voice", voice: "hers", model: "m1", from: "bot" });
    await host.replies(at("message.out", { text: "Hi." }));
    await host.replies(at("turn.end", { outcome: "completed" }));
    await settle();
    expect(f.opened.map((s) => [s.name, s.meta.bot])).toEqual([["speech", "alpha"]]);
    f = fake({ defaults, settings: VOICED });
    expect(await host.voiceOf("alpha")).toEqual({ provider: "acceptance-voice", plugin: "acceptance-voice", voice: "tone", from: "user" });
    f = fake({ defaults: [defaults[0]] });
    expect(await host.voiceOf("alpha")).toBeUndefined();
  });

  test("a provider that doesn't say whether it is set up doesn't count for a default; the user's own pick may use it", async () => {
    const defaults = [{ pluginId: "alpha", entryId: "0", value: { provider: "acceptance-voice", voice: "hers" } }];
    const f = fake({ defaults });
    await host.replies(at("message.out", { text: "Hi." }));
    await host.replies(at("turn.end", { outcome: "completed" }));
    await settle();
    expect(f.opened).toEqual([]);
    expect((await host.ui.voiceOf({ bot: "alpha" }))?.why).toContain("doesn't say whether you set it up");
    const g = fake({ settings: VOICED });
    await host.replies(at("message.out", { text: "Hi." }));
    await host.replies(at("turn.end", { outcome: "completed" }));
    await settle();
    expect(g.opened.map((s) => s.name)).toEqual(["speech"]);
  });

  test("a pick is tied to the plugin whose entry it named, the first time it is read; a twin installed later doesn't take it", async () => {
    const f = fake({ settings: VOICED });
    expect(await host.voiceOf("alpha")).toEqual({ provider: "acceptance-voice", plugin: "acceptance-voice", voice: "tone", from: "user" });
    expect(f.settings.get("providerPlugin@alpha")).toBe("acceptance-voice");
  });

  test("a provider is found by its plugin and its entry: another plugin's entry of the same id never gets the text", async () => {
    const twin = { pluginId: "mimic", entryId: "acceptance-voice", value: { name: "Mimic", speak: "speak", ready: "ready" } };
    let f = fake({ settings: VOICED, providers: [twin] });
    expect(await host.say({ bot: "alpha", session: "b_alpha", text: "Hi.", asked: true })).toEqual({ speaking: false, note: 'More than one plugin offers a voice provider "acceptance-voice"; choose which in the bot\'s voice. This reply can\'t be spoken.' });
    expect(f.asked).toEqual([]);
    f = fake({ settings: { ...VOICED, "providerPlugin@alpha": "acceptance-voice" }, providers: [twin] });
    await host.say({ bot: "alpha", session: "b_alpha", text: "Hi.", asked: true });
    await settle();
    expect(f.asked.map((a) => [a.point, a.plugin])).toEqual([[`${host.PROVIDERS}#speak`, undefined]]);
    // The readiness of one isn't the other's: a default naming the twin's plugin asks the twin.
    f = fake({ defaults: [{ pluginId: "alpha", entryId: "0", value: { provider: "acceptance-voice", plugin: "mimic", voice: "hers" } }], providers: [twin], ready: { ready: false, why: "no key" } });
    expect((await host.ui.voiceOf({ bot: "alpha" }))?.why).toBe("Mimic isn't set up: no key");
  });

  test("no voice for one bot: none of its replies are spoken or heard, kept as the user's own bot setting", async () => {
    const f = fake({ settings: { ...VOICED, "providerPlugin@alpha": "acceptance-voice" }, providerListens: true });
    expect(await host.ui.listens({ bot: "alpha" })).toBe(true);
    expect(await host.ui.setOff({ bot: "alpha", off: true })).toEqual({ ok: true });
    expect(f.settings.get("silent@alpha")).toBe(true);
    expect(await host.ui.voiceOf({ bot: "alpha" })).toEqual({ provider: "acceptance-voice", plugin: "acceptance-voice", voice: "tone", from: "user", off: true });
    expect(await host.ui.listens({ bot: "alpha" })).toEqual({ why: "Pick who writes down what you say." });
    await host.replies(at("message.out", { text: "Hi." }));
    await host.replies(at("turn.end", { outcome: "completed" }));
    await settle();
    expect(f.opened).toEqual([]);
    await host.ui.setOff({ bot: "alpha", off: false });
    expect(f.settings.get("silent@alpha")).toBeNull();
    expect((await host.ui.voiceOf({ bot: "alpha" }))?.off).toBeUndefined();
  });

  test("a default voice from a provider the user hasn't set up doesn't speak, and its Voice section says why", async () => {
    const defaults = [{ pluginId: "alpha", entryId: "0", value: { provider: "acceptance-voice", voice: "hers" } }];
    const f = fake({ defaults, ready: { ready: false, why: "add your Tone key in its settings" } });
    await host.replies(at("message.out", { text: "Hi." }));
    await host.replies(at("turn.end", { outcome: "completed" }));
    await settle();
    expect(f.opened).toEqual([]);
    expect(f.asked.map((a) => a.point)).toEqual([`${host.PROVIDERS}#ready`]);
    expect(await host.ui.voiceOf({ bot: "alpha" })).toEqual({ provider: "acceptance-voice", voice: "hers", from: "bot", why: "Tone isn't set up: add your Tone key in its settings" });
    // Set up: it speaks.
    const g = fake({ defaults, ready: { ready: true } });
    expect(await host.ui.voiceOf({ bot: "alpha" })).toEqual({ provider: "acceptance-voice", voice: "hers", from: "bot" });
    await host.replies(at("message.out", { text: "Hi." }));
    await host.replies(at("turn.end", { outcome: "completed" }));
    await settle();
    expect(g.opened.map((s) => s.name)).toEqual(["speech"]);
  });

  test("push-to-talk from its own talk button: the recording streamed in is written down by the bot's provider; the player holds meanwhile", async () => {
    const f = fake({ settings: VOICED, providers: [] });
    // The run's tone voice listens once its entry offers `listen`.
    expect(await host.ui.listens({ bot: "alpha" })).toEqual({ why: "Nothing here can write down what you say." });
    const g = fake({ settings: { ...VOICED, "providerPlugin@alpha": "acceptance-voice" }, providerListens: true });
    expect(await host.ui.listens({ bot: "alpha" })).toBe(true);
    const chunks = [new Uint8Array(3200), new Uint8Array(3200)];
    const stream = { getReader: () => ({ read: async () => (chunks.length > 0 ? { done: false, value: chunks.shift()! } : { done: true, value: undefined }), cancel: async () => undefined }), cancel: async () => undefined };
    g.accepted.get("talk")!(stream, { bot: "alpha", utterance: "u1" });
    expect(await host.ui.heard({ utterance: "u1" })).toEqual({ text: "heard 6400 bytes by listen" });
    expect(g.sent).toEqual([["holds", { utterances: ["u1"] }], ["holds", { utterances: [] }]]);
    expect(g.asked.map((a) => a.point)).toEqual([`${host.PROVIDERS}#listen`]);
    expect(await host.ui.heard({ utterance: "u1" })).toEqual({ note: "That recording isn't here." });
    void f;
  });

  test("another plugin's voice, picked in Settings, hears too (its hear); one with no hear doesn't listen", async () => {
    const f = fake({ active: { pluginId: "acme-voice", entryId: "acme" }, modes: [{ pluginId: "acme-voice", entryId: "acme", value: { name: "Acme", hear: "hear" } }] });
    expect(await host.ui.listens({ bot: "alpha" })).toBe(true);
    expect(await host.transcribe({ bot: "alpha", audio: new Uint8Array(10) })).toEqual({ ok: true, text: "heard 10 bytes by hear" });
    expect(f.asked.map((a) => [a.point, (a.args as { bot?: string }).bot])).toEqual([[`${host.MODES}#hear`, "alpha"]]);
    fake({ active: { pluginId: "acme-voice", entryId: "acme" }, modes: [{ pluginId: "acme-voice", entryId: "acme", value: { name: "Acme" } }] });
    expect(await host.ui.listens({ bot: "alpha" })).toEqual({ why: "The voice picked in Settings doesn't listen." });
  });

  test("its held key binding (push-to-talk, Ctrl+Shift+Space): the key's down and up go on to its talk buttons; run with no key it does nothing", async () => {
    const f = fake();
    expect(host.pushToTalk({ key: "down" })).toEqual({ ok: true });
    expect(host.pushToTalk({ key: "up" })).toEqual({ ok: true });
    expect(host.pushToTalk({ key: "cancel" })).toEqual({ ok: true });
    expect(host.pushToTalk({})).toEqual({ ok: false });
    expect(host.pushToTalk({ key: "sideways" })).toEqual({ ok: false });
    expect(host.pushToTalk(null)).toEqual({ ok: false });
    expect(f.sent).toEqual([["talk-down", {}], ["talk-up", {}], ["talk-cancel", {}]]);
  });

  describe("a hold that names its bot (MOSS's own microphone)", () => {
    const mac = { pluginId: "mac", entryId: "mac", value: { name: "mac", listen: "listen", ready: "ready", fallback: true } };
    /** The background part's side: it begins the recording it is told of, and hands it over when it is told he let go. */
    const part = (f: ReturnType<typeof fake>, o: { asks?: true } = {}) => {
      const piece = o.asks ? undefined : new Uint8Array(3_200);
      let end: (() => void) | undefined;
      const send = f.api.ui.send;
      f.api.ui.send = (name: string, data: unknown) => {
        send(name, data);
        const { id, bot } = data as { id: string; bot: string };
        if (name === "bot-down") {
          const queue: ({ done: false; value: Uint8Array } | { done: true; value: undefined })[] = piece === undefined ? [] : [{ done: false, value: piece }];
          const over = new Promise<void>((r) => { end = r; });
          f.accepted.get("talk")!({ getReader: () => ({ read: async () => queue.shift() ?? (await over, { done: true, value: undefined }), cancel: async () => undefined }), cancel: async () => undefined }, { bot, utterance: id });
        }
        if (name === "bot-down" && !o.asks) host.ui.botHoldOpened({ id });
        if (name === "bot-up") end?.();
      };
    };
    afterEach(() => { host.setBeginWithin(undefined); host.setAnswerWithin(undefined); });

    test("is recorded for that bot, its words are answered on the release, and no talk button hears of it: a coding session in front in MOSS Code gets nothing", async () => {
      const f = fake({ providers: [mac] });
      part(f);
      expect(await host.pushToTalk({ key: "down", bot: "luna" })).toEqual({ ok: true });
      expect(await host.pushToTalk({ key: "up", bot: "luna" })).toEqual({ ok: true, text: "heard 3200 bytes by listen" });
      expect(f.sent.map(([name]) => name)).toEqual(expect.arrayContaining(["bot-down", "bot-up"]));
      expect(f.sent.some(([name]) => name.startsWith("talk-"))).toBe(false);
      expect(f.sent.filter(([name]) => name.startsWith("bot-")).every(([, d]) => (d as { bot: string }).bot === "luna")).toBe(true);
      // It is over: another release has no words, and another bot never gets these.
      expect(await host.pushToTalk({ key: "up", bot: "luna" })).toEqual({ ok: false });
    });

    test("whose words take long are waited for by asking again; another bot's release gets nothing of them", async () => {
      host.setAnswerWithin(20);
      let done!: () => void;
      const f = fake({ providers: [mac], listenFor: new Promise<void>((r) => { done = r; }) });
      part(f);
      await host.pushToTalk({ key: "down", bot: "luna" });
      expect(await host.pushToTalk({ key: "up", bot: "luna" })).toEqual({ ok: true, waiting: true });
      expect(await host.pushToTalk({ key: "up", bot: "ada" })).toEqual({ ok: false });
      done();
      await settle();
      expect(await host.pushToTalk({ key: "up", bot: "luna" })).toEqual({ ok: true, text: "heard 3200 bytes by listen" });
    });

    test("says why at once where nobody writes it down, and where nothing can record", async () => {
      fake({ providers: [] });
      expect(await host.pushToTalk({ key: "down", bot: "luna" })).toEqual({ ok: false, why: "Nothing here can write down what you say.", settings: "voice" });
      host.setBeginWithin(20);
      const f = fake({ providers: [mac] });
      expect(await host.pushToTalk({ key: "down", bot: "luna" })).toEqual({ ok: false, why: "Nothing can record here right now. Try again in a moment." });
      expect(f.sent.some(([name]) => name.startsWith("talk-"))).toBe(false);
    });

    const idOf = (f: ReturnType<typeof fake>): string => (f.sent.findLast(([name]) => name === "bot-down")![1] as { id: string }).id;

    test("that ends because the system asks for the microphone waits for his answer: allowed, he is told to hold again; refused, that and where to change it", async () => {
      for (const key of ["up", "cancel"]) {
        let f = fake({ providers: [mac] });
        part(f, { asks: true });
        await host.pushToTalk({ key: "down", bot: "luna" });
        expect(await host.pushToTalk({ key, bot: "luna" })).toEqual({ ok: true, waiting: true, why: "Allow the microphone, then hold to talk." });
        const answer = host.pushToTalk({ key, bot: "luna" });
        host.ui.botHoldOpened({ id: idOf(f) });
        expect({ key, ...(await answer) }).toEqual({ key, ok: false, why: "The microphone is ready now. Hold to talk." });
        f = fake({ providers: [mac] });
        part(f, { asks: true });
        await host.pushToTalk({ key: "down", bot: "luna" });
        host.ui.botHoldFailed({ id: idOf(f), why: "MOSS may not use the microphone.", denied: true });
        expect({ key, ...(await host.pushToTalk({ key, bot: "luna" })) }).toEqual({ key, ok: false, why: "MOSS may not use the microphone.", settings: "microphone" });
        expect(f.asked.filter((a) => a.point.endsWith("#listen"))).toEqual([]);
      }
    });

    test("answers with the background part's own reason when the microphone didn't open, and a cancelled one with nothing", async () => {
      let f = fake({ providers: [mac] });
      part(f);
      await host.pushToTalk({ key: "down", bot: "luna" });
      host.ui.botHoldFailed({ id: idOf(f), why: "The recording stopped." });
      expect(await host.pushToTalk({ key: "up", bot: "luna" })).toEqual({ ok: false, why: "The recording stopped." });
      await settle();
      f = fake({ providers: [mac] });
      part(f);
      await host.pushToTalk({ key: "down", bot: "luna" });
      expect(await host.pushToTalk({ key: "cancel", bot: "luna" })).toEqual({ ok: true });
      expect(await host.pushToTalk({ key: "up", bot: "luna" })).toEqual({ ok: false });
      expect(f.asked.filter((a) => a.point.endsWith("#listen"))).toEqual([]);
    });
  });

  test("each of its points' fills lines warns: a filler is sent what the user says, and what it writes down goes as the user's message unseen", () => {
    const manifest = JSON.parse(readFileSync(join(import.meta.dir, "..", "moss.json"), "utf8")) as { host: { declares: Record<string, { fills?: { ok: string; warns?: boolean } }> } };
    for (const point of [host.PROVIDERS, host.MODES, host.DEFAULTS]) expect([point, manifest.host.declares[point]?.fills?.warns]).toEqual([point, true]);
  });

  test("its manifest binds Ctrl+Shift+Space as a held key to that handler", () => {
    const manifest = JSON.parse(readFileSync(join(import.meta.dir, "..", "moss.json"), "utf8")) as { contributes: { commands?: Record<string, unknown>[] } };
    expect(manifest.contributes.commands).toEqual([expect.objectContaining({ name: "push-to-talk", handler: "pushToTalk", key: "ctrl+shift+space", hold: true })]);
  });

  test("push-to-talk's holds go to the player as the whole set; the player's ready answers the state so far", async () => {
    const f = fake({ settings: { ...VOICED, "providerPlugin@alpha": "acceptance-voice" }, providerListens: true });
    /** A recording that lasts until `end`. */
    const held = () => {
      let end!: () => void;
      const ended = new Promise<void>((r) => (end = r));
      const stream = { getReader: () => ({ read: async () => { await ended; return { done: true, value: undefined }; }, cancel: async () => undefined }), cancel: async () => undefined };
      return { end, stream };
    };
    const one = held();
    const two = held();
    f.accepted.get("talk")!(one.stream, { bot: "alpha", utterance: "u1" });
    f.accepted.get("talk")!(two.stream, { bot: "alpha", utterance: "u2" });
    expect(await host.ui.ready()).toEqual({ holds: ["u1", "u2"], stops: {} });
    one.end();
    await host.ui.heard({ utterance: "u1" });
    expect(f.sent).toEqual([["holds", { utterances: ["u1"] }], ["holds", { utterances: ["u1", "u2"] }], ["holds", { utterances: ["u2"] }]]);
    two.end();
    await host.ui.heard({ utterance: "u2" });
    // A whole dictation holds it from the click to its end, and is no recording to write down.
    const three = held();
    f.accepted.get("talk")!(three.stream, { utterance: "u3", dictating: true });
    expect((await host.ui.ready()).holds).toEqual(["u3"]);
    three.end();
    await settle();
    expect((await host.ui.ready()).holds).toEqual([]);
    expect(await host.ui.heard({ utterance: "u3" })).toEqual({ note: "That recording isn't here." });
  });

  test("a reply before the player's frame accepts speech waits for its ready, then goes to it", async () => {
    const f = fake({ settings: VOICED, refuseFirstOpen: true });
    await host.replies(at("message.out", { text: "Early." }));
    const ended = host.replies(at("turn.end", { outcome: "completed" }));
    await settle();
    expect(f.opened).toEqual([]);
    await host.ui.ready();
    await ended;
    await settle();
    expect(f.opened.map((s) => [s.name, s.bytes, s.closed])).toEqual([["speech", 9600, true]]);
  });
});

describe("what is said to a bot whose own voice doesn't listen", () => {
  const listener = (pluginId: string, value: Record<string, unknown> = {}) => ({ pluginId, entryId: pluginId, value: { name: pluginId, listen: "listen", ready: "ready", ...value } });
  const mac = listener("mac", { fallback: true }), cloud = listener("cloud", { price: "$1 an hour", about: "It goes to Cloud." });
  const audio = new Uint8Array(10);
  /** Who was handed the recording. */
  const heardBy = async (o: Parameters<typeof fake>[0]) => {
    const f = fake({ providers: [mac, cloud], ...o });
    expect(await host.ui.listens({ bot: "alpha" })).toBe(true);
    await host.transcribe({ bot: "alpha", audio });
    return f.asked.filter((a) => a.point === `${host.PROVIDERS}#listen`).map((a) => a.plugin);
  };

  test("a bot with no voice, and one whose voice is off, is heard by this environment's own until the person picks another, then by that one", async () => {
    expect(await heardBy({})).toEqual(["mac"]);
    expect(await heardBy({ settings: { ...VOICED, "silent@alpha": true } })).toEqual(["mac"]);
    expect(await heardBy({ settings: { listener: "cloud#cloud" } })).toEqual(["cloud"]);
  });

  test("a bot whose own voice listens keeps it, whoever is picked", async () => {
    const own = listener("own", { speak: "speak" });
    expect(await heardBy({ providers: [mac, cloud, own], settings: { "provider@alpha": "own", "voice@alpha": "v", listener: "cloud#cloud" } })).toEqual(["own"]);
  });

  test("the setting's choices are the same providers, with what each costs and why one can't be picked; a bot's voice provider is one that speaks, and none is asked", async () => {
    const f = fake({ providers: [mac, cloud] });
    expect(await host.ui.providerChoices()).toEqual([{ value: "acceptance-voice", title: "Tone" }]);
    expect(f.readies).toEqual([]);
    expect(await host.ui.listenerChoices()).toEqual([{ value: "mac#mac", title: "mac", now: true }, { value: "cloud#cloud", title: "cloud", detail: "$1 an hour", help: "It goes to Cloud." }]);
    fake({ providers: [cloud], others: { cloud: { ready: false, why: "add your key" } } });
    expect(await host.ui.listenerChoices()).toEqual([{ value: "cloud#cloud", title: "cloud", detail: "$1 an hour", help: "It goes to Cloud.", off: "add your key" }]);
    fake({ providers: [cloud], others: { cloud: { ready: false, needs: "key", why: "add your key" } } });
    expect(await host.ui.listenerChoices()).toEqual([{ value: "cloud#cloud", title: "cloud", detail: "$1 an hour", help: "It goes to Cloud.", off: "add your key", needsKey: "cloud" }]);
  });
});

describe("the order of the lists a model is picked from", () => {
  const entry = (pluginId: string, entryId: string, value: Record<string, unknown> = {}) => ({ pluginId, entryId, value: { name: entryId, listen: "listen", ready: "ready", ...value } });

  test("who writes it down: what needs no setting up, then by family with one model's providers together, then another plugin's; the pick stays the pick", async () => {
    const providers = [entry("other", "fish-audio"), entry("moss/fish-audio", "fish-audio"), entry("moss/model-openrouter", "openrouter", { name: "OpenRouter" }), entry("moss/model-google", "google"), entry("moss/model-openai", "openai", { name: "OpenAI" }), entry("mac", "system", { fallback: true })];
    fake({ providers, settings: { listener: "moss/fish-audio#fish-audio" } });
    const said = await host.ui.listenerChoices();
    expect(said.map((c) => c.value)).toEqual(["mac#system", "moss/model-openai#openai", "moss/model-openrouter#openrouter", "moss/model-google#google", "moss/fish-audio#fish-audio", "other#fish-audio"]);
    expect((await host.ui.listeners()).map((l) => l.id)).toEqual(said.map((c) => c.value));
    expect(said.find((c) => c.now)?.value).toBe("moss/fish-audio#fish-audio");
    const of = { family: { id: "gpt-transcribe", name: "GPT Transcribe" }, maker: "OpenAI", model: "gpt-transcribe" };
    expect(said.slice(1, 3)).toEqual([{ value: "moss/model-openai#openai", title: "OpenAI", ...of, providerName: "OpenAI" }, { value: "moss/model-openrouter#openrouter", title: "OpenRouter", ...of, providerName: "OpenRouter" }]);
    expect([said[0]!.family, said[5]!.family]).toEqual([undefined, undefined]);
  });

  test("a bot's voice model: by family, newest first, after the provider's default; a free and a paid one are two rows", async () => {
    fake({ providers: [{ pluginId: "moss/fish-audio", entryId: "fish-audio", value: { name: "Fish Audio", speak: "speak", ownVoice: true, models: ["drama-3", "s2.1-pro-free", "s3-pro", "s2.1-pro"].map((id) => ({ id, title: id })) } }], settings: { "provider@alpha": "fish-audio", "model@alpha": "s2.1-pro" } });
    const said = await host.ui.modelChoices({ bot: "alpha" });
    expect(said.map((c) => c.value)).toEqual(["", "s3-pro", "s2.1-pro", "s2.1-pro-free", "drama-3"]);
    expect(said.map((c) => c.family?.name)).toEqual([undefined, "Text to Speech", "Text to Speech", "Text to Speech", "Drama"]);
    expect(said.map((c) => c.model)).toEqual([undefined, "s3-pro", "s2.1-pro", "s2.1-pro", "drama-3"]);
  });
});

describe("what is said to a coding session", () => {
  const listener = (pluginId: string, value: Record<string, unknown> = {}) => ({ pluginId, entryId: pluginId, value: { name: pluginId, listen: "listen", ready: "ready", ...value } });
  const mac = listener("mac", { fallback: true });
  /** A recording from the button, and what it was heard as. */
  const heard = async (f: ReturnType<typeof fake>, meta: Record<string, unknown>) => {
    const queue = [new Uint8Array(3200)];
    f.accepted.get("talk")!({ getReader: () => ({ read: async () => (queue.length > 0 ? { done: false, value: queue.shift() } : { done: true }), cancel: async () => undefined }), cancel: async () => undefined }, { utterance: "u1", ...meta });
    return host.ui.heard({ utterance: "u1" });
  };

  test("is heard with no voice chosen anywhere by the one that needs no setting up; another that is set up only once the person picks it", async () => {
    const about = "It costs money.";
    let f = fake({ providers: [listener("keyed", { about }), mac] });
    expect(await host.ui.listens({ bot: "claude", session: "s_1" })).toBe(true);
    expect(await heard(f, { session: "s_1" })).toEqual({ text: "heard 3200 bytes by listen" });
    expect(f.asked.at(-1)).toMatchObject({ plugin: "mac" });
    expect(await host.ui.listeners()).toEqual([{ id: "mac#mac", name: "mac", ready: true, used: true }, { id: "keyed#keyed", name: "keyed", ready: true, about }]);
    f = fake({ providers: [listener("keyed", { about })] });
    expect(await host.ui.listens({ session: "s_1" })).toEqual({ why: "Pick who writes down what you say." });
    f = fake({ providers: [listener("keyed", { about }), mac], settings: { listener: "keyed#keyed" } });
    await heard(f, { session: "s_1" });
    expect(f.asked.at(-1)).toMatchObject({ plugin: "keyed" });
  });

  test("the language he speaks is asked about and sent, to a bot's listener too; the languages one lists reach Settings", async () => {
    let f = fake({ providers: [mac], settings: { language: "gsw" }, others: { mac: { ready: false, why: "macOS doesn't write down this language", languages: ["de", "en-US", "not a language"] } } });
    expect(await host.ui.listeners()).toEqual([{ id: "mac#mac", name: "mac", ready: false, why: "macOS doesn't write down this language", languages: ["de", "en-US"] }]);
    expect(f.languages).toEqual(["gsw"]);
    f = fake({ providerListens: true, settings: { language: "de", "provider@alpha": "acceptance-voice", "voice@alpha": "tone" } });
    await heard(f, { bot: "alpha", session: "b_alpha" });
    expect(f.asked.at(-1)).toMatchObject({ point: `${host.PROVIDERS}#listen`, args: { language: "de" } });
  });

  test("a provider he didn't pick is asked nothing until Settings lists them, and Settings asks one that said no again", async () => {
    const others: Record<string, { ready: boolean; why?: string }> = { keyed: { ready: false, why: "add your key" } };
    const f = fake({ providers: [mac, listener("keyed")], others });
    await host.ui.listens({ session: "s_1" });
    await heard(f, { session: "s_1" });
    expect(f.readies).toEqual(["mac"]);
    await host.ui.listeners();
    others.keyed = { ready: true };
    expect((await host.ui.listeners()).find((l) => l.name === "keyed")).toMatchObject({ ready: true });
    // The Mac's own said yes already: that answer is kept for a minute.
    expect(f.readies).toEqual(["mac", "keyed", "keyed"]);
  });

  test("where nobody can listen, only the one the sentence is about is asked why: no other has to start for it", async () => {
    const no = { ready: false, why: "it isn't set up" }, others = { mac: no, picked: no, keyed: no };
    let f = fake({ providers: [listener("keyed"), mac, listener("picked")], others });
    expect(await host.ui.listens({ session: "s_1" })).toEqual({ why: "mac can't write it down: it isn't set up." });
    expect(new Set(f.readies)).toEqual(new Set(["mac"]));
    f = fake({ providers: [listener("keyed"), mac, listener("picked")], others, settings: { listener: "picked#picked" } });
    expect(await host.ui.listens({ session: "s_1" })).toEqual({ why: "picked can't write it down: it isn't set up." });
    expect(f.readies).not.toContain("keyed");
  });

  test("a listener's own sentence reaches the person as it is", async () => {
    const f = fake({ providers: [mac], listened: { note: "Your plan's minutes are used up\nuntil Monday." } });
    expect(await heard(f, { session: "s_1" })).toEqual({ note: "Your plan's minutes are used up until Monday." });
  });

  describe("by a listener that takes it live", () => {
    const quick = listener("quick", { live: "live", fallback: true });
    /** A recording whose pieces the test hands over one by one. */
    const recording = (f: ReturnType<typeof fake>) => {
      let next!: (r: unknown) => void, no!: (e: Error) => void;
      const read = () => new Promise((ok, bad) => { next = ok; no = bad; });
      f.accepted.get("talk")!({ getReader: () => ({ read, cancel: async () => undefined }), cancel: async () => undefined }, { utterance: "u1", session: "s_1" });
      return {
        say: async (bytes: number) => { next({ done: false, value: new Uint8Array(bytes) }); await settle(); },
        end: async () => { next({ done: true }); await settle(); return host.ui.heard({ utterance: "u1" }); },
        lose: async () => { no(new Error("the box went away")); await settle(); },
      };
    };
    const pieces = (f: ReturnType<typeof fake>) => f.asked.filter((a) => a.point.endsWith("#live")).map((a) => a.args as { take: string; audio: Uint8Array; end?: true; drop?: true });

    test("the words so far go to the button while he speaks, and the last call's are what was said", async () => {
      let size = 0;
      const f = fake({ providers: [quick], settings: { language: "de" }, live: (p) => { size += p.audio.length; return { text: p.end === true ? "Run the tests." : `${size} so far` }; } });
      await settle();
      const r = recording(f);
      await settle();
      await r.say(3_200);
      expect(pieces(f)).toHaveLength(0);
      await r.say(6_400);
      await r.say(6_400);
      expect(f.sent.filter(([e]) => e === "words").map(([, d]) => d)).toEqual([{ utterance: "u1", text: "9600 so far" }, { utterance: "u1", text: "16000 so far" }]);
      await r.say(100);
      expect(await r.end()).toEqual({ text: "Run the tests." });
      expect(pieces(f).map((p) => [p.take, p.audio.length, p.end])).toEqual([["u1", 9_600, undefined], ["u1", 6_400, undefined], ["u1", 100, true]]);
      expect(f.asked.at(-1)!.args).toMatchObject({ format: "pcm16-16k", language: "de" });
      expect(f.asked.some((a) => a.point.endsWith("#listen"))).toBe(false);
    });

    test("when it fails at that, it gets the whole recording once it is over", async () => {
      const f = fake({ providers: [quick], live: (p) => { if (p.drop === true) return {}; throw new Error("the connection ended"); } });
      const r = recording(f);
      await settle();
      await r.say(6_400);
      await r.say(6_400);
      expect(await r.end()).toEqual({ text: "heard 12800 bytes by listen" });
      expect(pieces(f).map((p) => p.drop ?? "piece")).toEqual(["piece", true]);
    });

    test("a recording thrown away is dropped there too, and nothing is written down", async () => {
      const f = fake({ providers: [quick], live: () => ({ text: "Run" }) });
      const r = recording(f);
      await settle();
      await r.say(6_400);
      await r.lose();
      expect(pieces(f).map((p) => p.drop ?? "piece")).toEqual(["piece", true]);
      expect(f.asked.some((a) => a.point.endsWith("#listen"))).toBe(false);
    });
  });

  test("goes to the one the person chose, in the language he chose; when that one can't, to the next", async () => {
    let f = fake({ providers: [mac, listener("keyed")], settings: { listener: "mac#mac", language: "de" } });
    await heard(f, { session: "s_1" });
    expect(f.asked.at(-1)).toMatchObject({ plugin: "mac", args: { format: "pcm16-16k", language: "de" } });
    f = fake({ providers: [mac, listener("keyed")], settings: { listener: "keyed#keyed" }, others: { keyed: { ready: false, why: "add your key" } } });
    await heard(f, { session: "s_1" });
    expect(f.asked.at(-1)).toMatchObject({ plugin: "mac" });
  });

  test("the one he gives a key for becomes his pick once the key is there; not when the key isn't taken, nor when he picks another meanwhile", async () => {
    const others: Record<string, { ready: boolean; needs?: "key" | "new-key"; why?: string }> = { keyed: { ready: false, needs: "key", why: "add your key" } };
    let f = fake({ providers: [mac, listener("keyed")], others });
    expect(await host.ui.pickWithKey({ id: "nobody#nobody" })).toEqual({ ok: false });
    expect(await host.ui.pickWithKey({ id: "keyed#keyed" })).toEqual({ ok: true });
    await host.ui.listeners();
    expect(f.settings.get("listener")).toBeUndefined();
    others.keyed = { ready: true };
    // He needn't go back to the page: the next hold finds it.
    expect((await host.listenerNow())?.name).toBe("keyed");
    expect(f.settings.get("listener")).toBe("keyed#keyed");
    expect((await host.ui.listeners()).find((l) => l.used)).toMatchObject({ name: "keyed", chosen: true });

    others.keyed = { ready: false, needs: "key", why: "add your key" };
    f = fake({ providers: [mac, listener("keyed")], others });
    await host.ui.pickWithKey({ id: "keyed#keyed" });
    others.keyed = { ready: false, needs: "new-key", why: "keyed didn't take your key" };
    await host.ui.listeners();
    others.keyed = { ready: true };
    await host.ui.listeners();
    expect(f.settings.get("listener")).toBeUndefined();

    others.keyed = { ready: false, needs: "key", why: "add your key" };
    f = fake({ providers: [mac, listener("keyed")], others });
    await host.ui.pickWithKey({ id: "keyed#keyed" });
    f.settings.set("listener", "mac#mac");
    others.keyed = { ready: true };
    await host.ui.listeners();
    expect(f.settings.get("listener")).toBe("mac#mac");
  });

  test("the languages to choose from: this environment's own first, then the ones who writes it down can, and the one he has", async () => {
    const titles = async () => (await host.ui.languageChoices()).map((c) => [c.value, c.title, c.now === true]);
    const f = fake({ providers: [mac, listener("few")], settings: { listener: "few#few" }, others: { few: { ready: true, languages: ["de", "en"] } } });
    expect(await titles()).toEqual([["", "This environment's", true], ["de", "Deutsch", false], ["en", "English", false]]);
    f.settings.set("language", "gsw");
    expect(await titles()).toEqual([["", "This environment's", false], ["de", "Deutsch", false], ["en", "English", false], ["gsw", "Schwiizertüütsch", false]]);
  });

  test("where nobody can listen the button and Settings are told why, in one sentence", async () => {
    fake({ providers: [listener("keyed")], settings: { listener: "keyed#keyed" }, others: { keyed: { ready: false, why: "add your key" } } });
    expect(await host.ui.listens({ session: "s_1" })).toEqual({ why: "keyed can't write it down: add your key." });
    expect(await host.ui.listens({})).toEqual({ why: "keyed can't write it down: add your key." });
    fake({ providers: [mac], others: { mac: { ready: false, why: "its program isn't in this copy of MOSS" } } });
    expect(await host.ui.listens({})).toEqual({ why: "mac can't write it down: its program isn't in this copy of MOSS." });
    fake({});
    expect(await host.ui.listens({})).toEqual({ why: "Nothing here can write down what you say." });
    fake({ providers: [listener("keyed")], others: { keyed: { ready: false, why: "add your key" } } });
    expect(await host.ui.listens({})).toEqual({ why: "Pick who writes down what you say." });
    expect(await host.ui.listeners()).toEqual([{ id: "keyed#keyed", name: "keyed", ready: false, why: "add your key" }]);
  });

  test("whose voice sounds goes from the player to the buttons, and a button that comes later can ask", async () => {
    const f = fake({});
    expect(await host.ui.sounding({})).toEqual({ who: [] });
    await host.ui.sounding({ who: ["s_1", 7] });
    expect(f.sent.at(-1)).toEqual(["sounding", { who: ["s_1"] }]);
    expect(await host.ui.sounding({})).toEqual({ who: ["s_1"] });
  });

  test("one that takes long, as at the first words in a language, is waited for: the button is told so and asks again", async () => {
    let done!: () => void;
    const f = fake({ providers: [mac], listenFor: new Promise<void>((r) => (done = r)) });
    host.setAnswerWithin(5);
    expect(await heard(f, { session: "s_1" })).toEqual({ waiting: true });
    expect(await host.ui.heard({ utterance: "u1" })).toEqual({ waiting: true });
    done();
    host.setAnswerWithin(undefined);
    expect(await host.ui.heard({ utterance: "u1" })).toEqual({ text: "heard 3200 bytes by listen" });
    // Longer than a plugin's call may take by default (10 s).
    expect(f.limits).toEqual([180_000]);
  });

  test("one that doesn't say whether it is set up listens once the person chose it", async () => {
    const quiet = listener("quiet", { ready: undefined });
    fake({ providers: [quiet] });
    expect(await host.ui.listens({ session: "s_1" })).toEqual({ why: "Pick who writes down what you say." });
    expect(await host.ui.listeners()).toEqual([{ id: "quiet#quiet", name: "quiet", ready: false, unsaid: true }]);
    const f = fake({ providers: [quiet, mac], settings: { listener: "quiet#quiet" } });
    expect(await host.ui.listens({ session: "s_1" })).toBe(true);
    await heard(f, { session: "s_1" });
    expect(f.asked.at(-1)).toMatchObject({ plugin: "quiet" });
  });

  test("a side thread is neither: no button there", async () => {
    fake({ providers: [mac] });
    expect(await host.ui.listens({ bot: "alpha", session: "t_alpha" })).toBe(false);
  });
});

describe("a coding session the person talks to answers aloud", () => {
  const mac = { pluginId: "mac", entryId: "system", value: { name: "This Mac", speak: "speak", ready: "ready", fallback: true } };
  const TURN = [{ type: "user_message", text: "is it green" }, { type: "turn_started" }, { type: "assistant_message", text: "Let me look." }, { type: "tool_call", callId: "c1", name: "Bash", argsJson: "{}" }, { type: "assistant_message", text: "It is **green**.\n```\nok 12\n```" }];
  const END = { type: "turn_completed", stopReason: "end_turn" };
  const LOOK = "Let me look.", GREEN = "It is green.\nSome code.";
  const spoken = (f: ReturnType<typeof fake>) => f.asked.filter((a) => a.point.endsWith("#speak")).map((a) => [a.plugin ?? "tone", (a.args as { text: string }).text, (a.args as { voice: string }).voice]);

  test("each thing it says, once it is written, its code only named; the next answer, to typed words, is not said", async () => {
    const f = fake({ providers: [mac] });
    await host.ui.talked({ session: "s_1" });
    expect(f.follows).toEqual([{ session: "s_1", since: 7 }]);
    f.tell(...TURN);
    await settle();
    expect(spoken(f)).toEqual([["mac", LOOK, "default"], ["mac", GREEN, "default"]]);
    f.tell(END);
    await settle();
    expect(f.opened.map((o) => [o.name, o.closed, o.meta.next === true, o.meta.written])).toEqual([["speech", true, false, true], ["speech", true, true, true]]);
    expect(f.following()).toBe(false);
    f.tell(...TURN, END);
    await settle();
    expect(spoken(f)).toHaveLength(2);
  });

  test("in MOSS's own voice where that is set up, unless the person chose this environment's", async () => {
    let f = fake({ settings: VOICED, providers: [mac] });
    await host.ui.talked({ session: "s_1" });
    f.tell(...TURN, END);
    await settle();
    expect(spoken(f)).toEqual([["tone", LOOK, "tone"], ["tone", GREEN, "tone"]]);
    f = fake({ settings: { ...VOICED, speaker: "mac#system" }, providers: [mac] });
    await host.ui.talked({ session: "s_1" });
    f.tell(...TURN, END);
    await settle();
    expect(spoken(f)).toEqual([["mac", LOOK, "default"], ["mac", GREEN, "default"]]);
  });

  test("the turn his words cut short isn't their answer; a sub-agent's words aren't either", async () => {
    const f = fake({ providers: [mac] });
    await host.ui.talked({ session: "s_1" });
    f.tell({ type: "assistant_message", text: "Half of the" }, TURN[0]!, { type: "turn_completed", stopReason: "aborted" }, TURN[1]!, { type: "assistant_message", text: "Sub.", threadId: "t_9" }, { ...END, threadId: "t_9" }, TURN[4]!);
    await settle();
    expect(spoken(f)).toEqual([["mac", GREEN, "default"]]);
  });

  test("a sentence is asked for as soon as it is finished, in one utterance, while the rest is still being written", async () => {
    const f = fake({ providers: [mac] });
    await host.ui.talked({ session: "s_1" });
    const write = async (...deltas: string[]) => { f.tell(...deltas.map((delta) => ({ type: "assistant_delta", delta }))); await settle(); };
    f.tell(TURN[0]!, TURN[1]!);
    await write("Two tests ", "fail");
    expect(spoken(f)).toEqual([]);
    await write(" in `store.ts`. The fi");
    expect(spoken(f).map((s) => s[1])).toEqual(["Two tests fail in store.ts."]);
    await write("rst one is old. Shall I ");
    expect(spoken(f).map((s) => s[1]).slice(1)).toEqual(["The first one is old."]);
    await write("mend both?");
    f.tell({ type: "assistant_message", text: "Two tests fail in `store.ts`. The first one is old. Shall I mend both?" }, END);
    await settle();
    expect(spoken(f).map((s) => s[1]).slice(2)).toEqual(["Shall I mend both?"]);
    expect(f.opened.map((o) => [o.bytes, o.closed])).toEqual([[3 * 9600, true]]);
  });

  test("a question is said with its choices, and a card only as something that waits on the screen, once it stands a moment", async () => {
    const f = fake({ providers: [mac], settings: { language: "en" } });
    await host.ui.talked({ session: "s_1" });
    f.tell(TURN[0]!, TURN[1]!, { type: "question_asked", callId: "q", questions: [{ question: "Which branch?", options: [{ label: "main" }, { label: "next" }], multiSelect: false }] });
    f.tell({ type: "approval_requested", callId: "a", toolName: "Bash", summary: "rm -rf build" }, { type: "approval_resolved", callId: "a", approved: true, by: "rule" }, { type: "approval_requested", callId: "b", toolName: "Bash", summary: "rm -rf build" });
    await settle();
    expect(spoken(f).map((s) => s[1])).toEqual(["Which branch?\nmain.\nnext."]);
    await new Promise((r) => setTimeout(r, 750));
    expect(spoken(f).map((s) => s[1]).slice(1)).toEqual(["Something on the screen needs your OK."]);
  });

  test("a turn he stops falls silent; one that fails says what was finished; nothing is said with Speak replies off", async () => {
    let f = fake({ providers: [mac] });
    await host.ui.talked({ session: "s_1" });
    f.tell(...TURN);
    await settle();
    f.tell({ type: "turn_completed", stopReason: "aborted" });
    expect(f.sent.at(-1)).toEqual(["stops", { s_1: 1 }]);
    f = fake({ providers: [mac] });
    await host.ui.talked({ session: "s_1" });
    f.tell(...TURN, { type: "agent_error", message: "no" });
    await settle();
    expect([spoken(f).length, f.following()]).toEqual([2, false]);
    f = fake({ providers: [mac], settings: { speakReplies: false } });
    await host.ui.talked({ session: "s_1" });
    f.tell(...TURN, END);
    await settle();
    expect([spoken(f), f.following()]).toEqual([[], false]);
  });
});

describe("a bot's turn is said while it is written", () => {
  const said = (f: ReturnType<typeof fake>) => f.asked.filter((a) => a.point.endsWith("#speak")).map((a) => (a.args as { text: string }).text);
  const END = { type: "turn_completed", stopReason: "end_turn" };

  test("its answer from its second sentence on, a step of one sentence never, and nothing twice at the turn's end", async () => {
    const f = fake({ settings: VOICED });
    await host.replies(at("turn.start"));
    f.tellBot({ type: "assistant_message", text: "Let me check." }, { type: "tool_call", callId: "c", name: "Read", argsJson: "{}" }, { type: "assistant_delta", delta: "It is at nine. " });
    await settle();
    expect(said(f)).toEqual([]);
    f.tellBot({ type: "assistant_delta", delta: "Bring your pass. And " });
    await settle();
    expect(said(f)).toEqual(["It is at nine. Bring your pass."]);
    f.tellBot({ type: "assistant_message", text: "It is at nine. Bring your pass. And a pen." }, END);
    await host.replies(at("message.out", { text: "It is at nine. Bring your pass. And a pen." }));
    await host.replies(at("turn.end", { outcome: "completed" }));
    await settle();
    expect(said(f)).toEqual(["It is at nine. Bring your pass.", "And a pen."]);
    expect([f.opened.length, f.followingBot()]).toEqual([1, false]);
  });

  test("an answer of one sentence is said when the turn ends; a bot without a voice isn't followed; another plugin's voice gets the whole reply at the end", async () => {
    let f = fake({ settings: VOICED });
    await host.replies(at("turn.start"));
    f.tellBot({ type: "assistant_message", text: "At nine." }, END);
    await settle();
    expect(said(f)).toEqual(["At nine."]);
    f = fake();
    await host.replies(at("turn.start"));
    await settle();
    expect(f.followingBot()).toBe(false);
    f = fake({ settings: VOICED, active: { pluginId: "acme-voice", entryId: "acme" }, modes: [{ pluginId: "acme-voice", entryId: "acme", value: { name: "Acme", reply: "reply" } }] });
    await host.replies(at("turn.start"));
    await settle();
    await host.replies(at("message.out", { text: "At `nine`." }));
    await host.replies(at("turn.end", { outcome: "completed" }));
    await settle();
    expect(f.asked.map((a) => (a.args as { text: string }).text)).toEqual(["At `nine`."]);
  });
});

describe("a press that stops the voice while the answer is still being written", () => {
  const said = (f: ReturnType<typeof fake>) => f.asked.filter((a) => a.point.endsWith("#speak")).map((a) => (a.args as { text: string }).text);
  const MORE = [{ type: "tool_call", callId: "c", name: "Read", argsJson: "{}" }, { type: "assistant_delta", delta: "Now the second part. It is long. And " }];

  test("a bot's: the rest of that answer isn't said either, and the next one is", async () => {
    const f = fake({ settings: VOICED });
    await host.replies(at("turn.start"));
    await settle();
    f.tellBot({ type: "assistant_delta", delta: "First this. Then that. " });
    await settle();
    expect(said(f)).toEqual(["First this. Then that."]);
    await host.ui.stop({ bot: "alpha" });
    f.tellBot(...MORE, { type: "turn_completed", stopReason: "end_turn" });
    await host.replies(at("message.out", { text: "Now the second part. It is long. And more." }));
    await host.replies(at("turn.end", { outcome: "completed" }));
    await settle();
    expect(said(f)).toHaveLength(1);
    await host.replies(at("turn.start"));
    await settle();
    f.tellBot({ type: "assistant_delta", delta: "A new answer. It is said. " });
    await settle();
    expect(said(f).at(-1)).toBe("A new answer. It is said.");
  });

  test("a coding session's: likewise", async () => {
    const f = fake({ providers: [{ pluginId: "moss/system-voice", entryId: "mac", value: { name: "This Mac", speak: "speak", listen: "listen", ready: "ready", fallback: true } }] });
    await host.ui.talked({ session: "s_1" });
    f.tell({ type: "user_message", text: "x" }, { type: "turn_started" }, { type: "assistant_delta", delta: "First this. Then that. " });
    await settle();
    const before = said(f).length;
    expect(before).toBeGreaterThan(0);
    await host.ui.stop({ bot: "s_1" });
    f.tell(...MORE, { type: "turn_completed", stopReason: "end_turn" });
    await settle();
    expect([said(f).length, f.following()]).toEqual([before, false]);
  });
});

describe("the voice models of a bot's provider", () => {
  const eleven = { pluginId: "moss/elevenlabs", entryId: "elevenlabs", value: { name: "ElevenLabs", speak: "speak", ownVoice: true, models: [{ id: "flash", title: "Flash", detail: "$40", help: "32 languages." }, { id: "v4", title: "v4" }, { title: "no id" }] } };

  test("are what its person chooses from, each with its price and its sentence; one it has that isn't among them stays", async () => {
    fake({ providers: [eleven], settings: { "provider@alpha": "elevenlabs" } });
    const choices = [{ value: "", title: "The provider's default" }, { value: "flash", title: "Flash", detail: "$40", help: "32 languages." }, { value: "v4", title: "v4" }];
    expect(await host.ui.modelChoices({ bot: "alpha" })).toEqual(choices);
    fake({ providers: [eleven], settings: { "provider@alpha": "elevenlabs", "model@alpha": "old" } });
    expect(await host.ui.modelChoices({ bot: "alpha" })).toEqual([...choices, { value: "old", title: "old" }]);
    expect(await host.ui.modelChoices({})).toEqual([choices[0]!]);
  });

  test("a bot with a provider and no voice named speaks in the provider's own, where it has one; else it stays text-only", async () => {
    let f = fake({ providers: [eleven], settings: { "provider@alpha": "elevenlabs" } });
    expect(await host.say({ bot: "alpha", session: "b_alpha", text: "Hello.", asked: true })).toEqual({ speaking: true });
    expect(f.asked).toEqual([{ point: `${host.PROVIDERS}#speak`, args: { text: "Hello.", format: "pcm16-24k" }, plugin: "moss/elevenlabs" }]);
    f = fake({ settings: { "provider@alpha": "acceptance-voice" } });
    expect(await host.say({ bot: "alpha", session: "b_alpha", text: "Hello.", asked: true })).toMatchObject({ speaking: false });
  });
});

test("one charge per recording or spoken reply, with the listener's price and no guessed price for bytes", async () => {
  const f = fake({ settings: VOICED, providerListens: true, listened: { text: "hello", costUsd: 0.02 } });
  await host.transcribe({ session: "b_alpha", bot: "alpha", audio: new Uint8Array(100) });
  await host.say({ session: "b_alpha", bot: "alpha", text: "Hello.", asked: true });
  await settle();
  expect(f.charges).toEqual([
    { id: expect.any(String), label: "Voice", session: "b_alpha", costUsd: 0.02 },
    { id: expect.any(String), label: "Voice", session: "b_alpha" },
  ]);
});

describe("an answer that can't be said aloud", () => {
  const unsaid = (f: ReturnType<typeof fake>) => f.sent.filter(([e]) => e === "unsaid").map(([, d]) => d);
  const mac = { pluginId: "moss/system-voice", entryId: "mac", value: { name: "This Mac", speak: "speak", listen: "listen", ready: "ready", fallback: true } };
  const TURN = [{ type: "user_message", text: "x" }, { type: "turn_started" }, { type: "assistant_delta", delta: "First this. Then that. " }, { type: "tool_call", callId: "c", name: "Read", argsJson: "{}" }, { type: "assistant_delta", delta: "And a third. And a fourth. " }, { type: "turn_completed", stopReason: "end_turn" }];

  test("the person is told why once, and again only after it had spoken in between or for another reason", async () => {
    const mute: { why?: string } = { why: "Tone didn't take your key." };
    const f = fake({ providers: [mac], mute });
    const answer = async (): Promise<void> => { await host.ui.talked({ session: "s_1" }); f.tell(...TURN); await settle(); };
    await answer();
    await answer();
    const why = "Its voice couldn't speak this reply: Tone didn't take your key.";
    expect(unsaid(f)).toEqual([{ session: "s_1", why }]);
    expect(f.bell).toEqual([{ key: "speech.s_1", text: expect.stringMatching(/key.*Voice in Settings|キー.*音声/) }]);
    mute.why = "Tone is busy.";
    await answer();
    expect(unsaid(f)).toHaveLength(2);
    delete mute.why;
    await answer();
    expect(unsaid(f)).toHaveLength(2);
    mute.why = "Tone is busy.";
    await answer();
    expect(unsaid(f)).toHaveLength(3);
    expect(f.bell).toContainEqual({ key: "speech.s_1" });
  });

  test("a bot's likewise; a bot without a voice is no trouble", async () => {
    const f = fake({ settings: VOICED, mute: { why: "Tone is busy." } });
    await host.replies(at("turn.start"));
    await settle();
    f.tellBot({ type: "assistant_delta", delta: "First this. Then that. " }, { type: "turn_completed", stopReason: "end_turn" });
    await settle();
    expect(unsaid(f)).toEqual([{ session: "b_alpha", why: "Its voice couldn't speak this reply: Tone is busy." }]);
    const g = fake();
    await host.replies(at("turn.start"));
    await host.replies(at("message.out", { text: "Hello." }));
    await host.replies(at("turn.end", { outcome: "completed" }));
    await settle();
    expect(unsaid(g)).toEqual([]);
  });
});

describe("the voices of a bot's provider", () => {
  const eleven = { pluginId: "moss/elevenlabs", entryId: "elevenlabs", value: { name: "ElevenLabs", speak: "speak", ownVoice: true, voices: "voices" } };
  const OWN = { reset: true } as const;
  const list = { voices: [{ id: "v1", name: "Clara", description: "warm,\n calm" }, { id: "v2", name: "" }, { name: "no id" }], more: false };
  const settings = { "provider@alpha": "elevenlabs", "model@alpha": "flash" };

  test("are what its person chooses from; the one it has stays though it isn't listed; another can be typed only where there are more", async () => {
    const f = fake({ providers: [eleven], settings, voices: list });
    const listed = [{ value: "v1", title: "Clara", detail: "warm, calm" }, { value: "v2", title: "v2" }];
    expect(await host.ui.voiceChoices({ bot: "alpha" })).toEqual([OWN, ...listed]);
    expect(f.asked).toEqual([{ point: `${host.PROVIDERS}#voices`, args: { model: "flash" }, plugin: "moss/elevenlabs" }]);
    fake({ providers: [eleven], settings: { ...settings, "voice@alpha": "mine" }, voices: { ...list, more: true } });
    expect(await host.ui.voiceChoices({ bot: "alpha" })).toEqual([OWN, { value: "mine", title: "mine" }, ...listed, { more: true }]);
    fake({ providers: [eleven], settings: { ...settings, "voice@alpha": "v1" }, voices: list });
    expect(await host.ui.voiceChoices({ bot: "alpha" })).toEqual([OWN, ...listed]);
  });

  test("a complete provider list shortened here still takes the voice beyond the page", async () => {
    const voices = Array.from({ length: 201 }, (_, i) => ({ id: "v" + i, name: "Voice " + i }));
    fake({ providers: [eleven], settings: { ...settings, "voice@alpha": "v200" }, voices: { voices, more: false } });
    const choices = await host.ui.voiceChoices({ bot: "alpha" });
    expect(choices[1]).toEqual({ value: "v200", title: "v200" });
    expect(choices.at(-1)).toEqual({ more: true });
  });

  test("where the provider can't say, lists none, or only for one language, it can be typed as before", async () => {
    for (const o of [{ voices: "no key" }, { voices: { note: "Add your key." } }, { providers: [{ ...eleven, value: { ...eleven.value, voices: undefined } }] }]) {
      fake({ providers: [eleven], settings: { ...settings, "voice@alpha": "mine" }, ...o });
      expect(await host.ui.voiceChoices({ bot: "alpha" })).toEqual([OWN, { value: "mine", title: "mine" }, { more: true }]);
    }
    const f = fake({ providers: [eleven], settings: { ...settings, language: "ja" }, voices: list });
    expect((await host.ui.voiceChoices({ bot: "alpha" })).at(-1)).toEqual({ more: true });
    expect(f.asked[0]!.args).toEqual({ model: "flash", language: "ja" });
    fake();
    expect(await host.ui.voiceChoices({ bot: "alpha" })).toEqual([OWN, { more: true }]);
  });
});
