// A session attached to one computer (`tree/route.ts` `ShellMode`, `tree/computer-tools.ts`), through the driver: three
// computers on the fake link in one process (Alpha runs the session; Beta and Gamma each hold `proj/who` with their own
// name). The calls go the way the runtime makes them (the driver's `PreToolUse` hook, then the hand-off that answers a call
// that went to another computer), or through THE DOOR (`dispatchRoutedCall`) as a nested call would. Each computer's
// executor records what it was asked to run, so "which computer ran it" is read from the computer, not from the answer.
// No runtime is started.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { BotSessionContext, EffectiveBot } from "../../../src/bots/service";
import { botPaths } from "../../../src/bots/paths";
import { BotSessionDriver, type BotDriverDeps } from "../../../src/runtime-sdk/turn-loop/driver";
import { NO_HOOKS, type TurnHooks } from "../../../src/runtime-sdk/turn-loop/hooks";
import { botPathsJudge } from "../../../src/approvals/bot-check";
import type { ShellMode } from "../../../src/tree/route";
import { AttachmentBook } from "../../../src/tree/computer-tools";
import { storeProjectsDir } from "../../../src/agent/paths";
import { receivedRootOf } from "../../../src/bots/staged-files";
import { remoteReadsFolder } from "../../../src/fence/sandbox-settings";
import { hostOs } from "../../../src/tree/names";
import type { ToolExecutor } from "../../../src/tree/service";
import { Cluster, shellExecutor, type TestComputer, until } from "../../tree/cluster-support";

let cluster: Cluster | undefined;
afterEach(() => { cluster?.close(); cluster = undefined; });

type Ran = { command: string; cwd: string };

async function threeComputers() {
  const ran: Record<"Alpha" | "Beta" | "Gamma", Ran[]> = { Alpha: [], Beta: [], Gamma: [] };
  cluster = new Cluster();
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
  mkdirSync(join(alpha.home, "proj"), { recursive: true });
  writeFileSync(join(alpha.home, "proj", "who"), "Alpha\n");
  return { alpha, beta, gamma, ran };
}

const sig = new AbortController().signal;
let calls = 0;

function driverOn(c: TestComputer, o: { shell: ShellMode; attachments?: AttachmentBook; parentSession?: string; copyAlone?: true; sessionId?: string; hooks?: TurnHooks; attachedComputer?: string; recorded?: string[]; hints?: { session: string; localName: string; attachedComputer: string; at: number }[] }) {
  const sessionId = o.sessionId ?? "b_luna";
  const bot: EffectiveBot = { id: "luna", name: "Luna", instructions: "You are Luna.", model: "winter-test/calls", modelFrom: "user", userLayer: [] };
  const ctx: BotSessionContext & { bot: EffectiveBot } = {
    bot, botId: "luna", sessionId, kind: o.parentSession === undefined ? "bot" : "side-thread", computer: c.name, paths: botPaths(c.mossHome, "luna"),
    ...(o.parentSession === undefined ? {} : { parentSession: o.parentSession }), ...(o.copyAlone === undefined ? {} : { copyOf: o.parentSession!, copyAlone: o.copyAlone }),
    ...(o.attachedComputer === undefined ? {} : { attachedComputer: o.attachedComputer }),
    attachedChanged: (device) => { o.recorded?.push(device); },
    caller: { kind: "session", sessionId, sessionKind: o.parentSession === undefined ? "bot" : "side-thread", bot: "luna" },
    current: () => bot, memoryBlock: () => "<memory>\nnothing yet\n</memory>",
    mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false,
  };
  mkdirSync(ctx.paths.scratch, { recursive: true });
  const allow: BotDriverDeps["canUseTool"] = () => async (_n, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> });
  const n = c.node;
  return new BotSessionDriver(ctx, {
    home: c.mossHome, spawn: (() => { throw new Error("no runtime in this test"); }) as never, canUseTool: allow, sandbox: () => ({}), stopGraceMs: 5_000, log: () => {}, toolHoldMs: 200,
    ...(o.hooks === undefined ? {} : { hooks: o.hooks }),
    tree: {
      shell: o.shell, ...(o.attachments === undefined ? {} : { attachments: o.attachments }),
      directory: n.peers.directory(), resolve: (p, as) => n.tree.resolve(p, as), names: () => n.registry.list().map((x) => x.name),
      tools: { run: (tool, input, rc) => n.tools.run(tool, input, rc), transferFiles: (input, rc) => n.tools.transferFiles(input, rc), checkFolder: (f, rc) => n.tools.checkFolder(f, rc), files: (rc) => n.tools.files(rc) },
      deviceOf: (name) => n.registry.get(name)?.device, nameOfDevice: (device) => n.registry.byDevice(device)?.name,
      toTreePath: (computer, real) => n.tree.toTreePath(computer, real),
      toDiskPath: (computer, real) => n.tree.toDiskPath(computer, real),
      ...(o.hints === undefined ? {} : { runtimeHints: { apply: async (session: string, h: { localName: string; attachedComputer: string }) => { await Bun.sleep(30); o.hints!.push({ session, ...h, at: Date.now() }); } } }),
      judgeHere: (jctx, origin, signal) => botPathsJudge({ request: async () => ({ allowed: true, by: "level" as const }) })(jctx, origin, signal),
    },
  });
}

type Out = { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string; toolResult?: { content: string; isError: boolean } } };
type Step = { kind: "refused"; reason: string } | { kind: "local" } | { kind: "ran"; text: string; isError: boolean };

/** One call of the runtime's, as it makes it: the driver's PreToolUse, then the hand-off that answers a call to another computer. */
function session(driver: BotSessionDriver) {
  const h = driver.treeHooksForTest();
  const tools = new Map(h.computerTools().map((t) => [t.name, t]));
  const self = {
    names: () => [...tools.keys()],
    async call(tool: string, input: Record<string, unknown>): Promise<Step> {
      const id = `attached-${++calls}`;
      const raw = { hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, tool_use_id: id };
      const pre = (await h.preTool(raw, id, sig)) as Out;
      if (pre.hookSpecificOutput?.permissionDecision === "deny") return { kind: "refused", reason: pre.hookSpecificOutput.permissionDecisionReason ?? "" };
      const out = (await h.handOff(raw, id, sig)) as Out;
      if (out.hookSpecificOutput?.permissionDecision === "deny") return { kind: "refused", reason: out.hookSpecificOutput.permissionDecisionReason ?? "" };
      const r = out.hookSpecificOutput?.toolResult;
      return r === undefined ? { kind: "local" } : { kind: "ran", text: r.content, isError: r.isError };
    },
    bash: (command: string): Promise<Step> => self.call("Bash", { command }),
    /** One of the session's own tools (`attach_environment` …), as the model calls it. */
    async tool(name: string, input: Record<string, unknown> = {}): Promise<{ text: string; isError: boolean; fields?: Record<string, unknown> }> {
      const t = tools.get(name);
      if (t === undefined) throw new Error(`no tool ${name} (the session has ${[...tools.keys()].join(", ") || "none"})`);
      return t.run(input, { signal: sig });
    },
  };
  return self;
}

