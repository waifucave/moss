// Which frames of a tab the person's view of it gets (`src/main/browser/view-frames.ts`): its page takes a moment to load, and a still tab paints once.
import { expect, test } from "bun:test";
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
