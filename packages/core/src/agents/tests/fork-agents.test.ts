// MOSS's own agent sends off a copy of itself that knows the whole conversation (`subagent_type: "fork"`; the owner, 2026-12-25). The real runtime
// against a stand-in for the provider, which answers in three wire formats and makes the calls a script names, one a step: the session's own, and the copy's.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Options } from "@waifucave/clover-agent-sdk";
import type { Level } from "@waifucave/moss-protocol";
import { answersFor, makePhone } from "../../../test/tree/answer-support";
import { Cluster } from "../../../test/tree/cluster-support";
import { askedIn } from "../../approvals/what-was-asked";
import { fencedExecutor } from "../../computers/fenced-executor";
import { hostOsOf } from "../../runtime-sdk/turn-loop/home-deny";
import type { PeerReviewer } from "../../tree/judge";
import type { BridgeToolSource } from "../bridge/tools";
import { describeWithEmbeddedRuntime } from "../../../test/helpers/embedded-runtime";
import { FakeFence } from "../../contracts/fakes/fence";
import { botQuestions } from "../../bots/questions";
import { buildCoreBrand } from "../../runtime-sdk/brand";
import { runtimeModelId } from "../../runtime-sdk/model-tag";
import { setRuntimeVersionForTestsOnly } from "../../runtime-sdk/versions";
import type { DurableSessionHost } from "../../sessions/durable-host";
import { sessionWork } from "../../sessions/work/rpc";
import { NOT_FOR_A_HELPER } from "../bridge/sessions";
import { MOSS_CODE_ID, MossCodeBackend } from "../moss-code/backend";
import { agentGlossary } from "../plugin-reach";
import { waitFor, World } from "./world";

const BRIDGE = "moss_testbridge", SESSIONS = `mcp__${BRIDGE}__Sessions`, SECRET = "The secret word is walnut.";
/** Where the stand-in's script begins. Words with a space between them, so that no random folder's name is taken for it: with "GO" the end of an agent whose
 *  folder was called `moss-k-sGOcxL` began the script anew, for ever (lane-int/moss, 2026-12-26). */
const BEGIN = "Begin now.";
type Wire = "messages" | "responses" | "chat";
const WIRES: [Wire, string, string][] = [["messages", "anthropic", "anthropic/claude-opus-5-5"], ["responses", "openai", "openai/gpt-6-astra"], ["chat", "deepseek", "deepseek/deepseek-v4-pro"]];
type Call = [tool: string, input: object];
interface Asked { copy: boolean; body: Record<string, unknown>; items: unknown[]; tools: { name: string; description: string; inputs: string[] }[] }

let world: World | undefined, server: ReturnType<typeof Bun.serve> | undefined;
afterEach(async () => { setRuntimeVersionForTestsOnly(undefined); await world?.close(); world = undefined; await server?.stop(true); server = undefined; });

const isResult = (item: unknown): boolean => {
  const i = item as { role?: string; type?: string; content?: unknown };
  return i.type === "function_call_output" || i.role === "tool" || (Array.isArray(i.content) && i.content.some((b) => (b as { type?: string }).type === "tool_result"));
};