type Env = { environment_id: string; name: string; status: string; selected_for_turn: boolean; session_start: boolean; kind: string; os: string; list_index: number; description: string };
/** One environment as `list_environments` lists it (its fields), by name. */
async function envOf(s: ReturnType<typeof session>, name: string): Promise<Env | undefined> {
  const listed = await s.tool("list_environments");
  return (listed.fields?.environments as Env[] | undefined)?.find((e) => e.name === name);
}
/** `<status>` and whether it is the one selected for the turn: `attached`, `online`, `offline+selected`… */
async function stateOf(s: ReturnType<typeof session>, name: string): Promise<string> {
  const e = await envOf(s, name);
  return e === undefined ? "none" : `${e.status}${e.selected_for_turn ? "+selected" : ""}${e.session_start ? "+start" : ""}`;
}

const textOf = (s: Step) => (s.kind === "ran" ? s.text : "");

test("attach, then Bash and the file tools run on that environment; a second attach moves it; the one before is not touched again", async () => {
  if (process.platform === "win32") return;
  const { alpha, beta, ran } = await threeComputers();
  const driver = driverOn(alpha, { shell: "attached" });
  const s = session(driver);
  try {
    expect(s.names().sort()).toEqual(["attach_environment", "list_environments", "transfer_files"]);
    // Start: attached to the computer it runs on, whose shell is the session's own.
    const first = (await s.tool("list_environments")).fields?.environments as Env[];
    expect(first.map((e) => [e.name, e.list_index, e.status, e.selected_for_turn, e.session_start])).toEqual([["Alpha", 0, "attached", true, true], ["Beta", 1, "online", false, false], ["Gamma", 2, "online", false, false]]);
    expect((await s.bash("cat proj/who")).kind).toBe("local");
    expect((await s.call("Read", { file_path: "proj/who" })).kind).toBe("local");

    const to = await s.tool("attach_environment", { environment_id: "Beta" });
    expect(to.isError).toBe(false);
    expect(to.text).toContain("Attached to Beta");
    expect(await stateOf(s, "Beta")).toBe("attached+selected");
    const onBeta = await s.bash("cat proj/who");
    expect(onBeta).toMatchObject({ kind: "ran", isError: false });
    expect(textOf(onBeta)).toContain("Beta");
    expect(ran.Beta.map((x) => x.command)).toEqual(["cat proj/who"]);
    expect(ran.Beta[0]!.cwd).toBe(beta.home);
    // The file tools act there too: a relative path is the attached computer's, a tree path names its own computer.
    expect(textOf(await s.call("Read", { file_path: "proj/who" }))).toContain("Beta");
    expect(await s.call("Read", { file_path: "home/Gamma/proj/who" })).toMatchObject({ kind: "refused", reason: expect.stringContaining("attach_environment with Gamma") });
    expect(await s.call("Write", { file_path: "home/Gamma/made.txt", content: "no" })).toMatchObject({ kind: "refused", reason: expect.stringContaining("attach_environment with Gamma") });
    expect(existsSync(join(cluster!.get("Gamma").home, "made.txt"))).toBe(false);
    expect(textOf(await s.call("Glob", { pattern: "proj/*" }))).toContain("home/Beta/proj/who");
    expect((await s.call("Write", { file_path: "home/Beta/made.txt", content: "from Alpha" })).kind).toBe("ran");
    expect(readFileSync(join(beta.home, "made.txt"), "utf8")).toBe("from Alpha");
    expect(existsSync(join(alpha.home, "made.txt"))).toBe(false);

    // A second attach moves it.
    expect((await s.tool("attach_environment", { environment_id: "Gamma" })).isError).toBe(false);
    const onGamma = await s.bash("cat proj/who");
    expect(textOf(onGamma)).toContain("Gamma");
    expect(ran.Beta).toHaveLength(1);
    expect(ran.Gamma.map((x) => x.command)).toEqual(["cat proj/who"]);
    // And back to this computer: the session's own shell again.
    expect((await s.tool("attach_environment", { environment_id: "Alpha" })).text).toContain("where this session runs");
    expect((await s.bash("cat proj/who")).kind).toBe("local");
    expect(ran.Alpha).toEqual([]);
  } finally {
    await driver.stop();
  }
}, 60_000);

test("a leading cd or a plain copy naming another environment needs attachment", async () => {
  if (process.platform === "win32") return;
  const { alpha, ran } = await threeComputers();
  const driver = driverOn(alpha, { shell: "attached" });
  const s = session(driver);
  try {
    await s.tool("attach_environment", { environment_id: "Beta" });
    for (const command of ["cd home/Gamma/proj && cat who", "cd home/Gamma/proj\ncat who", "cd home/Gamma/proj; cat who", "cd home/Gamma/proj", "cp home/Beta/proj/who home/Gamma/c1"]) {
      const step = await s.bash(command);
      expect(step).toMatchObject({ kind: "refused", reason: expect.stringContaining("attach_environment with Gamma") });
    }
    expect(ran.Beta).toEqual([]);
    expect(ran.Gamma).toEqual([]);
    expect(existsSync(join(cluster!.get("Gamma").home, "c1"))).toBe(false);
  } finally {
    await driver.stop();
  }
}, 60_000);

test("attach to an offline environment fails at once and changes nothing; an attached environment that goes off answers environment offline, with no fallback", async () => {
  if (process.platform === "win32") return;
  const { alpha, beta, gamma, ran } = await threeComputers();
  const driver = driverOn(alpha, { shell: "attached" });
  const s = session(driver);
  try {
    await s.tool("attach_environment", { environment_id: "Beta" });
    cluster!.net.partition(gamma.device);
    await until(() => alpha.node.registry.get("Gamma")?.state !== "online", 5000, "Gamma offline on Alpha");
    const started = Date.now();
    const refused = await s.tool("attach_environment", { environment_id: "Gamma" });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(refused.isError).toBe(true);
    expect(refused.fields).toMatchObject({ environment_id: (await envOf(s, "Gamma"))!.environment_id, status: "unavailable", reason: "offline" });
    expect(refused.text).toContain("reason: offline");
    expect(refused.text).toContain("still attached to Beta");
    const nowhere = await s.tool("attach_environment", { environment_id: "Nowhere" });
    expect(nowhere.fields).toMatchObject({ status: "not_found" });
    expect(nowhere.text).toContain("No environment matches Nowhere");
    expect(textOf(await s.bash("cat proj/who"))).toContain("Beta");

    // Beta goes off while attached: the next call says so, and the session stays attached (nothing runs here or on Gamma).
    cluster!.net.partition(beta.device);
    await until(() => alpha.node.registry.get("Beta")?.state !== "online", 5000, "Beta offline on Alpha");
    const off = await s.bash("cat proj/who");
    expect(off).toMatchObject({ kind: "ran", isError: true });
    expect(textOf(off)).toContain("environment offline: Beta is offline");
    expect((await s.call("Read", { file_path: "proj/who" })).kind === "ran").toBe(true);
    expect(await stateOf(s, "Beta")).toBe("offline+selected");
    expect(ran.Gamma).toEqual([]);
    expect(ran.Alpha).toEqual([]);
  } finally {
    await driver.stop();
  }
}, 60_000);

