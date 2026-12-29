// A folder that can't be read is said by its code: the runtime's own text names paths and isn't MOSS's sentence.
import { expect, test } from "bun:test";
import { copyTreeInto } from "../install-folder";

test("a folder that isn't there is refused by the code alone", () => {
  expect(() => copyTreeInto("/nowhere-at-all-0000", "/nowhere-at-all-0001")).toThrow(/^the folder can't be read \(ENOENT\)$/);
});
