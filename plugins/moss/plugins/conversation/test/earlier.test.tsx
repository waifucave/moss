// Reading a session back to its first message: pages come as the reader nears the top, and what they look at stays where it is. The test DOM lays nothing out, so the
// transcript has a layout of its own here: every row and line has a height, and a row's place is what stands above it less the scroll.
import { fakeApi, fakeCore, runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { firstOf, KEPT_AT_END, keptAtEnd, reaches, readBack } from "../client/earlier";
import { ConversationEntry } from "../client/entry";
import type { CoreEvent } from "../client/project";
import { S } from "../client/strings";

const SIGHT = 500, LINE = 30;
/** `act`, for one row alone. A row that ran out of its time goes on by itself, and an act of its still open keeps every drawing after it waiting, in the files after this
 *  one too: once the row is over it is waited for, and that row starts no other. */
let over = false, running: Promise<unknown> = Promise.resolve();
const acted = (run: () => Promise<void>): Promise<void> => {
  if (over) throw new Error("this row is over");
  const done = act(run);
  running = Promise.resolve(done).catch(() => undefined);
  return done;
};
/** A turn: the question, two steps and the answer, six events. */
const turn = (t: number): CoreEvent[] => [
  { type: "user_message", seq: t * 6, ts: 1_000 + t, text: `question ${t}.` },
  { type: "tool_call", seq: t * 6 + 1, ts: 1_000 + t, callId: `a${t}`, name: "Read", input: { file_path: `/x/${t}.txt` } }, { type: "tool_result", seq: t * 6 + 2, ts: 1_000 + t, callId: `a${t}`, output: "ok" },
  { type: "tool_call", seq: t * 6 + 3, ts: 1_000 + t, callId: `b${t}`, name: "Read", input: { file_path: `/y/${t}.txt` } }, { type: "tool_result", seq: t * 6 + 4, ts: 1_000 + t, callId: `b${t}`, output: "ok" },
  { type: "assistant_message", seq: t * 6 + 5, ts: 1_000 + t, text: `answer ${t}.` },
] as unknown as CoreEvent[];
const log = (turns: number) => Array.from({ length: turns }, (_, t) => turn(t)).flat();
/** Turns of many steps, which stand in one line: as many events as a long session has, and little to draw. */
const longLog = (turns: number, steps: number) => Array.from({ length: turns }, (_, t) => {
  const seq = t * (steps * 2 + 2), ts = 1_000 + t;
  return [
    { type: "user_message", seq, ts, text: `question ${t}.` },
    ...Array.from({ length: steps }, (_, i) => [
      { type: "tool_call", seq: seq + 1 + i * 2, ts, callId: `${t}-${i}`, name: "Read", input: { file_path: `/x/${t}-${i}.txt` } }, { type: "tool_result", seq: seq + 2 + i * 2, ts, callId: `${t}-${i}`, output: "ok" },
    ]).flat(),
    { type: "assistant_message", seq: seq + steps * 2 + 1, ts, text: `answer ${t}.` },
  ];
}).flat() as unknown as CoreEvent[];

/** A row's height goes by its name, so it is the same from the first drawing on (an answer's words come a moment after its row). */
const heightOf = (el: Element): number => el.classList.contains("cl-conv__unit") ? 40 + (Number(/\d+/.exec((el as HTMLElement).dataset.key ?? "")?.[0] ?? 0) % 5) * 30 : LINE;
const own = { rect: HTMLElement.prototype.getBoundingClientRect, into: HTMLElement.prototype.scrollIntoView };
const SIZES = ["clientHeight", "scrollHeight", "scrollTop"] as const;
/** What the page's own elements say of their size, put back after each row: a deleted one is gone for the files that run after this one. */
const sizes = SIZES.map((name) => [name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)] as const);
const viewportOf = () => document.querySelector<HTMLElement>(".cl-conv__viewport")!;
const parts = () => [...viewportOf().querySelectorAll(".cl-conv__column > *")];
const whole = () => parts().reduce((sum, el) => sum + heightOf(el), 0);
let scrolled = 0;
/** Where the view's own upper edge stands in the window. */
let edge = 0;
beforeEach(() => {
  over = false;
  scrolled = 0;
  edge = 0;
  const isView = (el: HTMLElement) => el.classList.contains("cl-conv__viewport");
  const set = (name: string, get: (this: HTMLElement) => number, put?: (this: HTMLElement, v: number) => void) => Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get, ...(put ? { set: put } : {}) });
  set("clientHeight", function () { return isView(this) ? SIGHT : 0; });
  set("scrollHeight", function () { return isView(this) ? whole() : 0; });
  set("scrollTop", function () { return isView(this) ? Math.min(scrolled, Math.max(0, whole() - SIGHT)) : 0; }, function (v) { if (isView(this)) scrolled = Math.max(0, Math.min(v, whole() - SIGHT)); });
  HTMLElement.prototype.getBoundingClientRect = function () {
    const at = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 600, width: 600, x: 0, y: top, toJSON() {} }) as DOMRect;
    if (isView(this)) return at(edge, SIGHT);
    let top = edge - viewportOf().scrollTop;
    for (const el of parts()) { if (el === this) return at(top, heightOf(el)); top += heightOf(el); }
    return at(0, 0);
  };
  HTMLElement.prototype.scrollIntoView = function () { viewportOf().scrollTop += this.getBoundingClientRect().top; };
});
afterEach(async () => {
  over = true;
  await running;
  await new Promise((done) => setTimeout(done, 0));
  cleanup();
  HTMLElement.prototype.getBoundingClientRect = own.rect; HTMLElement.prototype.scrollIntoView = own.into;
  for (const [name, was] of sizes) {
    if (was !== undefined) Object.defineProperty(HTMLElement.prototype, name, was);
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name];
  }
});

