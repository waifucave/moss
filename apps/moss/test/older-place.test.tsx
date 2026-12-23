// Where a person reads stays where it is while older messages come in above: the place of one message on the screen, looked at before, while and after. happy-dom
// lays nothing out, so the transcript is given a layout of its own here: every line and every message has a height, and the place is their sum less the scroll.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, expect, test } from "bun:test";
import type { ConversationPage, MossBridge, MossView } from "../src/shared/view";

GlobalRegistrator.register();
const noop = new Proxy({}, { get: (_, key) => (key === "createRadialGradient" || key === "createLinearGradient") ? () => ({ addColorStop() {} }) : () => undefined });
(HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () => noop;
const g = globalThis as unknown as Record<string, unknown>;
g["ResizeObserver"] ??= class { observe() {} unobserve() {} disconnect() {} };
afterAll(async () => { await GlobalRegistrator.unregister(); });

const { act, render } = await import("@testing-library/react");
const { App } = await import("../src/window/App");
const { createElement: h } = await import("react");

const LINE = 42, MESSAGE = 80, SIGHT = 500;
const messages = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => ({ id: `m${from + i}`, from: "user" as const, text: `message ${from + i}`, at: 1_000_000 + (from + i) * 600_000 }));

/** Everything the transcript holds from its top, each with its height: the lines above the messages, and the messages. */
const parts = (el: HTMLElement): { text: string; height: number }[] =>
  [...el.querySelectorAll<HTMLElement>(".messages__note, [data-bubble]")].map((x) => ({ text: x.textContent ?? "", height: x.classList.contains("messages__note") ? LINE : MESSAGE }));
const placeOf = (el: HTMLElement, text: string): number => {
  let top = -el.scrollTop;
  for (const p of parts(el)) { if (p.text.includes(text)) return top; top += p.height; }
  throw new Error(`${text} isn't drawn`);
};
function layOut(el: HTMLElement): void {
  let top = 0;
  const height = () => parts(el).reduce((sum, p) => sum + p.height, 0);
  Object.defineProperties(el, {
    clientHeight: { configurable: true, get: () => SIGHT },
    scrollHeight: { configurable: true, get: height },
    scrollTop: { configurable: true, get: () => Math.min(top, Math.max(0, height() - SIGHT)), set: (v: number) => { top = Math.max(0, Math.min(v, height() - SIGHT)); } },
  });
}

/** MOSS's window on a conversation whose older pages come when the test says so. */
async function open(older: ConversationPage | { waiting: true }) {
  const view: MossView = { connection: { kind: "connected" }, pieces: { bots: "ready" }, bots: [{ id: "juniper", name: "Juniper", mood: "idle", unread: false }], cards: [] };
  let come: (() => void) | undefined;
  const answers: Record<string, unknown> = {
    view: async () => view, appearance: async () => ({ theme: "system" }), pendingShow: async () => undefined, pictures: async () => [], plugins: async () => ({ waiting: true }), openLink: async () => true, menuDraft: async () => "",
    conversation: (_bot: string, before?: number) => before === undefined
      ? Promise.resolve({ bot: "juniper", hasMore: true, before: 20, messages: messages(20, 60) })
      : new Promise((done) => { come = () => done(older); }),
  };
  (window as unknown as { moss: MossBridge }).moss = new Proxy(answers, { get: (o, key: string) => o[key] ?? (key.startsWith("on") ? () => () => {} : async () => ({ waiting: true })) }) as unknown as MossBridge;
  const r = render(h(App));
  const beat = () => act(async () => { await new Promise((done) => setTimeout(done, 30)); });
  await beat();
  const el = r.container.querySelector<HTMLElement>(".messages")!;
  layOut(el);
  const scroll = (to: number) => act(async () => { el.scrollTop = to; el.dispatchEvent(new Event("scroll")); });
  // The reader leaves the end, then goes up to where the older messages are asked for.
  await scroll(el.scrollHeight); await scroll(1_000); await scroll(400);
  return { r, el, beat, scroll, come: async (meanwhile?: () => void) => { await act(async () => { come!(); for (let i = 0; i < 20; i++) await Promise.resolve(); meanwhile?.(); }); await beat(); } };
}

test("the message being read stays where it is while older messages are read, and when they are in", async () => {
  const s = await open({ bot: "juniper", hasMore: true, before: 5, messages: messages(5, 20) } as ConversationPage);
  const before = 5 * MESSAGE - 400;
  expect(s.el.querySelector("[data-older-loading]")).not.toBeNull();
  expect(placeOf(s.el, "message 25")).toBe(before);
  // The reader goes on while they are read: from there on it is that place that stays.
  await s.scroll(s.el.scrollTop - 100);
  expect(placeOf(s.el, "message 25")).toBe(before + 100);
  await s.come();
  expect(s.el.textContent).toContain("message 5");
  expect(s.el.querySelector("[data-older-loading]")).toBeNull();
  expect(placeOf(s.el, "message 25")).toBe(before + 100);
  s.r.unmount();
});

test("a scroll made after the older messages came and before they are drawn isn't undone", async () => {
  const s = await open({ bot: "juniper", hasMore: true, before: 5, messages: messages(5, 20) } as ConversationPage);
  await s.come(() => { s.el.scrollTop += 700; });
  expect(s.el.textContent).toContain("message 5");
  expect(placeOf(s.el, "message 25")).toBe(5 * MESSAGE - 400 - 700);
  s.r.unmount();
});

test("the message being read stays where it is when the line goes again and nothing came in", async () => {
  for (const none of [{ waiting: true }, { bot: "juniper", hasMore: false, messages: [] }] as (ConversationPage | { waiting: true })[]) {
    const s = await open(none);
    expect(s.el.querySelector("[data-older-loading]")).not.toBeNull();
    expect(placeOf(s.el, "message 25")).toBe(5 * MESSAGE - 400);
    await s.come();
    expect(s.el.querySelector("[data-older-loading]")).toBeNull();
    expect(placeOf(s.el, "message 25")).toBe(5 * MESSAGE - 400);
    s.r.unmount();
  }
});
