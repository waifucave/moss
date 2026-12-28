// Tools across environments, normal tool mode (the owner's decision of 2026-12-18), through a bot's driver on two engines on
// the fake link in one process: Alpha runs the session, Beta is another of the person's computers. Each computer's MCP host is a
// fake that records the calls it was asked to run ("which computer ran it" is read from the computer, not from the answer):
//
// * `screen`: a built-in that acts on a machine's screen (a bundled plugin with a native helper, `followsAttach`), on Alpha and,
//   unless a row says otherwise, on Beta;
// * `notes`: a plugin installed at home (Alpha) only;
// * `forge`: a plugin only Beta has, with a nested input schema.
//
// No runtime is started: the session's tools, its plugin servers and its core tools are the ones a runtime opened now would get.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import type { Caller } from "@waifucave/moss-protocol";
import type { WinterMcpServerInstance } from "@waifucave/clover-agent-sdk";
import type { BotSessionContext, EffectiveBot } from "../../../src/bots/service";
import { botPaths } from "../../../src/bots/paths";
import { BotSessionDriver, type BotDriverDeps } from "../../../src/runtime-sdk/turn-loop/driver";
import { NO_HOOKS, type TurnHooks } from "../../../src/runtime-sdk/turn-loop/hooks";
import type { BotMcpServer, McpRunner } from "../../../src/runtime-sdk/turn-loop/servers";
import { botPathsJudge } from "../../../src/approvals/bot-check";
import { AttachmentBook } from "../../../src/tree/computer-tools";
import type { McpResult, McpServerPlacement } from "../../../src/computers/mcp";
import { otherComputersLine } from "../../../src/bots/prompt";
import { devicesBlock } from "../../../src/runtime-sdk/turn-loop/prompt";
import { phoneNoShellLine } from "../../../src/tree/route";
import { toolsNamedIn } from "../../helpers/named-tools";
import { Cluster, type TestComputer, until } from "../../tree/cluster-support";

let cluster: Cluster | undefined;
afterEach(() => { cluster?.close(); cluster = undefined; });

type Ran = { on: string; server: string; tool: string; input: Record<string, unknown> };

const NESTED = {
  type: "object" as const,
  properties: {
    target: { type: "string" },
    options: {
      type: "object",
      properties: { depth: { type: "integer" }, flags: { type: "array", items: { type: "string" } } },
      required: ["depth"],
      additionalProperties: false,
    },
  },
  required: ["target", "options"],
};

/** Each computer's screenshot (base64 of a few bytes: which screen it is). */
const SHOT: Record<string, string> = { Alpha: Buffer.from("alpha-screen").toString("base64"), Beta: Buffer.from("beta-screen").toString("base64") };

const FORGE: BotMcpServer = {
  server: "forge", plugin: "forge-kit", computers: ["Beta"], reachable: true,
  tools: [{ name: "build", description: "Builds the project with the forge.", inputSchema: NESTED, load: "on-demand" }],
};

/** One of the person's own apps (`macPart`), on the environments named. */
const calendar = (computers: string[], more: Partial<BotMcpServer> = {}): BotMcpServer => ({
  server: "calendar", plugin: "moss/mac-calendar", computers, reachable: true,
  tools: [{ name: "FindEvents", description: "Looks up the person's appointments between two days.", inputSchema: { type: "object", properties: { from: { type: "string" } } }, load: "on-demand" }], ...more,
});

