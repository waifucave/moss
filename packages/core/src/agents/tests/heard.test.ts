// An agent whose conversation can't be opened again is never given an empty one in its place: the person is told, the saved session is
// kept, and the next message opens it. One that never said a word begins afresh.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Options } from "@waifucave/clover-agent-sdk";
import { ContractError } from "../../contracts/common";
import { FakeSessionHost } from "../../contracts/fakes/session-host";
import type { AgentBackend } from "../../contracts/agent-backend";
import type { SessionRecord } from "../../contracts/session-host";
import { buildCoreBrand } from "../../runtime-sdk/brand";
import { storeHomeFor } from "../../agent/paths";
import { holdSession } from "../../../test/helpers/held-session";
import { describeWithEmbeddedRuntime } from "../../../test/helpers/embedded-runtime";
import { AcpAgentBackend } from "../backend";
import { bridgeMossParts } from "../bridge/handlers";
import { failedToOpen, heardInLog, keptConversation, MEMORY_BACK, MEMORY_GONE, NOT_OPENED_AGAIN, placeTaken, unreadInputs } from "../heard";
import { withEarlier } from "../manager";
import { AgentManager, BridgeTokens, bridgeCommand, StallWatchdog } from "../index";
import { MOSS_CODE_ID, MossCodeBackend } from "../moss-code/backend";
import { agentRecordPath, readAgentRecord } from "../records";
import { FAKE_AGENT_PATH } from "../testing/harness";
import { serveMoss } from "../testing/moss-endpoint";
import { fakeAdmissions, waitFor, World } from "./world";

setDefaultTimeout(90_000);

let world: World | undefined;
const later: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const f of later.splice(0)) await f();
  await world?.close();
  world = undefined;
});

const DEVICE = "d".repeat(16);
const start = async (w: World, prompt: string, backend = "fake", model?: string) => (await w.manager.start({
  caller: { kind: "user", device: DEVICE, clientMessageId: crypto.randomUUID() }, backend, prompt, root: "home/Studio/project1", ...(model === undefined ? {} : { model }),
})).sessionId;
const send = (host: World["host"], id: string, text: string) => host.sendUser(id, { text, device: DEVICE, clientMessageId: crypto.randomUUID(), sentAt: 1 });
const ends = (host: World["host"], id: string) => host.history(id).flatMap((r) => (r.type === "turn_ended" ? [r.end] : []));

/** The engine stopped and started again over the same home. */
async function restarted(w: World, id: string, backend: (wire: (id: string) => never) => AgentBackend, history?: SessionRecord[]) {
  const view = w.host.get(id)!;
  await w.manager.close();
  const host = new FakeSessionHost({ clock: w.clock, approvals: w.approvals });
  if (history !== undefined) {
    const own = host.history.bind(host);
    host.history = (s, o) => (s === id && o === undefined ? [...history, ...own(s)] : own(s, o));
  }
  const lines: string[] = [], tokens = new BridgeTokens();
  let m!: AgentManager;
  const b = backend((s) => m.wire(s) as never);
  m = new AgentManager({
    home: w.mossHome, computer: "Studio", host, approvals: w.approvals, tree: w.tree, fence: w.fence, backends: () => [b], tokens,
    bridge: { ...bridgeCommand(), socketPath: w.endpoint.socketPath }, watchdog: new StallWatchdog({ clock: w.clock }), clock: w.clock, levelOf: () => w.level, log: (l) => lines.push(l),
  });
  const ep = serveMoss(w.endpoint.socketPath, bridgeMossParts(tokens, m.bridgeHandlers()));
  later.push(async () => { await m.close(); ep.close(); });
  expect(m.reattach({ ...view, status: "idle" })).toBe(true);
  return { host: host as unknown as World["host"], m, lines };
}
const scripted = (w: World) => (wire: (id: string) => never): AgentBackend => new AcpAgentBackend({
  id: "fake", pluginId: "moss/agent-fake", quirks: w.backend.quirks, clock: w.clock,
  command: { program: process.execPath, prefixArgs: [FAKE_AGENT_PATH, w.agent.config], acpArgs: ["acp"] }, wire, admissions: fakeAdmissions("protected"),
});
const cantReopen = (w: World, on: boolean) => {
  const { cantReopen: _was, ...cfg } = JSON.parse(readFileSync(w.agent.config, "utf8")) as Record<string, unknown>;
  writeFileSync(w.agent.config, JSON.stringify(on ? { ...cfg, cantReopen: true } : cfg));
};
const notices = (host: World["host"], id: string) => host.history(id).flatMap((r) => (r.type === "driver" && r.event.type === "agent_notice" ? [(r.event as { text?: string }).text] : []));
const opened = (w: World) => w.report("session").map((r) => r["how"]);

