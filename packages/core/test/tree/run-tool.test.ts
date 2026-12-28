// `run_tool` and the tools only another environment has (`tree/run-tool.ts`), in memory: the check of a call's arguments
// against the tool's real schema, where a built-in that follows the attach runs (`followPlace`), the transcript row of a
// `run_tool` call, the per-call concurrency answer (`runToolConcurrent`, agent SDK 0.0.120: a call beside the round's
// others only when the owning environment's listing marks its inner tool read-only), and the agents' bridge
// (`agents/plugin-reach.ts`): one home's list when attached, `run_tool` through the same
// hooks and judge as the inner tool, and its tool search. The rows over two engines are in
// `test/runtime-sdk/turn-loop/tools-across-env.test.ts`.
import { expect, test } from "bun:test";
import type { Level } from "@waifucave/moss-protocol";
import {
  RUN_TOOL_SCHEMA, innerOfRunTool, isRunTool, otherToolItems, otherToolsLine, otherToolsOf, prepareRunTool, runToolConcurrent, runToolDef, schemaError, withInnerArguments,
} from "../../src/tree/run-tool";
import { followPlace } from "../../src/tree/route";
import type { TreeComputer } from "../../src/tree/tree";
import { toolCalls } from "../../src/projector/conversation";
import { agentGlossary, agentPluginTools, type AgentPluginReachDeps } from "../../src/agents/plugin-reach";
import type { AgentSessionFacts, BridgeCallContext } from "../../src/agents/bridge/tools";
import { NO_HOOKS } from "../../src/runtime-sdk/turn-loop/hooks";
import type { BotMcpServer } from "../../src/runtime-sdk/turn-loop/servers";
import { inProcessBridgeServer } from "../../src/agents/bridge/in-process";
import type { BridgeHandlers } from "../../src/agents/bridge/handlers";
import type { BridgeToolDef } from "../../src/agents/bridge/tools";

const NESTED = {
  type: "object",
  properties: {
    target: { type: "string", enum: ["app", "lib"] },
    options: {
      type: "object",
      properties: { depth: { type: "integer", minimum: 0 }, flags: { type: "array", items: { type: "string" } } },
      required: ["depth"],
      additionalProperties: false,
    },
  },
  required: ["target", "options"],
};

test("the arguments are checked against the tool's own schema, and the error names the field", () => {
  expect(schemaError(NESTED, { target: "app", options: { depth: 2, flags: ["a"] } })).toBeUndefined();
  expect(schemaError(NESTED, { target: "app" })).toBe("arguments.options is required");
  expect(schemaError(NESTED, { target: "web", options: { depth: 1 } })).toBe('arguments.target must be one of "app", "lib"');
  expect(schemaError(NESTED, { target: "app", options: { depth: 1.5 } })).toBe("arguments.options.depth must be an integer, not number");
  expect(schemaError(NESTED, { target: "app", options: { depth: -1 } })).toBe("arguments.options.depth must be at least 0");
  expect(schemaError(NESTED, { target: "app", options: { depth: 1, flags: ["a", 2] } })).toBe("arguments.options.flags[1] must be a string, not integer");
  expect(schemaError(NESTED, { target: "app", options: { depth: 1, fast: true } })).toBe("arguments.options.fast isn't one of its fields (depth, flags)");
  expect(schemaError({ anyOf: [{ type: "string" }, { type: "number" }] }, true)).toBe("arguments must be a string, not boolean");
  // A word it doesn't know is left to the tool's own check, on its environment.
  expect(schemaError({ type: "string", format: "email" }, "not an address")).toBeUndefined();
});