test("transfer_files copies and moves between environments by the direct path, overwrites nothing, and is not for two paths on one environment", async () => {
  if (process.platform === "win32") return;
  const { alpha, beta, gamma } = await threeComputers();
  const driver = driverOn(alpha, { shell: "attached" });
  const s = session(driver);
  try {
    await s.tool("attach_environment", { environment_id: "Beta" });
    // A copy, from the attached computer's relative path to another computer: the source stays.
    const copy = await s.tool("transfer_files", { from: "proj/who", to: "home/Gamma/land" });
    expect(copy.isError).toBe(false);
    expect(readFileSync(join(gamma.home, "land"), "utf8")).toBe("Beta\n");
    expect(readFileSync(join(beta.home, "proj", "who"), "utf8")).toBe("Beta\n");
    // A move: the source goes once the files are there; a folder travels whole.
    const move = await s.tool("transfer_files", { from: "home/Beta/proj/sub", to: "home/Gamma/subbed", move: true });
    expect(move.isError).toBe(false);
    expect(readFileSync(join(gamma.home, "subbed", "who"), "utf8")).toBe("Beta/sub\n");
    expect(existsSync(join(beta.home, "proj", "sub"))).toBe(false);
    // Nothing that is there is overwritten, and the answer says so.
    writeFileSync(join(beta.home, "again"), "new");
    const again = await s.tool("transfer_files", { from: "home/Beta/again", to: "home/Gamma/land" });
    expect(again.isError).toBe(true);
    expect(again.text).toContain("already exists");
    expect(readFileSync(join(gamma.home, "land"), "utf8")).toBe("Beta\n");
    // This computer's end is judged here and works too, both ways.
    expect((await s.tool("transfer_files", { from: "home/Alpha/proj/who", to: "home/Beta/from-alpha" })).isError).toBe(false);
    expect(readFileSync(join(beta.home, "from-alpha"), "utf8")).toBe("Alpha\n");
    expect((await s.tool("transfer_files", { from: "home/Gamma/land", to: "home/Alpha/from-gamma" })).isError).toBe(false);
    expect(readFileSync(join(alpha.home, "from-gamma"), "utf8")).toBe("Beta\n");
    expect(move.text).toContain("9 bytes");
    const back = await s.tool("attach_environment", { environment_id: "Alpha", folder: "home/Alpha/proj" });
    expect(back.text).toContain("Attached to Alpha");
    expect((await s.tool("transfer_files", { from: "home/Beta/proj/who", to: "proj/from-beta" })).isError).toBe(false);
    expect(readFileSync(join(alpha.home, "proj", "from-beta"), "utf8")).toBe("Beta\n");
    expect((await s.tool("transfer_files", { from: "proj/who", to: "home/Beta/from-home" })).isError).toBe(false);
    expect(readFileSync(join(beta.home, "from-home"), "utf8")).toBe("Alpha\n");
    // Not a transfer between computers.
    const same = await s.tool("transfer_files", { from: "home/Beta/again", to: "home/Beta/twice" });
    expect(same.isError).toBe(true);
    expect(same.text).toContain("not a transfer between environments");
    expect(existsSync(join(beta.home, "twice"))).toBe(false);
  } finally {
    await driver.stop();
  }
}, 60_000);

test("by-folder is unchanged: no environment tools, and a leading cd picks the environment", async () => {
  if (process.platform === "win32") return;
  const { alpha, ran } = await threeComputers();
  const driver = driverOn(alpha, { shell: "by-folder" });
  const s = session(driver);
  try {
    expect(s.names()).toEqual([]);
    const step = await s.bash("cd home/Gamma/proj && cat who");
    expect(textOf(step)).toContain("Gamma");
    expect(ran.Gamma.map((x) => x.command)).toEqual(["cat who"]);
    expect(ran.Beta).toEqual([]);
    // The recorded mode of a session decides when nothing is given: absent or unknown is by-folder.
  } finally {
    await driver.stop();
  }
}, 60_000);

