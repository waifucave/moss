import { describe, expect, test } from "bun:test";
import { MOUNT_METHODS, MountOpener } from "@waifucave/moss-protocol";

describe("the opener's lease on a change request", () => {
  const lease = "S-1-5-21-1-2-3-1007/S-1-5-5-0-4141056";
  test("a change request may name the lease that opened its file; without it, it is as before", () => {
    expect(MOUNT_METHODS["mount.write"].params.safeParse({ path: "a.txt", offset: 0, data: "", as: lease }).success).toBe(true);
    expect(MOUNT_METHODS["mount.rename"].params.safeParse({ from: "a", to: "b", as: lease }).success).toBe(true);
    expect(MOUNT_METHODS["mount.unlink"].params.safeParse({ path: "a.txt" }).success).toBe(true);
  });
  test("only an account SID and a logon SID, nothing else", () => {
    for (const bad of ["S-1-5-21-1-2-3-1007", "S-1-5-21-1-2-3-1007/S-1-5-21-9", "everyone", `${lease}/x`, "S-1-5-21-1/S-1-5-5-0-1\n"]) {
      expect(MountOpener.safeParse(bad).success).toBe(false);
    }
    expect(MountOpener.safeParse(lease).success).toBe(true);
  });
});
