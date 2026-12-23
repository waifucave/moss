// The lines of a session's edits (`diffs/edit-lines.ts`): kept packed beside its record, bounded, read by call.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyEditLines, EDIT_LINES_MAX, keepEditLines, readEditLines, stretch } from "../../src/diffs/edit-lines";
import { diffDirPath } from "../../src/diffs/store";
import { sessionSidePaths } from "../../src/deletion/session-files";

const home = mkdtempSync(join(tmpdir(), "moss-edit-lines-"));
afterAll(() => rmSync(home, { recursive: true, force: true }));
const patch = (a: string, b: string, at = 1) => stretch(a, b, { old: at, new: at });

describe("the lines of a session's edits", () => {
  test("read by call, in the order asked, with their numbers; a call said again takes the place of what it said first", () => {
    keepEditLines(home, "s_1", "c1", 0, { path: "a.ts", patch: patch("x\ny\n", "x\nz\n", 5) }, 1_000);
    keepEditLines(home, "s_1", "c2", 0, { path: "b.ts", patch: stretch("p\n", "q\n", undefined) }, 2_000);
    keepEditLines(home, "s_1", "c2", 1, { path: "a.ts", patch: patch("", "new\n") }, 2_000);
    const read = readEditLines(home, "s_1", ["c2", "c1", "gone"]);
    expect(read.dropped).toBe(false);
    expect(read.edits.map((e) => [e.call, e.path])).toEqual([["c2", "b.ts"], ["c2", "a.ts"], ["c1", "a.ts"]]);
    expect(read.edits[0]!.hunks).toEqual([{ header: "", lines: [{ kind: "del", text: "p" }, { kind: "add", text: "q" }] }]);
    expect(read.edits[2]!.hunks).toEqual([{ header: "@@ -5,2 +5,2 @@", lines: [{ kind: "context", old: 5, new: 5, text: "x" }, { kind: "del", old: 6, text: "y" }, { kind: "add", new: 6, text: "z" }] }]);
    keepEditLines(home, "s_1", "c2", 0, { path: "b.ts", patch: patch("p\n", "r\n", 9) }, 3_000);
    expect(readEditLines(home, "s_1", ["c2"]).edits.map((e) => [e.path, e.hunks![0]!.header])).toEqual([["b.ts", "@@ -9,1 +9,1 @@"]]);
    expect(readEditLines(home, "s_2", ["c1"])).toEqual({ edits: [], dropped: false });
  });

  test("one edit too large is known without its lines; a session past its room loses its oldest, and says so", () => {
    keepEditLines(home, "s_big", "large", 0, { path: "a.ts", patch: patch("", "x".repeat(EDIT_LINES_MAX) + "\n") }, 1);
    expect(readEditLines(home, "s_big", ["large"]).edits).toEqual([{ call: "large", path: "a.ts" }]);
    const noise = (n: number) => Array.from({ length: 200 }, (_, i) => Bun.hash(`${n}:${i}`).toString(36)).join("\n") + "\n";
    for (let n = 0; n < 12; n++) keepEditLines(home, "s_room", `c${n}`, 0, { path: "a.ts", patch: patch("", noise(n)) }, 1_000 + n, 10_000);
    const left = readEditLines(home, "s_room", Array.from({ length: 12 }, (_, n) => `c${n}`));
    expect(left.dropped).toBe(true);
    expect(left.edits.length).toBeGreaterThan(1);
    expect(left.edits.at(-1)!.call).toBe("c11");
    expect(left.edits.some((e) => e.call === "c0")).toBe(false);
    const dir = diffDirPath(home, "s_room");
    expect(readdirSync(dir).reduce((sum, f) => sum + statSync(join(dir, f)).size, 0)).toBeLessThanOrEqual(10_000);
  });

  test("they lie in the folder that goes with the session when it is deleted", () => {
    expect(sessionSidePaths(home, { id: "s_1", kind: "coding" })).toContain(diffDirPath(home, "s_1"));
    expect(readdirSync(home)).toEqual(["diffs"]);
  });

  test("a copy of the session has them too", async () => {
    await copyEditLines(home, "s_room", "s_copy");
    expect(readEditLines(home, "s_copy", ["c11"])).toEqual(readEditLines(home, "s_room", ["c11"]));
    await copyEditLines(home, "s_none", "s_copy2");
    expect(readEditLines(home, "s_copy2", ["c11"]).edits).toEqual([]);
  });
});