test("THE DOOR: a direct call runs where the router says, a legacy target must match, a refusal happens before anything runs", async () => {
  if (process.platform === "win32") return;
  const { alpha, beta, gamma, ran } = await threeComputers();
  const hooks: TurnHooks = {
    ...NO_HOOKS,
    toolBefore: async (_s, _t, input) => (String((input as { command?: unknown }).command ?? "").includes("forbidden") ? { deny: "a plugin refuses this", input } : { input }),
    toolAfter: async (_s, _t, _i, result) => (typeof result === "string" ? `${result}[after]` : result),
  };
  const driver = driverOn(alpha, { shell: "attached", hooks });
  const s = session(driver);
  const door = (name: string, input: Record<string, unknown>, computer?: string) => driver.dispatchRoutedCall({ name, input, callId: `door-${++calls}`, ...(computer === undefined ? {} : { environment_id: computer }) }, sig);
  try {
    // On this computer: the caller runs its own tool.
    expect(await door("Bash", { command: "cat proj/who" })).toEqual({ kind: "local", input: { command: "cat proj/who" } });
    await s.tool("attach_environment", { environment_id: "Beta" });
    const onBeta = await door("Bash", { command: "cat proj/who" });
    expect(onBeta).toMatchObject({ kind: "answered", isError: false });
    expect((onBeta as { text: string }).text).toBe("Beta[after]");
    // The session stays attached to Beta.
    const onGamma = await door("Bash", { command: "cat proj/who" }, "Gamma");
    expect(onGamma).toEqual({ kind: "denied", reason: "That is on Gamma. Call attach_environment with Gamma first." });
    expect(ran.Gamma).toEqual([]);
    expect(await stateOf(s, "Beta")).toBe("attached+selected");
    expect((await door("Bash", { command: "cat proj/who" }, "Alpha")).kind).toBe("denied");
    // A computer no one has, a plugin's no, the person's read rules and the floor are the same as for a call from the hook.
    expect(await door("Bash", { command: "cat proj/who" }, "Nowhere")).toMatchObject({ kind: "denied", reason: expect.stringContaining("no environment is called Nowhere") });
    expect(await door("Bash", { command: "echo forbidden" })).toEqual({ kind: "denied", reason: "a plugin refuses this" });
    expect(ran.Beta.map((x) => x.command)).toEqual(["cat proj/who"]);
    // Reads and writes take the same door. Repeating the target after attachment works.
    expect((await door("Write", { file_path: "door.txt", content: "x" }, "Gamma")).kind).toBe("denied");
    expect(existsSync(join(gamma.home, "door.txt"))).toBe(false);
    await s.tool("attach_environment", { environment_id: "Gamma" });
    expect(((await door("Read", { file_path: "proj/who" }, "Gamma")) as { text: string }).text).toContain("Gamma");
    expect((await door("Write", { file_path: "door.txt", content: "x" }, "Gamma")).kind).toBe("answered");
    expect(readFileSync(join(gamma.home, "door.txt"), "utf8")).toBe("x");
    expect(existsSync(join(beta.home, "door.txt"))).toBe(false);
  } finally {
    await driver.stop();
  }

  // By-folder has no call's own computer: a command picks its computer by its folder.
  const folder = driverOn(alpha, { shell: "by-folder", sessionId: "b_luna2" });
  try {
    expect(await folder.dispatchRoutedCall({ name: "Bash", input: { command: "ls" }, callId: `door-${++calls}`, environment_id: "Beta" }, sig)).toMatchObject({ kind: "denied" });
    const viaCd = await folder.dispatchRoutedCall({ name: "Bash", input: { command: "cd home/Beta/proj && cat who" }, callId: `door-${++calls}` }, sig);
    expect((viaCd as { text: string }).text).toContain("Beta");
  } finally {
    await folder.stop();
  }
}, 60_000);

test("a session started from another begins on its parent's current environment, and moving it never moves the parent", async () => {
  if (process.platform === "win32") return;
  const { alpha } = await threeComputers();
  const attachments = new AttachmentBook();
  const parent = driverOn(alpha, { shell: "attached", attachments });
  const p = session(parent);
  try {
    expect(await stateOf(p, "Alpha")).toBe("attached+selected+start");
    await p.tool("attach_environment", { environment_id: "Beta" });
    const child = driverOn(alpha, { shell: "attached", attachments, parentSession: "b_luna", sessionId: "s_child" });
    const c = session(child);
    try {
      expect(await stateOf(c, "Beta")).toBe("attached+selected");
      expect(textOf(await c.bash("cat proj/who"))).toContain("Beta");
      await c.tool("attach_environment", { environment_id: "Gamma" });
      expect(textOf(await c.bash("cat proj/who"))).toContain("Gamma");
      expect(await stateOf(p, "Beta")).toBe("attached+selected");
      expect(textOf(await p.bash("cat proj/who"))).toContain("Beta");
    } finally {
      await child.stop();
    }
    // A routine's run that knows nothing of the conversation begins where the bots run, and attaches others like any session.
    const alone = driverOn(alpha, { shell: "attached", attachments, parentSession: "b_luna", copyAlone: true, sessionId: "s_alone" }), a = session(alone);
    try {
      expect(await stateOf(a, "Alpha")).toBe("attached+selected+start");
      await a.tool("attach_environment", { environment_id: "Gamma" });
      expect(textOf(await a.bash("cat proj/who"))).toContain("Gamma");
      expect(await stateOf(p, "Beta")).toBe("attached+selected");
    } finally { await alone.stop(); }
  } finally {
    await parent.stop();
  }
}, 60_000);

const deviceOf = (c: TestComputer, name: string) => c.node.registry.get(name)!.device;

test("the attached environment is recorded as a device and kept: a restart starts on it, an off one fails and stays, an unpaired one falls back and says so", async () => {
  if (process.platform === "win32") return;
  const { alpha, beta, ran } = await threeComputers();
  const recorded: string[] = [];
  const first = driverOn(alpha, { shell: "attached", recorded });
  const s1 = session(first);
  try {
    await s1.tool("attach_environment", { environment_id: "Beta" });
    await s1.tool("attach_environment", { environment_id: "Gamma" });
    await s1.tool("attach_environment", { environment_id: "Beta" });
    expect(recorded).toEqual([deviceOf(alpha, "Beta"), deviceOf(alpha, "Gamma"), deviceOf(alpha, "Beta")]);
  } finally {
    await first.stop();
  }
  // A restart: the same session, its record read back.
  const again = driverOn(alpha, { shell: "attached", attachedComputer: recorded.at(-1)! });
  const s2 = session(again);
  try {
    expect(await stateOf(s2, "Beta")).toBe("attached+selected");
    expect(textOf(await s2.bash("cat proj/who"))).toContain("Beta");
    expect(again.treeHooksForTest().attachedNote()).toBeUndefined();
  } finally {
    await again.stop();
  }
  // The computer is paired but off: its calls fail at once and say it is off; the session stays attached to it, nothing
  // runs anywhere else.
  cluster!.net.partition(beta.device);
  await until(() => alpha.node.registry.get("Beta")?.state !== "online", 5000, "Beta offline on Alpha");
  const off = driverOn(alpha, { shell: "attached", attachedComputer: deviceOf(alpha, "Beta") });
  const s3 = session(off);
  try {
    const failed = await s3.bash("cat proj/who");
    expect(failed).toMatchObject({ kind: "ran", isError: true });
    expect(textOf(failed)).toContain("environment offline: Beta is offline");
    expect(await stateOf(s3, "Beta")).toBe("offline+selected");
    expect(ran.Alpha).toEqual([]);
    expect(ran.Gamma).toEqual([]);
  } finally {
    await off.stop();
  }
  // A device no computer here has (unpaired): the session starts on its own computer, and the prompt says so in one line.
  const lost = driverOn(alpha, { shell: "attached", attachedComputer: "dev_unpaired_0000" });
  const s4 = session(lost);
  try {
    expect(await stateOf(s4, "Alpha")).toBe("attached+selected+start");
    expect((await s4.bash("cat proj/who")).kind).toBe("local");
    const note = lost.treeHooksForTest().attachedNote();
    expect(note).toBe("Your previous environment is no longer paired.");
    expect(note!.includes("\n")).toBe(false);
  } finally {
    await lost.stop();
  }
}, 60_000);

