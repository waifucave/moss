// A Windows background job's write grants through the real pieces (lane MR4): the core's own shell tool starts the job
// (`fence/win-shell-tools.ts`, ids `win_bg_<hex>`), and the mount wiring (`mountWiring`, os windows) keeps the grants
// settled for its command until the job itself ends, however it ends. The spawner here is a stand-in that takes the
// grants as the fence's lease hook does and runs until told (or stopped); no process is started.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { answerWindowsTask, setWindowsBackgroundWatch, windowsBackgroundOf, windowsShellTools } from "../../src/fence/win-shell-tools";
import type { FencedRun, FencedSpawner } from "../../src/fence/spawn";
import { setMountSwitchForTest } from "../../src/mount/engine-mounts";
import { mountWiring } from "../../src/mount/engine-wiring";
import { EngineGrants } from "../../src/mount/grants";

const S = "s1";
const BOT = { kind: "session", sessionId: S, sessionKind: "bot", bot: "luna" } as Extract<Caller, { kind: "session" }>;
const cmd = "echo hi > home/Beta/project/x";
const dirs: string[] = [];
afterEach(() => {
  setWindowsBackgroundWatch(undefined);
  setMountSwitchForTest(undefined);
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup() {
  setMountSwitchForTest({ windows: true });
  const moss = realpathSync(mkdtempSync(join(tmpdir(), "moss-mr4-")));
  dirs.push(moss);
  const wiring = mountWiring({
    os: "windows", mossHome: moss,
    manager: { folders: () => ["Beta"], sessionsOf: () => [S], prepare: async () => [], attach: () => {}, commandFailed: () => {}, tell: () => {} },
    tree: { mountReach: () => { throw new Error("not reached"); } },
    callerOf: () => undefined,
  });
  const writes = wiring.writes;
  const key = EngineGrants.key(S, "t1", cmd);
  const settle = () => writes.grants.settle(key, [{ id: "mg_1", session: S, computer: "Beta", folder: "home/Beta/project", expiresAt: Date.now() + 15 * 60_000 }]);
  const ends: (() => void)[] = [];
  const spawner: FencedSpawner = {
    available: true,
    run: (r: FencedRun) => new Promise((resolve) => {
      // The fence's lease hook: the grants settled for this very command are taken for the run.
      wiring.takeGrants(S, r.command);
      const done = () => resolve({ kind: "exited", code: r.signal?.aborted === true ? 1 : 0, stdout: "", stderr: "", shell: "git-bash" });
      ends.push(done);
      r.signal?.addEventListener("abort", done);
    }),
  };
  const tools = Object.fromEntries(windowsShellTools({
    spawner, caller: BOT, kind: "bot", cwd: () => moss, sandbox: () => ({}), userHome: moss, temp: moss, mossHome: moss, wake: async () => {},
  }).map((t) => [t.name, t]));
  /** The driver's two hooks around the call. */
  const call = async (input: Record<string, unknown>) => {
    settle();
    const r = await tools.Bash!.run(input);
    await writes.after({ session: S, toolUseId: "t1", command: cmd, result: r.text });
    return r;
  };
  const live = () => writes.grants.liveOf(key).length > 0;
  return { writes, call, ends, live };
}

describe("a Windows background job's write grants, from the shell tool to the mount wiring", () => {
  test("held after the call returned, while the job runs; let go when the job exits", async () => {
    const { writes, call, ends, live } = setup();
    const r = await call({ command: cmd, run_in_background: true });
    expect(r.text).toContain("Command running in the background with ID: win_bg_");
    expect(windowsBackgroundOf(S)).toHaveLength(1);
    expect(live()).toBe(true);
    expect(writes.held).toBe(1);
    ends[0]!();
    await Bun.sleep(20);
    expect(live()).toBe(false);
    expect(writes.held).toBe(0);
  });

  test("let go when TaskStop stops the job", async () => {
    const { writes, call, live } = setup();
    const r = await call({ command: cmd, run_in_background: true });
    const id = /win_bg_[0-9a-f]{8}/.exec(r.text)![0];
    expect(live()).toBe(true);
    expect((await answerWindowsTask(S, "TaskStop", { task_id: id }))?.isError).toBe(false);
    await Bun.sleep(20);
    expect(live()).toBe(false);
    expect(writes.held).toBe(0);
  });

  test("a foreground command lets go at its end, as before", async () => {
    const { writes, call, ends, live } = setup();
    const p = call({ command: cmd });
    await Bun.sleep(20);
    expect(live()).toBe(true);
    ends[0]!();
    await p;
    expect(live()).toBe(false);
    expect(writes.held).toBe(0);
  });

  test("let go with the session", async () => {
    const { writes, call, ends, live } = setup();
    await call({ command: cmd, run_in_background: true });
    expect(live()).toBe(true);
    await writes.dropSession(S);
    expect(live()).toBe(false);
    ends[0]!();
  });
});
