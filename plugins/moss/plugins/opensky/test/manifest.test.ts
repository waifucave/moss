// moss.json (spec §5.9): a child of MOSS's own tree, on by default, that brings OpenSky Helper.app as its helper
// (§5.2) and one stdio MCP server, OpenSky in MOSS mode, which reaches the helper only at `${helperSocket}`.
import { describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describeOk, validateManifest } from "@waifucave/moss-plugin-sdk";
import { archiveCommit, BUILD_FILE_PATH, runtimeFetch } from "../scripts/fetch-runtime";
import { parseBuildFile } from "../../../../../scripts/release/plugin-staging.ts";
import { pluginSigningPlan } from "../../../../../scripts/release/plugin-signing.ts";
import { buildArgs, HELPER_DIR, parse } from "../scripts/build-helper";

const root = join(import.meta.dir, "..");
const text = readFileSync(join(root, "moss.json"), "utf8");
const manifest = JSON.parse(text);
const report = validateManifest(text, { parent: { id: "moss", namespace: "moss" }, folderName: "opensky", bundled: true });

describe("moss.json", () => {
  test("validates as a child of MOSS's own tree, with no error and no warning", () => {
    expect(report.ok).toBe(true);
    expect(report.issues.map((i) => `${i.severity} ${i.code} ${i.path}: ${i.message}`)).toEqual([]);
    expect(manifest.id).toBeUndefined();
    expect(report.class).toBe("code");
  });

  test("on by default: it is not marked not-available and does not turn itself off", () => {
    expect(manifest.availability).toBeUndefined();
    expect(manifest.enabledByDefault).toBeUndefined();
  });

  test("its helper is OpenSky Helper.app in its own folder, asking for Accessibility and Screen Recording", () => {
    expect(manifest.helper).toEqual({ bin: { "darwin-arm64": "helper/OpenSky Helper.app" }, identifier: { "darwin-arm64": "com.waifucave.opensky.helper" }, permissions: ["accessibility", "screen-recording"] });
    expect([report.helperApp, report.helperPermissions]).toEqual(["OpenSky Helper.app", ["accessibility", "screen-recording"]]);
    // Where scripts/build-helper.ts puts the app.
    expect(join(HELPER_DIR, "OpenSky Helper.app")).toBe(join(root, manifest.helper.bin["darwin-arm64"]));
  });

  test("the OK card names the helper app and both permissions, as warnings", () => {
    const ok = describeOk(report, { os: "macos" });
    expect(ok).toContain("Careful: it starts its own app, OpenSky Helper.app, outside MOSS's sandbox, with your own access (your files, your network and your sign-ins), and its programs talk to it.");
    expect(ok).toContain("Careful: OpenSky Helper.app asks macOS for Accessibility and Screen Recording; what you allow it there, you allow this plugin.");
    expect(ok).toContain("Runs code the bot writes.");
    console.log(`[opensky evidence] OK card: ${JSON.stringify(ok)}`);
  });

  test("one stdio server, its launcher, which runs OpenSky's CLI in MOSS mode from the runtime, given the helper's socket", () => {
    expect(Object.keys(manifest.contributes.mcpServers)).toEqual(["opensky"]);
    const s = manifest.contributes.mcpServers.opensky;
    expect([s.type, s.command, s.args]).toEqual(["stdio", "${plugin}/bin/opensky", undefined]);
    expect(s.env).toEqual({ OPENSKY_HOST: "moss", OPENSKY_BACKEND: "macos", OPENSKY_HELPER_SOCKET: "${helperSocket}", OPENSKY_BROWSER_SOCKET: "${data}/browser.sock", OPENSKY_BUILTIN_SOCKET: "${data}/builtin.sock" });
    const launcher = readFileSync(join(root, "bin", "opensky"), "utf8");
    expect(launcher.startsWith("#!/bin/sh\n")).toBe(true);
    expect(launcher).toContain('exec bun "$cli" repl --host moss');
    expect(launcher).toContain('cli="$dir/../runtime/src/cli.mjs"');
    expect(statSync(join(root, "bin", "opensky")).mode & 0o111).toBe(0o111);
    // The CLI it runs is one of the runtime's files.
    expect(runtimeFetch().include).toContain("src");
  });

  test("the release build takes it as it is, and the launcher stays executable through the build and the engine's staging", async () => {
    const { buildPluginForShipping } = await import("../../../../../packages/core/src/registry/ship");
    const { stageBundledPlugins } = await import("../../../../../packages/core/src/registry/bundled-stage");
    const { measureBundledTree } = await import("../../../../../packages/core/src/bundled-plugins-dir");
    const t = mkdtempSync(join(tmpdir(), "osky-ship-"));
    try {
      const src = join(t, "src", "moss");
      mkdirSync(join(src, "plugins", "opensky", "bin"), { recursive: true });
      writeFileSync(join(src, "moss.json"), JSON.stringify({ manifest: 1, id: "moss", name: "MOSS", description: "MOSS" }));
      cpSync(join(root, "moss.json"), join(src, "plugins", "opensky", "moss.json"));
      cpSync(join(root, "bin", "opensky"), join(src, "plugins", "opensky", "bin", "opensky"));
      // The shipped build: every bundled plugin under one folder, as the release lays them out.
      const shipped = join(t, "plugins");
      const built = await buildPluginForShipping(src, { target: "darwin-arm64", out: join(shipped, "moss"), include: () => true, bundled: true, dev: true });
      expect(built.files).toContain("plugins/opensky/bin/opensky");
      const builtMode = statSync(join(shipped, "moss", "plugins", "opensky", "bin", "opensky")).mode;
      // The engine's private copy of the verified bundled tree (core registry/bundled-stage.ts).
      const staged = stageBundledPlugins({ root: shipped, manifest: measureBundledTree(shipped), out: join(t, "staged") });
      expect([staged.staged, staged.refused]).toEqual([["moss"], []]);
      const stagedMode = statSync(join(t, "staged", "moss", "plugins", "opensky", "bin", "opensky")).mode;
      expect([builtMode & 0o100, stagedMode & 0o100]).toEqual([0o100, 0o100]);
      console.log(`[opensky evidence] release build: ${JSON.stringify(built.files)}; bin/opensky mode built ${(builtMode & 0o777).toString(8)}, staged ${(stagedMode & 0o777).toString(8)}`);
    } finally {
      rmSync(t, { recursive: true, force: true });
    }
  }, 60_000);

  test("no tool skips its card: none is read-only or contained", () => {
    const s = manifest.contributes.mcpServers.opensky;
    expect([s.readOnly, s.contained, s.webSearch, s.webFetch, s.browserTools]).toEqual([undefined, undefined, undefined, undefined, undefined]);
    expect([report.readOnlyTools, report.containedTools]).toEqual([[], []]);
  });

  test("macOS only: `platforms` leaves every other environment out, so it is off there and its server never starts", () => {
    expect(manifest.platforms).toEqual(["darwin-arm64"]);
  });
});

