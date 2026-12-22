// scripts/fetch-runtime.ts --from a checkout: it unpacks the paths the build file keeps at the pinned commit, browser
// files included, and refuses a runtime that holds a symlink, leaving nothing unpacked. The checkouts here are small git
// repositories the test makes.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { fetchRuntime, RUNTIME_STAMP, runtimeFetch } from "../scripts/fetch-runtime";
import type { FetchDecl } from "../../../../../scripts/release/plugin-staging.ts";

/** The build file's runtime fetch, pinned to `commit` of the public repository. */
const at = (commit: string, sha256?: string): FetchDecl => ({ ...runtimeFetch(), url: `https://github.com/waifucave/opensky/archive/${commit}.tar.gz`, ...(sha256 !== undefined ? { sha256 } : {}) });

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
  mkdirSync(join(dir, "src", "browser"), { recursive: true });
  writeFileSync(join(dir, "src", "browser", "runtime.mjs"), "export {};\n");
  writeFileSync(join(dir, "src", "browser", "playwright-launch.mjs"), "import \"playwright\";\n");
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
  test("unpacks only the kept paths at the pinned commit, browser files included", async () => {
    const co = checkout();
    const { dest, work } = place();
    await fetchRuntime({ from: co.dir, decl: at(co.commit), dest, work });
    expect(readdirSync(dest).sort()).toEqual([...new Set([RUNTIME_STAMP, ...runtimeFetch().include!.map((p) => p.split("/")[0]!)])].sort());
    expect(readdirSync(join(dest, "src")).sort()).toEqual(["browser", "cli.mjs"]);
    expect(existsSync(join(dest, "src", "browser", "runtime.mjs"))).toBe(true);
    // Playwright isn't shipped, and a build refuses a file that imports it.
    expect(existsSync(join(dest, "src", "browser", "playwright-launch.mjs"))).toBe(false);
    expect(existsSync(join(dest, "README.md"))).toBe(false);
    expect(readdirSync(work).filter((n) => n.startsWith(".moss-fetch-"))).toEqual([]);
  });

  test("a symlink anywhere in the runtime is refused in one line, and nothing is unpacked", async () => {
    const co = checkout((dir) => symlinkSync("../../outside", join(dir, "src", "linked.mjs")));
    const { dest, work } = place();
    let message = "";
    try {
      await fetchRuntime({ from: co.dir, decl: at(co.commit), dest, work });
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    expect(message).toBe("what it unpacks holds a symlink, src/linked.mjs: it is refused, and nothing was unpacked");
    expect(existsSync(dest)).toBe(false);
    expect(readdirSync(work).filter((n) => n.startsWith(".moss-fetch-"))).toEqual([]);
    console.log(`[opensky evidence] planted symlink: ${message}; runtime folder exists: ${existsSync(dest)}`);
  });

  test("a download whose SHA-256 isn't the pin's is refused, and nothing is unpacked (no network: a stand-in fetch)", async () => {
    const { dest, work } = place();
    const urls: string[] = [];
    const get = (async (url: string | URL | Request, init?: RequestInit) => {
      urls.push(String(url));
      expect(new Headers(init?.headers).has("authorization")).toBe(false);
      return new Response(new Uint8Array([1, 2, 3]));
    }) as typeof fetch;
    let message = "";
    try {
      await fetchRuntime({ decl: at("a".repeat(40), "0".repeat(64)), dest, work, fetch: get });
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    expect(urls).toEqual([`https://github.com/waifucave/opensky/archive/${"a".repeat(40)}.tar.gz`]);
    expect(message).toContain("SHA-256 039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81, but the build file says");
    expect(existsSync(dest)).toBe(false);
    console.log(`[opensky evidence] wrong hash: ${message}`);
  });

  test("a build file without the archive's SHA-256 is refused before any download", () => {
    expect(() => runtimeFetch(join(place().work, "missing.json"))).toThrow();
    const { work } = place();
    const file = join(work, "moss.build.json");
    writeFileSync(file, JSON.stringify({ build: 1, fetch: { "darwin-arm64": [{ url: "https://github.com/waifucave/opensky/archive/" + "0".repeat(40) + ".tar.gz", into: "runtime" }] } }));
    expect(() => runtimeFetch(file)).toThrow("64 lower-case hex digits");
  });
});
