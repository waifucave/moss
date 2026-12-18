// The canvas-app unit's PASS detail says how a never-shown window's pictures were taken (cdp.ts nudges a capture the window leaves waiting).
import { expect, test } from "bun:test";
import { captureNote } from "./canvas-app-step";

test("the detail names the never-shown window, the captures made in the row and how many needed a nudge", () => {
  const note = captureNote({ nudgeCaptures: true, captures: 5, nudged: 3 }, 2, 1);
  expect(note).toContain("never shown");
  expect(note).toContain("3 window capture(s)");
  expect(note).toContain("2 of them nudged");
  expect(note).toContain("none skipped");
});

test("nothing is said where no nudging is on (not Windows) or the row took no capture", () => {
  expect(captureNote({ nudgeCaptures: false, captures: 5, nudged: 0 }, 0, 0)).toBe("");
  expect(captureNote({ nudgeCaptures: true, captures: 4, nudged: 1 }, 4, 1)).toBe("");
  expect(captureNote(undefined, 0, 0)).toBe("");
});