test("run_tool's own schema is constant, an object whose every object has properties; its inner tool is read in one place", () => {
  expect(RUN_TOOL_SCHEMA.type).toBe("object");
  expect(RUN_TOOL_SCHEMA.required).toEqual(["tool", "arguments"]);
  expect(Object.keys(RUN_TOOL_SCHEMA.properties)).toEqual(["tool", "arguments"]);
  expect(isRunTool("run_tool")).toBe(true);
  expect(isRunTool("mcp__moss_core__run_tool")).toBe(true);
  expect(isRunTool("mcp__forge__run_tool")).toBe(false);
  const call = { tool: "mcp__forge__build", environment: "Beta", arguments: { target: "app", options: { depth: 1 } } };
  expect(innerOfRunTool(call)).toEqual(call);
  expect(innerOfRunTool({ tool: call.tool, arguments: call.arguments })).toEqual({ tool: call.tool, arguments: call.arguments });
  expect(innerOfRunTool({ tool: "mcp__forge__build", environment: "Beta", arguments: [] })).toBeUndefined();
  expect(withInnerArguments(call, { target: "lib", options: { depth: 0 } })).toEqual({ ...call, arguments: { target: "lib", options: { depth: 0 } } });
});

const computer = (name: string, online = true): TreeComputer => ({ name, aliases: [], online, level: "automatic" as Level });
const directory = (list: TreeComputer[]) => ({ self: () => "Alpha", get: (n: string) => list.find((c) => c.name.toLowerCase() === n.toLowerCase()) });

test("a built-in that follows the attach: there when that environment runs it; at home when attached to a phone; one line on an offline one, or one without it", () => {
  const dir = directory([computer("Alpha"), computer("Beta"), computer("Gamma", false)]);
  expect(followPlace({ self: "Alpha", attached: "Beta", computers: ["Alpha", "Beta"], directory: dir })).toEqual({ at: "Beta" });
  expect(followPlace({ self: "Alpha", attached: "Alpha", computers: ["Alpha", "Beta"], directory: dir })).toEqual({ at: "Alpha" });
  // A phone runs no tools: OpenSky's js runs at home, and its built-in browser opens the tabs on the phone (test/browser/phone.test.ts).
  expect(followPlace({ self: "Alpha", attached: "Pixel", phone: "Pixel", computers: ["Alpha", "Beta"], directory: dir })).toEqual({ at: "Alpha" });
  expect(followPlace({ self: "Alpha", attached: "Pixel", phone: "Pixel", computers: ["Beta"], directory: dir })).toEqual({
    line: "This tool acts on the screen of the environment you are attached to, and Pixel can't run it: it is a phone. Nothing ran.",
  });
  expect(followPlace({ self: "Alpha", attached: "Gamma", computers: ["Alpha", "Gamma"], directory: dir })).toEqual({
    line: "This tool acts on the screen of the environment you are attached to, and Gamma can't run it: it is offline. Nothing ran.",
  });
  expect(followPlace({ self: "Alpha", attached: "Beta", computers: ["Alpha"], directory: dir })).toEqual({
    line: "This tool acts on the screen of the environment you are attached to, and Beta can't run it: it isn't installed there (it needs a system and a helper that environment doesn't have). Nothing ran.",
  });
});

const FORGE: BotMcpServer = { server: "forge", plugin: "forge-kit", computers: ["Beta"], reachable: true, tools: [{ name: "build", description: "Builds the project with the forge.", inputSchema: NESTED as BotMcpServer["tools"][number]["inputSchema"] }] };
/** The same server as Beta's listing gives it when its tool is marked read-only there. */
const FORGE_RO: BotMcpServer = { ...FORGE, tools: [{ ...FORGE.tools[0]!, annotations: { readOnlyHint: true } }] };

