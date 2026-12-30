// A session that begins with the whole conversation of the one whose agent starts or proposes it (begins-knowing.ts): over the real manager and the real
// session host, with another program's agent (scripted) and with MOSS's own on the embedded runtime, before a stand-in for the provider.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Options } from "@waifucave/clover-agent-sdk";
import { describeWithEmbeddedRuntime } from "../../../test/helpers/embedded-runtime";
import { WELL_BEHAVED_QUIRKS } from "../../contracts/fakes/agent-backend";
import type { AgentQuirks } from "../../contracts/agent-backend";
import { buildCoreBrand } from "../../runtime-sdk/brand";
import { runtimeModelId } from "../../runtime-sdk/model-tag";
import type { DurableSessionHost } from "../../sessions/durable-host";
import { SessionProposals } from "../../sessions/proposals";
import type { StartsSession } from "../../approvals/bot-check";
import { cantKnow, knowingRecord, OR_THE_TASK } from "../begins-knowing";
import { REPORTS, type SessionStart } from "../bridge/sessions";
import type { StartedFor } from "../manager";
import { MOSS_CODE_ID, MossCodeBackend } from "../moss-code/backend";
import { agentGlossary } from "../plugin-reach";
import { readAgentRecord } from "../records";
import { StartPlaces } from "../places";
import { agentMethods } from "../rpc";
import { startRefusal, STARTS_IN_A_ROW, startsBehind } from "../start-chain";
import { ALLOWS_SENDS, waitFor, World, type WorldOptions } from "./world";

setDefaultTimeout(60_000);
let world: World | undefined, server: ReturnType<typeof Bun.serve> | undefined;
afterEach(async () => { await world?.close(); world = undefined; await server?.stop(true); server = undefined; });

const forks = (fork: AgentQuirks["sessions"]["fork"]): AgentQuirks => ({ ...WELL_BEHAVED_QUIRKS, sessions: { ...WELL_BEHAVED_QUIRKS.sessions, ...(fork === undefined ? {} : { fork }) } });

function make(o: WorldOptions = {}) {
  const judged: StartsSession[] = [];
  const begin = async ({ title, copyOf, worktree: _tree, ...p }: SessionStart, prompt: string, by?: StartedFor) => {
    const r = await world!.manager.start({
      caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() }, ...p, prompt, visual: true,
      ...(title === undefined ? {} : { title }), ...(by === undefined ? {} : { by }), ...(copyOf === undefined ? {} : { copyOf }),
    });
    return { session: r.sessionId };
  };
  const w = world = new World({
    durableHost: true, namedHost: true, warmStart: false, quirks: forks({ point: "air" }), sessionCalls: async () => ({ sessions: [] }), sessionStart: (p, by) => begin(p, "", by),
    proposals: () => proposals, pluginTools: { ...ALLOWS_SENDS, judge: async (_s, _c, call) => { if (call.startsSession !== undefined) judged.push(call.startsSession); return { allowed: true }; } }, ...o,
  });
  const host = w.host as unknown as DurableSessionHost;
  const proposals = new SessionProposals({ host: () => host, start: (p, task) => begin(p, task) });
  const turns = (id: string) => host.history(id).filter((r) => r.type === "turn_ended").length;
  const idle = (id: string, n: number) => waitFor(() => (turns(id) >= n && host.get(id)?.status === "idle") || undefined, `${n} turn(s) of ${id}`);
  const start = async (prompt: string, more: object = {}) => {
    const { sessionId } = await w.manager.start({ caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() }, backend: "fake", root: "home/Studio/project1", prompt, visual: true, ...more });
    await idle(sessionId, 1);
    return sessionId;
  };
  const say = (id: string, text: string) => host.sendUser(id, { text, device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now() });
  const sessions = async (id: string, input: object) => { const r = await w.manager.bridgeHandlers().call(id, { callId: crypto.randomUUID(), tool: "Sessions", input }); return [r.isError, (r.content[0] as { text: string }).text] as const; };
  /** The one it started. */
  const begun = (text: string) => { const id = /^Session (\S+) works on it now/.exec(text)?.[1]; if (id === undefined) throw new Error(`no session was begun: ${text}`); return id; };
  return { w, host, proposals, judged, idle, start, say, sessions, begun };
}

