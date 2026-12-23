// moss.json: a child of MOSS's own tree, on by default, with one stdio MCP server (OpenSky in MOSS mode) and no helper: on Linux and
// Windows OpenSky's own drivers, sources the system's Python and PowerShell run, work the apps; browsers go as on a Mac.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { validateManifest } from "@waifucave/moss-plugin-sdk";
import { archiveCommit, runtimeFetch } from "../scripts/fetch-runtime";

const root = join(import.meta.dir, "..");
const text = readFileSync(join(root, "moss.json"), "utf8");
const manifest = JSON.parse(text);
const report = validateManifest(text, { parent: { id: "moss", namespace: "moss" }, folderName: "opensky-browser", bundled: true });

describe("moss.json", () => {
  test("validates as a child of MOSS's own tree, with no error and no warning", () => {
    expect(report.ok).toBe(true);
    expect(report.issues.map((i) => `${i.severity} ${i.code} ${i.path}: ${i.message}`)).toEqual([]);
    expect(manifest.id).toBeUndefined();
    expect(report.class).toBe("code");
  });

  test("on by default, with no helper of its own", () => {
    expect(manifest.availability).toBeUndefined();
    expect(manifest.enabledByDefault).toBeUndefined();
    expect(manifest.helper).toBeUndefined();
  });

  test("one stdio server, run by bun, in MOSS mode, given its sockets in its data folder", () => {
    expect(Object.keys(manifest.contributes.mcpServers)).toEqual(["opensky"]);
    const s = manifest.contributes.mcpServers.opensky;
    expect([s.type, s.command, s.args]).toEqual(["stdio", "bun", ["${plugin}/launcher/opensky.mjs", "repl", "--host", "moss"]]);
    expect(s.env).toEqual({
      OPENSKY_HOST: "moss",
      // No plugin fence holds this process on these systems: its scripts get no modules and no fetch.
      OPENSKY_MODULES: "off",
      OPENSKY_BROWSER_SOCKET: "${data}/browser.sock",
      OPENSKY_BUILTIN_SOCKET: "${data}/builtin.sock",
    });
    const launcher = readFileSync(join(root, "launcher", "opensky.mjs"), "utf8");
    expect(launcher).toContain('runtime", "src", "cli.mjs"');
    expect(launcher).not.toContain("Bun.spawn");
    expect(runtimeFetch().include).toContain("src");
  });

  test("no tool skips its card: none is read-only or contained", () => {
    const s = manifest.contributes.mcpServers.opensky;
    expect([s.readOnly, s.contained, s.webSearch, s.webFetch, s.browserTools]).toEqual([undefined, undefined, undefined, undefined, undefined]);
    expect([report.readOnlyTools, report.containedTools]).toEqual([[], []]);
  });

  test("Linux and Windows only, every non-Mac ship target: `platforms` leaves the Mac to the OpenSky computer use plugin", () => {
    expect(manifest.platforms).toEqual(["linux-x64", "linux-arm64", "windows-x64"]);
  });
});

describe("the build file and the pin", () => {
  test("pins the public repository's archive at one commit by its SHA-256 on both platforms, with both systems' drivers, Playwright's launcher left out", () => {
    const decl = runtimeFetch();
    expect(archiveCommit(decl.url).repo).toBe("waifucave/opensky");
    expect(archiveCommit(decl.url).commit).toMatch(/^[0-9a-f]{40}$/);
    expect(decl.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect([decl.into, decl.include, decl.exclude]).toEqual(["runtime", ["src", "package.json", "LICENSE", "NOTICE", "drivers/linux/driver.py", "drivers/windows/driver.cs", "drivers/windows/driver.ps1"], ["src/browser/playwright-launch.mjs"]]);
    expect(manifest.botCode).toEqual(["runtime", "launcher"]);
  });

  test("runtime/ is never committed", () => {
    const ignore = readFileSync(join(root, ".gitignore"), "utf8").split("\n");
    expect(ignore).toContain("/runtime/");
  });
});
