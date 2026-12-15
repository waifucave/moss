// Control row for lead L13's Linux folder (parity.yml, "parity · linux"): the job runs on stock Ubuntu 24.04, whose AppArmor restricts unprivileged user namespaces.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

describe.skipIf(process.platform !== "linux")("parity control · linux", () => {
  test("the kernel restricts unprivileged user namespaces here (stock Ubuntu 24.04)", () => {
    const value = readFileSync("/proc/sys/kernel/apparmor_restrict_unprivileged_userns", "utf8").trim();
    console.log(`[parity] linux: kernel.apparmor_restrict_unprivileged_userns = ${value}`);
    expect(value).toBe("1");
  });
});
