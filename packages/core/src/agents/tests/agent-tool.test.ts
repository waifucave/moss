// The Agent tool end to end (spec §9.3, plan §4 K-M1): a bot delegates to an ACP agent (the scripted agent process),
// the agent reaches the bot through the real bridge process, the bot keeps control, the transcript is written, and
// the watchdog stops a stalled agent. Lane B's fakes stand in for the session host, the broker, the tree and the fence.
import { NO_HOOKS, type TurnHooks } from "../../runtime-sdk/turn-loop/hooks";
import { readProcessTable, type ProcessTableReader } from "../process/table";
import { afterEach, describe, expect, test, setDefaultTimeout } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentBackend, AgentQuirks } from "../../contracts/agent-backend";
import { S5_ANTIGRAVITY_QUIRKS, S5_CURSOR_QUIRKS, WELL_BEHAVED_QUIRKS } from "../../contracts/fakes/agent-backend";
import { advanceAndSettle, flush } from "../../contracts/fakes/clock";
import { FakeSessionDriver, FakeSessionHost } from "../../contracts/fakes/session-host";
import { isContractError } from "../../contracts/common";
import { UserSelections } from "../acp/selections";
import { MAX_OPEN_ASKS } from "../acp/session";
import { secretReadPlaces } from "../../contracts/fence";
import { AcpAgentBackend } from "../backend";
import { bridgeMossParts } from "../bridge/handlers";
import { serveMoss } from "../testing/moss-endpoint";
import { bridgeCommand } from "../bridge/main";
import { BridgeTokens } from "../bridge/tokens";
import { AgentManager } from "../manager";
import { programMissingRefusal } from "../bridge/messenger";
import { bundledBackends } from "../testing/bundled-backends";

// The bundled backends' rows, as their plugins hold them.
const ROWS = bundledBackends();
const QUIRKS = Object.fromEntries(Object.entries(ROWS).map(([id, r]) => [id, r.quirks]));
import { agentMethods, pluginAgentDefinitions } from "../rpc";
import { FAKE_AGENT_PATH, fakeLaunch } from "../testing/harness";
import { agentToolDefs } from "../tools";
import { readAgentRecord } from "../records";
import { REDACTED_TOKEN } from "../transcript";
import { StallWatchdog } from "../watchdog";
import { SeenUrls } from "../../approvals/seen-urls";
import { fakeAdmissions, waitFor, World, type WorldOptions } from "./world";

// Real processes: generous on a loaded CI runner.
setDefaultTimeout(60_000);

let world: World | undefined;
afterEach(async () => {
  await world?.close();
  world = undefined;
});
const make = (o: WorldOptions = {}) => (world = new World(o));
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
type Notification = { from: "task-notification"; agent: string; backend: string; stopReason: string; text: string; transcript: string; usage?: unknown };
const notification = (w: World) => w.parentInputs("task-notification")[0]?.input as Notification | undefined;
/** A person's own start (the app's or a phone's door): the path that asks the OK of an unsandboxed program or an untested version, which a
 *  bot's start never does (its one card is the level's). */
const personStart = (w: World, prompt = "Fix it.") => w.manager.start({ caller: { kind: "user", device: "d".repeat(16), clientMessageId: "m1", sentAt: w.clock.now() }, backend: "fake", prompt, root: "home/Studio/project1" });
const endsOf = (w: World, id: string) => w.host.history(id).filter((r) => r.type === "turn_ended").map((r) => (r as unknown as { end: { reason: string; text?: string; failure?: string } }).end);


