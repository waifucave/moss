// What a terminal's output looks like once its escape sequences are read.
import { expect, test } from "bun:test";
import { kept, SCREEN_KEPT, screenOf } from "../client/screen";

const E = "\u001b";
const text = (raw: string) => screenOf(raw).map((c) => c.text).join("");

test("colours become the panel's styles, and nothing of a sequence is drawn", () => {
  expect(screenOf(`${E}]0;shop\u0007${E}[1m$${E}[0m bun test\r\n${E}[32m3 pass${E}[39m\r\n${E}[31m1 fail${E}[0m ${E}[90m[12ms]${E}[0m`)).toEqual([
    { text: "$", style: "bold" }, { text: " bun test\n" }, { text: "3 pass", style: "success" }, { text: "\n" }, { text: "1 fail", style: "error" }, { text: " " }, { text: "[12ms]", style: "dim" },
  ]);
  expect(text(`${E}[38;5;196mred${E}[0m ${E}[48;2;1;2;3mon${E}[0m ${E}[?2004h${E}(Bplain`)).toBe("red on plain");
});

test("a line written over, corrected or erased reads as it ended up; a cleared screen starts empty", () => {
  expect(text("10%\r50%\r100%\r\ndone")).toBe("100%\ndone");
  expect(text("lx\b \bs")).toBe("ls");
  expect(text(`one two${E}[3D${E}[Ktoo`)).toBe("one too");
  expect(text(`before\r\n${E}[H${E}[2Jafter`)).toBe("after");
  expect(text("a\tb")).toBe("a       b");
});

test("the room a prompt filled isn't drawn, but the last line keeps it for the cursor; long output keeps its end", () => {
  expect(text(`% ${E}[7m%${E}[27m      \r\n$ `)).toBe("% %\n$ ");
  const long = kept(`${"x".repeat(100)}\n`, `${"y".repeat(SCREEN_KEPT - 1)}\n`);
  expect([long.length, long[0]]).toEqual([SCREEN_KEPT, "y"]);
});