test("run_tool's checks: a home tool, a phone, the wrong environment, an offline one, bad arguments; nothing is sent for any", () => {
  const dir = directory([computer("Alpha"), computer("Beta"), computer("Gamma", false)]);
  const deps = {
    attached: () => "Beta",
    self: () => "Alpha",
    home: () => new Set(["mcp__notes__write"]),
    others: () => otherToolsOf([FORGE, { ...FORGE, server: "kiln", computers: ["Gamma"] }]),
    environment: (named: string) => (named === "Pixel" ? { phone: "Pixel" } : { computer: dir.get(named)!.name, online: dir.get(named)!.online }),
  };
  const ok = { target: "app", options: { depth: 1 } };
  expect(prepareRunTool(deps, { tool: "mcp__forge__build", environment: "Beta", arguments: ok })).toMatchObject({ at: "Beta", arguments: ok, tool: { server: "forge", tool: "build" } });
  expect(prepareRunTool(deps, { tool: "mcp__notes__write", environment: "Beta", arguments: {} })).toEqual({ error: "That is on Alpha. Call attach_environment with Alpha first." });
  expect(prepareRunTool(deps, { tool: "mcp__forge__build", environment: "Pixel", arguments: ok })).toEqual({ error: "That is on Pixel. Call attach_environment with Pixel first." });
  expect(prepareRunTool(deps, { tool: "mcp__forge__build", environment: "Gamma", arguments: ok })).toEqual({ error: "That is on Gamma. Call attach_environment with Gamma first." });
  expect(prepareRunTool({ ...deps, attached: () => "Gamma" }, { tool: "mcp__kiln__build", environment: "Gamma", arguments: ok })).toEqual({ error: "environment offline: Gamma is offline, so mcp__kiln__build didn't run." });
  expect((prepareRunTool(deps, { tool: "mcp__forge__build", environment: "Beta", arguments: { target: "app", options: {} } }) as { error: string }).error)
    .toStartWith("mcp__forge__build wasn't run: arguments.options.depth is required. Its input schema: ");
  expect(prepareRunTool(deps, { tool: "mcp__forge__build", environment: "Beta" })).toEqual({ error: "run_tool takes arguments: an object with the tool's own arguments." });
});

test("the per-call concurrency answer: a read-only inner tool runs beside the round, everything else alone, and it never throws out", () => {
  const dir = directory([computer("Alpha"), computer("Beta"), computer("Gamma", false)]);
  const writeForge: BotMcpServer = { ...FORGE, server: "kiln", tools: [{ ...FORGE.tools[0]!, annotations: { readOnlyHint: false } }] };
  const deps = {
    attached: () => "Beta",
    self: () => "Alpha",
    home: () => new Set(["mcp__notes__write"]),
    others: () => otherToolsOf([FORGE_RO, { ...writeForge, computers: ["Beta"] }, { ...FORGE, server: "mill", computers: ["Gamma"] }]),
    environment: (named: string) => (named === "Pixel" ? { phone: "Pixel" } as const : dir.get(named) === undefined ? { refused: "no such environment" } as const : { computer: dir.get(named)!.name, online: dir.get(named)!.online }),
  };
  const call = (tool: string, environment: string) => ({ tool, environment, arguments: { target: "app", options: { depth: 1 } } });
  // The other environments' listing carries its read-only marking into the tools above.
  expect(otherToolsOf([FORGE_RO])[0]).toMatchObject({ readOnlyHint: true });
  expect(otherToolsOf([FORGE])[0]!.readOnlyHint).toBeUndefined();
  // A read-only inner tool on the environment that has it: concurrent.
  expect(runToolConcurrent(deps, call("mcp__forge__build", "Beta"))).toBe(true);
  // A writing inner tool (marked false, or unmarked), serial.
  expect(runToolConcurrent(deps, call("mcp__kiln__build", "Beta"))).toBe(false);
  expect(runToolConcurrent(deps, call("mcp__mill__build", "Gamma"))).toBe(false);
  // An unknown inner tool, and a tool on an environment that does not have it, serial.
  expect(runToolConcurrent(deps, call("mcp__forge__nope", "Beta"))).toBe(false);
  expect(runToolConcurrent(deps, call("mcp__forge__build", "Gamma"))).toBe(false);
  // An unknown environment, a phone, this environment itself, an offline one: serial.
  expect(runToolConcurrent(deps, call("mcp__forge__build", "Nowhere"))).toBe(false);
  expect(runToolConcurrent(deps, call("mcp__forge__build", "Pixel"))).toBe(false);
  expect(runToolConcurrent(deps, call("mcp__forge__build", "Alpha"))).toBe(false);
  expect(runToolConcurrent({ ...deps, others: () => otherToolsOf([{ ...FORGE_RO, computers: ["Gamma"] }]) }, call("mcp__forge__build", "Gamma"))).toBe(false);
  // No listing loaded yet: nothing is among the others, so serial.
  expect(runToolConcurrent({ ...deps, others: () => [] }, call("mcp__forge__build", "Beta"))).toBe(false);
  // A call without the shape is serial, and a deps that cannot answer is serial: neither throws out.
  for (const bad of [null, undefined, "run_tool", [], {}, { tool: "mcp__forge__build" }, { tool: "mcp__forge__build", environment: "Beta", arguments: [] }]) {
    expect(runToolConcurrent(deps, bad)).toBe(false);
  }
  expect(runToolConcurrent({ ...deps, others: () => { throw new Error("no listing"); } }, call("mcp__forge__build", "Beta"))).toBe(false);
  expect(runToolConcurrent({ ...deps, environment: () => { throw new Error("no tree"); } }, call("mcp__forge__build", "Beta"))).toBe(false);
  // The core tool carries the same answer.
  const def = runToolDef({ ...deps, run: async () => ({ content: [], isError: false }) });
  expect(def.concurrentWhen!(call("mcp__forge__build", "Beta"))).toBe(true);
  expect(def.concurrentWhen!(call("mcp__kiln__build", "Beta"))).toBe(false);
});

