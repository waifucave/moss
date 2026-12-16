// A conversation window open while another computer takes the bot over (lane G3): this computer's part of the
// conversation is set aside for the computer running it, the engine's log here is set back to that computer's, and its
// own part is shown after an "Earlier on" note until the late copies come back. MOSS's main process (`MossEngine`, over a
// fake engine) reads the conversation again when it hears that, and the window (`Conversation`) ends up showing every
// record once, in order, through the set-aside and the delivery, never blank in between.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { daemonEndpoint, dial } from "../src/main/client";
import { mossHello } from "../src/main/connection";
import * as engineModule from "../src/main/engine";

const { MossEngine } = engineModule;
// Read by name, so this file also runs against a main process from before them (its rows then fail, not its import).
const EARLIER_SHOWN_BASE = 2 ** 50;
import { SealedFrames } from "../src/main/sealed";
import type { BotRow, Message, MossBridge } from "../src/shared/view";
import { startFakeEngine } from "./fake-engine/engine";

GlobalRegistrator.register();
const noop = new Proxy({}, { get: () => () => undefined });
(HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () => noop;
afterAll(async () => { await GlobalRegistrator.unregister(); });

const { act, render, cleanup } = await import("@testing-library/react");
const { createElement: h } = await import("react");
const { Conversation } = await import("../src/window/conversation/Conversation");

const closers: (() => unknown)[] = [];
afterEach(async () => {
  cleanup();
  for (const c of closers.splice(0).reverse()) await c();
});

const settle = () => act(async () => { await new Promise((res) => setTimeout(res, 60)); });

describe("RebaseWatch", () => {
  const m = (seq: number, at: number, from: Message["from"] = "user"): Message => ({ id: `s:${seq}`, seq, from, text: "x", at });
  test("a message at a seq the window holds that isn't the one it holds, or a shown set-aside one it never read, says read again", () => {
    const w = new engineModule.RebaseWatch();
    w.read(m(1, 10));
    w.read(m(2, 20));
    expect(w.heard(m(2, 20))).toBe(false);
    expect(w.heard(m(3, 30))).toBe(false);
    expect(w.heard(m(2, 25))).toBe(true);
    expect(w.heard(m(EARLIER_SHOWN_BASE + 1, 20))).toBe(true);
    w.read(m(EARLIER_SHOWN_BASE + 2, 21));
    expect(w.heard(m(EARLIER_SHOWN_BASE + 2, 21))).toBe(false);
  });
});

describe("a window open across a set-aside and its delivery", () => {
  test("shows every record once, in order: before, while its own part waits, and after the late copies came back", async () => {
    const home = mkdtempSync(join(tmpdir(), "moss-g3-win-"));
    closers.push(() => rmSync(home, { recursive: true, force: true }));
    const e = await startFakeEngine({ home, drop: [] });
    closers.push(() => e.close());
    const client = (await dial(daemonEndpoint(home)))!;
    closers.push(() => client.close());
    await client.request("protocol.prove", { nonce: "n" });
    await client.request("protocol.hello", mossHello(e.token, "0.124.0", 1));
    const engine = new MossEngine(new SealedFrames("moss"));
    client.onNotification((m, p) => engine.notification(m, p));
    engine.setConnection("connected");
    await engine.attach(client);
    (window as unknown as { moss: MossBridge }).moss = {
      conversation: (bot: string, before?: number) => engine.conversation(bot, before),
      onMessage: (fn: (b: string, m: Message) => void) => engine.onMessage(fn),
      onConversationReset: (fn: (b: string) => void) => engine.onConversationReset?.(fn) ?? (() => {}),
      markRead: () => {}, cardFrame: async () => undefined, onCardHeight: () => () => {}, releaseAttachments: () => {}, openLink: async () => true, onCardSaid: () => () => {},
    } as unknown as MossBridge;
    const bot = "kite";
    const u = (seq: number, text: string, ts: number, extra: Record<string, unknown> = {}) => ({ type: "user_message", seq, ts, text, ...extra });
    const note = (seq: number, ts: number) => ({ type: "note", seq, ts, label: "Earlier on Laptop", text: "What follows happened on Laptop before it followed this conversation here.", late: true });
    // This computer's own conversation.
    e.setTalk(bot, [u(1, "one", 1_000), u(2, "two", 2_000)]);
    const row: BotRow = { id: bot, name: "Kite", mood: "idle", unread: false };
    const r = render(h(Conversation, { bot: row, cards: [], panelOpen: false, onPanel: () => {} }));
    const shown = () => [...r.container.querySelectorAll(".bubble--user, [data-bubble=note]")].map((b) => b.textContent ?? "");
    const has = (want: string[]) => { const got = shown(); return want.every((w, i) => (got[i] ?? "").includes(w)) && got.length === want.length; };
    /** Until the window shows `want` (2 s at most), never blank on the way. */
    const shows = async (want: string[]) => {
      for (let i = 0; i < 40 && !has(want); i++) { await settle(); expect(shown().length).toBeGreaterThan(0); }
      if (!has(want)) throw new Error(`the window shows ${JSON.stringify(shown())}, not ${JSON.stringify(want)}`);
    };
    await settle();
    expect(has(["one", "two"])).toBe(true);
    // Set aside: the log here is the runner's ("three" takes the place "two" had), and "two" is shown after a note, late.
    const B = 2 ** 50;
    e.setTalk(bot, [u(1, "one", 1_000), u(2, "three", 3_000), note(B, 4_000), u(B + 1, "two", 2_000, { late: true })]);
    e.hear(bot, u(2, "three", 3_000));
    await shows(["one", "three", "Earlier on Laptop", "two"]);
    // A new message while the shown set-aside records are on screen (the log's next seq, far below theirs): once, after them,
    // with no read again.
    const four = e.say(bot, { type: "user_message", text: "four", seq: 3, ts: 6_000 });
    await shows(["one", "three", "Earlier on Laptop", "two", "four"]);
    e.setTalk(bot, [u(1, "one", 1_000), u(2, "three", 3_000), four, note(B, 4_000), u(B + 1, "two", 2_000, { late: true })]);
    // Delivered: the runner's late copies came back into the log; live they keep the seqs they were shown under.
    e.setTalk(bot, [u(1, "one", 1_000), u(2, "three", 3_000), four, note(4, 5_000), u(5, "two", 2_000, { late: true })]);
    e.hear(bot, note(B, 5_000));
    e.hear(bot, u(B + 1, "two", 2_000, { late: true }));
    await settle();
    await shows(["one", "three", "four", "Earlier on Laptop", "two"]);
    // A message after: once, at the end.
    e.say(bot, { type: "user_message", text: "five", seq: 6 });
    await shows(["one", "three", "four", "Earlier on Laptop", "two", "five"]);
  });
});