describe("what was sent while no agent could read it", () => {
  let seq = 0;
  const told = (text: string, end: object, driver: object[] = [], more: object = {}): SessionRecord[] => {
    const at = seq++;
    return [{ type: "input", input: { from: "user", text, device: DEVICE, clientMessageId: `m${at}`, sentAt: 1, ...more }, disposition: "turn", seq: at }, { type: "turn_started", origin: "user", inputSeq: at, seq: seq++ },
      ...driver.map((event) => ({ type: "driver", event, seq: seq++ })), { type: "turn_ended", end, seq: seq++ }] as unknown as SessionRecord[];
  };
  const failed = { reason: "failed", failure: "error", unread: true }, done = { reason: "end_turn" };
  const left = (r: SessionRecord[], next?: string) => unreadInputs(r, next === undefined ? undefined : { from: "user", text: "", device: DEVICE, clientMessageId: next, sentAt: 1 }).map((u) => (u as { text: string }).text);

  test("each is kept until an agent answered a turn; a command, and a turn that never reached one, change nothing", () => {
    const two = [...told("one", failed), ...told("two", failed)];
    expect(left(two)).toEqual(["one", "two"]);
    expect(left([...two, ...told("/compact", done), ...told("off", { reason: "cancelled" })])).toEqual(["one", "two"]);
    expect(left([...two, ...told("three", done)])).toEqual([]);
    expect(left([...two, ...told("three", { reason: "interrupted" }, [{ type: "agent_text", text: "I" }])])).toEqual([]);
    expect(left([...told("one", { reason: "failed", failure: "error" }, [{ type: "agent_notice", text: NOT_OPENED_AGAIN }]), ...told("two", { reason: "failed", failure: "error" })])).toEqual(["one"]);
  });

  test("one tried again is the same message, once", () => {
    expect(left(told("one", failed), "resend:3")).toEqual([]);
    expect(left([...told("one", failed), ...told("one", failed, [], { clientMessageId: "resend:3" })])).toEqual(["one"]);
  });

  test("their pictures get numbers after this message's, in the words too, and what is too much is said", () => {
    const pic = (n: number, data: string) => ({ mimeType: "image/png", data, n });
    const p = withEarlier({ text: "And [Image #1]?", images: [pic(1, "c")] }, [{ text: "See [Image #1] and [Image #2]", images: [pic(1, "a"), pic(2, "b")] }, { text: "Also [Image #1]", images: [pic(1, "x".repeat(17 * 1024 * 1024))] }]);
    const numbers = Object.fromEntries(p.images!.map((i) => [i.data, i.n]));
    expect(new Set(Object.values(numbers)).size).toBe(3);
    expect(p.text).toContain(`See [Image #${numbers["a"]}] and [Image #${numbers["b"]}]`);
    expect(p.text.endsWith("And now:\n\nAnd [Image #1]?")).toBe(true);
    expect([numbers["c"], p.text.includes("too much to send again")]).toEqual([1, true]);
    expect(withEarlier({ text: "now" }, [{ text: "y".repeat(50_000) }, { text: "z".repeat(50_000) }]).text).toContain("1 before it left out for length");
  });
});

