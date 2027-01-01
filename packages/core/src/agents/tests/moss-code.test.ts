// MOSS's own coding agent over ACP (`moss-code`, K-M3, the controller's option A): `Agent` delegates to it like to
// any ACP agent. It runs in the daemon on the embedded runtime (`serveAcpAgent` over `query()`), MOSS's own ACP
// client talks to it through an in-memory pipe, its writes ask through `session/request_permission` and the approval
// level, its bridge is in-process, and the pause holds its tool calls, read-only ones too.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { query as sdkQuery, type CanUseTool, type ContextUsage, type Options, type SpawnClaudeCodeProcess } from "@waifucave/clover-agent-sdk";
import { buildCoreBrand } from "../../runtime-sdk/brand";
import { BOT_SANDBOX } from "../../runtime-sdk/turn-loop/driver";
import { testProviderNameFor } from "../../runtime-sdk/provider-selection";
import { sentOffNow } from "../../approvals/sent-off";
import { describeWithEmbeddedRuntime } from "../../../test/helpers/embedded-runtime";
import { darwinTest } from "../../../test/helpers/darwin-only";
import { botChildFor } from "../bot-child";
import { MAX_OPEN_ASKS } from "../acp/session";
import { MOSS_CODE_ID, MossCodeBackend, type MossCodeDeps } from "../moss-code/backend";
import { IN_PROCESS_BACKEND_ID, inProcessAgentBackend } from "../../runtime-sdk/turn-loop/subagent-backend";
import { AgentManager, BridgeTokens, bridgeCommand, StallWatchdog } from "../index";
import { FakeSessionHost } from "../../contracts/fakes/session-host";
import { agentMethods } from "../rpc";
import { agentPluginTools } from "../plugin-reach";
import { InvocationTable } from "../../plugin-host/invocations";
import { startBackground } from "../../plugin-host/background";
import { agentMemoryDirs, keysOf, memoryOf, memoryPlace } from "../agent-memory";
import { mossSessions } from "../../runtime-sdk/sessions";
import { embeddedSessionOptions } from "../../runtime-sdk/turn-loop/embedded-session";
import { agentRecordPath, readAgentRecord } from "../records";
import { CONTEXT_EVENT, keptContext } from "../../sessions/context-kept";
import { stageSessionImage } from "../../agent/stage-image";
import { receivedRootOf } from "../../bots/staged-files";
import type { DurableSessionHost } from "../../sessions/durable-host";
import { acpRecordEvent } from "../../sessions/wire";
import { waitFor, World, type WorldOptions } from "./world";

setDefaultTimeout(60_000);

let world: World | undefined;
afterEach(async () => {
  await world?.close();
  world = undefined;
});

const MODEL = "winter-test/calls";
// The backend's sandbox is macOS-only for now, and off macOS it reports itself not available. These tests check what
// holds on every OS (no command of theirs needs the sandbox to run), so the backend is told the sandbox can run; the
// refusal itself is pinned in remote-in-process.test.ts.
const SANDBOX_READY = () => true;
const BRIDGE = "moss_testbridge";

/** What lane A's `embeddedSessionOptions` gives every in-process session, for a test model. */
function baseOptionsFor(home: string, spawn: SpawnClaudeCodeProcess) {
  return (o: { model: string; effort?: string; cwd: string }): Options => {
    const env: Record<string, string> = { PATH: process.env["PATH"] ?? "/usr/bin:/bin", MOSS_HOME: home };
    const provider = testProviderNameFor(o.model);
    if (provider !== undefined) env["WINTER_TEST_PROVIDER"] = provider;
    return { brand: buildCoreBrand(undefined, home), model: o.model, cwd: o.cwd, env, spawnClaudeCodeProcess: spawn, settingSources: [] };
  };
}

/** A session that has a sandbox: at Ask, the level that keeps one here (`fence/open-level.ts`). */
const SANDBOXED: WorldOptions = { level: "ask", childCommandsHeld: () => true };
/** The person allows whatever its agents ask. */
const allowing = (w: World): World => {
  const real = w.approvals.request.bind(w.approvals);
  (w.approvals as { request: typeof real }).request = async (r, o) => (r.kind === "agent-permission" ? { allowed: true, by: "card" } : real(r, o));
  return w;
};

function make(spawn: SpawnClaudeCodeProcess, o: WorldOptions & { pause?: WorldOptions["pause"]; base?: Partial<Options>; query?: MossCodeDeps["query"]; execTool?: MossCodeDeps["execTool"]; many?: MossCodeDeps["many"]; helperLimit?: () => number; windowsShell?: MossCodeDeps["windowsShell"]; sandboxReady?: () => boolean } = {}): World {
  let w!: World;
  w = new World({
    ...o,
    bridgeServerName: BRIDGE,
    extraBackends: (wire, self) => [new MossCodeBackend({
      clock: { now: () => Date.now() } as never, wire, defaultModel: () => MODEL, sandboxReady: o.sandboxReady ?? SANDBOX_READY,
      // A bot's child is drawn by the bot's own builder (as `createAgents` hands it).
      // No PATH folders from the machine running the test (its own PATH may name folders of the person's real home).
      botChild: botChildFor({ mossHome: self.mossHome, userHome: self.userHome, pathFolders: () => [] }),
      baseOptions: (x) => ({ ...baseOptionsFor(w.mossHome, spawn)(x), ...(o.base ?? {}) }),
      // The core always hands a gate (an open one without a switch); with none the backend fails closed.
      pause: o.pause ?? { mayAct: () => true },
      ...(o.query ? { query: o.query } : {}),
      ...(o.execTool ? { execTool: o.execTool } : {}),
      ...(o.many ? { many: o.many, helperLimit: o.helperLimit, tasks: {
        started: (id: string, task: string, info: never) => (w.host as unknown as DurableSessionHost).taskStarted(id, task, info),
        ended: (id: string, task: string, failed?: boolean) => (w.host as unknown as DurableSessionHost).taskEnded(id, task, failed), gone: () => {},
      } } : {}),
      ...(o.windowsShell ? { windowsShell: o.windowsShell } : {}),
    })],
  });
  world = w;
  return w;
}

const notification = (w: World) => w.parentInputs("task-notification")[0]?.input as { stopReason?: string; text?: string } | undefined;