test("the tool search finds a tool only another environment has before attachment; the attach answer's line", () => {
  const tools = otherToolsOf([FORGE]);
  expect(otherToolItems(tools, "Beta")).toEqual([]);
  const [item] = otherToolItems(tools, "Alpha");
  expect(item!.name).toBe("mcp__forge__build");
  expect(item!.description).toBe("on Beta, attach with attach_environment first, then run with run_tool: Builds the project with the forge.");
  expect(item!.body).toContain(`Input schema: ${JSON.stringify(NESTED)}`);
  expect(otherToolsLine("Beta", 0)).toBeUndefined();
  expect(otherToolsLine("Beta", 2)).toBe("Beta has 2 tools this environment doesn't: the tool search finds them (with their input schema), and run_tool runs them there.");
});

test("a run_tool call's transcript row is the inner tool's, with its own arguments, and says where it ran", () => {
  const frame = { message: { content: [{ type: "tool_use", id: "c1", name: "run_tool", input: { tool: "mcp__forge__build", environment: "Beta", arguments: { target: "app" } } }] } };
  const [row] = toolCalls(frame as never, "s1", "t1", (n) => n, (n) => (n === "mcp__forge__build" ? "Build" : undefined));
  expect(row).toEqual({ type: "tool_call", sessionId: "s1", threadId: "t1", callId: "c1", name: "mcp__forge__build", argsJson: '{"target":"app"}', displayTitle: "Build on Beta" });
});

// ---- the agents' bridge ----

const SESSION: AgentSessionFacts = { id: "a1", kind: "coding", backend: "moss-code", computer: "Alpha", root: "/tmp/agent-root" };