/** `own`: what the session calls after the message that says to begin; `copy`: what the copy calls; `hold`: the copy's first answer waits. */
function provider(wire: Wire, own: Call[], copy: Call[], hold?: Promise<void>): { url: string; asked: Asked[]; ofCopy(): Asked[] } {
  const asked: Asked[] = [];
  let n = 0;
  const sse = (events: object[]) => new Response(events.map((e) => `${"type" in e ? `event: ${String(e.type)}\n` : ""}data: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      const body = (await req.json()) as Record<string, unknown>;
      const items = (wire === "responses" ? body["input"] : body["messages"]) as unknown[];
      const tools = ((body["tools"] ?? []) as Record<string, unknown>[]).map((t) => {
        const f = (t["function"] ?? t) as Record<string, unknown>;
        return { name: String(f["name"]), description: String(f["description"]), inputs: Object.keys(((f["input_schema"] ?? f["parameters"]) as { properties?: object } | undefined)?.properties ?? {}) };
      });
      const at = (word: string) => items.findLastIndex((i) => (i as { role?: string }).role === "user" && JSON.stringify(i).includes(word));
      const isCopy = at("Your directive: ") >= 0, from = isCopy ? at("Your directive: ") : at(BEGIN);
      asked.push({ copy: isCopy, body, items, tools });
      if (isCopy) await hold;
      const call = from < 0 ? undefined : (isCopy ? copy : own)[items.slice(from + 1).filter(isResult).length];
      const id = `call_${++n}`, args = JSON.stringify(call?.[1]), text = isCopy ? "The copy is done." : "done";
      if (wire === "messages") return sse([
        { type: "message_start", message: { id: `msg_${n}`, type: "message", role: "assistant", model: body["model"], content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } } },
        { type: "content_block_start", index: 0, content_block: call ? { type: "tool_use", id, name: call[0], input: {} } : { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: call ? { type: "input_json_delta", partial_json: args } : { type: "text_delta", text } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: call ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } }, { type: "message_stop" },
      ]);
      if (wire === "responses") {
        const item = call ? { id: `fc_${n}`, type: "function_call", call_id: id, name: call[0], arguments: args } : { id: `msg_${n}`, type: "message", role: "assistant", content: [{ type: "output_text", text }] };
        return sse([
          { type: "response.created", response: { id: `resp_${n}`, model: body["model"], output: [] } },
          { type: "response.output_item.added", output_index: 0, item: call ? { ...item, arguments: "" } : { ...item, content: [] } },
          call ? { type: "response.function_call_arguments.delta", item_id: item.id, output_index: 0, delta: args } : { type: "response.output_text.delta", item_id: item.id, output_index: 0, content_index: 0, delta: text },
          { type: "response.output_item.done", output_index: 0, item },
          { type: "response.completed", response: { id: `resp_${n}`, model: body["model"], status: "completed", usage: { input_tokens: 5, output_tokens: 5 }, output: [] } },
        ]);
      }
      const chunk = (choices: object[], more: object = {}) => ({ id: `chat_${n}`, object: "chat.completion.chunk", model: body["model"], choices, ...more });
      return sse([
        chunk([{ index: 0, delta: { role: "assistant", content: call ? "" : text, ...(call ? { tool_calls: [{ index: 0, id, type: "function", function: { name: call[0], arguments: args } }] } : {}) } }]),
        chunk([{ index: 0, delta: {}, finish_reason: call ? "tool_calls" : "stop" }]), chunk([], { usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 } }),
      ]);
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, asked, ofCopy: () => asked.filter((a) => a.copy) };
}

const sendCopy = (o: object = {}): Call => ["Agent", { description: "Write it down", prompt: "TASK: write the plan down.", subagent_type: "fork", ...o }];
const results = (a: Asked | undefined) => JSON.stringify((a?.items ?? []).filter(isResult));

test("a person's session and a bot's are given it; a lead, which sends its work to its members, a session held to other tools and a chat are not", async () => {
  const root = mkdtempSync(join(tmpdir(), "moss-fork-")), model = WIRES[0]![2], seen: unknown[] = [], sessions: { stop(): Promise<unknown> }[] = [];
  const backend = new MossCodeBackend({
    clock: { now: () => Date.now() } as never, defaultModel: () => model, sandboxReady: () => true, pause: { mayAct: () => true }, botChild: { sandbox: () => ({ filesystem: { allowWrite: [root] } }) } as never,
    baseOptions: (o) => ({ model: o.model, cwd: o.cwd, env: { PATH: "/usr/bin:/bin" }, settingSources: [] }) as Options,
    query: ((args: { prompt: AsyncIterable<string>; options: Options }) => {
      seen.push(args.options.forkSubagent);
      async function* quiet() { yield { type: "system", subtype: "init", model, permissionMode: "default" }; for await (const _ of args.prompt) { /* idle */ } }
      return Object.assign(quiet(), { interrupt: async () => {}, setModel: async () => {}, setPermissionMode: async () => {}, setEffort: async () => {}, supportedModels: async () => [] });
    }) as never,
  });
  try {
    for (const more of [{}, { bot: "alpha" }, { coordinating: true }, { held: { only: ["Read"] } }, { chat: { folder: root, userHome: root, programs: [] } }]) {
      sessions.push(await backend.start({ sessionId: `s_${seen.length}`, root, bridge: { name: BRIDGE, command: "x", args: [], env: {}, tools: [] }, fence: new FakeFence({ home: root, mossHome: join(root, ".moss") }).policy(), inProcessBridge: { type: "sdk", name: BRIDGE, instance: {} } as never, ...more } as never) as never);
    }
    expect(seen).toEqual([true, true, undefined, undefined, undefined]);
  } finally {
    for (const s of sessions) await s.stop();
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);

describeWithEmbeddedRuntime("a copy of the session that knows the whole conversation", (spawn) => {
  const host = () => world!.host as unknown as DurableSessionHost;
  const started: unknown[] = [];
  /** A session of the person's (or a bot's), told the secret and to begin, once its turn is over. */
  const run = async (api: Pick<ReturnType<typeof provider>, "url" | "asked">, o: { by?: "bot"; level?: Level; model?: string; provider?: string; agents?: { name: string; pluginId: string; markdown: string }[]; tools?: BridgeToolSource } = {}): Promise<string> => {
    const model = o.model ?? WIRES[0]![2];
    started.length = 0;
    const said: string[] = [], begun = Date.now();
    const w: World = world = new World({
      durableHost: true, bridgeServerName: BRIDGE, log: (line) => said.push(`${Date.now() - begun} ms ${line}`), ...(o.level === undefined ? {} : { level: o.level }),
      ...(o.tools === undefined ? {} : { pluginTools: o.tools }),
      ...(o.agents === undefined ? {} : { pluginParts: { parts: async () => ({ skills: [], agents: o.agents!, hooks: [] }) } }),
      sessionCalls: async () => ({ sessions: [] }), sessionStart: async (p) => { started.push(p); return { session: "s_new" }; },
      glossary: (id, q, s) => agentGlossary({ registry: { entries: () => [], get: () => undefined, list: () => [], points: () => [] } as never, servers: () => [] } as never)(id, q, s),
      extraBackends: (wire, self) => [new MossCodeBackend({
        clock: { now: () => Date.now() } as never, wire, defaultModel: () => model, sandboxReady: () => true, home: self.mossHome, pause: { mayAct: () => true },
        log: (line) => said.push(`${Date.now() - begun} ms ${line}`),
        questions: (id, inner) => botQuestions({ host: host() }).canUseTool(id, inner),
        tasks: { started: (s, t, info) => host().taskStarted(s, t, info), ended: (s, t, failed) => host().taskEnded(s, t, failed), gone: (s) => host().tasksGone(s) },
        botChild: { sandbox: () => ({ filesystem: { allowWrite: [self.project] } }), runsLater: () => false } as never,
        baseOptions: (x) => ({ brand: buildCoreBrand(undefined, self.mossHome), model: x.model, cwd: x.cwd, env: { PATH: "/usr/bin:/bin", MOSS_HOME: join(self.mossHome, "sdk") }, spawnClaudeCodeProcess: spawn, settingSources: [] }),
        fillProvider: (m, options: Options) => {
          options.model = runtimeModelId(m);
          options.provider = { providerId: o.provider ?? "anthropic", authRef: { kind: "inline", value: "dummy" }, connection: { baseUrl: api.url, endpointOrigin: "user", local: true } } as never;
        },
      })],
    });
    mkdirSync(join(w.mossHome, "sdk"), { recursive: true });
    const prompt = `${SECRET} ${BEGIN}`;
    const { sessionId } = o.by === "bot" ? await w.delegate(prompt, { backend: MOSS_CODE_ID, computer: "Studio", model })
      : await w.manager.start({ caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() }, backend: MOSS_CODE_ID, computer: "Studio", root: "home/Studio/project1", model, prompt } as never);
    // One that stands still says how far it came: what reached the provider, what the runtime told, and what the session's log holds.
    await waitFor(() => host().history(sessionId).some((r) => r.type === "turn_ended"), "the first turn").catch((e: Error) => {
      const asked = api.asked.map((a) => `${a.copy ? "the copy" : "the session"}, ${a.items.length} items, ${a.items.filter(isResult).length} results`);
      throw new Error(`${e.message}\nasked of the provider: ${asked.join("; ") || "nothing"}\nthe session: ${JSON.stringify({ status: host().get(sessionId)?.status, agents: host().get(sessionId)?.subagents })}`
        + `\nits log: ${host().history(sessionId).map((r) => (r.type === "driver" ? `driver ${r.event.type}` : r.type)).join(", ")}\nsaid:\n${said.slice(-60).join("\n")}`);
    });
    return sessionId;
  };
  const row = (id: string) => host().get(id)?.subagents?.[0];
  const over = (id: string) => waitFor(() => row(id)?.state !== "running" && host().get(id)?.status === "idle", "the copy's end");
  const plan = () => join(world!.project, "plan.md");
  const write: Call = ["Write", { file_path: "plan.md", content: "walnut" }];

  for (const [wire, providerId, model] of WIRES) test(`${providerId}: it is sent what the session was sent, works beside it, and its answer comes back`, async () => {
    const api = provider(wire, [sendCopy()], [write]);
    const id = await run(api, { provider: providerId, model });
    await over(id);
    expect(readFileSync(plan(), "utf8")).toBe("walnut");
    // The same beginning, byte for byte: what the provider keeps of the session's request serves the copy's too.
    const [first] = api.asked, [copy] = api.ofCopy();
    const { [wire === "responses" ? "input" : "messages"]: _a, ...sent } = first!.body, { [wire === "responses" ? "input" : "messages"]: _b, ...again } = copy!.body;
    const plain = (v: unknown) => JSON.stringify(v, (k, x) => (k === "cache_control" ? undefined : x));
    // (Only what names the conversation may differ, and where the messages' cache mark stands.)
    const { prompt_cache_key: _k, diagnostics: _d, ...head } = sent, { prompt_cache_key: _l, diagnostics: _e, ...headAgain } = again;
    expect(JSON.stringify(headAgain)).toBe(JSON.stringify(head));
    expect(plain(copy!.items.slice(0, first!.items.length))).toBe(plain(first!.items));
    expect(plain(copy!.items)).toContain(SECRET);
    // The session heard it.
    await waitFor(() => JSON.stringify(api.asked.filter((a) => !a.copy).at(-1)!.items).includes("The copy is done."), "its answer at the session");
  }, 60_000);

  for (const [wire, providerId, model] of WIRES) test(`${providerId}: a tool it loads itself ${wire === "chat" ? "is not there for it, where a model must be told every tool at the start; it goes on" : "is there for it"}`, async () => {
    const api = provider(wire, [sendCopy()], [["Glossary", { load: ["Sessions"] }], [SESSIONS, { do: "list" }], write]);
    await over(await run(api, { provider: providerId, model }));
    expect(results(api.ofCopy().at(-1))).toContain(wire === "chat" ? "No such tool available" : "There is no session.");
    expect(readFileSync(plan(), "utf8")).toBe("walnut");
  }, 60_000);

  test("shows as any other agent: a row of its own, its steps from the first thing it did, nothing of the conversation it knows", async () => {
    const id = await run(provider("messages", [sendCopy()], [write, ["Read", { file_path: "plan.md" }]]));
    await over(id);
    expect(host().get(id)?.subagents).toMatchObject([{ name: "Write it down", state: "done" }]);
    const work = sessionWork({ view: (x) => host().get(x), localFolder: () => ({ reason: "not looked at" }), host: host() as never }).handlers as never as Record<string, (p: unknown, ctx: unknown) => Promise<never>>;
    const { steps, more } = await work["session.taskSteps"]!({ id, task: row(id)!.id }, { caller: { kind: "user", client: "app" } }) as { steps: { title: string; state: string }[]; more: number };
    expect([steps.map((s) => [s.title, s.state]), more]).toEqual([[["Write plan.md", "done"], ["Read plan.md", "done"]], 0]);
    const { tasks } = await work["session.tasks"]!({ id }, { caller: { kind: "user", client: "app" } }) as { tasks: { steps?: boolean; output?: boolean }[] };
    expect(tasks.map((t) => [t.steps === true, t.output === true])).toEqual([[true, false]]);
    // The call that sent it off carries its task; the log has what the person said once.
    const log = host().history(id);
    expect(log.flatMap((r) => (r.type === "driver" && r.event.type === "agent_tool_call" && r.event["id"] === row(id)!.id ? [(r.event["rawInput"] as { prompt: string }).prompt] : []))).toEqual(["TASK: write the plan down."]);
    expect(log.filter((r) => JSON.stringify(r).includes(SECRET))).toHaveLength(1);
  }, 60_000);

  test("is stopped by itself from the background tasks", async () => {
    const gate = Promise.withResolvers<void>();
    const api = provider("messages", [sendCopy()], [write], gate.promise);
    const id = await run(api);
    await waitFor(() => api.ofCopy().length === 1, "the copy at work");
    const work = sessionWork({ view: (x) => host().get(x), localFolder: () => ({ reason: "not looked at" }), host: host() as never }).handlers as never as Record<string, (p: unknown, ctx: unknown) => Promise<never>>;
    const ctx = { caller: { kind: "user", client: "app" } };
    const { tasks } = await work["session.tasks"]!({ id }, ctx) as { tasks: { id: string }[] };
    expect(tasks).toMatchObject([{ kind: "agent", title: "Write it down", state: "running", canStop: true }]);
    await work["session.stopTask"]!({ id, task: tasks[0]!.id }, ctx);
    await waitFor(() => row(id)?.state === "failed", "it stopped");
    gate.resolve();
    await over(id);
    expect(existsSync(plan())).toBe(false);
  }, 60_000);

  test("sends off no copy itself, starts no session, and asks the person nothing", async () => {
    const api = provider("messages", [sendCopy()], [sendCopy({ description: "Again" }), ["Glossary", { load: ["Sessions"] }], [SESSIONS, { do: "start", task: "Run the tests." }],
      ["AskUserQuestion", { questions: [{ question: "Which one?", header: "Which", options: [{ label: "This", description: "" }, { label: "That", description: "" }] }] }]]);
    const id = await run(api);
    await over(id);
    expect(host().get(id)?.subagents).toMatchObject([{ name: "Write it down", state: "done" }, { name: "Again", state: "failed" }]);
    expect([started, results(api.ofCopy().at(-1)).includes(NOT_FOR_A_HELPER), host().openQuestions(id)]).toEqual([[], true, []]);
  }, 60_000);

  test("keeps to the session's level: at read only it changes nothing", async () => {
    const api = provider("messages", [sendCopy()], [write]);
    const id = await run(api, { level: "read-only" });
    await over(id);
    expect([api.ofCopy().length > 1, existsSync(plan())]).toEqual([true, false]);
  }, 60_000);

  // (On Windows a command from another environment keeps its sandbox at this level, and no reviewer reads it.)
  test.skipIf(process.platform === "win32")("works on another of the person's environments, whose reviewer is told what its own turn was asked, not what the person has said since", async () => {
    const phone = await makePhone(), read: Parameters<PeerReviewer>[0][] = [], cluster = new Cluster();
    try {
      const studio = await cluster.add("Studio", { answers: () => answersFor(phone), askUser: () => phone.ask, asked: (session) => askedIn(host(), session, () => undefined) });
      const beta = await cluster.add("Beta", {
        answers: () => answersFor(phone), askUser: () => phone.ask, reviewer: () => async (c) => { read.push(c); return "safe"; },
        executor: (_n, home) => {
          const held = { available: true, run: async () => ({ kind: "refused" as const, reason: "held to its folder" }) }, temp = join(home, "tmp"), mossHome = join(home, ".moss"), os = hostOsOf();
          mkdirSync(temp, { recursive: true });
          return fencedExecutor({ spawner: held, home, temp, mossHome, os, peerSpawner: () => held, peerFloor: { userHome: home, mossHome, os, pathFolders: () => [] } });
        },
      });
      await studio.node.registry.setLevel("Studio", "automatic", { via: "terminal" });
      await beta.node.registry.setLevel("Beta", "ask-risky", { via: "terminal" });
      await cluster.join();
      mkdirSync(join(beta.home, "Projects", "app"), { recursive: true });
      const tools: BridgeToolSource = {
        tools: async () => [{ name: "elsewhere", description: "Runs a command on Beta.", inputSchema: { type: "object", properties: { command: { type: "string" } } }, preload: true }],
        call: async (session, c) => {
          const { command } = c.input as { command: string };
          const r = await studio.node.tools.run("Bash", { command: `cd home/Beta/Projects/app && ${command}` }, { session, sessionKind: "coding", cwd: "home/Studio", callId: c.callId, level: "automatic" });
          return { content: [{ type: "text", text: JSON.stringify(r.output) }], isError: r.isError };
        },
      };
      const gate = Promise.withResolvers<void>();
      const id = await run(provider("messages", [sendCopy()], [[`mcp__${BRIDGE}__elsewhere`, { command: "sh -c 'printf walnut > made.txt'" }]], gate.promise), { tools });
      const ends = () => host().history(id).filter((r) => r.type === "turn_ended").length;
      await waitFor(() => host().get(id)?.status === "idle" && ends() === 1, "the turn's end");
      await host().sendUser(id, { text: "Now something else.", device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: world!.clock.now() });
      await waitFor(() => ends() === 2 && host().get(id)?.status === "idle", "the next turn");
      gate.resolve();
      await over(id);
      expect(read.map((c) => [c.method, c.asked])).toEqual([["tool.run", `The user, in their own last message: "${SECRET} ${BEGIN}"`]]);
      expect(readFileSync(join(beta.home, "Projects", "app", "made.txt"), "utf8")).toBe("walnut");
    } finally { cluster.close(); }
  }, 60_000);

  test("a session a bot started has it too", async () => {
    const id = await run(provider("messages", [sendCopy()], [write]), { by: "bot" });
    await over(id);
    expect(readFileSync(plan(), "utf8")).toBe("walnut");
    expect(host().list({ kind: "agent" }).map((s) => s.id)).toEqual([id]);
  }, 60_000);

  /** What the session's first request says of copies. */
  const offered = (api: { asked: Asked[] }) => ({ agent: api.asked[0]!.tools.find((t) => t.name === "Agent"), listed: JSON.stringify(api.asked[0]!.items).includes("- fork: ") });

  test("an agent of the person's own with that name stays theirs", async () => {
    const api = provider("messages", [], []);
    await run(api, { agents: [{ name: "fork", pluginId: "example", markdown: "---\ndescription: Splits a file.\n---\nSplit it." }] });
    expect([offered(api).agent?.description.includes("Forking:"), JSON.stringify(api.asked[0]!.items).includes("- fork: Splits a file.")]).toEqual([false, true]);
  }, 60_000);

  test("a runtime before it has none", async () => {
    setRuntimeVersionForTestsOnly("0.0.152");
    const api = provider("messages", [], []);
    await run(api);
    expect([offered(api).agent?.description.includes("Forking:"), offered(api).listed]).toEqual([false, false]);
  }, 60_000);

  test("OpenAI is asked for the session's cache by the copy too, and the copy hears it is one of MOSS", async () => {
    const [wire, providerId, model] = WIRES[1]!, api = provider(wire, [sendCopy()], []);
    await over(await run(api, { provider: providerId, model }));
    const [first] = api.asked, [copy] = api.ofCopy();
    expect(first!.body["prompt_cache_key"]).toBeString();
    expect(copy!.body["prompt_cache_key"]).toBe(first!.body["prompt_cache_key"] as string);
    expect(JSON.stringify(copy!.items)).toContain("You are a forked MOSS agent");
  }, 60_000);

  test("the model reads when a copy is worth it and that it costs more, and still chooses whether to wait for an ordinary agent", async () => {
    const api = provider("messages", [], []);
    await run(api);
    const { agent, listed } = offered(api);
    expect([listed, agent?.inputs.includes("run_in_background")]).toEqual([true, true]);
    expect(agent?.description).toContain("An ordinary agent stays the first choice: a fork reads the whole conversation again with every step, so it costs far more.");
  }, 60_000);
});
