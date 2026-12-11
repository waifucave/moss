// scripts/fetch-runtime.ts --from a checkout: it unpacks the pinned commit's runtime files, and refuses a runtime that
// holds a symlink, leaving nothing unpacked. The checkouts here are small git repositories the test makes.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { fetchRuntime, RUNTIME_PATHS, RUNTIME_STAMP } from "../scripts/fetch-runtime";

const temps: string[] = [];
afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

/** A checkout with every runtime path, plus `extra`; returns its folder and its one commit. */
function checkout(extra: (dir: string) => void = () => {}): { dir: string; commit: string } {
  const dir = mkdtempSync(join(tmpdir(), "osky-co-"));
  temps.push(dir);
  mkdirSync(join(dir, "src"), { recursive: true });
  mkdirSync(join(dir, "drivers", "macos"), { recursive: true });
  mkdirSync(join(dir, "scripts"), { recursive: true });
  writeFileSync(join(dir, "src", "cli.mjs"), "export {};\n");
  writeFileSync(join(dir, "package.json"), "{}\n");
  writeFileSync(join(dir, "LICENSE"), "MIT\n");
  writeFileSync(join(dir, "NOTICE"), "notice\n");
  writeFileSync(join(dir, "drivers", "macos", "SkyDriver.swift"), "// swift\n");
  writeFileSync(join(dir, "scripts", "build-helper.mjs"), "export {};\n");
  writeFileSync(join(dir, "README.md"), "not unpacked\n");
  extra(dir);
  const git = (...args: string[]) => {
    const r = spawnSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "fixture");
  return { dir, commit: git("rev-parse", "HEAD") };
}

function place(): { dest: string; work: string } {
  const at = mkdtempSync(join(tmpdir(), "osky-dest-"));
  temps.push(at);
  return { dest: join(at, "runtime"), work: at };
}

describe("fetch-runtime --from a checkout", () => {
  test("unpacks only the runtime's paths at the pinned commit", async () => {
    const co = checkout();
    const { dest, work } = place();
    await fetchRuntime({ from: co.dir, pin: { repo: "waifucave/opensky", commit: co.commit, archiveSha256: "TODO-at-publication" }, dest, work });
    expect(readdirSync(dest).sort()).toEqual([...new Set([RUNTIME_STAMP, ...RUNTIME_PATHS.map((p) => p.split("/")[0]!)])].sort());
    expect(existsSync(join(dest, "README.md"))).toBe(false);
    expect(readdirSync(work).filter((n) => n.startsWith(".runtime-unpack-"))).toEqual([]);
  });

  test("a symlink anywhere in the runtime is refused in one line, and nothing is unpacked", async () => {
    const co = checkout((dir) => symlinkSync("../../outside", join(dir, "src", "linked.mjs")));
    const { dest, work } = place();
    let message = "";
    try {
      await fetchRuntime({ from: co.dir, pin: { repo: "waifucave/opensky", commit: co.commit, archiveSha256: "TODO-at-publication" }, dest, work });
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    expect(message).toBe("the runtime holds a symlink, src/linked.mjs: it is refused, and nothing was unpacked");
    expect(existsSync(dest)).toBe(false);
    expect(readdirSync(work).filter((n) => n.startsWith(".runtime-unpack-"))).toEqual([]);
    console.log(`[opensky evidence] planted symlink: ${message}; runtime folder exists: ${existsSync(dest)}`);
  });

  test("without an archive hash it never downloads: OpenSky isn't public yet", async () => {
    const { dest, work } = place();
    let message = "";
    try {
      await fetchRuntime({ pin: { repo: "waifucave/opensky", commit: "0".repeat(40), archiveSha256: "TODO-at-publication" }, dest, work });
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    expect(message).toContain("--from");
    expect(existsSync(dest)).toBe(false);
  });
});
