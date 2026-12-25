// The line a red gallery ends with (gallery/reason.mjs): the reason stands thousands of lines of pictures above the end of the log.
import { expect, test } from "bun:test";
import { PROBLEMS, reasonOf } from "../gallery/reason.mjs";

test("every problem the shooting named, each by its first line, and none of what it said before them", () => {
  const errors = `a note\n${PROBLEMS} 2\ndark/screen/a: a heavy line under the bar shows\npage error: TypeError in screens: x\n    at f (page.js:1)\n    at g (page.js:2)\n`;
  expect(reasonOf(errors)).toBe("dark/screen/a: a heavy line under the bar shows | page error: TypeError in screens: x");
});

test("ended before it could name one: the last it said, or that it said nothing; a very long reason is cut, and says so", () => {
  expect(reasonOf("one\ntwo\nthree\n\n    at file.mjs:3\r\n")).toBe("two | three | at file.mjs:3");
  expect(reasonOf("\n")).toBe("it ended with no word of its own");
  expect(reasonOf(`${PROBLEMS} 1\n${"x".repeat(40)}`, 10)).toBe("xxxxxxxxxx (cut)");
});