const rowOf = (words: string) => parts().find((el) => el.classList.contains("cl-conv__unit") && el.textContent!.includes(words));
const placeOf = (words: string) => (rowOf(words) as HTMLElement).getBoundingClientRect().top;
const beat = () => acted(async () => { await new Promise((done) => setTimeout(done, 20)); });
const scrollTo = async (top: number) => { await acted(async () => { viewportOf().scrollTop = top; fireEvent.scroll(viewportOf()); }); };

/** The part over a session of `turns` turns, served as the engine serves it; pages before the first wait until `come` lets them in. */
async function open(turns: number, props: Record<string, unknown> = {}, o: { all?: CoreEvent[]; transcript?: string; /** Another session's own events. */ others?: Record<string, CoreEvent[]> } = {}) {
  const all = o.all ?? log(turns), asked: (number | undefined)[] = [], waiting: ((fail?: boolean) => void)[] = [];
  let hold = false;
  let push: (e: CoreEvent) => void = () => undefined;
  const page = (before: number | undefined, limit: number, id = "") => { const its = o.others?.[id] ?? all, until = before === undefined ? its : its.filter((e) => (e.seq as number) < before); return { events: until.slice(-limit) as Record<string, unknown>[], hasMore: until.length > limit }; };
  const api = fakeApi({ sessions: {
    list: async () => [], watch: () => () => undefined, get: async (id: string) => ({ id, kind: "coding", ...(o.transcript === undefined ? {} : { transcript: o.transcript }) }) as never,
    history: (id: string, p: { before?: number; limit: number }) => {
      asked.push(p.before);
      if (p.before === undefined || !hold) return Promise.resolve(page(p.before, p.limit, id));
      return new Promise((done, fail) => { waiting.push((bad) => (bad === true ? fail(new Error("away")) : done(page(p.before, p.limit, id)))); });
    },
    follow: (_id: string, l: (e: CoreEvent) => void) => { push = l; return () => undefined; },
  } } as never);
  const core = fakeCore({} as never), runtime = runtimeWith({ api: () => api, core: () => core, entries: [] } as never);
  const draw = (more: Record<string, unknown> = {}) => <TestLayer runtime={runtime}>
    <ConversationEntry props={{ bot: { id: "moss", name: "MOSS" }, session: "agent_1", now: 2_000, ...props, ...more } as never} /></TestLayer>;
  const r = render(draw());
  await beat(); await beat();
  return { r, asked, hold: () => { hold = true; }, come: async (fail?: boolean) => { await acted(async () => { waiting.shift()!(fail); }); await beat(); }, waits: () => waiting.length, next: () => waiting.shift()!(),
    push: async (e: CoreEvent) => { await acted(async () => push(e)); await beat(); }, again: async (more: Record<string, unknown>) => { r.rerender(draw(more)); await beat(); await beat(); } };
}

