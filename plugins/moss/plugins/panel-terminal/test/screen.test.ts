// What a terminal's output looks like once its escape sequences are read.
import { expect, test } from "bun:test";
import { followTerminal, lastLines, waitsForPerson } from "@waifucave/moss-plugin-sdk/terminal-screen";
import { kept, SCREEN_KEPT, screenOf } from "../client/screen";

const E = "\u001b";
const text = (raw: string) => screenOf(raw).map((c) => c.text).join("");

test("colours become the panel's styles, and nothing of a sequence is drawn", () => {
  expect(screenOf(`${E}]0;shop\u0007${E}[1m$${E}[0m bun test\r\n${E}[32m3 pass${E}[39m\r\n${E}[31m1 fail${E}[0m ${E}[90m[12ms]${E}[0m`)).toEqual([
    { text: "$", style: "bold" }, { text: " bun test\n" }, { text: "3 pass", style: "success" }, { text: "\n" }, { text: "1 fail", style: "error" }, { text: " " }, { text: "[12ms]", style: "dim" },
  ]);
  // A program's own mark in magenta reads apart from its words.
  expect(screenOf(`${E}[35mnotice${E}[0m Sign in`)).toEqual([{ text: "notice", style: "magenta" }, { text: " Sign in" }]);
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

test("lines a program goes back up to are written over: a choice moved with the arrow keys shows once", () => {
  const drawn = (yes: boolean) => `Trust it?\r\n${yes ? "  No" : "> No"}\r\n${yes ? "> Yes" : "  Yes"}\r\n`;
  expect(text(`$ go\r\n${drawn(false)}${E}[3A${E}[0J${drawn(true)}`)).toBe("$ go\nTrust it?\n  No\n> Yes\n");
  expect(text(`${drawn(false)}${E}[2K${E}[1A${E}[2K${E}[1A${E}[2K${E}[1A${E}[2K${E}[G${drawn(true)}`)).toBe("Trust it?\n  No\n> Yes\n");
  expect(text(`one\r\ntwo\r\nthree${E}[1Fzwei${E}[1Eand`)).toBe("one\nzwei\nandee");
  expect(text(`one${E}[9Atop`)).toBe("onetop");
});

test("the last lines of it, with their colours; the empty room below isn't counted", () => {
  const last = (raw: string, n: number) => lastLines(screenOf(raw), n);
  expect(last(`a\r\nb\r\n${E}[31mc${E}[0m d\r\n\r\n`, 2)).toEqual([{ text: "b\n" }, { text: "c", style: "error" }, { text: " d" }]);
  expect(last("a\r\nb", 5)).toEqual([{ text: "a\nb" }]);
  expect([last("", 3), last("\r\n  \r\n", 3)]).toEqual([[], []]);
});

test("a program waits for the person where its words end in the middle of a line, or where it draws a choice with the cursor hidden", () => {
  expect(["Password: ", "Go on? [y/N] ", `${E}[?25l> No\r\n  Yes\r\n`].map(waitsForPerson)).toEqual([true, true, true]);
  expect(["", "building\r\n", `${E}[?25l> No\r\n${E}[?25hdone\r\n`].map(waitsForPerson)).toEqual([false, false, false]);
});

test("a terminal that is followed is told once and whole, whatever comes while it is asked for", async () => {
  let hear!: (data: string) => void, answer!: (was: { data: string }) => void, stopped = 0;
  const term = { onData: (_id: string, fn: (data: string) => void) => { hear = fn; return () => { stopped++; }; }, join: () => new Promise<{ data: string }>((r) => { answer = r; }) };
  const told: string[] = [];
  const stop = followTerminal(term, "s", "t", (raw) => told.push(raw));
  hear("b");
  answer({ data: "ab" });
  await Promise.resolve();
  hear("c");
  stop();
  hear("d");
  expect([told, stopped]).toEqual([["ab", "abc"], 1]);
});