async function twoEngines(o: { betaHasScreen?: boolean; betaBlocks?: string; calendarOn?: string[] } = {}) {
  const ran: Ran[] = [];
  cluster = new Cluster();
  const placements = new Map<string, McpServerPlacement>([
    ["screen", { name: "screen", kind: "local", computers: o.betaHasScreen === false ? ["Alpha"] : ["Alpha", "Beta"] }],
    ["notes", { name: "notes", kind: "local", computers: ["Alpha"] }],
    ["forge", { name: "forge", kind: "local", computers: ["Beta"] }],
    ["calendar", { name: "calendar", kind: "local", computers: o.calendarOn ?? [] }],
  ]);
  const mcp = (name: string) => ({
    placement: (s: string) => placements.get(s),
    fields: () => ({}),
    // The fake host (and, for `screen`, its fake helper): it records the call on the computer that runs it.
    call: async (c: { server: string; tool: string; input: Record<string, unknown>; as: Caller }): Promise<McpResult> => {
      ran.push({ on: name, server: c.server, tool: c.tool, input: c.input });
      // A screenshot: the picture of the screen it was taken on.
      if (c.tool === "shot") return { content: [{ type: "image", data: SHOT[name]!, mimeType: "image/png" }] };
      return { content: [{ type: "text", text: `${c.server}.${c.tool} ran on ${name}` }] };
    },
    scratch: () => `home/${name}/scratch`,
    // Where another computer's files are saved here (the engine's own folder for that device).
    peerFiles: (device: string) => ({ folder: `home/${name}/peer-files/of-${device}`, write: () => {} }),
    // The person's Tools-tab choice on Beta.
    ...(name === "Beta" && o.betaBlocks !== undefined
      ? { setting: (tool: string) => (tool === o.betaBlocks ? { setting: "deny" as const, message: `${tool} is set to Always block on Beta` } : undefined) }
      : {}),
  });
  const alpha = await cluster.add("Alpha", { mcp });
  const beta = await cluster.add("Beta", { mcp });
  alpha.bots.push("luna");
  await cluster.join();
  for (const c of [alpha, beta]) await c.node.registry.setLevel(c.name, "automatic", { via: "terminal" });
  await until(() => alpha.node.registry.get("Beta")?.level === "automatic", 5000, "Beta's level on Alpha");
  return { alpha, beta, ran, placements };
}

const sig = new AbortController().signal;
let calls = 0;

/** The bot's session on `c`, attached mode. Its plugin servers are home's (`servers`, which records whether it was asked for one
 *  home's list), the tools only Beta has are `FORGE` (`remoteOnly`), and its runner is the computer's own MCP router. */
function driverOn(c: TestComputer, o: { placements: Map<string, McpServerPlacement>; hooks?: TurnHooks; asked?: ({ oneHome?: boolean } | undefined)[]; visited?: readonly string[]; recorded?: (readonly string[])[]; remote?: BotMcpServer[]; own?: BotMcpServer[] }) {
  const sessionId = "b_luna";
  const bot: EffectiveBot = { id: "luna", name: "Luna", instructions: "You are Luna.", model: "winter-test/calls", modelFrom: "user", userLayer: [] };
  const ctx: BotSessionContext & { bot: EffectiveBot } = {
    bot, botId: "luna", sessionId, kind: "bot", computer: c.name, paths: botPaths(c.mossHome, "luna"),
    caller: { kind: "session", sessionId, sessionKind: "bot", bot: "luna" },
    current: () => bot, memoryBlock: () => "<memory>\nnothing yet\n</memory>",
    mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false,
    // The attach record's environments, as the host kept them (a restart starts from them), and where a change is recorded.
    ...(o.visited === undefined ? {} : { attachedVisited: o.visited }),
    visitedChanged: (v: readonly string[]) => { o.recorded?.push([...v]); },
  };
  mkdirSync(ctx.paths.scratch, { recursive: true });
  const allow: BotDriverDeps["canUseTool"] = () => async (_n, input) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> });
  const n = c.node;
  const home = (oneHome: boolean): BotMcpServer[] => [
    { server: "notes", plugin: "notes-kit", computers: o.placements.get("notes")!.computers, reachable: true, tools: [{ name: "write", inputSchema: { type: "object", properties: { text: { type: "string" } } }, load: "preload" }] },
    {
      server: "screen", plugin: "screen-kit", computers: o.placements.get("screen")!.computers, reachable: true,
      tools: [{ name: "act", inputSchema: { type: "object", properties: { x: { type: "number" } } }, load: "preload", ...(oneHome ? { followsAttach: true as const } : {}) }],
    },
  ];
  return new BotSessionDriver(ctx, {
    home: c.mossHome, spawn: (() => { throw new Error("no runtime in this test"); }) as never, canUseTool: allow, sandbox: () => ({}), stopGraceMs: 5_000, log: () => {}, toolHoldMs: 200,
    ...(o.hooks === undefined ? {} : { hooks: o.hooks }),
    mcp: {
      servers: (_ctx, so) => { o.asked?.push(so); return [...home(so?.oneHome === true), ...(o.own ?? [])]; },
      remoteOnly: () => o.remote ?? [FORGE],
      runner: n.mcp! as unknown as McpRunner,
    },
    tree: {
      shell: "attached", attachments: new AttachmentBook(),
      directory: n.peers.directory(), resolve: (p, as) => n.tree.resolve(p, as), names: () => n.registry.list().map((x) => x.name),
      tools: { run: (tool, input, rc) => n.tools.run(tool, input, rc), transferFiles: (input, rc) => n.tools.transferFiles(input, rc), checkFolder: (f, rc) => n.tools.checkFolder(f, rc) },
      deviceOf: (name) => n.registry.get(name)?.device, nameOfDevice: (device) => n.registry.byDevice(device)?.name,
      toTreePath: (computer, real) => n.tree.toTreePath(computer, real),
      toDiskPath: (computer, real) => n.tree.toDiskPath(computer, real),
      judgeHere: (jctx, origin, signal) => botPathsJudge({ request: async () => ({ allowed: true, by: "level" as const }) })(jctx, origin, signal),
    },
  });
}