function bridge(o: { attached?: string; phone?: string; visited?: string[]; remote?: BotMcpServer[]; own?: BotMcpServer[]; betaOff?: boolean } = {}) {
  const seen = { servers: [] as ({ keepOff?: boolean; oneHome?: boolean } | undefined)[], judged: [] as { served: string; input: unknown }[], hooked: [] as { name: string; input: unknown }[], ran: [] as { server: string; tool: string; at?: string; input: unknown }[] };
  const dir = directory([computer("Alpha"), { ...computer("Beta"), ...(o.betaOff === true ? { online: false } : {}) }]);
  const home: BotMcpServer[] = [
    { server: "notes", plugin: "notes-kit", computers: ["Alpha"], reachable: true, tools: [{ name: "write", inputSchema: { type: "object" }, load: "preload" }] },
    { server: "screen", plugin: "screen-kit", computers: ["Alpha", "Beta"], reachable: true, tools: [{ name: "act", inputSchema: { type: "object" }, load: "preload", followsAttach: true }] },
    ...(o.own ?? []),
  ];
  const deps: AgentPluginReachDeps = {
    servers: (_k, _b, _bot, opts) => { seen.servers.push(opts); return home; },
    runner: {
      run: async (server, tool, input, ctx) => {
        seen.ran.push({ server, tool, ...(ctx.at === undefined ? {} : { at: ctx.at }), input });
        return { result: { content: [{ type: "text", text: `${server}.${tool} ran on ${ctx.at ?? "the router's pick"}` }] }, computer: ctx.at ?? "Alpha" };
      },
    },
    judge: async (_s, _ctx, call) => { seen.judged.push({ served: call.served, input: call.input }); return { allowed: true, input: call.input }; },
    hooks: () => ({ ...NO_HOOKS, toolBefore: async (_s, t, input) => { seen.hooked.push({ name: t.name, input }); return { input }; } }),
    registry: { entries: () => [], get: () => undefined, list: () => [], points: () => [] } as unknown as AgentPluginReachDeps["registry"],
    ...(o.attached === undefined ? {} : {
      environments: {
        of: (id: string) => (id === SESSION.id ? { attached: o.attached!, ...(o.phone === undefined ? {} : { phone: o.phone }), visited: o.visited ?? [o.attached!] } : undefined),
        tree: { directory: dir, names: () => ["Alpha", "Beta"] },
        remoteOnly: () => o.remote ?? [FORGE],
      },
    }),
  };
  const ctx: BridgeCallContext = { computer: "Alpha", origin: "agent" as BridgeCallContext["origin"], session: SESSION };
  return { deps, seen, ctx, tools: agentPluginTools(deps), glossary: agentGlossary(deps) };
}

test("bridge, attached: one home's list with run_tool; by-folder: as before, no run_tool", async () => {
  const b = bridge({ attached: "Beta" });
  const names = (await b.tools.tools(SESSION.id, SESSION)).map((t) => t.name);
  expect(names).toContain("run_tool");
  expect(names.some((n) => n.includes("forge"))).toBe(false);
  expect(b.seen.servers.every((s) => s?.oneHome === true)).toBe(true);
  const plain = bridge();
  expect((await plain.tools.tools(SESSION.id, SESSION)).map((t) => t.name)).not.toContain("run_tool");
  expect(plain.seen.servers.every((s) => s?.oneHome !== true)).toBe(true);
});

test("bridge: a built-in that follows the attach runs on the attached environment; a home-only plugin needs an attach; the phone uses its screen broker", async () => {
  const b = bridge({ attached: "Beta" });
  await b.tools.call(SESSION.id, { callId: "c1", tool: "screen__act", input: { x: 1 } }, b.ctx);
  await b.tools.call(SESSION.id, { callId: "c2", tool: "notes__write", input: {} }, b.ctx);
  expect(b.seen.ran.map((r) => `${r.server}.${r.tool}@${r.at}`)).toEqual(["screen.act@Beta"]);
  const p = bridge({ attached: "Pixel", phone: "Pixel" });
  const r = await p.tools.call(SESSION.id, { callId: "c3", tool: "screen__act", input: {} }, p.ctx);
  expect(r.isError).not.toBe(true);
  expect(p.seen.ran).toEqual([{ server: "screen", tool: "act", at: "Alpha", input: {} }]);
});

