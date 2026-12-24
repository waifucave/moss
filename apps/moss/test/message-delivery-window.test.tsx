// The window draws a message's delivery: a muted Queued mark on the person's bubble, a report and a note while a message waits for
// the next turn, "Not delivered" with its reason when it was dropped, and the same message coming again changes it in place.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { BotRow, ConversationPage, Message, MossBridge } from "../src/shared/view";

GlobalRegistrator.register();
const noop = new Proxy({}, { get: () => () => undefined });
(HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () => noop;
afterAll(async () => { await GlobalRegistrator.unregister(); });

const { act, render, cleanup } = await import("@testing-library/react");
const { createElement: h } = await import("react");
const { Conversation } = await import("../src/window/conversation/Conversation");

afterEach(() => cleanup());

function bridgeFor(page: ConversationPage, live: { fn?: (b: string, m: Message) => void }): MossBridge {
  const fns = new Set<(b: string, m: Message) => void>();
  live.fn = (b, m) => { for (const f of fns) f(b, m); };
  return {
    conversation: async () => page, onMessage: (fn: (b: string, m: Message) => void) => { fns.add(fn); return () => { fns.delete(fn); }; },
    markRead: () => {}, cardFrame: async () => undefined, onCardHeight: () => () => {}, releaseAttachments: () => {}, openLink: async () => true, onCardSaid: () => () => {},
  } as unknown as MossBridge;
}
const bot: BotRow = { id: "kite", name: "Kite", mood: "idle", unread: false };
const settle = () => act(async () => { await new Promise((res) => setTimeout(res, 30)); });

describe("the window's delivery marks", () => {
  test("Queued sits on the person's bubble, a report and a note; a message with none shows none", async () => {
    const live: { fn?: (b: string, m: Message) => void } = {};
    (window as unknown as { moss: MossBridge }).moss = bridgeFor({ bot: "kite", hasMore: false, messages: [
      { id: "s:1", from: "user", text: "Also check the logs", at: 1_001, seq: 1, delivery: { state: "queued" } },
      { id: "s:2", from: "report", text: "Done.", at: 1_002, seq: 2, report: { title: "From Juniper", tone: "quiet", markdown: true }, delivery: { state: "queued" } },
      { id: "s:3", from: "note", text: "Servers: Two servers were added.", at: 1_003, seq: 3, delivery: { state: "queued" } },
      { id: "s:4", from: "user", text: "No mark here", at: 1_004, seq: 4 },
    ] }, live);
    const r = render(h(Conversation, { bot, cards: [], panelOpen: false, onPanel: () => {} }));
    await settle();
    const marks = [...r.container.querySelectorAll('[data-delivery="queued"]')];
    expect(marks.map((m) => m.textContent)).toEqual(["Queued", "Queued", "Queued"]);
    expect(r.container.querySelector("[data-bubble=report] [data-delivery]")).not.toBeNull();
    expect(r.container.querySelector("[data-bubble=note] [data-delivery]")).not.toBeNull();
    expect([...r.container.querySelectorAll(".bubble-row--user")].map((row) => row.querySelector("[data-delivery]") !== null)).toEqual([true, false]);
  });

  test("the same message again, taken, loses the mark in place; dropped, it says Not delivered and why", async () => {
    const live: { fn?: (b: string, m: Message) => void } = {};
    const first: Message = { id: "s:1", from: "user", text: "Also check the logs", at: 1_001, seq: 1, delivery: { state: "queued" } };
    (window as unknown as { moss: MossBridge }).moss = bridgeFor({ bot: "kite", hasMore: false, messages: [first] }, live);
    const r = render(h(Conversation, { bot, cards: [], panelOpen: false, onPanel: () => {} }));
    await settle();
    expect(r.container.querySelectorAll('[data-delivery="queued"]').length).toBe(1);
    const { delivery: _gone, ...taken } = first;
    await act(async () => { live.fn!("kite", taken); });
    expect(r.container.querySelector("[data-delivery]")).toBeNull();
    expect(r.container.querySelectorAll(".bubble--user").length).toBe(1);
    await act(async () => { live.fn!("kite", { ...first, delivery: { state: "not_delivered", why: "its turn failed" } }); });
    const mark = r.container.querySelector('[data-delivery="not_delivered"]')!;
    expect(mark.textContent).toBe("Not delivered: its turn failed");
    expect(mark.querySelector(".cl-conv-delivery__word")?.textContent).toBe("Not delivered");
    expect(r.container.querySelectorAll(".bubble--user").length).toBe(1);
  });

  test("a bot's message is corrected where it stands, and one taken back leaves with its files, while the conversation is open", async () => {
    const live: { fn?: (b: string, m: Message) => void } = {};
    const one: Message = { id: "s:1", from: "bot", text: "It leaves at 9:14.", at: 1_001, seq: 1, message: "m1-aaaaa" };
    const files: Message = { id: "s:2", from: "bot", text: "", at: 1_002, seq: 2, message: "m1-aaaaa", files: [{ name: "plan.pdf", kind: "file", n: 1, seq: 2 }] };
    (window as unknown as { moss: MossBridge }).moss = bridgeFor({ bot: "kite", hasMore: false, messages: [one, files] }, live);
    const r = render(h(Conversation, { bot, cards: [], panelOpen: false, onPanel: () => {} }));
    await settle();
    await act(async () => { live.fn!("kite", { ...one, text: "It leaves at 9:40.", edited: true }); });
    expect(r.container.textContent).toContain("9:40");
    expect(r.container.textContent).not.toContain("9:14");
    expect(r.container.textContent).toContain("plan.pdf");
    await act(async () => { live.fn!("kite", { id: "s:1", from: "bot", text: "", at: 1_001, seq: 1, message: "m1-aaaaa", takenBack: true }); live.fn!("kite", { ...files, gone: true }); });
    expect(r.container.textContent).not.toContain("9:40");
    expect(r.container.textContent).not.toContain("plan.pdf");
    expect(r.container.textContent).not.toContain("Not delivered");
  });

  test("a refused agent start is a note", async () => {
    const live: { fn?: (b: string, m: Message) => void } = {};
    (window as unknown as { moss: MossBridge }).moss = bridgeFor({ bot: "kite", hasMore: false, messages: [
      { id: "s:5", from: "note", text: "Codex wasn't started: The person declined it.", at: 1_005 },
    ] }, live);
    const r = render(h(Conversation, { bot, cards: [], panelOpen: false, onPanel: () => {} }));
    await settle();
    expect(r.container.querySelector(".note[data-bubble=note]")?.textContent).toBe("Codex wasn't started: The person declined it.");
  });
});

describe("the status line and a held card", () => {
  test("the line shows while the bot works, with a card open or not; a note shows the command's first line in mono", async () => {
    const live: { fn?: (b: string, m: Message) => void } = {};
    (window as unknown as { moss: MossBridge }).moss = bridgeFor({ bot: "kite", hasMore: false, messages: [
      { id: "s:6", from: "note", text: "You allowed this command; Kite will run it.", at: 1_006, command: "git push" },
    ] }, live);
    const working: BotRow = { ...bot, mood: "working", tool: "Bash" };
    const r = render(h(Conversation, { bot: working, cards: [{ id: "c1", kind: "tool", place: "conversation", bot: "kite" }], panelOpen: false, onPanel: () => {} }));
    await settle();
    expect(r.container.querySelector("[data-status-line], .status-line")).not.toBeNull();
    const cmd = r.container.querySelector("[data-note-command]")!;
    expect(cmd.textContent).toBe("git push");
    expect(cmd.parentElement?.textContent).toContain("You allowed this command; Kite will run it.");
  });

  test("a message stopped before it ran says Not run, not Not delivered", async () => {
    const live: { fn?: (b: string, m: Message) => void } = {};
    (window as unknown as { moss: MossBridge }).moss = bridgeFor({ bot: "kite", hasMore: false, messages: [
      { id: "s:1", from: "user", text: "Also check the logs", at: 1_001, seq: 1, delivery: { state: "not_delivered", why: "you pressed Stop before this ran" } },
    ] }, live);
    const r = render(h(Conversation, { bot, cards: [], panelOpen: false, onPanel: () => {} }));
    await settle();
    const mark = r.container.querySelector("[data-delivery]")!;
    expect(mark.textContent).toBe("Not run: you pressed Stop before it ran");
    expect(mark.getAttribute("data-delivery")).toBe("not_run");
    expect(r.container.textContent).not.toContain("Not delivered");
  });
});