function session(driver: BotSessionDriver) {
  const h = driver.treeHooksForTest();
  const tool = async (name: string, input: Record<string, unknown> = {}) => {
    const t = h.computerTools().find((x) => x.name === name);
    if (t === undefined) throw new Error(`no tool ${name} (the session has ${h.computerTools().map((x) => x.name).join(", ") || "none"})`);
    return t.run(input, { signal: sig });
  };
  /** A plugin tool's call as the runtime makes it: the session's own server for it. */
  const plugin = async (server: BotMcpServer, name: string, input: Record<string, unknown>) => {
    const r = (await (h.pluginServer(server).instance as WinterMcpServerInstance).callTool(name, input)) as { content: { type: string; text?: string; data?: string; mimeType?: string }[]; isError?: boolean };
    return { text: r.content.map((x) => x.text ?? "").join("\n"), isError: r.isError === true, content: r.content };
  };
  return { h, tool, plugin };
}

const textOf = (r: { text: string }) => r.text;

test("the tools array is byte-for-byte the same before and after an attach, one home's list, run_tool in it and no tool only Beta has", async () => {
  if (process.platform === "win32") return;
  const { alpha, placements } = await twoEngines();
  const asked: ({ oneHome?: boolean } | undefined)[] = [];
  const s = session(driverOn(alpha, { placements, asked }));
  const before = s.h.toolList();
  expect((await s.tool("attach_environment", { environment_id: "Beta" })).isError).toBe(false);
  const after = s.h.toolList();
  expect(after).toBe(before);
  expect(after).toContain('"name":"run_tool"');
  expect(after).not.toContain("mcp__forge__");
  // No `computer` field on a tool of a server two computers run.
  expect(after).not.toContain('"computer"');
  expect(asked.length).toBeGreaterThan(0);
  expect(asked.every((a) => a?.oneHome === true)).toBe(true);
});

test("what an attached bot reads about its environments names no tool it doesn't have", async () => {
  if (process.platform === "win32") return;
  const { alpha, placements } = await twoEngines();
  const s = session(driverOn(alpha, { placements }));
  const list = JSON.parse(s.h.toolList()) as { name: string; description?: string }[];
  const has = new Set(list.map((t) => t.name));
  const read = [
    otherComputersLine({ computer: "Alpha", scratch: "home/Alpha/scratch", shell: "attached" }),
    devicesBlock("Alpha", [{ name: "Alpha", online: true }, { name: "Beta", online: true }], false, true),
    ...list.map((t) => t.description ?? ""),
    textOf(await s.tool("list_environments")),
    textOf(await s.tool("attach_environment", { environment_id: "Beta" })),
    textOf(await s.tool("attach_environment", { environment_id: "Alpha" })),
    phoneNoShellLine("Sam-s-iPhone", "Alpha"),
  ];
  expect(read.flatMap((text) => toolsNamedIn(text).filter((name) => !has.has(name)))).toEqual([]);
  // The rule sees a name it should: the sentence that stood here before.
  expect(toolsNamedIn("The Browser tool opens a new tab on the environment you are attached to")).toEqual(["Browser"]);
});

test("computer use attached elsewhere runs there, by that environment's host, and not here", async () => {
  if (process.platform === "win32") return;
  const { alpha, placements, ran } = await twoEngines();
  const s = session(driverOn(alpha, { placements }));
  const screen: BotMcpServer = { server: "screen", plugin: "screen-kit", computers: placements.get("screen")!.computers, reachable: true, tools: [{ name: "act", inputSchema: { type: "object" }, followsAttach: true }] };
  // At home first: it runs on Alpha.
  expect(textOf(await s.plugin(screen, "act", { x: 1 }))).toBe("screen.act ran on Alpha");
  await s.tool("attach_environment", { environment_id: "Beta" });
  const r = await s.plugin(screen, "act", { x: 2 });
  expect(r).toMatchObject({ text: "screen.act ran on Beta", isError: false });
  expect(ran.map((x) => `${x.on} ${x.server}.${x.tool} ${JSON.stringify(x.input)}`)).toEqual(['Alpha screen.act {"x":1}', 'Beta screen.act {"x":2}']);
});