describe("an agent's conversation that can't be opened again", () => {
  test("the person is told, its saved session is kept, the log says why, and the next message goes on with it", async () => {
    const w = (world = new World({ script: [[{ say: "one" }]] }));
    const id = await start(w, "hello");
    await waitFor(() => ends(w.host, id).length === 1, "the first turn");
    const saved = readAgentRecord(w.mossHome, id)!;
    expect(saved).toMatchObject({ agentSessionId: "fake-session-1", heard: true });
    cantReopen(w, true);
    const { host, lines } = await restarted(w, id, scripted(w));
    await send(host, id, "what did I say?");
    await waitFor(() => ends(host, id).length === 1, "the turn that can't open it");
    expect(ends(host, id)[0]).toMatchObject({ reason: "failed", text: NOT_OPENED_AGAIN });
    expect(readAgentRecord(w.mossHome, id)!.agentSessionId).toBe("fake-session-1");
    expect(opened(w).filter((h) => h === "new")).toHaveLength(1);
    expect(lines.some((l) => l.includes("couldn't open its saved session") && l.includes("fake-session-1 is in use"))).toBe(true);
    cantReopen(w, false);
    await send(host, id, "and now?");
    await waitFor(() => ends(host, id).length === 2, "the next message");
    expect(ends(host, id)[1]!.reason).toBe("end_turn");
    expect(opened(w).filter((h) => h === "new")).toHaveLength(1);
    expect(["load", "resume"]).toContain(opened(w).at(-1) as string);
    expect(readAgentRecord(w.mossHome, id)!.agentSessionId).toBe("fake-session-1");
  });

  test("a record from before the mark: the session's own record says whether the agent has spoken", async () => {
    const w = (world = new World({ script: [[{ say: "one" }]] }));
    const id = await start(w, "hello");
    await waitFor(() => ends(w.host, id).length === 1, "the first turn");
    const file = agentRecordPath(w.mossHome, id), history = w.host.history(id);
    const { heard: _mark, ...before } = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    cantReopen(w, true);
    writeFileSync(file, JSON.stringify(before));
    const { host } = await restarted(w, id, scripted(w), history);
    expect(readAgentRecord(w.mossHome, id)!.heard).toBeUndefined();
    const n = ends(host, id).length;
    await send(host, id, "what did I say?");
    await waitFor(() => ends(host, id).length === n + 1, "the turn that can't open it");
    expect(ends(host, id).at(-1)).toMatchObject({ reason: "failed", text: NOT_OPENED_AGAIN });
    expect(opened(w).filter((h) => h === "new")).toHaveLength(1);
  });

  test("another maker's agent that can't open it at the next message either: it begins another, given the conversation as MOSS keeps it, and the person is told", async () => {
    const w = (world = new World({ script: [[{ say: "noted" }], [{ say: "of course" }]] }));
    const id = await start(w, "my project is Harbour");
    await waitFor(() => ends(w.host, id).length === 1, "the first turn");
    cantReopen(w, true);
    const { host } = await restarted(w, id, scripted(w), w.host.history(id));
    const n = ends(host, id).length;
    for (const text of ["what is it called?", "please", "thanks"]) {
      const before = ends(host, id).length;
      await send(host, id, text);
      await waitFor(() => ends(host, id).length === before + 1, text);
    }
    expect(ends(host, id).slice(n).map((e) => e.reason)).toEqual(["failed", "end_turn", "end_turn"]);
    expect(ends(host, id)[n]!.text).toBe(NOT_OPENED_AGAIN);
    expect(notices(host, id)).toEqual([NOT_OPENED_AGAIN, MEMORY_GONE]);
    const prompts = w.report("prompt").map((r) => String(r["text"]));
    expect(prompts.filter((p) => p.includes("User: my project is Harbour") && p.includes("please"))).toHaveLength(1);
    expect(prompts.at(-1)).not.toContain("Harbour");
  });

  test("an agent that never said a word begins afresh", async () => {
    const w = (world = new World({ script: [[{ say: "one" }]] }));
    const id = await start(w, "");
    await waitFor(() => readAgentRecord(w.mossHome, id)?.heard === false, "the agent up before any message");
    cantReopen(w, true);
    const { host } = await restarted(w, id, scripted(w));
    await send(host, id, "hello");
    await waitFor(() => ends(host, id).length === 1, "the first message");
    expect(ends(host, id)[0]!.reason).toBe("end_turn");
    expect(opened(w).at(-1)).toBe("new");
    expect(readAgentRecord(w.mossHome, id)!.heard).toBe(true);
  });
});

const rec = (event: { type: string; [k: string]: unknown }) => ({ type: "driver", event } as unknown as SessionRecord);
const up = (agentSessionId: string) => rec({ type: "agent_started", agentSessionId });

describe("the conversation as MOSS keeps it", () => {
  const turn = (user: string, agent: string) => [{ type: "input", input: { from: "user", text: user } }, { type: "driver", event: { type: "agent_text", text: agent } }, { type: "turn_ended", end: { reason: "end_turn" } }] as unknown as SessionRecord[];
  test("is given whole where it fits, else its last messages; none is none", () => {
    expect(keptConversation([])).toBeUndefined();
    const short = keptConversation([...turn("my project is Harbour", "noted"), ...turn("go on", "done")])!;
    expect(short.split("\n\n").slice(1)).toEqual(["User: my project is Harbour", "You: noted", "User: go on", "You: done", "The user's new message:"]);
    const hit = [...turn("my project is Harbour", "noted")]; // on a, then what an empty one heard
    const records = [hit[0]!, up("a"), ...hit.slice(1), turn("what is it?", "x")[0]!, up("b"), ...turn("", "I don't know").slice(1), ...turn("Harbour!", "ah")];
    expect(keptConversation(records, "a")!.split("\n\n").slice(1)).toEqual(["User: what is it?", "You: I don't know", "User: Harbour!", "You: ah", "The user's new message:"]);
    const long = keptConversation(Array.from({ length: 40 }, (_, n) => turn(`question ${n}`, "x".repeat(9_000))).flat())!;
    expect(long.length).toBeLessThan(62_000);
    expect(long).toContain("its last 14 messages");
    expect([long.includes("question 39"), long.includes("question 2:"), long.includes("[cut]")]).toEqual([true, false, true]);
  });
});

