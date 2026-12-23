// What is new in a session: the line "New", the button that counts the answers below, and how far the person has seen it.
import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { ConversationView, type ConversationViewProps } from "../client/ConversationView";
import type { ConversationItem } from "../client/types";

const ROW = 200, VIEW = 400;
let top = 0, focused = true;
let restore: (() => void)[] = [];
const rows = () => [...document.querySelectorAll<HTMLElement>(".cl-conv__column > .cl-conv__unit")];
beforeEach(() => {
  top = 0; focused = true;
  const proto = HTMLElement.prototype;
  const put = (name: string, d: PropertyDescriptor) => {
    const was = Object.getOwnPropertyDescriptor(proto, name);
    Object.defineProperty(proto, name, { configurable: true, ...d });
    restore.push(() => { if (was) Object.defineProperty(proto, name, was); else delete (proto as unknown as Record<string, unknown>)[name]; });
  };
  const height = () => rows().length * ROW;
  put("scrollHeight", { get: height });
  put("clientHeight", { get: () => VIEW });
  put("scrollTop", { get: () => top, set: (v: number) => { top = Math.max(0, Math.min(v, height() - VIEW)); } });
  // Every row is as tall as the next, one under the other.
  put("getBoundingClientRect", { value(this: HTMLElement) {
    const i = rows().indexOf(this);
    return i < 0 ? new DOMRect(0, 0, 600, VIEW) : new DOMRect(0, i * ROW - top, 600, ROW);
  } });
  const focus = spyOn(document, "hasFocus").mockImplementation(() => focused);
  restore.push(() => focus.mockRestore());
});
afterEach(() => { cleanup(); for (const r of restore.reverse()) r(); restore = []; });

const at = (n: number) => 1_800_000_000_000 + n * 1000;
const said = (seq: number): ConversationItem => ({ id: `b${seq}`, kind: "bot", at: at(seq), text: `Answer ${seq}`, seq });
const asked = (seq: number): ConversationItem => ({ id: `u${seq}`, kind: "user", at: at(seq), text: `Question ${seq}`, seq });
const step = (seq: number): ConversationItem => ({ id: `t${seq}`, kind: "tool", at: at(seq), call: { callId: `c${seq}`, name: "Read", status: "succeeded" } });
const seqOf = (i: ConversationItem) => Number(i.id.slice(1));

function open(items: ConversationItem[], seen: number | undefined, more: Partial<ConversationViewProps> = {}) {
  const onSeen = mock((_: number) => undefined);
  let now = { items, seen, more };
  const draw = () => <ConversationView bot={{ id: "a", name: "Alpha" }} session="s_1" now={at(1000)} items={now.items} fresh={{ came: new Map(now.items.flatMap((i) => [[i.id, seqOf(i)], [`c${seqOf(i)}`, seqOf(i)]] as [string, number][])), seen: now.seen, onSeen }} {...now.more} />;
  const view = render(draw());
  return { onSeen, view, told: () => onSeen.mock.calls.map((c) => c[0]), set: (next: Partial<typeof now>) => { now = { ...now, ...next }; view.rerender(draw()); } };
}
const line = () => document.querySelector(".cl-conv-new");
/** What the line stands before. */
const before = () => line()?.nextElementSibling?.getAttribute("data-key") ?? null;
const button = () => document.querySelector<HTMLButtonElement>(".cl-conv__jump:not([data-going])");
const words = () => (button()?.dataset.wide ? button()!.getAttribute("aria-label") : null);
const frame = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
const scrollTo = async (y: number) => { top = y; fireEvent.scroll(document.querySelector(".cl-conv__viewport")!); await frame(); };
const running = { turn: { running: true, phase: "working" as const } };

test("the line stands before the first thing that came since the person last saw the end; none in a session never opened, none for their own words", () => {
  open([asked(1), said(2), step(3), said(4)], 2);
  expect([before(), line()?.textContent, line()?.getAttribute("role")]).toEqual(["tools:t3", "New", "separator"]);
  cleanup();
  open([asked(1), said(2), step(3), said(4)], undefined);
  expect(line()).toBeNull();
  cleanup();
  open([asked(1), said(2), asked(3)], 2);
  expect(line()).toBeNull();
  cleanup();
  open([asked(1), said(2), asked(3), said(4)], 2);
  expect([before(), document.querySelectorAll(".cl-conv-new").length]).toEqual(["b4", 1]);
  cleanup();
  // A run of steps they saw only the beginning of holds something new: the line stands before it, and before the box under it.
  open([asked(1), said(2), step(3), step(4), said(5)], 3);
  expect(before()).toBe("tools:t3");
  cleanup();
  open([asked(1), said(2), step(3), step(4), said(5)], 4);
  expect(before()).toBe("b5");
  cleanup();
  // Where the pages before aren't here, its place isn't known until they are.
  open([said(8), said(9)], 5, { hasEarlier: true });
  expect(line()).toBeNull();
});

