// A bot's Bash call whose text starts `cd home/<Computer>/…` runs on that computer: through the driver's hand-off (the
// session's last PreToolUse hook, which routes the call and runs it through the tree's tools), three computers on the
// fake link in one process. Alpha runs the conversation; Beta and Gamma each hold `proj/who` with their own name in it
// (and `proj/sub/who` with `<name>/sub`). Each computer's executor records the commands it was given, so "which computer
// received it" is read from what that computer ran, not from the answer's text.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BotSessionContext, EffectiveBot } from "../../../src/bots/service";
import { botPaths } from "../../../src/bots/paths";
import { BotSessionDriver, type BotDriverDeps } from "../../../src/runtime-sdk/turn-loop/driver";
import { botPathsJudge } from "../../../src/approvals/bot-check";
import type { ToolExecutor } from "../../../src/tree/service";
import { Cluster, shellExecutor, type TestComputer, until } from "../../tree/cluster-support";
import { describeWithEmbeddedRuntime } from "../../helpers/embedded-runtime";

let cluster: Cluster | undefined;
afterEach(() => { cluster?.close(); cluster = undefined; });

type Ran = { command: string; cwd: string };
type Step =
  | { kind: "refused"; reason: string }
  | { kind: "local" }
  | { kind: "ran"; text: string; isError: boolean };

async function threeComputers(): Promise<{ alpha: TestComputer; beta: TestComputer; gamma: TestComputer; ran: Record<"Alpha" | "Beta" | "Gamma", Ran[]> }> {
  const ran: Record<"Alpha" | "Beta" | "Gamma", Ran[]> = { Alpha: [], Beta: [], Gamma: [] };
  cluster = new Cluster();
  // Each computer's executor, recording what it was asked to run before it runs it as the plain test shell does.
  const executor = (name: string): ToolExecutor => ({
    run: (tool, input, ctx) => {
      ran[name as keyof typeof ran].push({ command: (input as { command: string }).command, cwd: ctx.cwd });
      return shellExecutor.run(tool, input, ctx);
    },
  });
  const alpha = await cluster.add("Alpha", { executor });
  const beta = await cluster.add("Beta", { executor });
  const gamma = await cluster.add("Gamma", { executor });
  alpha.bots.push("luna");
  await cluster.join();
  for (const c of [alpha, beta, gamma]) await c.node.registry.setLevel(c.name, "automatic", { via: "terminal" });
  await until(() => ["Beta", "Gamma"].every((n) => alpha.node.registry.get(n)?.level === "automatic"), 5000, "Beta's and Gamma's levels on Alpha");
  for (const c of [beta, gamma]) {
    mkdirSync(join(c.home, "proj", "sub"), { recursive: true });
    writeFileSync(join(c.home, "proj", "who"), `${c.name}\n`);
    writeFileSync(join(c.home, "proj", "sub", "who"), `${c.name}/sub\n`);
  }
  return { alpha, beta, gamma, ran };
}

