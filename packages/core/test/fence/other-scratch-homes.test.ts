// CONDITION 26, the file tools' half (`otherScratchHomeRefusal`, in `fileToolFenceRefusal`): a bot's Read, Grep, Glob,
// Write or Edit into ANOTHER scratch folder's `home/` (another bot's, a botless session's, one made after the session's
// settings were drawn) is refused by a live check of the place, as written and through a link in the session's own
// folder; a search whose base holds another scratch's `home/` is refused too; the session's own `home/` stays open.
// Temp homes only.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileToolFenceRefusal, otherScratchHomeRefusal, type FileFence } from "../../src/runtime-sdk/turn-loop/file-fence";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "other-homes-")));
  temps.push(root);
  const moss = join(root, ".moss");
  const own = join(moss, "scratch", "luna");
  for (const d of [join(own, "home", "Studio"), join(moss, "scratch", "sol", "home", "Studio"), join(moss, "scratch", "_", "c1", "home")]) mkdirSync(d, { recursive: true });
  const fence: FileFence = { check: () => ({ allowed: true }) as never, home: moss, os: process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "linux" };
  return { root, moss, own, fence };
}

describe("another scratch's home/, judged live", () => {
  if (process.platform === "win32") return;

  test("refused into another bot's, a botless session's, and one made after the draw; the own home/ and the rest of a scratch stay open", () => {
    const { moss, own, fence } = world();
    const refuse = (name: string, p: string) => fileToolFenceRefusal(name, name === "Grep" || name === "Glob" ? { path: p, pattern: "x" } : { file_path: p }, fence, own);
    expect(refuse("Read", join(moss, "scratch", "sol", "home", "Studio", "a.txt"))).toContain("another scratch folder's home/");
    expect(refuse("Read", join(moss, "scratch", "_", "c1", "home", "x"))).toContain("another scratch folder's home/");
    expect(refuse("Write", join(moss, "scratch", "sol", "home", "new.txt"))).toContain("another scratch folder's home/");
    mkdirSync(join(moss, "scratch", "nova", "home"), { recursive: true }); // made later: no draw lists it
    expect(refuse("Read", join(moss, "scratch", "nova", "home", "t.txt"))).toContain("another scratch folder's home/");
    expect(refuse("Read", join(own, "home", "Studio", "mine.txt"))).toBeUndefined();
    expect(refuse("Read", join(moss, "scratch", "sol", "notes.txt"))).toBeUndefined(); // another bot's scratch, not its home/
    expect(refuse("Read", "home/Studio/mine.txt")).toBeUndefined(); // relative: the own scratch's
  });

  test("through a link in the session's own folder, and case variants where the disk folds case", () => {
    const { moss, own, fence } = world();
    symlinkSync(join(moss, "scratch", "sol", "home"), join(own, "peek"));
    expect(fileToolFenceRefusal("Read", { file_path: join(own, "peek", "Studio", "a.txt") }, fence, own)).toContain("another scratch folder's home/");
    if (fence.os === "macos") expect(otherScratchHomeRefusal("Read", "x", join(moss, "SCRATCH", "Sol", "HOME", "a"), fence, own, false)).toBeDefined();
  });

  test("a search whose base holds another scratch's home/ inside the MOSS home is refused (the MOSS home, the scratch folder, another scratch, the botless folder); its own scratch, and a search from above the MOSS home, run", () => {
    const { root, moss, own, fence } = world();
    const search = (p: string) => fileToolFenceRefusal("Grep", { path: p, pattern: "x" }, fence, own);
    for (const p of [join(moss, "scratch"), moss, join(moss, "scratch", "sol"), join(moss, "scratch", "_")]) expect(search(p)).toBeDefined();
    expect(search(root)).toBeUndefined(); // the person's home: its walk meets the drawn denies (the named window)
    expect(search(own)).toBeUndefined();
    expect(search(join(own, "home"))).toBeUndefined();
    expect(search(join(moss, "bots"))).toBeUndefined();
  });
});
