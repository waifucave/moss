// Windows's own answer for an SDDL short name (`sddlAliasSid`, lane PW2): on a Windows runner it must agree with the table the
// home items' reading keeps, and `LA` must be this machine's Administrator (its SID ends -500). Skipped elsewhere, where
// the alias can't be asked of anything (the function answers null).
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeOne, personSddl } from "../../src/fence/win-close";
import { itemListVerdict, localAppDataWin, lockToPersonSync, sddlAliasSid } from "../../src/fence/win-home-registry";
import { sddlOf } from "../../src/platform/win-acl";
import { currentUserSid } from "../../src/platform/win-pipe";

describe("SDDL short names asked of Windows", () => {
  // The known-folder lookup opens kernel32 first (with `lstrlenW` alone); the alias lookup then needs `LocalFree` of the same library. Asked in
  // this order, a cache that returned the first library for the key made `LocalFree` undefined, the lookup threw and the answer was null for good.
  test.skipIf(process.platform !== "win32")("asked AFTER the known-folder lookup (which opens kernel32 with fewer symbols), LA is still answered", () => {
    expect(localAppDataWin()).not.toBeNull();
    const la = sddlAliasSid("QA-FRESH-ORDER-IS-NULL");
    expect(la).toBeNull(); // a made-up name: null by Windows' answer, never by a thrown LocalFree
    expect(sddlAliasSid("LA")).toMatch(/^S-1-5-21-\d+-\d+-\d+-500$/);
  });
  test("off Windows nothing is answered", () => {
    if (process.platform === "win32") return;
    expect(sddlAliasSid("LA")).toBeNull();
  });
  test.skipIf(process.platform !== "win32")("Windows's SID for each short name agrees with the table; LA is a machine account ending -500", () => {
    const la = sddlAliasSid("LA");
    console.log(`[la] ConvertStringSidToSidW("LA") = ${la}; BA = ${sddlAliasSid("BA")}; SY = ${sddlAliasSid("SY")}; WD = ${sddlAliasSid("WD")}; DA = ${sddlAliasSid("DA")}`);
    expect(la).toMatch(/^S-1-5-21-\d+-\d+-\d+-500$/);
    expect(sddlAliasSid("BA")).toBe("S-1-5-32-544");
    expect(sddlAliasSid("SY")).toBe("S-1-5-18");
    expect(sddlAliasSid("WD")).toBe("S-1-1-0");
    expect(sddlAliasSid("ZZ")).toBeNull();
  });
});

describe.skipIf(process.platform !== "win32")("a new file made the person's alone", () => {
  test("Windows' own call gives it the list icacls gave, with no program started", () => {
    const dir = mkdtempSync(join(tmpdir(), "moss-own-file-"));
    try {
      const sid = currentUserSid()!;
      const [direct, locked] = [join(dir, "direct"), join(dir, "locked")];
      for (const f of [direct, locked]) writeFileSync(f, "");
      expect(closeOne(direct, sid, personSddl(sid))).toBeUndefined();
      expect(lockToPersonSync(locked)).toBe(true);
      for (const f of [direct, locked]) {
        const sddl = sddlOf(f)!;
        expect(itemListVerdict(sddl, sid)).toEqual({ own: true, reach: [], unknown: [] });
        expect(sddl.match(/\([^)]*\)/g)).toHaveLength(1);
      }
      writeFileSync(locked, "still mine");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
