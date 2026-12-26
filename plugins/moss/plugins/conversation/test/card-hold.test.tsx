// A card someone is at stays where it is while more comes in (`card-hold.ts`). happy-dom lays nothing out: here every row is as tall as the
// next, one under the other, and the view shows two of them.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { LEFT_MS } from "../client/card-hold";
import { ConversationView, type ConversationViewProps } from "../client/ConversationView";
import type { ConversationItem } from "../client/types";

const ROW = 200, VIEW = 400;
let top = 0, stackAt = VIEW;
let restore: (() => void)[] = [];
const rows = () => [...document.querySelectorAll<HTMLElement>(".cl-conv__column > .cl-conv__unit")];
beforeEach(() => {
  top = 0; stackAt = VIEW;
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
  put("getBoundingClientRect", { value(this: HTMLElement) {
    if (!this.isConnected) return new DOMRect();
    if (this.matches(".cl-conv__stack")) return new DOMRect(0, stackAt, 600, VIEW - stackAt);
    const i = rows().findIndex((r) => r.contains(this));
    return i < 0 ? new DOMRect(0, 0, 600, VIEW) : new DOMRect(0, i * ROW - top, 600, ROW);
  } });
});
afterEach(() => { cleanup(); for (const r of restore.reverse()) r(); restore = []; });

const at = (n: number) => 1_800_000_000_000 + n * 1000;
const said = (seq: number): ConversationItem => ({ id: `b${seq}`, kind: "bot", at: at(seq), text: `Answer ${seq}`, seq });
const asks = (state: "pending" | "answered" = "pending"): ConversationItem => ({
  id: "q3", kind: "question", at: at(3), callId: "ask", state, seq: 3,
  questions: [{ question: "Which one?", options: [{ label: "This" }, { label: "That" }], multiSelect: false }],
  ...(state === "answered" ? { answers: { "Which one?": "This" } } : {}),
} as ConversationItem);
const card = (id: string): ConversationItem => ({ id, kind: "approval", at: at(5), cardId: id, state: "pending", computer: "Studio", cardKind: "tool" } as ConversationItem);

function open(items: ConversationItem[], more: Partial<ConversationViewProps> = {}) {
  const draw = (now: ConversationItem[]) => <ConversationView bot={{ id: "a", name: "Alpha" }} session="s_1" now={at(1000)} items={now}
    fresh={{ came: new Map(now.map((i) => [i.id, (i as { seq?: number }).seq ?? 0])), seen: 3, onSeen: () => undefined } as ConversationViewProps["fresh"]} onAnswerQuestion={() => undefined} renderers={{ approval: () => <p>A card</p> }} {...more} />;
  const view = render(draw(items));
  return (now: ConversationItem[]) => view.rerender(draw(now));
}
const question = () => document.querySelector<HTMLElement>('[data-kind="question"]')!;
const place = () => question().getBoundingClientRect().top;
const option = () => question().querySelector<HTMLElement>("[data-question-row]")!;
const view = () => document.querySelector<HTMLElement>(".cl-conv__viewport")!;
const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const start = [said(1), said(2), asks()];
const waiting = { turn: { running: true, phase: "waiting" as const } };

test("the reminder points to an offscreen card and stays out of the way of a visible one", () => {
  const set = open(start, { ...waiting, input: { question: { seq: 1, start: 0, end: 8 }, cards: 0, onGo: () => {}, onDismiss: () => {} } });
  const pill = () => document.querySelector(".cl-conv-input");
  expect(pill() === null).toBe(true);
  top = 0;
  fireEvent.scroll(view());
  expect(pill()?.querySelector('[data-moss-icon="chevron-down"]')).toBeTruthy();
  expect(pill()?.querySelector(".cl-conv-input__dismiss") === null).toBe(true);
  question().scrollIntoView = () => { top = ROW; };
  fireEvent.click(pill()!.querySelector("button")!);
  expect(top).toBe(ROW);
  fireEvent.scroll(view());
  expect(pill() === null).toBe(true);
  set([said(1), said(2), card("a")]);
  expect(pill() === null).toBe(true);
});

