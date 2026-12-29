// A folder that can't be read: the person reads what the file system said, a tool the sentence without it.
import { expect, test } from "bun:test";
import { copyTreeInto } from "../install-folder";

test("a folder that isn't there is refused in both", () => {
  let err: unknown;
  try { copyTreeInto("/nowhere-at-all-0000", "/nowhere-at-all-0001"); } catch (e) { err = e; }
  expect((err as Error).message).toStartWith("the folder can't be read: ENOENT");
  expect((err as { detail?: unknown }).detail).toEqual({ said: "the folder can't be read (ENOENT)" });
});