test("a session opens at its end, and nothing more is read while the reader is there", async () => {
  const s = await open(300);
  expect(s.asked).toEqual([undefined]);
  expect(viewportOf().scrollTop).toBe(whole() - SIGHT);
  expect(rowOf("question 0.")).toBeUndefined();
});

test("leaving a scrolled transcript opens the next session at its own end", async () => {
  const s = await open(24);
  await scrollTo(300);
  await s.again({ session: "agent_2" });
  expect(viewportOf().scrollTop).toBe(whole() - SIGHT);
});

test("near the top the page before comes by itself, and what is being read stays at the very point", async () => {
  const s = await open(300);
  s.hold();
  await scrollTo(1_000);
  expect(s.waits()).toBe(0);
  await scrollTo(400);
  expect(s.waits()).toBe(1);
  // The reader goes on while it comes: the place that stays is the one they are at when it is drawn.
  await scrollTo(310);
  expect(s.waits()).toBe(1);
  const seen = parts().filter((el) => { const b = (el as HTMLElement).getBoundingClientRect(); return el.classList.contains("cl-conv__unit") && b.bottom > 0 && b.top < SIGHT; }) as HTMLElement[];
  const before = seen.map((el) => el.getBoundingClientRect().top), rows = parts().length;
  expect(seen.length).toBeGreaterThan(3);
  await s.come();
  expect(parts().length).toBeGreaterThan(rows);
  expect(seen.filter((el) => el.isConnected).map((el) => el.getBoundingClientRect().top)).toEqual(before.filter((_, i) => seen[i]!.isConnected));
  expect(seen.at(-1)!.isConnected).toBe(true);
});

// One row for each moment between the page's answer and its drawing, in turns of the microtask queue; a transcript of a page and a little more, so each is quick.
for (const steps of [0, 1, 2, 3, 4]) {
  test(`a page that has come and isn't drawn yet isn't asked for again, however the reader scrolls meanwhile (${steps} turns on)`, async () => {
    const s = await open(130);
    s.hold();
    await scrollTo(400);
    expect(s.waits()).toBe(1);
    await acted(async () => {
      s.next();
      for (let i = 0; i < steps; i++) await undefined;
      fireEvent.scroll(viewportOf());
      fireEvent.scroll(viewportOf());
    });
    await beat();
    const questions = parts().map((el) => /question (\d+)\./.exec(el.textContent ?? "")?.[1]).filter((n) => n !== undefined);
    expect([s.asked.length, s.waits(), new Set(questions).size === questions.length]).toEqual([2, 0, true]);
    // The next one is, once the reader is near the top again.
    await scrollTo(0);
    expect(s.waits()).toBe(1);
  });
}

test("what is read stays at its point of the view, also when the view itself moves in the window as the page comes in", async () => {
  const s = await open(300);
  s.hold();
  await scrollTo(400);
  const row = parts().find((el) => el.classList.contains("cl-conv__unit") && (el as HTMLElement).getBoundingClientRect().top > 0 && (el as HTMLElement).getBoundingClientRect().top < SIGHT) as HTMLElement;
  const before = row.getBoundingClientRect().top;
  // The view stands 700 px higher once its new rows are in: what is around it moved.
  const was = HTMLElement.prototype.getBoundingClientRect, rows = parts().length;
  HTMLElement.prototype.getBoundingClientRect = function () { edge = parts().length > rows ? -700 : 0; return was.call(this); };
  await s.come();
  HTMLElement.prototype.getBoundingClientRect = was;
  expect(edge).toBe(-700);
  expect(row.getBoundingClientRect().top - edge).toBe(before);
});

