// A question someone is at in MOSS's conversation stays where it is while the bot writes on under it. happy-dom lays nothing out: here every
// message and every card is as tall as the next, one under the other.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, expect, test } from "bun:test";
import type { Message, MossBridge, MossView } from "../src/shared/view";

GlobalRegistrator.register();
const noop = new Proxy({}, { get: (_, key) => (key === "createRadialGradient" || key === "createLinearGradient") ? () => ({ addColorStop() {} }) : () => undefined });
(HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () => noop;
const g = globalThis as unknown as Record<string, unknown>;
g["ResizeObserver"] ??= class { observe() {} unobserve() {} disconnect() {} };
afterAll(async () => { await GlobalRegistrator.unregister(); });

const { act, fireEvent, render } = await import("@testing-library/react");
const { App } = await import("../src/window/App");
const { LEFT_MS } = await import("../../../plugins/moss/plugins/conversation/client/card-hold");
const { createElement: h } = await import("react");

const TALL = 200, SIGHT = 500;
/** How far from its place everything is drawn, on its way there. */
let slide = 0;
const text = (n: number, from: "user" | "bot" = "bot"): Message => ({ id: `m${n}`, from, text: `message ${n}`, at: 1_000_000 + n * 600_000 });
const asks = (state: "pending" | "answered" = "pending"): Message => ({
  id: "s:q1", from: "question", text: "", at: 1_000_000 + 9 * 600_000,
  question: { session: "s", callId: "q1", state, questions: [{ question: "Which one?", options: [{ label: "This" }, { label: "That" }], multiSelect: false }] },
} as unknown as Message);
const QUESTION = "[data-question]", PARTS = `[data-bubble], ${QUESTION}`;

async function open(messages: Message[], cards: MossView["cards"] = []) {
  const v: MossView = { connection: { kind: "connected" }, pieces: { bots: "ready" }, bots: [{ id: "juniper", name: "Juniper", mood: "idle", unread: false }], cards };
  const views: ((v: MossView) => void)[] = [];
  const heard: ((bot: string, m: Message) => void)[] = [];
  const answers: Record<string, unknown> = {
    view: async () => v, appearance: async () => ({ theme: "system" }), pendingShow: async () => undefined, pictures: async () => [], plugins: async () => ({ waiting: true }), openLink: async () => true, menuDraft: async () => "",
    cardFrame: () => new Promise(() => undefined), conversation: async () => ({ bot: "juniper", hasMore: false, messages }),
    onView: (fn: (v: MossView) => void) => { views.push(fn); return () => undefined; },
    onMessage: (fn: (bot: string, m: Message) => void) => { heard.push(fn); return () => undefined; },
  };
  (window as unknown as { moss: MossBridge }).moss = new Proxy(answers, { get: (o, key: string) => o[key] ?? (key.startsWith("on") ? () => () => {} : async () => ({ waiting: true })) }) as unknown as MossBridge;
  const r = render(h(App));
  const beat = (ms = 30) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
  await beat();
  const el = r.container.querySelector<HTMLElement>(".messages")!;
  let top = 0;
  const parts = () => [...el.querySelectorAll<HTMLElement>(PARTS)];
  const most = () => Math.max(0, parts().length * TALL - SIGHT);
  Object.defineProperties(el, {
    clientHeight: { configurable: true, get: () => SIGHT },
    scrollHeight: { configurable: true, get: () => parts().length * TALL },
    scrollTop: { configurable: true, get: () => Math.min(top, most()), set: (to: number) => { top = Math.max(0, Math.min(to, most())); } },
  });
  const was = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const i = parts().findIndex((p) => p.contains(this));
    return i < 0 ? was.call(this) : new DOMRect(0, i * TALL - el.scrollTop + slide, 600, TALL);
  };
  const scroll = (to: number) => act(async () => { el.scrollTop = to; el.dispatchEvent(new Event("scroll")); });
  await scroll(el.scrollHeight);
  // A bot's bubbles come one after the other.
  const come = async (m: Message) => { await act(async () => { for (const fn of heard) fn("juniper", m); }); await beat(); for (let i = 0; i < 100 && m.text !== "" && !el.textContent!.includes(m.text); i++) await beat(); };
  const show = async (cards: MossView["cards"]) => { await act(async () => { for (const fn of views) fn({ ...v, cards }); }); await beat(); };
  return { r, el, beat, cards: show, scroll, come, place: (what: string) => el.querySelector(what)!.getBoundingClientRect().top, end: () => el.scrollTop === most(), done: () => { r.unmount(); HTMLElement.prototype.getBoundingClientRect = was; } };
}
const before = [text(1, "user"), text(2), text(3), asks()];

