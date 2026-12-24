// The person's read rules bind MOSS's own coding agent by its NEXT turn after they change: its runtime holds the rules it
// started with, so the session starts again (resuming the same session) before the turn, and the host's own settings on
// it (its level) go with it. A turn running is never cut, and nothing changed means no restart.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Options } from "@waifucave/clover-agent-sdk";
import { runtimeGit } from "../../platform/git-program";
import { FakeFence } from "../../contracts/fakes/fence";
import { MossCodeBackend, type MossCodeDeps } from "../moss-code/backend";

const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-code-rules-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const MODEL = "winter-test/calls";

test("a rule added while MOSS Code runs: its next turn starts a new runtime, resuming, with the new rules; no change, no restart", async () => {
  const opened: { options: Options }[] = [];
  const query = ((args: { prompt: AsyncIterable<string>; options: Options }) => {
    opened.push({ options: args.options });
    async function* run() {
      yield { type: "system", subtype: "init", model: MODEL, permissionMode: "default" };
      for await (const _ of args.prompt) {
        yield { type: "assistant", message: { content: [{ type: "text", text: "ok" }] } };
        yield { type: "result", subtype: "success", is_error: false, result: "ok", usage: { input_tokens: 1, output_tokens: 1 } };
      }
    }
    return Object.assign(run(), { interrupt: async () => {}, setModel: async () => {}, setPermissionMode: async () => {}, setEffort: async () => {}, supportedModels: async () => [] });
  }) as unknown as MossCodeDeps["query"];
  let signature = "v1";
  const fence = new FakeFence({ home: root, mossHome: join(root, ".moss") });
  const backend = new MossCodeBackend({
    home: join(root, ".moss"),
    clock: { now: () => Date.now() } as never, defaultModel: () => MODEL, sandboxReady: () => true, pause: { mayAct: () => true },
    baseOptions: (o) => ({ model: o.model, cwd: o.cwd, env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin" }, settingSources: [], managedSettings: { permissions: { deny: [`Read(//rules-${signature})`] } } }) as Options,
    readRules: () => ({ signature }),
    query,
  });
  const s = await backend.start({ sessionId: "s_code", root, bridge: { name: "moss_testbridge", command: "x", args: [], env: {}, tools: [] }, fence: fence.policy(), inProcessBridge: { type: "sdk", name: "moss_testbridge", instance: {} } as never });
  try {
    const id = s.agentSessionId;
    expect((await s.prompt({ text: "one" })).stopReason).toBe("end_turn");
    expect((await s.prompt({ text: "two" })).stopReason).toBe("end_turn");
    expect(opened).toHaveLength(1);
    signature = "v2";
    expect((await s.prompt({ text: "three" })).stopReason).toBe("end_turn");
    expect(opened).toHaveLength(2);
    expect((opened[0]!.options as { managedSettings?: unknown }).managedSettings).toEqual({ permissions: { deny: ["Read(//rules-v1)"] } });
    expect((opened[1]!.options as { managedSettings?: unknown }).managedSettings).toEqual({ permissions: { deny: ["Read(//rules-v2)"] } });
    expect((opened[1]!.options as { resume?: string }).resume).toBe(id);
    // Each start tells the runtime MOSS's own git.
    expect(opened.map((o) => (o.options as { gitProgram?: string }).gitProgram)).toEqual([runtimeGit().gitProgram, runtimeGit().gitProgram]);
    expect(s.agentSessionId).toBe(id);
    expect((await s.prompt({ text: "four" })).stopReason).toBe("end_turn");
    expect(opened).toHaveLength(2);
  } finally {
    await s.stop();
  }
}, 30_000);
