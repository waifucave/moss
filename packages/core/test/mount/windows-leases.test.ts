import { describe, expect, test } from "bun:test";
import type { InstallMarker } from "../../src/fence/win-sandbox";
import { ACCOUNT_SID_RE, leaseAccountSid } from "../../src/mount/windows-leases";

const marker = (members: InstallMarker["members"]): InstallMarker => ({ version: 2, ownerSid: "S-1-5-21-1-2-3-1001", members });
const member = (principal: string, principalSid: string | null) => ({ principal, principalSid, sublayer: "{00000000-0000-0000-0000-000000000000}" });

describe("a Windows lease's account half comes from the install marker alone", () => {
  test("the leased principal's own SID", () => {
    const m = marker([member("moss-sb-0a0b0c-1", "S-1-5-21-3623811015-3361044348-30300820-1013"), member("moss-sb-0a0b0c-2", "S-1-5-21-3623811015-3361044348-30300820-1014")]);
    expect(leaseAccountSid(m, "moss-sb-0a0b0c-2")).toEqual({ sid: "S-1-5-21-3623811015-3361044348-30300820-1014" });
  });

  test("no record, no member, two members of one name, or no SID: refused", () => {
    expect("why" in leaseAccountSid(null, "moss-sb-0a0b0c-1")).toBe(true);
    expect("why" in leaseAccountSid(marker([]), "moss-sb-0a0b0c-1")).toBe(true);
    expect("why" in leaseAccountSid(marker([member("moss-sb-0a0b0c-1", "S-1-5-21-1-2-3-1013"), member("moss-sb-0a0b0c-1", "S-1-5-21-1-2-3-1014")]), "moss-sb-0a0b0c-1")).toBe(true);
    expect("why" in leaseAccountSid(marker([member("moss-sb-0a0b0c-1", null)]), "moss-sb-0a0b0c-1")).toBe(true);
  });

  test("a SID that isn't an account's own is never taken (the helper's own rule)", () => {
    for (const bad of ["S-1-", "S-1-1-0", "S-1-5-32-545", "S-1-5-18", "S-1-5-21-1-2-3", "S-1-5-21-1-2-3-4-5", "S-1-5-21-1--3-4", "S-1-5-21-1-2-3-12345678901", "S-1-5-21-1-2-3-4\n"]) {
      expect(ACCOUNT_SID_RE.test(bad)).toBe(false);
      expect("why" in leaseAccountSid(marker([member("moss-sb-0a0b0c-1", bad)]), "moss-sb-0a0b0c-1")).toBe(true);
    }
    expect(ACCOUNT_SID_RE.test("S-1-5-21-3623811015-3361044348-30300820-1013")).toBe(true);
  });
});
