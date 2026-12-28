import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { selections } from "./code-send";

test("both phones use the send motion chosen in the conversation plugin", () => {
  for (const [file, text] of selections) expect(readFileSync(file, "utf8")).toBe(text);
});