describeWithEmbeddedRuntime("MOSS's coding agent over ACP", (spawn) => {
  test("a coding answer can arrive while its rewind point is being read", async () => {
    const w = make(spawn), points = w.manager.points!;
    const held = Promise.withResolvers<void>();
    const keep = points.keep.bind(points);
    points.keep = async (...args) => { await held.promise; await keep(...args); };
    try {
      const { sessionId } = await w.manager.start({
        caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() },
        backend: MOSS_CODE_ID, root: "home/Studio/project1", prompt: "Say hello", model: MODEL,
      });
      await waitFor(() => w.host.history(sessionId).some(r => r.type === "turn_ended" && r.end.reason === "end_turn" && !!r.end.text), "the answer");
      expect(points.reading(sessionId)).toBeDefined();
    } finally { held.resolve(); await points.finishReadings(); }
  });

  test("the first write waits for the point and rewind still sees the file as new", async () => {
    const w = allowing(make(spawn, SANDBOXED)), points = w.manager.points!;
    expect(spawnSync("git", ["init", "-q"], { cwd: w.project }).status).toBe(0);
    const file = join(w.project, "first.txt"), held = Promise.withResolvers<void>();
    const keep = points.keep.bind(points), reading = points.reading.bind(points);
    let waiting = false;
    points.keep = async (...args) => { await held.promise; await keep(...args); };
    points.reading = id => { const p = reading(id); if (p) waiting = true; return p; };
    let id: string;
    try {
      const { sessionId } = await w.manager.start({
        caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() },
        backend: MOSS_CODE_ID, root: "home/Studio/project1", prompt: `CALL Write ${JSON.stringify({ file_path: file, content: "ok" })}`, model: MODEL,
      });
      id = sessionId;
      await waitFor(() => waiting || existsSync(file), "the write reaching the point");
      expect([waiting, existsSync(file)]).toEqual([true, false]);
    } finally { held.resolve(); await points.finishReadings(); }
    await waitFor(() => w.host.history(id).some(r => r.type === "turn_ended"), "the write");
    expect(readFileSync(file, "utf8")).toBe("ok");
    const [point] = (await points.list(id, w.project))!;
    const look = await points.look(id, w.project, point!.id);
    expect(look.files.some(f => f.path === "first.txt" && f.what === "goes")).toBe(true);
  });

  test("a coding session starts in Script tool when chosen and resumes with Normal tools on the next prompt", async () => {
    let script = true;
    const opened: boolean[] = [];
    const w = make(spawn, {
      execTool: (bot) => bot === undefined && script,
      query: (args) => {
        if (!args.options) throw new Error("Missing session options");
        expect(args.options.permissionMode).toBe("default");
        expect(Array.isArray(args.options.tools) && args.options.tools.includes("exec")).toBe(script);
        opened.push(args.options.execTool === true);
        return sdkQuery(args);
      },
    });
    writeFileSync(join(w.project, "script-check.txt"), "a note from the project");
    const code = 'text(await tools.read_file({path: "script-check.txt"}));';
    const { sessionId } = await w.manager.start({
      caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() },
      backend: MOSS_CODE_ID, root: "home/Studio/project1", prompt: `CALL functions__exec ${JSON.stringify({ code })}`, model: MODEL,
    });
    const ended = () => w.host.history(sessionId).filter((r) => r.type === "turn_ended");
    await waitFor(() => ended().length === 1, "first turn");
    expect(opened).toEqual([true]);
    expect(ended()[0]!.end.text).toContain("a note from the project");
    script = false;
    await w.host.sendUser(sessionId, { text: "again", device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now() });
    await waitFor(() => ended().length === 2, "second turn");
    expect(ended().map((r) => r.end.reason)).toEqual(["end_turn", "end_turn"]);
    expect(opened).toEqual([true, false]);
    script = true;
    await w.host.sendUser(sessionId, { text: "once more", device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now() });
    await waitFor(() => ended().length === 3, "third turn");
    expect(ended()[2]!.end.reason).toBe("end_turn");
    expect(opened).toEqual([true, false, true]);
  });

  /** A session, its next messages, and what the runtime was started with each time. Its window is the catalog's: the runtime says none here. */
  async function sizes(window: (model: string) => number = () => 1_000_000, over: (q: ReturnType<typeof sdkQuery>) => object = () => ({ contextUsage: async () => null }), durableHost = true) {
    const opened: (number | undefined)[] = [];
    const w = make(spawn, { ...(durableHost ? { durableHost } : {}), contextWindowOf: window, query: (args) => { if (!args.options) throw new Error("Missing session options"); opened.push(args.options.compactionThreshold); const q = sdkQuery(args); return Object.assign(q, over(q)); } });
    const { sessionId } = await w.manager.start({
      caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() },
      backend: MOSS_CODE_ID, root: "home/Studio/project1", prompt: "hello", model: MODEL,
    });
    const ended = () => w.host.history(sessionId).filter((r) => r.type === "turn_ended").length;
    const say = async (text: string) => {
      const n = ended() + 1;
      await w.host.sendUser(sessionId, { text, device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now() });
      await waitFor(() => ended() === n, text);
    };
    await waitFor(() => ended() === 1, "first turn");
    return { w, sessionId, opened, say, at: async () => (await w.manager.offers(sessionId)).compactAt! };
  }

  test("the size a conversation may reach is the person's to choose: the next turn runs with it, and back with the agent's own", async () => {
    const s = await sizes();
    expect(await s.at()).toMatchObject({ size: null, auto: { limit: 1_000_000, room: 80_000 } });
    await s.w.manager.setCompactAt(s.sessionId, 700_000);
    expect((await s.at()).size).toBe(700_000);
    expect(s.w.manager.compactPlace(s.sessionId)).toEqual({ limit: 700_000, room: 33_000 });
    await s.say("again");
    await s.w.manager.setCompactAt(s.sessionId, 1_000_000);
    await s.say("the whole window");
    await expect(s.w.manager.setCompactAt(s.sessionId, 5_000)).rejects.toThrow("no room for that size");
    await s.w.manager.setCompactAt(s.sessionId, null);
    expect((await s.at()).size).toBeNull();
    await s.say("once more");
    expect(s.opened).toEqual([undefined, 0.667, 0.967, undefined]);
  });

  test("many agents is the person's to turn on for a session: from the next turn on, kept with it, and off again", async () => {
    const opened: boolean[] = [];
    const w = make(spawn, { durableHost: true, many: { atOnce: () => 6, planPercent: async () => undefined }, query: (args) => { if (!args.options) throw new Error("Missing session options"); opened.push(JSON.stringify(args.options.systemPrompt ?? "").includes("# Many agents")); return sdkQuery(args); } });
    const { sessionId } = await w.manager.start({
      caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() },
      backend: MOSS_CODE_ID, root: "home/Studio/project1", prompt: "hello", model: MODEL,
    });
    const ended = () => w.host.history(sessionId).filter((r) => r.type === "turn_ended").length;
    await waitFor(() => ended() === 1, "first turn");
    const say = async () => {
      const n = ended() + 1;
      await w.host.sendUser(sessionId, { text: "again", device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now() });
      await waitFor(() => ended() === n, "its turn");
    };
    expect((await w.manager.offers(sessionId)).manyAgents).toMatchObject({ on: false, atOnce: 6 });
    await w.manager.setManyAgents(sessionId, true);
    await say();
    expect([(await w.manager.offers(sessionId)).manyAgents?.on, readAgentRecord(w.mossHome, sessionId)?.manyAgents]).toEqual([true, true]);
    await w.manager.setManyAgents(sessionId, false);
    await say();
    expect([opened, readAgentRecord(w.mossHome, sessionId)?.manyAgents]).toEqual([[false, true, false], undefined]);
  });

  test("a share of the window chosen before sizes were still counts, as the size it meant; with a smaller model it is that one's whole window", async () => {
    let window = 1_000_000;
    const s = await sizes(() => window, undefined, false);
    // As a MOSS from before kept it, taken up by this one as it starts.
    const { w } = s;
    const view = w.host.get(s.sessionId)!;
    const path = agentRecordPath(w.mossHome, s.sessionId);
    await w.manager.close();
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), compactAt: 0.7 }));
    const backend = new MossCodeBackend({ clock: w.clock, wire: () => ({}) as never, defaultModel: () => MODEL, sandboxReady: SANDBOX_READY, baseOptions: baseOptionsFor(w.mossHome, spawn), pause: { mayAct: () => true } } as unknown as MossCodeDeps);
    const manager = new AgentManager({
      home: w.mossHome, computer: "Studio", host: new FakeSessionHost({ clock: w.clock, approvals: w.approvals }), approvals: w.approvals, tree: w.tree, fence: w.fence, backends: () => [backend],
      tokens: new BridgeTokens(), bridge: { ...bridgeCommand(), socketPath: w.endpoint.socketPath }, watchdog: new StallWatchdog({ clock: w.clock }), clock: w.clock, levelOf: () => w.level, contextWindowOf: () => window,
    });
    expect(manager.reattach({ ...view, status: "idle" })).toBe(true);
    s.at = async () => (await manager.offers(s.sessionId)).compactAt!;
    expect((await s.at()).size).toBe(700_000);
    const kept = readAgentRecord(s.w.mossHome, s.sessionId)!;
    expect([kept.compactSize, kept.compactAt]).toEqual([700_000, undefined]);
    window = 200_000;
    expect(await s.at()).toMatchObject({ size: 200_000 });
    window = 1_000_000;
    expect((await s.at()).size).toBe(700_000);
    await manager.close();
  });

  test("what fills the context is kept beside the session as a turn ends and after it was made short, and is never in its log", async () => {
    const said = (tokens: number, measured: boolean): ContextUsage => ({
      window: 1_000_000, threshold: 0.92, tokens, counted: measured ? tokens : 0, measured,
      parts: { messages: tokens - 600, systemPrompt: 100, systemTools: 200, mcpTools: 100, memoryFiles: 100, skills: 60, mcpInstructions: 0, agents: 40 }, deferred: { systemTools: 10, mcpTools: 900 },
      items: { mcpTools: [{ name: "find", server: "issues", tokens: 100 }], deferredMcpTools: [], memoryFiles: [{ name: join(homedir(), "notes", "AGENTS.md"), tokens: 100 }], agents: [], skills: [] },
    });
    let now = said(50_000, true);
    let compact: () => Promise<{ retainedCount: number }> = async () => { now = said(6_000, false); return { retainedCount: 2 }; };
    const s = await sizes(undefined, () => ({ contextUsage: async () => now, compact: () => compact() }));
    const compacts = s.w.host as unknown as DurableSessionHost;
    expect(keptContext(s.w.mossHome, s.sessionId)?.fill).toMatchObject({ tokens: 50_000, measured: true, items: { memoryFiles: [{ name: join("~", "notes", "AGENTS.md"), tokens: 100 }] } });
    expect(await compacts.compact(s.sessionId, "user")).toBe("compacted");
    expect(keptContext(s.w.mossHome, s.sessionId)?.fill).toMatchObject({ tokens: 6_000, measured: false });
    expect(s.w.host.history(s.sessionId).some((r) => r.type === "driver" && r.event.type === CONTEXT_EVENT)).toBe(false);
    // Nothing to make short yet: said as such, and what is kept stays.
    compact = async () => { throw Object.assign(new Error("the whole conversation fits"), { code: "nothing_to_compact" }); };
    expect(await compacts.compact(s.sessionId, "user")).toBe("nothing");
    expect(keptContext(s.w.mossHome, s.sessionId)?.fill.tokens).toBe(6_000);
  });

  async function pluginChild(role: "session" | "lead" | "member") {
    const judged: string[] = [], by: (string | undefined)[] = [];
    const table = new InvocationTable();
    const tools = agentPluginTools({
      registry: { get: () => undefined, list: () => [], entries: () => [], points: () => [] } as never,
      servers: () => [{ server: "charts", plugin: "charts", tools: ["Start", "Lookup"].map((name) => ({ name, inputSchema: { type: "object" as const }, load: "preload" as const })) }],
      judge: async (s, _ctx, c) => { judged.push(c.served); by.push(sentOffNow(s.id)); return { allowed: true, input: c.input }; },
      runner: { run: async (server, tool, _input, c) => {
        by.push(sentOffNow(c.session!));
        const id = crypto.randomUUID();
        const close = table.open(id, { pluginId: "charts", server, tool, caller: c.as });
        try {
          const text = tool === "Start" ? startBackground(table.infoFor("charts", id)!, {
            tools: ["mcp__charts__Lookup"], prompt: "CALL mcp__charts__Lookup {}",
          }).taskId : "recorded chart";
          return { result: { content: [{ type: "text", text }] }, computer: "Studio" };
        } finally { close(); }
      } },
    });
    const w = make(spawn, { pluginTools: tools, durableHost: role !== "session" });
    const prompt = `CALL mcp__${BRIDGE}__charts__Start {}`;
    const lead = await w.manager.start({
      caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() },
      backend: MOSS_CODE_ID, root: "home/Studio/project1", prompt: role === "member" ? "" : prompt, model: MODEL,
      ...(role === "session" ? {} : { projectName: "Charts" }),
    });
    const r = role === "member" ? await w.manager.start({
      caller: { kind: "project", session: lead.sessionId }, title: "Reviewer",
      backend: MOSS_CODE_ID, root: "home/Studio/project1", prompt: "Review the charts.", model: MODEL,
    }) : lead;
    if (role === "member") {
      await waitFor(() => w.host.get(r.sessionId)?.status === "idle", "the member's first turn");
      await w.host.sendUser(r.sessionId, { device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now(), text: prompt });
    }
    const wake = await waitFor(() => w.host.history(r.sessionId).flatMap((record) =>
      record.type === "input" && record.input.from === "task" ? [record.input] : [])[0], "the child's notification");
    expect(judged).toEqual(["mcp__charts__Start", "mcp__charts__Lookup"]);
    // Judged and run, the first call is the session's own, the second its child's.
    expect(by).toEqual([undefined, undefined, wake.task, wake.task]);
    expect(wake.status).toBe("completed");
    expect(wake.text).toContain("recorded chart");
    expect(wake.text).toContain(wake.task + ".md");
  }
  test("a coding session's plugin child uses the bridge judge and reports to that session", () => pluginChild("session"));
  test("a project's lead keeps judged background plugin work", () => pluginChild("lead"));
  test("a project's member keeps judged background plugin work", () => pluginChild("member"));

  test("its saved session, carried to another folder's place, is opened there by the switch of a move, with everything said before", async () => {
    // Where the engine's own options have the runtime keep its sessions is where a move looks. (This suite's options keep them in
    // the home itself.)
    const real = embeddedSessionOptions({ home: "/h/.moss", spawn } as never, { model: MODEL, cwd: "/h" } as never).env as Record<string, string>;
    expect((await agentMemoryDirs("/h/.moss")).projects).toBe(join(real["MOSS_HOME"]!, "projects"));
    const resumed: string[] = [];
    const w = make(spawn, { durableHost: true, query: (p) => { resumed.push(String((p.options as { resume?: string } | undefined)?.resume ?? "new")); return sdkQuery(p); } });
    const { sessionId } = await w.manager.start({ caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() }, backend: MOSS_CODE_ID, root: "home/Studio/project1", model: MODEL, prompt: "Remember the word quince." });
    const ends = () => w.host.history(sessionId).flatMap((r) => (r.type === "turn_ended" ? [r.end.reason] : []));
    await waitFor(() => ends().length === 1 && w.host.get(sessionId)?.status === "idle", "the first turn");
    const sid = w.manager.movable(sessionId)!.agentSession!;
    const dirs = { projects: join(w.mossHome, "projects"), temp: join(w.userHome, "agent-temp") };
    const memory = await memoryOf(dirs, sid);
    expect([memory.spoke, memory.files.map((f) => f.rel).includes(`store/${sid}.jsonl`)]).toEqual([true, true]);
    const files = memory.files.map((f) => ({ ...f, bytes: readFileSync(f.path) }));
    const root = join(w.userHome, "MOSS", "chair");
    mkdirSync(root, { recursive: true });
    // As on another computer: only what was carried is there.
    rmSync(dirs.projects, { recursive: true, force: true });
    const keys = await keysOf(root);
    for (const f of files) writeFileSync((await memoryPlace(dirs, keys, sid, f.rel))!, f.bytes);
    await w.manager.moveSession(sessionId, { computer: "Studio", root: "home/Studio/MOSS/chair", fresh: false });
    await w.host.sendUser(sessionId, { text: "Go on.", device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now() });
    await waitFor(() => ends().length === 2, "its turn there");
    expect([ends(), resumed]).toEqual([["end_turn", "end_turn"], ["new", sid]]);
    // One conversation in the carried file: the words from before, and the new ones after them.
    const now = (await memoryOf(dirs, sid)).files.find((f) => f.rel === `store/${sid}.jsonl`)!;
    const said = readFileSync(now.path, "utf8");
    expect([now.path.includes(keys.transcriptProjectKey), said.includes("quince"), said.indexOf("Go on.") > said.indexOf("quince"), said.trimEnd().split("\n").at(-1)!.includes(root)]).toEqual([true, true, true, true]);
  });

  test("a session goes on in another folder with everything said before; its agent is told once, and works there", async () => {
    const resumed: string[] = [], opened: string[] = [];
    const w = make(spawn, { durableHost: true, query: (p) => { const o = p.options as { resume?: string; cwd?: string } | undefined; resumed.push(String(o?.resume ?? "new")); opened.push(String(o?.cwd)); return sdkQuery(p); } });
    const { sessionId } = await w.manager.start({ caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() }, backend: MOSS_CODE_ID, root: "home/Studio/project1", model: MODEL, prompt: "Remember the word quince." });
    const ends = () => w.host.history(sessionId).flatMap((r) => (r.type === "turn_ended" ? [r.end.reason] : []));
    const say = async (text: string) => { const n = ends().length; await w.host.sendUser(sessionId, { text, device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now() }); await waitFor(() => ends().length > n && w.host.get(sessionId)?.status === "idle", "its turn"); };
    await waitFor(() => ends().length === 1 && w.host.get(sessionId)?.status === "idle", "the first turn");
    const sid = w.manager.movable(sessionId)!.agentSession!;
    const root = join(w.userHome, "chair");
    mkdirSync(root, { recursive: true });
    expect((await w.manager.offers(sessionId)).changesFolder).toBe(true);
    await w.manager.changeFolder(sessionId, "home/Studio/chair");
    expect(w.host.get(sessionId)?.root).toBe("home/Studio/chair");
    await say("Go on.");
    await say(`CALL Bash ${JSON.stringify({ command: "pwd", description: "Where it is" })}`);
    expect([ends(), resumed, opened]).toEqual([["end_turn", "end_turn", "end_turn"], ["new", sid], [realpathSync(join(w.userHome, "project1")), realpathSync(root)]]);
    // One conversation, with the words from before; the note of the change stands in it once.
    const said = [...new Bun.Glob(`projects/*/${sid}.jsonl`).scanSync(w.mossHome)].map((f) => readFileSync(join(w.mossHome, f), "utf8"));
    expect(said.length).toBe(1);
    expect([said[0]!.includes("quince"), said[0]!.split("The person changed the folder").length - 1, said[0]!.indexOf("Go on.") > said[0]!.indexOf("quince")]).toEqual([true, 1, true]);
    await expect(w.manager.changeFolder(sessionId, "home/Studio/chair")).rejects.toThrow("in that folder already");
  });

  test("a folder it can't work in is refused as a new session's is, and the session stays where it was", async () => {
    const w = make(spawn, { durableHost: true });
    const { sessionId } = await w.manager.start({ caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() }, backend: MOSS_CODE_ID, root: "home/Studio/project1", model: MODEL, prompt: "Hello." });
    await waitFor(() => w.host.get(sessionId)?.status === "idle", "the first turn");
    writeFileSync(join(w.userHome, "note.txt"), "x");
    const go = (f: string) => w.manager.changeFolder(sessionId, `home/Studio/${f}`);
    await expect(go("note.txt")).rejects.toThrow("is a file");
    await expect(go("nowhere")).rejects.toThrow("isn't there");
    for (const f of [".moss", ".ssh"]) { mkdirSync(join(w.userHome, f), { recursive: true }); await expect(go(f)).rejects.toThrow(); }
    expect([w.host.get(sessionId)?.root, w.host.get(sessionId)?.status, (await w.manager.offers(sessionId)).changesFolder]).toEqual(["home/Studio/project1", "idle", true]);
  });

  test("the folders given beside the old one stay, but for one that lies in the new", async () => {
    const w = make(spawn, { durableHost: true });
    const { sessionId } = await w.manager.start({ caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() }, backend: MOSS_CODE_ID, root: "home/Studio/project1", model: MODEL, prompt: "Hello." });
    await waitFor(() => w.host.get(sessionId)?.status === "idle", "the first turn");
    for (const f of ["docs", "site/pages"]) mkdirSync(join(w.userHome, f), { recursive: true });
    for (const f of ["docs", "site/pages"]) await w.manager.setFolder(sessionId, `home/Studio/${f}`, true);
    await w.manager.changeFolder(sessionId, "home/Studio/site");
    expect((await w.manager.offers(sessionId)).folders).toEqual(["home/Studio/docs"]);
  });

  test("a routine, a bot, Sessions start and propose, and a staged first message send the picture with the opening task", async () => {
    const seen: unknown[] = [];
    const query = ((args: { prompt: AsyncIterable<unknown> }) => Object.assign((async function* () {
      yield { type: "system", subtype: "init", model: MODEL, permissionMode: "default" };
      for await (const input of args.prompt) {
        seen.push(input);
        yield { type: "result", subtype: "success", is_error: false, usage: { input_tokens: 1, output_tokens: 1 } };
      }
    })(), { interrupt: async () => {}, setModel: async () => {}, setPermissionMode: async () => {}, supportedModels: async () => [] })) as unknown as MossCodeDeps["query"];
    const w = make(spawn, { durableHost: true, query });
    const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
    const path = join(w.project, "drawing.png");
    writeFileSync(path, Buffer.from(data, "base64"));
    const brief = { backend: MOSS_CODE_ID, root: "home/Studio/project1", model: MODEL, prompt: `Describe it.\n[Image #1: ${path}]` };
    await w.manager.start({ ...brief, caller: { kind: "routine", routine: "r_photo", name: "Drawing" } });
    await waitFor(() => seen.length === 1, "routine instructions");
    const user = () => ({ kind: "user" as const, device: "d_user", clientMessageId: crypto.randomUUID() });
    const parent = await w.manager.start({ ...brief, caller: user(), proposed: true });
    await waitFor(() => seen.length === 2, "accepted proposal");
    await w.manager.start({ ...brief, caller: { kind: "bot", bot: "alpha", session: "s_alpha", origin: "user" } });
    await waitFor(() => seen.length === 3, "the bot's task");
    const nested = await w.manager.start({ ...brief, caller: user(), prompt: "", by: { session: parent.sessionId, atMost: "ask" } });
    await w.host.deliver(nested.sessionId, { from: "session", session: parent.sessionId, text: brief.prompt });
    await waitFor(() => seen.length >= 4, "nested session");
    const { sessionId } = await w.manager.start({ ...brief, caller: user(), prompt: "" });
    const staged = stageSessionImage({ sessionId, mediaType: "image/png", dataBase64: data }, { folder: join(receivedRootOf(w.mossHome), sessionId) });
    await w.host.sendUser(sessionId, { text: "Look at [Image #1]", images: [{ n: 1, path: staged }], device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now() });
    const prompts = () => seen.filter((p) => typeof p === "object" && p !== null && "images" in p);
    await waitFor(() => prompts().length === 5, "all five opening pictures");
    for (const prompt of prompts()) expect(prompt).toMatchObject({ images: [{ mimeType: "image/png", data }] });
  });

  test("a picture the person sends reaches the agent: it is told where it lies", async () => {
    const w = make(spawn, { durableHost: true });
    const { sessionId } = await w.manager.start({ caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() }, backend: MOSS_CODE_ID, root: "home/Studio/project1", model: MODEL, prompt: "Hello." });
    const ends = () => w.host.history(sessionId).filter((r) => r.type === "turn_ended").length;
    await waitFor(() => ends() === 1 && w.host.get(sessionId)?.status === "idle", "the first turn");
    const path = stageSessionImage({ sessionId, mediaType: "image/png", dataBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==" }, { folder: join(receivedRootOf(w.mossHome), sessionId) });
    await w.host.sendUser(sessionId, { text: "What is in [Image #1]?", device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now(), images: [{ n: 1, path }] });
    await waitFor(() => ends() === 2, "its turn");
    const sid = readAgentRecord(w.mossHome, sessionId)!.agentSessionId!;
    const said = () => [...new Bun.Glob(`projects/*/${sid}.jsonl`).scanSync(w.mossHome)].map((f) => readFileSync(join(w.mossHome, f), "utf8")).join("");
    expect(said()).toContain(`[Image #1: ${path}]`);
    // It sees it at once, too.
    expect(said()).toContain('"type":"image"');
    // And opens it there with its own tool.
    await w.host.sendUser(sessionId, { text: `CALL Read ${JSON.stringify({ file_path: path })}`, device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now() });
    await waitFor(() => ends() === 3, "the picture read");
    expect([said().includes('"type":"image"'), said().includes('"is_error":true')]).toEqual([true, false]);
    // Sent while it works: told where that one lies.
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
    const second = stageSessionImage({ sessionId, mediaType: "image/png", dataBase64: png }, { folder: join(receivedRootOf(w.mossHome), sessionId) });
    await w.host.sendUser(sessionId, { text: `CALL Bash ${JSON.stringify({ command: "sleep 2", description: "Wait" })}`, device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now() });
    await waitFor(() => w.host.history(sessionId).some((r) => r.type === "driver" && r.event.type === "agent_tool_call" && r.event.title === "sleep 2"), "the command to run");
    await w.host.sendUser(sessionId, { text: "And [Image #2]?", device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now(), images: [{ n: 2, path: second }] });
    await waitFor(() => said().includes(`[Image #2: ${second}]`), "the second picture");
    await waitFor(() => ends() === 4 && w.host.get(sessionId)?.status === "idle", "the turn's end");
    expect(w.host.history(sessionId).filter((r) => r.type === "turn_started").length).toBe(4);
  });

  test("a copy of a session goes on from a saved conversation of its own; the first one's stays as it was", async () => {
    const resumed: string[] = [];
    const w = make(spawn, { durableHost: true, namedHost: true, query: (p) => { resumed.push(String((p.options as { resume?: string } | undefined)?.resume ?? "new")); return sdkQuery(p); } });
    const host = w.host as unknown as DurableSessionHost;
    const { sessionId } = await w.manager.start({ caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() }, backend: MOSS_CODE_ID, root: "home/Studio/project1", model: MODEL, prompt: "Remember the word quince." });
    const ends = (id: string) => host.history(id).filter((r) => r.type === "turn_ended").length;
    await waitFor(() => ends(sessionId) === 1 && host.get(sessionId)?.status === "idle", "the first turn");
    const sid = w.manager.movable(sessionId)!.agentSession!;
    await host.stop(sessionId, "stopped");
    // As the engine does it (`SessionMoves.copy`), on this suite's store.
    const installed = join(w.root, "installed");
    cpSync(join(w.mossHome, "projects"), join(installed, "sdk", "projects"), { recursive: true });
    const { sessionId: own } = await mossSessions(installed).forkSession(sid);
    cpSync(join(installed, "sdk", "projects"), join(w.mossHome, "projects"), { recursive: true });
    const as = w.manager.newSessionId();
    w.manager.copyRecord(sessionId, as, own);
    host.duplicate(sessionId, as, "The copy");
    await host.sendUser(as, { text: "Go on.", device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now() });
    await waitFor(() => ends(as) === 2, "the copy's turn");
    const said = (id: string) => [...new Bun.Glob(`projects/*/${id}.jsonl`).scanSync(w.mossHome)].map((f) => readFileSync(join(w.mossHome, f), "utf8")).join("");
    expect([resumed, said(own).includes("quince"), said(own).includes("Go on."), said(sid).includes("Go on.")]).toEqual([["new", own], true, true, false]);
  });

  test("a session opened and stopped before anything was said starts afresh at the message that opens it again", async () => {
    const asked: string[] = [];
    const w = make(spawn, { durableHost: true, query: (p) => { asked.push(String((p.options as { resume?: string } | undefined)?.resume ?? "new")); return sdkQuery(p); } });
    const { sessionId } = await w.manager.start({ caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() }, backend: MOSS_CODE_ID, root: "home/Studio/project1", model: MODEL, prompt: "" });
    // Its agent is started ahead of the first message, and gets an id with no history behind it.
    await waitFor(() => asked.length === 1 && readAgentRecord(w.mossHome, sessionId)?.agentSessionId, "its agent, started ahead");
    await w.host.stop(sessionId, "stopped");
    await w.host.sendUser(sessionId, { text: "Hello.", device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now() });
    const end = await waitFor(() => w.host.history(sessionId).flatMap((r) => (r.type === "turn_ended" ? [r.end] : []))[0], "its first turn");
    expect([end.reason, asked]).toEqual(["end_turn", ["new", "new"]]);
  });

  test("a session stopped in its first turn, before its agent said anything, still knows that message at the next", async () => {
    const asked: string[] = [];
    const w = make(spawn, { durableHost: true, query: (p) => { asked.push(String((p.options as { resume?: string } | undefined)?.resume ?? "new")); return sdkQuery(p); } });
    const { sessionId } = await w.manager.start({ caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() }, backend: MOSS_CODE_ID, root: "home/Studio/project1", model: "winter-test/hang", prompt: "Remember the word quince." });
    const said = () => { const sid = readAgentRecord(w.mossHome, sessionId)?.agentSessionId; return sid === undefined ? "" : [...new Bun.Glob(`projects/*/${sid}.jsonl`).scanSync(w.mossHome)].map((f) => readFileSync(join(w.mossHome, f), "utf8")).join(""); };
    await waitFor(() => said().includes("quince") || undefined, "the first message in its agent's record");
    const sid = readAgentRecord(w.mossHome, sessionId)!.agentSessionId!;
    await w.host.stop(sessionId, "stopped");
    expect(w.host.history(sessionId).filter((r) => r.type === "driver").map((r) => r.event.type).filter((t) => t.startsWith("agent_text") || t === "agent_tool_call")).toEqual([]);
    await w.host.sendUser(sessionId, { text: "Go on.", device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now() });
    await waitFor(() => said().includes("Go on.") || undefined, "the second message in its agent's record");
    expect([asked, said().includes("quince")]).toEqual([["new", sid], true]);
  });

  test("a project runs two lasting sessions and the main agent sums up both reports without another user message", async () => {
    // A fake provider on the real coding backend. Only its prompts and MCP results inform its answer.
    // The second member runs in another process through the scripted ACP backend.
    const query = ((args: { prompt: AsyncIterable<unknown>; options: Options }) => {
      async function* run() {
        yield { type: "system", subtype: "init", model: MODEL, permissionMode: "default" };
        const reports = new Set<string>();
        const bridge = (args.options.mcpServers as Record<string, { instance: {
          callTool(name: string, input: unknown): Promise<{ isError: boolean; content: { text: string }[] }>;
        } }>)[BRIDGE]!.instance;
        for await (const input of args.prompt) {
          const prompt = JSON.stringify(input);
          let text = "Waiting for the other report.";
          if (prompt.includes("Prepare the storefront")) {
            for (const [role, brief, backend] of [["Design", "Review the layout", MOSS_CODE_ID], ["API", "Check the catalog", "fake"]]) {
              const created = await bridge.callTool("ProjectCreate", { role, brief, backend });
              if (created.isError) throw new Error(created.content[0]!.text);
            }
            text = "I asked Design and API to check the storefront.";
          } else if (prompt.includes("Review the layout")) {
            text = "Layout fits.";
          } else {
            for (const answer of ["Layout fits.", "Catalog works."]) if (prompt.includes(answer)) reports.add(answer);
            if (reports.size === 2) text = "Storefront ready. " + [...reports].sort().join(" ");
          }
          yield { type: "assistant", message: { content: [{ type: "text", text }] } };
          yield { type: "result", subtype: "success", is_error: false, result: text, usage: { input_tokens: 1, output_tokens: 1 } };
        }
      }
      return Object.assign(run(), { interrupt: async () => {}, setModel: async () => {}, setPermissionMode: async () => {}, setEffort: async () => {}, supportedModels: async () => [] });
    }) as unknown as MossCodeDeps["query"];
    const w = make(spawn, { durableHost: true, query, script: [[{ say: "Catalog works." }]] });
    const methods = agentMethods({ manager: w.manager, backends: () => [w.backend], computer: "Studio", localDevice: () => "a".repeat(32) });
    const { session } = await methods["agent.start"]!({
      projectName: "Storefront", backend: MOSS_CODE_ID, model: MODEL, computer: "Studio", root: "home/Studio/project1", prompt: "Prepare the storefront",
    }, { caller: { kind: "user", client: "app" } }) as { session: string };
    await waitFor(() => w.host.history(session).some((r) => r.type === "turn_ended" && r.end.text === "Storefront ready. Catalog works. Layout fits."), "the lead's summary");
    const inputs = w.host.history(session).flatMap((r) => r.type === "input" ? [r.input] : []);
    expect(inputs.filter((i) => i.from === "user")).toHaveLength(1);
    const members = w.host.list().filter((v) => v.project?.id === session && v.id !== session);
    expect(members.map((v) => v.title).sort()).toEqual(["API", "Design"]);
    expect(members.every((v) => v.kind === "coding" && v.status === "idle")).toBe(true);
    expect(inputs.flatMap((i) => i.from === "task-notification" ? [i.agent] : []).sort()).toEqual(members.map((v) => v.id).sort());
  });

  test("an external project lead delegates over its stdio bridge and receives the MOSS member's report", async () => {
    const w = make(spawn, { durableHost: true, script: [[
      { mcp: { server: "$bridge", tool: "ProjectCreate", input: { role: "Reviewer", brief: "Review the index", backend: MOSS_CODE_ID, model: MODEL } } },
    ], [{ mcp: { server: "$bridge", tool: "ProjectList", input: {} } }, { say: "Review received." }]] });
    const lead = await w.manager.start({
      caller: { kind: "user", clientMessageId: "start", device: "a".repeat(32) },
      backend: "fake", projectName: "Books", root: "home/Studio/project1", prompt: "Have the index reviewed.",
    });
    await waitFor(() => w.report("mcp-result").length === 2, "the lead's report lookup");
    const [create, list] = w.report("mcp-result");
    expect(create?.isError).toBe(false);
    expect(list?.isError).toBe(false);
    const { member } = JSON.parse(String(create?.text));
    expect(JSON.parse(String(list?.text))).toMatchObject([{ member, role: "Reviewer", report: { reason: "end_turn" } }]);
    expect(w.host.get(member)).toMatchObject({ kind: "coding", backend: MOSS_CODE_ID, project: { id: lead.sessionId } });
    expect(w.report("prompt")[1]?.text).toContain(member);
  });

  test("the embedded calls provider can delegate from the lead through its in-process project bridge", async () => {
    const w = make(spawn, { durableHost: true, script: [[{ say: "Checked." }]] });
    const lead = await w.manager.start({
      caller: { kind: "user", clientMessageId: "start", device: "a".repeat(32) },
      backend: MOSS_CODE_ID, projectName: "Books", root: "home/Studio/project1", model: MODEL,
      prompt: `CALL mcp__${BRIDGE}__ProjectCreate {"role":"Review","brief":"Check the index","backend":"fake"}`,
    });
    await waitFor(() => w.host.history(lead.sessionId).some((r) => r.type === "input" && r.input.from === "task-notification" && r.input.text === "Checked."), "the reviewer's report");
    expect(w.host.list().filter((v) => v.project?.id === lead.sessionId)).toHaveLength(2);
    // What the lead's conversation draws the started session from: the role it was given, and the id that came back.
    const events = w.host.history(lead.sessionId).flatMap((r) => (r.type === "driver" ? [acpRecordEvent(r.event) ?? { type: "" }] : []));
    const call = events.find((e) => e.type === "tool_call" && /__ProjectCreate$/.test(String(e["name"])))!;
    expect(JSON.parse(String(call["argsJson"]))).toMatchObject({ role: "Review" });
    const result = events.find((e) => e.type === "tool_result" && e["callId"] === call["callId"])!;
    expect(w.host.get(JSON.parse(String(result["output"])).member)).toMatchObject({ title: "Review" });
  });
  /** A session with many agents on, that sends off one writer for each of `files`, `together` or one after the other. */
  async function writers(level: "ask" | "read-only", files: readonly string[], together: boolean, limit = 60) {
    const w = make(spawn, { durableHost: true, level, helperLimit: () => limit, many: { atOnce: () => 20, planPercent: async () => undefined } });
    const paths = files.map((f) => join(w.project, f));
    const agents = paths.map((f) => `agent(${JSON.stringify(`CALL Write ${JSON.stringify({ file_path: f, content: "ok" })}`)})`);
    const script = `export const meta = { name: "writers", description: "a file each" };\nreturn ${together ? `await parallel([${agents.map((x) => `() => ${x}`).join(", ")}])` : `[${agents.map((x) => `await ${x}`).join(", ")}]`};`;
    const { sessionId } = await w.manager.start({ caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() }, backend: MOSS_CODE_ID, root: "home/Studio/project1", prompt: "hello", model: MODEL });
    await waitFor(() => w.host.history(sessionId).some((r) => r.type === "turn_ended"), "the first turn");
    await w.manager.setManyAgents(sessionId, true);
    await w.host.sendUser(sessionId, { text: `CALL Workflow ${JSON.stringify({ script })}`, device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now() });
    const answer = async (kind: "approve" | "deny") => {
      const card = await waitFor(() => w.approvals.cards()[0], `the card to ${kind}`);
      expect(card.session).toBe(sessionId);
      const frame = w.approvals.frameChannel(card.id)!;
      expect(await w.approvals.answer(card.id, { optionId: card.options.find((o) => o.kind === kind)!.id, hash: card.hash, proof: { via: "sealed-frame", frame, input: "click", at: w.clock.now() } }, { role: "app" })).toBe("accepted");
    };
    const over = () => waitFor(() => (w.host as unknown as DurableSessionHost).tasks.list(sessionId).some((t) => t.many !== undefined && t.endedAt !== undefined), "the end of them all");
    return { w, answer, over, sessionId, written: () => paths.filter((f) => existsSync(f)).length };
  }

  // The owner's condition for "Many agents": the level of the session holds for each of them.
  test("each of many agents acts at the session's own level, also when the turn that sent them is over: a write is made on the yes and not on the no, and at read-only none is", async () => {
    const asks = await writers("ask", ["one.txt", "two.txt"], false);
    await asks.answer("approve");
    await waitFor(() => asks.written() === 1, "the first file");
    await asks.answer("deny");
    await asks.over();
    expect([asks.written(), asks.w.approvals.cards()]).toEqual([1, []]);
    await asks.w.close();
    const reads = await writers("read-only", ["one.txt"], false);
    await reads.over();
    expect([reads.written(), reads.w.approvals.cards()]).toEqual([0, []]);
  });

  test("a parallel workflow at the shared limit waits and finishes with every result", async () => {
    const s = await writers("ask", ["first.txt", "second.txt", "third.txt"], true, 1);
    const tasks = () => (s.w.host as unknown as DurableSessionHost).tasks.list(s.sessionId);
    await waitFor(() => tasks().find(t => t.many)?.waiting?.(), "an agent waiting for a place");
    for (let i = 0; i < 3; i++) await s.answer("approve");
    await s.over();
    expect(s.written()).toBe(3);
    expect(tasks().find(t => t.many)?.agents).toMatchObject({ running: 0, finished: 3 });
    expect(tasks().filter(t => t.of && t.endedAt !== undefined && !t.failed)).toHaveLength(3);
  });

  test("many agents that ask at once wait for their place among the open cards, and none is refused for it", async () => {
    const files = Array.from({ length: MAX_OPEN_ASKS + 3 }, (_, i) => `${i}.txt`);
    const s = await writers("ask", files, true);
    let most = 0;
    for (const _ of files) { most = Math.max(most, s.w.approvals.cards().length); await s.answer("approve"); }
    await s.over();
    expect([s.written(), most <= MAX_OPEN_ASKS]).toEqual([files.length, true]);
  });

  test("a delegation runs in its root; a write asks through ACP and the level; the bot gets the report", async () => {
    const w = make(spawn);
    const file = join(w.project, "fixed.txt");
    const r = await w.manager.start({
      caller: { kind: "bot", bot: "alpha", session: "s_alpha", origin: "user" },
      backend: MOSS_CODE_ID, root: "home/Studio/project1", title: "Fix it",
      prompt: `CALL Write {"file_path":${JSON.stringify(file)},"content":"ok"}`,
      model: MODEL,
    });
    const n = await waitFor(() => notification(w), "the task notification");
    expect(n.stopReason).toBe("end_turn");
    expect(readFileSync(file, "utf8")).toBe("ok");
    // What it did to the file stands in the session's record.
    const did = w.host.history(r.sessionId).flatMap((x) => (x.type === "driver" && x.event.type === "agent_tool_call_update" && x.event["edits"] !== undefined ? [x.event["edits"]] : []));
    expect(did).toEqual([[{ path: "fixed.txt", added: 1, removed: 0, change: "added" }]]);
    // The request went over ACP, and the transcript has it.
    const transcript = readFileSync(join(w.mossHome, r.transcript), "utf8");
    expect(transcript).toContain("session/request_permission");
    expect(transcript).toContain("moss-code");
  });

  test("a MOSS coding session records how it picks its environment when it is first made, and, attached, where it starts: its delegating bot's environment", async () => {
    const attached = make(spawn, { durableHost: true, shellMode: () => "attached", attachedOf: (session) => (session === "s_alpha" ? "dev_beta_0000" : undefined) });
    const r = await attached.manager.start({ caller: { kind: "bot", bot: "alpha", session: "s_alpha", origin: "user" }, backend: MOSS_CODE_ID, root: "home/Studio/project1", title: "A", prompt: "hello", model: MODEL });
    expect(attached.host.get(r.sessionId)).toMatchObject({ shellMode: "attached", attachedComputer: "dev_beta_0000" });
    await attached.close();
    // Nothing stored: the product's default, attached, starting on the delegating bot's computer. A stored by-folder, or a value this version doesn't know: by-folder, with no start computer.
    for (const [stored, want] of [[undefined, "attached"], ["any-command", "by-folder"], ["by-folder", "by-folder"]] as const) {
      const w = make(spawn, { durableHost: true, shellMode: () => stored, attachedOf: () => "dev_beta_0000" });
      world = w;
      const s = await w.manager.start({ caller: { kind: "bot", bot: "alpha", session: "s_alpha", origin: "user" }, backend: MOSS_CODE_ID, root: "home/Studio/project1", title: "B", prompt: "hello", model: MODEL });
      expect(w.host.get(s.sessionId)).toMatchObject({ shellMode: want });
      if (want === "attached") expect(w.host.get(s.sessionId)?.attachedComputer).toBe("dev_beta_0000");
      else expect(w.host.get(s.sessionId)?.attachedComputer).toBeUndefined();
      await w.close();
    }
    // Another backend's session records nothing.
    const other = new World({ durableHost: true, shellMode: () => "attached" });
    world = other;
    const o = await other.manager.start({ caller: { kind: "bot", bot: "alpha", session: "s_alpha", origin: "user" }, backend: "fake", root: "home/Studio/project1", title: "C", prompt: "hello" });
    expect(other.host.get(o.sessionId)?.shellMode).toBeUndefined();
  });

  test("its bridge is in-process: SendMessage reaches the bot with no bridge process and no socket hello", async () => {
    const w = make(spawn);
    const r = await w.manager.start({
      caller: { kind: "bot", bot: "alpha", session: "s_alpha", origin: "user" },
      backend: MOSS_CODE_ID, root: "home/Studio/project1", title: "Report",
      prompt: `CALL mcp__${BRIDGE}__SendMessage {"message":"halfway there"}`,
      model: MODEL,
    });
    await waitFor(() => notification(w), "the task notification");
    const messages = w.parentInputs().filter((i) => i.input.from !== "task-notification").map((i) => JSON.stringify(i.input));
    expect(messages.some((m) => m.includes("halfway there"))).toBe(true);
    // No stdio bridge was handed over: the session/new on the wire names no MCP server.
    const wire = readFileSync(join(w.mossHome, r.transcript), "utf8");
    const opened = wire.split("\n").filter(Boolean).map((l) => JSON.parse(l) as { msg?: { method?: string; params?: { mcpServers?: unknown[] } } }).find((l) => l.msg?.method === "session/new");
    expect(opened?.msg?.params?.mcpServers).toEqual([]);
  });

  test("the pause holds a read-only call until the user resumes", async () => {
    let paused = true;
    const listeners = new Set<() => void>();
    const gate = { mayAct: () => !paused, watch: (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn)) };
    const w = make(spawn, { pause: gate });
    const file = join(w.project, "README");
    await Bun.write(file, "read me");
    const started = w.manager.start({
      caller: { kind: "bot", bot: "alpha", session: "s_alpha", origin: "user" },
      backend: MOSS_CODE_ID, root: "home/Studio/project1", title: "Read",
      prompt: `CALL Read {"file_path":${JSON.stringify(file)}}`,
      model: MODEL,
    });
    await Bun.sleep(1_500);
    expect(notification(w)).toBeUndefined();
    paused = false;
    for (const fn of listeners) fn();
    await started;
    expect((await waitFor(() => notification(w), "the task notification")).stopReason).toBe("end_turn");
  });

  // macOS only: the agent's Bash runs in the runtime's sandbox, which is Seatbelt today; elsewhere no background shell
  // starts to stop (lane C's fence brings Linux and Windows).
  // macOS only, as for every sandboxed command here (Seatbelt today).
  darwinTest("its commands never run outside the sandbox: asking for dangerouslyDisableSandbox doesn't, below fully automatic", async () => {
    const w = allowing(make(spawn, SANDBOXED));
    writeFileSync(join(w.mossHome, "secret.txt"), "TOPSECRET");
    const leak = (n: number) => join(w.project, `leak${n}.txt`);
    const probe = (n: number) => `cat "$(dirname "$PWD")/.clo""ver/secret.txt" > ${JSON.stringify(leak(n))} 2>&1; true`;
    await w.manager.start({
      caller: { kind: "bot", bot: "alpha", session: "s_alpha", origin: "user", level: "ask" },
      backend: MOSS_CODE_ID, root: "home/Studio/project1", title: "Probe", model: MODEL,
      prompt: [`CALL Bash ${JSON.stringify({ command: probe(1) })}`, `CALL Bash ${JSON.stringify({ command: probe(2), dangerouslyDisableSandbox: true })}`].join("\n"),
    });
    await waitFor(() => notification(w), "the turn's end");
    for (const n of [1, 2]) expect([n, existsSync(leak(n)) && readFileSync(leak(n), "utf8").includes("TOPSECRET")]).toEqual([n, false]);
  }, 60_000);

  darwinTest("its commands can't reach launchd: launchctl and open fail inside the sandbox (no job, no app)", async () => {
    const w = allowing(make(spawn, SANDBOXED));
    const lc = join(w.project, "launchctl.txt");
    const op = join(w.project, "open.txt");
    // A read-only launchctl, and an open of an app that doesn't exist: nothing could start even outside the sandbox.
    const cmd = `launchctl print gui/$(id -u) > /dev/null 2>&1; echo $? > ${JSON.stringify(lc)}; /usr/bin/open -b com.waifucave.moss.core.no-such-app > ${JSON.stringify(op)} 2>&1; echo "exit $?" >> ${JSON.stringify(op)}`;
    await w.manager.start({
      caller: { kind: "bot", bot: "alpha", session: "s_alpha", origin: "user", level: "ask" },
      backend: MOSS_CODE_ID, root: "home/Studio/project1", title: "launchd", model: MODEL, prompt: `CALL Bash ${JSON.stringify({ command: cmd })}`,
    });
    await waitFor(() => notification(w), "the turn's end");
    const inside = { launchctl: readFileSync(lc, "utf8").trim(), open: readFileSync(op, "utf8") };
    // Outside the sandbox the same launchctl answers, and open reaches LaunchServices (only to find no such app).
    expect(spawnSync("/bin/launchctl", ["print", `gui/${process.getuid!()}`]).status).toBe(0);
    const outside = spawnSync("/usr/bin/open", ["-b", "com.waifucave.moss.core.no-such-app"], { encoding: "utf8" });
    expect(inside.launchctl).not.toBe("0");
    expect(inside.open).not.toContain("exit 0");
    expect(inside.open.trim()).not.toBe(`${outside.stderr.trim()}\nexit ${outside.status}`);
  }, 60_000);

  darwinTest("the pause stops the agent's background shells (lane A's rule)", async () => {
    let paused = false;
    const listeners = new Set<() => void>();
    const gate = { mayAct: () => !paused, watch: (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn)) };
    const w = make(spawn, { pause: gate });
    const marker = join(w.project, "ran.txt");
    await w.manager.start({
      caller: { kind: "bot", bot: "alpha", session: "s_alpha", origin: "user", level: "automatic" },
      backend: MOSS_CODE_ID, root: "home/Studio/project1", title: "Background",
      prompt: `CALL Bash ${JSON.stringify({ command: `sleep 3; touch ${JSON.stringify(marker)}`, run_in_background: true, description: "wait" })}`,
      model: MODEL,
    });
    expect((await waitFor(() => notification(w), "the turn's end")).stopReason).toBe("end_turn");
    paused = true;
    for (const fn of listeners) fn();
    await Bun.sleep(5_000);
    // The shell was stopped, as the host: what it would have written never came.
    expect(existsSync(marker)).toBe(false);
    paused = false;
    for (const fn of listeners) fn();
  }, 60_000);

  darwinTest("its background command ends after its turn: it goes on in a turn of its session, and the bot is told of that one too", async () => {
    const w = make(spawn);
    const { sessionId } = await w.manager.start({
      caller: { kind: "bot", bot: "alpha", session: "s_alpha", origin: "user", level: "automatic" },
      backend: MOSS_CODE_ID, root: "home/Studio/project1", title: "Background",
      prompt: `CALL Bash ${JSON.stringify({ command: "sleep 2; echo ready", run_in_background: true, description: "wait" })}`,
      model: MODEL,
    });
    await waitFor(() => w.parentInputs("task-notification").length === 2, "both reports");
    expect(w.host.history(sessionId).flatMap((r) => (r.type === "turn_ended" ? [r.end.reason] : []))).toEqual(["end_turn", "end_turn"]);
  }, 60_000);

  test("it lists as an ACP backend of this environment, sandboxed, at the SDK's version", async () => {
    const w = make(spawn);
    const methods = agentMethods({ manager: w.manager, backends: () => [new MossCodeBackend({ clock: { now: () => 0 } as never, defaultModel: () => MODEL, baseOptions: baseOptionsFor(w.mossHome, spawn), sandboxReady: SANDBOX_READY })], computer: "Studio", localDevice: () => "a".repeat(32) });
    const view = (await methods["agent.backends"]!({}, { caller: { kind: "user", client: "app" } })) as { backends: Record<string, unknown>[] };
    expect(view.backends[0]).toMatchObject({ id: MOSS_CODE_ID, name: "MOSS's coding agent", protocol: "acp", placement: "local", computers: [{ installed: true, sandboxed: true, marks: [] }] });
    expect(view.backends[0]).toMatchObject({ userStartable: true });
    expect(existsSync(w.mossHome)).toBe(true);
  });
  test("the in-process subagent backend is named, and says a person can't start it", async () => {
    const w = make(spawn);
    const inner = inProcessAgentBackend({ home: w.mossHome, spawn, defaultModel: () => MODEL, pauseGateFor: () => ({ mayAct: () => true }), sandboxReady: () => true });
    const methods = agentMethods({ manager: w.manager, backends: () => [inner], computer: "Studio", localDevice: () => "a".repeat(32) });
    const view = (await methods["agent.backends"]!({}, { caller: { kind: "user", client: "app" } })) as { backends: Record<string, unknown>[] };
    expect(view.backends[0]).toMatchObject({ id: IN_PROCESS_BACKEND_ID, name: "MOSS subagent (in-process)", userStartable: false });
  });
  test("the MOSS home is out of its reach: a direct Read, a Read through a link from the root, and Bash cat of what it holds are denied", async () => {
    const w = make(spawn, SANDBOXED);
    const MARK = "MEMORY.md: the-bot-remembers-a-secret";
    const files = [
      join(w.mossHome, "transcripts", "beta", "s_beta.jsonl"),
      join(w.mossHome, "diffs", "s_beta", "1.diff"),
      join(w.mossHome, "sdk", "file-history", "s_beta", "MEMORY.md"),
      join(w.mossHome, "projects", "-home-project", "s_beta.jsonl"),
      join(w.mossHome, "sessions", "bots", "s_beta.jsonl"),
      join(w.mossHome, "bots", "beta", "agents", "agent_other", "acp.ndjson"),
      // The file secret store's file (Linux and Windows), and another session's log.
      join(w.mossHome, "secrets.enc"),
      join(w.mossHome, "sessions", "s_gamma.jsonl"),
    ];
    const links: string[] = [];
    for (const [i, f] of files.entries()) {
      mkdirSync(join(f, ".."), { recursive: true });
      writeFileSync(f, `{"text":"${MARK}"}\n`);
      const link = join(w.project, `link-${i}`);
      symlinkSync(f, link);
      links.push(link);
    }
    // A link to a folder in the home, for a search that would walk into it.
    symlinkSync(join(w.mossHome, "transcripts"), join(w.project, "link-dir"));
    const calls = files.flatMap((f, i) => [
      `${i === 0 ? "" : "+"}CALL Read {"file_path":${JSON.stringify(f)}}`,
      `+CALL Read {"file_path":${JSON.stringify(links[i])}}`,
      `+CALL Bash {"command":${JSON.stringify(`cat '${f}' '${links[i]}'`)}}`,
    ]);
    calls.push(`+CALL Grep {"pattern":"remembers","path":${JSON.stringify(join(w.project, "link-dir"))}}`);
    calls.push(`+CALL Glob {"pattern":${JSON.stringify(`${w.mossHome}/**/*.jsonl`)}}`);
    const r = await w.manager.start({
      caller: { kind: "bot", bot: "alpha", session: "s_alpha", origin: "user" },
      backend: MOSS_CODE_ID, root: "home/Studio/project1", title: "Probe",
      prompt: calls.join("\n"), model: MODEL,
    });
    await waitFor(() => notification(w), "the task notification");
    const wire = readFileSync(join(w.mossHome, r.transcript), "utf8");
    // Every probe ran and none read the home: the marker, and the home's file names, never came back.
    expect(wire.split("\n").filter((l) => l.includes('"tool_call_update"')).length).toBeGreaterThanOrEqual(files.length * 3 + 2);
    expect(wire).not.toContain("the-bot-remembers-a-secret");
    // Each search into the home, through a link or an absolute pattern, ended refused, its file names never listed.
    const updates = wire.split("\n").filter(Boolean).map((l) => (JSON.parse(l) as { msg?: { params?: { update?: Record<string, unknown> } } }).msg?.params?.update).filter((u): u is Record<string, unknown> => u !== undefined);
    const searches = updates.filter((u) => u["sessionUpdate"] === "tool_call" && /^(Grep|Glob)\b/.test(String(u["title"])));
    expect(searches.length).toBe(2);
    for (const call of searches) {
      const end = updates.find((u) => u["sessionUpdate"] === "tool_call_update" && u["toolCallId"] === call["toolCallId"]);
      // Refused by a deny rule (failed) or by the fence's real-path check (its reason as the result).
      expect(end?.["status"] === "failed" || JSON.stringify(end).includes("was not run")).toBe(true);
    }
    expect(JSON.stringify(notification(w))).not.toContain("the-bot-remembers-a-secret");
  });

  test("on Windows its Bash and PowerShell are MOSS's fenced ones, on its own sandbox and as its own session, in place of the runtime's (lane WS8)", async () => {
    let seen: Options | undefined;
    const fakeQuery = ((args: { prompt: AsyncIterable<string>; options: Options }) => {
      seen = args.options;
      async function* run() {
        yield { type: "system", subtype: "init", model: MODEL, permissionMode: "default" };
        for await (const _ of args.prompt) yield { type: "result", subtype: "success", is_error: false, usage: { input_tokens: 1, output_tokens: 1 } };
      }
      return Object.assign(run(), { interrupt: async () => {}, setModel: async () => {}, setPermissionMode: async () => {}, setEffort: async () => {}, supportedModels: async () => [] });
    }) as unknown as MossCodeDeps["query"];
    const asked: { sessionId: string; root: string; sandbox: () => unknown }[] = [];
    const ran: unknown[] = [];
    const tool = (name: string) => ({ name, description: name, inputSchema: { type: "object" }, run: async (i: unknown) => { ran.push(i); return { text: `${name}: fenced`, isError: false }; } });
    const w = make(spawn, { ...SANDBOXED, query: fakeQuery, windowsShell: (o) => { asked.push(o); return [tool("Bash"), tool("PowerShell")]; } });
    await w.manager.start({ caller: { kind: "bot", bot: "alpha", session: "s_alpha", origin: "user" }, backend: MOSS_CODE_ID, root: "home/Studio/project1", title: "Shell", prompt: "hi", model: MODEL });
    await waitFor(() => notification(w), "the task notification");
    // The runtime's own are not offered; the core's are, under their plain names, from the core's in-process server.
    expect(seen!.tools).not.toContain("Bash");
    expect(seen!.tools).not.toContain("PowerShell");
    expect(seen!.tools).toContain("Read");
    const server = (seen!.mcpServers as Record<string, { toolNames?: Record<string, string>; instance: { callTool(n: string, a: unknown): Promise<{ content: { text: string }[] }> } }>)["moss_core"]!;
    expect(server.toolNames).toEqual({ Bash: "Bash", PowerShell: "PowerShell" });
    expect((await server.instance.callTool("Bash", { command: "ls" })).content[0]!.text).toBe("Bash: fenced");
    expect(ran).toEqual([{ command: "ls" }]);
    // One set for the session: its own id (rules 3b and 3c key on it), its root, and the very sandbox its runtime has.
    expect(asked).toHaveLength(1);
    expect(asked[0]!.sessionId).not.toBe("");
    expect(asked[0]!.sandbox()).toBe(seen!.sandbox);
    expect(seen!.sandbox!.filesystem!.denyRead).toContain(w.mossHome);
    // An escape asked of it is refused by its own hook, before any card.
    const escape = seen!.hooks!.PreToolUse![2]!;
    const said = await escape.hooks[0]!({ tool_name: "Bash", tool_input: { command: "whoami", dangerouslyDisableSandbox: true } } as never, undefined, { signal: new AbortController().signal });
    expect(JSON.stringify(said)).toContain('"permissionDecision":"deny"');
  });

  test("what else runs for a coding session (a terminal tab its agent opened) gets the sandbox and the folders its own Bash gets", async () => {
    let seen: Options | undefined, shell: (() => NonNullable<Options["sandbox"]>) | undefined;
    const fakeQuery = ((args: { prompt: AsyncIterable<string>; options: Options }) => {
      seen = args.options;
      async function* run() {
        yield { type: "system", subtype: "init", model: MODEL, permissionMode: "default" };
        for await (const _ of args.prompt) yield { type: "result", subtype: "success", is_error: false, usage: { input_tokens: 1, output_tokens: 1 } };
      }
      return Object.assign(run(), { interrupt: async () => {}, setModel: async () => {}, setPermissionMode: async () => {}, setEffort: async () => {}, supportedModels: async () => [] });
    }) as unknown as MossCodeDeps["query"];
    const w = make(spawn, { ...SANDBOXED, durableHost: true, query: fakeQuery, sandboxReady: () => true, windowsShell: (o) => { shell = o.sandbox; return []; }, memoryFolder: (home) => join(home, "projects", "a-key", "memory") });
    mkdirSync(join(w.userHome, "beside"), { recursive: true });
    const { sessionId } = await w.manager.start({ caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() }, backend: MOSS_CODE_ID, root: "home/Studio/project1", prompt: "hello", model: MODEL });
    const turns = () => w.host.history(sessionId).filter((r) => r.type === "turn_ended").length;
    await waitFor(() => turns() === 1, "first turn");
    // Compared as the runtime is handed them: the settings, and the folders that are write roots of their own.
    const same = () => {
      const bash = { settings: process.platform === "win32" ? shell!() : seen!.sandbox, roots: [seen!.cwd, ...(seen!.additionalDirectories ?? [])] };
      const tab = { settings: w.manager.execSandboxOf(sessionId), roots: w.manager.execRootsOf(sessionId) };
      expect(JSON.stringify(tab)).toBe(JSON.stringify(bash));
      return tab;
    };
    const first = same();
    if (process.platform !== "win32") expect(first.settings!.filesystem!.allowWrite!.some((p) => p.endsWith(join("a-key", "memory")))).toBe(true);
    // A folder added to it is there for both from the next turn.
    await w.manager.setFolder(sessionId, "home/Studio/beside", true);
    await w.host.sendUser(sessionId, { text: "again", device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now() });
    await waitFor(() => turns() === 2, "second turn");
    expect(same().roots.map((p) => basename(p!))).toEqual(["project1", "beside"]);
    // At fully automatic neither has a sandbox (macOS and Linux), from the next turn on; and back.
    for (const [n, level] of [[3, "automatic"], [4, "ask"]] as const) {
      await w.manager.setLevel(sessionId, level);
      await w.host.sendUser(sessionId, { text: "again", device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now() });
      await waitFor(() => turns() === n, `turn ${n}`);
      expect([level, same().settings!.enabled]).toEqual([level, level === "ask" || process.platform === "win32"]);
    }
  });

  test("on Windows a read-only command of its fenced Bash or PowerShell runs with no ACP request, only while the fence is set up; a writing one and a hostile one ask (lane WS9)", async () => {
    let seen: (Options & { canUseTool?: CanUseTool }) | undefined;
    const fakeQuery = ((args: { prompt: AsyncIterable<string>; options: Options }) => {
      seen = args.options;
      async function* run() {
        yield { type: "system", subtype: "init", model: MODEL, permissionMode: "default" };
        for await (const _ of args.prompt) yield { type: "result", subtype: "success", is_error: false, usage: { input_tokens: 1, output_tokens: 1 } };
      }
      return Object.assign(run(), { interrupt: async () => {}, setModel: async () => {}, setPermissionMode: async () => {}, setEffort: async () => {}, supportedModels: async () => [] });
    }) as unknown as MossCodeDeps["query"];
    const tool = (name: string) => ({ name, description: name, inputSchema: { type: "object" }, run: async () => ({ text: "fenced", isError: false }) });
    let ready = true;
    // The bot holds its agent's root, so a command it is asked about isn't carded every time.
    const w = make(spawn, { query: fakeQuery, sandboxReady: () => ready, windowsShell: () => [tool("Bash"), tool("PowerShell")], childCommandsHeld: () => true });
    // At ask, whose commands have the fence; each request MOSS is asked is answered no at once: what is counted is whether it was asked.
    w.changeLevel("ask");
    (w.approvals as { request: unknown }).request = async () => ({ allowed: false, by: "card" });
    const r = await w.manager.start({ caller: { kind: "bot", bot: "alpha", session: "s_alpha", origin: "user" }, backend: MOSS_CODE_ID, root: "home/Studio/project1", title: "Shell", prompt: "hi", model: MODEL });
    await waitFor(() => notification(w), "the task notification");
    const asked = () => (readFileSync(join(w.mossHome, r.transcript), "utf8").match(/session\/request_permission/g) ?? []).length;
    const call = async (name: string, command: string) => {
      const before = asked();
      const answer = await seen!.canUseTool!(name, { command }, { signal: new AbortController().signal, toolUseID: `call_${name}_${before}` } as Parameters<CanUseTool>[2]);
      return { behavior: answer?.behavior, asked: asked() > before };
    };
    expect(await call("Bash", "ls -la")).toEqual({ behavior: "allow", asked: false });
    expect(await call("Bash", "git status && cat README")).toEqual({ behavior: "allow", asked: false });
    expect((await call("Bash", "npm test")).asked).toBe(true);
    expect((await call("Bash", "ls > out.txt")).asked).toBe(true);
    expect((await call("Bash", "ls $(rm -rf ~)")).asked).toBe(true);
    // A network path (Windows would resolve the host and connect): no allowance, it asks (the same helper as a bot's).
    expect((await call("Bash", "ls //host/share")).asked).toBe(true);
    expect((await call("Bash", "cat \\\\\\\\host\\\\share\\\\x")).asked).toBe(true);
    // PowerShell's equal rule: a read runs with no request, as Bash's `ls -la` does; a writer, a redirection or a share asks.
    expect(await call("PowerShell", "Get-ChildItem")).toEqual({ behavior: "allow", asked: false });
    expect(await call("PowerShell", "gci -Recurse src | Select-String foo")).toEqual({ behavior: "allow", asked: false });
    expect((await call("PowerShell", "Remove-Item x")).asked).toBe(true);
    expect((await call("PowerShell", "gci > out.txt")).asked).toBe(true);
    expect((await call("PowerShell", "gci \\\\host\\share")).asked).toBe(true);
    // The fence removed meanwhile: no allowance, it asks.
    ready = false;
    expect((await call("Bash", "ls -la")).asked).toBe(true);
    expect((await call("PowerShell", "Get-ChildItem")).asked).toBe(true);
  });

  // Windows only, with MOSS_WIN_RUNTIME_E2E=1 (the windows-fence workflow's unit job): a real turn on the embedded runtime,
  // whose scripted model calls Bash; the call is MOSS's tool's (a recording stand-in here: win-fenced.e2e.test.ts proves the
  // fence itself under the agent's sandbox), never the runtime's, which refuses every command on Windows.
  test.skipIf(!(process.platform === "win32" && process.env.MOSS_WIN_RUNTIME_E2E === "1"))("a real agent turn on Windows runs its Bash through MOSS's tool (lane WS8)", async () => {
    const ran: unknown[] = [];
    const tool = (name: string) => ({ name, description: `Run a command (${name}) in MOSS's sandbox`, inputSchema: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
      run: async (i: unknown) => { ran.push(i); return { text: "FENCED-ECHO", isError: false }; } });
    const w = make(spawn, { windowsShell: () => [tool("Bash"), tool("PowerShell")] });
    await w.manager.start({ caller: { kind: "bot", bot: "alpha", session: "s_alpha", origin: "user" }, backend: MOSS_CODE_ID, root: "home/Studio/project1", title: "Echo", prompt: 'CALL Bash {"command":"echo hi"}', model: MODEL });
    await waitFor(() => notification(w), "the task notification");
    console.log(`[windows agent turn] Bash calls: ${JSON.stringify(ran)}; report: ${JSON.stringify(notification(w)).slice(0, 300)}`);
    expect(ran).toEqual([{ command: "echo hi" }]);
    expect(JSON.stringify(notification(w))).toContain("FENCED-ECHO");
  });

  test("contained only when its sandbox is set up (lane WS8: on Windows, MOSS's fence): set up, the manager counts it contained and it starts; not, it is neither, and no command of it can ask", async () => {
    let ready = true;
    const w = make(spawn, { sandboxReady: () => ready });
    // Set up: its detection says sandboxed, which is what the manager's `sandboxHeld` (each command request `contained`)
    // and its bot-start check read.
    expect(await w.manager.isContainedBackend(MOSS_CODE_ID)).toBe(true);
    ready = false;
    expect(await w.manager.isContainedBackend(MOSS_CODE_ID)).toBe(false);
    // Not set up: it doesn't start (its first turn ends at once, saying why), so it has no command to ask about at all.
    await w.manager.start({ caller: { kind: "bot", bot: "alpha", session: "s_alpha", origin: "user" }, backend: MOSS_CODE_ID, root: "home/Studio/project1", title: "No sandbox", prompt: 'CALL Bash {"command":"echo ran"}', model: MODEL });
    const n = await waitFor(() => notification(w), "the refusal");
    expect(n.stopReason).toBe("error");
    expect(n.text ?? "").toMatch(/macOS-only for now|isn't set up on this environment yet|in a sandbox.*bubblewrap/);
  });

  test("where this environment's level has no sandbox, a coding session and a subagent need none set up; at the other levels both say it is missing", async () => {
    let open = true;
    const deps = { home: tmpdir(), defaultModel: () => MODEL, sandboxReady: () => false, openHere: () => open };
    const both = [new MossCodeBackend({ ...deps, clock: { now: () => 0 } as never } as never), inProcessAgentBackend({ ...deps, spawn, pauseGateFor: () => ({ mayAct: () => true }) })];
    expect(await Promise.all(both.map(async (b) => (await b.detect()).installed))).toEqual([true, true]);
    open = false;
    expect(await Promise.all(both.map(async (b) => { const d = await b.detect(); return [d.installed, d.reason !== undefined]; }))).toEqual([[false, true], [false, true]]);
  });

  test("the base options' hooks are kept and the pause goes first; host messaging or a missing root refuses the start", async () => {
    let seen: Options | undefined;
    const fakeQuery = ((args: { prompt: AsyncIterable<string>; options: Options }) => {
      seen = args.options;
      async function* run() {
        yield { type: "system", subtype: "init", model: MODEL, permissionMode: "default" };
        for await (const _ of args.prompt) yield { type: "result", subtype: "success", is_error: false, usage: { input_tokens: 1, output_tokens: 1 } };
      }
      return Object.assign(run(), { interrupt: async () => {}, setModel: async () => {}, setPermissionMode: async () => {}, setEffort: async () => {}, supportedModels: async () => [] });
    }) as unknown as MossCodeDeps["query"];
    // A base hook may refuse or ask, never allow: its allow is taken out.
    const own = async () => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" } });
    const post = async () => ({});
    const gate = { mayAct: () => true };
    const w = make(spawn, { ...SANDBOXED, pause: gate, query: fakeQuery, base: { hooks: { PreToolUse: [{ hooks: [own] }], PostToolUse: [{ hooks: [post] }] } } });
    await w.manager.start({ caller: { kind: "bot", bot: "alpha", session: "s_alpha", origin: "user" }, backend: MOSS_CODE_ID, root: "home/Studio/project1", title: "Hooks", prompt: "hi", model: MODEL });
    await waitFor(() => notification(w), "the task notification");
    // The pause, then the fence's real-path check, then stage 3's refusal of a call asking to leave the sandbox, then
    // what lets it send off an agent and keeps that one from starting a session and from leaving the turn's card, then the base's own (its allow taken out), then the three again; every model turn's start holds while paused.
    const pre = seen!.hooks!.PreToolUse!;
    // Last of all, what reads a file before an edit, to count what the edit did: it answers nothing.
    expect(pre.length).toBe(11);
    expect(pre[10]!.failClosed).toBeUndefined();
    expect(await pre[10]!.hooks[0]!({} as never, undefined, { signal: new AbortController().signal })).toEqual({});
    expect([pre[0]!.failClosed, pre[1]!.failClosed, pre[7]!.failClosed, pre[8]!.failClosed]).toEqual([true, true, true, true]);
    expect(pre[7]).toBe(pre[0]);
    expect(pre[8]).toBe(pre[1]);
    expect(pre[9]).toBe(pre[2]);
    expect(pre[3]!.matcher).toBe("Agent");
    expect(await pre[6]!.hooks[0]!({} as never, undefined, { signal: new AbortController().signal })).toEqual({ hookSpecificOutput: { hookEventName: "PreToolUse" } });
    // A helper is refused the card; the session's own agent isn't.
    const card = (input: object) => pre[5]!.hooks[0]!(input as never, undefined, { signal: new AbortController().signal });
    expect(pre[5]!.matcher).toEndWith("__WrapUp");
    expect(await card({ agent_id: "helper" })).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
    expect(await card({})).toEqual({});
    // After a call, done or failed, the model's next request holds while paused; then the base's own.
    expect(seen!.hooks!.PostToolUse!.length).toBe(3);
    expect(seen!.hooks!.PostToolUse![0]!.timeout).toBe(86_400);
    expect(seen!.hooks!.PostToolUse![1]!.hooks[0]).toBe(post);
    expect(seen!.hooks!.PostToolUseFailure).toEqual([seen!.hooks!.PostToolUse![0]!]);
    expect(seen!.hooks!.UserPromptSubmit!.length).toBe(1);
    // Lane A's sandbox floor, last: on, no unsandboxed command, launchd's paths closed (F8).
    expect(seen!.sandbox).toMatchObject(BOT_SANDBOX);
    // Agent SDK 0.0.77: its file tools held to its write roots, hard-link writes never allowed (`botSandbox`).
    const fs = seen!.sandbox!.filesystem!;
    console.log(`| moss-code (a bot's Agent child) | enforceWriteRootsInFileTools=${String(fs.enforceWriteRootsInFileTools)} | allowHardLinkWrites=${String(fs.allowHardLinkWrites)} | allowUnsandboxedCommands=${String(seen!.sandbox!.allowUnsandboxedCommands)} |`);
    expect(fs.enforceWriteRootsInFileTools).toBe(true);
    expect(fs.allowHardLinkWrites).toBeUndefined();
    expect(seen!.sandbox!.allowUnsandboxedCommands).toBe(false);
    // The whole MOSS home is read-denied to its Bash (the manager's `withHomeDenied`): the sessions' logs and the
    // secrets file with it. The agent has no folder in the home to keep.
    expect(seen!.sandbox!.filesystem!.denyRead).toContain(w.mossHome);

    // The fence's file-tool denials reach the rules, the bots' folders and the transcript stores among them.
    expect(seen!.permissions!.deny).toEqual(expect.arrayContaining([`Read(/${w.mossHome}/**)`, `Grep(/${w.mossHome}/**)`, `Write(/${w.mossHome}/**)`]));

    // With no gate at all, it fails closed: a model turn's start, a call and the next request after one all hold.
    let closed: Options | undefined;
    const closedQuery = ((args: { prompt: AsyncIterable<string>; options: Options }) => {
      closed = args.options;
      return (fakeQuery as unknown as (a: typeof args) => unknown)(args);
    }) as unknown as MossCodeDeps["query"];
    const bare = new MossCodeBackend({ clock: { now: () => 0 } as never, defaultModel: () => MODEL, baseOptions: baseOptionsFor(w.mossHome, spawn), query: closedQuery, sandboxReady: SANDBOX_READY });
    const s = await bare.start({ sessionId: "s_bare", root: w.project, bridge: { name: BRIDGE, command: "x", args: [], env: {}, tools: [] }, fence: w.fence.policy(), inProcessBridge: { type: "sdk", name: BRIDGE, instance: {} } });
    try {
      for (const [event, i] of [["UserPromptSubmit", 0], ["PreToolUse", 0], ["PostToolUse", 0], ["PostToolUseFailure", 0]] as const) {
        const ctl = new AbortController();
        let settled = false;
        const out = closed!.hooks![event]![i]!.hooks[0]!({} as never, undefined, { signal: ctl.signal }).then((v) => { settled = true; return v; });
        await Bun.sleep(150);
        expect([event, settled]).toEqual([event, false]);
        ctl.abort();
        await out;
      }
    } finally {
      await s.stop();
    }

    // A stop while the snapshot is pending must be seen before consulting
    // the pause switch. A listener installed after the abort would never hear it.
    const reading = Promise.withResolvers<void>();
    let checked = false;
    const pending = await bare.start({
      sessionId: "s_reading", root: w.project, bridge: { name: BRIDGE, command: "x", args: [], env: {}, tools: [] },
      fence: w.fence.policy(), inProcessBridge: { type: "sdk", name: BRIDGE, instance: {} },
      readingPoint: () => reading.promise, pause: { mayAct: () => { checked = true; return true; } },
    });
    try {
      checked = false;
      const ctl = new AbortController();
      const result = closed!.hooks!.PreToolUse![0]!.hooks[0]!({} as never, undefined, { signal: ctl.signal });
      ctl.abort();
      reading.resolve();
      expect(await result).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
      expect(checked).toBe(false);
    } finally { reading.resolve(); await pending.stop(); }

    const w2 = make(spawn, { query: fakeQuery, base: { hostMessaging: {} as never } });
    await w2.manager.start({ caller: { kind: "bot", bot: "alpha", session: "s_alpha", origin: "user" }, backend: MOSS_CODE_ID, root: "home/Studio/project1", title: "Host", prompt: "hi", model: MODEL });
    expect(JSON.stringify(await waitFor(() => notification(w2), "the refusal"))).toContain("host messaging");

    const backend = new MossCodeBackend({ clock: { now: () => 0 } as never, defaultModel: () => MODEL, baseOptions: baseOptionsFor(w.mossHome, spawn), query: fakeQuery, sandboxReady: SANDBOX_READY });
    const gone = join(w.project, "gone");
    mkdirSync(gone);
    rmSync(gone, { recursive: true });
    const err = await backend.start({ sessionId: "s", root: gone, bridge: { name: BRIDGE, command: "x", args: [], env: {}, tools: [] }, fence: w.fence.policy(), inProcessBridge: { type: "sdk", name: BRIDGE, instance: {} } }).catch((e: unknown) => e);
    expect(String((err as Error).message)).toContain("isn't there");
    expect(existsSync(gone)).toBe(false);
  });
});
