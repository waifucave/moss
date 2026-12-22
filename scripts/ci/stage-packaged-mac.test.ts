// scripts/ci/stage-packaged-mac.ts: every staged binary is signed ad hoc with the release's identifier, options and
// entitlements (scripts/release/lib.ts RESOURCE_BINARIES), never with an identity.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { RESOURCE_BINARIES } from "../release/lib";
import { adhocSignArgs } from "./stage-packaged-mac";

test("each staged binary is signed ad hoc under the release's identifier, options and entitlements", () => {
  const args = adhocSignArgs("/s/daemon", "/repo");
  expect(args.map((a) => a[a.length - 1])).toEqual(RESOURCE_BINARIES.map((b) => join("/s/daemon", b.file)));
  for (const [i, b] of RESOURCE_BINARIES.entries()) {
    const a = args[i]!;
    expect(a.slice(0, 4)).toEqual(["codesign", "--force", "--sign", "-"]);
    expect(a[a.indexOf("--identifier") + 1]).toBe(b.identifier);
    expect(a[a.indexOf("--options") + 1]).toBe(b.restrict ? "runtime,restrict" : "runtime");
    if (b.entitlements === undefined) expect(a).not.toContain("--entitlements");
    else expect(a[a.indexOf("--entitlements") + 1]).toBe(join("/repo", b.entitlements));
    expect(a).not.toContain("--timestamp");
  }
  expect(args.find((a) => a.includes("com.waifucave.moss.core.mount"))).toBeDefined();
});

test("MOSS Screen.app is signed ad hoc as a bundle (the folder itself), under its own identifier, hardened, with no entitlements", () => {
  const app = adhocSignArgs("/s/daemon", "/repo").find((a) => a.at(-1) === join("/s/daemon", "MOSS Screen.app"))!;
  expect(app).toEqual(["codesign", "--force", "--sign", "-", "--options", "runtime", "--identifier", "com.waifucave.moss.screen", join("/s/daemon", "MOSS Screen.app")]);
});

test("the staging builds the helper's app with the daemon, refuses to go on without it, and checks it in the package gate", () => {
  const text = readFileSync(join(import.meta.dir, "stage-packaged-mac.ts"), "utf8");
  expect(text).toContain('"--require-screen"');
  expect(text).toContain("stageBuilt(");
  expect(text).toContain("chmodStaged(");
});
