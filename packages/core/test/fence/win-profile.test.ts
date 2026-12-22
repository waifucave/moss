import { expect, test } from "bun:test";
import { join } from "node:path";
import { runHelper, runProfile } from "../../src/fence/win-profile";

test("the profile worker reports a launch failure without running a different command", async () => {
  const absent = join(import.meta.dir, "absent-profile-launcher.exe");
  const result = await runProfile(absent, ["profile", "status"], {}, 5_000);
  expect(result.code).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toBe("The Windows profile operation failed.");
});

test("a reused profile worker returns each call's own result, including concurrent callers", async () => {
  const absent = join(import.meta.dir, "absent-profile-launcher.exe");
  const check = () => runProfile(absent, ["profile", "status"], {}, 5_000);
  const first = await check();
  const results = await Promise.all([check(), check()]);
  expect(results).toEqual([first, first]);
  expect(await check()).toEqual(first);
  expect(first.code).toBe(1);
});

test("the helper worker runs a program to its end: its exit code, its output, what it was sent, and its own environment", async () => {
  const bun = process.execPath;
  const said = await runHelper([bun, "-e", "process.stdout.write(`${await Bun.stdin.text()} ${process.env.HELPER_WORD}`); process.stderr.write('aside'); process.exit(7)"],
    { env: { ...(process.env as Record<string, string>), HELPER_WORD: "there" }, stdin: "hello", timeoutMs: 20_000 });
  expect(said).toEqual({ code: 7, stdout: "hello there", stderr: "aside" });
});

test("helpers asked at once each get their own answer, a start that fails is code 1 with a reason, and one past its time is ended", async () => {
  const bun = process.execPath;
  const say = (word: string, ms: number) => runHelper([bun, "-e", `await Bun.sleep(${ms}); process.stdout.write("${word}")`], { timeoutMs: 20_000 });
  const [a, b, absent, late] = await Promise.all([
    say("a", 200), say("b", 0),
    runHelper([join(import.meta.dir, "absent-helper.exe")], { timeoutMs: 5_000 }),
    runHelper([bun, "-e", "await Bun.sleep(60_000)"], { timeoutMs: 700 }),
  ]);
  expect([a.stdout, b.stdout]).toEqual(["a", "b"]);
  expect(absent.code).toBe(1);
  expect(absent.stderr).not.toBe("");
  expect(late.code).not.toBe(0);
  expect((await say("again", 0)).stdout).toBe("again");
});