test("scrolled up again and again, the reader comes to the first message, each event once and in its order", async () => {
  await open(300);
  for (let i = 0; i < 60 && rowOf("question 0.") === undefined; i++) await scrollTo(0);
  const questions = parts().map((el) => /question (\d+)\./.exec(el.textContent ?? "")?.[1]).filter((n) => n !== undefined).map(Number);
  expect(questions).toEqual(Array.from({ length: 300 }, (_, i) => i));
  expect(document.querySelector(".cl-conv__earlier")).toBeNull();
});

test("a first page that doesn't fill the view is read on at once", async () => {
  const s = await open(300);
  s.r.unmount();
  // Only steps in the newest page: one row.
  const many = [...turn(0), ...Array.from({ length: 700 }, (_, i) => ({ type: "tool_result", seq: 6 + i, ts: 2_000, callId: `x${i}`, output: "" }))] as CoreEvent[];
  const asked: unknown[] = [];
  const api = fakeApi({ sessions: { list: async () => [], watch: () => () => undefined, get: async (id: string) => ({ id, kind: "coding" }) as never, follow: () => () => undefined,
    history: async (_: string, p: { before?: number; limit: number }) => { asked.push(p.before); const u = many.filter((e) => p.before === undefined || (e.seq as number) < p.before); return { events: u.slice(-p.limit), hasMore: u.length > p.limit }; } } } as never);
  render(<TestLayer runtime={runtimeWith({ api: () => api, core: () => fakeCore({} as never), entries: [] } as never)}><ConversationEntry props={{ bot: { id: "moss", name: "MOSS" }, session: "agent_1", now: 2_000 } as never} /></TestLayer>);
  await beat(); await beat();
  expect(rowOf("question 0.")).toBeDefined();
  expect(asked.length).toBeGreaterThan(1);
});

test("a page that can't be read says so, isn't asked for by itself again, and the button reads it", async () => {
  const s = await open(300);
  s.hold();
  await scrollTo(400);
  const place = placeOf("question 220.");
  await s.come(true);
  expect(document.querySelector("[role=alert]")?.textContent).toBe(S.earlierFailed);
  expect(placeOf("question 220.")).toBe(place);
  await scrollTo(300); await scrollTo(100);
  expect(s.waits()).toBe(0);
  const button = document.querySelector<HTMLButtonElement>(".cl-conv__earlier")!;
  expect(button.textContent).toBe(S.showEarlier);
  await acted(async () => { button.click(); });
  await s.come();
  expect(document.querySelector("[role=alert]")).toBeNull();
  expect(rowOf("question 190.")).toBeDefined();
});

test("a reply leaves the reader at the earlier message, sending takes them to the end, and they can return", async () => {
  const s = await open(300, { at: { seq: 20 * 6, ask: 1 } });
  expect(placeOf("question 20.")).toBe(0);
  await s.push({ type: "assistant_message", seq: 1_800, ts: 3_000, text: "one more" } as unknown as CoreEvent);
  expect(placeOf("question 20.")).toBe(0);
  await s.push({ type: "user_message", seq: 1_801, ts: 3_100, text: "mine" } as unknown as CoreEvent);
  expect(viewportOf().scrollTop).toBe(whole() - SIGHT);
  expect(placeOf("mine")).toBeLessThan(SIGHT);
  await s.again({ at: { seq: 20 * 6, ask: 2 } });
  expect(placeOf("question 20.")).toBe(0);
});