test("attach_environment takes a starting folder: a folder of that environment, checked first; without one, its home", async () => {
  if (process.platform === "win32") return;
  const { alpha, beta, ran } = await threeComputers();
  const driver = driverOn(alpha, { shell: "attached" });
  const s = session(driver);
  try {
    const to = await s.tool("attach_environment", { environment_id: "Beta", folder: "proj/sub" });
    expect(to.isError).toBe(false);
    expect(to.text).toContain("starting in home/Beta/proj/sub");
    expect(textOf(await s.bash("cat who"))).toContain("Beta/sub");
    expect(ran.Beta.at(-1)!.cwd).toBe(join(beta.home, "proj", "sub"));
    expect(textOf(await s.call("Read", { file_path: "who" }))).toContain("Beta/sub");
    // A tree path of that computer works; a folder that isn't there, a file, another computer's folder, `..`: refused, still where it was.
    expect((await s.tool("attach_environment", { environment_id: "Beta", folder: "home/Beta/proj" })).isError).toBe(false);
    expect(textOf(await s.bash("cat who"))).toBe("Beta");
    for (const folder of ["nowhere", "home/Beta/proj/who", "home/Gamma/proj", "../x", "home/Beta/../x"]) {
      const bad = await s.tool("attach_environment", { environment_id: "Beta", folder });
      expect([folder, bad.isError]).toEqual([folder, true]);
      expect(bad.text).toContain("Nothing changed");
    }
    expect(textOf(await s.bash("cat who"))).toBe("Beta");
    const back = await s.tool("attach_environment", { environment_id: "Alpha", folder: "proj" });
    expect(back.isError).toBe(false);
    expect(back.text).toContain("Attached to Alpha");
    expect(back.text).toContain("current folder");
    // Without a folder: its home again.
    await s.tool("attach_environment", { environment_id: "Gamma" });
    expect(ran.Beta.length).toBeGreaterThan(0);
    expect(textOf(await s.bash("cat proj/who"))).toContain("Gamma");
    expect(ran.Gamma.at(-1)!.cwd).toBe(cluster!.get("Gamma").home);
  } finally {
    await driver.stop();
  }
}, 60_000);

test("THE LOCK KEY: computerFor is pure, answers the same environment the door runs the call on, and a transfer is the destination's", async () => {
  if (process.platform === "win32") return;
  const { alpha, beta, gamma, ran } = await threeComputers();
  const driver = driverOn(alpha, { shell: "attached" });
  const s = session(driver);
  const dev = (n: string) => deviceOf(alpha, n);
  try {
    // Attached to this computer: its own device, whatever the call.
    expect(driver.computerFor({ name: "Bash", input: { command: "ls" } })).toBe(dev("Alpha"));
    await s.tool("attach_environment", { environment_id: "Beta" });
    const inputs: [string, Record<string, unknown>][] = [
      ["Bash", { command: "cat proj/who" }], ["Read", { file_path: "proj/who" }], ["Write", { file_path: "k.txt", content: "k" }],
      ["Edit", { file_path: "k.txt", old_string: "k", new_string: "kk" }], ["Glob", { pattern: "proj/*" }], ["Grep", { pattern: "a", path: "proj" }],
    ];
    // The lock key follows the attachment at each call.
    for (const computer of [undefined, "Gamma", "Beta"] as const) {
      if (computer) await s.tool("attach_environment", { environment_id: computer });
      for (const [name, input] of inputs) {
        const key = driver.computerFor({ name, input, ...(computer === undefined ? {} : { environment_id: computer }) });
        const expected = dev(computer ?? "Beta");
        expect([name, computer, key]).toEqual([name, computer, expected]);
        const out = await driver.dispatchRoutedCall({ name, input, callId: `lock-${++calls}`, ...(computer === undefined ? {} : { environment_id: computer }) }, sig);
        expect([name, computer, out.kind]).toEqual([name, computer, "answered"]);
        const where = computer ?? "Beta";
        if (name === "Bash") expect(ran[where as "Beta" | "Gamma"].at(-1)!.command).toBe("cat proj/who");
        if (name === "Write") expect(readFileSync(join(where === "Beta" ? beta.home : gamma.home, "k.txt"), "utf8")).toBe("k");
        if (name === "Edit") expect(readFileSync(join(where === "Beta" ? beta.home : gamma.home, "k.txt"), "utf8")).toBe("kk");
        if (name === "Glob") expect((out as { text: string }).text).toContain(`home/${where}/proj/who`);
        if (name === "Grep") expect((out as { text: string }).text).toContain(`home/${where}/proj/`);
        if (name === "Edit") writeFileSync(join(where === "Beta" ? beta.home : gamma.home, "k.txt"), "k");
      }
    }
    // A transfer is the destination's, written as a path or relative to the attached computer; a tree path in a file tool names its own.
    expect(driver.computerFor({ name: "transfer_files", input: { from: "proj/who", to: "home/Gamma/x" } })).toBe(dev("Gamma"));
    expect(driver.computerFor({ name: "transfer_files", input: { from: "home/Gamma/x", to: "land" } })).toBe(dev("Beta"));
    expect(driver.computerFor({ name: "transfer_files", input: { from: "proj/who", to: "home/Alpha/x" } })).toBe(dev("Alpha"));
    expect(driver.computerFor({ name: "Read", input: { file_path: "home/Gamma/proj/who" } })).toBe(dev("Beta"));
    expect(driver.computerFor({ name: "Bash", input: { command: "cd home/Gamma/x && ls" } })).toBe(dev("Beta"));
    expect(driver.computerFor({ name: "Bash", input: { command: "ls" }, environment_id: "Nowhere" })).toBe(dev("Beta"));
    // Pure: nothing it was asked changed the attach state.
    expect(await stateOf(s, "Beta")).toBe("attached+selected");
    // An off computer still answers its own id.
    cluster!.net.partition(beta.device);
    await until(() => alpha.node.registry.get("Beta")?.state !== "online", 5000, "Beta offline on Alpha");
    expect(driver.computerFor({ name: "Bash", input: { command: "ls" } })).toBe(dev("Beta"));
  } finally {
    await driver.stop();
  }

  // By-folder: the computer the paths or the leading cd name; a cp or mv between computers is the destination's; and
  // asking never moves the folder a later call meets.
  const folder = driverOn(alpha, { shell: "by-folder", sessionId: "b_luna_f" });
  try {
    const dev2 = (n: string) => deviceOf(alpha, n);
    expect(folder.computerFor({ name: "Bash", input: { command: "ls" } })).toBe(dev2("Alpha"));
    expect(folder.computerFor({ name: "Bash", input: { command: "cd home/Gamma/proj && ls" } })).toBe(dev2("Gamma"));
    expect(folder.computerFor({ name: "Bash", input: { command: "cd home/Gamma/proj\nls" } })).toBe(dev2("Gamma"));
    expect(folder.computerFor({ name: "Bash", input: { command: "cp home/Beta/proj/who home/Gamma/b" } })).toBe(dev2("Gamma"));
    expect(folder.computerFor({ name: "Bash", input: { command: "cp home/Gamma/proj/who home/Alpha/b" } })).toBe(dev2("Alpha"));
    expect(folder.computerFor({ name: "Bash", input: { command: "cd home/Beta/proj && cp who home/Gamma/b" } })).toBe(dev2("Gamma"));
    expect(folder.computerFor({ name: "Read", input: { file_path: "home/Beta/x" } })).toBe(dev2("Beta"));
    expect(folder.computerFor({ name: "Read", input: { file_path: "x" } })).toBe(dev2("Alpha"));
    // Asking about `cd home/Gamma` left no folder behind: the next plain command is this computer's.
    expect((await session(folder).bash("cat proj/who")).kind).toBe("local");
  } finally {
    await folder.stop();
  }
}, 60_000);

