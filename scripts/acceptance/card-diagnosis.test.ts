import { expect, test } from "bun:test";
import { cardLogLines, laterPictures, sealedFrameLine } from "./card-diagnosis";

test("only the card's own lines, newest kept, the id replaced", () => {
  const log = ["card: a tool card abc arrived", "card: abc first ask in island 12 ms after it arrived (made)", "sealed: abc button:approve visible in island", "sealed: answer accepted for other", "window: abc"].join("\n");
  expect(cardLogLines(log, "abc")).toEqual(["card: a tool card <card> arrived", "card: <card> first ask in island 12 ms after it arrived (made)", "sealed: <card> button:approve visible in island"]);
  // The kept app.log has no id in its card lines: its timing lines count, the other cards' presses and the rest do not.
  const kept = ["card: first ask in the island 12 ms after it arrived (made)", "card: both buttons visible in the island 900 ms after it arrived", "card: something else"].join("\n");
  expect(cardLogLines(kept, "abc")).toEqual(["card: first ask in the island 12 ms after it arrived (made)", "card: both buttons visible in the island 900 ms after it arrived"]);
  expect(cardLogLines(log, "abc", 1)).toEqual(["sealed: <card> button:approve visible in island"]);
});
test("a sealed document is named by its element, never its token", () => {
  expect(sealedFrameLine("moss-sealed://card/abc/field%3Acode?token=SECRET", "abc", 7)).toBe("field:code (7 chars)");
  expect(sealedFrameLine("not a url", "abc", 0)).toBe("? (0 chars)");
});
test("later pictures read as a phrase", () => {
  expect(laterPictures([{ afterMs: 2000, colours: 1 }, { afterMs: 6100, colours: 5 }])).toBe("2 s later 1 colour(s), 6 s later 5 colour(s)");
  expect(laterPictures([])).toBe("no later picture");
});
