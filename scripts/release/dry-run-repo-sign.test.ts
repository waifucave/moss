// dry-run-repo-sign.ts: a repository tree signed with a throwaway key, on a hand-made unsigned tree.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateRepoKey, stampRelease } from "./linux-repo";
import { dryRunRepoSign } from "./dry-run-repo-sign";

function unsignedTree(): string {
  const dir = mkdtempSync(join(tmpdir(), "moss-dry-run-repo-test-"));
  mkdirSync(join(dir, "apt", "dists", "stable"), { recursive: true });
  writeFileSync(join(dir, "apt", "dists", "stable", "Release"), stampRelease("Origin: MOSS\nSuite: stable\nDate: x\n"));
  mkdirSync(join(dir, "rpm", "stable", "x86_64", "repodata"), { recursive: true });
  writeFileSync(join(dir, "rpm", "stable", "x86_64", "repodata", "repomd.xml"), '<?xml version="1.0"?>\n<repomd><revision>1</revision></repomd>\n');
  return dir;
}

describe("dry-run-repo-sign", () => {
  test("signs a copy with a throwaway key, and the committed key refuses it", async () => {
    const dir = unsignedTree();
    const committed = (await generateRepoKey()).publicKey;
    try {
      const lines = (await dryRunRepoSign(dir, committed)).join("\n");
      expect(lines).toContain("every signature verifies against its public key");
      expect(lines).toContain("the committed public key refuses them");
      expect(lines).toContain("a changed Release is refused (stable)");
      expect(lines).not.toMatch(/PRIVATE|BEGIN/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("the input tree is left unsigned", async () => {
    const dir = unsignedTree();
    try {
      await dryRunRepoSign(dir);
      expect(Bun.file(join(dir, "apt", "dists", "stable", "InRelease")).size).toBe(0);
      expect(Bun.file(join(dir, "moss-archive-keyring.asc")).size).toBe(0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("a folder that is missing is refused", async () => {
    await expect(dryRunRepoSign(join(tmpdir(), "moss-dry-run-repo-nothing-here"))).rejects.toThrow(/doesn't exist/);
  });
});
