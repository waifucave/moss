// What a session of MOSS's own agent that a bot started may do by itself (the owner, 2026-12-25): it sends off agents as a person's coding session does, at
// its own level; it starts a session of its own, and asks the person, only once they have written into it themselves; and an agent it sent off does
// neither. The real runtime against a stand-in for the provider, which makes the calls a message names, one group (`CALL Tool {…}`) a step.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Options } from "@waifucave/clover-agent-sdk";
import type { Level } from "@waifucave/moss-protocol";
import { describeWithEmbeddedRuntime } from "../../../test/helpers/embedded-runtime";
import { botQuestions } from "../../bots/questions";
import { buildCoreBrand } from "../../runtime-sdk/brand";
import { runtimeModelId } from "../../runtime-sdk/model-tag";
import type { DurableSessionHost } from "../../sessions/durable-host";
import { NOT_BEFORE_THE_PERSON, NOT_FOR_A_HELPER } from "../bridge/sessions";
import { MOSS_CODE_ID, MossCodeBackend } from "../moss-code/backend";
import { agentGlossary } from "../plugin-reach";
import { waitFor, World } from "./world";

const MODEL = "anthropic/claude-opus-5-5", BRIDGE = "moss_testbridge", SESSIONS = `mcp__${BRIDGE}__Sessions`, ASK = "AskUserQuestion";
interface Said { role: string; content: string | { type?: string; text?: string; content?: unknown }[] }
let world: World | undefined;
let server: ReturnType<typeof Bun.serve> | undefined;
afterEach(async () => { await world?.close(); world = undefined; await server?.stop(true); server = undefined; });

const call = (tool: string, input: object) => `CALL ${tool} ${JSON.stringify(input)}`;
/** A message of several steps: each group of calls is made once the one before it has its results. */
const steps = (...groups: string[]) => groups.join("\nNEXT\n");
const load = (name: string) => call("Glossary", { load: [name] });
/** An agent sent off to do these steps, which its session waits for. */
const sendOff = (...groups: string[]) => call("Agent", { description: "Look at it", prompt: steps(...groups).replaceAll("CALL ", "DO "), subagent_type: "general-purpose", run_in_background: false });