test("bridge: run_tool goes through the plugins' hooks and the judge as the INNER tool, and runs on the environment named", async () => {
  const b = bridge({ attached: "Beta" });
  const args = { target: "app", options: { depth: 1 } };
  const r = await b.tools.call(SESSION.id, { callId: "c1", tool: "run_tool", input: { tool: "mcp__forge__build", arguments: args } }, b.ctx);
  expect(r.isError).toBe(false);
  expect(b.seen.hooked).toEqual([{ name: "mcp__forge__build", input: args }]);
  expect(b.seen.judged).toEqual([{ served: "mcp__forge__build", input: args }]);
  expect(b.seen.ran).toEqual([{ server: "forge", tool: "build", at: "Beta", input: args }]);
  const home = await b.tools.call(SESSION.id, { callId: "c2", tool: "run_tool", input: { tool: "mcp__notes__write", environment: "Beta", arguments: {} } }, b.ctx);
  expect((home.content[0] as { text: string }).text).toBe("That is on Alpha. Call attach_environment with Alpha first.");
  const bad = await b.tools.call(SESSION.id, { callId: "c3", tool: "run_tool", input: { tool: "mcp__forge__build", environment: "Beta", arguments: { target: "app", options: { depth: "x" } } } }, b.ctx);
  expect((bad.content[0] as { text: string }).text).toStartWith("mcp__forge__build wasn't run: arguments.options.depth must be an integer, not string.");
  expect(b.seen.ran.length).toBe(1);
});

test("bridge: run_tool's listed def carries the per-call answer for the in-process bridge (a read-only inner tool concurrent, a writing one serial)", async () => {
  const ro = bridge({ attached: "Beta", remote: [FORGE_RO] });
  const def = (await ro.tools.tools(SESSION.id, SESSION)).find((t) => t.name === "run_tool")!;
  expect(def.concurrentWhen).toBeDefined();
  const call = (tool: string, environment: string) => ({ tool, environment, arguments: { target: "app", options: { depth: 1 } } });
  expect(def.concurrentWhen!(call("mcp__forge__build", "Beta"))).toBe(true);
  expect(def.concurrentWhen!(call("mcp__forge__nope", "Beta"))).toBe(false);
  expect(def.concurrentWhen!(call("mcp__forge__build", "Nowhere"))).toBe(false);
  const writing = bridge({ attached: "Beta" });
  const writingDef = (await writing.tools.tools(SESSION.id, SESSION)).find((t) => t.name === "run_tool")!;
  expect(writingDef.concurrentWhen!(call("mcp__forge__build", "Beta"))).toBe(false);
});

test("the in-process bridge server declares concurrentCalls from its listed tools, and a throwing answer is serial", async () => {
  const handlers = (tools: BridgeToolDef[]): BridgeHandlers => ({
    sessionInfo: () => ({}),
    tools: async () => ({ tools, instructions: "" }),
    call: async () => ({ content: [{ type: "text", text: "ok" }], isError: false }),
    sendMessage: async () => {},
    listSessions: async () => ({ sessions: [] }),
    glossary: async () => ({ results: [], loaded: [] }),
  });
  const runTool: BridgeToolDef = { name: "run_tool", description: "runs on another environment", inputSchema: { type: "object" }, concurrentWhen: (input) => (input as { yes?: unknown })?.yes === true };
  const boom: BridgeToolDef = { name: "Boom", description: "throws", inputSchema: { type: "object" }, concurrentWhen: () => { throw new Error("cannot answer"); } };
  const server = await inProcessBridgeServer(handlers([runTool, boom, { name: "Plain", description: "plain", inputSchema: { type: "object" } }]), { name: "moss_x", sessionId: "a1", live: () => true });
  const calls = (server as { concurrentCalls?: Record<string, (input: unknown) => boolean> }).concurrentCalls;
  expect(Object.keys(calls ?? {}).sort()).toEqual(["Boom", "run_tool"]);
  expect(calls!.run_tool!({ yes: true })).toBe(true);
  expect(calls!.run_tool!({ yes: false })).toBe(false);
  expect(calls!.Boom!({})).toBe(false);
  const plain = await inProcessBridgeServer(handlers([{ name: "Plain", description: "plain", inputSchema: { type: "object" } }]), { name: "moss_x", sessionId: "a1", live: () => true });
  expect((plain as { concurrentCalls?: unknown }).concurrentCalls).toBeUndefined();
});

