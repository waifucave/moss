// A connector's page says its height a moment after it is drawn, on a slow computer long after the turn that sent it: the conversation stays at its end, and
// over somebody who reads further down it moves nothing. happy-dom lays nothing out, so the transcript has a layout of its own here (as older-place.test.tsx).
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, expect, test } from "bun:test";
import type { MossBridge, MossView } from "../src/shared/view";

GlobalRegistrator.register({ settings: { disableIframePageLoading: true } });
const noop = new Proxy({}, { get: (_, key) => (key === "createRadialGradient" || key === "createLinearGradient") ? () => ({ addColorStop() {} }) : () => undefined });
(HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () => noop;
const g = globalThis as unknown as Record<string, unknown>;
g["ResizeObserver"] ??= class { observe() {} unobserve() {} disconnect() {} };
afterAll(async () => { await GlobalRegistrator.unregister(); });

const { act, render } = await import("@testing-library/react");
const { App } = await import("../src/window/App");
const { createElement: h } = await import("react");

const MESSAGE = 80, SIGHT = 500, GROWN = 140;
const said = (n: number, page?: string) => ({ id: `m${n}`, from: page === undefined ? "user" as const : "bot" as const, text: `message ${n}`, at: 1_000_000 + n * 600_000, ...(page === undefined ? {} : { page: { callId: page, from: "walks" } }) });
const heightOf = (row: HTMLElement): number => MESSAGE + Number.parseFloat(row.querySelector<HTMLElement>(".mcp-page__place")?.style.height ?? "0");

/** MOSS's window on a conversation of twenty messages, the one at `at` with a page. */
async function open(at: number, callId: string) {
  const view: MossView = { connection: { kind: "connected" }, pieces: { bots: "ready" }, bots: [{ id: "juniper", name: "Juniper", mood: "idle", unread: false }], cards: [] };
  const answers: Record<string, unknown> = {
    view: async () => view, appearance: async () => ({ theme: "system" }), pendingShow: async () => undefined, pictures: async () => [], plugins: async () => ({ waiting: true }), openLink: async () => true, menuDraft: async () => "",
    conversation: async () => ({ bot: "juniper", hasMore: false, messages: Array.from({ length: 20 }, (_, i) => said(i, i === at ? callId : undefined)) }),
    pageOpen: async () => ({ src: "moss-page://p/", maxHeight: 1_200 }), pageRequest: async () => ({ messages: [], size: { width: 400, height: GROWN } }),
  };
  (window as unknown as { moss: MossBridge }).moss = new Proxy(answers, { get: (o, key: string) => o[key] ?? (key.startsWith("on") ? () => () => {} : async () => ({ waiting: true })) }) as unknown as MossBridge;
  const r = render(h(App)), beat = () => act(async () => { await new Promise((done) => setTimeout(done, 30)); });
  await beat();
  const el = r.container.querySelector<HTMLElement>(".messages")!, rows = () => [...el.querySelectorAll<HTMLElement>("[data-message]")];
  const height = () => rows().reduce((sum, row) => sum + heightOf(row), 0);
  const topOf = (row: HTMLElement) => rows().slice(0, rows().indexOf(row)).reduce((sum, x) => sum + heightOf(x), 0) - el.scrollTop;
  let top = 0;
  Object.defineProperties(el, {
    clientHeight: { configurable: true, get: () => SIGHT }, scrollHeight: { configurable: true, get: height },
    scrollTop: { configurable: true, get: () => Math.min(top, Math.max(0, height() - SIGHT)), set: (v: number) => { top = Math.max(0, Math.min(v, height() - SIGHT)); } },
  });
  const place = el.querySelector<HTMLElement>(".mcp-page__place")!, row = place.closest<HTMLElement>("[data-message]")!;
  place.getBoundingClientRect = () => new DOMRect(0, topOf(row) + MESSAGE, 400, heightOf(row) - MESSAGE);
  const scroll = (to: number) => act(async () => { el.scrollTop = to; el.dispatchEvent(new Event("scroll")); });
  await scroll(height());
  /** The page's own word of its height, which the engine passes on. */
  const grows = async () => {
    const frame = el.querySelector<HTMLIFrameElement>(".mcp-page__frame")!;
    await act(async () => { window.dispatchEvent(new MessageEvent("message", { data: { jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { width: 400, height: GROWN } }, source: frame.contentWindow as never })); });
    await beat();
    expect(place.style.height).toBe(`${GROWN}px`);
  };
  return { r, el, scroll, grows, end: () => el.scrollHeight - el.scrollTop - SIGHT, at: (n: number) => topOf(rows()[n]!) };
}

test("a conversation read at its end stays there when a page gets its height with nothing else going on", async () => {
  const s = await open(19, "end");
  expect(s.end()).toBe(0);
  await s.grows();
  expect(s.end()).toBe(0);
  s.r.unmount();
});

test("somebody who reads below a page keeps their place when it gets its height, and somebody above it too", async () => {
  const below = await open(2, "above-the-reader");
  await below.scroll(600);
  const was = below.at(12);
  await below.grows();
  expect(below.at(12)).toBe(was);
  below.r.unmount();
  const above = await open(18, "below-the-reader");
  await above.scroll(300);
  const stood = above.at(5);
  await above.grows();
  expect(above.at(5)).toBe(stood);
  above.r.unmount();
});
