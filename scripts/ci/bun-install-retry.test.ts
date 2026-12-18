// scripts/ci/bun-install-retry.sh: `bun install` tried again only when the package registry failed (a 404, a 5xx, a timeout in bun's own output); every other failure ends at once with bun's exit.
// The command run is a fake (BUN_INSTALL_RETRY_CMD) and the pause is 0 (BUN_INSTALL_RETRY_PAUSE).
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const script = join(import.meta.dir, "bun-install-retry.sh");
const dir = mkdtempSync(join(tmpdir(), "bun-install-retry-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A fake `bun install` that answers each call from `answers` (the last one repeats): its stdout and its exit code. Calls are counted in a file. */
function fake(name: string, answers: { out: string; code: number }[]): string {
  const file = join(dir, name);
  const counter = join(dir, `${name}.count`);
  writeFileSync(counter, "0");
  const cases = answers.map((a, i) => `  ${i + 1}) printf '%s\\n' ${JSON.stringify(a.out)}; exit ${a.code};;`).join("\n");
  writeFileSync(file, `#!/bin/sh\nn=$(($(cat ${counter}) + 1)); echo $n > ${counter}\ncase $n in\n${cases}\n  *) printf '%s\\n' ${JSON.stringify(answers[answers.length - 1]!.out)}; exit ${answers[answers.length - 1]!.code};;\nesac\n`);
  chmodSync(file, 0o755);
  return file;
}
const calls = (name: string): number => Number(readFileSync(join(dir, `${name}.count`), "utf8"));
function run(cmd: string, args: string[] = ["--frozen-lockfile"]): { code: number; out: string } {
  const r = Bun.spawnSync(["bash", script, ...args], { env: { PATH: process.env.PATH ?? "", BUN_INSTALL_RETRY_CMD: cmd, BUN_INSTALL_RETRY_PAUSE: "0", SECRET_TOKEN_FOR_TEST: "dummy123" }, stdout: "pipe", stderr: "pipe" });
  return { code: r.exitCode ?? -1, out: `${r.stdout.toString()}${r.stderr.toString()}` };
}
const NOT_FOUND = "error: failed to download @waifucave/clover-agent-sdk@0.0.107: 404 Not Found";

describe("bun install, tried again when the registry fails", () => {
  test("a 404 then success retries and says so", () => {
    const cmd = fake("a404", [{ out: NOT_FOUND, code: 1 }, { out: "done", code: 0 }]);
    const r = run(cmd);
    expect(r.code).toBe(0);
    expect(calls("a404")).toBe(2);
    expect(r.out).toContain("bun-install-retry: failed (exit 1) on try 1 of 3");
    expect(r.out).toContain("bun-install-retry: worked on try 2");
    expect(r.out).not.toContain("dummy123");
  });

  test("a lockfile error fails at once, with bun's own exit", () => {
    const cmd = fake("lock", [{ out: "error: lockfile had changes, but lockfile is frozen", code: 7 }, { out: "done", code: 0 }]);
    const r = run(cmd);
    expect(r.code).toBe(7);
    expect(calls("lock")).toBe(1);
    expect(r.out).not.toContain("bun-install-retry:");
  });

  test("three 404s fail with the last exit", () => {
    const cmd = fake("three", [{ out: NOT_FOUND, code: 1 }, { out: NOT_FOUND, code: 1 }, { out: NOT_FOUND, code: 9 }]);
    const r = run(cmd);
    expect(r.code).toBe(9);
    expect(calls("three")).toBe(3);
    expect(r.out).toContain("failed (exit 9) on try 3 of 3");
  });

  test("a 5xx and a timeout are tried again; a version that merely looks like a status is not", () => {
    for (const [name, line] of [["f503", "error: failed to download @a/b@1.0.0: 503 Service Unavailable"], ["ftime", "error: failed to resolve @a/b@1.0.0: ETIMEDOUT"]] as const) {
      const r = run(fake(name, [{ out: line, code: 1 }, { out: "ok", code: 0 }]));
      expect([name, r.code, calls(name)]).toEqual([name, 0, 2]);
    }
    const plain = run(fake("ver", [{ out: "error: failed to download @a/b@0.0.507: integrity check failed", code: 1 }, { out: "ok", code: 0 }]));
    expect(plain.code).toBe(1);
    expect(calls("ver")).toBe(1);
  });

  test("the arguments reach the command", () => {
    const file = join(dir, "args");
    writeFileSync(join(dir, "echo-args"), `#!/bin/sh\necho "$@" > ${file}\n`);
    chmodSync(join(dir, "echo-args"), 0o755);
    expect(run(join(dir, "echo-args"), ["--frozen-lockfile", "--ignore-scripts"]).code).toBe(0);
    expect(readFileSync(file, "utf8").trim()).toBe("--frozen-lockfile --ignore-scripts");
  });
});
