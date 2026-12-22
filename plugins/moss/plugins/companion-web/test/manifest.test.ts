// moss.json against lane B's validator, and the host half's handler against B's CompanionHandler type.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { type CompanionHandler, validateManifest } from "@waifucave/moss-plugin-sdk";

import * as host from "../host/index";

// A compile-time check: the `companions` entry's handler is lane B's CompanionHandler.
host.companion satisfies CompanionHandler;

const root = join(import.meta.dir, "..");

describe("moss.json", () => {
  test("is valid for lane B's validator, as a bundled child of moss", () => {
    const report = validateManifest(readFileSync(join(root, "moss.json"), "utf8"), { parent: { id: "moss", namespace: "moss" }, bundled: true, folderName: "companion-web" });
    expect(report.issues).toEqual([]);
    expect(report.ok).toBe(true);
  });

  test("its companions entry names a handler the host half exports, and it runs on the main", () => {
    const manifest = JSON.parse(readFileSync(join(root, "moss.json"), "utf8")) as { host: { start: string }; contributes: { companions: { handler: string }[] } };
    for (const entry of manifest.contributes.companions) expect(typeof (host as Record<string, unknown>)[entry.handler]).toBe("object");
    expect(manifest.host.start).toBe("main");
  });
});

describe("the test run", () => {
  test("gives each test file that ends libdatachannel with cleanup() its own process", () => {
    // A second file's peers, started after another file's cleanup() in one process, never got past DTLS on Windows.
    const users = ["browser.test.ts", "e2e.test.ts"].filter((f) => /\bcleanup\(\)/.test(readFileSync(join(root, "test", f), "utf8")));
    expect(users).toHaveLength(2);
    const scripts = (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { scripts: { test: string } }).scripts;
    expect(scripts.test).toBe("bun scripts/run-tests.ts");
    expect(readFileSync(join(root, "scripts", "run-tests.ts"), "utf8")).toContain("Bun.spawnSync");
  });
});
