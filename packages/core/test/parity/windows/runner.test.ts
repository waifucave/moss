// Control row for lead L13's Windows folder (runs in .github/workflows/parity.yml, "parity · windows (admin)"): the job really is Windows.
import { describe, expect, test } from "bun:test";
import { release, version } from "node:os";

describe.skipIf(process.platform !== "win32")("parity control · windows", () => {
  test("this runs on Windows", () => {
    console.log(`[parity] windows: ${process.platform} ${release()} (${version()})`);
    expect(process.platform).toBe("win32");
  });
});