describe("whether the agent has spoken on a saved session, by the session's record", () => {
  const said = rec({ type: "agent_text", text: "one" });
  test("its own words count, another saved session's don't, and one the record never names counts by any words in it", () => {
    expect(heardInLog([up("a"), said], "a")).toBe(true);
    expect(heardInLog([up("a"), said, up("b")], "b")).toBe(false);
    expect(heardInLog([up("a"), said, up("b"), said], "a")).toBe(true);
    expect(heardInLog([up("a")], "a")).toBe(false);
    expect(heardInLog([up("a"), said], "copied")).toBe(true);
    expect(heardInLog([], "a")).toBe(false);
  });
  test("the place an empty one took is found; one begun with the person told, one copied, or one it is on from the first isn't", () => {
    const gone = rec({ type: "agent_notice", text: MEMORY_GONE }), other = (r: SessionRecord) => ({ ...r, copiedFrom: "Laptop" }) as unknown as SessionRecord;
    expect(placeTaken([up("a"), said, up("b"), said], "b")).toBe("a");
    expect(placeTaken([up("a"), said, up("b"), said, up("c")], "c")).toBe("a");
    expect(placeTaken([up("a"), said, up("b"), said, up("a"), said], "a")).toBeUndefined();
    expect(placeTaken([up("a"), up("b"), said], "b")).toBeUndefined(); // the first said nothing
    expect(placeTaken([up("a"), said, up("b"), gone, said], "b")).toBeUndefined();
    expect(placeTaken([up("a"), said, up("b"), gone, said, up("c"), said], "c")).toBe("b");
    expect(placeTaken([other(up("a")), other(said), up("b"), said], "b")).toBeUndefined();
    expect(placeTaken([up("a"), said], "b")).toBeUndefined();
  });
  test("a failure that says itself what to do keeps its words", () => {
    expect(failedToOpen(new ContractError("closed", "the agent's process exited"))).toBe(true);
    expect(failedToOpen(new ContractError("failed", "x", { method: "session/resume", code: -32603 }))).toBe(true);
    expect(failedToOpen(new ContractError("failed", "the agent refused session/set_config_option: no session a", { method: "session/set_config_option", code: -32602 }))).toBe(true);
    for (const err of [new ContractError("sign_in", "x"), new ContractError("refused", "x"), new ContractError("not_found", "x"), new ContractError("failed", "x", { method: "session/set_config_option", code: -32602 }), new Error("x")]) expect(failedToOpen(err)).toBe(false);
  });
});