test("a card in sight that is drawn anew brings no reminder", () => {
  const input = { question: undefined, cards: 0, onGo: () => {}, onDismiss: () => {} };
  const draw = (question?: NonNullable<ConversationViewProps["renderers"]>["question"]) => <ConversationView bot={{ id: "a", name: "Alpha" }} session="s_1" now={at(1000)} items={start} {...waiting} input={input}
    onAnswerQuestion={() => undefined} {...(question ? { renderers: { question } } : {})} />;
  const shown = render(draw());
  top = 200;
  fireEvent.scroll(view());
  const pill = () => document.querySelector(".cl-conv-input");
  expect(pill() === null).toBe(true);
  const was = question();
  shown.rerender(draw(() => <section data-kind="question" data-state="pending">Which one?</section>));
  expect(question() === was).toBe(false);
  fireEvent.scroll(view());
  expect(pill() === null).toBe(true);
});

test("a question under the pointer stays where it is while answers come in under it, and the way down counts them; left, the end is followed again", async () => {
  const set = open(start, waiting);
  expect(place()).toBe(200);
  fireEvent.pointerOver(option());
  set([...start, said(4)]);
  set([...start, said(4), said(5)]);
  expect([place(), top]).toEqual([200, 200]);
  expect(document.querySelector(".cl-conv__jump")?.getAttribute("aria-label")).toBe("2 new replies");
  // From one option to another they are still at it.
  fireEvent.pointerOver(question());
  await wait(LEFT_MS + 50);
  expect(place()).toBe(200);
  fireEvent.pointerOver(rows()[0]!);
  expect(place()).toBe(200);
  await wait(LEFT_MS + 50);
  expect(top).toBe(600);
  expect(document.querySelector(".cl-conv__jump:not([data-going])")).toBeNull();
});

test("with nobody at the question the end is followed as before", () => {
  const set = open(start, waiting);
  set([...start, said(4)]);
  expect([place(), top]).toEqual([0, 400]);
});

test("a finger on it and the keyboard in it hold it as well", async () => {
  const set = open(start, waiting);
  fireEvent.pointerDown(option(), { pointerType: "touch" });
  set([...start, said(4)]);
  expect(place()).toBe(200);
  await act(async () => { question().querySelector("textarea")!.focus(); });
  fireEvent.pointerLeave(view(), { pointerType: "touch" });
  await wait(LEFT_MS + 50);
  set([...start, said(4), said(5)]);
  expect(place()).toBe(200);
  await act(async () => { (document.activeElement as HTMLElement).blur(); });
  await wait(20);
  expect(top).toBe(600);
});

test("answered, it holds nothing any more", async () => {
  const set = open(start, waiting);
  fireEvent.pointerOver(option());
  set([...start, said(4)]);
  expect(place()).toBe(200);
  set([said(1), said(2), asks("answered"), said(4), said(5)]);
  expect(top).toBe(600);
});

test("their own scrolling wins: where they scrolled to is where they stay, the card in it, and leaving the card takes them nowhere", async () => {
  const set = open(start, waiting);
  fireEvent.pointerOver(option());
  set([...start, said(4), said(5)]);
  top = 260;
  fireEvent.scroll(view());
  expect(place()).toBe(140);
  set([...start, said(4), said(5), said(6)]);
  expect(place()).toBe(140);
  fireEvent.pointerOver(rows()[0]!);
  await wait(LEFT_MS + 50);
  expect(top).toBe(260);
});

test("a permission card that comes while someone is at another stands over it; its place in the order comes back once they left", async () => {
  const over = () => [...document.querySelectorAll<HTMLElement>(".cl-conv__stack > .cl-conv__unit")].map((u) => u.dataset.over !== undefined);
  const set = open([said(1), card("card-1")]);
  fireEvent.pointerOver(document.querySelector(".cl-conv__stack > .cl-conv__unit")!);
  set([said(1), card("card-1"), card("card-2")]);
  expect(over()).toEqual([false, true]);
  fireEvent.pointerLeave(view());
  await wait(LEFT_MS + 50);
  expect(over()).toEqual([false, false]);
  set([said(1), card("card-1"), card("card-2"), card("card-3")]);
  expect(over()).toEqual([false, false, false]);
});

test("a permission card that comes while someone is at a question leaves it where it is, unless it would lie over it: then the question makes room", () => {
  const set = open(start, waiting);
  fireEvent.pointerOver(option());
  // It stands under the question.
  set([...start, said(4), said(5), card("card-1")]);
  expect(place()).toBe(200);
  // The next makes the stack so tall that it reaches half over the question.
  stackAt = 300;
  set([...start, said(4), said(5), card("card-1"), card("card-2")]);
  expect([place(), top]).toEqual([-200, 600]);
});
