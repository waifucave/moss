// A long name is cut in the middle so its ending stays readable: the start fades, the file's ending is kept.
import { describe, expect, test } from "bun:test";
import { APART_START, cutFor, ENDING_START, nameEnding } from "../client/name-cut";

describe("where a name is cut", () => {
  const ways = [{ at: 4, least: APART_START }, { at: 20, least: ENDING_START }];
  test("the first way whose kept part fits with enough of the start before it; none: the name fades at its end alone", () => {
    const kept = (widths: Record<number, number>) => (at: number) => widths[at]!;
    expect(cutFor(100, ways, kept({ 4: 70, 20: 30 }))).toBe(ways[0]);
    expect(cutFor(99, ways, kept({ 4: 70, 20: 30 }))).toBe(ways[1]);
    expect(cutFor(100, ways, kept({ 4: 180, 20: 89 }))).toBeUndefined();
    expect(cutFor(100, [], () => 0)).toBeUndefined();
    // Nothing measured yet.
    expect(cutFor(0, ways, () => 0)).toBe(ways[0]);
  });
});

describe("a long name keeps its ending", () => {
  test("a long name keeps its whole extension; only the start before it may fade", () => {
    expect(nameEnding("Quarterly budget forecast 2026.xlsx")).toEqual({ stem: "Quarterly budget forecast 2026", tail: ".xlsx" });
    expect(nameEnding("Spring campaign poster.design")).toEqual({ stem: "Spring campaign poster", tail: ".design" });
  });

  test("the two parts always make the whole name", () => {
    for (const name of ["Budget.xlsx", "Board deck (v3).pptx", "a b c d e f g.key", "photo 0042.HEIC", "notes .md", "x-.pdf"]) {
      const r = nameEnding(name);
      if (r !== undefined) expect(r.stem + r.tail).toBe(name);
    }
  });

  test("a short name keeps its extension; one too short to fade is drawn whole", () => {
    expect(nameEnding("Budget.xlsx")).toEqual({ stem: "Budget", tail: ".xlsx" });
    expect(nameEnding("a.md")).toBeUndefined();
  });

  test("a name with no file ending fades at its end as before", () => {
    expect(nameEnding("GitHub · Where software is built")).toBeUndefined();
    expect(nameEnding("~/Projects/moss")).toBeUndefined();
    expect(nameEnding("Terminal 2")).toBeUndefined();
    // A version number or a dotted host is not an extension.
    expect(nameEnding("Release notes 1.22")).toBeUndefined();
    expect(nameEnding(".gitignore")).toBeUndefined();
  });
});