test("it stays while they read, moves to what comes while they are away, and goes when they write or read on on another device", () => {
  const items = [asked(1), said(2), said(4)];
  const { set, view } = open(items, 2);
  expect(before()).toBe("b4");
  set({ seen: 4 });
  set({ items: [...items, said(6)], seen: 4 });
  // It came before their eyes: the line stays where it was.
  expect(before()).toBe("b4");
  focused = false;
  set({ items: [...items, said(6), step(7), said(8)] });
  expect([before(), document.querySelectorAll(".cl-conv-new").length]).toEqual(["tools:t7", 1]);
  focused = true;
  fireEvent.focus(window);
  expect(before()).toBe("tools:t7");
  set({ items: [...items, said(6), step(7), said(8), asked(9)], seen: 9 });
  expect(line()).toBeNull();
  focused = false;
  set({ items: [...items, said(6), step(7), said(8), asked(9), said(10)] });
  expect(before()).toBe("b10");
  set({ seen: 10 });
  expect(line()).toBeNull();
  view.unmount();
});

test("read back, the button counts the answers below, not the steps; a press goes to the first new thing, and what was seen is no longer counted", async () => {
  const items = [asked(1), said(2), said(3), said(4)];
  const { set } = open(items, 4, running);
  await scrollTo(0);
  set({ items: [...items, step(5)] });
  // The agent works and no answer came: round, with the dots.
  expect([words(), button()!.getAttribute("aria-label"), button()!.querySelector(".cl-conv-dots") !== null]).toEqual([null, "Jump to latest", true]);
  const far = [...items, step(5), said(6), said(7), said(8), said(9)];
  set({ items: far.slice(0, 6) });
  expect(words()).toBe("1 new reply");
  expect([...document.querySelectorAll('.cl-conv__announce[aria-live]')].map((e) => e.textContent)).toEqual(["1 new reply"]);
  set({ items: far, more: {} });
  expect([words(), button()!.querySelector(".cl-conv-dots"), button()!.querySelector("svg") !== null]).toEqual(["4 new replies", null, true]);
  // The words of an answer still being written are none yet.
  set({ items: [...far, { id: "b10", kind: "bot", at: at(10), text: "Now", streaming: true }], more: running });
  expect(words()).toBe("4 new replies");
  set({ items: far, more: {} });
  const went: { key: string | null; how: unknown }[] = [];
  const scroll = spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(function (this: HTMLElement, how?: unknown) { went.push({ key: this.className, how }); top = 4 * ROW; });
  restore.push(() => scroll.mockRestore());
  fireEvent.click(button()!);
  expect(went).toEqual([{ key: "cl-conv-new", how: { block: "start", behavior: "smooth" } }]);
  expect(before()).toBe("tools:t5");
  await scrollTo(4 * ROW);
  // The step and the first answer are in view: three are below.
  expect(words()).toBe("3 new replies");
  await scrollTo(9 * ROW);
  await act(async () => { await new Promise((r) => setTimeout(r, 250)); });
  await frame();
  expect([button(), document.querySelector(".cl-conv__jump"), before()]).toEqual([null, null, "tools:t5"]);
});

test("with motion reduced a press goes there at once; a waiting card comes first", async () => {
  const items = [asked(1), said(2), said(3), said(4)];
  const media = spyOn(globalThis, "matchMedia").mockImplementation(((q: string) => ({ matches: q.includes("reduced-motion"), addEventListener() {}, removeEventListener() {} })) as never);
  restore.push(() => media.mockRestore());
  const { set } = open(items, 4);
  await scrollTo(0);
  set({ items: [...items, said(5), said(6)] });
  const went: unknown[] = [];
  const scroll = spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(function (how?: unknown) { went.push(how); });
  restore.push(() => scroll.mockRestore());
  fireEvent.click(button()!);
  expect(went).toEqual([{ block: "start", behavior: "auto" }]);
  set({ items: [...items, said(5), said(6), { id: "q7", kind: "question", at: at(7), callId: "c7", state: "pending", questions: [{ question: "Which?", options: [{ label: "A" }] }] } as ConversationItem], more: { turn: { running: true, phase: "waiting" } } });
  expect(button()).toBeNull();
});

test("how far they saw is said when the work is done and when they leave, only of an end they looked at", async () => {
  const items = [asked(1), said(2)];
  const { set, told, view } = open(items, 1, running);
  expect(told()).toEqual([]);
  set({ more: {} });
  expect(told()).toEqual([2]);
  set({ items: [...items, said(3)], more: running });
  fireEvent.blur(window);
  expect(told()).toEqual([2, 3]);
  focused = false;
  set({ items: [...items, said(3), said(4)], more: {} });
  expect(told()).toEqual([2, 3]);
  focused = true;
  fireEvent.focus(window);
  expect(told()).toEqual([2, 3, 4]);
  // Read back: what comes below isn't seen.
  await scrollTo(0);
  set({ items: [...items, said(3), said(4), said(5), said(6), said(7)], more: running });
  view.unmount();
  expect(told()).toEqual([2, 3, 4]);
});
