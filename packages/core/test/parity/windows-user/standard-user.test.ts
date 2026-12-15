// Control rows for lead L13's standard-user folder (parity.yml, "parity · windows (standard user)"): the job runs as a plain local user, not an
// administrator, without Developer Mode, which is what an ordinary Windows person is. The rows below are environment checks.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ADMINISTRATORS = "S-1-5-32-544";
const HIGH_INTEGRITY = "S-1-16-12288";

function run(cmd: string[]): { code: number; out: string } {
  const r = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "pipe" });
  return { code: r.exitCode ?? -1, out: `${r.stdout.toString()}${r.stderr.toString()}` };
}

describe.skipIf(process.platform !== "win32")("parity control · windows standard user", () => {
  test("this user is not an administrator", () => {
    const groups = run(["whoami", "/groups", "/fo", "csv", "/nh"]);
    expect(groups.code).toBe(0);
    const sids = [...groups.out.matchAll(/S-1-[\d-]+/g)].map((m) => m[0]);
    // `net session` needs an elevated administrator: a standard user is refused (error 5, "Access is denied").
    const session = run(["net", "session"]);
    console.log(`[parity] standard user: ${process.env.USERNAME ?? "?"}, ${sids.length} group SIDs, administrators group: ${sids.includes(ADMINISTRATORS)}, high integrity: ${sids.includes(HIGH_INTEGRITY)}, net session exit ${session.code}`);
    expect(sids).not.toContain(ADMINISTRATORS);
    expect(sids).not.toContain(HIGH_INTEGRITY);
    expect(session.code).not.toBe(0);
  });

  test("a plain file symlink is refused for this user (EPERM)", () => {
    // The precondition of the run-home rows: without Developer Mode a standard user may not make a file symlink.
    const dir = mkdtempSync(join(tmpdir(), "parity-symlink-"));
    try {
      const target = join(dir, "target.txt");
      writeFileSync(target, "x");
      let code = "none";
      try {
        symlinkSync(target, join(dir, "link.txt"), "file");
      } catch (e) {
        code = String((e as NodeJS.ErrnoException).code);
      }
      console.log(`[parity] standard user: a file symlink gave ${code}`);
      expect(code).toBe("EPERM");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