/** The stand-in: `offered` is each request's tools, without those that wait to be loaded (`named` has them too), `results` what the calls answered. (An agent sent off reads its steps as `DO`.) */
function provider(): { url: string; offered: string[][]; named: string[]; results(): string } {
  const offered: string[][] = [], named: string[] = [], results = new Set<string>();
  let n = 0;
  server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      const body = (await req.json()) as { model: string; tools?: { name: string; defer_loading?: boolean }[]; messages: Said[] };
      offered.push((body.tools ?? []).filter((t) => t.defer_loading !== true).map((t) => t.name));
      named.push(...(body.tools ?? []).map((t) => t.name));
      const blocks = (m: Said) => (typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content);
      const text = (m: Said) => blocks(m).map((b) => b.text ?? "").join("\n");
      const answered = (m: Said) => m.role === "user" && blocks(m).some((b) => b.type === "tool_result");
      for (const m of body.messages) for (const b of blocks(m)) if (b.type === "tool_result") results.add(JSON.stringify(b.content));
      const at = body.messages.findLastIndex((m) => m.role === "user" && !answered(m) && /^(CALL|DO) /m.test(text(m)));
      // (What was said after the message with the calls, and is no result, ends them.)
      const over = at < 0 || body.messages.slice(at + 1).some((m) => m.role === "user" && !answered(m) && /<task-notification>|plain words/.test(text(m)));
      const group = over ? "" : text(body.messages[at]!).split("\nNEXT\n")[body.messages.slice(at + 1).filter(answered).length] ?? "";
      const calls = [...group.matchAll(/^(?:CALL|DO) (\w+) (\{.*\})$/gm)].map((m) => ({ name: m[1]!, input: m[2]! }));
      const said: [string, object][] = calls.length === 0
        ? [["content_block_start", { index: 0, content_block: { type: "text", text: "" } }], ["content_block_delta", { index: 0, delta: { type: "text_delta", text: "done" } }], ["content_block_stop", { index: 0 }]]
        : calls.flatMap((c, index): [string, object][] => [
          ["content_block_start", { index, content_block: { type: "tool_use", id: `toolu_${++n}`, name: c.name, input: {} } }],
          ["content_block_delta", { index, delta: { type: "input_json_delta", partial_json: c.input } }], ["content_block_stop", { index }],
        ]);
      const events: [string, object][] = [
        ["message_start", { message: { id: `msg_${++n}`, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } } }],
        ...said,
        ["message_delta", { delta: { stop_reason: calls.length === 0 ? "end_turn" : "tool_use", stop_sequence: null }, usage: { output_tokens: 5 } }], ["message_stop", {}],
      ];
      return new Response(events.map(([type, d]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, offered, named, results: () => [...results].join("\n") };
}

describeWithEmbeddedRuntime("a session a bot started", (spawn) => {
  const host = () => world!.host as unknown as DurableSessionHost;
  const ends = (id: string) => host().history(id).filter((r) => r.type === "turn_ended").length;
  /** Said to the session, and the turn that it starts. */
  const tell = async (id: string, by: "bot" | "person", text: string): Promise<void> => {
    const before = ends(id);
    if (by === "bot") await host().deliver(id, { from: "bot", bot: "alpha", session: "s_alpha", text });
    else await host().sendUser(id, { text, device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: world!.clock.now() });
    await waitFor(() => ends(id) === before + 1 && host().get(id)?.status === "idle", "the turn");
  };
  const started: { folder: string; by: { session: string; atMost: Level } }[] = [];
  const make = async (o: { level?: Level; url: string }): Promise<string> => {
    started.length = 0;
    const w: World = world = new World({
      durableHost: true, bridgeServerName: BRIDGE, ...(o.level === undefined ? {} : { level: o.level }),
      sessionCalls: async () => ({ sessions: host().list().filter((s) => s.kind === "coding") }),
      sessionStart: async (p, by) => {
        started.push({ folder: p.root, by });
        const { sessionId } = await w.manager.start({ caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() }, backend: p.backend, computer: p.computer, root: p.root, model: MODEL, prompt: "", by });
        return { session: sessionId };
      },
      glossary: (id, q, s) => agentGlossary({ registry: { entries: () => [], get: () => undefined, list: () => [], points: () => [] } as never, servers: () => [] } as never)(id, q, s),
      extraBackends: (wire, self) => [new MossCodeBackend({
        clock: { now: () => Date.now() } as never, wire, defaultModel: () => MODEL, sandboxReady: () => true, home: self.mossHome, pause: { mayAct: () => true },
        questions: (id, inner) => botQuestions({ host: host() }).canUseTool(id, inner),
        botChild: { sandbox: () => ({ filesystem: { allowWrite: [self.project] } }), runsLater: () => false } as never,
        baseOptions: (x) => ({ brand: buildCoreBrand(undefined, self.mossHome), model: x.model, cwd: x.cwd, env: { PATH: "/usr/bin:/bin", MOSS_HOME: join(self.mossHome, "sdk") }, spawnClaudeCodeProcess: spawn, settingSources: [] }),
        fillProvider: (model, options: Options) => {
          options.model = runtimeModelId(model);
          options.provider = { providerId: "anthropic", authRef: { kind: "inline", value: "dummy" }, connection: { baseUrl: o.url, endpointOrigin: "user", local: true } } as never;
        },
      })],
    });
    mkdirSync(join(w.mossHome, "sdk"), { recursive: true });
    const { sessionId } = await w.delegate("hello", { backend: MOSS_CODE_ID, computer: "Studio", model: MODEL });
    await waitFor(() => ends(sessionId) === 1, "the first turn");
    return sessionId;
  };
  const plan = () => join(world!.project, "plan.md");
  const write = () => call("Write", { file_path: plan(), content: "a plan" });

  test("sends off agents of its own as a person's session does; they work at its level and are none of the bot's agents", async () => {
    const api = provider(), id = await make({ url: api.url });
    await tell(id, "bot", sendOff(write()));
    expect(readFileSync(plan(), "utf8")).toBe("a plan");
    expect(host().get(id)?.subagents).toMatchObject([{ name: "Look at it", state: "done" }]);
    // "Agents at once" counts the bot's sessions: this one, still.
    expect(host().list({ kind: "agent" }).map((s) => s.id)).toEqual([id]);
  }, 60_000);

  test("follows its bot's level: set to read only, its agent changes nothing", async () => {
    const api = provider(), id = await make({ url: api.url });
    world!.changeLevel("read-only");
    await tell(id, "bot", sendOff(write()));
    expect([api.offered.length > 2, existsSync(plan())]).toEqual([true, false]);
  }, 60_000);

  test("looks into the other sessions, and starts one only once the person has written into it; that one stands under it, at most at its level, and reports back", async () => {
    const api = provider(), id = await make({ url: api.url, level: "accept-edits" });
    const start = call(SESSIONS, { do: "start", task: "Run the tests.", title: "Tests" });
    await tell(id, "bot", steps(load("Sessions"), call(SESSIONS, { do: "list" }), start));
    await tell(id, "bot", steps(call(SESSIONS, { do: "propose", task: "Run the tests.", title: "Tests" })));
    expect(started).toEqual([]);
    // (It waits for Glossary to load it.)
    expect([api.offered[0]!.includes(SESSIONS), api.named.includes(SESSIONS)]).toEqual([false, true]);
    expect(api.results()).toContain("There is no session.");
    expect(api.results()).toContain(NOT_BEFORE_THE_PERSON);

    await tell(id, "person", "plain words: do the tests on their own");
    const before = ends(id);
    await host().deliver(id, { from: "bot", bot: "alpha", session: "s_alpha", text: start });
    const made = await waitFor(() => host().list({ kind: "coding" })[0], "the new session");
    expect(started).toEqual([{ folder: "home/Studio/project1", by: { session: id, atMost: "accept-edits" } }]);
    expect([made.startedBy, made.level]).toEqual([{ kind: "session", session: id }, "accept-edits"]);
    // Its answer starts a turn of the one that started it.
    await waitFor(() => ends(id) === before + 2, "the report");
    expect(host().history(id).some((r) => r.type === "input" && r.input.from === "task-notification" && r.input.agent === made.id)).toBe(true);
  }, 60_000);

  test("an agent it sent off starts no session, when the person has written too", async () => {
    const api = provider(), id = await make({ url: api.url });
    await tell(id, "person", sendOff(load("Sessions"), call(SESSIONS, { do: "list" }), call(SESSIONS, { do: "start", task: "Run the tests." })));
    expect([started, api.results().includes("There is no session."), api.results().includes(NOT_FOR_A_HELPER)]).toEqual([[], true, true]);
  }, 60_000);

  test("has no question to the person before they wrote, not after a message of its bot either; then Glossary finds and loads it, never for an agent it sent off", async () => {
    const api = provider(), id = await make({ url: api.url });
    const find = call("Glossary", { query: "ask the user a question" });
    const question = call(ASK, { questions: [{ question: "Which one?", header: "Which", options: [{ label: "This", description: "" }, { label: "That", description: "" }] }] });
    await tell(id, "bot", steps(find, load(ASK), question));
    expect([api.named.includes(ASK), api.results().includes("Ask the user a question and wait"), host().openQuestions(id)]).toEqual([false, false, []]);

    // Not in its list yet: found, and loaded for this turn on.
    const from = api.offered.length;
    await tell(id, "person", steps(find, load(ASK)));
    expect(api.offered[from]).not.toContain(ASK);
    expect(api.results()).toContain("Ask the user a question and wait");
    const before = ends(id);
    await host().deliver(id, { from: "bot", bot: "alpha", session: "s_alpha", text: question });
    const asked = await waitFor(() => host().openQuestions(id)[0], "the question");
    expect(asked.questions).toMatchObject([{ question: "Which one?" }]);
    await host().interrupt(id, { by: "user" });
    await waitFor(() => ends(id) === before + 1, "the turn");

    const helper = api.offered.length;
    await tell(id, "person", sendOff(load(ASK), question));
    expect(host().openQuestions(id)).toEqual([]);
    expect(api.offered.slice(helper).filter((tools) => !tools.includes(ASK)).length).toBeGreaterThan(0);
  }, 60_000);
});
