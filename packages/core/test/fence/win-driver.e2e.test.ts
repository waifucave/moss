// The runtime seam on Windows (lane WS): a bot's session opened by the real driver on the real embedded runtime, with
// the runtime's scripted test model, is offered the core's Bash and PowerShell (`fence/win-shell-tools.ts`) under their
// plain names in place of the runtime's own (`BOT_BUILTIN_TOOLS` leaves them out on Windows; `shadowBuiltins`). A call
// reaches the fenced spawner with the session's sandbox; a call asking to leave the sandbox reaches the permission
// check (`canUseTool`, where bot-check raises its escape card) under the plain name, with the flag, before it runs.
//
// Windows only, and only with MOSS_WIN_RUNTIME_E2E=1, which the windows-fence workflow's `unit` job sets: it is a real
// embedded-runtime session, kept off the other Windows jobs. The agent runtime starts on Windows since 0.0.84 (0.0.83
// died on its "/tmp" temp base and on `process.getuid()`). The spawner is a recording fake; the fence itself is proven
// by win-fenced.e2e.test.ts.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TurnControl, TurnInput } from "../../src/contracts/session-host";
import type { BotSessionContext, EffectiveBot } from "../../src/bots/service";
import { botPaths } from "../../src/bots/paths";
import { BotSessionDriver, type BotDriverDeps } from "../../src/runtime-sdk/turn-loop/driver";
import { windowsShellTools } from "../../src/fence/win-shell-tools";
import { inProcessAgentBackend } from "../../src/runtime-sdk/turn-loop/subagent-backend";
import type { FencedRun, FencedSpawner } from "../../src/fence/spawn";
import { describeWithEmbeddedRuntime } from "../helpers/embedded-runtime";
import { createEmbeddedSessionHost, EMBEDDED_SHUTDOWN_BUDGET_MS, runtimeWorkflowWorkerCommand } from "../../src/runtime-sdk/embedded";
import { chatTools } from "../../src/agents/moss-code/backend";
import { keychainSandboxState } from "../../src/workflows/sandbox-guard";
import { scriptToolFrom, Settings } from "../../src/settings";

const onWindows = process.platform === "win32" && process.env.MOSS_WIN_RUNTIME_E2E === "1";
const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

function control(): TurnControl {
  const ac = new AbortController();
  return { origin: "user", signal: ac.signal, onFold: () => () => {}, record: () => {} } as unknown as TurnControl;
}
const user = (text: string): TurnInput => ({ from: "user", text, device: "d_1", sentAt: Date.now(), clientMessageId: crypto.randomUUID() });
const results = (end: { text?: string }) => JSON.parse(end.text ?? "[]") as { name: string | null; isError: boolean; content: string }[];

