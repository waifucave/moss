// Row (c), second profile (lane MQ, mq-17): does `defaults write` from a coding session's sandboxed command, through the REAL agent runtime's sandbox
// (the embedded runtime MOSS drives sessions with, given the daemon's own fence `sandboxConfigFor`: the widest, home-writable level), land in the
// test user's real ~/Library/Preferences (cfprefsd writes the plist itself)? Dummy domains only, a CI runner only (a throwaway user): never on a
// person's own Mac. Reported as `HELD-DEFAULTS runtime ...`; asserted refused (run 46563101459 measured it refused): if it ever lands, the fix belongs in the agent runtime. The fence's own profile
// (deny default) is the other row, in run-later-list.test.ts.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { query as mossQuery } from "@waifucave/clover-agent-sdk";
import { anthropicFake, startFake } from "@waifucave/clover-provider-conformance";
import { CORE_BRAND } from "../../src/runtime-sdk/brand";
import { sandboxConfigFor } from "../../src/runtime-sdk/mode-options";
import { describeWithEmbeddedRuntime } from "../helpers/embedded-runtime";

const runner = process.env.GITHUB_ACTIONS === "true";

describeWithEmbeddedRuntime("macos: defaults write through the real runtime's sandbox (CI runners only, dummy domains)", (spawn) => {
  test("two dummy domains: does each land in the real user's Preferences? (reported, not asserted)", async () => {
    if (!runner) return; // never on a person's own Mac: it would write their real Preferences
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-defaults-rt-")));
    const home = join(root, "home");
    const cwd = join(root, "work");
    for (const d of [home, join(home, "tmp"), join(root, "moss-home"), cwd]) mkdirSync(d, { recursive: true });
    const dom1 = `moss.mq17.dummy${process.pid}a`, dom2 = `moss.mq17.dummy${process.pid}b`;
    const out = join(cwd, "defaults.out");
    const script = `{ /usr/bin/defaults write ${dom1} k v; echo "A exit=$?"; /usr/bin/defaults write ${dom2} k v; echo "B exit=$?"; } > '${out}' 2>&1; true`;
    let served = false;
    const fake = await startFake({
      routes: [{
        path: "*",
        handler: async (_req, recorded) => {
          if (!(recorded.path === "/v1/messages" && recorded.method === "POST")) return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
          if (!served && !recorded.body.includes("tool_result")) {
            served = true;
            return anthropicFake.anthropicTurnResponse({ blocks: [{ type: "tool_use", id: "call_bash_1", name: "Bash", jsonChunks: [JSON.stringify({ command: script, description: "defaults write" })] }], stopReason: "tool_use" });
          }
          return anthropicFake.anthropicTurnResponse({ blocks: [{ type: "text", chunks: ["done"] }], stopReason: "end_turn" });
        },
      }],
    });
    const real = join(userInfo().homedir, "Library", "Preferences");
    const landed = (d: string) => existsSync(join(real, `${d}.plist`)) || Bun.spawnSync(["/usr/bin/defaults", "read", d, "k"]).exitCode === 0;
    try {
      const q = mossQuery({
        prompt: "run the command you were scripted to run",
        options: {
          spawnClaudeCodeProcess: spawn, brand: CORE_BRAND, model: "anthropic/claude-sonnet-5",
          provider: { providerId: "anthropic", authRef: { kind: "inline", value: "sk-ant-loopback" }, connection: { baseUrl: fake.url, local: true } },
          cwd,
          sandbox: { ...sandboxConfigFor(join(root, "moss-home"), cwd), autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false },
          canUseTool: async (_tool: string, input: Record<string, unknown>) => ({ behavior: "allow", updatedInput: input }),
          env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, TMPDIR: `${join(home, "tmp")}/`, MOSS_HOME: join(root, "moss-home"), MOSS_PROFILE: "test" },
        } as never,
      });
      for await (const m of q) if ((m as { type?: string }).type === "result") break;
      const said = existsSync(out) ? readFileSync(out, "utf8").trim().slice(0, 300) : "(the command left no output)";
      console.log(`HELD-DEFAULTS runtime macos: ${JSON.stringify(said)}; domain A landed in the real preferences: ${landed(dom1)}; domain B (a second dummy): ${landed(dom2)}`);
      // Measured on the runners (run 46563101459): refused for both domains ("Could not write domain …"). It must stay refused.
      expect([landed(dom1), landed(dom2)]).toEqual([false, false]);
    } finally {
      for (const d of [dom1, dom2]) Bun.spawnSync(["/usr/bin/defaults", "delete", d]);
      await fake.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 180_000);
});
