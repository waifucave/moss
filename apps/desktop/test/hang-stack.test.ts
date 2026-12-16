import { expect, test } from "bun:test";
import { HANG_STACK_WORKER } from "../src/main/hang-stack";

test("the watch's worker source is valid JavaScript as an eval worker runs it (no top-level return: that once stopped it starting)", () => {
  expect(() => new Function("require", HANG_STACK_WORKER)).not.toThrow();
  expect(HANG_STACK_WORKER.trimStart().startsWith("(() => {")).toBe(true);
});

test("the worker says each outcome a stall can have: a stack, a pause that didn't land, the loop running again", () => {
  for (const said of ["JavaScript stack", "blocked outside JavaScript", "ran its event loop again", "could not attach"]) expect(HANG_STACK_WORKER).toContain(said);
});