test("no helper there: the one line, and nothing runs anywhere", async () => {
  if (process.platform === "win32") return;
  const { alpha, placements, ran } = await twoEngines({ betaHasScreen: false });
  const s = session(driverOn(alpha, { placements }));
  const screen: BotMcpServer = { server: "screen", plugin: "screen-kit", computers: placements.get("screen")!.computers, reachable: true, tools: [{ name: "act", inputSchema: { type: "object" }, followsAttach: true }] };
  await s.tool("attach_environment", { environment_id: "Beta" });
  const r = await s.plugin(screen, "act", { x: 1 });
  expect(r.isError).toBe(true);
  expect(r.text).toBe("That is on Alpha. Call attach_environment with Alpha first.");
  expect(ran).toEqual([]);
});

test("a plugin only at home needs attachment there", async () => {
  if (process.platform === "win32") return;
  const { alpha, placements, ran } = await twoEngines();
  const s = session(driverOn(alpha, { placements }));
  const notes: BotMcpServer = { server: "notes", plugin: "notes-kit", computers: ["Alpha"], reachable: true, tools: [{ name: "write", inputSchema: { type: "object" } }] };
  await s.tool("attach_environment", { environment_id: "Beta" });
  expect(textOf(await s.plugin(notes, "write", { text: "hi" }))).toBe("That is on Alpha. Call attach_environment with Alpha first.");
  expect(ran).toEqual([]);
});

test("both direct and wrapped calendar calls use the attached environment", async () => {
  if (process.platform === "win32") return;
  const { alpha, placements, ran } = await twoEngines({ calendarOn: ["Alpha", "Beta"] });
  const own = calendar(["Alpha", "Beta"]);
  const s = session(driverOn(alpha, { placements, own: [own], remote: [calendar(["Beta"], { home: true })] }));
  await s.tool("attach_environment", { environment_id: "Beta" });
  expect(await s.plugin(own, "FindEvents", { from: "today" })).toMatchObject({ text: "calendar.FindEvents ran on Beta", isError: false });
  // The search shows home's own alone, and nothing of it as another environment's.
  expect((await s.h.glossary({ query: "calendar" })).text).not.toContain("run with run_tool");
  const there = await s.tool("run_tool", { tool: "mcp__calendar__FindEvents", environment_id: "Beta", arguments: { from: "today" } });
  expect(there).toMatchObject({ text: "calendar.FindEvents ran on Beta", isError: false });
  const here = await s.tool("run_tool", { tool: "mcp__calendar__FindEvents", environment_id: "Alpha", arguments: {} });
  expect(here).toMatchObject({ isError: true, text: "That is on Alpha. Call attach_environment with Alpha first." });
  expect(ran.map((x) => x.on)).toEqual(["Beta", "Beta"]);
});

test("only Beta has the calendar: found before attaching and run only while attached; once Beta is off, the one line says who has it and that it is off", async () => {
  if (process.platform === "win32") return;
  const { alpha, beta, placements, ran } = await twoEngines({ calendarOn: ["Beta"] });
  const s = session(driverOn(alpha, { placements, remote: [FORGE, calendar(["Beta"])] }));
  const found = await s.h.glossary({ query: "am I free tonight calendar" });
  expect(found.text).toContain('mcp__calendar__FindEvents on Beta (attach with attach_environment first, then run with run_tool: {"tool": "mcp__calendar__FindEvents", "arguments"');
  // Other plugins are searchable too.
  expect((await s.h.glossary({ query: "forge build" })).text).toContain("mcp__forge__build");
  const call = () => s.tool("run_tool", { tool: "mcp__calendar__FindEvents", environment_id: "Beta", arguments: { from: "today" } });
  expect(await call()).toMatchObject({ isError: true, text: "That is on Beta. Call attach_environment with Beta first." });
  expect(ran).toEqual([]);
  await s.tool("attach_environment", { environment_id: "Beta" });
  expect(await call()).toMatchObject({ text: "calendar.FindEvents ran on Beta", isError: false });
  cluster!.net.partition(alpha.device, beta.device);
  await until(() => alpha.node.peers.directory().get("Beta")?.online !== true, 5000, "Beta off on Alpha");
  const off = (await s.h.glossary({ query: "calendar" })).text;
  expect(off).toContain("Apple Calendar: only Beta has it, and that environment is off now");
  expect(off).not.toContain("run with run_tool");
  expect(await call()).toMatchObject({ isError: true, text: "environment offline: Beta is offline, so mcp__calendar__FindEvents didn't run." });
  expect(ran.map((x) => x.on)).toEqual(["Beta"]);
});

