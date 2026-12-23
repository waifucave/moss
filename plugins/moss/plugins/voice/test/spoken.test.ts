import { describe, expect, test } from "bun:test";
import { SPOKEN_MAX, spokenAnswer } from "../src/spoken";

describe("what is said of a coding session's answer", () => {
  test("its sentences, without the code, the table, the picture and the address", () => {
    expect(spokenAnswer([
      "## What I changed", "", "I renamed `load` to **`read`** in [the store](src/store.ts:12) and ran the tests.", "",
      "```ts", "export const read = () => 1;", "```", "",
      "| Suite | Result |", "| :- | -: |", "| core | 12 |", "", "Suite | Result", ":- | -:", "app | 3", "",
      "- All of them pass", "- See https://example.com/run/1 for the log.", "", "![shot](a.png)", "---", "Shall I push it?",
    ].join("\n"))).toBe("What I changed.\n\nI renamed load to read in the store and ran the tests.\n\nAll of them pass.\nSee for the log.\n\nShall I push it?");
  });
  test("a long piece of code in a sentence is left out, a name is said", () => {
    expect(spokenAnswer("Run `bun test` or `find . -name '*.ts' -not -path './node_modules/*' -print`.")).toBe("Run bun test or.");
  });
  test("an answer that is only code says nothing; one whose code never closes stops there", () => {
    expect(spokenAnswer("```sh\nls\n```")).toBe("");
    expect(spokenAnswer("Here:\n```sh\nls\nstill code")).toBe("Here:");
  });
  test("names with underscores and stars in sums stay as they are", () => {
    expect(spokenAnswer("snake_case_name is 2 * 3 * 4.")).toBe("snake_case_name is 2 * 3 * 4.");
  });
  test("a very long answer ends at the end of a sentence", () => {
    const said = spokenAnswer("This is one sentence of it. ".repeat(400));
    expect(said.length).toBeLessThanOrEqual(SPOKEN_MAX);
    expect(said.endsWith("it.")).toBe(true);
  });
});
