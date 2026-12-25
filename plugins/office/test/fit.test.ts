// An answer too long to be handed over whole (shared/fit.ts): shortened by whole items, readable, with how many there are and how to go on.
import { describe, expect, test } from "bun:test";
import { fitted, fittedCells, fittedLines, HANDED_MAX } from "../shared/fit";

/** What comes after the line that says what is there. */
const rest = (t: string) => JSON.parse(t.slice(t.indexOf("\n") + 1)) as Record<string, any>;
const line = (t: string) => t.slice(0, t.indexOf("\n"));

describe("an answer over the limit", () => {
  test("up to the limit it is whole: 300,000 characters are, where they once were cut at 100,000", () => {
    const v = { cells: Array.from({ length: 6000 }, (_, i) => `cell ${i} ${"x".repeat(40)}`), last: "end" };
    expect(JSON.parse(fitted(v))).toEqual(v);
  });

  test("past it the longest list keeps its first whole items, wherever it sits, and everything else stays", () => {
    const items = Array.from({ length: 900 }, (_, i) => ({ id: i, name: `item ${i}` }));
    const t = fitted({ name: "Book", sheets: [{ name: "Small", cells: [1] }, { name: "Big", cells: items }], end: true }, "Ask for less.", 8_000);
    const v = rest(t), kept = v.sheets[1].cells as unknown[];
    expect(kept.length).toBeGreaterThan(50);
    expect(kept).toEqual(items.slice(0, kept.length));
    expect([v.name, v.end, v.sheets[0].cells]).toEqual(["Book", true, [1]]);
    expect(line(t)).toBe(`Too long to hand over whole. Here is sheets[1].cells: the first ${kept.length} of 900 items. Ask for less.`);
    expect(JSON.stringify(t).length).toBeLessThan(8_400);
  });

  test("one long text is cut with its length said; plain text by whole lines", () => {
    const t = fitted({ a: 1, text: "y".repeat(5_000) }, "", 1_000);
    expect([rest(t).a, /text: the first [\d,]+ of 5,000 characters/.test(line(t))]).toEqual([1, true]);
    const l = fittedLines(Array.from({ length: 500 }, (_, i) => `line ${i}`).join("\n"), "Find one with search.", 2_000);
    expect(line(l)).toMatch(/^Too long to hand over whole\. Here are the first \d+ of 500 lines\. Find one with search\.$/);
    expect(l.split("\n").at(-1)).toMatch(/^line \d+$/);
  });

  test("cells: a row on a line; cut, it says which rows are there and the range to read on with", () => {
    const values = Array.from({ length: 400 }, (_, i) => [i + 1, `row ${i + 1}`, null]);
    const whole = fittedCells({ range: "A1:C400", sheet: "Data", values });
    expect(JSON.parse(whole)).toEqual({ sheet: "Data", range: "A1:C400", values });
    expect(whole.split("\n")[1]).toBe('[1,"row 1",null],');
    const t = fittedCells({ range: "B3:D402", sheet: "Data", values }, 4_000), v = rest(t), n = v.values.length as number;
    expect(n).toBeGreaterThan(50);
    expect(v).toEqual({ sheet: "Data", range: `B3:D${2 + n}`, values: values.slice(0, n) });
    expect(line(t)).toBe(`Too long to hand over whole. Here are the first ${n} of 400 rows. Read on with range "B${3 + n}:D402".`);
  });

  test("the limit is under the engine's own cut of 1 MiB", () => {
    expect(HANDED_MAX).toBeLessThan(1_048_576 - 40_000);
  });
});