test("in the short view, a message folded into its turn's line is gone to as well: the line opens", async () => {
  const all = log(300).map((e) => (e as { seq: number }).seq === 20 * 6 + 2 ? { type: "assistant_message", seq: 20 * 6 + 2, ts: 1_020, text: "on the way 20." } as unknown as CoreEvent : e);
  await open(300, { at: { seq: 20 * 6 + 2, ask: 1 } }, { all, transcript: "short" });
  expect(rowOf("on the way 20.")).toBeDefined();
  expect(placeOf("on the way 20.")).toBe(0);
});

test("a found message stays at its place while the rows take their real heights, until the reader moves", async () => {
  const had = globalThis.ResizeObserver, grown: (() => void)[] = [];
  globalThis.ResizeObserver = class { constructor(private cb: () => void) {} observe(el: Element) { if (el.classList.contains("cl-conv__column")) grown.push(this.cb); } unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  const settle = () => acted(async () => { grown.forEach((cb) => cb()); });
  try {
    await open(300, { at: { seq: 250 * 6, ask: 1 } });
    expect(placeOf("question 250.")).toBe(0);
    // The view is no higher than its window for a moment, and its place falls to the top; then the rows have their heights.
    scrolled = 0;
    await settle();
    expect(placeOf("question 250.")).toBe(0);
    await acted(async () => { fireEvent.wheel(viewportOf()); });
    const there = viewportOf().scrollTop + 600;
    await scrollTo(there);
    await settle();
    expect(viewportOf().scrollTop).toBe(there);
  } finally { globalThis.ResizeObserver = had; }
});

test("found in another agent's message: it is gone to and stands open, whole", async () => {
  const all = [...log(300), { type: "agent_message", seq: 1_800, ts: 3_000, agent: "agent_2", text: "The empty cart is still open." }, ...turn(301)] as unknown as CoreEvent[];
  await open(302, { at: { seq: 1_800, ask: 1 } }, { all });
  expect(document.querySelector(".cl-conv-report .cl-conv-folded")?.hasAttribute("data-open")).toBe(true);
  expect(document.querySelector(".cl-conv-report .cl-conv-folded__body")?.textContent).toContain("still open");
  expect(viewportOf().scrollTop).toBeLessThan(whole());
  await acted(async () => { document.querySelector<HTMLButtonElement>(".cl-conv-folded__toggle")!.click(); });
  expect(document.querySelector(".cl-conv-report .cl-conv-folded")?.hasAttribute("data-open")).toBe(false);
});

test("the arrow to another version of a message shows that version's message, though both have one of the same number", async () => {
  const at = 20 * 6, said = (words: string, t: number, seq: number) => [{ type: "user_message", seq, ts: 1_000 + t, text: words }, { type: "assistant_message", seq: seq + 1, ts: 1_000 + t, text: `to ${words}` }] as unknown as CoreEvent[];
  // The version before went on for a while; the one written anew has its message alone.
  const first = [...log(20), ...said("as it was", 20, at), ...Array.from({ length: 12 }, (_, i) => said(`and on ${i}`, 21 + i, at + 2 + i * 2)).flat()];
  const s = await open(0, { session: "agent_2" }, { all: [...log(20), ...said("written anew", 20, at)], others: { agent_1: first } });
  expect(rowOf("written anew")).toBeDefined();
  await s.again({ session: "agent_1", at: { seq: at, ask: 1, later: true } });
  await beat();
  expect(rowOf("as it was")).toBeDefined();
  expect(placeOf("as it was")).toBe(0);
});

test("opened at a message that isn't there, the session stands at its end", async () => {
  await open(300, { at: { seq: 99_999, ask: 1 } });
  expect(viewportOf().scrollTop).toBe(whole() - SIGHT);
});

/** The reader's place as it is kept for the next window. */
const keptPlace = () => { const k = Object.keys({ ...sessionStorage }).find((k) => k.startsWith("moss.kept:") && k.includes(":place:")); return k === undefined ? undefined : sessionStorage.getItem(k) ?? undefined; };
/** Until another place than `was` is kept, or (`at` false) none is any more, as at the end: told a moment after they stand still, however long that takes here. */
const kept = async (at: boolean, was?: string) => {
  const has = () => (at ? keptPlace() !== undefined && keptPlace() !== was : keptPlace() === undefined);
  for (let i = 0; i < 200 && !has(); i++) await beat();
  expect(has()).toBe(true);
};

test("a window that loads anew has the reader where they were, far back too; one who was at the end stands at the end", async () => {
  const all = longLog(90, 9);
  // The page goes and another takes its place, as when a plugin is installed: nothing unmounts, and what was kept is there for the new one.
  const anew = async () => { const kept = Object.entries({ ...sessionStorage }); cleanup(); for (const [k, v] of kept) sessionStorage.setItem(k, v as string); scrolled = 0; await open(0, {}, { all }); };
  await open(0, {}, { all });
  const first = parts().length;
  for (let i = 0; i < 3; i++) await scrollTo(0);
  expect(parts().length).toBeGreaterThan(first * 2);
  // Where they stood on the way is kept too, when that took long enough: only the place after it is the one they are at.
  for (let i = 0; i < 10; i++) await beat();
  const was = keptPlace();
  await scrollTo(700);
  const at = parts().find((el) => /question \d+\./.test(el.textContent ?? "") && (el as HTMLElement).getBoundingClientRect().bottom > 0)!;
  const words = /question \d+\./.exec(at.textContent!)![0], top = placeOf(words);
  await kept(true, was);
  await anew();
  // (However long the new one takes to draw on a busy computer; where it stands then is what counts.)
  for (let i = 0; i < 200 && rowOf(words) === undefined; i++) await beat();
  await beat();
  expect([words, rowOf(words) !== undefined && placeOf(words)]).toEqual([words, top]);
  await scrollTo(whole());
  await kept(false);
  await anew();
  expect(viewportOf().scrollTop).toBe(whole() - SIGHT);
});

test("back at the end after reading far back, only the newest part is kept, from a question on", async () => {
  // As much is kept as a session has events, however little of it is drawn: a few turns of forty steps each.
  const all = longLog(60, 40);
  expect(all.length).toBeGreaterThan(KEPT_AT_END * 2);
  const s = await open(0, { at: { seq: 0, ask: 1 } }, { all });
  expect(rowOf("question 0.")).toBeDefined();
  const read = parts().length;
  await scrollTo(whole());
  await beat();
  expect(parts().length).toBeLessThan(read / 2);
  // The kept events begin within turn 35, which is kept from its question on.
  expect(Math.floor((all.length - KEPT_AT_END) / 82)).toBe(35);
  expect(parts().find((el) => el.classList.contains("cl-conv__unit"))!.textContent).toContain("question 35.");
  expect(viewportOf().scrollTop).toBe(whole() - SIGHT);
  expect(rowOf("answer 59.")).toBeDefined();
  // And it can be read back over again.
  const asked = s.asked.length;
  await scrollTo(200);
  expect(s.asked.length).toBeGreaterThan(asked);
});

test("reading back: the pages follow each other to the number asked for; one that starts no earlier ends it", async () => {
  const all = log(400) as unknown as Record<string, unknown>[];
  const read = async (p: { before: number; limit: number }) => { const u = all.filter((e) => (e.seq as number) < p.before); return { events: u.slice(-p.limit), hasMore: u.length > p.limit }; };
  const far = await readBack(read, 2_000, 700);
  expect(far.events.map((e) => e.seq)).toEqual(all.slice(far.events[0]!.seq as number, 2_000).map((e) => e.seq));
  expect(far.events[0]!.seq as number).toBeLessThanOrEqual(700);
  let calls = 0;
  await readBack(async () => { calls += 1; return { events: [{ type: "tool_result", seq: 50 }], hasMore: true }; }, 50);
  expect(calls).toBe(1);
  expect(firstOf([{}, { seq: 4 }])).toBe(4);
  expect([reaches(turn(3), 18), reaches(turn(3), 17), reaches([], 0), reaches([{ seq: 2 ** 50 + 1 }], 3)]).toEqual([true, false, false, false]);
  expect(keptAtEnd(turn(1))).toBeUndefined();
});
