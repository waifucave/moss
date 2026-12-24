// The `moss` subagent on Windows: its Bash and PowerShell are the core's, under the fence's Windows leg (the daemon's
// `windowsShell`, as MOSS's coding agent has them), and it is available exactly when the fence is set up. The rows run on
// every OS: the shell tools and the fence's readiness are handed in, and a stand-in for the runtime's query records the
// options the session was opened with.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CanUseTool, Options } from "@waifucave/clover-agent-sdk";
import type { AgentPermissionAsk, AgentStartSpec } from "../../../src/contracts/agent-backend";
import { botChildFor } from "../../../src/agents/bot-child";
import { notAvailableHere } from "../../../src/agents/sandbox/in-process";
import { IN_PROCESS_BACKEND_ID, inProcessAgentBackend, type InProcessBackendDeps } from "../../../src/runtime-sdk/turn-loop/subagent-backend";
import type { CoreToolDef } from "../../../src/runtime-sdk/turn-loop/servers";
import { runtimeGit } from "../../../src/platform/git-program";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const temp = (p: string) => { const d = realpathSync(mkdtempSync(join(tmpdir(), p))); temps.push(d); return d; };

const MODEL = "winter-test/calls";
const OPEN = { mayAct: () => true };

type Seen = { options?: Options };
/** A stand-in for the runtime's query: it records the options and answers each prompt with a finished turn. */
function fakeQuery(seen: Seen): InProcessBackendDeps["query"] {
  return ((args: { prompt: AsyncIterable<string>; options: Options }) => {
    seen.options = args.options;
    async function* run() {
      yield { type: "system", subtype: "init", model: MODEL, permissionMode: "default" };
      for await (const _ of args.prompt) yield { type: "result", subtype: "success", is_error: false, result: "done", usage: { input_tokens: 1, output_tokens: 1 } };
    }
    return Object.assign(run(), { interrupt: async () => {}, setModel: async () => {}, setPermissionMode: async () => {}, setEffort: async () => {}, supportedModels: async () => [] });
  }) as unknown as InProcessBackendDeps["query"];
}

function specOf(root: string, bot?: string): AgentStartSpec {
  return {
    sessionId: "s_agent", root, model: MODEL, ...(bot === undefined ? {} : { bot }),
    bridge: { name: "moss_bridge", command: "/bin/sh", args: ["-c", "exit 0"], env: {}, tools: [] },
    fence: { allowWrite: [root], denyWrite: [], denyRead: [], closedDoors: [], blockedAddresses: ["169.254.169.254"], network: "none" },
  };
}

type ShellCall = { sessionId: string; root: string; sandbox: () => unknown; served: boolean; bot?: string };
const shellTool = (name: string, ran: unknown[]): CoreToolDef => ({ name, description: name, inputSchema: { type: "object" }, run: async (i: unknown) => { ran.push(i); return { text: `${name}: fenced`, isError: false }; } });

/** The backend with the Windows deps (they are not in the type until the backend takes them). */
function windowsBackend(o: { home: string; seen: Seen; ready: () => boolean; asked: ShellCall[]; ran: unknown[]; windowsTask?: (session: string, tool: string, input: unknown) => Promise<{ text: string; isError: boolean } | null> }) {
  const deps = {
    home: o.home, spawn: (() => { throw new Error("not spawned"); }) as never, defaultModel: () => MODEL, pauseGateFor: () => OPEN,
    botChild: botChildFor({ mossHome: o.home, userHome: o.home, pathFolders: () => [] }),
    query: fakeQuery(o.seen), sandboxReady: o.ready,
    windowsShell: (s: ShellCall) => { o.asked.push(s); return [shellTool("Bash", o.ran), shellTool("PowerShell", o.ran)]; },
    ...(o.windowsTask === undefined ? {} : { windowsTask: o.windowsTask }),
  };
  return inProcessAgentBackend(deps as unknown as InProcessBackendDeps);
}

