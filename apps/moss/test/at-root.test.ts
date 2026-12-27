import { expect, test } from "bun:test";
import { atRoot } from "../src/main/at-root";

test("the software drawing update after the root appears survives DOMContentLoaded", () => {
  const doc = Object.assign(new EventTarget(), { documentElement: null as object | null });
  const marks: unknown[] = [];
  const mark = atRoot(doc, value => marks.push(value));
  mark(false);
  doc.documentElement = {};
  mark(true);
  expect(marks).toEqual([true]);
  doc.dispatchEvent(new Event("DOMContentLoaded"));
  expect(marks).toEqual([true]);
  mark(false);
  expect(marks).toEqual([true, false]);
});

test("the latest material before the root appears is the first one applied", () => {
  const doc = Object.assign(new EventTarget(), { documentElement: null as object | null });
  const marks: unknown[] = [];
  const mark = atRoot(doc, value => marks.push(value));
  mark("none");
  mark("vibrancy");
  expect(marks).toEqual([]);
  doc.documentElement = {};
  doc.dispatchEvent(new Event("DOMContentLoaded"));
  expect(marks).toEqual(["vibrancy"]);
});
