// On Windows a plugin hook runs in Git for Windows' bash (the shell MOSS finds in its two fixed places), whether or not a `sh` is on the PATH: an exit-2 hook blocks with
// its stderr as the reason, an exit-0 hook answers, and the event arrives on its stdin. Runs only on Windows.
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HookRunner, hookCommandFor, type HookEventPayload, type HookSpec } from "../../src/plugins/hook-runner";

const windows = process.platform === "win32";
const payload: HookEventPayload = { event: "pre-tool", sessionId: "sess-w", pluginId: "demo", ts: 1 };
const spec = (command: string): HookSpec => ({ pluginId: "demo", command, cwd: mkdtempSync(join(tmpdir(), "moss-hook-win-")) });
const say = (fact: string, value: unknown) => console.log(`[hw] ${fact}: ${String(value)}`);
/** The PATH with every folder that holds an `sh` taken out. */
const pathWithoutSh = (): string => (process.env.PATH ?? "").split(";").filter((d) => d !== "" && !Bun.file(join(d, "sh.exe")).size).join(";");

describe.skipIf(!windows)("a plugin hook on Windows runs in Git for Windows' bash", () => {
  test("the shell MOSS names is bash.exe by a full path (or the report says there is none)", () => {
    const how = hookCommandFor("exit 2");
    say("the hook's argv", JSON.stringify(how.cmd).slice(0, 160));
    say("fell back to the command prompt", how.fellBack);
    expect(how.fellBack, "Git for Windows' bash isn't where MOSS looks on this runner").toBe(false);
    expect(how.cmd[0]!.toLowerCase().endsWith("bash.exe")).toBe(true);
  });

  test("with no sh on the PATH, an exit-2 hook still blocks with its reason; exit 0 answers; the event is on its stdin", async () => {
    const saved = process.env.PATH;
    process.env.PATH = pathWithoutSh();
    try {
      say("sh on the PATH during the rows", Bun.which("sh") ?? "none");
      const blocked = await new HookRunner().run(spec("echo not-allowed 1>&2; exit 2"), payload);
      say("exit 2", `${blocked.status} / ${JSON.stringify(blocked.reason)}`);
      expect(blocked.status).toBe("blocked");
      expect(blocked.reason).toBe("not-allowed");
      const ok = await new HookRunner().run(spec("cat"), payload);
      say("exit 0 with the event on stdin", `${ok.status} / ${JSON.stringify(ok.stdout).slice(0, 90)}`);
      expect(ok.status).toBe("ok");
      expect(JSON.parse(ok.stdout).event).toBe("pre-tool");
    } finally { process.env.PATH = saved; }
  });
});