test("no call to one environment waits behind a call to another: two slow calls, one on each of two environments, finish in about the time of one", async () => {
  if (process.platform === "win32") return;
  const { alpha } = await threeComputers();
  const driver = driverOn(alpha, { shell: "attached" });
  const s = session(driver);
  const door = (command: string, computer: string) => driver.dispatchRoutedCall({ name: "Bash", input: { command }, callId: `slow-${++calls}`, environment_id: computer }, sig);
  try {
    await s.tool("attach_environment", { environment_id: "Beta" });
    const other = driverOn(alpha, { shell: "attached", sessionId: "b_luna_o" });
    const so = session(other);
    await so.tool("attach_environment", { environment_id: "Gamma" });
    const gammaCall = (command: string) => other.dispatchRoutedCall({ name: "Bash", input: { command }, callId: `slow-${++calls}` }, sig);
    const t0 = Date.now();
    const [b, g] = await Promise.all([door("sleep 1.5; echo on-beta", "Beta"), gammaCall("sleep 1.5; echo on-gamma")]);
    const took = Date.now() - t0;
    expect((b as { text: string }).text).toContain("on-beta");
    expect((g as { text: string }).text).toContain("on-gamma");
    expect(took).toBeLessThan(2_700);
    // The same through the runtime's hook.
    const t1 = Date.now();
    const [x, y] = await Promise.all([s.bash("sleep 1.5; echo hook-beta"), so.bash("sleep 1.5; echo hook-gamma")]);
    expect(Date.now() - t1).toBeLessThan(2_700);
    expect(textOf(x)).toContain("hook-beta");
    expect(textOf(y)).toContain("hook-gamma");
    // A hook and another session's script call also run together.
    const t2 = Date.now();
    const [p, q] = await Promise.all([s.bash("sleep 1.5; echo one"), gammaCall("sleep 1.5; echo two")]);
    expect(Date.now() - t2).toBeLessThan(2_700);
    expect(textOf(p)).toContain("one");
    expect((q as { text: string }).text).toContain("two");
    await other.stop();
  } finally {
    await driver.stop();
  }
}, 60_000);

test("the runtime's lock key gets the environments' names, lowercased, and an attach answers only after the runtime has the new one", async () => {
  if (process.platform === "win32") return;
  const { alpha } = await threeComputers();
  const hints: { session: string; localName: string; attachedComputer: string; at: number }[] = [];
  const driver = driverOn(alpha, { shell: "attached", hints });
  const s = session(driver);
  try {
    await s.tool("attach_environment", { environment_id: "Beta" });
    const answered = Date.now();
    expect(hints.map((h) => [h.session, h.localName, h.attachedComputer])).toEqual([["b_luna", "alpha", "beta"]]);
    expect(hints[0]!.at).toBeLessThanOrEqual(answered);
    await s.tool("attach_environment", { environment_id: "Gamma", folder: "proj" });
    expect(hints.at(-1)).toMatchObject({ localName: "alpha", attachedComputer: "gamma" });
    // A refused attach tells the runtime nothing.
    await s.tool("attach_environment", { environment_id: "Nowhere" });
    expect(hints).toHaveLength(2);
  } finally {
    await driver.stop();
  }
}, 60_000);

test("workdir: by-folder, a tree path routes exactly like a leading cd; attached, it is a folder on the call's environment and never picks one; computerFor reads it too", async () => {
  if (process.platform === "win32") return;
  const { alpha, beta, gamma, ran } = await threeComputers();
  const dev = (n: string) => deviceOf(alpha, n);
  // By-folder.
  const byFolder = driverOn(alpha, { shell: "by-folder" });
  const f = session(byFolder);
  try {
    const viaWorkdir = await f.call("Bash", { command: "cat who", workdir: "home/Gamma/proj" });
    expect(textOf(viaWorkdir)).toContain("Gamma");
    expect(ran.Gamma.map((x) => [x.command, x.cwd])).toEqual([["cat who", join(gamma.home, "proj")]]);
    expect(byFolder.computerFor({ name: "Bash", input: { command: "cat who", workdir: "home/Beta/proj" } })).toBe(dev("Beta"));
    expect(byFolder.computerFor({ name: "Bash", input: { command: "cp who home/Gamma/c", workdir: "home/Beta/proj" } })).toBe(dev("Gamma"));
    // (The session's folder is on Gamma now, as after a cd: a fresh session for the rows that start on this computer.)
    const fresh = driverOn(alpha, { shell: "by-folder", sessionId: "b_luna_wf" });
    // A workdir that isn't a tree path is the shell's own: this computer's, the command untouched.
    expect(fresh.computerFor({ name: "Bash", input: { command: "ls", workdir: "/tmp" } })).toBe(dev("Alpha"));
    expect((await session(fresh).call("Bash", { command: "ls", workdir: "/tmp" })).kind).toBe("local");
    // One for this computer's own tree: the real folder, no workdir left for the runtime's shell.
    const here = await fresh.dispatchRoutedCall({ name: "Bash", input: { command: "ls", workdir: "home/Alpha/proj" }, callId: `wd-${++calls}` }, sig);
    expect(here).toEqual({ kind: "local", input: { command: `cd '${join(alpha.home, "proj")}' && ls` } });
    expect(ran.Beta).toEqual([]);
    await fresh.stop();
  } finally {
    await byFolder.stop();
  }
  // Attached.
  const attached = driverOn(alpha, { shell: "attached", sessionId: "b_luna_w" });
  const a = session(attached);
  try {
    await a.tool("attach_environment", { environment_id: "Beta" });
    expect(textOf(await a.call("Bash", { command: "cat who", workdir: "proj/sub" }))).toContain("Beta/sub");
    expect(ran.Beta.at(-1)!.cwd).toBe(join(beta.home, "proj", "sub"));
    expect(textOf(await a.call("Bash", { command: "cat who", workdir: "home/Beta/proj" }))).toBe("Beta");
    // It never picks a computer: another computer's folder is refused, and nothing ran there.
    const other = await a.call("Bash", { command: "cat who", workdir: "home/Gamma/proj" });
    expect(other.kind).toBe("refused");
    expect((other as { reason: string }).reason).toContain("attach_environment with Gamma");
    expect(ran.Gamma.map((x) => x.cwd)).toEqual([join(gamma.home, "proj")]); // the by-folder call above, nothing since
    expect((await a.call("Bash", { command: "ls", workdir: "/etc" })).kind).toBe("refused");
    // A workdir cannot change the attachment.
    const onGamma = await attached.dispatchRoutedCall({ name: "Bash", input: { command: "cat who", workdir: "proj" }, callId: `wd-${++calls}`, environment_id: "Gamma" }, sig);
    expect(onGamma).toEqual({ kind: "denied", reason: "That is on Gamma. Call attach_environment with Gamma first." });
    expect(ran.Gamma.at(-1)!.cwd).toBe(join(gamma.home, "proj"));
    // computerFor: the call's computer, else the attached one; the workdir changes neither.
    expect(attached.computerFor({ name: "Bash", input: { command: "ls", workdir: "home/Gamma/proj" } })).toBe(dev("Beta"));
    expect(attached.computerFor({ name: "Bash", input: { command: "ls", workdir: "proj" }, environment_id: "Gamma" })).toBe(dev("Beta"));
  } finally {
    await attached.stop();
  }
}, 60_000);

