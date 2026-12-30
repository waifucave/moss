import { expect, test } from "bun:test";
import { toolPreview } from "../src/tool-preview";

test("a model sees how much text was omitted, within the original budget", () => {
  expect(toolPreview("Already done…", 40)).toBe("Already done…");
  for (const text of ["x".repeat(101), "🌿".repeat(600)]) {
    for (const max of [40, 60, 80]) {
      const shown = toolPreview(text, max);
      expect(shown.length).toBeLessThanOrEqual(max);
      expect(shown.isWellFormed()).toBe(true);
      const [, head, count] = /^(.*) \[(\d+) characters omitted\]$/.exec(shown)!;
      expect(head).toBe(text.slice(0, text.length - Number(count)));
    }
  }
});
