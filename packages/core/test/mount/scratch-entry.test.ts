// A scratch entry's `home/` is made with the entry (`ensureEntryHome`): 0700, never through a link, never in a folder that is
// not a plain one of this account, and what is already there is left as it is.
import { afterEach, describe, expect, test } from "bun:test";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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

describe.skipIf(process.platform === "win32")("ensureEntryHome: the entry's path turns into something else after it was opened", () => {
  test("the entry is renamed away and a link to another folder put at its path: home/ is made in the opened folder (Linux) or taken back (elsewhere), and the link's target is left untouched", () => {
    const d = tmp();
    mkdirSync(join(d, "entry"));
    mkdirSync(join(d, "elsewhere"));
    const result = ensureEntryHome(join(d, "entry"), () => {
      renameSync(join(d, "entry"), join(d, "moved"));
      symlinkSync(join(d, "elsewhere"), join(d, "entry"));
    });
    console.log(`scratch-entry swap (${process.platform}): ${result}; in the opened folder ${JSON.stringify(readdirSync(join(d, "moved")))}; at the link's target ${JSON.stringify(readdirSync(join(d, "elsewhere")))}`);
    expect(readdirSync(join(d, "elsewhere"))).toEqual([]);
    if (process.platform === "linux") {
      expect(result).toBe("made");
      expect(readdirSync(join(d, "moved"))).toEqual(["home"]);
    } else {
      expect(result).toBe("refused");
      expect(readdirSync(join(d, "moved"))).toEqual([]);
    }
  });
  test("the same swap with a plain folder put at the path instead of a link: nothing is made there either", () => {
    const d = tmp();
    mkdirSync(join(d, "entry"));
    const result = ensureEntryHome(join(d, "entry"), () => {
      renameSync(join(d, "entry"), join(d, "moved"));
      mkdirSync(join(d, "entry"));
    });
    expect(readdirSync(join(d, "entry"))).toEqual([]);
    expect(result).toBe(process.platform === "linux" ? "made" : "refused");
  });
});