describe("the build file, the pin and the scripts", () => {
  test("the build file pins the public repository's archive at one commit by its SHA-256, browser files included, and runs code the bot writes only from runtime/", () => {
    const decl = runtimeFetch();
    expect(archiveCommit(decl.url).repo).toBe("waifucave/opensky");
    expect(archiveCommit(decl.url).commit).toMatch(/^[0-9a-f]{40}$/);
    expect(decl.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect([decl.into, decl.include, decl.exclude]).toEqual(["runtime", ["src", "package.json", "LICENSE", "NOTICE", "drivers/macos/SkyDriver.swift", "scripts/build-helper.mjs"], ["src/browser/playwright-launch.mjs"]]);
    expect(manifest.botCode).toEqual(["runtime"]);
    console.log(`[opensky evidence] pin: ${archiveCommit(decl.url).commit} sha256 ${decl.sha256}`);
  });

  test("the release builds the helper into helper.bin and signs it as a bundle under com.waifucave.opensky.helper, not a plugin file identifier", () => {
    const bf = parseBuildFile(readFileSync(BUILD_FILE_PATH, "utf8"), "moss.build.json");
    expect(bf.helper["darwin-arm64"]).toEqual({ command: ["bun", "scripts/build-helper.ts"], app: manifest.helper.bin["darwin-arm64"] });
    const app = `moss/plugins/opensky/${manifest.helper.bin["darwin-arm64"]}`;
    const steps = pluginSigningPlan([`${app}/Contents/MacOS/opensky-helper`], [{ app, identifier: manifest.helper.identifier["darwin-arm64"] }], [], (rel) => `com.waifucave.moss.core.plugin.${rel}`);
    expect(steps).toEqual([{ path: app, identifier: "com.waifucave.opensky.helper", entitlements: [], bundle: true }]);
  });

  test("runtime/ and helper/ are never committed", () => {
    const ignore = readFileSync(join(root, ".gitignore"), "utf8").split("\n");
    expect(ignore).toContain("/runtime/");
    expect(ignore).toContain("/helper/");
  });

  test("build-helper builds into helper/, ad hoc unless a signing identity is given", () => {
    expect(buildArgs(parse([]))).toEqual(["--out", HELPER_DIR]);
    expect(buildArgs(parse(["--sign", "Developer ID Application: X", "--keychain", "/k/release.keychain-db"]))).toEqual(["--out", HELPER_DIR, "--sign", "Developer ID Application: X", "--keychain", "/k/release.keychain-db"]);
    expect(() => parse(["--keychain", "/k"])).toThrow("--sign");
    expect(() => parse(["--sign"])).toThrow("needs a value");
  });
});
