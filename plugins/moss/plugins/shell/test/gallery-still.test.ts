import { expect, test } from "bun:test";
import { stillIn } from "../gallery/still.mjs";

test("held still for a picture: what moves by itself is ended or taken off, what goes by a scroll (a cut line's soft end) stays", () => {
  const clock = {}, scroll = {}, done: string[] = [];
  const moves = (name: string, timeline: unknown, endTime: number) => ({ timeline, effect: { getComputedTiming: () => ({ endTime }) }, finish: () => { done.push(`${name} ended`); }, cancel: () => { done.push(`${name} taken off`); } });
  const page = { timeline: clock, getAnimations: () => [moves("a menu opening", clock, 200), moves("a spinner", clock, Infinity), moves("a line's end", scroll, 100)] };
  stillIn(page as never);
  expect(done).toEqual(["a menu opening ended", "a spinner taken off"]);
});