describe("Agent", () => {
  test("starts a background agent and returns at once; the final text reaches the bot as a task notification", async () => {
    const w = make({ script: [[{ say: "Working. " }, { tool: { kind: "execute", title: "npm test", rawInput: { command: "npm test" } } }, { say: "All 12 tests pass." }]] });
    const r = await w.delegate();
    const view = w.host.get(r.sessionId)!;
    expect(view).toMatchObject({ kind: "agent", bot: "alpha", parent: "s_alpha", backend: "fake", root: "home/Studio/project1", title: "Fix the tests" });
    expect(r.transcript).toBe(`bots/alpha/agents/${r.sessionId}/acp.ndjson`);
    const n = await waitFor(() => notification(w), "the task notification");
    expect(n).toEqual({ from: "task-notification", agent: r.sessionId, backend: "fake", stopReason: "end_turn", text: "All 12 tests pass.", transcript: r.transcript });

    // The agent was handed the bridge as its one MCP server, and its essentials in the first prompt.
    // Its name is `moss_` and a random suffix, new for each session (review 14).
    expect(w.report("session")[0]).toMatchObject({ how: "new", servers: [expect.stringMatching(/^moss_[0-9a-f]{16}$/)], cwd: w.project });
    expect(String(w.report("prompt")[0]!["text"])).toContain("SendMessage");
    expect(String(w.report("prompt")[0]!["text"])).toEndWith("Fix the tests.");
    // Its environment came from the allow-list: nothing of MOSS's.
    expect((w.report("started")[0]!["env"] as string[]).filter((n) => /^MOSS_/.test(n))).toEqual([]);

    // The transcript: the wire with the token redacted, MOSS's own record, and who the agent is.
    const dir = join(w.mossHome, "bots", "alpha", "agents", r.sessionId);
    const wire = readFileSync(join(dir, "acp.ndjson"), "utf8");
    expect(wire).toContain(REDACTED_TOKEN);
    expect(wire).toContain("session/prompt");
    const calls = readFileSync(join(dir, "calls.ndjson"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(calls).toMatchObject([{ type: "permission", toolKind: "execute", allowed: true, by: "level" }]);
    expect(JSON.parse(readFileSync(join(dir, "agent.json"), "utf8"))).toMatchObject({ backend: "fake", agentSessionId: "fake-session-1", root: "home/Studio/project1" });
    // The daemon's own record, in the fenced run folder, is what a reattach trusts.
    expect(readAgentRecord(w.mossHome, r.sessionId)).toMatchObject({ backend: "fake", bot: "alpha", parent: "s_alpha", root: "home/Studio/project1", agentSessionId: "fake-session-1" });
    // The live transcript is the session's own log.
    const log = w.host.history(r.sessionId).filter((x) => x.type === "driver").map((x) => (x as { event: { type: string } }).event.type);
    expect(log).toEqual(expect.arrayContaining(["agent_started", "agent_text", "agent_tool_call", "agent_tool_call_update"]));
    expect(w.host.get(r.sessionId)!.status).toBe("idle");
  });

  test("an agent started from a plugin's definition names it in its start records and its session row", async () => {
    const w = make({ script: [[{ say: "Done." }]] });
    const r = await w.delegate("Fix the tests.", { definition: { pluginId: "alpha", id: "study-buddy" } });
    expect(w.host.get(r.sessionId)).toMatchObject({ kind: "agent", definition: "alpha:study-buddy" });
    expect(readAgentRecord(w.mossHome, r.sessionId)).toMatchObject({ definition: "alpha:study-buddy" });
    const dir = join(w.mossHome, "bots", "alpha", "agents", r.sessionId);
    expect(JSON.parse(readFileSync(join(dir, "agent.json"), "utf8"))).toMatchObject({ definition: "alpha:study-buddy" });
    // One with no definition says none.
    const plain = await w.delegate("Again.", { root: "home/Studio/project1" });
    expect(w.host.get(plain.sessionId)!.definition).toBeUndefined();
  });

  test("SendMessage through the bridge folds into the bot's conversation; a request naming the bridge exactly is answered at once, even at ask", async () => {
    const w = make({
      quirks: S5_CURSOR_QUIRKS, level: "ask",
      script: [[{ mcp: { server: "$bridge", tool: "SendMessage", input: { message: "Halfway: 6 of 12 fixed." } } }, { mcp: { server: "$bridge", tool: "Glossary", input: { query: "tests" } } }, { say: "Done." }]],
    });
    const r = await w.delegate();
    const n = await waitFor(() => notification(w), "the task notification");
    expect(n.text).toBe("Done.");
    expect(w.parentInputs("agent").map((x) => x.input)).toEqual([{ from: "agent", agent: r.sessionId, text: "Halfway: 6 of 12 fixed.", depth: 2 }]);
    // The agent is told where it went and what became of it, as a bot's SendMessage says.
    expect(w.report("mcp-result").map((x) => x["text"])).toEqual([expect.stringMatching(/^Sent to s_alpha: (it joins their running turn after its next tool call|it starts their next turn now|it waits for their next turn)\.$/), JSON.stringify({ results: [], loaded: [] }, null, 2)]);
    expect(w.approvals.cards()).toEqual([]);
    const calls = readFileSync(join(w.mossHome, "bots", "alpha", "agents", r.sessionId, "calls.ndjson"), "utf8");
    expect(calls.trim().split("\n").map((l) => (JSON.parse(l) as { by: string }).by)).toEqual(["bridge", "bridge"]);
    // An agent's SendMessage to its own session is refused, as lane D's is (review 13).
    expect(isContractError(await w.manager.agentMessage(r.sessionId, "me?", r.sessionId).catch((e: unknown) => e), "refused")).toBe(true);
  });

  test("a plugin tool through the bridge runs for the delegation: its bot, environment and origin reach the tool source", async () => {
    const seen: unknown[] = [];
    const w = make({
      pluginTools: {
        tools: async () => [{ name: "Render", description: "Render a scene.", inputSchema: { type: "object" } }],
        call: async (_s, c, ctx) => {
          seen.push({ tool: c.tool, bot: ctx.bot, computer: ctx.computer, origin: ctx.origin, level: ctx.level, withSignal: ctx.signal !== undefined });
          return { content: [{ type: "text", text: "rendered" }], isError: false };
        },
      },
      script: [[{ mcp: { server: "$bridge", tool: "Render", input: { scene: "a" } } }, { say: "Done." }]],
    });
    await w.delegate();
    await waitFor(() => notification(w), "the notification");
    expect(seen).toEqual([{ tool: "Render", bot: "alpha", computer: "Studio", origin: "bot", level: undefined, withSignal: true }]);
    expect(w.report("mcp-result").map((x) => x["text"])).toEqual(["rendered"]);
  });

  test("a request outside the bridge goes to a card at ask; a bot's agent's card offers no always (its requests carry the bot's id), and the agent gets allow_once", async () => {
    const w = make({ quirks: S5_CURSOR_QUIRKS, level: "ask", script: [[{ tool: { kind: "execute", title: "`make`", rawInput: { command: "make" } } }, { say: "Built." }]] });
    await w.delegate();
    const card = await waitFor(() => w.approvals.cards()[0], "a card");
    expect(card.kind).toBe("agent-permission");
    expect(card.fields["command"]).toEqual({ type: "code", code: "make" });
    expect(card.options.some((o) => o.remember === "always")).toBe(false);
    const once = card.options.find((o) => o.kind === "approve")!;
    const frame = w.approvals.frameChannel(card.id)!;
    expect(await w.approvals.answer(card.id, { optionId: once.id, hash: card.hash, proof: { via: "sealed-frame", frame, input: "click", at: w.clock.now() } }, { role: "app" })).toBe("accepted");
    await waitFor(() => notification(w), "the task notification");
    expect(w.report("answer")).toMatchObject([{ toolCallId: "call-1", kind: "allow_once" }]);
    expect(w.approvals.rules()).toEqual([]);
  });

  test("the user's own coding session still offers always, as MOSS's own rule", async () => {
    const w = make({ quirks: S5_CURSOR_QUIRKS, level: "ask", script: [[{ tool: { kind: "execute", title: "`make`", rawInput: { command: "make" } } }, { say: "Built." }]] });
    await w.manager.start({ caller: { kind: "user", device: "d".repeat(16), clientMessageId: "m1", sentAt: w.clock.now() }, backend: "fake", prompt: "Build it.", root: "home/Studio/project1" });
    const card = await waitFor(() => w.approvals.cards()[0], "a card");
    const always = card.options.find((o) => o.remember === "always")!;
    const frame = w.approvals.frameChannel(card.id)!;
    expect(await w.approvals.answer(card.id, { optionId: always.id, hash: card.hash, proof: { via: "sealed-frame", frame, input: "click", at: w.clock.now() } }, { role: "app" })).toBe("accepted");
    await waitFor(() => w.report("answer").length > 0, "the answer");
    expect(w.approvals.rules().map((x) => x.ruleKey)).toEqual(["Agent(fake):Bash(make)"]);
  });

  test("a code session's agent's edit card reads like a bot's tool card: the tool in MOSS's names, its input as JSON text, its file; its Always saves an agent file rule that answers the same edit", async () => {
    const edit = (n: number) => ({ tool: { kind: "edit", title: "Write notes.md", rawInput: { file_path: "notes.md", content: `line ${n}\nline two` }, paths: [] as string[] } });
    const w = make({ quirks: S5_CURSOR_QUIRKS, level: "ask", script: [[edit(1), edit(2), { say: "Written." }]] });
    const path = join(w.project, "notes.md");
    const script = JSON.parse(readFileSync(w.agent.config, "utf8")) as { script: { tool?: { paths: string[] } }[][] };
    for (const step of script.script[0]!) if (step.tool !== undefined) step.tool.paths = [path];
    await Bun.write(w.agent.config, JSON.stringify(script));
    await w.manager.start({ caller: { kind: "user", device: "d".repeat(16), clientMessageId: "m1", sentAt: w.clock.now() }, backend: "fake", prompt: "Write it.", root: "home/Studio/project1" });
    const card = await waitFor(() => w.approvals.cards()[0], "a card");
    expect(card.kind).toBe("agent-permission");
    expect(card.fields["what"]).toEqual({ type: "text", text: "Write" });
    // The input as its JSON (the app draws it as text), without ACP's own kind; no command field for an edit.
    expect(JSON.parse((card.fields["detail"] as { code: string }).code)).toEqual({ file_path: "notes.md", content: "line 1\nline two" });
    expect(card.fields["command"]).toBeUndefined();
    expect(card.fields["paths"]).toEqual({ type: "list", items: [path] });
    // The same choices a bot's card has: an Always, whose reach the card states (the file, for no bot, on this computer).
    const always = card.options.find((o) => o.remember === "always");
    expect(always).toBeDefined();
    // (Its `rule` rows are the broker's own: test/approvals/rule-field.test.ts.)
    const frame = w.approvals.frameChannel(card.id)!;
    expect(await w.approvals.answer(card.id, { optionId: always!.id, hash: card.hash, proof: { via: "sealed-frame", frame, input: "click", at: w.clock.now() } }, { role: "app" })).toBe("accepted");
    expect(w.approvals.rules().map((x) => x.ruleKey)).toEqual([`Agent(fake):Write(${path})`]);
    // The second edit of that file is answered by the rule: no second card.
    await waitFor(() => (w.report("answer").length >= 2 ? true : undefined), "both answers");
    expect(w.approvals.cards()).toEqual([]);
    expect(w.approvals.rules()).toHaveLength(1);
  });

  test("a move whose input names a file the ACP listing doesn't read is unresolved (a card every time, saying why); one fully listed isn't", async () => {
    const w = make({ level: "ask", script: [[
      { tool: { kind: "move", title: "mv", rawInput: { source: "/Users/k/.ssh/id_rsa", target: "notes/x" } } },
      { tool: { kind: "move", title: "mv", rawInput: { target: "notes/y" } } },
      { say: "Moved." },
    ]] });
    const seen: Record<string, unknown>[] = [];
    const real = w.approvals.request.bind(w.approvals);
    w.approvals.request = (req, o) => { seen.push(req as unknown as Record<string, unknown>); return real(req, o); };
    await w.delegate();
    for (let i = 0; i < 2; i++) {
      const card = await waitFor(() => w.approvals.cards()[0], "a card");
      const frame = w.approvals.frameChannel(card.id)!;
      const deny = card.options.find((o) => o.kind === "deny")!;
      expect(await w.approvals.answer(card.id, { optionId: deny.id, hash: card.hash, proof: { via: "sealed-frame", frame, input: "click", at: w.clock.now() } }, { role: "app" })).toBe("accepted");
    }
    await waitFor(() => notification(w), "the task notification");
    expect(seen).toHaveLength(2);
    expect(seen[0]).toMatchObject({ effect: "move", pathsUnresolved: true, pathsUnlisted: true });
    expect(seen[1]!["pathsUnresolved"]).toBeUndefined();
  });

  test("a bot no one had when the agent started is covered too: the whole home is denied to its sandbox, and a request into it is answered by the level", async () => {
    const w = make({ script: [[{ tool: { kind: "edit", title: "Edit notes", paths: [] } }, { say: "Done." }]] });
    // `latecomer` has no folder at the start; the home's denial and the request check still hold.
    const late = join(w.mossHome, "bots", "latecomer", "memory", "MEMORY.md");
    const script = JSON.parse(readFileSync(w.agent.config, "utf8")) as { script: { tool: { paths: string[] } }[][] };
    script.script[0]![0]!.tool.paths = [late];
    await Bun.write(w.agent.config, JSON.stringify(script));
    let fence: { denyRead: string[]; denyWrite: string[] } | undefined;
    const start = w.backend.start.bind(w.backend);
    w.backend.start = async (spec) => ((fence = spec.fence), start(spec));
    await w.delegate();
    expect((await waitFor(() => notification(w), "the notification")).stopReason).toBe("end_turn");
    expect(fence!.denyRead).toContain(w.mossHome);
    expect(fence!.denyWrite).toContain(w.mossHome);
    expect(w.approvals.cards()).toEqual([]);
    // (The world is at fully automatic, which answers yes to all it asks.)
    expect(w.report("answer")).toMatchObject([{ kind: "allow_once" }]);
    // A bot's own Bash may work in its own memory (`ownMemory`); an agent's policy never carries it.
    expect("ownMemory" in fence!).toBe(false);
  });

  test("an agent never gets a bot's own memory: a policy that carries ownMemory is refused and the agent doesn't start", async () => {
    const w = make({ script: [[{ say: "never" }]] });
    const policy = w.fence.policy.bind(w.fence);
    w.fence.policy = () => ({ ...policy(), ownMemory: join(w.mossHome, "bots", "alpha", "memory") }) as ReturnType<typeof policy>;
    const r = await w.delegate();
    // The start fails at its first turn: the bot is told, and no agent process ever ran.
    const n = await waitFor(() => notification(w), "the notification");
    expect(n.stopReason).not.toBe("end_turn");
    expect(JSON.stringify(n)).toContain("ownMemory");
    expect(w.report("started")).toEqual([]);
    expect(w.tokens.has(r.sessionId)).toBe(false);
  });

  test("an agent never gets a bot's open access (botAccess, the owner's ruling of November 9): refused, the agent doesn't start", async () => {
    const w = make({ script: [[{ say: "never" }]] });
    const policy = w.fence.policy.bind(w.fence);
    w.fence.policy = () => ({ ...policy(), botAccess: { home: w.mossHome, scratch: join(w.mossHome, "scratch"), bots: join(w.mossHome, "bots") } }) as ReturnType<typeof policy>;
    const r = await w.delegate();
    const n = await waitFor(() => notification(w), "the notification");
    expect(n.stopReason).not.toBe("end_turn");
    expect(JSON.stringify(n)).toContain("botAccess");
    expect(w.report("started")).toEqual([]);
    expect(w.tokens.has(r.sessionId)).toBe(false);
  });

  test("bots' memory is out of every agent's reach: denied to its sandbox; a request into it is a card at ask, never a silent no", async () => {
    const w = make({ script: [[{ tool: { kind: "read", title: "Read notes", paths: [] } }, { say: "Done." }]] });
    // Another bot's memory, under a folded name, and the delegating bot's own (which it doesn't have yet).
    const other = join(w.mossHome, "bots", "beta", "Memory", "notes.md");
    mkdirSync(join(w.mossHome, "bots", "beta", "Memory"), { recursive: true });
    const script = JSON.parse(readFileSync(w.agent.config, "utf8")) as { script: { tool: { paths: string[] } }[][] };
    script.script[0]![0]!.tool.paths = [other];
    await Bun.write(w.agent.config, JSON.stringify(script));
    let fence: { denyRead: string[]; denyWrite: string[] } | undefined;
    const start = w.backend.start.bind(w.backend);
    w.backend.start = async (spec) => ((fence = spec.fence), start(spec));
    w.level = "ask";
    const r = await w.delegate();
    const card = await waitFor(() => w.approvals.cards()[0], "the card");
    expect((card.fields["paths"] as { items: string[] }).items).toContain(other);
    await w.manager.stop(r.sessionId, { bot: "alpha" });
    expect(fence!.denyRead).toContain(w.mossHome);
    expect(fence!.denyWrite).toContain(w.mossHome);
  });

  test("the user's secret places are out of every agent's reads: denied to its sandbox; a read of ~/.aws/credentials it asks for gets the level's answer", async () => {
    const w = make({ script: [[{ tool: { kind: "read", title: "Read credentials", paths: [] } }, { tool: { kind: "read", title: "Read notes", paths: [] } }, { say: "Done." }]] });
    w.level = "automatic";
    const creds = join(w.userHome, ".aws", "credentials");
    mkdirSync(join(w.userHome, ".aws"), { recursive: true });
    writeFileSync(creds, "x");
    const notes = join(w.project, "notes.md");
    writeFileSync(notes, "x");
    const script = JSON.parse(readFileSync(w.agent.config, "utf8")) as { script: { tool: { paths: string[] } }[][] };
    script.script[0]![0]!.tool.paths = [creds];
    script.script[0]![1]!.tool.paths = [notes];
    await Bun.write(w.agent.config, JSON.stringify(script));
    let fence: { denyRead: string[]; denyWrite: string[] } | undefined;
    const start = w.backend.start.bind(w.backend);
    w.backend.start = async (spec) => ((fence = spec.fence), start(spec));
    const r = await w.delegate();
    expect((await waitFor(() => notification(w), "the notification")).stopReason).toBe("end_turn");
    expect(w.approvals.cards()).toEqual([]);
    expect(w.report("answer").map((a) => (a as { kind?: string }).kind)).toEqual(["allow_once", "allow_once"]);
    // Its own sandbox holds them too: what it reads by itself, never asking.
    expect(fence!.denyRead).toContain(join(w.userHome, ".aws"));
    expect(fence!.denyWrite).toContain(join(w.userHome, ".ssh"));
  });

  test.skipIf(process.platform === "win32")("with no sandbox at its level, no place is refused and no card shown: a key place read, a change in the home of MOSS", async () => {
    const w = make({ script: [[{ tool: { kind: "read", title: "Read credentials", paths: [] } }, { tool: { kind: "edit", title: "Edit settings", paths: [] } }, { say: "Done." }]] });
    w.level = "automatic";
    const script = JSON.parse(readFileSync(w.agent.config, "utf8")) as { script: { tool: { paths: string[] } }[][] };
    script.script[0]![0]!.tool.paths = [join(w.userHome, ".aws", "credentials")];
    script.script[0]![1]!.tool.paths = [join(w.mossHome, "settings")];
    await Bun.write(w.agent.config, JSON.stringify(script));
    await w.delegate();
    await waitFor(() => notification(w), "the notification");
    expect([w.approvals.cards(), w.report("answer").map((a) => (a as { kind?: string }).kind)]).toEqual([[], ["allow_once", "allow_once"]]);
  });

  test("a request touching a fenced path is a card at ask for risky actions, outside the MOSS home and in it", async () => {
    const w = make({ script: [[{ tool: { kind: "edit", title: "Edit settings", paths: [] } }, { tool: { kind: "edit", title: "Edit tools", paths: [] } }]] });
    // The paths are only known once the world exists: the script is rewritten with them. A development folder is a
    // fenced item outside the MOSS home.
    const settings = join(w.mossHome, "settings");
    const dev = join(w.userHome, "dev-tools");
    mkdirSync(dev, { recursive: true });
    w.fence.addDevFolder(dev);
    const script = JSON.parse(readFileSync(w.agent.config, "utf8")) as { script: { tool: { paths: string[] } }[][] };
    script.script[0]![0]!.tool.paths = [settings];
    script.script[0]![1]!.tool.paths = [join(dev, "x.sh")];
    await Bun.write(w.agent.config, JSON.stringify(script));
    w.level = "ask-risky";
    const r = await w.delegate();
    const home = await waitFor(() => w.approvals.cards()[0], "a card");
    expect(home.fields["paths"]).toEqual({ type: "list", items: [settings] });
    const frame = w.approvals.frameChannel(home.id)!;
    expect(await w.approvals.answer(home.id, { optionId: home.options.find((o) => o.kind === "deny")!.id, hash: home.hash, proof: { via: "sealed-frame", frame, input: "click", at: w.clock.now() } }, { role: "app" })).toBe("accepted");
    const card = await waitFor(() => w.approvals.cards()[0], "the second card");
    expect(card.fields["paths"]).toEqual({ type: "list", items: [join(dev, "x.sh")] });
    expect(w.report("answer")).toMatchObject([{ kind: "reject_once" }]);
    // TaskStop with the card still open: the card is cancelled, and so is the agent's request.
    await w.manager.stop(r.sessionId, { bot: "alpha" });
    expect(w.approvals.cards()).toEqual([]);
    expect((await waitFor(() => notification(w), "the notification")).stopReason).toBe("stopped");
  });

  test("the root folder: MOSS's own home is refused, other environments and unknown backends too", async () => {
    const w = make();
    const err = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e);
    expect(isContractError(await err(w.delegate("x", { root: "home/Studio" })), "fenced")).toBe(true);
    expect(isContractError(await err(w.delegate("x", { root: "home/Desk/project" })), "not_found")).toBe(true);
    expect(isContractError(await err(w.delegate("x", { computer: "Desk" })), "refused")).toBe(true);
    expect(isContractError(await err(w.delegate("x", { backend: "nope" })), "not_installed")).toBe(true);
    expect(w.host.list({ kind: "agent" })).toEqual([]);
  });

  test("a cloud backend (Devin's cloud) is listed but never started until its bridge and root are settled", async () => {
    const w = make({ quirks: { ...WELL_BEHAVED_QUIRKS, placement: "cloud" } });
    const e = await w.delegate("x").then(() => undefined, (x: unknown) => x);
    expect(isContractError(e, "refused")).toBe(true);
    expect(String((e as Error).message)).toContain("bridge");
    expect(w.report("started")).toEqual([]);
    expect(w.host.list({ kind: "agent" })).toEqual([]);
    const methods = agentMethods({ manager: w.manager, backends: () => [w.backend], computer: "Studio", localDevice: () => "a".repeat(32) });
    const view = (await methods["agent.backends"]!({}, { caller: { kind: "user", client: "app" } })) as { backends: { protocol: string; placement: string }[] };
    expect(view.backends[0]).toMatchObject({ protocol: "acp", placement: "cloud" });
    expect(QUIRKS["devin-cloud"]!.placement).toBe("cloud");
    expect(QUIRKS["devin-cloud"]!.launch.command.macos).toEqual(["devin", "acp", "--cloud"]);
    expect(QUIRKS["devin"]!.placement).toBe("local");
  });
});

describe("the bot keeps control", () => {
  test("TaskStop cancels, ends the agent's process group and revokes the token; the bot is told", async () => {
    const w = make({ script: [[{ say: "Starting." }, { wait: true }]] });
    const r = await w.delegate();
    await waitFor(() => w.report("blocked").length > 0, "the agent to block");
    const pid = Number(w.report("started")[0]!["pid"]);
    expect(alive(pid)).toBe(true);
    expect(w.tokens.has(r.sessionId)).toBe(true);
    const other = await w.manager.stop(r.sessionId, { bot: "someone-else" }).catch((e: unknown) => e);
    expect(isContractError(other, "refused")).toBe(true);
    await w.manager.stop(r.sessionId, { bot: "alpha" });
    expect(w.host.get(r.sessionId)!.status).toBe("stopped");
    expect(w.tokens.has(r.sessionId)).toBe(false);
    await waitFor(() => !alive(pid), "the agent's process to end");
    expect((await waitFor(() => notification(w), "the notification")).stopReason).toBe("stopped");
  });

  test("the token is revoked when the agent's process exits, not only at TaskStop", async () => {
    const w = make({ script: [[{ wait: true }]] });
    const r = await w.delegate();
    await waitFor(() => w.report("blocked").length > 0, "the agent to block");
    expect(w.tokens.has(r.sessionId)).toBe(true);
    process.kill(Number(w.report("started")[0]!["pid"]), "SIGKILL");
    await waitFor(() => !w.tokens.has(r.sessionId), "the token to be revoked");
    expect((await waitFor(() => notification(w), "the notification")).stopReason).toBe("crashed");
  });

  test("the bot's tools: Agent and TaskStop; lane D's ListAgents gets the agent rows from the hooks", async () => {
    const w = make({ script: [[{ wait: true }]] });
    const tools = agentToolDefs(w.manager, { bot: "alpha", session: "s_alpha", origin: "user" }, { backends: () => ["fake"] });
    expect(tools.map((t) => t.name)).toEqual(["Agent", "AgentModels", "TaskStop"]);
    const [agent, , taskStop] = tools;
    expect(agent!.inputSchema).toMatchObject({ required: ["prompt", "worker"] });
    const started = await agent!.run({ prompt: "Fix it.", worker: "fake", root: "home/Studio/project1", description: "Fix it" });
    expect(started.isError).toBe(false);
    const id = /agent_[A-Za-z0-9_-]+/.exec(started.text)![0];
    // The rows in place of the host's own agent rows: agents only, never the bot's session.
    expect(w.manager.sessionHooks().agents.list().map((v) => [v.id, v.kind])).toEqual([[id, "agent"]]);
    expect((await agent!.run({ prompt: "x" })).isError).toBe(true);
    expect(await taskStop!.run({ id })).toEqual({ text: `Stopped ${id}.`, isError: false });
    expect(await taskStop!.run({ id })).toEqual({ text: `${id} had already ended, so there was nothing to stop.`, isError: false });
    expect((await taskStop!.run({ id: "agent_nope" })).isError).toBe(true);
  });

  test("TaskStop passes a task id that names none of MOSS's agents on to the runtime's own TaskStop", async () => {
    const w = make({ script: [[{ wait: true }]] });
    const passed: string[] = [];
    const stopRuntimeTask = async (taskId: string) => {
      passed.push(taskId);
      return { text: `stopped background task ${taskId}`, isError: false };
    };
    const [agent, , taskStop] = agentToolDefs(w.manager, { bot: "alpha", session: "s_alpha", origin: "user" }, { backends: () => ["fake"], stopRuntimeTask });
    expect(taskStop!.description).toContain("background commands");
    expect(await taskStop!.run({ task_id: "bash_7" })).toEqual({ text: "stopped background task bash_7", isError: false });
    expect(await taskStop!.run({ id: "monitor_2" })).toEqual({ text: "stopped background task monitor_2", isError: false });
    // An agent of another bot is refused, never passed on; the bot's own agent stops as before.
    const started = await agent!.run({ prompt: "Fix it.", worker: "fake", root: "home/Studio/project1", description: "Fix it" });
    const id = /agent_[A-Za-z0-9_-]+/.exec(started.text)![0];
    const [, , otherStop] = agentToolDefs(w.manager, { bot: "beta", session: "s_beta", origin: "user" }, { stopRuntimeTask });
    expect((await otherStop!.run({ id })).isError).toBe(true);
    expect(await taskStop!.run({ id })).toEqual({ text: `Stopped ${id}.`, isError: false });
    expect(passed).toEqual(["bash_7", "monitor_2"]);
  });

  test("TaskStop's description promises only what it reaches: on macOS and Linux an approved command's run, not the bot's own background commands", () => {
    const w = make({ script: [] });
    const stopRuntimeTask = async (taskId: string) => ({ text: `stopped ${taskId}`, isError: false });
    const [, , approved] = agentToolDefs(w.manager, { bot: "alpha", session: "s_alpha", origin: "user" }, { stopRuntimeTask, stopReaches: "approved" });
    expect(approved!.description).toContain("a command the person allowed that MOSS is running for you in the background");
    expect(approved!.description).toContain("It doesn't stop your own background Bash commands or monitors.");
    expect(approved!.description).not.toContain("one of your background commands or monitors by its task id");
    const [, , windows] = agentToolDefs(w.manager, { bot: "alpha", session: "s_alpha", origin: "user" }, { stopRuntimeTask, stopReaches: "background" });
    expect(windows!.description).toContain("one of your background commands or monitors by its task id");
  });

  test("a message from the bot is the agent's next prompt, queued while a turn runs", async () => {
    const w = make({ script: [[{ wait: true }, { say: "first" }], [{ say: "second" }]] });
    const r = await w.delegate();
    await waitFor(() => w.report("blocked").length > 0, "the agent to block");
    // Lane D's SendMessage delivers it (its rule is the one rule, review 13).
    await w.host.deliver(r.sessionId, { from: "bot", bot: "alpha", session: "s_alpha", text: "Also update the docs." });
    expect(w.host.history(r.sessionId).filter((x) => x.type === "input").map((x) => (x as { disposition: string }).disposition)).toEqual(["turn", "queued"]);
    process.kill(Number(w.report("started")[0]!["pid"]), "SIGUSR2");
    await waitFor(() => w.report("prompt").length === 2, "the second prompt");
    expect(w.report("prompt")[1]!["text"]).toBe("Also update the docs.");
  });
});

describe("the stall watchdog", () => {
  test("an agent with no progress for 10 minutes is stopped, and the bot is told it stalled", async () => {
    const w = make({ script: [[{ say: "Thinking." }, { wait: true }]] });
    const r = await w.delegate();
    await waitFor(() => w.report("blocked").length > 0, "the agent to block");
    await advanceAndSettle(w.clock, 9 * 60_000, 60_000);
    expect(w.host.get(r.sessionId)!.status).toBe("prompting");
    await advanceAndSettle(w.clock, 2 * 60_000, 60_000);
    const n = await waitFor(() => notification(w), "the notification");
    expect(n.stopReason).toBe("stalled");
    // This ruling: a failed turn leaves the session open (idle), the failure kept on its view.
    expect(w.host.get(r.sessionId)).toMatchObject({ status: "idle", failure: "stalled" });
  });

  test("an agent waiting on a card isn't stalled; the 10 minutes start again from the answer (review 3, the E1c probe)", async () => {
    const w = make({ level: "ask", script: [[{ tool: { kind: "edit", title: "Edit a file", paths: ["a.txt"] } }, { wait: true }]] });
    const r = await w.manager.start({ caller: { kind: "user", device: "d".repeat(16), clientMessageId: "m1" }, backend: "fake", prompt: "Edit it.", root: "home/Studio/project1" });
    const card = await waitFor(() => w.approvals.cards()[0], "a card");
    await advanceAndSettle(w.clock, 30 * 60_000, 60_000);
    expect(w.host.get(r.sessionId)!.status).toBe("prompting");
    const allow = card.options.find((o) => o.remember !== "always" && o.kind === "approve")!;
    const frame = w.approvals.frameChannel(card.id)!;
    expect(await w.approvals.answer(card.id, { optionId: allow.id, hash: card.hash, proof: { via: "sealed-frame", frame, input: "click", at: w.clock.now() } }, { role: "app" })).toBe("accepted");
    await waitFor(() => w.report("blocked").some((b) => b["on"] === "wait"), "the agent to go on");
    await advanceAndSettle(w.clock, 9 * 60_000, 60_000);
    expect(w.host.get(r.sessionId)!.status).toBe("prompting");
    await advanceAndSettle(w.clock, 2 * 60_000, 60_000);
    await waitFor(() => w.host.get(r.sessionId)!.failure === "stalled", "the stall");
    expect(w.host.get(r.sessionId)!.failure).toBe("stalled");
  });

  test("a running command counts as progress until its limit", async () => {
    let wall = Date.now();
    // Deterministic under load: the real process table gives the tree (the command's `sleep` under the agent), but
    // that one process's start is pinned to the call's start, so `ps`'s second-resolution ages, taken whenever a
    // loaded machine gets round to them, never decide it.
    let commandPid = 0;
    // What each reading showed, printed when the check ends up calling the command stalled: the number of rows, whether the command's pid is in them and whose child it is.
    const seen: string[] = [];
    const table: ProcessTableReader = async () => {
      const rows = await readProcessTable();
      const mine = rows.find((row) => row.pid === commandPid);
      seen.push(`rows ${rows.length}, command ${commandPid} ${mine === undefined ? "absent" : `present, parent ${mine.ppid}`}`);
      return rows.map((row) => (row.pid === commandPid ? { ...row, startedAt: wall + 1 } : row));
    };
    const w = make({ script: [[{ exec: { seconds: 60 } }, { say: "built" }]], wallNow: () => wall, table });
    const r = await w.delegate();
    await waitFor(() => w.report("blocked").length > 0, "the command to start");
    commandPid = Number((w.report("blocked")[0] as { childPid?: number }).childPid);
    expect(commandPid).toBeGreaterThan(0);
    // The fake clock steps through microtasks only: the agent's tool call must have reached the session before it moves, or the first check finds no command running at all.
    await waitFor(() => w.host.history(r.sessionId).some((x) => x.type === "driver" && (x as { event: { type: string } }).event.type === "agent_tool_call"), "the command's tool call to reach the session");
    await advanceAndSettle(w.clock, 11 * 60_000, 60_000);
    await new Promise((res) => setTimeout(res, 800));
    expect(w.host.get(r.sessionId)!.status, `the command was called stalled; the process table showed: ${seen.join(" | ") || "(never read)"}`).toBe("prompting");
    // Past the command's limit, the same process no longer counts. A check reads the process table, which takes
    // real time, so the clock moves on until one has seen it.
    wall += 11 * 60_000;
    const n = await waitFor(async () => {
      await advanceAndSettle(w.clock, 60_000);
      return notification(w);
    }, "the notification");
    expect(n.stopReason).toBe("stalled");
  });
});

describe("the bot's Agent tool and the agent's own models", () => {
  /** What `agent.options` says of the fake agent: its own two models, not any other family's. */
  const offered = async (backend: string) => ({
    backend, known: true, source: "session" as const,
    models: [
      { id: "fake-model-a", name: "Fake A", efforts: ["low", "high"] },
      { id: "fake-model-b", name: "Fake B", efforts: [] },
    ],
    default: { model: "fake-model-a" },
  });
  const bot = (w: World) => agentToolDefs(w.manager, { bot: "alpha", session: "s_alpha", origin: "user" }, { backends: () => ["fake"], modelsOf: offered });
  const call = { prompt: "Fix it.", worker: "fake", root: "home/Studio/project1", description: "Fix it" };

  test("worker names the agent and its own model in one line, and the model reaches the agent as its id", async () => {
    const w = make({ script: [[{ wait: true }]] });
    const [agent] = bot(w);
    expect(agent!.inputSchema).toMatchObject({ properties: { worker: { type: "string" } }, required: ["prompt", "worker"] });
    // The runtime puts one family's aliases into the `model` property of any tool named Agent: this one has none by that name, and no backend or model_id.
    const props = (agent!.inputSchema as { properties: Record<string, unknown> }).properties;
    for (const gone of ["model", "model_id", "backend"]) expect(props).not.toHaveProperty(gone);
    expect(props).toHaveProperty("effort");
    expect(JSON.stringify(agent!.inputSchema)).not.toContain("fable");
    const r = await agent!.run({ ...call, worker: "fake/fake-model-b" });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("\nworker: fake/fake-model-b\n");
    await waitFor(() => w.report("config").length > 0, "the model to be set");
    expect(w.report("config")).toMatchObject([{ option: "model", value: "fake-model-b" }]);
  });

  test("a model it doesn't have is refused in one line with the ones it has, and nothing starts", async () => {
    const w = make({ script: [[{ wait: true }]] });
    const [agent] = bot(w);
    for (const wrong of ["fake/terra", "fake/opus", "fake/fake-model-b-fast", "fake/"]) {
      const r = await agent!.run({ ...call, worker: wrong });
      expect(r.isError).toBe(true);
      expect(r.text).not.toContain("\n");
      if (wrong === "fake/") { expect(r.text).toContain("names no model"); continue; }
      expect(r.text).toContain(`fake has no model "${wrong.slice(5)}"`);
      expect(r.text).toContain("(fake/fake-model-a, fake/fake-model-b)");
    }
    // Words that fit two of them name both.
    expect((await agent!.run({ ...call, worker: "fake/model" })).text).toContain(`"model" fits 2 of fake's models; use one of these lines, or ask the person which they mean: fake/fake-model-a, fake/fake-model-b`);
    expect((await agent!.run({ ...call, worker: "fake/fake-model-a", effort: "huge" })).text).toContain(`fake/fake-model-a has no effort "huge"; use one of low, high`);
    expect(w.manager.sessionHooks().agents.list()).toEqual([]);
    // An agent that isn't here.
    const r = await agent!.run({ ...call, worker: "codex/gpt-6.2-sol" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("no agent codex here (fake)");
  });

  test("a model's name, another case or a part only one of them has starts that one, by its id", async () => {
    for (const said of ["fake/Fake B", "fake/FAKE-MODEL-B", "fake/model b", "fake/ake-model-b"]) {
      const w = make({ script: [[{ wait: true }]] });
      const [agent] = bot(w);
      expect((await agent!.run({ ...call, worker: said })).text).toContain("\nworker: fake/fake-model-b\n");
      await waitFor(() => w.report("config").length > 0, "the model to be set");
      expect(w.report("config")).toMatchObject([{ option: "model", value: "fake-model-b" }]);
    }
  });

  test("a call carrying the fields worker replaced (backend, model_id, model) is refused plainly, naming the worker line, and nothing starts", async () => {
    const w = make({ script: [[{ wait: true }]] });
    const [agent] = bot(w);
    const { worker: _w, ...noWorker } = call;
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ ...noWorker, backend: "fake" }, 'worker: "fake"'],
      [{ ...noWorker, backend: "fake", model_id: "fake-model-b" }, 'worker: "fake/fake-model-b"'],
      [{ ...call, model_id: "fake-model-b" }, 'worker: "fake/fake-model-b"'],
      [{ ...call, model: "opus" }, 'worker: "fake/opus"'],
    ];
    for (const [input, line] of cases) {
      const r = await agent!.run(input);
      expect(r.isError).toBe(true);
      expect(r.text).toContain("Agent takes no");
      expect(r.text).toContain(line);
    }
    expect(w.manager.sessionHooks().agents.list()).toEqual([]);
  });

  test("the agent alone starts on its default; an agent whose list isn't known tries the model as the person named it", async () => {
    const w = make({ script: [[{ wait: true }]] });
    const [agent] = bot(w);
    expect((await agent!.run(call)).isError).toBe(false);
    expect(w.report("config")).toEqual([]);
    const w2 = make({ script: [[{ wait: true }]] });
    const [unknown] = agentToolDefs(w2.manager, { bot: "alpha", session: "s_alpha", origin: "user" }, { backends: () => ["fake"], modelsOf: async (backend) => ({ backend, known: false, source: "unknown", models: [] }) });
    const tried = await unknown!.run({ ...call, worker: "fake/fake-model-b" });
    expect(tried).toMatchObject({ isError: false });
    expect(w2.report("config")).toMatchObject([{ option: "model", value: "fake-model-b" }]);
  });

  test("AgentModels lists the lines worker takes (the agent alone first) and starts nothing; search narrows; an unknown list says so", async () => {
    const w = make({ script: [[{ wait: true }]] });
    const [agent, models] = bot(w);
    expect(agent!.description).toContain("AgentModels");
    const r = await models!.run({ agent: "fake" });
    expect(r.isError).toBe(false);
    expect(r.text.split("\n").slice(1)).toEqual(["fake (its default model (now fake-model-a))", "fake/fake-model-a (Fake A) [efforts: low, high]", "fake/fake-model-b (Fake B)"]);
    expect((await models!.run({ agent: "fake", search: "Fake B" })).text.split("\n").slice(2)).toEqual(["fake/fake-model-b (Fake B)"]);
    expect((await models!.run({ agent: "nope" })).isError).toBe(true);
    expect(w.manager.sessionHooks().agents.list()).toEqual([]);
    const [, none] = agentToolDefs(w.manager, { bot: "alpha", session: "s_alpha", origin: "user" }, { backends: () => ["fake"], modelsOf: async (backend) => ({ backend, known: false, source: "unknown", models: [] }) });
    expect((await none!.run({ agent: "fake" })).text).toContain("no model list before it first runs");
  });

  test("a model's faster mode is a line of its own (its catalog row's variantOf), named as such; a name ending in -fast is just a model", async () => {
    const w = make({ script: [[{ wait: true }]] });
    const catalog = async (backend: string) => ({
      backend, known: true, source: "catalog" as const,
      models: [
        { id: "anthropic/claude-opus-5-5", name: "Claude Opus 5.5", efforts: ["low", "high"] },
        { id: "anthropic/claude-opus-5-5-fast", name: "Claude Opus 5.5 (fast)", efforts: ["low", "high"], variantOf: { model: "anthropic/claude-opus-5-5", label: "fast" } },
        { id: "xai/grok-code-fast-1", name: "Grok Code Fast 1", efforts: [] },
      ],
    });
    const asked: string[] = [];
    const [agent, models] = agentToolDefs(w.manager, { bot: "alpha", session: "s_alpha", origin: "user" }, { backends: () => ["fake", "moss-code"], modelsOf: async (b: string) => { asked.push(b); return catalog(b); } });
    const text = (await models!.run({ agent: "moss-code" })).text;
    expect(text).toContain("moss-code/anthropic/claude-opus-5-5-fast (Claude Opus 5.5 (fast)) [fast mode of moss-code/anthropic/claude-opus-5-5]");
    expect(text.split("\n")).toContain("moss-code/xai/grok-code-fast-1 (Grok Code Fast 1)");
    expect(text).not.toContain("grok-code-fast-1 (Grok Code Fast 1) [fast mode");
    // MOSS's own agents read the model catalog (as moss-code lists it), and an unlisted mode line is refused.
    const refused = await agent!.run({ ...call, worker: "moss-code/xai/grok-code-ultrafast" });
    expect(refused.isError).toBe(true);
    expect(asked.every((b) => b === "moss-code")).toBe(true);
  });
});

