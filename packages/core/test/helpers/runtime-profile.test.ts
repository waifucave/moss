// The test helper `writeRuntimeBotProfile` (lane XC, for lane FS's unmount rows), its profile under the real Seatbelt,
// and CONDITION 24 through the runtime's own rendering: a bot reads its own scratch's `home/` statically (a live point
// in it, or nothing live), never another bot's or a botless session's; it writes nothing in any `home/`, its own
// included, while its scratch itself stays writable. Temp homes only.
import { afterAll, expect } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeRuntimeBotProfile } from "./runtime-profile";
// Through `../helpers/`: scripts/platform-tests.ts finds a mixed file by an import naming `helpers/darwin-only`, so the
// macOS job runs this file and the Linux shards account for its skips.
import { darwinTest } from "../helpers/darwin-only";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

darwinTest("the runtime's profile for a bot (condition 24): its own home/ read (a point in it, or empty), another bot's and a botless session's never; no write in any home/", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "rt-profile-")));
  temps.push(root);
  const mossHome = join(root, ".moss"), home = join(root, "user");
  const scratch = join(mossHome, "scratch", "luna"), other = join(mossHome, "scratch", "sol"), botless = join(mossHome, "scratch", "_", "c1");
  for (const d of [join(scratch, "home", "Studio"), join(other, "home", "Studio"), join(botless, "home", "Studio"), home]) mkdirSync(d, { recursive: true });
  writeFileSync(join(scratch, "home", "Studio", "mine.txt"), "MINE");
  writeFileSync(join(other, "home", "Studio", "theirs.txt"), "THEIRS");
  writeFileSync(join(botless, "home", "Studio", "theirs.txt"), "BOTLESS");
  const profile = writeRuntimeBotProfile({ mossHome, scratch, home, out: join(root, "bot.sb") });
  const sh = (c: string) => Bun.spawnSync(["/usr/bin/sandbox-exec", "-f", profile, "/bin/sh", "-c", c], { cwd: scratch, env: { PATH: "/usr/bin:/bin", HOME: home }, stdout: "pipe", stderr: "pipe" });
  // Its own home/: a point (standing for a live one) read, and the home/ itself listed (the no-live case).
  expect(sh(`cat ${scratch}/home/Studio/mine.txt`).stdout.toString()).toBe("MINE");
  expect(sh(`ls ${scratch}/home`).stdout.toString()).toBe("Studio\n");
  // Another bot's home/ and a botless session's: never.
  expect(sh(`cat ${other}/home/Studio/theirs.txt`).stdout.toString()).not.toContain("THEIRS");
  expect(sh(`ls ${other}/home`).exitCode).not.toBe(0);
  expect(sh(`cat ${botless}/home/Studio/theirs.txt`).stdout.toString()).not.toContain("BOTLESS");
  // Writes: its scratch, never any home/ (its own and its point included: writes need a per-command answer).
  expect(sh(`touch ${scratch}/ok`).exitCode).toBe(0);
  expect(existsSync(join(scratch, "ok"))).toBe(true);
  for (const p of [`${scratch}/home/made`, `${scratch}/home/Studio/made`, `${other}/home/x`]) expect(sh(`touch ${p}`).exitCode).not.toBe(0);
  expect(sh(`mv ${scratch}/home ${scratch}/h2`).exitCode).not.toBe(0);
  expect(sh(`mv ${scratch}/home/Studio ${scratch}/home/S2`).exitCode).not.toBe(0);
  expect(existsSync(join(scratch, "home", "Studio", "made"))).toBe(false);
  expect(existsSync(join(scratch, "home", "Studio"))).toBe(true);
}, 60_000);

darwinTest("the window named in condition 24: a bot scratch made after the draw is read-open to this profile until the next draw; its writes stay denied", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "rt-profile-late-")));
  temps.push(root);
  const mossHome = join(root, ".moss"), home = join(root, "user");
  const scratch = join(mossHome, "scratch", "luna");
  for (const d of [join(scratch, "home"), home]) mkdirSync(d, { recursive: true });
  const profile = writeRuntimeBotProfile({ mossHome, scratch, home, out: join(root, "bot.sb") });
  const late = join(mossHome, "scratch", "nova", "home");
  mkdirSync(late, { recursive: true });
  writeFileSync(join(late, "t.txt"), "NOVA");
  const sh = (p: string, c: string) => Bun.spawnSync(["/usr/bin/sandbox-exec", "-f", p, "/bin/sh", "-c", c], { cwd: scratch, env: { PATH: "/usr/bin:/bin", HOME: home }, stdout: "pipe", stderr: "pipe" });
  expect(sh(profile, `cat ${late}/t.txt`).stdout.toString()).toBe("NOVA"); // the residual, pinned so a runtime fix shows here
  expect(sh(profile, `touch ${late}/w`).exitCode).not.toBe(0);
  const redrawn = writeRuntimeBotProfile({ mossHome, scratch, home, out: join(root, "bot2.sb") });
  expect(sh(redrawn, `cat ${late}/t.txt`).stdout.toString()).not.toContain("NOVA");
}, 60_000);
