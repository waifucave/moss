// Which frames of a tab the person's view of it gets (`src/main/browser/view-frames.ts`): its page takes a moment to load, and a still tab paints once.
// And how large the view draws them (`view-scale.ts`): as its window's text size says.
import { expect, test } from "bun:test";
import { atScale, pageSize } from "../src/main/browser/view-scale";
import { ViewFrames } from "../src/main/browser/view-frames";

test("a tab shown before the view's page has loaded begins once it has, with a whole frame; nothing goes to it before", () => {
  let begun = 0;
  const f = new ViewFrames(() => { begun++; });
  f.shown();
  expect([begun, ...Array.from({ length: 6 }, () => f.next())]).toEqual([0, ...Array.from({ length: 6 }, () => undefined)]);
  f.loaded(true);
  expect([begun, f.next(), f.next()]).toEqual([1, { seq: 1, whole: true }, { seq: 2, whole: false }]);
  // Another tab, or this one again, its page there already: at once.
  f.shown();
  expect([begun, f.next()]).toEqual([2, { seq: 3, whole: true }]);
});

test("a page that loads with no tab shown waits for one", () => {
  let begun = 0;
  const f = new ViewFrames(() => { begun++; });
  f.loaded(false);
  expect(begun).toBe(0);
  f.shown();
  expect([begun, f.next()]).toEqual([1, { seq: 1, whole: true }]);
});

test("a page that has fallen behind is left out, and gets a whole frame once it has drawn", () => {
  const f = new ViewFrames(() => {});
  f.loaded(true);
  expect(Array.from({ length: 5 }, () => f.next()?.seq)).toEqual([1, 2, 3, 4, undefined]);
  f.drew(1);
  expect(f.next()).toEqual({ seq: 5, whole: true });
});

test("a view draws its page at the last text size it was told, also one told before the page was there; at the same size nothing is set", () => {
  let zoom = 1;
  const set: number[] = [], on: (() => void)[] = [];
  const page = { on: (_e: string, f: () => void) => { on.push(f); }, isDestroyed: () => false, getZoomFactor: () => zoom, setZoomFactor: (z: number) => { zoom = z; set.push(z); } };
  const scaled = atScale(page as never);
  scaled();
  expect(set).toEqual([]);
  scaled(1.125);
  // (A page that has just been opened starts at 1 again.)
  zoom = 1;
  on.forEach((f) => f());
  scaled(1.125);
  scaled(0.9);
  scaled(undefined);
  expect(set).toEqual([1.125, 1.125, 0.9, 1]);
});

test("a view's place in points is so many of its page's own pixels", () => {
  expect(pageSize({ width: 450, height: 337.5 }, 1.125)).toEqual({ width: 400, height: 300 });
  expect(pageSize({ width: 450, height: 337.5 })).toEqual({ width: 450, height: 338 });
});