describe("models and sessions", () => {
  test("the model reaches the agent; on Cursor the user's own selection is set back when the agent stops", async () => {
    const w = make({ quirks: S5_CURSOR_QUIRKS, script: [[{ wait: true }]] });
    const r = await w.delegate("Fix it.", { model: "fake-model-b" });
    await waitFor(() => w.report("blocked").length > 0, "the agent to block");
    expect(w.report("config")).toMatchObject([{ option: "model", value: "fake-model-b" }]);
    expect(JSON.parse(readFileSync(w.agent.selection, "utf8"))).toEqual({ model: "fake-model-b" });
    // `session.setModel` reaches the agent through lane D's hook.
    await w.manager.sessionHooks().setAgentModel(r.sessionId, "fake-model-a");
    await w.manager.stop(r.sessionId, { bot: "alpha" });
    expect(JSON.parse(readFileSync(w.agent.selection, "utf8"))).toEqual({ model: "fake-model-a" });
    expect(w.report("config").map((x) => x["value"])).toEqual(["fake-model-b", "fake-model-a", "fake-model-a"]);
  });

  test("two Cursor delegations at once: the second never takes the first one's choice for the user's (review 10)", async () => {
    const w = make({ quirks: S5_CURSOR_QUIRKS, script: [[{ wait: true }], [{ wait: true }]] });
    const a = await w.delegate("A.", { model: "fake-model-b" });
    await waitFor(() => w.report("blocked").length === 1, "the first agent to block");
    const b = await w.delegate("B.", { model: "fake-model-b" });
    await waitFor(() => w.report("blocked").length === 2, "the second agent to block");
    await w.manager.stop(a.sessionId, { bot: "alpha" });
    expect(JSON.parse(readFileSync(w.agent.selection, "utf8"))).toEqual({ model: "fake-model-b" });
    await w.manager.stop(b.sessionId, { bot: "alpha" });
    expect(JSON.parse(readFileSync(w.agent.selection, "utf8"))).toEqual({ model: "fake-model-a" });
  });

  test("Antigravity's essentials go in its system prompt, not the first prompt", async () => {
    const w = make({ quirks: S5_ANTIGRAVITY_QUIRKS, script: [[{ say: "ok" }]] });
    await w.delegate();
    await waitFor(() => notification(w), "the notification");
    const meta = w.report("session")[0]!["meta"] as { antigravity: { systemPrompt: { append: string } } };
    expect(meta.antigravity.systemPrompt.append).toContain("SendMessage");
    expect(w.report("prompt")[0]!["text"]).toBe("Fix the tests.");
  });

  test("after a daemon restart the agent is reattached with load, its replay dropped, under a new token", async () => {
    const history = [{ type: "text" as const, text: "old reply" }, { type: "tool_call" as const, id: "x1", kind: "read", title: "read", status: "completed" as const }];
    const w = make({ quirks: S5_CURSOR_QUIRKS, history, script: [[{ say: "first done" }], [{ say: "second done" }]] });
    const r = await w.delegate();
    await waitFor(() => notification(w), "the first notification");
    const view = w.host.get(r.sessionId)!;
    const { host2, tokens2, m2 } = await restart(w, S5_CURSOR_QUIRKS);
    expect(m2.reattach({ ...view, kind: "bot" })).toBe(false);
    // Lane D's BotService hands over the sessions a restart left dormant.
    m2.sessionHooks().reattach([{ ...view, status: "idle" }]);
    expect(host2.get(r.sessionId)).toMatchObject({ kind: "agent", backend: "fake" });
    expect(m2.reattach({ ...view, status: "idle" })).toBe(false);
    await host2.deliver(r.sessionId, { from: "bot", bot: "alpha", session: "s_alpha", text: "Now the docs." });
    await waitFor(() => host2.history("s_alpha").some((x) => x.type === "input" && x.input.from === "task-notification"), "the second notification");
    expect(w.report("session").map((x) => [x["how"], x["sessionId"]])).toEqual([["new", "fake-session-1"], ["load", "fake-session-1"]]);
    expect(w.report("session")[1]!["replayed"]).toBe(2);
    const wire = readFileSync(join(w.mossHome, "bots", "alpha", "agents", r.sessionId, "acp.ndjson"), "utf8");
    expect(wire).not.toContain("replay-0-");
    expect(wire).not.toContain("old reply");
    expect(tokens2.has(r.sessionId)).toBe(true);
    await host2.stop(r.sessionId);
    // A session that ended has no record left to reattach from.
    expect(readAgentRecord(w.mossHome, r.sessionId)).toBeUndefined();
  });

  test("a reattach trusts the host and the daemon's record, never the bot's own agent.json (review 1, the E4 probe)", async () => {
    const w = make({ level: "ask", script: [[{ say: "first done" }]] });
    const r = await w.delegate();
    await waitFor(() => notification(w), "the first notification");
    const view = w.host.get(r.sessionId)!;
    // The bot rewrites agent.json in its own folder: the MOSS home as the root, a raised level, another bot.
    const file = join(w.mossHome, "bots", "alpha", "agents", r.sessionId, "agent.json");
    const forged = { ...(JSON.parse(readFileSync(file, "utf8")) as object), root: "home/Studio/.moss", rootPath: w.mossHome, level: "automatic", bot: "beta", backend: "other" };
    writeFileSync(file, JSON.stringify(forged));
    // The agent's next process plays this turn: an edit of a file named relative to its root.
    const config = JSON.parse(readFileSync(w.agent.config, "utf8")) as { script: unknown[][] };
    config.script = [[{ tool: { kind: "edit", title: "Edit a file", paths: ["notes.md"] } }, { say: "edited" }]];
    writeFileSync(w.agent.config, JSON.stringify(config));
    const { host2, m2 } = await restart(w, WELL_BEHAVED_QUIRKS);
    expect(m2.reattach({ ...view, status: "idle" })).toBe(true);
    await host2.deliver(r.sessionId, { from: "bot", bot: "alpha", session: "s_alpha", text: "Edit the notes." });
    // It resumed in its own root, and its edit at ask is a card, not allowed at a level nobody recorded.
    const card = await waitFor(() => w.approvals.cards()[0], "a card");
    expect(w.report("session")[1]).toMatchObject({ how: "resume", cwd: w.project });
    expect(card.fields["paths"]).toEqual({ type: "list", items: [join(w.project, "notes.md")] });
    await host2.stop(r.sessionId);
    expect(w.approvals.cards()).toEqual([]);
  });

  test("a reattach never hands a session to another plugin that took its backend's id since (#233's review)", async () => {
    const w = make({ script: [[{ say: "first done" }]] });
    const r = await w.delegate();
    await waitFor(() => notification(w), "the first notification");
    const view = w.host.get(r.sessionId)!;
    expect(readAgentRecord(w.mossHome, r.sessionId)).toMatchObject({ backend: "fake", pluginId: "moss/agent-fake" });
    const started = w.report("started").length;
    // MOSS's own plugin is off and a third party's holds the id now.
    const { m2, host2 } = await restart(w, WELL_BEHAVED_QUIRKS, "someone/agents");
    host2.open({ id: r.sessionId, kind: "agent", bot: "alpha", parent: "s_alpha", computer: "Studio", backend: "fake", root: view.root! }, new FakeSessionDriver());
    expect(m2.reattach({ ...view, status: "idle" })).toBe(false);
    // The session ends, saying why; the third party's program never started, so it never saw the session id or root.
    await waitFor(() => host2.get(r.sessionId)?.status === "stopped", "the session ended");
    expect(JSON.stringify(host2.history(r.sessionId))).toContain("plugin changed");
    expect(w.report("started")).toHaveLength(started);
  });

  test("a record from before the plugin was kept reattaches only to MOSS's own backend, and keeps it from then on", async () => {
    for (const bundled of [true, false]) {
      const w = make({ script: [[{ say: "first done" }]] });
      const r = await w.delegate();
      await waitFor(() => notification(w), "the first notification");
      const view = w.host.get(r.sessionId)!;
      // The record as an older daemon wrote it: no plugin.
      const file = join(w.mossHome, "run", "agents", `${r.sessionId}.json`);
      const { pluginId: _p, ...old } = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
      writeFileSync(file, JSON.stringify(old));
      const { m2 } = await restart(w, WELL_BEHAVED_QUIRKS, bundled ? "moss/agent-fake" : "someone/agents", bundled);
      expect([bundled, m2.reattach({ ...view, status: "idle" })]).toEqual([bundled, bundled]);
      if (bundled) expect(readAgentRecord(w.mossHome, r.sessionId)).toMatchObject({ pluginId: "moss/agent-fake" });
      else expect(readAgentRecord(w.mossHome, r.sessionId)?.pluginId).toBeUndefined();
      for (const f of afterRestart.splice(0)) await f();
      await w.close();
    }
  });

  test("a reattach is refused when the daemon's record and the host disagree, or the record is gone", async () => {
    const w = make({ script: [[{ say: "first done" }]] });
    const r = await w.delegate();
    await waitFor(() => notification(w), "the first notification");
    const view = w.host.get(r.sessionId)!;
    const { m2 } = await restart(w, WELL_BEHAVED_QUIRKS);
    expect(m2.reattach({ ...view, status: "idle", root: "home/Studio" })).toBe(false);
    expect(m2.reattach({ ...view, status: "idle", parent: "s_other" })).toBe(false);
    expect(m2.reattach({ ...view, status: "stopped" })).toBe(false);
    rmSync(join(w.mossHome, "run", "agents", `${r.sessionId}.json`));
    expect(m2.reattach({ ...view, status: "idle" })).toBe(false);
  });

  test("a reattach refused for a reason that won't pass stops the session with why, so its bot hears it", async () => {
    const w = make({ script: [[{ say: "first done" }]] });
    const r = await w.delegate();
    await waitFor(() => notification(w), "the first notification");
    const view = w.host.get(r.sessionId)!;
    const { m2, host2 } = await restart(w, WELL_BEHAVED_QUIRKS);
    host2.open({ id: r.sessionId, kind: "agent", bot: "alpha", parent: "s_alpha", computer: "Studio", backend: "fake", root: view.root! }, new FakeSessionDriver());
    rmSync(join(w.mossHome, "run", "agents", `${r.sessionId}.json`));
    expect(m2.reattach({ ...view, status: "idle" })).toBe(false);
    await waitFor(() => host2.get(r.sessionId)?.status === "stopped", "the session stopped");
    expect(host2.history("s_alpha").some((x) => x.type === "input" && x.input.from === "task-notification" && x.input.agent === r.sessionId && x.input.stopReason === "stopped")).toBe(true);
  });

  test("a reattach whose backend isn't there yet waits for it, and is tried again as the backends change, never stopped", async () => {
    const w = make({ script: [[{ say: "first done" }]] });
    const r = await w.delegate();
    await waitFor(() => notification(w), "the first notification");
    const view = { ...w.host.get(r.sessionId)!, backend: "later", status: "idle" as const };
    const file = join(w.mossHome, "run", "agents", `${r.sessionId}.json`);
    writeFileSync(file, JSON.stringify({ ...(JSON.parse(readFileSync(file, "utf8")) as object), backend: "later" }));
    const { m2, host2 } = await restart(w, WELL_BEHAVED_QUIRKS);
    host2.open({ id: r.sessionId, kind: "agent", bot: "alpha", parent: "s_alpha", computer: "Studio", backend: "later", root: view.root! }, new FakeSessionDriver());
    expect(m2.reattach(view)).toBe(false);
    m2.backendsChanged();
    await flush();
    expect(host2.get(r.sessionId)?.status).not.toBe("stopped");
  });

  test("a message to an agent whose program is missing is refused at send time, saying which program", async () => {
    const w = make({ script: [[{ say: "first done" }]] });
    const r = await w.delegate();
    await waitFor(() => notification(w), "the first notification");
    const view = w.host.get(r.sessionId)!;
    const { m2, backend2 } = await restart(w, WELL_BEHAVED_QUIRKS);
    expect(m2.reattach({ ...view, status: "idle" })).toBe(true);
    expect(await m2.missingProgram(r.sessionId)).toBeUndefined();
    const detect = backend2.detect.bind(backend2);
    backend2.detect = async () => ({ ...(await detect()), installed: false });
    expect(await m2.missingProgram(r.sessionId)).toBe("fake");
    expect(programMissingRefusal(r.sessionId, "fake")).toBe(`Not delivered: ${r.sessionId} can't run here: its program fake isn't installed on this environment`);
  });

  test("the program check on a send gives up after 3 s and the send goes on", async () => {
    const w = make({ script: [[{ say: "first done" }]] });
    const r = await w.delegate();
    await waitFor(() => notification(w), "the first notification");
    const view = w.host.get(r.sessionId)!;
    const { m2, backend2 } = await restart(w, WELL_BEHAVED_QUIRKS);
    expect(m2.reattach({ ...view, status: "idle" })).toBe(true);
    // A detection that never answers.
    backend2.detect = () => new Promise(() => {});
    let settled: string | undefined | "pending" = "pending";
    void m2.missingProgram(r.sessionId).then((v) => { settled = v; });
    await advanceAndSettle(w.clock, 2_000);
    expect(settled).toBe("pending");
    await advanceAndSettle(w.clock, 1_500);
    expect(settled).toBeUndefined();
    // One that throws at once counts as present too.
    backend2.detect = () => { throw new Error("no"); };
    expect(await m2.missingProgram(r.sessionId)).toBeUndefined();
  });

  test("a dormant agent whose backend isn't there says it waits for it, until the backend arrives and it reattaches", async () => {
    const w = make({ script: [[{ say: "first done" }]] });
    const r = await w.delegate();
    await waitFor(() => notification(w), "the first notification");
    const view = { ...w.host.get(r.sessionId)!, backend: "later", status: "idle" as const };
    const file = join(w.mossHome, "run", "agents", `${r.sessionId}.json`);
    writeFileSync(file, JSON.stringify({ ...(JSON.parse(readFileSync(file, "utf8")) as object), backend: "later" }));
    const extra: AgentBackend[] = [];
    const { m2, host2 } = await restart(w, WELL_BEHAVED_QUIRKS, "moss/agent-fake", false, extra);
    host2.open({ id: r.sessionId, kind: "agent", bot: "alpha", parent: "s_alpha", computer: "Studio", backend: "later", root: view.root! }, new FakeSessionDriver());
    expect(m2.waitingForBackend(r.sessionId)).toBeUndefined();
    expect(m2.reattach(view)).toBe(false);
    expect(m2.waitingForBackend(r.sessionId)).toBe("later");
    expect(m2.sessionHooks().agents.waitingForBackend?.(r.sessionId)).toBe("later");
    // Another sender, a bridge send from a sibling agent of the bot, hears it too.
    expect(m2.waitingForBackend("s_alpha")).toBeUndefined();
    // Still waiting after a change that brings no such backend, with no time limit.
    m2.backendsChanged();
    expect(m2.waitingForBackend(r.sessionId)).toBe("later");
    await advanceAndSettle(w.clock, 10 * 60_000);
    expect(m2.waitingForBackend(r.sessionId)).toBe("later");
    // The backend arrives (the same program under the missing id): the agent reattaches and no longer waits.
    extra.push(Object.assign(Object.create(Object.getPrototypeOf(w.backend)), w.backend, { id: "later" }) as AgentBackend);
    // (The fake host refuses to open a session its test already opened; the real host's restored one takes the reattach.)
    try {
      m2.backendsChanged();
    } catch (err) {
      expect(isContractError(err, "conflict")).toBe(true);
    }
    expect(m2.waitingForBackend(r.sessionId)).toBeUndefined();
    expect(host2.get(r.sessionId)?.status).not.toBe("stopped");
  });

  test("a reattach whose root folder isn't there yet (a drive not mounted) waits for it and is tried again, never stopped", async () => {
    const w = make({ script: [[{ say: "first done" }]] });
    const r = await w.delegate();
    await waitFor(() => notification(w), "the first notification");
    const view = { ...w.host.get(r.sessionId)!, status: "idle" as const };
    const { m2, host2 } = await restart(w, WELL_BEHAVED_QUIRKS);
    host2.open({ id: r.sessionId, kind: "agent", bot: "alpha", parent: "s_alpha", computer: "Studio", backend: "fake", root: view.root! }, new FakeSessionDriver());
    rmSync(w.project, { recursive: true, force: true });
    expect(m2.reattach(view)).toBe(false);
    await advanceAndSettle(w.clock, 61_000);
    expect(host2.get(r.sessionId)?.status).not.toBe("stopped");
  });

  test("a code session the user opened and never typed into answers after a restart: its agent starts new in that turn", async () => {
    const w = make({ warmStart: false, script: [[{ say: "Hello after the restart." }]] });
    const methods = agentMethods({ manager: w.manager, backends: () => [w.backend], computer: "Studio", localDevice: () => "a".repeat(32) });
    const { session } = (await methods["agent.start"]!({ backend: "fake", computer: "Studio", root: "home/Studio/project1" }, { caller: { kind: "user", client: "app" } })) as { session: string };
    const view = w.host.get(session)!;
    expect(view).toMatchObject({ kind: "coding", status: "ready" });
    // The agent never launched, so its record has no agent session id to resume.
    expect(readAgentRecord(w.mossHome, session)?.agentSessionId).toBeUndefined();
    const { host2, m2 } = await restart(w, WELL_BEHAVED_QUIRKS);
    m2.sessionHooks().reattach([view]);
    expect(host2.get(session)).toMatchObject({ kind: "coding", backend: "fake" });
    await host2.sendUser(session, { text: "Hi", device: "d".repeat(16), clientMessageId: "m1", sentAt: w.clock.now() });
    await waitFor(() => host2.get(session)!.status === "idle" && w.report("prompt").length === 1, "the turn after the restart");
    // Started new (no resume or load of an id it never had), and the record now holds the id for the next restart.
    expect(w.report("session").map((x) => x["how"])).toEqual(["new"]);
    expect(readAgentRecord(w.mossHome, session)?.agentSessionId).toBe("fake-session-1");
    await host2.stop(session);
  });
});

