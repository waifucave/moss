import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KeptWindows, MAIN, NEW_BOX } from "../src/main/kept-windows";

const dir = mkdtempSync(join(tmpdir(), "moss-kept-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0, now = 1_000_000;
const at = () => join(dir, `windows-${++n}.json`);
const open = (file: string) => new KeptWindows({ file, now: () => now, log: (line) => { throw new Error(line); } });
const STATE = { tabs: ["s1", "s2"], route: { route: "agent", params: { session: "s2" } } };

describe("what the windows had open", () => {
  test("the app quits and opens again: each window its own state, each box its words; nothing before the file is written", () => {
    const file = at(), a = open(file);
    a.keepWindow(MAIN, STATE);
    a.keepWindow("s9", { tabs: [] });
    a.keepBox("s1", "Words I had not sent", []);
    a.keepBox(NEW_BOX, "A new idea", []);
    // Late: a burst of keys is one write.
    expect(existsSync(file)).toBe(false);
    a.flush();
    const b = open(file);
    expect(b.here(MAIN)).toEqual({ window: STATE, boxes: { s1: { words: "Words I had not sent", files: 0 }, new: { words: "A new idea", files: 0 } } });
    expect(b.here("s9").window).toEqual({ tabs: [] });
    expect(b.here("s5").window).toBeUndefined();
  });

  test("sent or emptied, a box is gone; a deleted session leaves neither words nor a window", () => {
    const file = at(), a = open(file);
    a.keepBox("s1", "one", []);
    a.keepBox("s2", "two", []);
    a.keepWindow("s2", STATE);
    a.keepBox("s1", "", []);
    a.forget("s2");
    a.flush();
    expect(open(file).here("s2")).toEqual({ boxes: {} });
    expect(readFileSync(file, "utf8")).not.toMatch(/one|two/);
  });

  test("an emptied box is gone from the file at once, not with the next late write", () => {
    const file = at(), a = open(file);
    a.keepBox(NEW_BOX, "A present for Sam", []);
    a.flush();
    a.keepBox(NEW_BOX, "", []);
    expect(readFileSync(file, "utf8")).not.toContain("present");
  });

  test("deleting a parent clears just its unfinished side questions, even without a main draft", () => {
    const file = at(), a = open(file);
    a.keepBox("side-chat:words:s1", "first", []);
    a.keepBox("side-chat:3:words:s1", "second", []);
    a.keepBox("side-chat:3:quote:s1", "excerpt", []);
    a.keepBox("side-chat:words:s10", "another", []);
    a.forget("s1");
    a.flush();
    expect(open(file).here(MAIN).boxes).toEqual({ "side-chat:words:s10": { words: "another", files: 0 } });
  });

  test("attached files come back from where they lie, by a word that never names the place; one that is gone is left out", () => {
    const file = at(), a = open(file), notes = join(dir, "notes.csv"), gone = join(dir, "gone.png");
    writeFileSync(notes, "a,b");
    writeFileSync(gone, "x");
    const words = [notes, gone].map((p) => a.placed(p)!);
    expect(words.join(" ")).not.toContain("notes");
    expect(a.placed(notes)).toBe(words[0]!);
    a.keepBox("s1", "", [...words, "not one of mine"]);
    a.flush();
    rmSync(gone);
    const b = open(file);
    expect(b.here(MAIN).boxes["s1"]).toEqual({ words: "", files: 2 });
    expect(b.files("s1").map((f) => [f.file.name, new TextDecoder().decode(f.file.data)])).toEqual([["notes.csv", "a,b"]]);
    expect(b.files("s2")).toEqual([]);
  });

  test("a damaged file, one of another version or one with odd parts opens a fresh window, or keeps what is whole", () => {
    for (const text of ["{not json", "[]", "null", JSON.stringify({ version: 99, windows: { main: { state: STATE, at: 1 } } }), JSON.stringify({ version: 1, windows: 7, boxes: "x" })]) {
      const file = at();
      writeFileSync(file, text);
      expect(open(file).here(MAIN)).toEqual({ boxes: {} });
    }
    const file = at();
    writeFileSync(file, JSON.stringify({ version: 1, windows: { main: { state: STATE, at: 1 }, "../x": { state: 1, at: 1 } }, boxes: { s1: { words: 5, at: now }, s2: { words: "whole", files: ["relative.txt"], at: now } } }));
    expect(open(file).here(MAIN)).toEqual({ window: STATE, boxes: { s2: { words: "whole", files: 0 } } });
  });

  test("words nobody came back to in a month go", () => {
    const file = at(), a = open(file);
    a.keepBox("s1", "old", []);
    a.flush();
    now += 31 * 24 * 60 * 60 * 1_000;
    expect(open(file).here(MAIN).boxes).toEqual({});
  });
});