describe("the moss subagent where the core serves the shell (Windows, the fence set up)", () => {
  test("on Windows the moss subagent is available when the fence is set up and serves the core's Bash and PowerShell in place of the runtime's", async () => {
    const home = temp("moss-w8-home-");
    const root = temp("moss-w8-root-");
    const seen: Seen = {};
    const asked: ShellCall[] = [];
    const ran: unknown[] = [];
    const backend = windowsBackend({ home, seen, ready: () => true, asked, ran });
    expect(await backend.detect()).toEqual({ installed: true, identityOk: true, versionOk: true, sandboxed: true });
    const session = await backend.start(specOf(root, "alpha"));
    try {
      const options = seen.options as Options & { canUseTool: CanUseTool; gitProgram?: string };
      expect(options.gitProgram).toBe(runtimeGit().gitProgram);
      // The runtime's own Bash and PowerShell are not offered; the core's are, under their plain names, from its in-process server.
      expect(options.tools).not.toContain("Bash");
      expect(options.tools).not.toContain("PowerShell");
      expect(options.tools).toContain("Read");
      const server = (options.mcpServers as Record<string, { toolNames?: Record<string, string>; instance: { callTool(n: string, a: unknown): Promise<{ content: { text: string }[] }> } }>)["moss_core"]!;
      expect(server.toolNames).toEqual({ Bash: "Bash", PowerShell: "PowerShell" });
      expect((await server.instance.callTool("Bash", { command: "ls" })).content[0]!.text).toBe("Bash: fenced");
      expect(ran).toEqual([{ command: "ls" }]);
      // One set for the session: its id, its root, its bot (a bot's child carries its bot), and the very sandbox its runtime has.
      expect(asked).toHaveLength(1);
      expect(asked[0]).toMatchObject({ sessionId: "s_agent", root, served: false, bot: "alpha" });
      expect(asked[0]!.sandbox()).toBe(options.sandbox);
      expect(options.sandbox!.filesystem!.allowWrite!.length).toBeGreaterThan(0);
    } finally {
      await session.stop();
    }
  });

  test("on Windows its fenced read-only Bash or PowerShell runs with no card while the fence is set up; a writing command and an escape are asked or refused", async () => {
    const home = temp("moss-w8-home-");
    const root = temp("moss-w8-root-");
    const seen: Seen = {};
    let ready = true;
    const backend = windowsBackend({ home, seen, ready: () => ready, asked: [], ran: [] });
    const session = await backend.start(specOf(root, "alpha"));
    const cards: AgentPermissionAsk[] = [];
    session.onPermission(async (ask) => { cards.push(ask); return { outcome: "selected", optionId: "allow" }; });
    try {
      const options = seen.options as Options & { canUseTool: CanUseTool };
      const call = async (name: string, input: Record<string, unknown>) => {
        const before = cards.length;
        const answer = await options.canUseTool(name, input, { signal: new AbortController().signal, toolUseID: `call_${before}_${name}` } as Parameters<CanUseTool>[2]);
        return { behavior: answer?.behavior, asked: cards.length > before };
      };
      expect(await call("Bash", { command: "ls -la" })).toEqual({ behavior: "allow", asked: false });
      expect((await call("Bash", { command: "npm test" })).asked).toBe(true);
      expect((await call("Bash", { command: "ls > out.txt" })).asked).toBe(true);
      // PowerShell's equal rule: a read runs with no card, as Bash's `ls -la`; a writer or a redirection asks.
      expect(await call("PowerShell", { command: "Get-ChildItem" })).toEqual({ behavior: "allow", asked: false });
      expect((await call("PowerShell", { command: "Remove-Item x" })).asked).toBe(true);
      expect((await call("PowerShell", { command: "gci > out.txt" })).asked).toBe(true);
      // Outside the sandbox is refused before any card, as for every agent's commands.
      const escape = await call("Bash", { command: "ls", dangerouslyDisableSandbox: true });
      expect(escape).toEqual({ behavior: "deny", asked: false });
      // The fence removed meanwhile: nothing is waved through, it asks.
      ready = false;
      expect((await call("Bash", { command: "ls -la" })).asked).toBe(true);
      expect((await call("PowerShell", { command: "Get-ChildItem" })).asked).toBe(true);
    } finally {
      await session.stop();
    }
  });

  test("on Windows the runtime's task tools are answered for the session's own background commands, and go on untouched for anything else", async () => {
    const home = temp("moss-w8-home-");
    const root = temp("moss-w8-root-");
    const seen: Seen = {};
    const told: string[] = [];
    const windowsTask = async (session: string, tool: string, input: unknown) => {
      told.push(`${session}:${tool}`);
      return (input as { task_id?: string }).task_id === "win_bg_0badcafe" ? { text: "Stopped win_bg_0badcafe.", isError: false } : null;
    };
    const backend = windowsBackend({ home, seen, ready: () => true, asked: [], ran: [], windowsTask });
    const session = await backend.start(specOf(root, "alpha"));
    try {
      const matcher = (seen.options!.hooks!.PreToolUse ?? []).find((m) => m.matcher === "TaskStop|TaskOutput")!;
      const run = (input: unknown) => matcher.hooks[0]!(input as never, undefined, { signal: new AbortController().signal });
      expect(JSON.stringify(await run({ tool_name: "TaskStop", tool_input: { task_id: "win_bg_0badcafe" } }))).toContain("Stopped win_bg_0badcafe.");
      expect(await run({ tool_name: "TaskStop", tool_input: { task_id: "bg_other" } })).toEqual({});
      expect(told).toEqual(["s_agent:TaskStop", "s_agent:TaskStop"]);
    } finally {
      await session.stop();
    }
  });

  test("on Windows without the fence set up it is not available, with the setup reason, and it is available again once it is", async () => {
    const home = temp("moss-w8-home-");
    let ready = false;
    const backend = windowsBackend({ home, seen: {}, ready: () => ready, asked: [], ran: [] });
    const off = await backend.detect();
    expect(off.installed).toBe(false);
    expect(off.sandboxed).toBe(false);
    expect(off.reason).toContain("isn't set up on this environment yet");
    expect(off.reason).toContain("press the setup button under Bash for bots");
    expect(off.reason).not.toContain("macOS-only");
    ready = true;
    expect((await backend.detect()).installed).toBe(true);
  });
});