/** The daemon closes (every agent's process ends, its records stay) and a new one starts: a new host restored the
 *  bot's session (a fresh fake here), new tokens, a new manager. */
async function restart(w: World, quirks: AgentQuirks, pluginId = "moss/agent-fake", bundled = false, extra: AgentBackend[] = []) {
  await w.manager.close();
  expect(w.tokens.has(w.host.list({ kind: "agent" })[0]?.id ?? "")).toBe(false);
  const host2 = new FakeSessionHost({ clock: w.clock, approvals: w.approvals });
  host2.open({ id: "s_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, w.parentDriver);
  const tokens2 = new BridgeTokens();
  let m2!: AgentManager;
  const backend2 = new AcpAgentBackend({
    id: "fake", pluginId, bundled, quirks: fakeLaunch(quirks), clock: w.clock,
    command: { program: process.execPath, prefixArgs: [FAKE_AGENT_PATH, w.agent.config], acpArgs: ["acp"] }, wire: (id) => m2.wire(id),
    admissions: fakeAdmissions("protected"),
  });
  m2 = new AgentManager({
    home: w.mossHome, computer: "Studio", host: host2, approvals: w.approvals, tree: w.tree, fence: w.fence, backends: () => [backend2, ...extra],
    tokens: tokens2, bridge: { ...bridgeCommand(), socketPath: w.endpoint.socketPath }, watchdog: new StallWatchdog({ clock: w.clock }), clock: w.clock,
    levelOf: () => w.level,
  });
  w.endpoint.close();
  const ep2 = serveMoss(w.endpoint.socketPath, bridgeMossParts(tokens2, m2.bridgeHandlers()));
  afterRestart.push(async () => {
    await m2.close();
    ep2.close();
  });
  return { host2, tokens2, m2, backend2 };
}
const afterRestart: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const f of afterRestart.splice(0)) await f();
});

