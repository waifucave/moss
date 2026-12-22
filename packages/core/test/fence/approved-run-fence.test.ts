// A bot's command the person allowed (lane M16, bots/approved-run.ts), run on the real sandbox of each system: it writes
// inside the bot's own folder and is refused outside its reach, as the bot's own Bash is. macOS (Seatbelt) runs on the
// macOS job (darwinDescribe), Linux (bubblewrap) where bwrap works, as fenced-process.test.ts gates its rows; Windows runs
// with MOSS_WIN_FENCE_E2E=1, as the other Windows fence rows do. It writes only dummy files in folders of its own.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Caller, Os } from "@waifucave/moss-protocol";
import { MossFence } from "../../src/fence/fence";
import { fencedSpawner } from "../../src/fence/fenced-process";
import { botSandboxSettings } from "../../src/fence/sandbox-settings";
import { botSandbox } from "../../src/runtime-sdk/turn-loop/driver";
import { approvedRunFence, approvedRunner, type ApprovedRunJob } from "../../src/bots/approved-run";
import { botPaths } from "../../src/bots/paths";
import { darwinDescribe } from "../helpers/darwin-only";

const linuxBwrap = process.platform === "linux" && existsSync("/usr/bin/bwrap")
  && Bun.spawnSync(["/usr/bin/bwrap", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--unshare-net", "--unshare-pid", "/bin/true"]).exitCode === 0;
const windows = process.platform === "win32" && process.env.MOSS_WIN_FENCE_E2E === "1";
/** Each run's own bound: generous, as a loaded CI runner takes seconds per command. */
const RUN_BOUND_MS = 120_000;

const BOT = "m16bot";
const caller = (session: string): Extract<Caller, { kind: "session" }> => ({ kind: "session", sessionId: session, sessionKind: "bot", bot: BOT });
const job = (cwd: string, command: string, tool: ApprovedRunJob["tool"] = "Bash"): ApprovedRunJob => ({
  sessionId: "b_m16bot", bot: BOT, taskId: `apr_${Math.random().toString(16).slice(2, 14).padEnd(12, "0")}`, callId: "call_m16", tool, command, cwd, timeoutMs: RUN_BOUND_MS, signal: new AbortController().signal,
});

/** The macOS and Linux row: the same run on each system's own sandbox. */
function writesInsideRefusedOutside(here: Os): void {
  test("it writes in the bot's own folder and is refused in the home outside its reach at ask-risky", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-apr-")));
    try {
      const home = join(root, "home"), moss = join(home, ".moss"), temp = join(root, "tmp");
      const paths = botPaths(moss, BOT);
      for (const d of [join(moss, "settings"), join(moss, "run"), paths.scratch, paths.root, join(home, "project"), temp]) mkdirSync(d, { recursive: true });
      const fence = new MossFence({ os: here, home, mossHome: moss, temp });
      // The reach the bot's own Bash is drawn with at ask-risky (the daemon's `sandboxOf`, then its floors).
      const reach = botSandbox(botSandboxSettings(fence.forCaller(caller("b_m16bot")).policy(), { mossHome: moss, userHome: home, level: "ask-risky", ownFolders: [paths.scratch, paths.root], os: here, pathFolders: [] }), { userHome: home, os: here });
      const runner = approvedRunner({
        spawner: async (j) => ({ spawner: fencedSpawner({ fence: (await approvedRunFence(fence, reach, () => undefined, here, { signal: j.signal })).fence }) }),
        mossHome: moss, userHome: home, os: here, caller: (j) => caller(j.sessionId),
      });
      const inside = await runner.run(job(paths.scratch, "echo in > inside.txt"));
      expect(inside).toMatchObject({ kind: "exited", code: 0 });
      expect(readFileSync(join(paths.scratch, "inside.txt"), "utf8")).toBe("in\n");
      const outside = await runner.run(job(paths.scratch, `echo out > '${join(home, "project", "outside.txt")}'`));
      expect(outside.kind).toBe("exited");
      expect(outside.code).not.toBe(0);
      expect(existsSync(join(home, "project", "outside.txt"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, RUN_BOUND_MS * 3);
}

darwinDescribe("macos: a command the person allowed, on the real sandbox", () => writesInsideRefusedOutside("macos"));

describe.skipIf(!linuxBwrap)("linux: a command the person allowed, on the real sandbox", () => writesInsideRefusedOutside("linux"));

describe.skipIf(!windows)("windows: a command the person allowed, on the real sandbox (the standard user's own task)", () => {
  const home = process.env.USERPROFILE ?? "C:\\Users\\nobody";
  const moss = join(home, ".moss-m16");
  const paths = botPaths(moss, BOT);
  const outsideDir = join(home, "m16-outside");
  beforeAll(() => {
    for (const d of [moss, outsideDir]) rmSync(d, { recursive: true, force: true });
    for (const d of [paths.scratch, paths.root, join(moss, "run"), outsideDir]) mkdirSync(d, { recursive: true });
  });
  afterAll(() => {
    for (const d of [moss, outsideDir]) { try { rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }); } catch { /* still held */ } }
  });

  test("it writes in the bot's own folder and is refused in a folder outside its reach, in Bash and in PowerShell", async () => {
    const fence = new MossFence({ home, mossHome: moss });
    const pol = fence.forCaller(caller("b_m16bot")).policy();
    // The settings the bot's own Bash and PowerShell get there (win-shell-tools' `sandbox`): its own folder as the root.
    const sandbox = botSandbox({ filesystem: { allowWrite: [paths.scratch], denyWrite: [...pol.denyWrite], denyRead: [...pol.denyRead] } }, { userHome: home, os: "windows" });
    const runner = approvedRunner({
      spawner: () => fencedSpawner({ fence }), mossHome: moss, userHome: home, os: "windows",
      caller: (j) => caller(j.sessionId), windows: () => ({ sandbox }),
    });
    const inside = await runner.run(job(paths.scratch, "echo in > inside.txt"));
    expect(inside).toMatchObject({ kind: "exited", code: 0 });
    expect(existsSync(join(paths.scratch, "inside.txt"))).toBe(true);
    const outside = await runner.run(job(paths.scratch, `echo out > '${join(outsideDir, "a.txt").replace(/\\/g, "/")}'`));
    expect(outside.kind).toBe("exited");
    expect(outside.code).not.toBe(0);
    expect(existsSync(join(outsideDir, "a.txt"))).toBe(false);
    const ps = await runner.run(job(paths.scratch, `try { Set-Content -LiteralPath '${join(outsideDir, "b.txt")}' -Value out -ErrorAction Stop; exit 0 } catch { exit 5 }`, "PowerShell"));
    expect(ps.kind).toBe("exited");
    expect(ps.code).not.toBe(0);
    expect(existsSync(join(outsideDir, "b.txt"))).toBe(false);
  }, RUN_BOUND_MS * 4);
});
