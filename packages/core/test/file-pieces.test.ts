import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FILE_PIECE, writeFileInPiecesSync } from "../src/file-pieces";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const place = (): string => { const d = mkdtempSync(join(tmpdir(), "moss-pieces-")); dirs.push(d); return join(d, "file.bin"); };

describe("writeFileInPiecesSync", () => {
  for (const size of [0, 5, FILE_PIECE, FILE_PIECE + 1, 2 * FILE_PIECE + 777]) {
    test(`${size} bytes are written as they are, over what was there, with the mode asked for`, () => {
      const file = place(), data = new Uint8Array(size);
      for (let i = 0; i < size; i += 1_009) data[i] = i % 253;
      writeFileInPiecesSync(file, data, { mode: 0o700 });
      if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o700);
      writeFileInPiecesSync(file, data);
      expect(Buffer.compare(readFileSync(file), data)).toBe(0);
    });
  }

  test("a new file only (`wx`): one that is there is refused and left as it is, whatever the size", () => {
    const file = place();
    writeFileSync(file, "theirs");
    for (const size of [5, FILE_PIECE + 1]) expect(() => writeFileInPiecesSync(file, new Uint8Array(size), { flag: "wx" })).toThrow("EEXIST");
    expect(readFileSync(file, "utf8")).toBe("theirs");
  });
});
