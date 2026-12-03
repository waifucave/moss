// Which shell a plugin hook runs in: `sh -c` here, on Windows the shell MOSS's own hooks use (Git for Windows' bash, else the command prompt, which is told once per session).
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HookRunner, hookCommandFor, type HookEventPayload, type HookSpec } from "../../src/plugins/hook-runner";
import { windowsHookShell } from "../../src/fence/spawn";
import { hookShellPathFor } from "../../src/runtime-sdk/hook-shell";

const bashAt = "C:\\Program Files\\Git\\bin\\bash.exe";
const env = { ProgramFiles: "C:\\Program Files", SystemRoot: "C:\\Windows" };
const withBash = () => windowsHookShell(env, (p) => p === bashAt);
const withoutBash = () => windowsHookShell(env, () => false);
const payload = (sessionId: string): HookEventPayload => ({ event: "pre-tool", sessionId, pluginId: "demo", ts: 1 });
const spec = (): HookSpec => ({ pluginId: "demo", command: "exit 2", cwd: mkdtempSync(join(tmpdir(), "moss-hook-shell-")) });

describe("the shell a hook's command runs in", () => {
  test("not Windows: sh -c, never a fallback", () => {
    expect(hookCommandFor("exit 2", "linux", withoutBash)).toEqual({ cmd: ["sh", "-c", "exit 2"], fellBack: false });
    expect(hookCommandFor("exit 2", "darwin", withoutBash)).toEqual({ cmd: ["sh", "-c", "exit 2"], fellBack: false });
  });
  test("Windows with Git for Windows: its bash by its full path, never sh from the PATH", () => {
    expect(hookCommandFor("exit 2", "win32", withBash)).toEqual({ cmd: [bashAt, "-c", "exit 2"], fellBack: false });
  });
  test("Windows without it: the command prompt, said to have fallen back", () => {
    const r = hookCommandFor("exit 2", "win32", withoutBash);
    expect(r.fellBack).toBe(true);
    expect(r.cmd[0]!.toLowerCase()).toContain("cmd.exe");
  });
  test("a fallback is told once per session, and the hook still runs and answers", async () => {
    const told: string[] = [];
    const runner = new HookRunner(undefined, { noBash: (sid) => told.push(sid), shellFor: (c) => ({ cmd: ["sh", "-c", c], fellBack: true }) });
    expect((await runner.run(spec(), payload("s1"))).status).toBe("blocked");
    expect((await runner.run(spec(), payload("s1"))).status).toBe("blocked");
    await runner.run(spec(), payload("s2"));
    expect(told).toEqual(["s1", "s2"]);
  });
  test("no fallback, nothing told", async () => {
    const told: string[] = [];
    const runner = new HookRunner(undefined, { noBash: (sid) => told.push(sid) });
    await runner.run(spec(), payload("s1"));
    expect(told).toEqual([]);
  });
});

describe("the shell named to the runtime for settings-file hooks", () => {
  test("Windows, runtime 0.0.105 or later, with Git for Windows: its bash", () => {
    expect(hookShellPathFor({ runtime: "0.0.105", platform: "win32", windows: withBash })).toBe(bashAt);
    expect(hookShellPathFor({ runtime: "0.0.106", platform: "win32", windows: withBash })).toBe(bashAt);
  });
  test("nothing on an earlier runtime, without bash, or on another system", () => {
    expect(hookShellPathFor({ runtime: "0.0.104", platform: "win32", windows: withBash })).toBeUndefined();
    expect(hookShellPathFor({ runtime: "0.0.105", platform: "win32", windows: withoutBash })).toBeUndefined();
    expect(hookShellPathFor({ runtime: "0.0.105", platform: "linux", windows: withBash })).toBeUndefined();
    expect(hookShellPathFor({ runtime: "unreadable", platform: "win32", windows: withBash })).toBeUndefined();
  });
});
