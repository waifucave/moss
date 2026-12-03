// The plugin hook runner's exit-code protocol as it runs on the platform under test: exit 0 is ok, exit 2 is blocked with its stderr as the reason, any other
// exit is an error, and a command that cannot be started is an error and never a throw. On Windows this runs in the windows fence unit job, where it also says
// which `sh` the runner's spawn found (the runner starts `sh -c <command>`).
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { HookRunner, type HookEventPayload, type HookSpec } from "../../src/plugins/hook-runner";

const payload: HookEventPayload = { event: "pre-tool", sessionId: "sess-1", pluginId: "demo", ts: 1234 };
const spec = (command: string): HookSpec => ({ pluginId: "demo", command, cwd: mkdtempSync(join(tmpdir(), "moss-hook-exit-")) });
const say = (fact: string, value: unknown) => console.log(`[hk] ${fact}: ${String(value)}`);

describe("the plugin hook runner's exit codes", () => {
  test("which sh the spawn finds", () => {
    const found = Bun.which("sh");
    say("sh on the PATH", found ?? "none");
    expect(typeof found === "string" || found === null).toBe(true);
  });

  test("exit 0 is ok and keeps its stdout", async () => {
    const r = await new HookRunner().run(spec("echo hello-out"), payload);
    say("exit 0", `${r.status} / ${JSON.stringify(r.stdout.trim())}`);
    expect(r.status).toBe("ok");
    expect(r.stdout.trim()).toBe("hello-out");
  });

  test("exit 2 is blocked, with the stderr as the reason", async () => {
    const r = await new HookRunner().run(spec("echo not-allowed 1>&2; exit 2"), payload);
    say("exit 2", `${r.status} / ${JSON.stringify(r.reason)}`);
    expect(r.status).toBe("blocked");
    expect(r.reason).toBe("not-allowed");
  });

  test("another exit is an error", async () => {
    const r = await new HookRunner().run(spec("echo boom 1>&2; exit 1"), payload);
    say("exit 1", `${r.status} / ${JSON.stringify(r.reason)}`);
    expect(r.status).toBe("error");
  });

  test("the hook reads the event on its stdin", async () => {
    const r = await new HookRunner().run(spec("cat"), payload);
    say("stdin", `${r.status} / ${JSON.stringify(r.stdout).slice(0, 90)}`);
    expect(r.status).toBe("ok");
    expect(JSON.parse(r.stdout).event).toBe("pre-tool");
  });

  test("a command that cannot be started is a result, not a throw, with the PATH as the hook's own", async () => {
    const saved = process.env.PATH;
    // Measured, not asserted: the same exit-2 hook where nothing named sh can be found on the PATH.
    process.env.PATH = [join(tmpdir(), "no-such-folder-moss-hook")].join(delimiter);
    try {
      const r = await new HookRunner().run(spec("exit 2"), payload);
      say("exit 2 with no PATH entry that holds sh", `${r.status} / ${JSON.stringify(r.reason ?? "").slice(0, 120)}`);
      expect(["ok", "blocked", "error", "timeout"]).toContain(r.status);
    } finally { process.env.PATH = saved; }
  });
});