describeWithEmbeddedRuntime("MOSS's coding agent whose saved session another live process holds", (spawn) => {
  const MODEL = "winter-test/calls";
  const code = (w: () => World) => (wire: (id: string) => never): AgentBackend => new MossCodeBackend({
    clock: { now: () => Date.now() } as never, wire, defaultModel: () => MODEL, sandboxReady: () => true, pause: { mayAct: () => true },
    baseOptions: (x): Options => ({
      brand: buildCoreBrand(undefined, w().mossHome), model: x.model, cwd: x.cwd, spawnClaudeCodeProcess: spawn, settingSources: [],
      env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", MOSS_HOME: storeHomeFor(w().mossHome), WINTER_TEST_PROVIDER: "calls" },
    }),
  }) as unknown as AgentBackend;

  test("the message then is refused in plain words; once that process has ended, the next goes on in the same conversation", async () => {
    const w: World = (world = new World({ bridgeServerName: "moss_testbridge", extraBackends: (wire) => [code(() => w)(wire as never)] }));
    const id = await start(w, "hello", MOSS_CODE_ID, MODEL);
    await waitFor(() => ends(w.host, id).length === 1, "the first turn");
    const saved = readAgentRecord(w.mossHome, id)!.agentSessionId!;
    const kept = () => (readdirSync(w.mossHome, { recursive: true }) as string[]).filter((f) => /[\\/]projects[\\/].*[0-9a-f-]{36}\.jsonl$/.test(`/${f}`)).map((f) => join(w.mossHome, f));
    expect(kept()).toHaveLength(1);
    const holder = Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 2147483647);"], { stdout: "ignore", stderr: "ignore" });
    let again: Awaited<ReturnType<typeof restarted>>;
    try {
      again = await restarted(w, id, code(() => w));
      holdSession(kept()[0]!, holder.pid);
      await send(again.host, id, "what did I say?");
      await waitFor(() => ends(again.host, id).length === 1, "the turn while it is held");
      expect(ends(again.host, id)[0]).toMatchObject({ reason: "failed", text: NOT_OPENED_AGAIN });
      expect(readAgentRecord(w.mossHome, id)!.agentSessionId).toBe(saved);
    } finally {
      holder.kill();
      await holder.exited;
    }
    await send(again.host, id, "and now?");
    await waitFor(() => ends(again.host, id).length === 2, "the next message");
    expect(ends(again.host, id)[1]!.reason).toBe("end_turn");
    expect(readAgentRecord(w.mossHome, id)!.agentSessionId).toBe(saved);
    expect(kept()).toHaveLength(1);
    const transcript = readFileSync(kept()[0]!, "utf8");
    expect([transcript.includes("hello"), transcript.includes("and now?")]).toEqual([true, true]);
  });

  test("its saved session is gone: the person is told once, and it goes on from the conversation as MOSS keeps it", async () => {
    const w: World = (world = new World({ bridgeServerName: "moss_testbridge", extraBackends: (wire) => [code(() => w)(wire as never)] }));
    const id = await start(w, "my project is Harbour", MOSS_CODE_ID, MODEL);
    await waitFor(() => ends(w.host, id).length === 1, "the first turn");
    const kept = () => (readdirSync(w.mossHome, { recursive: true }) as string[]).filter((f) => /[\\/]projects[\\/].*[0-9a-f-]{36}\.jsonl$/.test(`/${f}`)).map((f) => join(w.mossHome, f));
    const history = w.host.history(id);
    const { host } = await restarted(w, id, code(() => w), history);
    for (const f of kept()) rmSync(f);
    const base = ends(host, id).length;
    await send(host, id, "what is it called?");
    await waitFor(() => ends(host, id).length === base + 1, "the next turn");
    await send(host, id, "thanks");
    await waitFor(() => ends(host, id).length === base + 2, "the turn after it");
    expect(ends(host, id).slice(base).map((e) => e.reason)).toEqual(["end_turn", "end_turn"]);
    expect(notices(host, id)).toEqual([MEMORY_GONE]);
    const transcript = readFileSync(kept()[0]!, "utf8");
    expect(transcript.split("User: my project is Harbour")).toHaveLength(2);
    expect(readAgentRecord(w.mossHome, id)!.first).toBeUndefined();
  });

  test("a session an empty one took the place of: at the next start it goes back by itself and hears what was said since, once", async () => {
    const w: World = (world = new World({ bridgeServerName: "moss_testbridge", extraBackends: (wire) => [code(() => w)(wire as never)] }));
    const id = await start(w, "my project is Harbour", MOSS_CODE_ID, MODEL);
    await waitFor(() => ends(w.host, id).length === 1, "the first turn");
    const first = readAgentRecord(w.mossHome, id)!;
    // As the engine did until now: the second message went to an empty session, whose id was written over the first one's.
    const other = await start(w, "what is it called?", MOSS_CODE_ID, MODEL);
    await waitFor(() => ends(w.host, other).length === 1, "the empty one's turn");
    const empty = readAgentRecord(w.mossHome, other)!.agentSessionId!;
    writeFileSync(agentRecordPath(w.mossHome, id), JSON.stringify({ ...first, agentSessionId: empty }));
    const history = [...w.host.history(id), ...w.host.history(other).filter((r) => r.type !== "status")];
    const { host } = await restarted(w, id, code(() => w), history);
    const base = ends(host, id).length;
    for (const [n, text] of ["go on", "thanks"].entries()) {
      await send(host, id, text);
      await waitFor(() => ends(host, id).length === base + n + 1, text);
    }
    expect(ends(host, id).slice(base).map((e) => e.reason)).toEqual(["end_turn", "end_turn"]);
    expect(notices(host, id)).toEqual([MEMORY_BACK]);
    expect(readAgentRecord(w.mossHome, id)).toMatchObject({ agentSessionId: first.agentSessionId, heard: true });
    const file = (readdirSync(w.mossHome, { recursive: true }) as string[]).find((f) => f.endsWith(`${first.agentSessionId}.jsonl`))!;
    const transcript = readFileSync(join(w.mossHome, file), "utf8");
    expect(transcript).toContain("my project is Harbour");
    expect(transcript.split("User: what is it called?")).toHaveLength(2);
    // The next start finds nothing to go back to.
    expect(placeTaken(host.history(id), first.agentSessionId!)).toBeUndefined();
  });
});
