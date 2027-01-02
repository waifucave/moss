import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runHelper, runProfile, startBeside } from "../../src/fence/win-profile";
import { sha256Hex } from "../../src/plugin-host/run-file";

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
  // With the system's code: what the caller waits for and asks again (a file another program holds) is told from a program that isn't there.
  expect([absent.notStarted, a.notStarted, late.notStarted]).toEqual(["ENOENT", undefined, undefined]);
  expect(late.code).not.toBe(0);
  // Only the one that ran out of time says so: a failure is a failure.
  expect([a.timedOut, absent.timedOut, late.timedOut]).toEqual([undefined, undefined, true]);
  expect((await say("again", 0)).stdout).toBe("again");
});

test("a helper's end is its own exit: its whole output comes back while another program still holds its pipes open", async () => {
  const bun = process.execPath;
  // It writes more than one pipe's worth, leaves a program behind that has its output, and ends.
  const left = `Bun.spawn([process.execPath, "-e", "await Bun.sleep(8_000)"], { stdin: "ignore", stdout: "inherit", stderr: "inherit" }).unref();`;
  const from = Date.now();
  const r = await runHelper([bun, "-e", `${left} await Bun.write(Bun.stdout, "x".repeat(300_000) + "end"); process.exit(3)`], { timeoutMs: 20_000 });
  expect(Date.now() - from).toBeLessThan(6_000);
  expect([r.code, r.stdout.length, r.stdout.slice(-3)]).toEqual([3, 300_003, "end"]);
}, 20_000);

/** A program kept beside the main thread, and all that is told of it, in order. */
function beside(script: string, o: { cmd?: string; checks?: { path: string; sha256: string }[] } = {}) {
  const told: string[] = [];
  let pid = 0;
  const child = startBeside({ cmd: [o.cmd ?? process.execPath, "-e", script], env: { ...(process.env as Record<string, string>), HOST_WORD: "there" }, checks: o.checks ?? [] }, {
    pid: (p) => { pid = p; told.push("runs"); }, failed: (why) => told.push(`failed: ${why}`), line: (l) => told.push(l), exited: () => told.push("ended"),
  });
  const until = async (word: string) => { for (let i = 0; i < 400 && !told.some((t) => t.startsWith(word)); i++) await Bun.sleep(25); expect(told.map((t) => t.slice(0, word.length))).toContain(word); };
  return { told, child, until, pid: () => pid };
}

test("a program kept beside the main thread: it runs, its lines come, one is ended without the other, and its own end is told once", async () => {
  const a = beside("console.log(`a ${process.env.HOST_WORD} ${process.pid}`); setInterval(() => {}, 1000)");
  const b = beside("console.log('b'); setInterval(() => {}, 1000)");
  await Promise.all([a.until("a there"), b.until("b")]);
  expect(a.told).toEqual(["runs", `a there ${a.pid()}`]);
  a.child.kill("SIGTERM");
  await a.until("ended");
  expect(b.told).toEqual(["runs", "b"]);
  // Ended before anybody heard that it runs: it goes all the same.
  const c = beside("setInterval(() => {}, 1000)");
  c.child.kill("SIGKILL");
  await c.until("ended");
  expect(c.told).toEqual(["runs", "ended"]);
  const d = beside("console.log('last words')");
  await d.until("ended");
  await d.until("last words");
  b.child.kill("SIGTERM");
  await b.until("ended");
  expect([a, b, c, d].map((x) => x.told.filter((t) => t === "ended").length)).toEqual([1, 1, 1, 1]);
}, 40_000);

test("a program that isn't there, and one whose file changed, don't start, and say why", async () => {
  const none = beside("", { cmd: join(import.meta.dir, "absent-host.exe") });
  await none.until("failed: ");
  const file = join(mkdtempSync(join(tmpdir(), "moss-beside-")), "host.js");
  writeFileSync(file, "changed\n");
  const other = beside("console.log('ran')", { checks: [{ path: file, sha256: sha256Hex("as written\n") }] });
  await other.until("failed: the plugin host: ");
  await Bun.sleep(200);
  expect([none.told.length, other.told.length]).toEqual([1, 1]);
}, 40_000);