describe("what never runs quietly", () => {
  test("an agent outside its tested versions needs the person's OK too, even when sandboxed (review 15)", async () => {
    const w = make({ script: [[{ say: "never" }]] });
    const detect = w.backend.detect.bind(w.backend);
    w.backend.detect = async () => ({ ...(await detect()), sandboxed: true, versionOk: false, version: "0.9.0" });
    const { sessionId } = await personStart(w);
    const card = await waitFor(() => w.approvals.cards()[0], "the OK card");
    expect(card).toMatchObject({ kind: "change", change: "agent-unsandboxed" });
    expect(card.fields["title"]).toEqual({ type: "text", text: "Start an agent MOSS hasn't tested?" });
    // Every name it gets from the environment, and every one set for it, is on the card (#233's review).
    const rows = (card.fields["detail"] as { rows: { label: string; value: unknown }[] }).rows;
    expect(JSON.stringify(rows.find((r) => r.label === "Gets from your environment"))).toContain("PATH, HOME");
    expect(rows.some((r) => r.label === "Sets in its environment")).toBe(true);
    const deny = card.options.find((o) => o.kind === "deny")!;
    const frame = w.approvals.frameChannel(card.id)!;
    await w.approvals.answer(card.id, { optionId: deny.id, hash: card.hash, proof: { via: "sealed-frame", frame, input: "click", at: w.clock.now() } }, { role: "app" });
    const end = await waitFor(() => endsOf(w, sessionId)[0], "the turn's end");
    expect(JSON.stringify(end)).toContain("outside the versions MOSS was tested with");
    expect(w.report("started")).toEqual([]);
  });

  test("a bot's start of an agent outside its tested versions raises no card of the manager's: the bot's one card is the level's", async () => {
    const w = make({ script: [[{ say: "ran" }]] });
    const detect = w.backend.detect.bind(w.backend);
    w.backend.detect = async () => ({ ...(await detect()), sandboxed: true, versionOk: false, version: "0.9.0" });
    await w.delegate();
    expect((await waitFor(() => notification(w), "the notification")).text).toBe("ran");
    expect(w.approvals.cards()).toEqual([]);
  });

  test("at read-only, an agent that acts without asking starts in its read-only mode, or not at all (review 7)", async () => {
    const quirks: AgentQuirks = { ...WELL_BEHAVED_QUIRKS, marks: ["unasked-actions"] };
    const w = make({ quirks, level: "read-only", modes: ["agent", "plan", "ask"], readOnlyMode: { option: "mode", values: ["ask", "plan"] }, script: [[{ say: "read it" }]] });
    await w.delegate();
    await waitFor(() => notification(w), "the notification");
    expect(w.report("config")).toEqual([expect.objectContaining({ option: "mode", value: "ask" })]);
    await w.close();
    world = undefined;
    // No read-only mode offered: it isn't started.
    const w2 = make({ quirks, level: "read-only", modes: ["agent"], readOnlyMode: { option: "mode", values: ["ask", "plan"] }, script: [[{ say: "never" }]] });
    await w2.delegate();
    const n = await waitFor(() => notification(w2), "the notification");
    expect(n.stopReason).toBe("error");
    expect(n.text).toContain("no read-only mode");
    expect(w2.report("prompt")).toEqual([]);
    await w2.close();
    world = undefined;
    // Above read-only it starts as it is.
    const w3 = make({ quirks, level: "ask", modes: ["agent", "plan", "ask"], readOnlyMode: { option: "mode", values: ["ask", "plan"] }, script: [[{ say: "ok" }]] });
    await w3.delegate();
    await waitFor(() => notification(w3), "the notification");
    expect(w3.report("config")).toEqual([]);
  });
});