test("Glossary finds a tool only Beta has before attachment, with its schema, marked run with run_tool; the attach answer says so in one line", async () => {
  if (process.platform === "win32") return;
  const { alpha, placements } = await twoEngines();
  const s = session(driverOn(alpha, { placements }));
  const unseen = await s.h.glossary({ query: "forge build" });
  expect(unseen.text).toContain("mcp__forge__build");
  const attached = await s.tool("attach_environment", { environment_id: "Beta" });
  expect(attached.text).toContain("Beta has 1 tool this environment doesn't: the tool search finds it");
  const found = await s.h.glossary({ query: "forge build" });
  expect(found.text).toContain('mcp__forge__build on Beta (attach with attach_environment first, then run with run_tool: {"tool": "mcp__forge__build", "arguments"');
  expect(found.text).toContain(`Input schema: ${JSON.stringify(NESTED)}`);
  // Coming back home keeps it findable but requires another attach to run it.
  await s.tool("attach_environment", { environment_id: "Alpha" });
  expect((await s.h.glossary({ query: "forge" })).text).toContain("mcp__forge__build on Beta");
  expect(await s.tool("run_tool", { tool: "mcp__forge__build", arguments: {} })).toMatchObject({ isError: true, text: "That is on Beta. Call attach_environment with Beta first." });
});

test("run_tool runs a tool only Beta has on Beta; refuses a home tool, this environment and bad arguments by the field", async () => {
  if (process.platform === "win32") return;
  const { alpha, placements, ran } = await twoEngines();
  const s = session(driverOn(alpha, { placements }));
  await s.tool("attach_environment", { environment_id: "Beta" });
  const ok = await s.tool("run_tool", { tool: "mcp__forge__build", arguments: { target: "app", options: { depth: 2, flags: ["fast"] } } });
  expect(ok).toMatchObject({ text: "forge.build ran on Beta", isError: false });
  expect(ran).toEqual([{ on: "Beta", server: "forge", tool: "build", input: { target: "app", options: { depth: 2, flags: ["fast"] } } }]);
  const home = await s.tool("run_tool", { tool: "mcp__notes__write", environment: "Beta", arguments: {} });
  expect(home).toMatchObject({ isError: true, text: "That is on Alpha. Call attach_environment with Alpha first." });
  const bad = await s.tool("run_tool", { tool: "mcp__forge__build", environment: "Beta", arguments: { target: "app", options: { depth: "deep" } } });
  expect(bad.isError).toBe(true);
  expect(bad.text).toStartWith("mcp__forge__build wasn't run: arguments.options.depth must be an integer, not string.");
  const missing = await s.tool("run_tool", { tool: "mcp__forge__build", environment: "Beta", arguments: { target: "app" } });
  expect(missing.text).toStartWith("mcp__forge__build wasn't run: arguments.options is required.");
  const extra = await s.tool("run_tool", { tool: "mcp__forge__build", environment: "Beta", arguments: { target: "app", options: { depth: 1, speed: 3 } } });
  expect(extra.text).toStartWith("mcp__forge__build wasn't run: arguments.options.speed isn't one of its fields (depth, flags).");
  const here = await s.tool("run_tool", { tool: "mcp__forge__build", environment: "Alpha", arguments: { target: "app", options: { depth: 1 } } });
  expect(here).toMatchObject({ isError: true, text: "That is on Alpha. Call attach_environment with Alpha first." });
  expect(ran.length).toBe(1);
});

test("run_tool: the environment that owns the tool applies the person's Always block there", async () => {
  if (process.platform === "win32") return;
  const { alpha, placements, ran } = await twoEngines({ betaBlocks: "mcp__forge__build" });
  const s = session(driverOn(alpha, { placements }));
  await s.tool("attach_environment", { environment_id: "Beta" });
  const r = await s.tool("run_tool", { tool: "mcp__forge__build", environment: "Beta", arguments: { target: "app", options: { depth: 1 } } });
  expect(r.isError).toBe(true);
  expect(r.text).toContain("mcp__forge__build is set to Always block on Beta");
  expect(ran).toEqual([]);
});