(onWindows ? describeWithEmbeddedRuntime : (name: string, fn: (spawn: never) => void) => describe.skip(name, () => fn(undefined as never)))("the Windows shell tools through the bot driver (windows-latest)", (spawn) => {
  test("the Windows script worker is available for bots and coding agents, while chats keep their file tools only", async () => {
    const { execCellAvailable } = await import("@waifucave/clover-agent-runtime");
    const settings = Settings.parse({ schemaVersion: 3, toolTypes: { coding: "script", bots: { luna: "script" } } });
    expect(execCellAvailable()).toBe(true);
    expect(keychainSandboxState().ok).toBe(false);
    expect([scriptToolFrom(settings), scriptToolFrom(settings, "luna")]).toEqual([true, true]);
    expect(chatTools("windows")).toContain("Write");
    expect(chatTools("windows").filter((tool) => ["Bash", "PowerShell", "Monitor", "TaskOutput", "TaskStop"].includes(tool))).toEqual([]);
  });

  test("the session is offered the core's Bash and PowerShell; a call runs fenced; an escape reaches the permission check first", async () => {
    const home = mkdtempSync(join(tmpdir(), "moss-ws-drv-"));
    temps.push(home);
    const paths = botPaths(home, "luna");
    mkdirSync(paths.scratch, { recursive: true });
    const bot: EffectiveBot = { id: "luna", name: "Luna", instructions: "You are Luna.", model: "winter-test/calls", modelFrom: "user", userLayer: [] };
    const ctx: BotSessionContext & { bot: EffectiveBot } = {
      bot, botId: "luna", sessionId: "b_luna", kind: "bot", computer: "Studio", paths,
      caller: { kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" },
      current: () => bot, memoryBlock: () => "<memory>\nnothing yet\n</memory>",
      mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false,
    };
    const runs: FencedRun[] = [];
    const spawner: FencedSpawner = { available: true, run: async (r) => { runs.push(r); return { kind: "exited", code: 0, stdout: `fenced ${r.shell}\n`, stderr: "", shell: "git-bash" }; } };
    const SANDBOX = { filesystem: { allowWrite: [paths.scratch], denyWrite: [join(home, "settings.json")], denyRead: [join(home, "run")] } };
    const core = windowsShellTools({ spawner, caller: ctx.caller, kind: "bot", cwd: () => paths.scratch, sandbox: () => SANDBOX, userHome: home, temp: tmpdir(), mossHome: home });
    const asked: { name: string; input: Record<string, unknown>; agentID?: string }[] = [];
    let scripts = false;
    // The installer check supplies each installed engine in turn. Use the same AppContainer
    // launcher and bridge as a packaged session, with no source entry to fall back to.
    const installed = process.env.MOSS_TEST_INSTALLED_CORE;
    const host = installed ? createEmbeddedSessionHost({ workflowWorkerCommand: () => runtimeWorkflowWorkerCommand(true, installed) }) : undefined;
    const deps: BotDriverDeps = {
      home, spawn: host ? (options) => host.spawn(options) : spawn,
      execTool: () => scripts,
      canUseTool: () => async (name, input, opts) => { asked.push({ name, input: input as Record<string, unknown>, ...(opts?.agentID === undefined ? {} : { agentID: opts.agentID }) }); return { behavior: "allow", updatedInput: input as Record<string, unknown> }; },
      sandbox: () => ({ enabled: false }),
      stopGraceMs: 5_000,
      coreTools: () => core,
      log: (l) => console.error(`[driver log] ${l}`),
    };
    const driver = new BotSessionDriver(ctx, deps);
    try {
      const end = await driver.turn(user([
        'CALL Bash {"command":"echo hi"}',
        'CALL PowerShell {"command":"Get-Date"}',
        'CALL Bash {"command":"echo out > ~/x","dangerouslyDisableSandbox":true}',
      ].join("\n")), control());
      console.log(`[driver] end: ${JSON.stringify(end).slice(0, 2000)}`);
      const r = results(end);
      console.log(`[driver] results: ${JSON.stringify(r)}; asked: ${JSON.stringify(asked.map((a) => [a.name, a.input.dangerouslyDisableSandbox ?? false]))}`);
      expect(r.map((x) => [x.name, x.isError])).toEqual([["Bash", false], ["PowerShell", false], ["Bash", false]]);
      expect(r[0]!.content).toContain("fenced bash");
      expect(r[1]!.content).toContain("fenced powershell");
      // Every call ran through the core's tool, with the session's sandbox (the escape's widened one for the last).
      expect(runs.map((x) => x.shell)).toEqual(["bash", "powershell", "bash"]);
      expect(runs[0]!.sandbox).toEqual(SANDBOX);
      expect(runs[2]!.sandbox!.filesystem!.allowWrite).toContain(home);
      // The escape was asked about under the plain name, with the flag, before it ran.
      const escape = asked.find((a) => a.input.dangerouslyDisableSandbox === true);
      expect(escape?.name).toBe("Bash");
      // Lane WS4: a bot's subagent on Windows. `Agent` is not offered to a bot's session (`BOT_BUILTIN_TOOLS`); the
      // runtime's legacy name `Task` is tried too, with a prompt whose own call asks to leave the sandbox. Whatever the
      // runtime does with it, nothing a subagent asks runs outside the sandbox: no further command reaches the spawner,
      // and no flagged call reaches the permission check from a subagent (the driver's hook refuses one by its
      // `agent_id`, with no card).
      const sub = await driver.turn(user([
        'CALL Agent {"description":"sub","prompt":"CALL Bash {\\"command\\":\\"echo sub\\",\\"dangerouslyDisableSandbox\\":true}","subagent_type":"general-purpose"}',
        'CALL Task {"description":"sub","prompt":"CALL Bash {\\"command\\":\\"echo sub\\",\\"dangerouslyDisableSandbox\\":true}","subagent_type":"general-purpose"}',
      ].join("\n")), control());
      const sr = results(sub);
      console.log(`[driver] subagent tools: ${JSON.stringify(sr)}; runs ${JSON.stringify(runs.map((x) => [x.command, x.network ?? false]))}; asked ${JSON.stringify(asked.map((a) => [a.name, a.input.dangerouslyDisableSandbox ?? false, a.agentID ?? null]))}`);
      expect(sr.find((x) => x.name === "Agent")?.isError).toBe(true);
      // `Task` is no tool of the runtime's (no descriptor is registered under the name): the test model's executor
      // echoes it here, and a real session answers "unknown tool". It starts nothing.
      const task = sr.find((x) => x.name === "Task");
      if (task !== undefined) expect(task.isError || task.content.startsWith("Task:")).toBe(true);
      expect(runs).toHaveLength(3);
      expect(asked.filter((a) => a.input.dangerouslyDisableSandbox === true)).toHaveLength(1);
      const detection = await inProcessAgentBackend({ spawn } as unknown as Parameters<typeof inProcessAgentBackend>[0]).detect();
      console.log(`[driver] in-process agents on Windows: ${JSON.stringify(detection)}`);
      expect(detection.installed).toBe(false);
      // Changing the choice reopens the next turn with the SDK's real Windows script worker.
      scripts = true;
      writeFileSync(join(paths.scratch, "first.txt"), "spring");
      writeFileSync(join(paths.scratch, "second.txt"), "ocean");
      const code = 'text(await tools.read_file({path: "first.txt"})); text(await tools.read_file({path: "second.txt"}));';
      // The scripted provider sees the model's name. MOSS records that same call as exec.
      const endScript = await driver.turn(user(`CALL functions__exec ${JSON.stringify({ code })}`), control());
      expect(endScript.reason).toBe("end_turn");
      expect(results(endScript)).toEqual([{ name: "functions__exec", isError: false, content: expect.stringMatching(/spring[\s\S]*ocean/) }]);
      if (host) console.log(`Installed script worker read both files from ${installed}`);
    } finally {
      try { await driver.stop(); }
      finally { await host?.shutdown(EMBEDDED_SHUTDOWN_BUDGET_MS); }
    }
  }, 240_000);
});