describe.skipIf(process.platform === "win32")("the moss subagent on macOS and Linux", () => {
  test("on macOS and Linux nothing changes: the runtime's own Bash, no core shell server, and the embedded sandbox's reason", async () => {
    const home = temp("moss-w8-home-");
    const root = temp("moss-w8-root-");
    const seen: Seen = {};
    const deps: InProcessBackendDeps = {
      home, spawn: (() => { throw new Error("not spawned"); }) as never, defaultModel: () => MODEL, pauseGateFor: () => OPEN,
      botChild: botChildFor({ mossHome: home, userHome: home, pathFolders: () => [] }), query: fakeQuery(seen), sandboxReady: () => true,
    };
    const backend = inProcessAgentBackend(deps);
    expect(await backend.detect()).toEqual({ installed: true, identityOk: true, versionOk: true, sandboxed: true });
    const session = await backend.start(specOf(root, "alpha"));
    try {
      const options = seen.options!;
      expect(options.tools).toContain("Bash");
      expect(Object.keys(options.mcpServers ?? {})).toEqual(["moss_bridge"]);
    } finally {
      await session.stop();
    }
    const off = await inProcessAgentBackend({ ...deps, sandboxReady: () => false }).detect();
    expect(off).toEqual(notAvailableHere(IN_PROCESS_BACKEND_ID));
    expect(off.sandboxed).toBe(false);
    // macOS: the embedded runtime's own reason; Linux: bubblewrap's (lane W5's), never the Windows setup button.
    expect(off.reason).toContain(process.platform === "linux" ? "bubblewrap" : "macOS-only for now");
    expect(off.reason).not.toContain("press the setup button");
  });
});