describe("another program's agent", () => {
  const SCRIPT = { script: [[{ say: "The table is oak." }]] };

  test("the session begins on a copy of the conversation, with an empty log of its own, and is told who began it and its task, once", async () => {
    const t = make(SCRIPT);
    const id = await t.start("Which wood?");
    t.host.organize(id, { title: "The table" });
    const sid = readAgentRecord(t.w.mossHome, id)!.agentSessionId!, before = t.host.history(id).length;
    const [isError, text] = await t.sessions(id, { do: "start", begin_with: "conversation", task: "Write the wood into the list." });
    expect([isError, text]).toEqual([false, expect.stringContaining("and knows this conversation up to here")]);
    const made = t.begun(text);
    await t.idle(made, 1);
    expect(t.host.get(made)).toMatchObject({ kind: "coding", branchOf: id, startedBy: { kind: "session", session: id }, root: "home/Studio/project1", backend: "fake" });
    // Of the first session's conversation nothing stands in it: no message, no card, nothing that waits.
    expect(JSON.stringify(t.host.history(made))).not.toContain("Which wood?");
    const began = t.w.report("session").filter((r) => r["how"] === "fork");
    expect([began.length, began[0]!["from"]]).toEqual([1, sid]);
    const heard = t.w.report("prompt").map((r) => String(r["text"])).find((p) => p.includes("Write the wood into the list."))!;
    for (const part of [`by the session "The table" (${id})`, "Don't answer what was last said in it", "none of them is yours", "You work in the same folder", REPORTS]) expect(heard).toContain(part);
    expect(heard.indexOf("Your task is only this:")).toBeLessThan(heard.indexOf("Write the wood into the list."));
    await t.say(made, "And the legs?");
    await t.idle(made, 2);
    // The person's words reach it as they are, once. (The report on its first turn reaches the other session around then, before or after.)
    expect(t.w.report("prompt").map((r) => String(r["text"])).filter((p) => p.includes("And the legs?"))).toEqual(["And the legs?"]);
    // The first one keeps its own, and hears what came of it.
    expect(readAgentRecord(t.w.mossHome, id)!.agentSessionId).toBe(sid);
    await waitFor(() => t.host.history(id).length > before || undefined, "the report");
    expect(t.judged).toEqual([{ folder: "home/Studio/project1", agent: "fake", knows: true }]);
  });

  test("with the task alone it is as before: a session of its own that knows nothing", async () => {
    const t = make(SCRIPT);
    const id = await t.start("Which wood?");
    for (const [n, more] of [{}, { begin_with: "task" }].entries()) {
      const made = t.begun((await t.sessions(id, { do: "start", task: "Count the chairs.", ...more }))[1]);
      await t.idle(made, 1);
      expect(t.host.get(made)!.branchOf).toBeUndefined();
      const tasks = t.w.report("prompt").map((r) => String(r["text"])).filter((p) => p.includes("Count the chairs.") && p.includes(REPORTS));
      expect([tasks.length, tasks.at(-1)!.includes("This is a new session")]).toEqual([n + 1, false]);
      // Its report has its turn in the first session, whose agent goes on after it: the next call is that agent's.
      await t.idle(id, n + 2);
    }
    expect(t.w.report("session").filter((r) => r["how"] === "fork")).toEqual([]);
    expect(t.judged.map((j) => j.knows)).toEqual([undefined, undefined]);
    const [isError, text] = await t.sessions(id, { do: "start", task: "x", begin_with: "all" });
    expect([isError, text]).toEqual([true, 'begin_with is "task" or "conversation".']);
  });

  test("sessions start one another eight times in a row without the person, and once more after they wrote into the chain; what they write each other isn't counted", async () => {
    const t = make(SCRIPT), chain = [await t.start("Which wood?")];
    for (let n = 1; n <= STARTS_IN_A_ROW; n++) {
      chain.push(t.begun((await t.sessions(chain.at(-1)!, { do: "start", task: `Step ${n}.` }))[1]));
      await t.idle(chain.at(-1)!, 1);
    }
    const last = chain.at(-1)!;
    expect(chain.map((id) => startsBehind(t.host, id))).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    for (let n = 1; n <= 12; n++) { await t.host.deliver(chain[2]!, { from: "session", session: last, text: `Word ${n}.` }); await t.idle(chain[2]!, n + 2); }
    expect(startsBehind(t.host, chain[2]!)).toBe(2);
    expect(await t.sessions(last, { do: "start", task: "Step 9." })).toEqual([true, startRefusal]);
    await t.say(last, "Go on.");
    await t.idle(last, 2);
    expect((await t.sessions(last, { do: "start", task: "Step 9." }))[0]).toBe(false);
  }, 120_000);

  test("another model takes the conversation too", async () => {
    const t = make(SCRIPT);
    const id = await t.start("Which wood?");
    const made = t.begun((await t.sessions(id, { do: "start", begin_with: "conversation", task: "Go on.", model: "fake-model-b" }))[1]);
    await t.idle(made, 1);
    expect([t.host.get(made)!.model, t.w.report("session").filter((r) => r["how"] === "fork").length]).toEqual(["fake-model-b", 1]);
  });

  test("proposed, the card says it, and the person's Start begins it with the conversation as it is then, as their own session", async () => {
    const t = make(SCRIPT);
    const id = await t.start("Which wood?");
    expect((await t.sessions(id, { do: "propose", begin_with: "conversation", title: "The list", task: "Write the wood into the list." }))[0]).toBe(false);
    const [p] = t.proposals.of(id);
    expect(p).toMatchObject({ state: "open", conversation: true });
    const { session } = await t.proposals.answer(id, p!.proposal, true);
    await t.idle(session!, 1);
    expect(t.host.get(session!)).toMatchObject({ branchOf: id, startedBy: { kind: "user" }, title: "The list" });
    expect(t.w.report("prompt").map((r) => String(r["text"])).find((x) => x.includes("Write the wood into the list."))).toContain("by the user, as ");
    // One that knows only its task says nothing of the conversation.
    await t.sessions(id, { do: "propose", title: "Chairs", task: "Count the chairs." });
    expect(t.proposals.of(id).at(-1)!.conversation).toBeUndefined();
  });

  test("one that can't copy a conversation says so in one sentence, before anything is asked or made", async () => {
    const t = make({ ...SCRIPT, quirks: forks(undefined) });
    const id = await t.start("Which wood?"), had = t.host.list().length;
    for (const doing of [{ do: "start" }, { do: "propose", title: "The list" }]) {
      const [isError, text] = await t.sessions(id, { ...doing, begin_with: "conversation", task: "Go on." });
      expect([isError, text.endsWith(`can't copy a conversation. ${OR_THE_TASK}`)]).toEqual([true, true]);
    }
    expect([t.host.list().length, t.judged, t.proposals.of(id)]).toEqual([had, [], []]);
  });
});

