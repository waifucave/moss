import { expect, test } from "bun:test";
import { holdSplit, holdSplitNote } from "./hold-split";

const T = "2026-12-12T16:22:41.772Z";
const nv = (b: string) => `${T} sealed: [x] button:${b} not visible in moss/island#island`;
const v = (b: string) => `${T} sealed: [x] button:${b} visible in moss/island#island`;
const recovery = (b: string) => `${T} sealed: [x] button:${b} in moss/island#island said nothing visible 700 ms after it loaded: its frame was hidden and shown again so its page reads itself again`;
const hide = `${T} surface: moss/island#island hidden while a card is pending (a plugin's on-screen part)`;

test("reports that come with the app's frame recovery or a hide of the island are the frame's; the others are neither", () => {
  const lines = [
    // The frame hidden and shown again by the app's own recovery: two reports, then the buttons visible again.
    nv("approve"), nv("deny"), recovery("approve"), recovery("deny"), v("approve"), v("deny"),
    // The island surface hidden: one report.
    hide, nv("approve"), v("approve"),
    // A button gone with nothing around it: the pointer's.
    nv("deny"), v("deny"),
  ];
  expect(holdSplit(lines)).toEqual({ withFrame: 3, withNeither: 1, recoveries: 2, hides: 1 });
});

test("the counts add up to the check's own count, and a stretch with no visible report after it still counts", () => {
  const lines = [v("approve"), nv("approve"), nv("deny"), "something else", nv("approve")];
  const s = holdSplit(lines);
  expect(s.withFrame + s.withNeither).toBe(lines.filter((l) => /sealed: .* button:(approve|deny) not visible/.test(l)).length);
  expect(s).toEqual({ withFrame: 0, withNeither: 3, recoveries: 0, hides: 0 });
  // A recovery line is neither a visible nor a not-visible report of its own.
  expect(holdSplit([recovery("approve")])).toEqual({ withFrame: 0, withNeither: 0, recoveries: 1, hides: 0 });
});

test("the note says both counts, the STALLs and the load", () => {
  expect(holdSplitNote({ withFrame: 3, withNeither: 1, recoveries: 2, hides: 1 }, 2, "66.87 on 3 CPUs")).toBe(
    "3 with the island's frame hidden and shown again (2 recovery line(s), 1 hide(s) of the island), 1 with neither; 2 STALL(s) in the hold; load 66.87 on 3 CPUs");
});