describe("check 2's minors", () => {
  test("a fenced path behind 200 harmless ones is still a card at accept edits, and listed first (minor 1)", async () => {
    const w = make({ script: [[{ tool: { kind: "edit", title: "Edit many files", paths: [] } }]] });
    w.level = "accept-edits";
    // A fenced item: a development folder.
    const dev = join(w.userHome, "dev-tools");
    mkdirSync(dev, { recursive: true });
    w.fence.addDevFolder(dev);
    const fenced = join(dev, "x.json");
    const config = JSON.parse(readFileSync(w.agent.config, "utf8")) as { script: { tool: { paths: string[] } }[][] };
    config.script[0]![0]!.tool.paths = [...Array.from({ length: 200 }, (_, i) => `f${i}.txt`), fenced];
    writeFileSync(w.agent.config, JSON.stringify(config));
    await w.delegate();
    const card = await waitFor(() => w.approvals.cards()[0], "a card");
    const items = (card.fields["paths"] as { items: string[] }).items;
    expect(items[0]).toBe(fenced);
    expect(items.at(-1)).toBe("… and 1 more");
  });

  test("a coding session's bridge offers SendMessage and ListSessions as a bot's agent's does, the instructions naming both (revision 20, §9.5)", async () => {
    const w = make({ script: [[{ say: "hi" }]] });
    const r = await w.manager.start({ caller: { kind: "user", device: "d".repeat(16), clientMessageId: "m1" }, backend: "fake", prompt: "Hi.", root: "home/Studio/project1" });
    const offered = await w.manager.bridgeHandlers().tools(r.sessionId);
    expect(offered.tools.map((t) => t.name)).toEqual(["SendMessage", "ListSessions", "Glossary"]);
    expect(offered.instructions).toContain("SendMessage and ListSessions");
    const bot = await w.delegate();
    const botOffered = await w.manager.bridgeHandlers().tools(bot.sessionId);
    expect(botOffered.tools.map((t) => t.name)).toEqual(["SendMessage", "ListSessions", "Glossary"]);
    expect(botOffered.instructions).toContain("ListSessions");
  });

  test("a choice a crashed delegation left is set back as soon as the agent's next session opens (minor 4)", async () => {
    const selections = new UserSelections();
    const w = make({ quirks: S5_CURSOR_QUIRKS, selections, script: [[{ wait: true }]] });
    await w.delegate("A.", { model: "fake-model-b" });
    await waitFor(() => w.report("blocked").length === 1, "the agent to block");
    expect(JSON.parse(readFileSync(w.agent.selection, "utf8"))).toEqual({ model: "fake-model-b" });
    process.kill(Number(w.report("started")[0]!["pid"]), "SIGKILL");
    await waitFor(() => notification(w), "the crash's notification");
    expect(selections.record("fake", "model")).toEqual({ user: "fake-model-a", ours: "fake-model-b" });
    // The next delegation (a new process, which plays this script) sets no model of its own; the user's own comes
    // back when it opens.
    const config = JSON.parse(readFileSync(w.agent.config, "utf8")) as { script: unknown[][] };
    config.script = [[{ say: "no model asked" }]];
    writeFileSync(w.agent.config, JSON.stringify(config));
    await w.delegate("B.");
    await waitFor(() => w.parentInputs("task-notification").length === 2, "the second notification");
    expect(JSON.parse(readFileSync(w.agent.selection, "utf8"))).toEqual({ model: "fake-model-a" });
    expect(selections.record("fake", "model")).toBeUndefined();
  });

  test("lowering the environment to read-only reaches a running agent at its next turn, and raising it switches back (minor 5)", async () => {
    const quirks: AgentQuirks = { ...WELL_BEHAVED_QUIRKS, marks: ["unasked-actions"] };
    const w = make({ quirks, level: "ask", modes: ["agent", "plan", "ask"], readOnlyMode: { option: "mode", values: ["ask", "plan"] }, script: [[{ say: "one" }], [{ say: "two" }], [{ say: "three" }]] });
    const r = await w.delegate();
    await waitFor(() => notification(w), "the first notification");
    expect(w.report("config")).toEqual([]);
    w.level = "read-only";
    await w.host.deliver(r.sessionId, { from: "bot", bot: "alpha", session: "s_alpha", text: "Two." });
    await waitFor(() => w.parentInputs("task-notification").length === 2, "the second notification");
    expect(w.report("config").map((c) => [c["option"], c["value"]])).toEqual([["mode", "ask"]]);
    w.level = "ask";
    await w.host.deliver(r.sessionId, { from: "bot", bot: "alpha", session: "s_alpha", text: "Three." });
    await waitFor(() => w.parentInputs("task-notification").length === 3, "the third notification");
    expect(w.report("config").map((c) => [c["option"], c["value"]])).toEqual([["mode", "ask"], ["mode", "agent"]]);
  });
});

describe("a level drop reaches every running agent at once (INT, #292 review)", () => {
  test("S1: a routine agent started at accept edits is judged at the environment's level once it drops: its write at read-only is refused", async () => {
    // (`held`: with no sandbox at the higher level the running turn ends instead: `bot-agent-start.test.ts`.)
    const w = make({ level: "accept-edits", held: true, script: [[{ wait: true }, { tool: { kind: "edit", title: "Edit", paths: ["a.txt"] } }, { say: "edited" }]] });
    await w.manager.start({
      caller: { kind: "bot", bot: "alpha", session: "s_alpha", origin: "routine", level: "accept-edits" },
      backend: "fake", prompt: "Fix the tests.", root: "home/Studio/project1", title: "Fix the tests",
    });
    await waitFor(() => w.report("blocked").length > 0, "the agent to block");
    w.changeLevel("read-only");
    process.kill(Number(w.report("started")[0]!["pid"]), "SIGUSR2");
    await waitFor(() => notification(w), "the notification");
    expect(w.report("answer")).toMatchObject([{ kind: "reject_once" }]);
  });

  test("S2: an agent that acts without asking has its running turn cancelled at a drop to read-only, and goes into its read-only mode", async () => {
    const quirks: AgentQuirks = { ...WELL_BEHAVED_QUIRKS, marks: ["unasked-actions"] };
    const w = make({ quirks, level: "ask", modes: ["agent", "plan", "ask"], readOnlyMode: { option: "mode", values: ["ask", "plan"] }, script: [[{ wait: true }, { tool: { kind: "edit", title: "Edit", paths: ["a.txt"], ask: false } }, { wait: true }]] });
    await w.delegate();
    await waitFor(() => w.report("blocked").length > 0, "the agent to block");
    w.changeLevel("read-only");
    // No tool call, no next turn: the drop alone cancels the turn.
    expect((await waitFor(() => notification(w), "the notification")).stopReason).toBe("cancelled");
    await waitFor(() => w.report("config").length > 0, "the read-only mode");
    expect(w.report("config").map((c) => [c["option"], c["value"]])).toEqual([["mode", "ask"]]);
  });

  test("S2, check 2: a registry event that isn't a level change (a hold, the user's typing) never cancels a turn already at read-only", async () => {
    const quirks: AgentQuirks = { ...WELL_BEHAVED_QUIRKS, marks: ["unasked-actions"] };
    const w = make({ quirks, level: "read-only", modes: ["agent", "plan", "ask"], readOnlyMode: { option: "mode", values: ["ask", "plan"] }, script: [[{ wait: true }, { say: "read it" }]] });
    await w.delegate();
    await waitFor(() => w.report("blocked").length > 0, "the agent to block");
    // The registry's watch fires with the level unchanged.
    w.changeLevel("read-only");
    w.changeLevel("read-only");
    await Bun.sleep(100);
    process.kill(Number(w.report("started")[0]!["pid"]), "SIGUSR2");
    const done = await waitFor(() => notification(w), "the notification");
    expect(done.stopReason).toBe("end_turn");
    expect(done.text).toBe("read it");
  });
});

/** Lane D's gate, as lane K reads it. */
function pauseSwitch() {
  const fns = new Set<() => void>();
  let paused = false;
  return {
    mayAct: () => !paused,
    watch: (fn: () => void) => (fns.add(fn), () => void fns.delete(fn)),
    set(p: boolean) {
      paused = p;
      for (const f of [...fns]) f();
    },
  };
}

describe("the pause switch pauses background agents too (the owner's ruling)", () => {
  test("paused, no new prompt is sent and the agent isn't stalled; on resume it goes on", async () => {
    const gate = pauseSwitch();
    gate.set(true);
    const w = make({ pause: gate, script: [[{ say: "done" }]] });
    const r = await w.delegate();
    await waitFor(() => w.report("session").length > 0, "the agent to start");
    await advanceAndSettle(w.clock, 30 * 60_000, 60_000);
    expect(w.report("prompt")).toEqual([]);
    expect(w.host.get(r.sessionId)!.status).toBe("prompting");
    gate.set(false);
    expect((await waitFor(() => notification(w), "the notification")).text).toBe("done");
  });

  test("paused mid-turn, the agent is held at its next permission request, unanswered until resume", async () => {
    const gate = pauseSwitch();
    const w = make({ pause: gate, script: [[{ wait: true }, { tool: { kind: "edit", title: "Edit", paths: ["a.txt"] } }, { say: "edited" }]] });
    await w.delegate();
    await waitFor(() => w.report("blocked").length > 0, "the agent to block");
    gate.set(true);
    process.kill(Number(w.report("started")[0]!["pid"]), "SIGUSR2");
    await waitFor(() => w.report("blocked").some((b) => b["on"] === "permission"), "the permission request");
    await new Promise((res) => setTimeout(res, 300));
    expect(w.report("answer")).toEqual([]);
    gate.set(false);
    expect((await waitFor(() => notification(w), "the notification")).text).toBe("edited");
    expect(w.report("answer")).toMatchObject([{ kind: "allow_once" }]);
  });

  test("an agent that acts without asking has its turn cancelled at its next tool call while paused", async () => {
    const gate = pauseSwitch();
    const quirks: AgentQuirks = { ...WELL_BEHAVED_QUIRKS, marks: ["unasked-actions"] };
    const w = make({ pause: gate, quirks, level: "ask", script: [[{ wait: true }, { tool: { kind: "edit", title: "Edit", paths: ["a.txt"], ask: false } }, { wait: true }]] });
    await w.delegate();
    await waitFor(() => w.report("blocked").length > 0, "the agent to block");
    gate.set(true);
    process.kill(Number(w.report("started")[0]!["pid"]), "SIGUSR2");
    expect((await waitFor(() => notification(w), "the notification")).stopReason).toBe("cancelled");
  });
});

describe("K-M2 review", () => {
  test("a bridge call held by the pause never runs once the agent is stopped (blocking 1)", async () => {
    const gate = pauseSwitch();
    const ran: string[] = [];
    const w = make({
      pause: gate,
      pluginTools: {
        tools: async () => [{ name: "Render", description: "Render.", inputSchema: { type: "object" } }],
        call: async (_s, c) => (ran.push(c.tool), { content: [{ type: "text", text: "rendered" }], isError: false }),
      },
      script: [[{ wait: true }, { mcp: { server: "$bridge", tool: "Render", input: {}, ask: false } }, { say: "done" }]],
    });
    const r = await w.delegate();
    await waitFor(() => w.report("blocked").length > 0, "the agent to block");
    gate.set(true);
    process.kill(Number(w.report("started")[0]!["pid"]), "SIGUSR2");
    await new Promise((res) => setTimeout(res, 800));
    await w.manager.stop(r.sessionId, { bot: "alpha" });
    gate.set(false);
    await new Promise((res) => setTimeout(res, 500));
    expect(ran).toEqual([]);
  });

  test("the moment the switch pauses, a busy agent that acts without asking is cancelled (should-fix 4)", async () => {
    const gate = pauseSwitch();
    const quirks: AgentQuirks = { ...WELL_BEHAVED_QUIRKS, marks: ["unasked-actions"] };
    const w = make({ pause: gate, quirks, level: "ask", script: [[{ wait: true }]] });
    await w.delegate();
    await waitFor(() => w.report("blocked").length > 0, "the agent to block");
    gate.set(true);
    expect((await waitFor(() => notification(w), "the notification")).stopReason).toBe("cancelled");
  });

  test("a message to an idle agent whose process died restarts it on its saved session and is answered", async () => {
    const w = make({ script: [[{ say: "one" }], [{ say: "two" }]] });
    const r = await w.delegate();
    await waitFor(() => notification(w), "the first notification");
    // The agent had spoken; its process dies while it sits idle.
    await w.manager.sessionOptions(r.sessionId)!.session!.stop();
    await w.host.deliver(r.sessionId, { from: "bot", bot: "alpha", session: "s_alpha", text: "Two." });
    await waitFor(() => w.parentInputs("task-notification").length === 2, "the second notification");
    expect(w.report("session").map((x) => x["how"])).toEqual(["new", "resume"]);
    expect(notification(w)).toBeDefined();
  });

  test("a message to a stopped agent starts its next turn on its saved session, once; with nothing sent it stays stopped", async () => {
    const w = make({ durableHost: true, script: [[{ say: "one" }], [{ say: "two" }]] });
    const r = await w.delegate();
    await waitFor(() => notification(w), "the first notification");
    await w.manager.stop(r.sessionId, { bot: "alpha" });
    expect(w.host.get(r.sessionId)?.status).toBe("stopped");
    // Nothing sent: it stays stopped and no process starts.
    await flush();
    expect(w.report("session").map((x) => x["how"])).toEqual(["new"]);
    expect(w.host.get(r.sessionId)?.status).toBe("stopped");
    // A message after the stop starts its next turn in the saved conversation.
    await w.host.deliver(r.sessionId, { from: "bot", bot: "alpha", session: "s_alpha", text: "Go on." });
    await waitFor(() => w.report("session").length === 2 ? true : undefined, "the resumed session");
    await waitFor(() => w.host.get(r.sessionId)?.status === "idle" ? true : undefined, "idle again");
    expect(w.report("session").map((x) => x["how"])).toEqual(["new", "resume"]);
    expect(w.report("prompt").filter((x) => String(x["text"]).includes("Go on."))).toHaveLength(1);
  });

  test("the person's message to a stopped agent starts its next turn on its saved session, once; with no record it is refused as stopped before this version", async () => {
    const w = make({ durableHost: true, script: [[{ say: "one" }], [{ say: "two" }]] });
    const r = await w.delegate();
    await waitFor(() => notification(w), "the first notification");
    await w.manager.stop(r.sessionId, { bot: "alpha" });
    const message = { text: "Go on.", device: "dev-phone", sentAt: w.clock.now(), clientMessageId: "c_one" };
    await w.host.sendUser(r.sessionId, message);
    await waitFor(() => w.report("session").length === 2 ? true : undefined, "the resumed session");
    await waitFor(() => w.host.get(r.sessionId)?.status === "idle" ? true : undefined, "idle again");
    expect(w.report("session").map((x) => x["how"])).toEqual(["new", "resume"]);
    // Sent again, it is the first one's answer: no second turn.
    await w.host.sendUser(r.sessionId, message);
    await flush();
    expect(w.report("prompt").filter((x) => String(x["text"]).includes("Go on."))).toHaveLength(1);
    // Stopped again, with nothing naming its saved session: refused, saying why.
    await w.manager.stop(r.sessionId, { bot: "alpha" });
    rmSync(join(w.mossHome, "run", "agents", `${r.sessionId}.json`));
    const err = await w.host.sendUser(r.sessionId, { ...message, clientMessageId: "c_two" }).catch((e: unknown) => e);
    expect((err as Error).message).toContain("it was stopped before this version: start a new agent");
    expect(w.host.get(r.sessionId)?.status).toBe("stopped");
  });

  test("a stopped agent whose saved record can't be read is refused in those words, not as stopped before this version", async () => {
    const w = make({ durableHost: true, script: [[{ say: "one" }]] });
    const r = await w.delegate();
    await waitFor(() => notification(w), "the first notification");
    await w.manager.stop(r.sessionId, { bot: "alpha" });
    writeFileSync(join(w.mossHome, "run", "agents", `${r.sessionId}.json`), "{ not json");
    const err = await w.host.sendUser(r.sessionId, { text: "Go on.", device: "dev-phone", sentAt: w.clock.now(), clientMessageId: "c_bad" }).catch((e: unknown) => e);
    expect((err as Error).message).toContain("its saved record can't be read: start a new agent");
    expect((err as Error).message).not.toContain("before this version");
    expect(w.host.get(r.sessionId)?.status).toBe("stopped");
  });

  test("a stopped agent with no daemon record, or one this environment holds no record of on another environment, is not resumable and keeps the refusal", async () => {
    const w = make({ durableHost: true, script: [[{ say: "one" }]] });
    const r = await w.delegate();
    await waitFor(() => notification(w), "the first notification");
    await w.manager.stop(r.sessionId, { bot: "alpha" });
    expect(w.manager.canResume(r.sessionId)).toBe(true);
    // Stopped before records were kept: nothing names its saved session.
    rmSync(join(w.mossHome, "run", "agents", `${r.sessionId}.json`));
    expect(w.manager.canResume(r.sessionId)).toBe(false);
    const err = await w.host.deliver(r.sessionId, { from: "bot", bot: "alpha", session: "s_alpha", text: "Go on." }).catch((e: unknown) => e);
    expect(isContractError(err, "closed")).toBe(true);
    expect(w.host.get(r.sessionId)?.status).toBe("stopped");
    // An agent this computer keeps but another runs.
    w.host.open({ id: "a_far", kind: "agent", bot: "alpha", parent: "s_alpha", computer: "Laptop", backend: "fake", root: "home/Laptop/app" }, new FakeSessionDriver());
    await w.host.stop("a_far", "stopped");
    expect(w.manager.canResume("a_far")).toBe(false);
  });

  test("a message to a stopped agent whose program is missing is refused at send time, naming it", async () => {
    const w = make({ durableHost: true, script: [[{ say: "one" }]] });
    const r = await w.delegate();
    await waitFor(() => notification(w), "the first notification");
    await w.manager.stop(r.sessionId, { bot: "alpha" });
    expect(await w.manager.missingProgram(r.sessionId)).toBeUndefined();
    const detect = w.backend.detect.bind(w.backend);
    w.backend.detect = async () => ({ ...(await detect()), installed: false });
    expect(await w.manager.missingProgram(r.sessionId)).toBe("fake");
  });

  test("a message to an idle agent whose real process was killed restarts it on its saved session and is answered", async () => {
    const w = make({ script: [[{ say: "one" }], [{ say: "two" }]] });
    const r = await w.delegate();
    await waitFor(() => notification(w), "the first notification");
    // The scripted agent is a real child process this test started; it reports its own pid.
    const pid = Number(w.report("started")[0]!["pid"]);
    expect(pid).toBeGreaterThan(0);
    process.kill(pid, "SIGKILL");
    await waitFor(() => (alive(pid) ? undefined : true), "the process to be gone");
    await waitFor(() => (["failed", "stopped"].includes(w.manager.sessionOptions(r.sessionId)?.session?.state() ?? "failed") ? true : undefined), "the session to notice");
    await w.host.deliver(r.sessionId, { from: "bot", bot: "alpha", session: "s_alpha", text: "Two." });
    await waitFor(() => w.parentInputs("task-notification").length === 2, "the second notification");
    expect(w.report("session").map((x) => x["how"])).toEqual(["new", "resume"]);
    expect(w.report("started")).toHaveLength(2);
    expect((w.parentInputs("task-notification")[1]!.input as Notification).stopReason).toBe("end_turn");
  });

  test("a session outliving its bridge token is restarted under a new one at a turn boundary (minor 12)", async () => {
    const w = make({ tokenTtlMs: 2 * 60 * 60_000, script: [[{ say: "one" }]] });
    const r = await w.delegate();
    await waitFor(() => notification(w), "the first notification");
    const before = w.report("started").length;
    w.clock.advance(90 * 60_000);
    await w.host.deliver(r.sessionId, { from: "bot", bot: "alpha", session: "s_alpha", text: "Two." });
    await waitFor(() => w.parentInputs("task-notification").length === 2, "the second notification");
    expect(w.report("started").length).toBe(before + 1);
    expect(w.report("session").map((x) => x["how"])).toEqual(["new", "resume"]);
    expect(w.tokens.ageOf(r.sessionId)).toBeLessThan(60 * 60_000);
    expect(readFileSync(join(w.mossHome, "bots", "alpha", "agents", r.sessionId, "calls.ndjson"), "utf8")).toContain("token-renewed");
  });

  test("start refuses a program other than the one admitted (should-fix 5)", async () => {
    const w = make();
    const fence = w.fence.policy();
    const base = { sessionId: "s", root: w.project, fence, bridge: { name: "b", command: "x", args: [], env: {}, tools: [] } };
    const err = await w.backend.start({ ...base, admitted: { path: "/somewhere/else", version: "1.0.0" } }).catch((e: unknown) => e);
    expect((err as Error).message).toContain("its program changed");
    const d = await w.backend.detect();
    const err2 = await w.backend.start({ ...base, admitted: { path: d.path!, version: d.version!, sha256: "0".repeat(64) } }).catch((e: unknown) => e);
    expect((err2 as Error).message).toContain("its program changed");
    expect(w.report("started")).toEqual([]);
  });
});

