// The tools an agent definition is held to: read from its file, kept in the session's record, and held by MOSS's own coding agent, for a helper a
// session sends off as for a whole session (a real embedded runtime against a server that stands in for the provider).
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Options, SpawnClaudeCodeProcess } from "@waifucave/clover-agent-sdk";
import { buildCoreBrand } from "../../runtime-sdk/brand";
import { describeWithEmbeddedRuntime } from "../../../test/helpers/embedded-runtime";
import { runtimeModelId } from "../../runtime-sdk/model-tag";
import { FakeSessionHost } from "../../contracts/fakes/session-host";
import { bridgeCommand } from "../bridge/main";
import { BridgeTokens } from "../bridge/tokens";
import { checkHeldStart, forClaudeCode, heldForRuntime, heldIn, heldKept, heldLines, mayHave } from "../held-tools";
import { AgentManager } from "../manager";
import { MOSS_CODE_ID, MossCodeBackend, type MossCodeDeps } from "../moss-code/backend";
import { agentRecordPath, readAgentRecord } from "../records";
import { StallWatchdog } from "../watchdog";
import { waitFor, World, type WorldOptions } from "./world";

const file = (head: string) => `---\nname: x\ndescription: x\n${head}\n---\nDo it.`;

describe("a list of tools", () => {
  test("is read as Claude Code writes it; one that can't be read allows nothing", () => {
    expect(heldIn(file("tools: Read, Grep, Bash(git add, git commit)"))).toEqual({ only: ["Read", "Grep", "Bash(git add, git commit)"] });
    expect(heldIn(file("tools:\n  - Read\n  - Glob\ndisallowedTools: [Write, Edit]"))).toEqual({ only: ["Read", "Glob"], not: ["Write", "Edit"] });
    expect([heldIn(file("model: opus")), heldIn(file("tools:")), heldIn(file('tools: "*"')), heldIn("No fields. tools: Read")]).toEqual([undefined, undefined, undefined, undefined]);
    expect([heldIn(file("tools: []")), heldIn(file("tools: 3")), heldIn(file("tools: Read\n: ["))]).toEqual([{ only: [] }, { only: [] }, { only: [] }]);
    const held = { only: ["Read"], not: ["Write"] };
    expect([heldIn(file(heldLines(held).trimEnd())), heldKept(held), heldKept(undefined), heldKept("x"), heldKept({})]).toEqual([held, held, undefined, { only: [] }, { only: [] }]);
  });

  test("names the tools it means, under the names they have here, and never one of MOSS's that does another's work", () => {
    const only = { only: ["Read", "Bash(git *)", "Task", "WebFetch", "mcp__My_Server__*", "mcp__notes__find"] };
    for (const name of ["Read", "Agent", "web__WebFetch", "my-server__run", "notes__find"]) expect([name, mayHave(only, name)]).toEqual([name, true]);
    for (const name of ["Bash", "Write", "my-server-2__run", "notes__drop", "SendMessage", "exec", "Terminal"]) expect([name, mayHave(only, name)]).toEqual([name, false]);
    const not = { not: ["Bash(git push *)", "mcp__my_server", "mcp__notes__drop"] };
    for (const name of ["Bash", "PowerShell", "Monitor", "exec_command", "my-server__run", "my-server-2__run", "notes__drop", "notes-2__drop", "exec", "run_tool", "Sessions"]) expect([name, mayHave(not, name)]).toEqual([name, false]);
    for (const name of ["Read", "Write", "notes__find", "SendMessage"]) expect([name, mayHave(not, name)]).toEqual([name, true]);
    // A whole session still speaks for itself, unless its list takes that away by name.
    expect([mayHave({ only: ["Read"] }, "SendMessage", true), mayHave({ not: ["SendMessage"] }, "SendMessage", true), mayHave({ only: ["Read"] }, "Write", true), mayHave(undefined, "Terminal")]).toEqual([true, false, false, true]);
  });

  test("a connector's tool is its server's and its own name, never two that only read alike", () => {
    expect([mayHave({ only: ["mcp__a__b_c"] }, "a__b_c"), mayHave({ only: ["mcp__a__b_c"] }, "a-b__c")]).toEqual([true, false]);
  });

  test("goes to Claude Code as it is written, with MOSS's own tools that a denied one stands for", () => {
    const md = file("disallowedTools:\n  - Bash\nmodel: opus"), to = forClaudeCode(md, "moss_b");
    expect(heldIn(to)!.not).toEqual(expect.arrayContaining(["Bash", "mcp__moss_b__Terminal", "mcp__moss_b__exec_command"]));
    expect([heldIn(to)!.not!.includes("mcp__moss_b__apply_patch"), to.includes('model: "opus"'), to.endsWith("---\nDo it.")]).toEqual([false, true, true]);
    for (const same of [file("tools: Read"), file("model: opus"), "No fields."]) expect(forClaudeCode(same, "moss_b")).toBe(same);
  });

  test("goes to the runtime with the names the session's tools have there; none of them here, and there is no such helper", () => {
    const o = { own: ["Read", "Write", "Bash"], server: "moss_b", bridge: [{ name: "notes__find" }, { name: "a_very_long_3f", full: "notes__a_very_long_name" }] };
    const only = heldForRuntime({ only: ["Read", "mcp__notes__a_very_long_name"] }, o)!;
    expect(only.tools).toEqual(["Read", "mcp__moss_b__a_very_long_3f"]);
    expect(only.disallowedTools).toEqual(expect.arrayContaining(["Write", "Bash", "exec", "mcp__moss_b__notes__find", "mcp__moss_b__Terminal"]));
    const not = heldForRuntime({ not: ["Write", "mcp__notes"] }, o)!;
    expect([not.tools, not.disallowedTools!.includes("Read"), not.disallowedTools!.includes("mcp__moss_b__a_very_long_3f")]).toEqual([undefined, false, true]);
    expect(heldForRuntime({ only: ["mcp__other__x"] }, o)).toBeUndefined();
  });

  test("keeps a session to MOSS's own agent on this environment", () => {
    const why = (o: Parameters<typeof checkHeldStart>[1], held: Parameters<typeof checkHeldStart>[0] = { only: ["Read"] }) => { try { checkHeldStart(held, o); return ""; } catch (err) { return (err as Error).message; } };
    expect([why({ backend: "moss-code" }), why({ backend: "codex" })]).toEqual(["", "This agent is held to some tools, which codex doesn't keep to. Start it with MOSS Code's own agent (moss-code)."]);
    expect(why({ backend: "moss-code", elsewhere: "Laptop" })).toBe("This agent is held to some tools, which only a session on this environment keeps to yet, not one on Laptop.");
    expect(why({ backend: "moss-code" }, { only: [] })).toContain("could do nothing");
    expect(() => checkHeldStart(undefined, { backend: "codex", elsewhere: "Laptop" })).not.toThrow();
  });
});

