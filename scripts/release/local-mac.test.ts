import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localGuardCommand, packageLocalApps } from "./local-mac";

test("MOSS waits for the helper and overlaps signing, even if MOSS Code later fails", async () => {
  const events: string[] = [];
  let ready = false;
  let finish!: () => void;
  const signing = new Promise<void>((resolve) => { finish = resolve; });
  const result = packageLocalApps(async () => {
    events.push("code");
    await signing;
    throw new Error("code failed");
  }, () => ready, async () => {
    events.push("moss");
    finish();
    await Bun.sleep(10);
    events.push("moss done");
  });
  expect(events).toEqual(["code"]);
  ready = true;
  await expect(result).rejects.toThrow("code failed");
  expect(events).toEqual(["code", "moss", "moss done"]);
});

test("a missing helper prevents the second build and a second build failure is fatal", async () => {
  const done = async () => {};
  const fail = async () => { throw new Error("moss failed"); };
  await expect(packageLocalApps(done, () => false, fail)).rejects.toThrow("host helper");
  await expect(packageLocalApps(done, () => true, fail)).rejects.toThrow("moss failed");
  await packageLocalApps(done, () => true, done);
});

test.skipIf(process.platform === "win32")("every path reaches the guard once and any failed group fails the scan", () => {
  const dir = mkdtempSync(join(tmpdir(), "local guard "));
  try {
    const guard = join(dir, "check paths");
    writeFileSync(guard, `#!/bin/bash
      [[ "$1" == artifacts ]] || exit 2
      shift
      printf '%s\\n' "$@" > "$$"
      [[ "$1" != "$FAIL" ]]
    `, { mode: 0o755 });
    const files = Array.from({ length: 499 }, (_, i) => `file ${i} * '$`);
    const cmd = localGuardCommand(guard, files);
    for (const fail of ["", files[125]!]) {
      const r = spawnSync(cmd[0]!, cmd.slice(1), { cwd: dir, env: { ...process.env, FAIL: fail } });
      expect(r.status).toBe(fail ? 1 : 0);
      const groups = readdirSync(dir).filter((f) => f !== "check paths");
      expect(groups.length).toBe(4);
      const seen = groups.flatMap((f) => {
        const path = join(dir, f);
        const lines = readFileSync(path, "utf8").trimEnd().split("\n");
        rmSync(path);
        return lines;
      });
      expect(seen.sort()).toEqual([...files].sort());
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
