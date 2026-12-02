// Windows's own answer for an SDDL short name (`sddlAliasSid`, lane PW2): on a Windows runner it must agree with the table the
// home items' reading keeps, and `LA` must be this machine's Administrator (its SID ends -500). Skipped elsewhere, where
// the alias can't be asked of anything (the function answers null).
import { describe, expect, test } from "bun:test";
import { localAppDataWin, sddlAliasSid } from "../../src/fence/win-home-registry";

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
