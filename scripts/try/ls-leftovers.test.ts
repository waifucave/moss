// The Launch Services leftovers (scripts/try/ls-leftovers.ts): read from a sample `lsregister -dump` text; the installed apps are no leftover.
import { describe, expect, test } from "bun:test";
import { leftovers, mayUnregister, NOT_THE_TRYS, reportLines } from "./ls-leftovers";

const D = "-".repeat(80);
const record = (path: string, id: string) => `${D}\nBundleClass:  kBundleClassApplication\npath:         ${path} (0x1a2b)\nname:         X\nidentifier:   ${id} (0x1)\nbundle id:    ${id} (0x1)\n`;
const DUMP = [
  record("/Applications/MOSS Code.app", "com.waifucave.moss.code"),
  record("/Applications/MOSS.app", "com.waifucave.moss"),
  record("/private/var/folders/ab/T/moss-release-zip-AbC123/MOSS Code.app", "com.waifucave.moss.code"),
  record("/private/var/folders/ab/T/moss-release-zip-AbC123/MOSS.app", "com.waifucave.moss"),
  record("/Applications/Safari.app", "com.apple.Safari"),
  record("/private/var/folders/ab/T/moss-release-zip-AbC123/MOSS Code.app/Contents/Frameworks/MOSS Host.app", "com.waifucave.moss.host"),
  record("/Users/x/Downloads/MOSS.app", "com.waifucave.moss"),
].join("");

describe("Launch Services leftovers", () => {
  test("every registered copy of MOSS Code or MOSS counts, the owner's /Applications apps do not", () => {
    expect(leftovers(DUMP)).toEqual([
      "/private/var/folders/ab/T/moss-release-zip-AbC123/MOSS Code.app",
      "/private/var/folders/ab/T/moss-release-zip-AbC123/MOSS.app",
      "/Users/x/Downloads/MOSS.app",
    ]);
  });

  test("a dump with only the installed apps, or nothing, has no leftover", () => {
    expect(leftovers(record("/Applications/MOSS.app", "com.waifucave.moss") + record("/Applications/MOSS Code.app", "com.waifucave.moss.code"))).toEqual([]);
    expect(leftovers("")).toEqual([]);
  });

  test("only a path inside the try's own folders or the temp folder may be unregistered", () => {
    const roots = ["/work/try-out", "/private/var/folders"];
    expect(mayUnregister("/private/var/folders/ab/T/x/MOSS.app", roots)).toBe(true);
    expect(mayUnregister("/work/try-out/kept-twin/MOSS.app", roots)).toBe(true);
    expect(mayUnregister("/Users/x/Downloads/MOSS.app", roots)).toBe(false);
    expect(mayUnregister("/work/try-out-other/MOSS.app", roots)).toBe(false);
    expect(mayUnregister("/Applications/MOSS.app", roots)).toBe(false);
  });

  test("a copy the try did not make is reported apart and is not the try's leftover", () => {
    const roots = ["/work/try-out", "/private/var/folders"];
    expect(reportLines(leftovers(DUMP), roots)).toEqual([
      "/private/var/folders/ab/T/moss-release-zip-AbC123/MOSS Code.app",
      "/private/var/folders/ab/T/moss-release-zip-AbC123/MOSS.app",
      `${NOT_THE_TRYS}/Users/x/Downloads/MOSS.app`,
    ]);
    expect(reportLines(["/Volumes/MOSS/MOSS.app", "/Users/x/Applications/MOSS Code.app"], roots)).toEqual([
      `${NOT_THE_TRYS}/Volumes/MOSS/MOSS.app`,
      `${NOT_THE_TRYS}/Users/x/Applications/MOSS Code.app`,
    ]);
    expect(reportLines([], roots)).toEqual([]);
  });
});
