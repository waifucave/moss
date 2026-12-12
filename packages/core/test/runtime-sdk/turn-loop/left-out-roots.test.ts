// Agent runtime 0.0.106 runs a command with a write root left OUT of its sandbox (rather than refusing it, as 0.0.105 did) and says so in Bash's note and
// `RunCommandResult.writeRootsLeftOut`. The host gets the tool's text only; `writeRootsLeftOut` (driver.ts) reads the note so the engine can log it.
import { expect, test } from "bun:test";
import { writeRootsLeftOut } from "../../../src/runtime-sdk/turn-loop/driver";

const note = (items: string) => `[sandbox: left out of this command's writable folders (read-only to it): ${items}]`;

test("the note's paths and reasons are read, each reason as the runtime's field spells it", () => {
  const text = `ok\n${note("/h/.moss/outputs/b_a (not there, and it could not be made), /h/.moss/routines/a (it appeared from elsewhere while the sandbox was drawn), /h/x (not a folder)")}`;
  expect(writeRootsLeftOut(text)).toEqual([
    { path: "/h/.moss/outputs/b_a", reason: "missing" },
    { path: "/h/.moss/routines/a", reason: "appeared" },
    { path: "/h/x", reason: "not-a-folder" },
  ]);
});

test("0.0.111's reason: roots left out so the sandbox fits its limit are read as too-many-mounts", () => {
  const text = note("/h/a (too many protected paths for one command's sandbox), /h/b (not a folder)");
  expect(writeRootsLeftOut(text)).toEqual([
    { path: "/h/a", reason: "too-many-mounts" },
    { path: "/h/b", reason: "not-a-folder" },
  ]);
});

test("a result with no note, a structured one with the note in stderr, and a path with a comma and parentheses", () => {
  expect(writeRootsLeftOut("hello\n[exit 0]")).toEqual([]);
  expect(writeRootsLeftOut(undefined)).toEqual([]);
  expect(writeRootsLeftOut({ stdout: "", stderr: note("/h/a (not a folder)") })).toEqual([{ path: "/h/a", reason: "not-a-folder" }]);
  expect(writeRootsLeftOut(note("/h/a, b (c) (missing-ish) (not a folder)"))).toEqual([{ path: "/h/a, b (c) (missing-ish)", reason: "not-a-folder" }]);
});

test("a control character in a path is shown as ?, and no more than 20 roots are read", () => {
  expect(writeRootsLeftOut(note("/h/a\u0007b (not a folder)"))).toEqual([{ path: "/h/a?b", reason: "not-a-folder" }]);
  const many = Array.from({ length: 30 }, (_, i) => `/h/r${i} (not a folder)`).join(", ");
  expect(writeRootsLeftOut(note(many))).toHaveLength(20);
});

test("the not-re-opened note (a root under a write deny of the runtime's own, read-only to the command) is read as its list", async () => {
  const { writeRootsNotReopened } = await import("../../../src/runtime-sdk/turn-loop/driver");
  const note = "[sandbox: allowWriteWithin did not re-open: /h/.moss/plugins/a (a deny holds it), /h/x (not a folder); they stay read-only]";
  expect(writeRootsNotReopened(`ok\n${note}`)).toBe("/h/.moss/plugins/a (a deny holds it), /h/x (not a folder)");
  expect(writeRootsNotReopened("ok\n[exit 0]")).toBe("");
  expect(writeRootsNotReopened(undefined)).toBe("");
});

test("the read-only note (a root a write deny at or above it keeps read-only) is read as its list", async () => {
  const { writeRootsReadOnly } = await import("../../../src/runtime-sdk/turn-loop/driver");
  const note = "[sandbox: named writable but read-only to this command (a write deny covers it): /h/plugins/a (inside the write-denied /h/plugins), /w/own (the folder itself is write-denied)]";
  expect(writeRootsReadOnly(`ok\n${note}`)).toBe("/h/plugins/a (inside the write-denied /h/plugins), /w/own (the folder itself is write-denied)");
  expect(writeRootsReadOnly({ stdout: "", stderr: note })).toContain("/w/own");
  expect(writeRootsReadOnly("ok\n[exit 0]")).toBe("");
  expect(writeRootsReadOnly(undefined)).toBe("");
});
