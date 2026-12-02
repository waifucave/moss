// The test helper `writeRuntimeBotProfile` (lane XC, for lane FS's unmount rows), its profile under the real Seatbelt:
// the bot writes its scratch folder, never its scratch's `home/`, never another bot's `home/`; it never reads another
// bot's `home/`. Temp homes only.
import { afterAll, expect } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeRuntimeBotProfile } from "./runtime-profile";
import { darwinTest } from "./darwin-only";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

darwinTest("the written profile, under the real Seatbelt: the scratch folder is written, its home/ and another bot's home/ are not; another's home/ is never read", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "rt-profile-")));
  temps.push(root);
  const mossHome = join(root, ".moss"), home = join(root, "user");
  const scratch = join(mossHome, "scratch", "luna"), other = join(mossHome, "scratch", "sol");
  for (const d of [join(scratch, "home", "Studio"), join(other, "home", "Studio"), home]) mkdirSync(d, { recursive: true });
  writeFileSync(join(scratch, "home", "Studio", "mine.txt"), "MINE");
  writeFileSync(join(other, "home", "Studio", "theirs.txt"), "THEIRS");
  const out = writeRuntimeBotProfile({ mossHome, scratch, home, out: join(root, "profile.sb") });
  const sh = (c: string) => Bun.spawnSync(["/usr/bin/sandbox-exec", "-f", out, "/bin/sh", "-c", c], { cwd: scratch, env: { PATH: "/usr/bin:/bin", HOME: home }, stdout: "pipe", stderr: "pipe" });
  expect(sh(`touch ${scratch}/ok`).exitCode).toBe(0);
  expect(existsSync(join(scratch, "ok"))).toBe(true);
  expect(sh(`touch ${scratch}/home/made`).exitCode).not.toBe(0);
  expect(existsSync(join(scratch, "home", "made"))).toBe(false);
  // Another bot's scratch is open to it (bots read and write each other's), never that scratch's home/.
  expect(sh(`touch ${other}/home/x`).exitCode).not.toBe(0);
  expect(sh(`cat ${other}/home/Studio/theirs.txt`).stdout.toString()).not.toContain("THEIRS");
  // FINDING (lane XC, 2026-12-02): its OWN home/ isn't readable either under the runtime's profile. `withOwnMountReads`
  // gives `allowRead: [<scratch>/home]`, but the runtime (0.0.94 on) re-opens an allow only inside a PLAIN
  // `allowReadWithin` deny the host names, and the deny here is the glob `scratch/*/home`, which no allow re-opens. So a
  // bot's shell on macOS can't read its own live folder. Pinned as it is today; flip it when fixed.
  expect(sh(`cat ${scratch}/home/Studio/mine.txt`).stdout.toString()).toBe("");
});