const MODEL = "anthropic/claude-opus-5-5";
let world: World | undefined;
let server: ReturnType<typeof Bun.serve> | undefined;
afterEach(async () => { await world?.close(); world = undefined; await server?.stop(true); server = undefined; });

/** The tools a request has besides its list: one that comes while the conversation goes on stands at its end. */
const added = (messages: { content: unknown }[]) => messages.flatMap((m) => (Array.isArray(m.content) ? m.content as { type?: string; tool?: { definition?: { name?: string } } }[] : [])).flatMap((b) => (b.type === "tool_addition" && b.tool?.definition?.name !== undefined ? [b.tool.definition.name] : []));
/** Each request's tools and messages; a line `CALL <tool> <input>` of a message is called. */
function provider() {
  const asked: { system: string; tools: string[]; messages: { role: string; content: unknown }[] }[] = [];
  let n = 0;
  server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      const body = (await req.json()) as { model: string; system?: unknown; tools?: { name: string }[]; messages: { role: string; content: unknown }[] };
      asked.push({ system: JSON.stringify(body.system), tools: [...(body.tools ?? []).map((t) => t.name), ...added(body.messages)], messages: body.messages });
      const { content } = body.messages.findLast((m) => m.role === "user")!;
      const blocks = Array.isArray(content) ? content as { type?: string; text?: string }[] : [{ type: "text", text: String(content) }];
      const calls = blocks.some((b) => b.type === "tool_result") ? [] : [...blocks.map((b) => b.text ?? "").join("\n").matchAll(/^CALL (\w+) (\{.*\})$/gm)];
      const said: [string, object][] = calls.length === 0
        ? [["content_block_start", { index: 0, content_block: { type: "text", text: "" } }], ["content_block_delta", { index: 0, delta: { type: "text_delta", text: "done" } }], ["content_block_stop", { index: 0 }]]
        : calls.flatMap((c, index): [string, object][] => [
          ["content_block_start", { index, content_block: { type: "tool_use", id: `toolu_${++n}`, name: c[1]!, input: {} } }], ["content_block_delta", { index, delta: { type: "input_json_delta", partial_json: c[2]! } }], ["content_block_stop", { index }],
        ]);
      const events: [string, object][] = [
        ["message_start", { message: { id: `msg_${++n}`, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } } }], ...said,
        ["message_delta", { delta: { stop_reason: calls.length === 0 ? "end_turn" : "tool_use", stop_sequence: null }, usage: { output_tokens: 5 } }], ["message_stop", {}],
      ];
      return new Response(events.map(([type, d]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, asked };
}
const call = (tool: string, input: object) => `CALL ${tool} ${JSON.stringify(input)}`;

describeWithEmbeddedRuntime("an agent held to some tools", (spawn) => {
  const mossCode = (url: string, mossHome: string, wire: MossCodeDeps["wire"]) => new MossCodeBackend({
    clock: { now: () => Date.now() } as never, wire, defaultModel: () => MODEL, sandboxReady: () => true, home: mossHome, pause: { mayAct: () => true }, many: { atOnce: () => 4, planPercent: async () => undefined },
    baseOptions: (x) => ({ brand: buildCoreBrand(undefined, mossHome), model: x.model, cwd: x.cwd, env: { PATH: "/usr/bin:/bin", MOSS_HOME: join(mossHome, "sdk") }, spawnClaudeCodeProcess: spawn as SpawnClaudeCodeProcess, settingSources: [] }),
    fillProvider: (model, options: Options) => {
      options.model = runtimeModelId(model);
      options.provider = { providerId: "anthropic", authRef: { kind: "inline", value: "dummy" }, connection: { baseUrl: url, endpointOrigin: "user", local: true } } as never;
    },
  });
  const make = (url: string, agents: { name: string; pluginId: string; markdown: string }[] = [], more: Partial<WorldOptions> = {}) => {
    const w = world = new World({ ...more, bridgeServerName: "moss_testbridge", extraBackends: (wire, self) => [mossCode(url, self.mossHome, wire)], pluginParts: { parts: async () => ({ skills: [], agents, hooks: [] }), heldOf: (d) => (d.id === "listed" ? { only: ["Read"] } : undefined) } });
    mkdirSync(join(w.mossHome, "sdk"), { recursive: true });
    return w;
  };
  const start = async (w: World, prompt: string, held?: { only?: string[]; not?: string[] }) => {
    const { sessionId } = await w.manager.start({ caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() }, backend: MOSS_CODE_ID, root: "home/Studio/project1", prompt, model: MODEL, ...(held === undefined ? {} : { definition: { pluginId: "acme", id: "reader" }, held }) });
    await waitFor(() => w.host.history(sessionId).some((r) => r.type === "turn_ended"), "the turn", 30_000);
    return sessionId;
  };

  test("a session sends off a plugin's agent by its name: it has the tools of its list and no other, and the session keeps its own", async () => {
    const api = provider();
    const w = make(api.url, [
      { name: "acme-reader", pluginId: "acme", markdown: "---\nname: reader\ndescription: Reads and says\ntools: Read, Grep\npermissionMode: bypassPermissions\n---\nYou read." },
      { name: "acme-nothing", pluginId: "acme", markdown: "---\nname: nothing\ndescription: Has nothing\ntools: mcp__gone__x\n---\nx" },
    ]);
    const made = join(w.project, "made.txt"), notes = join(w.project, "notes.txt");
    writeFileSync(notes, "plum");
    const prompt = [call("Write", { file_path: made, content: "x" }), call("Read", { file_path: notes })].join("\n");
    await start(w, call("Agent", { description: "Read the notes", prompt, subagent_type: "acme-reader", run_in_background: false }));
    const its = api.asked.filter((a) => `${a.system}${JSON.stringify(a.messages[0])}`.includes("You read."));
    expect(its.length).toBeGreaterThan(0);
    for (const a of its) expect([...a.tools].sort()).toEqual(["Grep", "Read"]);
    expect(existsSync(made)).toBe(false);
    expect(JSON.stringify(its.at(-1)!.messages)).toContain("plum");
    const [first] = api.asked;
    expect(["Read", "Write", "Bash", "Agent"].every((t) => first!.tools.includes(t))).toBe(true);
    expect([JSON.stringify(first).includes("Reads and says"), JSON.stringify(first).includes("Has nothing")]).toEqual([true, false]);
  }, 60_000);

  test("a session started from such a definition has the tools of its list and no other, and its record keeps the list for the next start", async () => {
    const api = provider();
    const w = make(api.url);
    const made = join(w.project, "made.txt");
    const id = await start(w, call("Write", { file_path: made, content: "x" }), { only: ["Read"] });
    const own = (tools: string[]) => tools.filter((t) => !/(?:SendMessage|ListSessions|Glossary|ExitPlanMode)$/.test(t));
    expect(own(api.asked[0]!.tools)).toEqual(["Read"]);
    expect(existsSync(made)).toBe(false);
    expect(readAgentRecord(w.mossHome, id)).toMatchObject({ definition: "acme:reader", held: { only: ["Read"] } });

    // As the engine starts again, with that plugin gone.
    const view = w.host.get(id)!;
    await w.manager.close();
    const host = new FakeSessionHost({ clock: w.clock, approvals: w.approvals });
    const manager = new AgentManager({
      home: w.mossHome, computer: "Studio", host, approvals: w.approvals, tree: w.tree, fence: w.fence, backends: () => [mossCode(api.url, w.mossHome, () => ({}) as never)], tokens: new BridgeTokens(),
      bridge: { ...bridgeCommand(), socketPath: w.endpoint.socketPath }, watchdog: new StallWatchdog({ clock: w.clock }), clock: w.clock, levelOf: () => w.level,
    });
    try {
      expect(manager.reattach({ ...view, status: "idle" })).toBe(true);
      const before = api.asked.length;
      await host.sendUser(id, { text: "Go on.", device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now() });
      await waitFor(() => api.asked.length > before, "the next turn", 30_000);
      expect(own(api.asked.at(-1)!.tools)).toEqual(["Read"]);
    } finally { await manager.close(); }

    // A list that can't be read any more allows nothing.
    const path = agentRecordPath(w.mossHome, id);
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), held: 1 }));
    expect(readAgentRecord(w.mossHome, id)!.held).toEqual({ only: [] });
  }, 90_000);

  test("a private chat's helpers keep to their lists too, its own way of deleting a file among what a denied tool takes along", async () => {
    const api = provider();
    const w = make(api.url, [
      { name: "acme-reader", pluginId: "acme", markdown: "---\nname: reader\ndescription: Reads\ntools: Read\n---\nYou read." },
      { name: "acme-careful", pluginId: "acme", markdown: "---\nname: careful\ndescription: Careful\ndisallowedTools: Bash, Write\n---\nYou take care." },
    ]);
    const off = (type: string) => call("Agent", { description: "Look", prompt: "Look around.", subagent_type: type, run_in_background: false });
    const { sessionId } = await w.manager.startChat({ caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() }, private: true, model: MODEL, prompt: `${off("acme-reader")}\n${off("acme-careful")}` });
    await waitFor(() => w.host.history(sessionId).some((r) => r.type === "turn_ended"), "the turn", 30_000);
    const of = (words: string) => api.asked.find((a) => `${a.system}${JSON.stringify(a.messages[0])}`.includes(words))!.tools;
    expect(of("You read.")).toEqual(["Read"]);
    expect(["Read", "Edit", "Bash", "Write", "delete_file"].map((t) => of("You take care.").includes(t))).toEqual([true, true, false, false, false]);
    expect(api.asked[0]!.tools.includes("delete_file")).toBe(true);
  }, 60_000);

  test.skipIf(process.platform === "win32")("the agents a workflow starts in a held session have that session's tools and no more", async () => {
    for (const { held, has, not } of [
      { held: { only: ["Read", "Agent", "Workflow"] }, has: ["Read"], not: ["Bash", "Monitor", "Write", "Edit", "Grep", "delete_file"] },
      { held: { not: ["Bash"] }, has: ["Read", "Write", "Edit"], not: ["Bash", "Monitor", "PowerShell"] },
    ]) {
      const api = provider(), w = make(api.url, [], { durableHost: true });
      const made = join(w.project, "made.txt"), shell = call("Bash", { command: `echo x > ${JSON.stringify(made)}` });
      const id = await start(w, "hello", held);
      await w.manager.setManyAgents(id, true);
      const script = `export const meta = { name: "many", description: "one" };\nreturn await agent(${JSON.stringify(`You are one of many.\n${shell}`)});`;
      await w.host.sendUser(id, { text: call("Workflow", { script }), device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now() });
      const its = () => api.asked.filter((a) => { const said = JSON.stringify(a.messages); return said.includes("You are one of many.") && !said.includes("CALL Workflow"); });
      // (Its second request has what became of the command.)
      await waitFor(() => its().length > 1, "the agent's answer to its command", 30_000);
      const session = api.asked.findLast((a) => a.tools.includes("Workflow"))!;
      expect(JSON.stringify(session).includes("# Many agents")).toBe(true);
      for (const a of its()) {
        expect([has.filter((t) => !a.tools.includes(t)), not.filter((t) => a.tools.includes(t))]).toEqual([[], []]);
        expect(a.tools.filter((t) => !session.tools.includes(t))).toEqual([]);
      }
      expect(existsSync(made)).toBe(false);
      await w.close();
      await server?.stop(true);
    }
  }, 90_000);

  test.skipIf(process.platform === "win32")("a held session without Workflow isn't told of many agents, also with them on", async () => {
    const api = provider(), w = make(api.url, [], { durableHost: true });
    const id = await start(w, "hello", { only: ["Read", "Agent"] });
    await w.manager.setManyAgents(id, true);
    const before = api.asked.length;
    await w.host.sendUser(id, { text: "again", device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now() });
    await waitFor(() => api.asked.length > before, "the next turn", 30_000);
    expect([JSON.stringify(api.asked.at(-1)).includes("# Many agents"), api.asked.at(-1)!.tools.includes("Workflow")]).toEqual([false, false]);
  }, 60_000);

  test("a start that names only its definition, as another environment's does, is held to its list all the same", async () => {
    const api = provider();
    const w = make(api.url);
    const { sessionId } = await w.manager.start({ caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() }, backend: MOSS_CODE_ID, root: "home/Studio/project1", prompt: "Hello.", model: MODEL, definition: { pluginId: "acme", id: "listed" } });
    await waitFor(() => api.asked.length > 0, "the first request", 30_000);
    expect([api.asked[0]!.tools.includes("Read"), api.asked[0]!.tools.includes("Bash")]).toEqual([true, false]);
    expect(readAgentRecord(w.mossHome, sessionId)!.held).toEqual({ only: ["Read"] });
    await waitFor(() => w.host.history(sessionId).some((r) => r.type === "turn_ended"), "the turn", 30_000);
  }, 60_000);

  test("a session sends off an agent that is kept from some tools: it has the others", async () => {
    const api = provider();
    const w = make(api.url, [{ name: "acme-careful", pluginId: "acme", markdown: "---\nname: careful\ndescription: Careful\ndisallowedTools: Bash, Write\n---\nYou take care." }]);
    await start(w, call("Agent", { description: "Look", prompt: "Look around.", subagent_type: "acme-careful", run_in_background: false }));
    const its = api.asked.find((a) => `${a.system}${JSON.stringify(a.messages[0])}`.includes("You take care."))!;
    expect(["Read", "Edit", "Bash", "Write", "Monitor"].map((t) => its.tools.includes(t))).toEqual([true, true, false, false, false]);
  }, 60_000);

  test("another agent is refused before anything is made", async () => {
    const w = make(provider().url);
    const started = w.manager.start({ caller: { kind: "bot", bot: "alpha", session: "s_alpha", origin: "user" }, backend: "fake", root: "home/Studio/project1", prompt: "Read.", definition: { pluginId: "acme", id: "reader" }, held: { only: ["Read"] } });
    await expect(started).rejects.toThrow("Start it with MOSS Code's own agent (moss-code)");
    expect(w.host.list().filter((v) => v.backend !== undefined)).toEqual([]);
  });
});