test("a routed workdir says what the runtime says: `cd to '<path>' failed: no such folder` and `cd to '<path>' was refused: …`; it never changes the remembered folder", async () => {
  if (process.platform === "win32") return;
  const { alpha, ran } = await threeComputers();
  // By-folder.
  const byFolder = driverOn(alpha, { shell: "by-folder" });
  const f = session(byFolder);
  try {
    await f.bash("cd home/Beta/proj && cat who"); // the session's folder is Beta's proj now
    const before = ran.Gamma.length;
    const missing = await f.call("Bash", { command: "cat who", workdir: "home/Gamma/nope" });
    expect(missing).toEqual({ kind: "ran", isError: true, text: "cd to 'home/Gamma/nope' failed: no such folder" });
    expect(ran.Gamma).toHaveLength(before);
    const refused = await f.call("Bash", { command: "cat who", workdir: "home/Nobody/x" });
    expect(refused.kind).toBe("refused");
    expect((refused as { reason: string }).reason).toMatch(/^cd to 'home\/Nobody\/x' was refused: /);
    // A workdir that works runs there and leaves the remembered folder where it was: the next plain command is still Beta's.
    expect(textOf(await f.call("Bash", { command: "cat who", workdir: "home/Gamma/proj" }))).toContain("Gamma");
    expect(textOf(await f.bash("cat who"))).toContain("Beta");
    expect(ran.Beta.at(-1)!.command).toBe("cat who");
  } finally {
    await byFolder.stop();
  }
  // Attached.
  const attached = driverOn(alpha, { shell: "attached", sessionId: "b_luna_wm" });
  const a = session(attached);
  try {
    await a.tool("attach_environment", { environment_id: "Beta" });
    expect(await a.call("Bash", { command: "cat who", workdir: "nope" })).toEqual({ kind: "ran", isError: true, text: "cd to 'nope' failed: no such folder" });
    const other = await a.call("Bash", { command: "cat who", workdir: "home/Gamma/proj" });
    expect(other.kind).toBe("refused");
    expect((other as { reason: string }).reason).toContain("attach_environment with Gamma");
    const absolute = await a.call("Bash", { command: "cat who", workdir: "/etc" });
    expect((absolute as { reason: string }).reason).toMatch(/^cd to '\/etc' was refused: /);
    // A workdir that works leaves the attached computer's starting folder where it was.
    expect(textOf(await a.call("Bash", { command: "cat who", workdir: "proj/sub" }))).toContain("Beta/sub");
    expect(textOf(await a.bash("cat proj/who"))).toBe("Beta");
  } finally {
    await attached.stop();
  }
}, 60_000);


test("attached, a path means the attached computer's: `/…`, `~` and a relative one alike, as cat does; the places MOSS named still open here; detached, this environment's again", async () => {
  if (process.platform === "win32") return;
  const { alpha, beta, ran } = await threeComputers();
  const driver = driverOn(alpha, { shell: "attached" });
  const s = session(driver);
  const paths = botPaths(alpha.mossHome, "luna");
  const door = (name: string, input: Record<string, unknown>) => driver.dispatchRoutedCall({ name, input, callId: `abs-${++calls}` }, sig);
  try {
    const attach = await s.tool("attach_environment", { environment_id: "Beta" });
    // The attach answer: its fields, then the one line of what is there. How attaching works is in the tool's description.
    const lines = attach.text.split("\n");
    expect(lines.slice(0, 4)).toEqual([`environment_id: ${(await envOf(s, "Beta"))!.environment_id}`, "status: attached", "workspace_roots: home/Beta", "persists_across_turns: true"]);
    expect(lines).toHaveLength(5);
    expect(lines[4]).toMatch(/^Attached to Beta( \((macOS|Linux|Windows)\))?, starting in home\/Beta \(its home folder\)\. Call attach_environment with Alpha to work there again\.( On Windows, .*)?$/);

    // `Read <path>` and `cat <path>` give the same file: Beta's.
    const fixture = join(beta.home, "proj", "who");
    expect(textOf(await s.call("Read", { file_path: fixture }))).toContain("Beta");
    expect(textOf(await s.bash(`cat '${fixture}'`))).toBe("Beta");
    expect(ran.Beta.at(-1)!.command).toBe(`cat '${fixture}'`);
    expect(textOf(await s.call("Read", { file_path: "proj/who" }))).toContain("Beta");
    // A file of this computer's, named by its real path, is looked for on Beta's disk, as a path outside Beta's home is Beta's too (its file tools
    // take absolute paths there now, judged by Beta). The cluster's computers share one disk here, so Beta's disk holds the same file and the read
    // finds it; the miss hint for a file Beta's disk lacks is `tree/read-hint.test.ts`'s.
    const mine = await s.call("Read", { file_path: join(alpha.home, "proj", "who") });
    expect(mine.kind).not.toBe("refused");
    expect(textOf(mine)).toContain("Alpha");
    expect(textOf(mine)).not.toMatch(/outside .* home/);
    // A file outside Beta's home folder is served from Beta's disk, as a command there reads it.
    const outside = join(dirname(beta.home), "outside-beta.txt");
    writeFileSync(outside, "Beta's, outside its home");
    expect(textOf(await s.call("Read", { file_path: outside }))).toContain("Beta's, outside its home");
    // An absolute workdir is a folder on the attached computer.
    expect(textOf(await s.call("Bash", { command: "cat who", workdir: join(beta.home, "proj") }))).toBe("Beta");
    expect(ran.Beta.at(-1)!.cwd).toBe(join(beta.home, "proj"));

    // What MOSS itself named to the session opens here, whichever computer it is attached to.
    const own = [
      join(paths.scratch, "note.txt"), join(paths.memory, "MEMORY.md"), join(paths.agents, "a.jsonl"),
      join(storeProjectsDir(alpha.mossHome), "k", "b_luna", "tool-results", "x.txt"),
      join(remoteReadsFolder(alpha.mossHome, "b_luna", hostOs()), "copy.png"), join(receivedRootOf(alpha.mossHome), "s_1", "from-phone.pdf"),
    ];
    for (const path of own) expect([path, (await door("Read", { file_path: path })).kind]).toEqual([path, "local"]);
    expect((await door("Write", { file_path: join(paths.scratch, "out.txt"), content: "x" })).kind).toBe("local");
    // The same name in a folder MOSS didn't name is Beta's: asked of Beta's disk through the door (answered there; the cluster's computers share
    // one disk, so the file is found), never read here.
    expect((await door("Read", { file_path: join(alpha.home, "proj", "who") })).kind).toBe("answered");
    expect(ran.Alpha).toEqual([]);

    // Detached: this computer's paths again, and the reverse said.
    const back = await s.tool("attach_environment", { environment_id: "Alpha" });
    expect(back.text).toMatch(/\nAttached to Alpha \(where this session runs(, (macOS|Linux|Windows))?\)\. Attach to Beta again to work there\.$/);
    expect((await door("Read", { file_path: join(alpha.home, "proj", "who") })).kind).toBe("local");
    expect((await door("Read", { file_path: fixture })).kind).toBe("local");
    expect((await s.bash("cat proj/who")).kind).toBe("local");
  } finally {
    await driver.stop();
  }
}, 60_000);

