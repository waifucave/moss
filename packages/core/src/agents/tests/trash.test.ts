// The person's trash on Linux, by the freedesktop specification: moved with its place and time written down, two of one name kept
// apart. (The Mac's and Windows' are the system's own programs, which no test runs: they would fill the person's trash.)
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toTrash } from "../trash";

test.skipIf(process.platform === "win32")("a file goes to the trash with where it was; a second of its name beside it, and a folder whole", async () => {
  const root = mkdtempSync(join(tmpdir(), "moss-trash-"));
  const home = join(root, "home");
  const now = () => new Date(2026, 11, 23, 9, 5, 7);
  const was = process.env.XDG_DATA_HOME;
  process.env.XDG_DATA_HOME = join(home, ".local", "share");
  try {
    const file = join(root, "a letter.txt");
    for (const text of ["one", "two"]) { writeFileSync(file, text); await toTrash(file, "linux", { home, now }); }
    mkdirSync(join(root, "album"));
    writeFileSync(join(root, "album", "1.txt"), "x");
    await toTrash(join(root, "album"), "linux", { home, now });
    const trash = join(home, ".local", "share", "Trash");
    expect(readdirSync(join(trash, "files")).sort()).toEqual(["a letter.txt", "a letter.txt.2", "album"]);
    expect([readFileSync(join(trash, "files", "a letter.txt.2"), "utf8"), existsSync(join(trash, "files", "album", "1.txt")), existsSync(file)]).toEqual(["two", true, false]);
    expect(readFileSync(join(trash, "info", "a letter.txt.trashinfo"), "utf8")).toBe(`[Trash Info]\nPath=${file.split("/").map(encodeURIComponent).join("/")}\nDeletionDate=2026-12-23T09:05:07\n`);
    expect(await toTrash(join(root, "none"), "linux", { home, now }).then(() => "", () => "refused")).toBe("refused");
  } finally {
    if (was === undefined) delete process.env.XDG_DATA_HOME; else process.env.XDG_DATA_HOME = was;
  }
});
