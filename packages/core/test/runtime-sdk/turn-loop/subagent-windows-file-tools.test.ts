// The `moss` subagent on Windows, where the core serves the shell: a file tool's path is handed to the runtime in the one
// spelling the disk gives it, so the Read and the Edit of one file are one key in the runtime's read-before-edit check
// (the same as MOSS's coding agent's). The disk's spelling is handed in, so the row runs on every OS.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Options } from "@waifucave/clover-agent-sdk";
import type { AgentStartSpec } from "../../../src/contracts/agent-backend";
import { botChildFor } from "../../../src/agents/bot-child";
import { windowsFileToolInput } from "../../../src/approvals/bot-check";
import { inProcessAgentBackend, type InProcessBackendDeps } from "../../../src/runtime-sdk/turn-loop/subagent-backend";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const temp = (p: string) => { const d = realpathSync(mkdtempSync(join(tmpdir(), p))); temps.push(d); return d; };

const MODEL = "winter-test/calls";
const SHORT = "C:\\Users\\RUNNER~1\\work\\index.ts";
const LONG = "C:\\Users\\runneradmin\\work\\index.ts";

describe("the moss subagent's file tools where the core serves the shell (Windows)", () => {
  test("on Windows the subagent's Read and Edit of one file under a short name are one key", async () => {
    const home = temp("moss-w8-home-");
    const root = temp("moss-w8-root-");
    let seen: Options | undefined;
    const query = ((args: { prompt: AsyncIterable<string>; options: Options }) => {
      seen = args.options;
      async function* run() { for await (const _ of args.prompt) yield { type: "result", subtype: "success", is_error: false, usage: { input_tokens: 1, output_tokens: 1 } }; }
      return Object.assign(run(), { interrupt: async () => {}, setModel: async () => {}, setPermissionMode: async () => {}, setEffort: async () => {}, supportedModels: async () => [] });
    }) as unknown as InProcessBackendDeps["query"];
    const deps = {
      home, spawn: (() => { throw new Error("not spawned"); }) as never, defaultModel: () => MODEL, pauseGateFor: () => ({ mayAct: () => true }),
      botChild: botChildFor({ mossHome: home, userHome: home, pathFolders: () => [] }), query, sandboxReady: () => true,
      windowsShell: () => [],
      // The disk's spelling of the path, as Windows gives it (`windowsFileToolInput`, on a Windows host with the real long name).
      windowsFileTool: (tool: string, input: unknown, cwd: string) => windowsFileToolInput(tool, input, cwd, { os: "windows", real: (p) => p.replace("RUNNER~1", "runneradmin") }),
    };
    const spec: AgentStartSpec = {
      sessionId: "s_agent", root, model: MODEL, bot: "alpha",
      bridge: { name: "moss_bridge", command: "/bin/sh", args: ["-c", "exit 0"], env: {}, tools: [] },
      fence: { allowWrite: [root], denyWrite: [], denyRead: [], closedDoors: [], blockedAddresses: ["169.254.169.254"], network: "none" },
    };
    const session = await inProcessAgentBackend(deps as unknown as InProcessBackendDeps).start(spec);
    try {
      // What the runtime ends up opening: the input after each PreToolUse hook that rewrites it.
      const opened = async (tool: string, input: Record<string, unknown>): Promise<unknown> => {
        let current = input;
        for (const m of seen!.hooks!.PreToolUse ?? []) {
          if (m.matcher !== undefined && !new RegExp(`^(${m.matcher})$`).test(tool)) continue;
          for (const h of m.hooks) {
            const out = (await h({ tool_name: tool, tool_input: current } as never, "call_1", { signal: new AbortController().signal })) as { hookSpecificOutput?: { updatedInput?: Record<string, unknown> } };
            if (out.hookSpecificOutput?.updatedInput !== undefined) current = out.hookSpecificOutput.updatedInput;
          }
        }
        return current["file_path"];
      };
      expect(await opened("Read", { file_path: SHORT })).toBe(LONG);
      expect(await opened("Edit", { file_path: LONG, old_string: "a", new_string: "b" })).toBe(LONG);
      expect(await opened("Edit", { file_path: SHORT, old_string: "a", new_string: "b" })).toBe(LONG);
    } finally {
      await session.stop();
    }
  });
});