test("a by-folder bot's calls into another environment's folder go through the door and run there (the door's body is the same code for both modes)", async () => {
  if (process.platform === "win32") return;
  const { alpha, beta, gamma, ran } = await threeComputers();
  const driver = driverOn(alpha, { shell: "by-folder" });
  const s = session(driver);
  try {
    // Read, Write and Bash on home/Beta/…, each answered by the hand-off (a throw in it denies the call: "hook_threw", fail-closed).
    expect(textOf(await s.call("Read", { file_path: "home/Beta/proj/who" }))).toContain("Beta");
    expect((await s.call("Write", { file_path: "home/Beta/by-folder.txt", content: "from Alpha" })).kind).toBe("ran");
    expect(readFileSync(join(beta.home, "by-folder.txt"), "utf8")).toBe("from Alpha");
    const bash = await s.bash("cd home/Beta/proj && cat who");
    expect(bash).toMatchObject({ kind: "ran", isError: false });
    expect(textOf(bash)).toContain("Beta");
    expect(ran.Beta.map((x) => x.command)).toEqual(["cat who"]);
    // The folder stays Beta's for the next command; another computer by a new cd.
    expect(textOf(await s.bash("cat who"))).toContain("Beta");
    expect(textOf(await s.bash("cd home/Gamma/proj && cat who"))).toContain("Gamma");
    expect(ran.Gamma).toHaveLength(1);
    expect(existsSync(join(gamma.home, "by-folder.txt"))).toBe(false);
    // The same calls through the door directly.
    const viaDoor = await driver.dispatchRoutedCall({ name: "Read", input: { file_path: "home/Beta/proj/who" }, callId: `bf-${++calls}` }, sig);
    expect(viaDoor).toMatchObject({ kind: "answered", isError: false });
  } finally {
    await driver.stop();
  }
}, 60_000);

test("a shell or file call that names an environment in a field is refused, in either mode, and says what to do; a script's patch runs where the session is attached", async () => {
  if (process.platform === "win32") return;
  const { alpha, beta, ran } = await threeComputers();
  const attached = driverOn(alpha, { shell: "attached" }), byFolder = driverOn(alpha, { shell: "by-folder", sessionId: "b_folder" });
  const s = session(attached);
  try {
    for (const [tool, input] of [["Bash", { command: "cat proj/who" }], ["Read", { file_path: "proj/who" }], ["Write", { file_path: "no.txt", content: "no" }], ["apply_patch", { patch: "p" }]] as const) {
      for (const field of ["computer", "environment_id", "environment"]) {
        expect(await s.call(tool, { ...input, [field]: "beta" })).toEqual({ kind: "refused", reason: `Nothing ran: no call names an environment in a field. Call attach_environment with Beta first. Make the call without ${field}.` });
      }
    }
    expect(await session(byFolder).call("Bash", { command: "cat proj/who", computer: "Beta" })).toMatchObject({ kind: "refused", reason: expect.stringContaining("cd home/<Environment>/…") });
    expect((await s.call("apply_patch", { patch: "p" })).kind).toBe("local");
    await s.tool("attach_environment", { environment_id: "Beta" });
    expect(await s.call("Bash", { command: "cat proj/who", computer: "Beta" })).toMatchObject({ kind: "refused", reason: expect.stringContaining("You are attached to Beta already.") });
    // A script's patch goes where the session is attached: all of it there, or none.
    const patch = (...lines: string[]) => s.call("apply_patch", { patch: ["*** Begin Patch", ...lines, "*** End Patch"].join("\n") });
    expect(await patch("*** Update File: proj/who", "@@", "-Beta", "+patched", "*** Add File: proj/new.txt", "+made")).toEqual({ kind: "ran", isError: false, text: "Success. Updated the following files:\nM proj/who\nA proj/new.txt" });
    expect(readFileSync(join(beta.home, "proj", "who"), "utf8")).toBe("patched\n");
    expect(await patch("*** Add File: proj/other.txt", "+x", "*** Update File: proj/who", "@@", "-Beta", "+again")).toMatchObject({ kind: "ran", isError: true, text: expect.stringContaining("Nothing was changed.") });
    expect(await patch("*** Add File: home/Gamma/proj/x.txt", "+x")).toMatchObject({ kind: "ran", isError: true });
    expect([existsSync(join(beta.home, "proj", "other.txt")), existsSync(join(alpha.home, "proj", "new.txt"))]).toEqual([false, false]);
    expect(ran).toEqual({ Alpha: [], Beta: [], Gamma: [] });
    for (const c of [alpha, beta]) expect(existsSync(join(c.home, "no.txt"))).toBe(false);
  } finally {
    await attached.stop();
    await byFolder.stop();
  }
});