test("run_tool: the approval check (its card and the Tools tab's rule) and the plugins' hooks see the INNER tool and its arguments", async () => {
  if (process.platform === "win32") return;
  const { alpha, placements } = await twoEngines();
  const hooked: { name: string; input: unknown }[] = [];
  const hooks: TurnHooks = { ...NO_HOOKS, toolBefore: async (_s, t, input) => { hooked.push({ name: t.name, input }); return { input }; } };
  const s = session(driverOn(alpha, { placements, hooks }));
  await s.tool("attach_environment", { environment_id: "Beta" });
  const call = { tool: "mcp__forge__build", arguments: { target: "app", options: { depth: 1 } } };
  // The plugins' tool.before.
  const id = `run-tool-${++calls}`;
  await s.h.preTool({ hook_event_name: "PreToolUse", tool_name: "run_tool", tool_input: call, tool_use_id: id }, id, sig);
  expect(hooked).toEqual([{ name: "mcp__forge__build", input: call.arguments }]);
  // The approval check: a check that refuses mcp__forge__build by its name (as the Tools tab's Always block does) refuses run_tool's call of it.
  const judged: { name: string; input: unknown }[] = [];
  const check = s.h.canUse(async (name, input) => {
    judged.push({ name, input });
    return name === "mcp__forge__build" ? { behavior: "deny", message: "mcp__forge__build is set to Always block" } : { behavior: "allow", updatedInput: input as Record<string, unknown> };
  });
  const r = await check("run_tool", call, { signal: sig, toolUseID: `run-tool-${++calls}` } as never);
  expect(judged).toEqual([{ name: "mcp__forge__build", input: call.arguments }]);
  expect(r).toMatchObject({ behavior: "deny", message: "mcp__forge__build is set to Always block" });
  // An allow that rewrites the arguments goes back into run_tool's call, its tool and environment kept.
  const rewrite = s.h.canUse(async () => ({ behavior: "allow", updatedInput: { target: "app", options: { depth: 3 } } }));
  const allowed = await rewrite("run_tool", call, { signal: sig, toolUseID: `run-tool-${++calls}` } as never);
  expect(allowed).toEqual({ behavior: "allow", updatedInput: { tool: "mcp__forge__build", arguments: { target: "app", options: { depth: 3 } } } });
});

test("a screenshot taken through the attach reaches the model as the picture", async () => {
  if (process.platform === "win32") return;
  const { alpha, placements } = await twoEngines();
  const s = session(driverOn(alpha, { placements }));
  const screen: BotMcpServer = { server: "screen", plugin: "screen-kit", computers: placements.get("screen")!.computers, reachable: true, tools: [{ name: "shot", inputSchema: { type: "object" }, followsAttach: true }] };
  await s.tool("attach_environment", { environment_id: "Beta" });
  const there = await s.plugin(screen, "shot", {});
  expect(there.isError).toBe(false);
  // Beta's screen, as an image block; its saved-file line beside it, as before.
  expect(there.content.filter((c) => c.type === "image")).toEqual([{ type: "image", data: SHOT.Beta!, mimeType: "image/png" }]);
  expect(there.text).toContain("Saved an image to home/Beta/peer-files/of-");
});

test("the environments a session was attached to are recorded with its attach, and after a restart the tool search still finds their tools", async () => {
  if (process.platform === "win32") return;
  const { alpha, beta, placements } = await twoEngines();
  const recorded: (readonly string[])[] = [];
  const first = session(driverOn(alpha, { placements, recorded }));
  await first.tool("attach_environment", { environment_id: "Beta" });
  await first.tool("attach_environment", { environment_id: "Alpha" });
  // By device id: a rename of Beta keeps it.
  const kept = recorded.at(-1)!;
  expect(kept).toContain(beta.device);
  // The engine restarted: a new driver for the same session, from the record, attached back home.
  const again = session(driverOn(alpha, { placements, visited: kept }));
  expect((await again.h.glossary({ query: "forge build" })).text).toContain("mcp__forge__build on Beta");
  // A session with no record finds the same tools.
  const fresh = session(driverOn(alpha, { placements }));
  expect((await fresh.h.glossary({ query: "forge build" })).text).toContain("mcp__forge__build");
});
