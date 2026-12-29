import { expect, test } from "bun:test";
import { PassThrough } from "node:stream";
import { askLine, askYes } from "../src/ask";

const typed = (text: string, end = false) => {
  const input = new PassThrough(), output = new PassThrough();
  if (end) input.end(text); else input.write(text);
  return { input, output };
};
const soon = <T>(p: Promise<T>): Promise<T | "still asking"> => Promise.race([p, Bun.sleep(2_000).then(() => "still asking" as const)]);

test("the line typed is the answer", async () => {
  expect(await soon(askLine("Which? ", typed("日本 語's\n")))).toBe("日本 語's");
});

test("input that ends with no line is no answer, and the question is over", async () => {
  expect(await soon(askLine("Which? ", typed("", true)))).toBeUndefined();
});

test("y and yes are yes; anything else, and no answer, is no", async () => {
  for (const [text, yes] of [["y\n", true], ["YES\n", true], [" yes \n", true], ["\n", false], ["yep\n", false], ["n\n", false]] as const) expect(await soon(askYes("Sure? ", typed(text)))).toBe(yes);
  expect(await soon(askYes("Sure? ", typed("", true)))).toBe(false);
});
