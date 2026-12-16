import { expect, test } from "bun:test";
import { EDITOR_STEPS } from "./editor-step";
import { ANSWER_BOUND_MS, gapFor, PANEL_CLOSE_HANG_STEP } from "./panel-close-hang-step";

test("the hang row runs in the editor unit right after its folder row, where CE9's runs hung", () => {
  expect(EDITOR_STEPS[3]).toBe(PANEL_CLOSE_HANG_STEP);
});

test("the starts are spread from 1 s to 3 s after the close, through the 2.5 s CE9's runs hung at", () => {
  expect([1, 2, 3, 4, 5].map((i) => gapFor(i))).toEqual([1000, 1500, 2000, 2500, 3000]);
  expect(gapFor(1, 1)).toBe(1000);
});

test("a window answers within a bound a person would still call responsive", () => {
  expect(ANSWER_BOUND_MS).toBeLessThanOrEqual(5_000);
});
