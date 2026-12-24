import { describe, expect, test } from "bun:test";
import { sentences, Spoken, SPOKEN_MAX, spokenAnswer } from "../src/spoken";
import { wordsIn } from "../src/words";

describe("what is said of a coding session's answer", () => {
  test("its sentences; code, a table, an address and a path are named once and short, a picture is left out", () => {
    expect(spokenAnswer([
      "## What I changed", "", "I renamed `load` to **`read`** in [the store](src/store.ts:12) and ran the tests.", "",
      "```ts", "export const read = () => 1;", "```", "",
      "| Suite | Result |", "| :- | -: |", "| core | 12 |", "", "Suite | Result", ":- | -:", "app | 3", "",
      "- All of them pass", "- See https://example.com/run/1 for the log.", "", "![shot](a.png)", "---", "Shall I push it?",
    ].join("\n"))).toBe("What I changed.\n\nI renamed load to read in the store and ran the tests.\n\nSome code.\n\nA table with 1 row.\n\nA table with 1 row.\n\nAll of them pass.\nSee example.com for the log.\n\nShall I push it?");
    expect(spokenAnswer("Open `packages/core/src/store.ts:12`, ~/notes/today.md and src/a.ts. It is 3 km/h and/or 1/2, by TCP/IP."))
      .toBe("Open store.ts, today.md and a.ts. It is 3 km/h and/or 1/2, by TCP/IP.");
    expect(spokenAnswer("| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n\nDone.", "de-AT")).toBe("Eine Tabelle mit 2 Zeilen.\n\nDone.");
    // In a language it has no words for, only the answer's own are said.
    expect(spokenAnswer("Så her:\n```\nls\n```\nFerdig.", "nb")).toBe("Så her:\nFerdig.");
  });
  test("a long piece of code in a sentence is left out, a name is said", () => {
    expect(spokenAnswer("Run `bun test` or `find . -name '*.ts' -not -path './node_modules/*' -print`.")).toBe("Run bun test or.");
  });
  test("an answer that is only code says so; one whose code never closes stops there", () => {
    expect(spokenAnswer("```sh\nls\n```")).toBe("Some code.");
    expect(spokenAnswer("Here:\n```sh\nls\nstill code")).toBe("Here:\nSome code.");
  });
  test("names with underscores and stars in sums stay as they are", () => {
    expect(spokenAnswer("snake_case_name is 2 * 3 * 4.")).toBe("snake_case_name is 2 * 3 * 4.");
  });
  test("a very long answer ends at the end of a sentence", () => {
    const said = spokenAnswer("This is one sentence of it. ".repeat(400));
    expect(said.length).toBeLessThanOrEqual(SPOKEN_MAX);
    expect(said.endsWith("it.")).toBe(true);
  });

  test("while it is written, cut anywhere: the same words as of the whole, and none is said before its markup is over", () => {
    const text = ["# Done", "", "I changed **two big things** in [the *store*](https://example.com/a b) and `load all`.", "", "- one *of them* is new", "2. see https://example.com/x/y.", "", "| Suite | Result |", "|---|---|", "| core | 12 |", "| app | 3 |", "", "```ts", "const a = `b`;", "```", "", "Is 2 * 3 | 4 fine? Yes."].join("\n");
    const flat = (s: string) => s.replace(/\s+/g, " ").trim();
    const whole = flat(spokenAnswer(text));
    expect(whole).toBe("Done. I changed two big things in the store and load all. one of them is new. see example.com. A table with 2 rows. Some code. Is 2 * 3 | 4 fine? Yes.");
    for (const step of [1, 2, 3, 7, 50]) {
      const s = new Spoken();
      const pieces: string[] = [];
      for (let i = 0; i < text.length; i += step) pieces.push(s.push(text.slice(i, i + step)));
      pieces.push(s.end());
      expect(flat(pieces.join(""))).toBe(whole);
    }
    const s = new Spoken();
    expect([s.push("I changed "), s.push("**two "), s.push("big** thi"), s.push("ngs")]).toEqual(["I changed ", "", "two big ", ""]);
  });
  test("finished sentences are counted, a line's end finishes one", () => {
    expect(["Hello", "Hello. ", "It is 3.5 m. Yes", "A heading.\nOne", "No end\nTwo. Three.\n", "はい。そう。"].map(sentences)).toEqual([0, 1, 1, 1, 3, 2]);
  });
  test("every language offered for speaking has its own words", () => {
    for (const l of ["ar", "de", "en", "es", "fr", "it", "ja", "ko", "nl", "pl", "pt", "ru", "sv", "tr", "uk", "zh"]) expect(wordsIn(l)!.table(4)).toContain("4");
  });
});
