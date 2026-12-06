// scripts/ci/stage-packaged-mac.ts: every staged binary is signed ad hoc with the release's identifier, options and
// entitlements (scripts/release/lib.ts RESOURCE_BINARIES), never with an identity.
import { expect, test } from "bun:test";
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
