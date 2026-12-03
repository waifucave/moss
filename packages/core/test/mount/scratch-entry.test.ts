// A scratch entry's `home/` is made with the entry on Linux (`ensureEntryHome`): 0700, through a handle on an entry opened without
// following a link, never in a folder that is not a plain one of this account, and what is already there is left as it is. On every
// other system it makes nothing and removes nothing, whatever the entry's path turns into.
import { afterEach, describe, expect, test } from "bun:test";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { darwinDescribe } from "../helpers/darwin-only";
import { recordedHomeLiterals, setEntryRecords } from "../../src/mount/entry-records";
import { ensureEntryHome } from "../../src/mount/scratch-entry";

const temps: string[] = [];
afterEach(() => { setEntryRecords(undefined); for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = realpathSync(mkdtempSync(join(tmpdir(), "scratch-entry-"))); temps.push(d); return d; };
const linux = process.platform === "linux";

describe.skipIf(!linux)("ensureEntryHome (Linux)", () => {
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
  test("the entry is renamed away and a link (or a folder) put at its path after it was opened: home/ is made in the opened folder, and the other place is left untouched", () => {
    const d = tmp();
    mkdirSync(join(d, "entry"));
    mkdirSync(join(d, "elsewhere"));
    const result = ensureEntryHome(join(d, "entry"), () => {
      renameSync(join(d, "entry"), join(d, "moved"));
      symlinkSync(join(d, "elsewhere"), join(d, "entry"));
    });
    console.log(`scratch-entry swap (linux): ${result}; in the opened folder ${JSON.stringify(readdirSync(join(d, "moved")))}; at the link's target ${JSON.stringify(readdirSync(join(d, "elsewhere")))}`);
    expect(result).toBe("made");
    expect(readdirSync(join(d, "moved"))).toEqual(["home"]);
    expect(readdirSync(join(d, "elsewhere"))).toEqual([]);
  });
});

darwinDescribe("ensureEntryHome (macOS): nothing is made and nothing is removed", () => {
  test("a plain entry gets no home/; the entry then swapped for a link to a folder that already holds a home/ of the person's: still nothing is made or removed at either place", () => {
    const d = tmp();
    mkdirSync(join(d, "entry"));
    expect(ensureEntryHome(join(d, "entry"))).toBe("skipped");
    expect(readdirSync(join(d, "entry"))).toEqual([]);
    mkdirSync(join(d, "elsewhere", "home"), { recursive: true });
    writeFileSync(join(d, "elsewhere", "home", "mine"), "x");
    renameSync(join(d, "entry"), join(d, "moved"));
    symlinkSync(join(d, "elsewhere"), join(d, "entry"));
    expect(ensureEntryHome(join(d, "entry"))).toBe("skipped");
    console.log(`scratch-entry swap (${process.platform}): skipped; in the moved folder ${JSON.stringify(readdirSync(join(d, "moved")))}; at the link's target ${JSON.stringify(readdirSync(join(d, "elsewhere")))} holding ${JSON.stringify(readdirSync(join(d, "elsewhere", "home")))}`);
    expect(readdirSync(join(d, "moved"))).toEqual([]);
    expect(readdirSync(join(d, "elsewhere"))).toEqual(["home"]);
    expect(readdirSync(join(d, "elsewhere", "home"))).toEqual(["mine"]);
  });
});

describe.skipIf(process.platform === "win32")("an entry that is a link is never drawn as a deny literal", () => {
  test("a recorded entry that is a link to a folder holding a home/ yields nothing; the same entry as a plain folder yields its literal", () => {
    const moss = tmp();
    mkdirSync(join(moss, "scratch", "_", "s_real", "home"), { recursive: true });
    mkdirSync(join(moss, "elsewhere", "home"), { recursive: true });
    symlinkSync(join(moss, "elsewhere"), join(moss, "scratch", "_", "s_swapped"));
    setEntryRecords({ bots: () => [], sessions: () => ["s_real", "s_swapped"] }, { draw: true });
    expect(recordedHomeLiterals(moss)).toEqual([join(moss, "scratch", "_", "s_real", "home")]);
  });
});
