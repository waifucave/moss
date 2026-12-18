// MOSS's own coding agent (the ACP path): its folder's project roots are worked out off the engine's thread at its start,
// so what reads them while the session is put together (a trusted project's deny rules in its Windows shell) asks git
// nothing on the engine's thread.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Options } from "@waifucave/clover-agent-sdk";
import { FakeFence } from "../../contracts/fakes/fence";
import { projectScopeRootFor } from "../../runtime-sdk/run-home-input";
import { MossCodeBackend, type MossCodeDeps } from "../moss-code/backend";

const base = realpathSync(mkdtempSync(join(tmpdir(), "moss-code-roots-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const MODEL = "winter-test/calls";

function idleQuery(): MossCodeDeps["query"] {
  return ((args: { prompt: AsyncIterable<string>; options: Options }) => {
    async function* run() {
      yield { type: "system", subtype: "init", model: MODEL, permissionMode: "default" };
      for await (const _ of args.prompt) yield { type: "result", subtype: "success", is_error: false, result: "", usage: { input_tokens: 1, output_tokens: 1 } };
    }
    return Object.assign(run(), { interrupt: async () => {}, setModel: async () => {}, setPermissionMode: async () => {}, setEffort: async () => {}, supportedModels: async () => [] });
  }) as unknown as MossCodeDeps["query"];
}

describe("a coding agent's start", () => {
  test("its shell's project deny rules are read with no git on the engine's thread, and name its repository", async () => {
    const repo = join(base, "repo");
    mkdirSync(join(repo, "pkg", "app"), { recursive: true });
    if (Bun.spawnSync(["git", "init", "-q"], { cwd: repo, stdout: "pipe", stderr: "pipe" }).exitCode !== 0) throw new Error("git init failed");
    const root = join(repo, "pkg", "app");
    const fence = new FakeFence({ home: base, mossHome: join(base, ".moss") });
    const git: string[] = [];
    let projectRoot: string | undefined;
    const backend = new MossCodeBackend({
      clock: { now: () => Date.now() } as never, defaultModel: () => MODEL, sandboxReady: () => true, pause: { mayAct: () => true },
      baseOptions: (o) => ({ model: o.model, cwd: o.cwd, env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin" }, settingSources: [] }) as Options,
      query: idleQuery(),
      // Where the engine serves the shell (Windows), its project deny rules are found from this folder's project root.
      windowsShell: (s) => {
        const real = Bun.spawnSync;
        (Bun as { spawnSync: unknown }).spawnSync = ((cmd: unknown, ...rest: unknown[]) => {
          const argv = (Array.isArray(cmd) ? cmd : []).map(String);
          if (String(argv[0]).endsWith("git")) git.push(argv.join(" "));
          return (real as (...a: unknown[]) => unknown)(cmd, ...rest);
        }) as typeof Bun.spawnSync;
        try { projectRoot = projectScopeRootFor(s.root); } finally { (Bun as { spawnSync: unknown }).spawnSync = real; }
        return [];
      },
    });
    const s = await backend.start({ sessionId: "s_roots", root, bridge: { name: "moss_testbridge", command: "x", args: [], env: {}, tools: [] }, fence: fence.policy(), inProcessBridge: { type: "sdk", name: "moss_testbridge", instance: {} } as never });
    try {
      expect(projectRoot).toBe(repo);
      expect(git).toEqual([]);
    } finally {
      await s.stop();
    }
  }, 30_000);
});
