// A bot's file tools never make a new top-level folder in `scratch/` or `scratch/_/` (`newScratchEntryRefusal`, in
// `fileToolFenceRefusal`): the engine is the only maker of entries. Writes into an entry that is there (another bot's, a
// session's), the session's own folder, and every read stay as they were. Temp homes only.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileToolFenceRefusal, type FileFence } from "../../src/runtime-sdk/turn-loop/file-fence";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "new-entries-")));
  temps.push(root);
  const moss = join(root, ".moss");
  const own = join(moss, "scratch", "luna");
  for (const d of [join(own, "home"), join(moss, "scratch", "sol", "home"), join(moss, "scratch", "_", "c1", "home")]) mkdirSync(d, { recursive: true });
  const fence: FileFence = { check: () => ({ allowed: true }) as never, home: moss, os: process.platform === "darwin" ? "macos" : "linux" };
  const refuse = (name: string, p: string) => fileToolFenceRefusal(name, { file_path: p }, fence, own);
  return { root, moss, own, refuse };
}

describe.skipIf(process.platform === "win32")("no file tool makes a scratch entry", () => {
  test("a write that would make a new folder in scratch/ or scratch/_/ is refused with a plain sentence, whichever write tool", () => {
    const { moss, refuse } = world();
    for (const tool of ["Write", "Edit", "MultiEdit", "NotebookEdit"]) {
      expect(refuse(tool, join(moss, "scratch", "squat", "f.txt"))).toBe(`${tool} was not run: ${join(moss, "scratch", "squat", "f.txt")} would make a new folder in scratch/. Only MOSS makes those (a bot's, or a session's); write inside one that is there.`);
    }
    expect(refuse("Write", join(moss, "scratch", "squat", "deep", "er", "f.txt"))).toContain("would make a new folder in scratch/");
    expect(refuse("Write", join(moss, "scratch", "_", "evil", "f.txt"))).toContain("would make a new folder in scratch/");
    expect(refuse("Write", join(moss, "scratch", "squat"))).toContain("would make a new folder in scratch/");
    expect(refuse("Write", join(moss, "scratch", "_", "evil"))).toContain("would make a new folder in scratch/");
  });
  test("a write inside an entry that is there (another bot's, a botless session's, the session's own) and any read are as before", () => {
    const { moss, own, refuse } = world();
    expect(refuse("Write", join(moss, "scratch", "sol", "new.txt"))).toBeUndefined();
    expect(refuse("Write", join(moss, "scratch", "sol", "sub", "new.txt"))).toBeUndefined();
    expect(refuse("Write", join(moss, "scratch", "_", "c1", "new.txt"))).toBeUndefined();
    expect(refuse("Write", join(own, "a", "b", "new.txt"))).toBeUndefined();
    expect(refuse("Read", join(moss, "scratch", "squat", "f.txt"))).toBeUndefined();
    expect(refuse("Write", join(moss, "elsewhere.txt"))).toBeUndefined();
  });
});
