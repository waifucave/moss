import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { uploadPlan, uploadTransport } from "./linux-repo";

test("the published indexes follow the packages and the files they describe", () => {
  const dir = mkdtempSync(join(tmpdir(), "repo-order-"));
  try {
    const files = ["apt/dists/stable/InRelease", "apt/dists/stable/main/binary-amd64/Packages", "apt/pool/main/moss.deb",
      "rpm/stable/x86_64/repodata/repomd.xml", "rpm/stable/x86_64/repodata/xyz-primary.xml.gz", "rpm/stable/x86_64/packages/moss.rpm"];
    for (const key of files) {
      mkdirSync(dirname(join(dir, key)), { recursive: true });
      writeFileSync(join(dir, key), "fixture");
    }
    const keys = uploadPlan(dir).map(p => p.key);
    expect(keys).toHaveLength(files.length);
    for (const offset of [0, 3]) {
      expect(keys.indexOf(files[offset + 2]!)).toBeLessThan(keys.indexOf(files[offset + 1]!));
      expect(keys.indexOf(files[offset + 1]!)).toBeLessThan(keys.indexOf(files[offset]!));
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a real-sized package switches the whole upload away from Wrangler's 300 MiB limit", () => {
  expect(uploadTransport([10, 300 * 1024 ** 2])).toBe("wrangler");
  expect(uploadTransport([10, 1_740_000_000])).toBe("multipart");
});
