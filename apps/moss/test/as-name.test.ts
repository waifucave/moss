import { expect, test } from "bun:test";
import { asName } from "../src/shared/view";

test("a name with a quote in it, or one that looks like a sentence's end, still reads as one quoted name", () => {
  expect(asName('say "hi"')).toBe('"say \\"hi\\""');
  expect(asName('x" was removed. "y')).toBe('"x\\" was removed. \\"y"');
  expect(asName("a\\")).toBe('"a\\\\"');
  expect(asName("line one\nline two\u0007")).toBe('"line one line two "');
  expect(asName("plain")).toBe('"plain"');
  const long = asName(`/${"a".repeat(80)}/site`);
  expect(long).toContain("…");
  expect(long.endsWith('/site"')).toBe(true);
});
