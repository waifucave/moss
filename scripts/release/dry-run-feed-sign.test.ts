// dry-run-feed-sign.ts: the update files of a release folder signed with a throwaway key, on a fixture folder.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expectedArtifacts, RELEASE_OSES } from "./artifacts";
import { writeReleaseFixture } from "./fixture";
import { dryRunFeedSign, main } from "./dry-run-feed-sign";

const ROOT = join(import.meta.dir, "..", "..");
const version = (JSON.parse(readFileSync(join(ROOT, "apps", "desktop", "package.json"), "utf8")) as { version: string }).version;

function folder(channel: "latest" | "beta" = "latest"): string {
  const dir = mkdtempSync(join(tmpdir(), "moss-dry-run-feed-"));
  writeReleaseFixture(dir, version, channel);
  return dir;
}

describe("dry-run-feed-sign", () => {
  test("signs every update file with a throwaway key and checks each signature", () => {
    const dir = folder();
    try {
      const lines = dryRunFeedSign(version, "latest", [dir]);
      const feeds = RELEASE_OSES.flatMap((os) => expectedArtifacts(version, os, "latest")).filter((n) => n.endsWith(".yml")).length;
      expect(lines[0]).toContain(`ok: `);
      expect(lines[0]).toMatch(/\d+ update files/);
      expect(Number(/(\d+) update files/.exec(lines[0]!)![1])).toBeGreaterThanOrEqual(feeds);
      expect(lines.join("\n")).toContain("fails for a changed file");
      expect(lines.join("\n")).not.toMatch(/PRIVATE|BEGIN/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("the beta channel's folder is signed too", () => {
    const dir = folder("beta");
    try { expect(dryRunFeedSign(version, "beta", [dir])[0]).toContain("(beta)"); } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("an empty folder is refused with what is missing", () => {
    const dir = mkdtempSync(join(tmpdir(), "moss-dry-run-feed-"));
    try { expect(() => dryRunFeedSign(version, "latest", [dir])).toThrow(/is missing/); } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("main: no --from is refused", () => {
    expect(main([], ROOT)).toBe(1);
  });
});

describe("a file the release doesn't hold, in several builds' folders", () => {
  test("is not a problem (electron-builder's builder-debug.yml is in every build's artifact)", () => {
    const a = folder();
    const b = mkdtempSync(join(tmpdir(), "moss-dry-run-feed-"));
    const c = mkdtempSync(join(tmpdir(), "moss-dry-run-feed-"));
    try {
      for (const d of [b, c]) writeFileSync(join(d, "builder-debug.yml"), "x: 1\n");
      expect(dryRunFeedSign(version, "latest", [a, b, c])[0]).toContain("ok: ");
    } finally { for (const d of [a, b, c]) rmSync(d, { recursive: true, force: true }); }
  });
});