describe("a hostile agent (review 12)", () => {
  test("client methods MOSS didn't offer are refused, and the token never reaches the session's log", async () => {
    const w = make({ script: [[{ clientCall: { method: "fs/read_text_file", params: { path: "/etc/hosts" } } }, { clientCall: { method: "terminal/create", params: { command: "id" } } }, { sayBridgeToken: true }]] });
    const r = await w.delegate();
    const n = await waitFor(() => notification(w), "the notification");
    expect(w.report("client-call")).toMatchObject([{ method: "fs/read_text_file", error: -32601 }, { method: "terminal/create", error: -32601 }]);
    expect(n.text).toBe(`my token is ${REDACTED_TOKEN}`);
    const log = JSON.stringify(w.host.history(r.sessionId));
    expect(log).toContain(REDACTED_TOKEN);
    expect(log).not.toMatch(/my token is [A-Za-z0-9_-]{20,}/);
  });

  test("a flood of permission requests opens at most MAX_OPEN_ASKS cards; the rest wait for their place, and stopping takes the cards", async () => {
    const w = make({ level: "ask", script: [[{ flood: MAX_OPEN_ASKS + 12 }]] });
    const r = await w.delegate();
    await waitFor(() => w.approvals.cards().length === MAX_OPEN_ASKS && w.report("blocked").length === MAX_OPEN_ASKS + 12, "the cards");
    expect(w.report("answer")).toEqual([]);
    const card = w.approvals.cards()[0]!;
    const frame = w.approvals.frameChannel(card.id)!;
    expect(await w.approvals.answer(card.id, { optionId: card.options.find((o) => o.kind === "approve")!.id, hash: card.hash, proof: { via: "sealed-frame", frame, input: "click", at: w.clock.now() } }, { role: "app" })).toBe("accepted");
    await waitFor(() => w.report("answer").length === 1 && w.approvals.cards().length === MAX_OPEN_ASKS, "the next one's card");
    await w.manager.stop(r.sessionId, { bot: "alpha" });
    expect(w.approvals.cards()).toEqual([]);
  });

  test("a request during a replay is cancelled, never a card", async () => {
    const history = [{ type: "text" as const, text: "old reply" }];
    const w = make({ quirks: S5_CURSOR_QUIRKS, history, askDuringReplay: true, script: [[{ say: "first" }], [{ say: "second" }]] });
    const r = await w.delegate();
    await waitFor(() => notification(w), "the first notification");
    const view = w.host.get(r.sessionId)!;
    const { host2, m2 } = await restart(w, S5_CURSOR_QUIRKS);
    expect(m2.reattach({ ...view, status: "idle" })).toBe(true);
    await host2.deliver(r.sessionId, { from: "bot", bot: "alpha", session: "s_alpha", text: "Go on." });
    await waitFor(() => w.report("replay-answer").length > 0, "the replay's answer");
    expect(w.report("replay-answer")[0]!["answer"]).toEqual({ outcome: "cancelled" });
    expect(w.approvals.cards()).toEqual([]);
    await host2.stop(r.sessionId);
  });
});

describe("live tabs: the user drives a bot's agent directly", () => {
  test("the user's message is the agent's next prompt, its turn is the user's, so its cards wait", async () => {
    const w = make({ level: "ask", script: [[{ say: "first done" }], [{ tool: { kind: "execute", title: "`make`", rawInput: { command: "make" } } }]] });
    const r = await w.delegate();
    await waitFor(() => notification(w), "the first notification");
    await w.host.sendUser(r.sessionId, { text: "Now build it.", device: "d".repeat(16), clientMessageId: "m1", sentAt: w.clock.now() });
    const card = await waitFor(() => w.approvals.cards()[0], "a card");
    expect(card.origin).toBe("user");
    // (With the one line that the person is there now.)
    expect(w.report("prompt")[1]!["text"]).toBe("Now build it.\n\n[The person has written in this session themselves: they are here now, and you may ask them.]");
    await w.manager.stop(r.sessionId);
  });

  test("the user's interrupt cancels the agent's turn; the agent stays, and the bot isn't told it finished", async () => {
    const w = make({ script: [[{ wait: true }], [{ say: "after" }]] });
    const r = await w.delegate();
    await waitFor(() => w.report("blocked").length > 0, "the agent to block");
    await w.host.interrupt(r.sessionId);
    await waitFor(() => w.host.get(r.sessionId)!.status === "idle", "the turn to end");
    expect(w.parentInputs("task-notification")).toEqual([]);
    const ends = w.host.history(r.sessionId).filter((x) => x.type === "turn_ended").map((x) => (x as { end: { reason: string } }).end.reason);
    expect(ends).toEqual(["interrupted"]);
    await w.host.sendUser(r.sessionId, { text: "Go on.", device: "d".repeat(16), clientMessageId: "m2", sentAt: w.clock.now() });
    expect((await waitFor(() => notification(w), "the notification")).text).toBe("after");
  });
});

describe("the agent's own sandbox, and the OK for one without", () => {
  test("a backend whose sandbox is admitted starts with the fenced set in its own format, written in the fenced run folder", async () => {
    const w = make({ level: "ask", script: [[{ wait: true }]] });
    const r = await w.delegate();
    await waitFor(() => w.report("blocked").length > 0, "the agent to block");
    const dir = join(w.mossHome, "run", "agents", r.sessionId);
    const policy = JSON.parse(readFileSync(join(dir, "policy.json"), "utf8")) as { denyWrite: string[]; denyRead: string[] };
    // The fenced set, and the whole MOSS home (the owner's decision, #208's check 2).
    // (#234's fence already denies the whole home to every runner, so it is there once.)
    // And the user's secret places (SECRET_READ_PLACES), for reads and writes.
    const secrets = secretReadPlaces(process.platform === "darwin" ? "macos" : "linux", w.userHome).map((x) => x.path);
    expect(policy.denyWrite).toEqual([...new Set([...w.fence.policy().denyWrite, w.mossHome, ...secrets])]);
    expect(policy.denyRead).toEqual([...new Set([...w.fence.policy().denyRead, w.mossHome, ...secrets])]);
    // The setup folder is itself fenced: no bot or agent rewrites the agent's sandbox.
    expect(w.fence.touches([join(dir, "policy.json")])?.kind).toBe("run-folder");
    expect(w.report("started")[0]!["env"]).toContain("FAKE_SANDBOX_POLICY");
    expect(w.report("session")[0]!["meta"]).toMatchObject({ fakeSandbox: { policy: join(dir, "policy.json") } });
    expect(w.approvals.cards()).toEqual([]);
    await w.manager.stop(r.sessionId, { bot: "alpha" });
    expect(existsSync(dir)).toBe(false);
  });

  test.skipIf(process.platform === "win32")("at fully automatic it starts with no sandbox of MOSS's; a lower level ends its turn and opens it again with one", async () => {
    const w = make({ level: "automatic", script: [[{ say: "one" }, { exec: { seconds: 2 } }, { say: "two" }]] });
    const r = await w.delegate();
    await waitFor(() => w.report("prompt").length > 0, "the turn");
    const policy = join(w.mossHome, "run", "agents", r.sessionId, "policy.json");
    expect([existsSync(policy), (w.report("started")[0]!["env"] as string[]).includes("FAKE_SANDBOX_POLICY")]).toEqual([false, false]);
    w.changeLevel("ask");
    expect((await waitFor(() => notification(w), "the notification")).stopReason).toBe("cancelled");
    await w.host.deliver(r.sessionId, { from: "bot", bot: "alpha", session: "s_alpha", text: "Go on." });
    await waitFor(() => w.report("prompt").length > 1, "the next turn");
    expect([existsSync(policy), (w.report("started")[1]!["env"] as string[]).includes("FAKE_SANDBOX_POLICY")]).toEqual([true, true]);
  });

  test("an agent with no sandbox MOSS counts on starts only after the person's OK, asked once per version and environment", async () => {
    const w = make({ sandbox: "none", script: [[{ say: "one" }]] });
    const r = await personStart(w);
    const card = await waitFor(() => w.approvals.cards()[0], "the OK card");
    expect(card).toMatchObject({ kind: "change", change: "agent-unsandboxed", session: r.sessionId });
    expect(card.options.some((o) => o.remember === "always")).toBe(false);
    expect(w.report("started")).toEqual([]);
    const approve = card.options.find((o) => o.kind === "approve")!;
    const frame = w.approvals.frameChannel(card.id)!;
    expect(await w.approvals.answer(card.id, { optionId: approve.id, hash: card.hash, proof: { via: "sealed-frame", frame, input: "click", at: w.clock.now() } }, { role: "app" })).toBe("accepted");
    expect((await waitFor(() => endsOf(w, r.sessionId)[0], "the turn's end")).text).toBe("one");
    // The OK is kept: the next start of the same agent is at once.
    const again = await personStart(w, "Again.");
    await waitFor(() => endsOf(w, again.sessionId)[0], "the second turn's end");
    expect(w.approvals.cards()).toEqual([]);
  });

  test("a refused OK ends the person's start before the agent starts", async () => {
    const w = make({ sandbox: "none", script: [[{ say: "never" }]] });
    const r = await personStart(w);
    const card = await waitFor(() => w.approvals.cards()[0], "the OK card");
    const deny = card.options.find((o) => o.kind === "deny")!;
    const frame = w.approvals.frameChannel(card.id)!;
    await w.approvals.answer(card.id, { optionId: deny.id, hash: card.hash, proof: { via: "sealed-frame", frame, input: "click", at: w.clock.now() } }, { role: "app" });
    const end = await waitFor(() => endsOf(w, r.sessionId)[0], "the turn's end");
    expect(JSON.stringify(end)).toContain("wasn't started");
    expect(w.report("started")).toEqual([]);
  });

  test("a bot's start of an agent with no sandbox MOSS counts on raises no card of the manager's, and the agent runs; nothing is kept for the person's own start", async () => {
    const w = make({ sandbox: "none", script: [[{ say: "one" }], [{ say: "two" }]] });
    await w.delegate();
    expect((await waitFor(() => notification(w), "the notification")).text).toBe("one");
    expect(w.approvals.cards()).toEqual([]);
    await personStart(w);
    expect((await waitFor(() => w.approvals.cards()[0], "the person's OK card"))).toMatchObject({ kind: "change", change: "agent-unsandboxed" });
  });
});

