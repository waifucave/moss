import { expect, test } from "bun:test";
import { join } from "node:path";
import { runProfile } from "../../src/fence/win-profile";

test("the profile worker reports a launch failure without running a different command", async () => {
  const absent = join(import.meta.dir, "absent-profile-launcher.exe");
  const result = await runProfile(absent, ["profile", "status"], {}, 5_000);
  expect(result.code).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toBe("The Windows profile operation failed.");
});
