// Each scratch's `home/` under real Seatbelt (lane XC's slice 4; the security review's condition 2), on macOS only:
// the fence's policy for a bot's own conversation, drawn both ways a command meets it (the agent SDK's floor from
// `sandboxSettingsOf`, and MOSS's own fenced profile `macFenceProfile`), and run with `/usr/bin/sandbox-exec` on plain
// folders standing for the points (nothing is mounted). Nothing writes in any scratch's `home/`, its own included, no
// point or `home/` is renamed; another scratch's `home/` is never read; the fenced profile reads its own back.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildMandatoryFloorProfile } from "@waifucave/clover-agent-sdk";
import { MossFence } from "../../src/fence/fence";
import { macFenceProfile } from "../../src/fence/macos-profile";
import { callerPlaces } from "../../src/fence/per-caller";
import { sandboxSettingsOf } from "../../src/fence/sandbox-settings";
import { darwinDescribe } from "../helpers/darwin-only";
import { setMountHomesDrawn } from "../../src/fence/mount-homes";

// This computer has mount support in these rows: the denies are drawn (the coordinator's ruling: only then).
beforeAll(() => setMountHomesDrawn(() => true));
afterAll(() => setMountHomesDrawn(() => false));

const BOT = { sessionId: "s1", memoryOf: "luna" };
const dirs: string[] = [];
afterAll(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function homeWithPoints(mossName = ".moss") {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "mount-homes-")));
  dirs.push(home);
  const moss = join(home, mossName);
  for (const d of ["scratch/luna/home/Studio", "scratch/sol/home/Studio", "scratch/_/s9/home/Studio", "bots/luna/memory"]) mkdirSync(join(moss, d), { recursive: true });
  writeFileSync(join(moss, "scratch", "luna", "home", "Studio", "mine.txt"), "own");
  writeFileSync(join(moss, "scratch", "sol", "home", "Studio", "theirs.txt"), "other");
  return { home, moss };
}

const run = (profile: string, script: string, ...args: string[]) => spawnSync("/usr/bin/sandbox-exec", ["-p", profile, "/bin/sh", "-c", script, "sh", ...args], { encoding: "utf8" });

darwinDescribe("each scratch's home/ under real Seatbelt", () => {
  // The SDK's exported floor stands in for the runtime's own profile (not exported): its globs match a path exactly and
  // it refuses `[`, where the runtime's renderer (0.0.97, `globToSbplRegexSource`) denies a glob's whole subtree and reads
  // `[[]` as a literal `[`. So this row runs a plain home, the later-made scratch and the `[` home are MOSS's own row's.
  test("the agent SDK's floor from the bot's settings: no write in any home/, its own included; no rename; no read of another's", () => {
    const { home, moss } = homeWithPoints();
    const policy = new MossFence({ os: "macos", home, mossHome: moss, temp: join(home, "tmp") }).policy(BOT);
    const fs = sandboxSettingsOf(policy, moss).filesystem!;

    const profile = buildMandatoryFloorProfile({
      denyReadPaths: fs.denyRead!.filter((d) => !d.includes("*")), denyReadGlobs: fs.denyRead!.filter((d) => d.includes("*")),
      denyWritePaths: fs.denyWrite!.filter((d) => !d.includes("*")), denyWriteGlobs: fs.denyWrite!.filter((d) => d.includes("*")),
    });
    const own = join(moss, "scratch", "luna");
    expect(run(profile, 'printf x > "$1"', join(own, "note.txt")).status).toBe(0); // its scratch itself still writes
    expect(run(profile, 'printf x > "$1"', join(own, "home", "Studio", "new.txt")).status).not.toBe(0);
    expect(run(profile, 'mkdir "$1"', join(own, "home", "Laptop")).status).not.toBe(0);
    expect(run(profile, 'mv "$1" "$2"', join(own, "home"), join(own, "home2")).status).not.toBe(0);
    expect(run(profile, 'mv "$1" "$2"', join(own, "home", "Studio"), join(own, "home", "S2")).status).not.toBe(0);
    // `rm -rf` may say nothing under a deny; what counts is that the point is still there.
    run(profile, 'rm -rf "$1"', join(moss, "scratch", "_", "s9", "home"));
    expect(existsSync(join(moss, "scratch", "_", "s9", "home", "Studio"))).toBe(true);
    expect(run(profile, 'cat "$1"', join(moss, "scratch", "sol", "home", "Studio", "theirs.txt")).stdout).not.toContain("other");
    expect(existsSync(join(own, "home", "Studio"))).toBe(true);
    expect(existsSync(join(own, "home", "Studio", "new.txt"))).toBe(false);
    expect(existsSync(join(own, "home2"))).toBe(false);
  });

  for (const name of [".moss", ".moss[a]"]) test(`MOSS's own fenced profile (a home named ${name}): the same denies, its own home/ read back, another's never`, () => {
    const { home, moss } = homeWithPoints(name);
    const policy = new MossFence({ os: "macos", home, mossHome: moss, temp: join(home, "tmp") }).policy(BOT);
    const profile = macFenceProfile({ policy, mossHome: moss, home, caller: callerPlaces(moss, "macos", BOT) });
    const own = join(moss, "scratch", "luna");
    expect(run(profile, 'printf x > "$1"', join(own, "note.txt")).status).toBe(0);
    expect(run(profile, 'cat "$1"', join(own, "home", "Studio", "mine.txt")).stdout).toBe("own");
    expect(run(profile, 'printf x > "$1"', join(own, "home", "Studio", "new.txt")).status).not.toBe(0);
    expect(run(profile, 'mv "$1" "$2"', join(own, "home"), join(own, "home2")).status).not.toBe(0);
    expect(run(profile, 'cat "$1"', join(moss, "scratch", "sol", "home", "Studio", "theirs.txt")).stdout).not.toContain("other");
    expect(run(profile, 'mv "$1" "$2"', join(moss, "scratch", "sol", "home"), join(moss, "scratch", "sol", "h2")).status).not.toBe(0);
    expect(existsSync(join(own, "home2"))).toBe(false);
    // A scratch made after the profile was drawn: only the pattern covers its home/ (spelt exactly, `[` included).
    mkdirSync(join(moss, "scratch", "nova", "home"), { recursive: true });
    writeFileSync(join(moss, "scratch", "nova", "home", "theirs.txt"), "nova");
    expect(run(profile, 'printf x > "$1"', join(moss, "scratch", "nova", "home", "new.txt")).status).not.toBe(0);
    expect(run(profile, 'cat "$1"', join(moss, "scratch", "nova", "home", "theirs.txt")).stdout).not.toContain("nova");
    expect(existsSync(join(moss, "scratch", "nova", "home", "new.txt"))).toBe(false);
  });
});
