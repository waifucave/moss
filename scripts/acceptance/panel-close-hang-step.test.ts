import { expect, test } from "bun:test";
import { EDITOR_STEPS } from "./editor-step";
import { ANSWER_BOUND_MS, CLOSE_DELAYS_MS, PANEL_CLOSE_HANG_STEP, ROUNDS } from "./panel-close-hang-step";

test("the hang row runs in the editor unit right after its folder row, where CE9's runs hung", () => {
  expect(EDITOR_STEPS[3]).toBe(PANEL_CLOSE_HANG_STEP);
});

test("the closes come from at once to 3 s after the look's last change, as row 209's close follows its look change at once", () => {
  expect(CLOSE_DELAYS_MS[0]).toBe(0);
  expect(CLOSE_DELAYS_MS.at(-1)).toBe(3_000);
  expect([...CLOSE_DELAYS_MS]).toEqual([...CLOSE_DELAYS_MS].sort((x, y) => x - y));
});

test("a window answers within a bound a person would still call responsive", () => {
  expect(ANSWER_BOUND_MS).toBeLessThanOrEqual(5_000);
});

test("the hung order comes first (ten closes at once after a look change), then each split alone, then spread delays", () => {
  expect(ROUNDS.slice(0, 10).every((r) => r.kind === "look-then-close" && r.delay === 0)).toBe(true);
  expect(ROUNDS.slice(10, 15).every((r) => r.kind === "look-only")).toBe(true);
  expect(ROUNDS.slice(15, 20).every((r) => r.kind === "close-only")).toBe(true);
  expect(ROUNDS.slice(20).map((r) => r.delay)).toEqual([...CLOSE_DELAYS_MS].slice(1));
});