describe("in a worktree of its own, through the person's start", () => {
  const git = (dir: string, ...args: string[]): void => {
    const r = Bun.spawnSync(["git", ...args], { cwd: dir, env: { PATH: process.env.PATH ?? "", HOME: dir, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t.invalid" } });
    if (r.exitCode !== 0) throw new Error(r.stderr.toString());
  };
  const starting = async (fork: AgentQuirks["sessions"]["fork"]) => {
    const t = make({ script: [[{ say: "The table is oak." }]], quirks: forks(fork) }), places = new StartPlaces({ self: () => t.w.computer, userHome: t.w.userHome, startRoot: (r) => t.w.manager.startRoot(r) });
    git(t.w.project, "init", "-q");
    writeFileSync(join(t.w.project, "a.txt"), "a");
    git(t.w.project, "add", ".");
    git(t.w.project, "commit", "-qm", "a");
    const asked: string[] = [];
    const methods = agentMethods({
      manager: t.w.manager, backends: () => [t.w.backend], computer: t.w.computer, localDevice: () => "d_user",
      place: () => ({ elsewhere: (c: string) => c !== t.w.computer, makes: () => {}, ask: async (_c: string, call: string, p: { root: string; branch: string }) => { asked.push(call); return call === "worktree.make" ? places.makeWorktree(p.root) : places.dropWorktree(p); } }) as never,
    });
    const id = await t.start("Which wood?");
    const go = (more: object = {}) => methods["agent.start"]!({ backend: "fake", computer: t.w.computer, root: "home/Studio/project1", worktree: {}, prompt: "Write it down.", ...more }, { caller: { kind: "user", client: "app" }, named: {}, copyOf: id }) as Promise<{ session: string }>;
    return { ...t, id, go, asked };
  };

  test("it knows the conversation, works in the worktree and is told so", async () => {
    const t = await starting({ point: "air" });
    const { session } = await t.go();
    await t.idle(session, 1);
    expect(t.host.get(session)!.root).toContain("/worktrees/");
    expect(t.host.get(session)!.branchOf).toBe(t.id);
    const heard = t.w.report("prompt").map((r) => String(r["text"])).find((p) => p.includes("Write it down."))!;
    expect(heard).toContain("a git worktree made from the last commit");
    expect(heard).not.toContain("You work in the same folder");
  });

  test("an agent that takes it along in its own folder only, and another environment: refused, and no worktree is made", async () => {
    const t = await starting({}), had = t.host.list().length;
    await expect(t.go()).rejects.toThrow("in the same folder only");
    await expect(t.go({ computer: "Laptop", root: "home/Laptop/project1" })).rejects.toThrow("can't start on Laptop");
    expect([t.asked, t.host.list().length]).toEqual([[], had]);
  });
});

test("where it can't be, one sentence says why", () => {
  const view = { id: "s_1", kind: "coding", computer: "Studio", root: "home/Studio/shop", backend: "claude-code", status: "idle", startedAt: 1, updatedAt: 1 } as never as Parameters<typeof cantKnow>[0];
  const agent = { name: "Claude Code", agentSession: "a1" }, start = { backend: "claude-code", computer: "Studio", root: "home/Studio/shop" };
  const why = (o: { view?: object; agent?: typeof agent | { name: string }; can?: Parameters<typeof cantKnow>[2]; start?: object }) => cantKnow({ ...view!, ...o.view } as never, o.agent ?? agent, o.can ?? { branches: "answer" }, { ...start, ...o.start }, "Studio", (id) => (id === "codex" ? "Codex" : id));
  expect(why({})).toBeUndefined();
  expect(why({ start: { root: "home/Studio/other", worktree: {} } })).toBeUndefined();
  expect(why({ start: { backend: "codex" } })).toBe("Codex can't take over Claude Code's conversation.");
  expect(why({ start: { computer: "Laptop" } })).toBe("This conversation is on Studio, so a session that begins with it can't start on Laptop.");
  expect(why({ can: { branches: "end" }, start: { worktree: {} } })).toBe("Claude Code takes a conversation along in the same folder only.");
  expect(why({ can: { branches: "end" } })).toBeUndefined();
  for (const o of [{ view: { kind: "bot", bot: "alpha" } }, { view: { private: true } }, { view: { sideOf: "s_0" } }, { agent: { name: "Claude Code" } }, { can: {} }]) expect(why(o)).toMatch(/^[^.]+\.$/);
});

test("of the first session's record goes along what its requests begin with and what it was held to; nothing that was open in it", () => {
  const was = { v: 1 as const, sessionId: "s_1", backend: "moss-code", computer: "Studio", root: "home/Studio/shop", startedAt: 1, agentSessionId: "a1", heard: true, bridge: "moss_0123456789abcdef", style: "Brief", level: "ask" as const, chosen: "ask" as const, gaveUp: "a0", wentBack: true as const, rootWas: "home/Studio/old", bot: "alpha", parent: "s_0", held: { only: ["Read"] } as never };
  expect(knowingRecord(was, "a2", "Hear this.")).toEqual({ bridge: "moss_0123456789abcdef", style: "Brief", held: { only: ["Read"] } as never, first: "Hear this.", agentSessionId: "a2", heard: true, cacheOf: "a1" });
  // A copy of a copy asks for the cache the first one filled.
  expect(knowingRecord({ ...was, cacheOf: "a0" }, "a2", "").cacheOf).toBe("a0");
  expect(knowingRecord(was, undefined, "")).toEqual({ bridge: "moss_0123456789abcdef", style: "Brief", held: { only: ["Read"] } as never, first: "", fork: { from: "a1" } });
});

const BRIDGE = "moss_testbridge", SECRET = "The secret word is walnut.", BEGIN = "Begin now.", TASK = "TASK: say the word.";
type Call = [tool: string, input: object];
interface Asked { body: Record<string, unknown>; items: unknown[] }
const isResult = (item: unknown): boolean => {
  const i = item as { type?: string; content?: unknown };
  return i.type === "function_call_output" || (Array.isArray(i.content) && i.content.some((b) => (b as { type?: string }).type === "tool_result"));
};

/** A provider that makes the calls of `own` one a step after the message that says to begin, and answers everything else with words. */
function provider(wire: "messages" | "responses", own: Call[]): { url: string; asked: Asked[] } {
  const asked: Asked[] = [];
  let n = 0;
  const sse = (events: { type: string }[]) => new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      const body = (await req.json()) as Record<string, unknown>, items = (wire === "responses" ? body["input"] : body["messages"]) as unknown[];
      asked.push({ body, items });
      const at = (word: string) => items.findLastIndex((i) => (i as { role?: string }).role === "user" && JSON.stringify(i).includes(word)), from = at(BEGIN);
      const call = from < 0 || at(TASK) > from ? undefined : own[items.slice(from + 1).filter(isResult).length];
      const id = `call_${++n}`, args = JSON.stringify(call?.[1]), text = "done";
      if (wire === "messages") return sse([
        { type: "message_start", message: { id: `msg_${n}`, type: "message", role: "assistant", model: body["model"], content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } } },
        { type: "content_block_start", index: 0, content_block: call ? { type: "tool_use", id, name: call[0], input: {} } : { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: call ? { type: "input_json_delta", partial_json: args } : { type: "text_delta", text } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: call ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } }, { type: "message_stop" },
      ] as never);
      const item = call ? { id: `fc_${n}`, type: "function_call", call_id: id, name: call[0], arguments: args } : { id: `msg_${n}`, type: "message", role: "assistant", content: [{ type: "output_text", text }] };
      return sse([
        { type: "response.created", response: { id: `resp_${n}`, model: body["model"], output: [] } },
        { type: "response.output_item.added", output_index: 0, item: call ? { ...item, arguments: "" } : { ...item, content: [] } },
        call ? { type: "response.function_call_arguments.delta", item_id: item.id, output_index: 0, delta: args } : { type: "response.output_text.delta", item_id: item.id, output_index: 0, content_index: 0, delta: text },
        { type: "response.output_item.done", output_index: 0, item },
        { type: "response.completed", response: { id: `resp_${n}`, model: body["model"], status: "completed", usage: { input_tokens: 5, output_tokens: 5 }, output: [] } },
      ] as never);
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, asked };
}

describeWithEmbeddedRuntime("MOSS's own agent", (spawn) => {
  for (const [wire, providerId, model] of [["messages", "anthropic", "anthropic/claude-opus-5-5"], ["responses", "openai", "openai/gpt-6-astra"]] as const) {
    test(`${providerId}: the new session's first request begins with the bytes the first one sent and asks for its cache; its task comes last, and no call is left open`, async () => {
      const api = provider(wire, [["Glossary", { load: ["Sessions"] }], [`mcp__${BRIDGE}__Sessions`, { do: "start", begin_with: "conversation", task: TASK }]]);
      const t = make({
        bridgeServerName: BRIDGE, glossary: (id, q, s) => agentGlossary({ registry: { entries: () => [], get: () => undefined, list: () => [], points: () => [] } as never, servers: () => [] } as never)(id, q, s),
        extraBackends: (w, self) => [new MossCodeBackend({
          clock: { now: () => Date.now() } as never, wire: w, defaultModel: () => model, sandboxReady: () => true, home: self.mossHome, pause: { mayAct: () => true },
          baseOptions: (x) => ({ brand: buildCoreBrand(undefined, self.mossHome), model: x.model, cwd: x.cwd, env: { PATH: "/usr/bin:/bin", MOSS_HOME: join(self.mossHome, "sdk") }, spawnClaudeCodeProcess: spawn, settingSources: [] }),
          fillProvider: (m, options: Options) => {
            options.model = runtimeModelId(m);
            options.provider = { providerId, authRef: { kind: "inline", value: "dummy" }, connection: { baseUrl: api.url, endpointOrigin: "user", local: true } } as never;
          },
        })],
      });
      mkdirSync(join(t.w.mossHome, "sdk"), { recursive: true });
      const id = await t.start(`${SECRET} ${BEGIN}`, { backend: MOSS_CODE_ID, model });
      const made = await waitFor(() => t.host.list({ kind: "coding" }).find((s) => s.branchOf === id)?.id, "the new session");
      await t.idle(made, 1);
      const knows = api.asked.find((a) => JSON.stringify(a.items).includes("This is a new session"))!;
      const first = api.asked.filter((a) => !JSON.stringify(a.items).includes("This is a new session"));
      // The request that made the call: what the provider keeps of it is what the new session begins with.
      const asking = first.filter((a) => a.items.filter(isResult).length === 1).at(0)!;
      const items = wire === "responses" ? "input" : "messages", plain = (v: unknown) => JSON.stringify(v, (k, x) => (k === "cache_control" ? undefined : x));
      const { [items]: _a, prompt_cache_key: key, diagnostics: _d, metadata: _m, ...head } = asking.body, { [items]: _b, prompt_cache_key: keyAgain, diagnostics: _e, metadata: _n, ...headAgain } = knows.body;
      expect(plain(headAgain)).toBe(plain(head));
      expect(plain(knows.items.slice(0, asking.items.length))).toBe(plain(asking.items));
      if (wire === "responses") { expect(key).toBeString(); expect(keyAgain).toBe(key as string); }
      // Every call has its result, and the last thing said is its task.
      const all = JSON.stringify(knows.items);
      for (const c of all.matchAll(/"(?:tool_use","id|call_id)":"(call_\d+)"/g)) expect(all.split(`"${c[1]}"`).length - 1).toBeGreaterThanOrEqual(2);
      expect(all).toContain(SECRET);
      expect(JSON.stringify(knows.items.at(-1))).toContain(TASK);
      expect(readAgentRecord(t.w.mossHome, made)).toMatchObject({ cacheOf: readAgentRecord(t.w.mossHome, id)!.agentSessionId! });
      expect(JSON.stringify(t.host.history(made))).not.toContain(SECRET);
    });
  }
});
