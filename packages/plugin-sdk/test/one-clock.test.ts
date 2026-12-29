// The marks of sessions at rest on one clock: how many pictures a second a design needs, that all go on together in them, at the places they would have
// had, and that they stand and go on where a window rests.
import { afterAll, afterEach, beforeAll, beforeEach, expect, jest, test } from "bun:test";
import { makeBot } from "../src/ui/shards/shard-bots";
import { keepMoving, PACE_MIN, paceOf } from "../src/ui/shards/one-clock";

class Page extends EventTarget {
  resting = false;
  documentElement = { hasAttribute: (name: string) => name === "data-moss-resting" && this.resting };
  rest(on: boolean): void { this.resting = on; this.dispatchEvent(new Event("moss:visibilitychange")); }
}
const page = new Page();
const here = globalThis as { document?: unknown }, was = here.document;
beforeAll(() => { here.document = page; });
// On a clock of their own: how many pictures come in a second is the timer's, not how busy the machine is.
beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { page.rest(false); jest.useRealTimers(); });
afterAll(() => { if (was === undefined) delete here.document; else here.document = was; });

/** An animation as the browser runs it: by itself until it is held, then where it is put. */
function mark(pieces = 2) {
  const animations = Array.from({ length: pieces }, () => {
    let at = 0, from = performance.now(), runs = true, puts = 0;
    return {
      get currentTime() { return runs ? at + performance.now() - from : at; },
      set currentTime(t: number) { at = t; from = performance.now(); puts++; },
      pause() { at = this.currentTime; runs = false; }, play() { from = performance.now(); runs = true; },
      get runs() { return runs; }, get puts() { return puts; },
    };
  });
  return { animations, host: { getAnimations: () => animations } as unknown as Element };
}

test("the starting design needs twelve a second at any size of a tab's mark; a quick one more, up to the screen's own pace; a mark that works keeps that", () => {
  const own = makeBot("session-5") as unknown as Parameters<typeof paceOf>[0];
  expect([16, 18].map((size) => paceOf(own, "idle", size))).toEqual([PACE_MIN, PACE_MIN]);
  expect(paceOf(own, "asleep", 16)).toBe(PACE_MIN);
  expect(paceOf(own, "idle", 96)).toBeGreaterThan(PACE_MIN);
  expect((["working", "thinking", "done"] as const).map((mood) => paceOf(own, mood, 16))).toEqual([undefined, undefined, undefined]);
  // No design's step is longer than a tenth of a pixel of the screen.
  const paces = Array.from({ length: 200 }, (_, i) => paceOf(makeBot(`s${i}`) as unknown as Parameters<typeof paceOf>[0], "idle", 16));
  expect(paces.every((p) => p === undefined || (p >= PACE_MIN && p <= 30))).toBe(true);
  expect(paces.some((p) => p === undefined)).toBe(true);
});

test("all marks go on together, in as many pictures as the quickest asks for, at the places they would have had", () => {
  const a = mark(), b = mark(3);
  const from = performance.now();
  const stop = [keepMoving(a.host, 12), keepMoving(b.host, 20)];
  jest.advanceTimersByTime(1_000);
  const all = [...a.animations, ...b.animations];
  expect(all.map((x) => x.runs)).toEqual(all.map(() => false));
  const puts = all.map((x) => x.puts);
  expect(new Set(puts).size).toBe(1);
  expect(puts[0]!).toBeGreaterThan(10);
  expect(puts[0]!).toBeLessThanOrEqual(21);
  for (const x of all) expect(Math.abs(x.currentTime - (performance.now() - from))).toBeLessThan(150);
  for (const s of stop) s();
  const after = all[0]!.puts;
  jest.advanceTimersByTime(150);
  expect(all[0]!.puts).toBe(after);
});

test("while the window rests every mark stands where it was, one that works too; back again they go on from there", () => {
  const idle = mark(1), works = mark(1);
  const stop = [keepMoving(idle.host, 20), keepMoving(works.host, undefined)];
  jest.advanceTimersByTime(200);
  expect(works.animations[0]!.runs).toBe(true);
  page.rest(true);
  const stood = [idle, works].map((m) => m.animations[0]!.currentTime);
  // One that comes meanwhile is drawn, and stands.
  const late = mark(1);
  stop.push(keepMoving(late.host, undefined));
  jest.advanceTimersByTime(300);
  expect([idle, works].map((m) => m.animations[0]!.currentTime)).toEqual(stood);
  expect(late.animations[0]!.runs).toBe(false);
  page.rest(false);
  jest.advanceTimersByTime(200);
  const on = [idle, works].map((m) => m.animations[0]!.currentTime);
  for (const [i, t] of on.entries()) { expect(t).toBeGreaterThan(stood[i]! + 90); expect(t).toBeLessThan(stood[i]! + 290); }
  expect(late.animations[0]!.runs).toBe(true);
  for (const s of stop) s();
});