test("bridge Glossary: a tool only Beta has, before or after attaching, with its schema; never loaded", async () => {
  const before = bridge({ attached: "Alpha", visited: ["Alpha"] });
  const none = await before.glossary(SESSION.id, { query: "forge build" }, SESSION);
  expect(JSON.stringify(none.results)).toContain("mcp__forge__build");
  const after = bridge({ attached: "Alpha", visited: ["Alpha", "Beta"] });
  const found = await after.glossary(SESSION.id, { query: "forge build", load: "mcp__forge__build" }, SESSION);
  const text = JSON.stringify(found);
  expect(text).toContain("mcp__forge__build on Beta (attach with attach_environment first, then run with run_tool");
  expect(found.load ?? []).not.toContain("mcp__forge__build");
});

const calendar = (computers: string[], more: Partial<BotMcpServer> = {}): BotMcpServer => ({
  server: "calendar", plugin: "moss/mac-calendar", computers, reachable: true,
  tools: [{ name: "FindEvents", description: "Looks up appointments.", inputSchema: { type: "object" }, load: "on-demand" }], ...more,
});

test("one of the person's own apps is found wherever it is: several environments are named, those that are off are said to be, home's own is left to home", () => {
  const items = (computers: string[], on: string[], more = {}) => otherToolItems(otherToolsOf([calendar(computers, more)]), "Alpha", (n) => on.includes(n));
  expect(items(["Beta"], ["Beta"]).map((i) => i.description)).toEqual(["on Beta, attach with attach_environment first, then run with run_tool: Looks up appointments."]);
  const two = items(["Beta", "Gamma", "Delta"], ["Beta", "Gamma"])[0]!;
  expect(two.description).toStartWith("on Beta and Gamma, attach with attach_environment first, then run with run_tool");
  expect(two.body).toEndWith("Beta and Gamma each have one of their own: attach to the environment the user means.");
  expect(items(["Beta"], [])[0]).toMatchObject({ description: "Apple Calendar: only Beta has it, and that environment is off now: say so, it can't run until then. Looks up appointments.", body: "Apple Calendar: only Beta has it, and that environment is off now. It can't run until then: say so in one short sentence." });
  expect(items(["Beta"], ["Beta"], { home: true })).toEqual([]);
});

test("bridge: a coding session finds the person's calendar on Beta before attaching and runs it only when attached there; with Beta off, the one line says so", async () => {
  const b = bridge({ attached: "Alpha", visited: [], remote: [calendar(["Beta"])] });
  const found = JSON.stringify(await b.glossary(SESSION.id, { query: "calendar appointments" }, SESSION));
  expect(found).toContain("mcp__calendar__FindEvents on Beta (attach with attach_environment first, then run with run_tool");
  await b.tools.call(SESSION.id, { callId: "c1", tool: "run_tool", input: { tool: "mcp__calendar__FindEvents", environment_id: "Beta", arguments: {} } }, b.ctx);
  expect(b.seen.ran).toEqual([]);
  // Home has it, attached to Beta: both calls reach Beta.
  const h = bridge({ attached: "Beta", own: [calendar(["Alpha", "Beta"])], remote: [calendar(["Beta"], { home: true })] });
  await h.tools.call(SESSION.id, { callId: "c2", tool: "calendar__FindEvents", input: {} }, h.ctx);
  await h.tools.call(SESSION.id, { callId: "c3", tool: "run_tool", input: { tool: "mcp__calendar__FindEvents", environment_id: "Beta", arguments: {} } }, h.ctx);
  expect(h.seen.ran.map((r) => r.at)).toEqual(["Beta", "Beta"]);
  // Beta off: nothing runs.
  const off = bridge({ attached: "Beta", visited: [], remote: [calendar(["Beta"])], betaOff: true });
  expect(JSON.stringify(await off.glossary(SESSION.id, { query: "calendar appointments" }, SESSION))).toContain("Apple Calendar: only Beta has it, and that environment is off now");
  const r = await off.tools.call(SESSION.id, { callId: "c4", tool: "run_tool", input: { tool: "mcp__calendar__FindEvents", environment_id: "Beta", arguments: {} } }, off.ctx);
  expect((r.content[0] as { text: string }).text).toBe("environment offline: Beta is offline, so mcp__calendar__FindEvents didn't run.");
  expect(off.seen.ran).toEqual([]);
});
