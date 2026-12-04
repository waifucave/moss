// Windows: a bot's PowerShell command makes its live folders first and gets its write grants, as Bash does (the core
// serves both shells there): its PreToolUse prepares the folders and settles the grants for its very text, and its
// PostToolUse lets them go. The driver's own hooks, called as the runtime calls them; no runtime is started.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BotSessionContext, EffectiveBot } from "../../../src/bots/service";
import { botPaths } from "../../../src/bots/paths";
import type { SessionMounts } from "../../../src/mount/manager";
import { BotSessionDriver, type BotDriverDeps } from "../../../src/runtime-sdk/turn-loop/driver";

test("a PowerShell command makes the live folders first and its write grants are asked and let go, as Bash's are", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "mount-ps-")));
  const bot: EffectiveBot = { id: "luna", name: "Luna", instructions: "You are Luna.", model: "winter-test/calls", modelFrom: "user", userLayer: [] };
  const ctx: BotSessionContext & { bot: EffectiveBot } = {
    bot, botId: "luna", sessionId: "b_luna", kind: "bot", computer: "Alpha", paths: botPaths(home, "luna"),
    caller: { kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" },
    current: () => bot, memoryBlock: () => "<memory>\nnothing yet\n</memory>",
    mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false,
  };
  mkdirSync(ctx.paths.scratch, { recursive: true });
  const seen: string[] = [];
  const mounts: SessionMounts = {
    canMount: () => true, homeHeld: () => false, folders: () => [],
    before: async (s, scratch) => { seen.push(`mounts ${s} ${scratch === ctx.paths.scratch}`); },
    notes: () => [], close: async () => {},
  };
  const writes: NonNullable<BotDriverDeps["mountWrites"]> = {
    before: async (s) => { seen.push(`grants ${s.session} ${s.toolUseId} ${s.command}`); },
    after: async (s) => { seen.push(`after ${s.toolUseId} ${s.command}`); return undefined; },
    dropSession: async () => {},
  };
  const d = new BotSessionDriver(ctx, {
    home, spawn: (() => { throw new Error("no runtime in this test"); }) as never, sandbox: () => ({}), log: () => {}, mounts, mountWrites: writes,
    canUseTool: () => async (_n, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> }),
    tree: { directory: { self: () => "Alpha", get: () => undefined } as never, resolve: () => { throw new Error("unused"); }, names: () => ["Alpha", "Studio"] },
  });
  const h = d.treeHooksForTest();
  const command = "Set-Content -LiteralPath home/Studio/a.txt -Value x";
  await h.preTool({ hook_event_name: "PreToolUse", tool_name: "PowerShell", tool_use_id: "t1", tool_input: { command } }, "t1", new AbortController().signal);
  await h.postTool({ hook_event_name: "PostToolUse", tool_name: "PowerShell", tool_use_id: "t1", tool_input: { command }, tool_response: "[exit 0]" }, "t1", new AbortController().signal);
  expect(seen).toEqual(["mounts b_luna true", `grants b_luna t1 ${command}`, `after t1 ${command}`]);
  await d.stop();
});