test("the choice under the pointer stays where it is while the bot writes on; left, the end is followed again", async () => {
  const s = await open(before);
  expect(s.place(QUESTION)).toBe(300);
  fireEvent.pointerOver(s.el.querySelector(`${QUESTION} .ask__option`)!);
  await s.come(text(10));
  expect([s.place(QUESTION), s.end()]).toEqual([300, false]);
  fireEvent.pointerLeave(s.el);
  await s.beat(LEFT_MS + 50);
  expect([s.place(QUESTION), s.end()]).toEqual([100, true]);
  // With nobody at it, it goes up as before.
  await s.come(text(11));
  expect(s.place(QUESTION)).toBe(-100);
  s.done();
});

test("a question answered holds nothing; scrolled by the reader, it stays where they left it", async () => {
  const s = await open(before);
  fireEvent.pointerOver(s.el.querySelector(QUESTION)!);
  await s.come(text(10));
  await s.scroll(s.el.scrollTop + 60);
  expect(s.place(QUESTION)).toBe(240);
  await s.come(text(11));
  expect(s.place(QUESTION)).toBe(240);
  fireEvent.pointerLeave(s.el);
  await s.beat(LEFT_MS + 50);
  expect(s.place(QUESTION)).toBe(240);
  s.done();
  const t = await open(before);
  fireEvent.pointerOver(t.el.querySelector(QUESTION)!);
  await t.come(text(10));
  expect(t.end()).toBe(false);
  await t.come(asks("answered"));
  expect(t.end()).toBe(true);
  t.done();
});

// The design of 2026-12-24: a permission card stands in the message box under the conversation, so nothing the bot writes moves it.
test("a permission card stands in the message box whatever the bot writes, and stays the one that asks when another one comes", async () => {
  const card = (id: string) => ({ id, bot: "juniper", kind: "tool", place: "conversation" });
  const s = await open([text(1, "user"), text(2), text(3)], [card("c1")] as unknown as MossView["cards"]);
  const asks = () => [...s.r.container.querySelectorAll(".composer__box [data-card]")].map((c) => c.getAttribute("data-card"));
  const first = s.r.container.querySelector(".composer__box [data-card]");
  expect([asks(), s.el.querySelectorAll("[data-card]").length]).toEqual([["c1"], 0]);
  await s.cards([card("c1"), card("c2")] as unknown as MossView["cards"]);
  await s.come(text(10));
  expect([asks(), s.r.container.querySelector(".composer__box [data-card]") === first, s.end()]).toEqual([["c1"], true, true]);
  await s.cards([card("c2")] as unknown as MossView["cards"]);
  expect(asks()).toEqual(["c2"]);
  await s.cards([]);
  expect([asks(), s.r.container.querySelector(".composer__box textarea") !== null]).toEqual([[], true]);
  s.done();
});

test("a question reached while it still slides to its place stops where it is drawn, and stays there", async () => {
  class Slide { getKeyframes() { return [{ translate: "0px 64px" }, { translate: "0px 0px" }]; } getComputedTiming() { return { endTime: 400 }; } }
  g["KeyframeEffect"] = Slide;
  const s = await open(before);
  slide = 64;
  Object.defineProperty(s.el, "getAnimations", { configurable: true, value: () => (slide === 0 ? [] : [{ effect: new Slide(), finish: () => { slide = 0; } }]) });
  expect(s.place(QUESTION)).toBe(364);
  fireEvent.pointerOver(s.el.querySelector(QUESTION)!);
  expect([slide, s.place(QUESTION)]).toEqual([0, 364]);
  await s.come(text(10));
  expect(s.place(QUESTION)).toBe(364);
  fireEvent.pointerLeave(s.el);
  await s.beat(LEFT_MS + 50);
  expect(s.end()).toBe(true);
  s.done();
});