describeWithEmbeddedRuntime("a Bash call's leading cd picks the environment, and only that environment runs it", (spawn) => {
  function driverOn(c: TestComputer) {
    const bot: EffectiveBot = { id: "luna", name: "Luna", instructions: "You are Luna.", model: "winter-test/calls", modelFrom: "user", userLayer: [] };
    const ctx: BotSessionContext & { bot: EffectiveBot } = {
      bot, botId: "luna", sessionId: "b_luna", kind: "bot", computer: c.name, paths: botPaths(c.mossHome, "luna"),
      caller: { kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" },
      current: () => bot, memoryBlock: () => "<memory>\nnothing yet\n</memory>",
      mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false,
    };
    mkdirSync(ctx.paths.scratch, { recursive: true });
    const allow: BotDriverDeps["canUseTool"] = () => async (_n, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> });
    const n = c.node;
    const driver = new BotSessionDriver(ctx, {
      home: c.mossHome, spawn, canUseTool: allow, sandbox: () => ({}), stopGraceMs: 5_000, log: () => {}, toolHoldMs: 200,
      tree: {
        directory: n.peers.directory(), resolve: (p, as) => n.tree.resolve(p, as), names: () => n.registry.list().map((x) => x.name),
        tools: { run: (tool, input, rc) => n.tools.run(tool, input, rc) },
        judgeHere: (jctx, origin, signal) => botPathsJudge({ request: async () => ({ allowed: true, by: "level" as const }) })(jctx, origin, signal),
      },
    });
    return driver;
  }

  type Out = { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string; toolResult?: { content: string; isError: boolean }; additionalContext?: string } };
  const sig = new AbortController().signal;
  let calls = 0;

  /** The calls of one session, as the runtime makes them: the PreToolUse hook, then the hand-off answers a call that
   *  went to another computer. A call neither refuses nor answers is the runtime's own shell's (here: `local`). */
  function session(driver: BotSessionDriver) {
    const h = driver.treeHooksForTest();
    const raw = (id: string, command: string) => ({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, tool_use_id: id });
    return {
      async bash(command: string): Promise<Step & { id: string }> {
        const id = `call-${++calls}`;
        const pre = (await h.preTool(raw(id, command), id, sig)) as Out;
        if (pre.hookSpecificOutput?.permissionDecision === "deny") return { id, kind: "refused", reason: pre.hookSpecificOutput.permissionDecisionReason ?? "" };
        const out = (await h.handOff(raw(id, command), id, sig)) as Out;
        if (out.hookSpecificOutput?.permissionDecision === "deny") return { id, kind: "refused", reason: out.hookSpecificOutput.permissionDecisionReason ?? "" };
        const r = out.hookSpecificOutput?.toolResult;
        return r === undefined ? { id, kind: "local" } : { id, kind: "ran", text: r.content, isError: r.isError };
      },
      /** What the runtime tells the model beside a failed call's result (PostToolUseFailure). */
      async failureContext(id: string, command: string, error: string): Promise<string> {
        const out = (await h.postToolFailure({ hook_event_name: "PostToolUseFailure", tool_name: "Bash", tool_input: { command }, tool_use_id: id, error }, id, sig)) as Out;
        return out.hookSpecificOutput?.additionalContext ?? "";
      },
    };
  }

  test("a new line after the cd: the environment it names runs the call (one execution there, or a refusal before any launch), never the one before", async () => {
    if (process.platform === "win32") return;
    const { alpha, beta, gamma, ran } = await threeComputers();
    const driver = driverOn(alpha);
    const s = session(driver);
    try {
      const first = await s.bash("cd home/Beta/proj && cat who");
      expect(first).toMatchObject({ kind: "ran", isError: false });
      expect((first as { text: string }).text).toContain("Beta");
      expect(ran.Beta).toHaveLength(1);

      // One call, a new line after the cd: Gamma's folder, then a command.
      const second = await s.bash("cd home/Gamma/proj\ncat who");
      expect(ran.Beta).toHaveLength(1);
      if (second.kind === "refused") {
        expect(ran.Gamma).toHaveLength(0);
      } else {
        expect(second.kind).toBe("ran");
        expect(ran.Gamma.map((x) => x.command)).toEqual(["cat who"]);
        expect((second as { text: string }).text).toContain("Gamma");
        expect((second as { text: string }).text).not.toContain("Beta");
      }

      // A CRLF after the cd is a line end too.
      const crlf = await s.bash("cd home/Beta/proj && cat who");
      expect(crlf).toMatchObject({ kind: "ran", isError: false });
      const beforeCrlf = ran.Beta.length;
      const third = await s.bash("cd home/Gamma/proj\r\ncat who");
      expect(ran.Beta).toHaveLength(beforeCrlf);
      if (third.kind === "ran") expect((third as { text: string }).text).toContain("Gamma");

      // The same with a write on the second line: Beta's folder is never touched.
      const again = await s.bash("cd home/Beta/proj && cat who");
      expect(again).toMatchObject({ kind: "ran", isError: false });
      const beforeWrite = ran.Beta.length;
      const write = await s.bash("cd home/Gamma/proj\necho x > mark");
      expect(existsSync(join(beta.home, "proj", "mark"))).toBe(false);
      expect(ran.Beta).toHaveLength(beforeWrite);
      if (write.kind === "refused") expect(existsSync(join(gamma.home, "proj", "mark"))).toBe(false);
      else {
        expect(write.kind).toBe("ran");
        expect(readFileSync(join(gamma.home, "proj", "mark"), "utf8")).toBe("x\n");
      }
    } finally {
      await driver.stop();
    }
  }, 90_000);

  test("a cd to a folder that isn't there: no copy lands, the source is as it was, and the folder is not the session's", async () => {
    if (process.platform === "win32") return;
    const { alpha, beta, gamma } = await threeComputers();
    const driver = driverOn(alpha);
    const s = session(driver);
    try {
      const copy = await s.bash("cd home/Beta/absent && cp home/Beta/proj/who home/Gamma/land");
      expect(copy.kind === "refused" || (copy.kind === "ran" && copy.isError)).toBe(true);
      expect(existsSync(join(gamma.home, "land"))).toBe(false);
      expect(readFileSync(join(beta.home, "proj", "who"), "utf8")).toBe("Beta\n");
      // Nothing was remembered: the next call, with no cd, is the session's own shell's.
      expect((await s.bash("echo after")).kind).toBe("local");

      // The control, a command that is not a copy: the same, and the same after it.
      const cat = await s.bash("cd home/Beta/absent && cat who");
      expect(cat.kind === "refused" || (cat.kind === "ran" && cat.isError)).toBe(true);
      expect((await s.bash("echo after")).kind).toBe("local");
    } finally {
      await driver.stop();
    }
  }, 90_000);

  test("a cd of the command's own inside: the next call's folder agrees with where the shell was, or the result says plainly that only the starting folder is kept", async () => {
    if (process.platform === "win32") return;
    const { alpha } = await threeComputers();
    const driver = driverOn(alpha);
    const s = session(driver);
    try {
      const first = await s.bash("cd home/Beta/proj && cd sub && cat who");
      expect(first).toMatchObject({ kind: "ran", isError: false });
      expect((first as { text: string }).text).toContain("Beta/sub");
      const next = await s.bash("cat who");
      expect(next.kind).toBe("ran");
      const agrees = (next as { text: string }).text.includes("Beta/sub");
      const saidSo = /only the folder it started in, home\/Beta\/proj, is kept/.test((first as { text: string }).text);
      expect(agrees || saidSo).toBe(true);
    } finally {
      await driver.stop();
    }
  }, 90_000);

  test("a failed chain that names another environment's path names one environment as the one that ran it, in everything the model is told", async () => {
    if (process.platform === "win32") return;
    const { alpha } = await threeComputers();
    const driver = driverOn(alpha);
    const s = session(driver);
    try {
      const command = "cd home/Beta/proj && cat home/Gamma/proj/who";
      const failed = await s.bash(command);
      expect(failed).toMatchObject({ kind: "ran", isError: true });
      const context = await s.failureContext(failed.id, command, (failed as { text: string }).text);
      const told = `${(failed as { text: string }).text}\n${context}`;
      const names = new Set([...told.matchAll(/ran on ([A-Za-z0-9]+)/g)].map((m) => m[1]));
      expect([...names]).toEqual(["Beta"]);
    } finally {
      await driver.stop();
    }
  }, 90_000);

  test("`cd home/Beta/proj &&` with nothing after it is refused before anything runs, and is not a folder choice", async () => {
    if (process.platform === "win32") return;
    const { alpha, ran } = await threeComputers();
    const driver = driverOn(alpha);
    const s = session(driver);
    try {
      const incomplete = await s.bash("cd home/Beta/proj &&");
      expect(incomplete.kind).toBe("refused");
      expect(ran.Beta).toHaveLength(0);
      expect((await s.bash("echo after")).kind).toBe("local");
    } finally {
      await driver.stop();
    }
  }, 90_000);

  test("`printf '%s' cd` is data: it does not mark the shell as moved, so the next cross-computer cp goes by the direct path", async () => {
    if (process.platform === "win32") return;
    const { alpha, beta, gamma } = await threeComputers();
    const driver = driverOn(alpha);
    const s = session(driver);
    try {
      expect((await s.bash("printf '%s' cd")).kind).toBe("local");
      const copy = await s.bash("cp home/Beta/proj/who home/Gamma/land");
      expect(copy).toMatchObject({ kind: "ran", isError: false });
      expect(readFileSync(join(gamma.home, "land"), "utf8")).toBe("Beta\n");
      expect(readFileSync(join(beta.home, "proj", "who"), "utf8")).toBe("Beta\n");
    } finally {
      await driver.stop();
    }
  }, 90_000);

  test("a trailing `# comment` is not an operand: the copy goes by the direct path, from the starting folder or from a cd's", async () => {
    if (process.platform === "win32") return;
    const { alpha, gamma } = await threeComputers();
    const driver = driverOn(alpha);
    const s = session(driver);
    try {
      const plain = await s.bash("cp home/Beta/proj/who home/Gamma/c1 # keep a copy");
      expect(plain).toMatchObject({ kind: "ran", isError: false });
      expect(readFileSync(join(gamma.home, "c1"), "utf8")).toBe("Beta\n");
      const inFolder = await s.bash("cd home/Beta/proj && cp who home/Gamma/c2 # keep a copy");
      expect(inFolder).toMatchObject({ kind: "ran", isError: false });
      expect(readFileSync(join(gamma.home, "c2"), "utf8")).toBe("Beta\n");
    } finally {
      await driver.stop();
    }
  }, 90_000);

  test("what stays the session's own shell's (a line that doesn't start with a plain cd picks no environment): each, in a fresh session, runs nothing on Beta or Gamma", async () => {
    if (process.platform === "win32") return;
    const { alpha, ran } = await threeComputers();
    for (const command of [
      "cd -- home/Beta/proj && pwd",
      "pushd home/Beta/proj && pwd",
      "cd ./home/Beta/proj && pwd",
      "(cd home/Beta/proj && pwd)",
      "cd home/Beta/proj || echo fallback",
      "cd home/Beta/proj | cat",
      "git -C home/Beta/proj status",
      "python home/Beta/job.py",
      "cd home/Beta/my\\ folder && pwd",
      "cp home/Beta/proj/who home/Gamma/b && echo ok",
      "cp home/Beta/proj/who home/Gamma/b 2>log",
      "/bin/cp home/Beta/proj/who home/Gamma/b",
    ]) {
      // A fresh session each (an earlier `cd` or `pushd` would mark the shell as moved, and every later row local).
      const driver = driverOn(alpha);
      try {
        expect([command, (await session(driver).bash(command)).kind]).toEqual([command, "local"]);
      } finally {
        await driver.stop();
      }
    }
    expect(ran.Beta).toEqual([]);
    expect(ran.Gamma).toEqual([]);
  }, 90_000);
});
