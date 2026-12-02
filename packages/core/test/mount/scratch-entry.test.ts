// A scratch entry's `home/` is made with the entry (`ensureEntryHome`): 0700, never through a link, never in a folder that is
// not a plain one of this account, and what is already there is left as it is.
import { afterEach, describe, expect, test } from "bun:test";
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureEntryHome } from "../../src/mount/scratch-entry";

const temps: string[] = [];
afterEach(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = realpathSync(mkdtempSync(join(tmpdir(), "scratch-entry-"))); temps.push(d); return d; };

describe.skipIf(process.platform === "win32")("ensureEntryHome", () => {
  test("makes home/ 0700 in a plain folder, once; a second call leaves it as it is", () => {
    const e = join(tmp(), "luna");
    mkdirSync(e);
    expect(ensureEntryHome(e)).toBe("made");
    expect(lstatSync(join(e, "home")).mode & 0o777).toBe(0o700);
    writeFileSync(join(e, "home", "keep"), "x");
    expect(ensureEntryHome(e)).toBe("present");
    expect(lstatSync(join(e, "home", "keep")).isFile()).toBe(true);
  });
  test("an entry that is a link or a file, or is not there, gets nothing", () => {
    const d = tmp();
    mkdirSync(join(d, "real"));
    symlinkSync(join(d, "real"), join(d, "link"));
    writeFileSync(join(d, "file"), "x");
    expect(ensureEntryHome(join(d, "link"))).toBe("refused");
    expect(ensureEntryHome(join(d, "file"))).toBe("refused");
    expect(ensureEntryHome(join(d, "missing"))).toBe("refused");
    expect(() => lstatSync(join(d, "real", "home"))).toThrow();
  });
  test("a home that is already a link or a file is present: never changed, never followed", () => {
    const d = tmp();
    mkdirSync(join(d, "e")); mkdirSync(join(d, "target"));
    symlinkSync(join(d, "target"), join(d, "e", "home"));
    expect(ensureEntryHome(join(d, "e"))).toBe("present");
    expect(lstatSync(join(d, "e", "home")).isSymbolicLink()).toBe(true);
  });
});