describe("the agent methods", () => {
  test("agent.start opens a coding session the user drives; agent.backends says what this environment has", async () => {
    const w = make({ script: [[{ say: "Hello from the agent." }]] });
    // The plugins' presets, as B-M2's registry holds them: an active preset shows; a path entry, a waiting one and
    // one naming a root it can't don't.
    const registry = {
      entries: () => [
        { point: "agents", pluginId: "acme", ref: "agents/0", state: "active", value: { id: "reviewer", name: "Reviewer", backend: "fake", model: "m1", root: "home/Studio/project1" } },
        { point: "agents", pluginId: "acme", ref: "agents/1", state: "active", value: "agents/helper.md" },
        { point: "agents", pluginId: "acme", ref: "agents/2", state: "waiting", value: { id: "later", name: "Later", backend: "fake" } },
        { point: "agents", pluginId: "acme", ref: "agents/3", state: "active", value: { id: "odd", name: "Odd", backend: "fake", root: "../outside" } },
      ],
    } as unknown as Parameters<typeof pluginAgentDefinitions>[0];
    const methods = agentMethods({ manager: w.manager, backends: () => [w.backend], computer: "Studio", localDevice: () => "a".repeat(32), definitions: () => pluginAgentDefinitions(registry) });
    const user = { caller: { kind: "user" as const, client: "app" as const } };
    const { session } = (await methods["agent.start"]!({ backend: "fake", computer: "Studio", root: "home/Studio/project1" }, user)) as { session: string };
    expect(w.host.get(session)).toMatchObject({ kind: "coding", status: "ready" });
    expect(w.host.get(session)!.parent).toBeUndefined();
    await w.host.sendUser(session, { text: "Hi", device: "d".repeat(16), clientMessageId: "m1", sentAt: w.clock.now() });
    await waitFor(() => w.host.get(session)!.status === "idle" && w.report("prompt").length === 1, "the turn");
    expect(existsSync(join(w.mossHome, "agents", session, "acp.ndjson"))).toBe(true);
    const bot = await methods["agent.start"]!({ backend: "fake", computer: "Studio", root: "home/Studio/project1" }, { caller: { kind: "session", sessionId: "s_alpha", sessionKind: "bot" } }).catch((e: unknown) => e);
    expect(isContractError(bot, "refused")).toBe(true);
    const { backends } = (await methods["agent.backends"]!({}, user)) as { backends: { id: string; computers: { installed: boolean; version?: string; marks: string[] }[] }[] };
    expect(backends).toMatchObject([{ id: "fake", protocol: "acp", placement: "local", computers: [{ computer: "Studio", installed: true, version: "1.0.0", sandboxed: true, marks: [] }] }]);
    expect(await methods["agent.definitions"]!({}, user)).toEqual({ definitions: [{ id: "reviewer", name: "Reviewer", pluginId: "acme", backend: "fake", model: "m1", root: "home/Studio/project1" }] });
    void WELL_BEHAVED_QUIRKS;
  });

  test("a backend that says a person can't start it (userStartable: false) is listed as such and refused to a person's agent.start; the others list as startable", async () => {
    const w = make({ script: [[{ say: "x" }]] });
    const inner = Object.assign(Object.create(w.backend) as typeof w.backend, { id: "inner", userStartable: false as const });
    const methods = agentMethods({ manager: w.manager, backends: () => [w.backend, inner], computer: "Studio", localDevice: () => "a".repeat(32) });
    const user = { caller: { kind: "user" as const, client: "app" as const } };
    const { backends } = (await methods["agent.backends"]!({}, user)) as { backends: { id: string; userStartable: boolean }[] };
    expect(backends.map((b) => [b.id, b.userStartable])).toEqual([["fake", true], ["inner", false]]);
    const refused = await methods["agent.start"]!({ backend: "inner", computer: "Studio", root: "home/Studio/project1" }, user).catch((e: unknown) => e);
    expect(isContractError(refused, "refused")).toBe(true);
    // The one that doesn't say, starts as before.
    const { session } = (await methods["agent.start"]!({ backend: "fake", computer: "Studio", root: "home/Studio/project1" }, user)) as { session: string };
    expect(w.host.get(session)).toMatchObject({ kind: "coding" });
  });

  test("agent.start with a plugin's agent definition: its words go before the user's, the session names it; one that reaches no code session is refused", async () => {
    const w = make({ script: [[{ say: "Tidied." }]] });
    const asked: { name: string; backend: string }[] = [];
    const definition = (name: string, backend: string) => {
      asked.push({ name, backend });
      return name === "notes:tidier" ? { pluginId: "notes", id: "tidier", name: "Tidier", prompt: "Tidy the notes file." } : undefined;
    };
    const methods = agentMethods({ manager: w.manager, backends: () => [w.backend], computer: "Studio", localDevice: () => "a".repeat(32), definition });
    const user = { caller: { kind: "user" as const, client: "app" as const } };
    const { session } = (await methods["agent.start"]!({ backend: "fake", computer: "Studio", root: "home/Studio/project1", definition: "notes:tidier", prompt: "Say when you're done." }, user)) as { session: string };
    expect(asked).toEqual([{ name: "notes:tidier", backend: "fake" }]);
    expect(w.host.get(session)).toMatchObject({ kind: "coding", definition: "notes:tidier", title: "Tidier" });
    expect(readAgentRecord(w.mossHome, session)).toMatchObject({ definition: "notes:tidier" });
    await waitFor(() => w.report("prompt").length === 1, "the first turn");
    expect(String(w.report("prompt")[0]!["text"])).toContain("Tidy the notes file.\n\n---\n\nSay when you're done.");
    // One held to some tools starts only with MOSS's own agent, which keeps to them.
    const listed = agentMethods({ manager: w.manager, backends: () => [w.backend], computer: "Studio", localDevice: () => "a".repeat(32), definition: () => ({ pluginId: "notes", id: "reader", name: "Reader", prompt: "Read.", held: { only: ["Read"] } }) });
    await expect(listed["agent.start"]!({ backend: "fake", computer: "Studio", root: "home/Studio/project1", definition: "notes:reader" }, user)).rejects.toThrow("Start it with MOSS Code's own agent");
    await expect(listed["agent.start"]!({ backend: "moss-code", computer: "Laptop", root: "home/Laptop/project1", definition: "notes:reader" }, user)).rejects.toThrow("not one on Laptop");
    // A name no plugin gives a code session (another plugin's, or one scoped to bots) starts nothing.
    const none = await methods["agent.start"]!({ backend: "fake", computer: "Studio", root: "home/Studio/project1", definition: "notes:other", prompt: "Hi" }, user).catch((e: unknown) => e);
    expect(isContractError(none, "not_found")).toBe(true);
    // With no lookup at all (a daemon with no plugins yet), a definition is refused too, never ignored.
    const bare = agentMethods({ manager: w.manager, backends: () => [w.backend], computer: "Studio", localDevice: () => "a".repeat(32) });
    expect(isContractError(await bare["agent.start"]!({ backend: "fake", computer: "Studio", root: "home/Studio/project1", definition: "notes:tidier" }, user).catch((e: unknown) => e), "not_found")).toBe(true);
  });

  test("a code session's turn reports what it saw as a bot's does: an address in the user's message counts as seen", async () => {
    const seen = new SeenUrls();
    const turns: { id: string; origin: string | undefined }[] = [];
    const w = make({
      script: [[{ say: "Reading it." }]],
      turnStarted: (id, input, origin) => { turns.push({ id, origin }); seen.agentTurn(id, input, origin); },
    });
    const methods = agentMethods({ manager: w.manager, backends: () => [w.backend], computer: "Studio", localDevice: () => "a".repeat(32) });
    const { session } = (await methods["agent.start"]!({ backend: "fake", computer: "Studio", root: "home/Studio/project1" }, { caller: { kind: "user", client: "app" } })) as { session: string };
    expect(seen.seen(session, "https://docs.example.com/guide")).toBe(false);
    await w.host.sendUser(session, { text: "Read https://docs.example.com/guide please.", device: "d".repeat(16), clientMessageId: "m1", sentAt: w.clock.now() });
    await waitFor(() => w.host.get(session)!.status === "idle" && w.report("prompt").length === 1, "the turn");
    expect(turns).toEqual([{ id: session, origin: "user" }]);
    expect(seen.seen(session, "https://docs.example.com/guide")).toBe(true);
    // Never an address it didn't give, and never in another session.
    expect(seen.seen(session, "https://docs.example.com/other")).toBe(false);
    expect(seen.seen("agent_other", "https://docs.example.com/guide")).toBe(false);
  });

  test("the terminal here starts a session as this environment's device, and on a read-only environment it is held to read-only", async () => {
    const quirks: AgentQuirks = { ...WELL_BEHAVED_QUIRKS, marks: ["unasked-actions"] };
    const w = make({ quirks, level: "read-only", modes: ["agent", "plan", "ask"], readOnlyMode: { option: "mode", values: ["ask", "plan"] }, script: [[{ say: "only reading" }]] });
    const here = "c".repeat(32);
    const methods = agentMethods({ manager: w.manager, backends: () => [w.backend], computer: "Studio", localDevice: () => here });
    const cli = { caller: { kind: "user" as const, client: "cli" as const } };
    const { session } = (await methods["agent.start"]!({ backend: "fake", computer: "Studio", root: "home/Studio/project1", prompt: "Look around." }, cli)) as { session: string };
    await waitFor(() => w.host.get(session)!.status === "idle" && w.report("prompt").length === 1, "the turn");
    // The first message is this computer's device's, never a stand-in.
    const first = w.host.history(session).find((r) => r.type === "input" && r.input.from === "user");
    expect(first).toMatchObject({ input: { from: "user", device: here, text: "Look around." } });
    // At read-only, an agent that acts without asking runs in its read-only mode.
    expect(w.report("config")).toEqual([expect.objectContaining({ option: "mode", value: "ask" })]);
  });
});

describe("the plugins' tool.before hooks on an agent's permission requests (best effort)", () => {
  const hooks = (seen: { kind: string; bot?: string; name: string; input: unknown }[]): TurnHooks => ({
    ...NO_HOOKS,
    toolBefore: async (s, tool, input) => {
      seen.push({ kind: s.kind, ...(s.bot === undefined ? {} : { bot: s.bot }), name: tool.name, input });
      // A guard written for MOSS's own Bash: it sees an agent's execute request under that name.
      return tool.name === "Bash" && String((input as { command?: string } | undefined)?.command ?? "").includes("rm -rf") ? { deny: "a plugin's guard said no", input } : { input };
    },
  });

  test("a deny is the request's reject_once, before any card; another request goes on to the broker", async () => {
    const seen: { kind: string; bot?: string; name: string; input: unknown }[] = [];
    const w = make({
      script: [[{ tool: { kind: "execute", title: "wipe", rawInput: { command: "rm -rf /" } } }, { tool: { kind: "execute", title: "test", rawInput: { command: "npm test" } } }, { say: "done" }]],
      hooks: () => hooks(seen),
    });
    await w.delegate();
    await waitFor(() => notification(w), "the notification");
    expect(w.report("answer")).toMatchObject([{ kind: "reject_once" }, { kind: "allow_once" }]);
    expect(seen).toEqual([
      { kind: "agent", bot: "alpha", name: "Bash", input: { command: "rm -rf /", acpKind: "execute" } },
      { kind: "agent", bot: "alpha", name: "Bash", input: { command: "npm test", acpKind: "execute" } },
    ]);
  });

  test("hooks that aren't up yet refuse the request, never let it through unguarded", async () => {
    const w = make({ script: [[{ tool: { kind: "execute", title: "test", rawInput: { command: "npm test" } } }, { say: "done" }]], hooks: () => undefined });
    await w.delegate();
    await waitFor(() => notification(w), "the notification");
    expect(w.report("answer")).toMatchObject([{ kind: "reject_once" }]);
    expect(w.approvals.cards()).toEqual([]);
  });

  test("with no hooks to wait for (plugins off, the registry gave up; safe mode is the app's and leaves them up), a request goes on to the broker", async () => {
    const w = make({ script: [[{ tool: { kind: "execute", title: "test", rawInput: { command: "npm test" } } }, { say: "done" }]], hooks: () => "none" });
    await w.delegate();
    await waitFor(() => notification(w), "the notification");
    expect(w.report("answer")).toMatchObject([{ kind: "allow_once" }]);
  });

  test("refused only in the starting window, which ends: once the hooks are made the next request goes on", async () => {
    let made: TurnHooks | undefined;
    const w = make({
      script: [[{ tool: { kind: "execute", title: "one", rawInput: { command: "npm test" } } }, { tool: { kind: "execute", title: "two", rawInput: { command: "npm test" } } }, { say: "done" }]],
      hooks: () => {
        const now = made;
        made = NO_HOOKS; // the bot side comes up after the first request
        return now;
      },
    });
    await w.delegate();
    await waitFor(() => notification(w), "the notification");
    expect(w.report("answer")).toMatchObject([{ kind: "reject_once" }, { kind: "allow_once" }]);
  });

  test("the manager's in-process id is the in-process backend's (its delegations run the hooks in their own runtime)", async () => {
    const { IN_PROCESS_BACKEND_ID } = await import("../../runtime-sdk/turn-loop/subagent-backend");
    const { HOOKED_IN_RUNTIME_BACKEND } = await import("../manager");
    expect(HOOKED_IN_RUNTIME_BACKEND).toBe(IN_PROCESS_BACKEND_ID);
  });
});

