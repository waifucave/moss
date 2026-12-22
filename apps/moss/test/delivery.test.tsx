// What other hands put in a bot's conversation is drawn, and an open conversation survives a reconnect: a coding agent's
// report (finished, stopped, needs sign-in, crashed, failed, declined, even with no words), another bot's, a session's or a
// plugin's message, and a note, each as one small thing and never as a tool call; and after the connection is replaced the
// engine attaches the open conversation again from the last event seen, so what came while away is drawn once.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { daemonEndpoint, dial, type DaemonClient } from "../src/main/client";
import { messageOf, MossEngine } from "../src/main/engine";
import { SealedFrames } from "../src/main/sealed";
import { mossHello } from "../src/main/connection";
import { startFakeEngine } from "./fake-engine/engine";
import type { BotRow, ConversationPage, Message, MossBridge } from "../src/shared/view";

GlobalRegistrator.register();
const noop = new Proxy({}, { get: () => () => undefined });
(HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () => noop;
afterAll(async () => { await GlobalRegistrator.unregister(); });

const { act, render, fireEvent, cleanup } = await import("@testing-library/react");
const { createElement: h } = await import("react");
const { Conversation } = await import("../src/window/conversation/Conversation");

const homes: string[] = [];
const closers: (() => unknown)[] = [];
afterEach(async () => {
  cleanup();
  for (const c of closers.splice(0).reverse()) await c();
  for (const x of homes.splice(0)) rmSync(x, { recursive: true, force: true });
});
const until = async (what: () => boolean, ms = 3_000): Promise<void> => {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
};

const base = { sessionId: "s", ts: 1_000, threadId: "main" };
const ev = (seq: number, e: Record<string, unknown>): Record<string, unknown> => ({ ...base, seq, ...e });

describe("what other hands say, as messages", () => {
  test("a coding agent's end reads in the same words MOSS Code uses, with its text", () => {
    const end = (stopReason: string, text = "All done.") => messageOf(ev(1, { type: "agent_finished", agent: "ag_1", backend: "Codex", stopReason, text, transcript: "bots/k/agents/x" }));
    expect(end("end_turn")).toMatchObject({ from: "report", text: "All done.", report: { title: "Codex finished", tone: "ok", markdown: true } });
    expect(end("stopped")?.report?.title).toBe("Codex was stopped");
    expect(end("cancelled")?.report?.title).toBe("Codex was stopped");
    expect(end("refusal")?.report).toMatchObject({ title: "Codex declined (the model refused)", tone: "bad" });
    expect(end("stalled")?.report?.title).toBe("Codex stopped making progress");
    expect(end("sign-in")?.report).toMatchObject({ title: "Codex needs sign-in", tone: "bad" });
    expect(end("crashed")?.report?.title).toBe("Codex crashed");
    expect(end("error")?.report?.title).toBe("Codex failed");
    expect(end("something-new")?.report?.title).toBe("Codex ended");
  });

  test("an end with no words still says its state", () => {
    expect(messageOf(ev(2, { type: "agent_finished", agent: "ag_1", backend: "", stopReason: "end_turn", text: "", transcript: "t" }))).toMatchObject({ from: "report", text: "", report: { title: "The coding agent finished" } });
  });

  test("an agent's message, another bot's, a session's and a plugin's are each a report with who it is from", () => {
    expect(messageOf(ev(3, { type: "agent_message", agent: "ag_1", text: "Halfway **there**." }))).toMatchObject({ from: "report", text: "Halfway **there**.", report: { title: "From a coding agent", markdown: true } });
    expect(messageOf(ev(4, { type: "bot_message", from: "juniper", fromSession: "s2", text: "Can you check the budget?" }), undefined, (id) => id === "juniper" ? "Juniper" : undefined)).toMatchObject({ from: "report", report: { title: "From Juniper" }, text: "Can you check the budget?" });
    expect(messageOf(ev(5, { type: "bot_message", from: "gone", fromSession: "s2", text: "hi" }))?.report?.title).toBe("From another bot");
    expect(messageOf(ev(6, { type: "session_message", fromSession: "s9", text: "ping" }))).toMatchObject({ from: "report", report: { title: "From another session" } });
    expect(messageOf(ev(7, { type: "plugin_message", from: { kind: "plugin", pluginId: "moss/voice" }, text: "<b>raw</b>" }))).toMatchObject({ from: "report", text: "<b>raw</b>", report: { title: "From moss/voice", markdown: false } });
  });

  test("a note keeps the note style, with its label; one with nothing in it is no message; a tool call is never one", () => {
    expect(messageOf(ev(8, { type: "note", from: { kind: "core" }, label: "Servers", text: "Two servers were added." }))).toMatchObject({ from: "note", text: "Servers: Two servers were added." });
    expect(messageOf(ev(9, { type: "note", from: { kind: "core" }, label: "", text: "" }))).toBeUndefined();
    expect(messageOf(ev(10, { type: "tool_call", name: "Bash", argsJson: "{}" }))).toBeUndefined();
  });
});

function bridgeFor(page: ConversationPage, live: { fn?: (b: string, m: Message) => void }): MossBridge {
  return {
    conversation: async () => page, onMessage: (fn: (b: string, m: Message) => void) => { live.fn = fn; return () => {}; },
    markRead: () => {}, onCardHeight: () => () => {}, releaseAttachments: () => {}, openLink: async () => true, onCardSaid: () => () => {},
  } as unknown as MossBridge;
}
const bot: BotRow = { id: "kite", name: "Kite", mood: "idle", unread: false };
const REPORT = (i: number, text: string, title: string, tone: "ok" | "bad" | "quiet" = "quiet", markdown = true): Message => ({ id: `s:${i}`, from: "report", text, at: 1_000 + i, report: { title, tone, markdown } });

describe("the window draws them", () => {
  test("a report is a small card with its title and its words as Markdown; a failed end is marked; an empty one shows its state", async () => {
    const live: { fn?: (b: string, m: Message) => void } = {};
    (window as unknown as { moss: MossBridge }).moss = bridgeFor({ bot: "kite", hasMore: false, messages: [
      REPORT(1, "I changed **three** files.", "Codex finished", "ok"),
      REPORT(2, "", "Codex crashed", "bad"),
      REPORT(3, "Can you check the budget?", "From Juniper"),
      REPORT(4, "<b>not bold</b>", "From moss/voice", "quiet", false),
      { id: "s:5", from: "note", text: "Servers: Two servers were added.", at: 1_005 },
    ] }, live);
    const r = render(h(Conversation, { bot, cards: [], panelOpen: false, onPanel: () => {} }));
    await act(async () => { await new Promise((res) => setTimeout(res, 30)); });
    const cards = [...r.container.querySelectorAll("[data-bubble=report]")];
    expect(cards.map((c) => c.querySelector("[data-report-title]")?.textContent)).toEqual(["Codex finished", "Codex crashed", "From Juniper", "From moss/voice"]);
    expect(cards[0]!.textContent).toContain("I changed three files.");
    expect(cards[0]!.textContent).not.toContain("**");
    expect(cards[1]!.getAttribute("data-status")).toBe("failed");
    expect(cards[1]!.querySelector("[data-report-body]")).toBeNull();
    // A plugin's words stay text.
    expect(cards[3]!.querySelector("b")).toBeNull();
    expect(cards[3]!.textContent).toContain("<b>not bold</b>");
    expect(r.container.querySelector(".note[data-bubble=note]")?.textContent).toBe("Servers: Two servers were added.");
    // None is the person's bubble or a tool row.
    expect(r.container.querySelectorAll(".bubble--user").length).toBe(0);
  });

  test("a long report is folded to a few lines with Show all, which opens it", async () => {
    const live: { fn?: (b: string, m: Message) => void } = {};
    const long = Array.from({ length: 30 }, (_, i) => `Line ${i + 1}`).join("\n\n");
    (window as unknown as { moss: MossBridge }).moss = bridgeFor({ bot: "kite", hasMore: false, messages: [REPORT(1, long, "Codex finished", "ok")] }, live);
    const r = render(h(Conversation, { bot, cards: [], panelOpen: false, onPanel: () => {} }));
    await act(async () => { await new Promise((res) => setTimeout(res, 30)); });
    const toggle = r.container.querySelector("[data-report-toggle]") as HTMLElement;
    expect(toggle.textContent).toBe("Show all");
    expect(r.container.querySelector(".cl-conv-fold")?.hasAttribute("data-open")).toBe(false);
    await act(async () => { fireEvent.click(toggle); });
    expect(r.container.querySelector(".cl-conv-fold")?.hasAttribute("data-open")).toBe(true);
    expect(toggle.textContent).toBe("Show less");
  });
});

describe("a reconnect with a conversation open", () => {
  async function connect(home: string, token: string): Promise<DaemonClient | undefined> {
    const client = await dial(daemonEndpoint(home));
    await client!.request("protocol.prove", { nonce: "n" });
    await client!.request("protocol.hello", mossHello(token, "0.124.0", 1));
    return client;
  }

  test("it attaches again from the last seq seen; what came meanwhile is drawn once; a report is among it", async () => {
    const home = mkdtempSync(join(tmpdir(), "dl-"));
    homes.push(home);
    const e = await startFakeEngine({ home });
    closers.push(() => e.close());
    const first = (await connect(home, e.token))!;
    const engine = new MossEngine(new SealedFrames("moss"));
    first.onNotification((m, p) => engine.notification(m, p));
    engine.setConnection("connected");
    await engine.attach(first);
    const heard: Message[] = [];
    engine.onMessage((b, m) => { if (b === "kite") heard.push(m); });
    const page = await engine.conversation("kite");
    if ("waiting" in page) throw new Error("waiting");
    const lastSeq = Math.max(...page.messages.map((m) => Number(m.id.split(":").pop())));
    await new Promise((r) => setTimeout(r, 50));
    // One arrives live, then the link goes and two more come while MOSS is away.
    e.say("kite", { type: "assistant_message", text: "Live one." });
    await until(() => heard.some((m) => m.text === "Live one."));
    const liveSeq = lastSeq + 1;
    first.close();
    e.say("kite", { type: "assistant_message", text: "Missed one." });
    e.say("kite", { type: "agent_finished", agent: "ag_1", backend: "Codex", stopReason: "end_turn", text: "Missed report.", transcript: "t" });
    const before = heard.length;

    const second = (await connect(home, e.token))!;
    closers.push(() => second.close());
    second.onNotification((m, p) => engine.notification(m, p));
    await engine.attach(second);
    await until(() => heard.some((m) => m.text === "Missed report."));
    await new Promise((r) => setTimeout(r, 50));
    const attaches = e.calls().filter((c) => c.method === "session.attach").map((c) => c.params as { id: string; since?: number });
    expect(attaches.at(-1)?.since).toBe(liveSeq);
    expect(attaches.length).toBe(2);
    const got = heard.slice(before);
    expect(got.map((m) => m.text)).toEqual(["Missed one.", "Missed report."]);
    expect(got[1]).toMatchObject({ from: "report", report: { title: "Codex finished" } });
    // Each once: a second reconnect asks from the newest, so nothing is told twice.
    const third = (await connect(home, e.token))!;
    closers.push(() => third.close());
    third.onNotification((m, p) => engine.notification(m, p));
    await engine.attach(third);
    await new Promise((r) => setTimeout(r, 80));
    expect(heard.slice(before).map((m) => m.text)).toEqual(["Missed one.", "Missed report."]);
  });

  test("with no conversation open, a reconnect attaches nothing", async () => {
    const home = mkdtempSync(join(tmpdir(), "dl-"));
    homes.push(home);
    const e = await startFakeEngine({ home });
    closers.push(() => e.close());
    const engine = new MossEngine(new SealedFrames("moss"));
    const a = (await connect(home, e.token))!;
    closers.push(() => a.close());
    a.onNotification((m, p) => engine.notification(m, p));
    engine.setConnection("connected");
    await engine.attach(a);
    const b = (await connect(home, e.token))!;
    closers.push(() => b.close());
    b.onNotification((m, p) => engine.notification(m, p));
    await engine.attach(b);
    expect(e.calls().filter((c) => c.method === "session.attach")).toEqual([]);
  });
});
