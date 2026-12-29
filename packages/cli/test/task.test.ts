// `moss task` and its module (src/task): a fake engine answers `call`; no engine, no socket.
import { describe, expect, test } from "bun:test";
import { botVerdict, cancelTask, parseTaskId, startAgentTask, startBotTask, taskResult, taskStatus, waitTask, type Call, type Ev } from "../src/task";
import { runTaskCommand } from "../src/task/cli";

const BOTS = [
  { id: "luna", name: "Luna", mainSession: "s_luna", state: "idle" },
  { id: "pack/kai", name: "Kai", mainSession: "s_kai", state: "asleep" },
];

type Log = Ev[];
const ev = (seq: number, type: string, extra: Record<string, unknown> = {}): Ev => ({ type, seq, sessionId: "s", ts: seq, ...extra });
const user = (seq: number, text = "hi") => ev(seq, "user_message", { text });
const started = (seq: number) => ev(seq, "turn_started");
const said = (seq: number, text: string) => ev(seq, "assistant_message", { text });
const ended = (seq: number, stopReason = "end_turn") => ev(seq, "turn_completed", { stopReason });

/** A fake engine: sessions with a log and a view; records every call. */
function engine(opts: { logs?: Record<string, Log>; views?: Record<string, Record<string, unknown>>; sendSeq?: number; sendError?: Error; startSession?: string; computers?: { name: string; link?: string }[] } = {}) {
  const calls: [string, any][] = [];
  const call: Call = async (method, params: any) => {
    calls.push([method, params]);
    switch (method) {
      case "bot.list": return { bots: BOTS };
      case "session.send": if (opts.sendError) throw opts.sendError; return { seq: opts.sendSeq ?? 5 };
      case "agent.start": return { session: opts.startSession ?? "agent_1" };
      case "computer.list": return { computers: opts.computers ?? [{ name: "Studio", link: "self" }] };
      case "session.setLevel": return { ok: true, applies: "now" };
      case "session.get": {
        const v = opts.views?.[params.id];
        if (!v) throw new Error(`no session ${params.id}`);
        return { session: { id: params.id, status: "idle", ...v } };
      }
      case "session.history": {
        const all = (opts.logs?.[params.id] ?? []).filter((e) => params.before === undefined || e.seq < params.before);
        const page = all.slice(-params.limit);
        return { events: page, hasMore: all.length > page.length };
      }
      case "session.interrupt": return { ok: true };
      default: throw new Error(`unexpected ${method}`);
    }
  };
  return { call, calls };
}

describe("task ids", () => {
  test("round trip, session ids with colons", () => {
    expect(parseTaskId("bot:12:s_luna")).toEqual({ kind: "bot", seq: 12, session: "s_luna" });
    expect(parseTaskId("bot:3:a:b.c")).toEqual({ kind: "bot", seq: 3, session: "a:b.c" });
    expect(parseTaskId("agent:agent_1")).toEqual({ kind: "agent", session: "agent_1" });
    expect(() => parseTaskId("nope")).toThrow("isn't a task id");
  });
});

describe("a text longer than a task takes", () => {
  test("is refused with the limit, for a bot, an agent and new instructions alike, and nothing is sent", async () => {
    const text = "x".repeat(1_000_001);
    for (const argv of [["start", "--bot", "luna", text], ["start", "--agent", "codex", "--folder", "home/Studio/work", "--level", "accept-edits", text], ["edit", "agent:s_1", text]]) {
      const e = engine(), err: string[] = [];
      expect(await runTaskCommand(argv, { call: e.call, log: () => {}, error: (l) => err.push(l) })).toBe(1);
      expect(err).toEqual(["moss task: the text is too long: a task takes 1,000,000 characters at most, and this one has 1,000,001. Put it in a file and name the file"]);
      expect(e.calls).toEqual([]);
    }
  });
});

describe("bot tasks", () => {
  test("a bot by name (any case) or id; the message goes to its main conversation with a fresh id", async () => {
    const e = engine({ sendSeq: 9 });
    const r = await startBotTask({ call: e.call, newId: () => "task-fixed" }, { bot: "luna", text: "check the build" });
    expect(r).toEqual({ task: "bot:9:s_luna", kind: "bot", session: "s_luna", seq: 9, bot: { id: "luna", name: "Luna" } });
    expect(e.calls[1]).toEqual(["session.send", { id: "s_luna", message: { text: "check the build", clientMessageId: "task-fixed" } }]);
    const byName = await startBotTask({ call: e.call }, { bot: "KAI", text: "x" });
    expect(byName.session).toBe("s_kai");
    const ids = e.calls.filter((c) => c[0] === "session.send").map((c) => c[1].message.clientMessageId);
    expect(ids[1]).toMatch(/^task-/);
    const e2 = engine();
    await startBotTask({ call: e2.call }, { bot: "pack/kai", text: "again" });
    expect(e2.calls[1]![1].id).toBe("s_kai");
  });

  test("files become [File #n] tokens", async () => {
    const e = engine();
    await startBotTask({ call: e.call }, { bot: "luna", text: "read these", files: ["home/Mac/a.txt", "home/Mac/b.txt"] });
    expect(e.calls[1]![1].message).toMatchObject({ text: "read these\n[File #1]\n[File #2]", files: [{ n: 1, path: "home/Mac/a.txt" }, { n: 2, path: "home/Mac/b.txt" }] });
  });

  test("an unknown bot is refused before anything is sent; an empty task too", async () => {
    const e = engine();
    await expect(startBotTask({ call: e.call }, { bot: "Zed", text: "x" })).rejects.toThrow("no bot Zed (the bots here: Luna, Kai)");
    await expect(startBotTask({ call: e.call }, { bot: "luna", text: "  " })).rejects.toThrow("needs words");
    expect(e.calls.some((c) => c[0] === "session.send")).toBe(false);
  });

  test("an asleep bot: the engine's own refusal reaches the caller", async () => {
    const e = engine({ sendError: Object.assign(new Error("can't reach Mac2, the environment running Kai; the draft is kept"), { code: -32001 }) });
    await expect(startBotTask({ call: e.call }, { bot: "Kai", text: "x" })).rejects.toThrow("can't reach Mac2");
    const lines: string[] = [];
    const code = await runTaskCommand(["start", "--bot", "Kai", "--json", "x"], { call: e.call, log: (l) => lines.push(l), error: () => {} });
    expect(code).toBe(1);
    expect(JSON.parse(lines[0]!)).toEqual({ ok: false, error: "can't reach Mac2, the environment running Kai; the draft is kept", code: "error" });
  });
});

describe("matching the bot's reply to our message", () => {
  const OUR = 10;
  test("the idle case: the turn after our message answers it", () => {
    const log = [user(1), started(2), said(3, "old"), ended(4), user(OUR, "ours"), started(11), said(12, "first"), said(14, "the answer"), ended(15)];
    expect(botVerdict(log, OUR)).toEqual({ state: "done", text: "the answer" });
  });

  test("the person writes before ours and again after: neither reply is ours", () => {
    const log = [
      user(1, "person one"), started(2), said(3, "reply to person one"), ended(4),
      user(OUR, "ours"), started(11), said(12, "reply to ours"), ended(13),
      user(14, "person two"), started(15), said(16, "reply to person two"), ended(17),
    ];
    expect(botVerdict(log, OUR)).toEqual({ state: "done", text: "reply to ours" });
  });

  test("a turn the person's message was still running when ours came is interrupted: the next turn answers", () => {
    const log = [user(1, "person"), started(2), said(3, "partial for the person"), user(OUR, "ours"), ended(11, "aborted"), started(12), said(13, "for ours"), ended(14)];
    expect(botVerdict(log, OUR)).toEqual({ state: "done", text: "for ours" });
  });

  test("ours sent while a turn runs is queued: that turn's text is not the reply, the turn that takes ours is", () => {
    const mid = [user(1, "person"), started(2), said(3, "first turn text"), user(OUR, "also add tests")];
    expect(botVerdict(mid, OUR).state).toBe("running");
    const firstEnded = [...mid, said(11, "more of the first"), ended(12)];
    expect(botVerdict(firstEnded, OUR).state).toBe("running");
    expect(botVerdict([...firstEnded, started(13), said(14, "tests added"), ended(15)], OUR)).toEqual({ state: "done", text: "tests added" });
  });

  test("a running turn that ends without a word after ours did not answer it", () => {
    const log = [started(2), said(3, "before ours"), user(OUR), ended(11), started(12), said(13, "ours"), ended(14)];
    expect(botVerdict(log, OUR)).toEqual({ state: "done", text: "ours" });
  });

  test("the person's message inside our turn which then aborts: cancelled, the next reply is theirs and is not read", () => {
    const log = [user(OUR), started(11), said(12, "starting"), user(13, "person butts in"), ended(14, "aborted"), started(15), said(16, "for the person"), ended(17)];
    expect(botVerdict(log, OUR)).toEqual({ state: "cancelled", reason: "a message the person wrote stopped it; the next reply is theirs", text: "starting" });
  });

  test("a message steered into the running turn (disposition folded) is answered by that turn, not a later one", () => {
    const steered = ev(OUR, "user_message", { text: "also this", disposition: "folded" });
    expect(botVerdict([started(8), said(9, "before"), steered, said(11, "took it"), ended(12), started(13), said(14, "someone else's"), ended(15)], OUR)).toEqual({ state: "done", text: "took it" });
    expect(botVerdict([started(8), steered, said(11, "still going")], OUR)).toEqual({ state: "running" });
    // A message queued as before keeps the old rule: the running turn is someone else's.
    expect(botVerdict([started(8), user(OUR), said(11, "not ours"), ended(12), started(13), said(14, "ours"), ended(15)], OUR)).toEqual({ state: "done", text: "ours" });
  });

    test("a subagent's thread is not the bot's reply", () => {
    const log = [user(OUR), started(11), ev(12, "tool_call", { threadId: "toolu_1" }), said(13, "bot says"), ev(14, "assistant_message", { text: "subagent says", threadId: "toolu_1" }), ended(15)];
    expect(botVerdict(log, OUR)).toEqual({ state: "done", text: "bot says" });
  });

  test("a seq that isn't our message in this log is refused, not matched", () => {
    expect(() => botVerdict([ev(OUR, "assistant_message", { text: "x" })], OUR)).toThrow("isn't the message this task sent");
    expect(() => botVerdict([said(OUR, "x")], OUR)).toThrow("isn't the message this task sent");
    expect(() => botVerdict([started(11), said(12, "x"), ended(13)], OUR)).toThrow("yet");
  });

  test("our turn stopped with nobody else's message in it: cancelled, with what it said", () => {
    const log = [user(OUR), started(11), said(12, "half"), ended(13, "aborted")];
    expect(botVerdict(log, OUR)).toEqual({ state: "cancelled", reason: "the turn was stopped", text: "half" });
  });

  test("an error turn fails; an open turn and no turn are running", () => {
    expect(botVerdict([user(OUR), started(11), ev(12, "agent_error", { message: "no key" }), ended(13, "error")], OUR)).toEqual({ state: "failed", reason: "no key" });
    // The app that asked reads the failure as the engine classed it, not the person's sentence.
    expect(botVerdict([user(OUR), started(11), ev(12, "agent_error", { message: "Check it in Settings.", detail: "the provider rejected these credentials" }), ended(13, "error")], OUR)).toEqual({ state: "failed", reason: "the provider rejected these credentials" });
    expect(botVerdict([user(OUR), started(11), said(12, "so far")], OUR).state).toBe("running");
    expect(botVerdict([user(OUR)], OUR).state).toBe("running");
  });
});

describe("status, result, wait, cancel (bot)", () => {
  const log = [user(1), started(2), ended(3), user(5), started(6), said(7, "done it"), ended(8)];

  test("status and result of a finished task", async () => {
    const e = engine({ logs: { s_luna: log }, views: { s_luna: {} } });
    expect(await taskStatus({ call: e.call }, "bot:5:s_luna")).toEqual({ task: "bot:5:s_luna", kind: "bot", session: "s_luna", state: "done", sessionStatus: "idle" });
    expect((await taskResult({ call: e.call }, "bot:5:s_luna")).text).toBe("done it");
  });

  test("a task waiting on a card says so, and the card is never answered", async () => {
    const e = engine({ logs: { s_luna: [user(5), started(6)] }, views: { s_luna: { status: "prompting", needsYou: { cards: 1, questions: 0 } } } });
    const i = await taskStatus({ call: e.call }, "bot:5:s_luna");
    expect(i).toMatchObject({ state: "waiting_for_you", waitingFor: { cards: 1, questions: 0 } });
    expect(e.calls.some(([m]) => m.startsWith("card.") || m.includes("answer"))).toBe(false);
  });

  test("history is read back past one page", async () => {
    const filler = Array.from({ length: 1200 }, (_, i) => ev(100 + i, "tool_call"));
    const e = engine({ logs: { s_luna: [user(5), started(6), said(7, "early"), ended(8), ...filler] }, views: { s_luna: {} } });
    // 1200 newer events: the turn is found three pages back.
    expect((await taskResult({ call: e.call }, "bot:5:s_luna")).text).toBe("early");
    expect(e.calls.filter(([m]) => m === "session.history").length).toBeGreaterThan(2);
  });

  test("wait polls until the reply is there", async () => {
    let step = 0;
    const logs: Log[] = [[user(5), started(6)], [user(5), started(6)], log];
    const e = engine({ views: { s_luna: {} } });
    const call: Call = async (m, p: any) => (m === "session.history" ? { events: logs[Math.min(step++, 2)], hasMore: false } : e.call(m, p));
    const slept: number[] = [];
    const states: string[] = [];
    const r = await waitTask({ call, sleep: async (ms) => { slept.push(ms); }, now: () => 0, pollMs: 50 }, "bot:5:s_luna", { onState: (s) => states.push(s.state) });
    expect(r).toMatchObject({ state: "done", text: "done it" });
    expect(slept).toEqual([50, 50]);
    expect(states).toEqual(["running", "done"]);
  });

  test("a message the local copy has not received yet reads as running, then a clear error after 30 s", async () => {
    // session.send relayed to the computer running the bot and answered with ITS seq; our copy lacks the record at first.
    let arrived = false;
    const e = engine({ views: { s_luna: {} } });
    const call: Call = async (m, p: any) => (m === "session.history"
      ? { events: arrived ? [user(5), started(6), said(7, "hi"), ended(8)] : [user(1), started(2), said(3, "old"), ended(4)], hasMore: false }
      : e.call(m, p));
    expect((await taskStatus({ call }, "bot:5:s_luna")).state).toBe("running");
    let t = 0;
    const sleep = async (ms: number) => { t += ms; if (t >= 4000) arrived = true; };
    expect(await waitTask({ call, now: () => t, sleep, pollMs: 1000 }, "bot:5:s_luna")).toMatchObject({ state: "done", text: "hi" });
    arrived = false;
    t = 0;
    await expect(waitTask({ call, now: () => t, sleep: async (ms) => { t += ms; }, pollMs: 1000 }, "bot:5:s_luna", { timeoutSec: 120 })).rejects.toThrow("30 seconds");
  });

  test("wait times out with the last state", async () => {
    const e = engine({ logs: { s_luna: [user(5), started(6)] }, views: { s_luna: { status: "prompting" } } });
    let t = 0;
    const r = await waitTask({ call: e.call, now: () => t, sleep: async (ms) => { t += ms; }, pollMs: 1000 }, "bot:5:s_luna", { timeoutSec: 3 });
    expect(r).toMatchObject({ state: "running", timedOut: true });
  });

  test("cancel interrupts a running task, and leaves a finished one alone", async () => {
    const run = engine({ logs: { s_luna: [user(5), started(6)] }, views: { s_luna: { status: "prompting" } } });
    expect(await cancelTask({ call: run.call }, "bot:5:s_luna")).toMatchObject({ cancelled: true });
    expect(run.calls.at(-1)).toEqual(["session.interrupt", { id: "s_luna" }]);
    const fin = engine({ logs: { s_luna: log }, views: { s_luna: {} } });
    expect(await cancelTask({ call: fin.call }, "bot:5:s_luna")).toMatchObject({ cancelled: false, state: "done" });
    expect(fin.calls.some(([m]) => m === "session.interrupt")).toBe(false);
  });

  test("a session that is gone", async () => {
    const e = engine({ views: {} });
    await expect(taskStatus({ call: e.call }, "bot:5:s_gone")).rejects.toThrow("no session behind bot:5:s_gone");
  });
});

describe("agent tasks", () => {
  test("start resolves the folder to a tree root and passes the options", async () => {
    const e = engine({ startSession: "agent_9" });
    const r = await startAgentTask({ call: e.call }, { backend: "cursor", folder: "work/app", computer: "Studio", model: "m1", effort: "high", prompt: "fix the tests", cwd: "/Users/me", home: "/Users/me" });
    expect(r).toEqual({ task: "agent:agent_9", kind: "agent", session: "agent_9", backend: "cursor", root: "home/Studio/work/app" });
    expect(e.calls[0]).toEqual(["agent.start", { backend: "cursor", computer: "Studio", root: "home/Studio/work/app", prompt: "fix the tests", model: "m1", effort: "high" }]);
    await expect(startAgentTask({ call: e.call }, { backend: "cursor", folder: "/etc", computer: "Studio", prompt: "x", cwd: "/", home: "/Users/me" })).rejects.toThrow("isn't inside your home folder");
  });

  test("the result is the first turn's last run of text, joined", async () => {
    const log = [user(1), started(2), said(3, "looking"), ev(4, "tool_call"), ev(5, "tool_result"), said(6, "All tests "), said(7, "pass now."), ended(8), user(9, "person follows up"), started(10), said(11, "other"), ended(12)];
    const e = engine({ logs: { agent_1: log }, views: { agent_1: {} } });
    expect(await taskResult({ call: e.call }, "agent:agent_1")).toMatchObject({ state: "done", text: "All tests pass now." });
  });

  test("a long log still yields the FIRST turn; a busy session is read from its status alone", async () => {
    const filler = Array.from({ length: 25000 }, (_, i) => ev(100 + i, "tool_call"));
    const log = [user(1), started(2), said(3, "first answer"), ended(4), ...filler, started(30000), said(30001, "later"), ended(30002)];
    const e = engine({ logs: { agent_1: log }, views: { agent_1: {} } });
    expect(await taskResult({ call: e.call }, "agent:agent_1")).toMatchObject({ state: "done", text: "first answer" });
    const busy = engine({ logs: { agent_1: log }, views: { agent_1: { status: "prompting" } } });
    expect((await taskStatus({ call: busy.call }, "agent:agent_1")).state).toBe("running");
    expect(busy.calls.some(([m]) => m === "session.history")).toBe(false);
  });

  test("still going, then failed or stopped", async () => {
    const run = engine({ logs: { agent_1: [user(1), started(2), said(3, "x")] }, views: { agent_1: { status: "prompting" } } });
    expect((await taskStatus({ call: run.call }, "agent:agent_1")).state).toBe("running");
    const failed = engine({ logs: { agent_1: [] }, views: { agent_1: { status: "failed", failure: "crashed" } } });
    expect(await taskStatus({ call: failed.call }, "agent:agent_1")).toMatchObject({ state: "failed", reason: "the session failed (crashed)" });
    const stopped = engine({ logs: { agent_1: [] }, views: { agent_1: { status: "stopped" } } });
    expect((await taskStatus({ call: stopped.call }, "agent:agent_1")).state).toBe("cancelled");
    const card = engine({ logs: { agent_1: [user(1)] }, views: { agent_1: { status: "prompting", needsYou: { cards: 0, questions: 2 } } } });
    expect(await taskStatus({ call: card.call }, "agent:agent_1")).toMatchObject({ state: "waiting_for_you", waitingFor: { cards: 0, questions: 2 } });
  });
});

describe("the command line", () => {
  function run(argv: string[], e = engine({ logs: { s_luna: [user(5), started(6), said(7, "ok then"), ended(8)], agent_1: [user(1), started(2), said(3, "agent says"), ended(4)] }, views: { s_luna: {}, agent_1: {} } })) {
    const out: string[] = [];
    const err: string[] = [];
    return run2(argv, e, out, err);
  }
  async function run2(argv: string[], e: ReturnType<typeof engine>, out: string[], err: string[]) {
    const code = await runTaskCommand(argv, { call: e.call, log: (l) => out.push(l), error: (l) => err.push(l), cwd: "/Users/me", home: "/Users/me", env: { MOSS_COMPUTER: "Studio" }, sleep: async () => {}, now: () => 0 });
    return { code, out, err, e };
  }

  test("start --bot, human and --json", async () => {
    const h = await run(["start", "--bot", "luna", "hello", "there"]);
    expect(h.code).toBe(0);
    expect(h.out).toEqual(["Started bot:5:s_luna (Luna)."]);
    expect(h.e.calls[1]![1].message.text).toBe("hello there");
    const j = await run(["start", "--bot", "luna", "--json", "hello"]);
    expect(JSON.parse(j.out[0]!)).toEqual({ ok: true, task: "bot:5:s_luna", kind: "bot", session: "s_luna", seq: 5, bot: { id: "luna", name: "Luna" } });
  });

  test("start --agent, human and --json", async () => {
    const h = await run(["start", "--agent", "cursor", "--folder", "proj", "--effort", "low", "do it"]);
    expect(h.out).toEqual(["Started agent:agent_1 (cursor) in home/Studio/proj."]);
    expect(h.e.calls[0]).toEqual(["agent.start", { backend: "cursor", computer: "Studio", root: "home/Studio/proj", prompt: "do it", effort: "low" }]);
    const j = await run(["start", "--agent", "cursor", "--folder", "proj", "--json", "do it"]);
    expect(JSON.parse(j.out[0]!)).toEqual({ ok: true, task: "agent:agent_1", kind: "agent", session: "agent_1", backend: "cursor", root: "home/Studio/proj" });
  });

  /** The command with no MOSS_COMPUTER set, on an engine that knows these environments. */
  async function bare(argv: string[], computers: { name: string; link?: string }[]) {
    const e = engine({ computers, views: { agent_1: {} } });
    const out: string[] = [];
    const err: string[] = [];
    const code = await runTaskCommand(argv, { call: e.call, log: (l) => out.push(l), error: (l) => err.push(l), cwd: "/Users/me", home: "/Users/me", env: {}, sleep: async () => {}, now: () => 0 });
    return { code, out, err, e };
  }

  test("start --agent without --computer: on a home with one environment it runs on this environment", async () => {
    const h = await bare(["start", "--agent", "cursor", "--folder", "proj", "do it"], [{ name: "Studio", link: "self" }]);
    expect(h.code).toBe(0);
    expect(h.out).toEqual(["Started agent:agent_1 (cursor) in home/Studio/proj."]);
    expect(h.e.calls.map((c) => c[0])).toEqual(["computer.list", "agent.start"]);
    expect(h.e.calls[1]).toEqual(["agent.start", { backend: "cursor", computer: "Studio", root: "home/Studio/proj", prompt: "do it" }]);
  });

  test("start --agent without --computer: with several environments it says their names in one line; a folder home/<Name>/... needs none", async () => {
    const several = [{ name: "Studio", link: "self" }, { name: "Box", link: "lan" }];
    const h = await bare(["start", "--agent", "cursor", "--folder", "proj", "do it"], several);
    expect(h.code).toBe(1);
    expect(h.err).toEqual(["moss task: name the environment to run on with --computer <Name>: Studio (this environment), Box"]);
    expect(h.e.calls.map((c) => c[0])).toEqual(["computer.list"]);
    const tree = await bare(["start", "--agent", "cursor", "--folder", "home/Box/proj", "do it"], several);
    expect(tree.code).toBe(0);
    expect(tree.e.calls).toEqual([["agent.start", { backend: "cursor", computer: "Box", root: "home/Box/proj", prompt: "do it" }]]);
  });

  test("start names an environment and level together, and refuses a folder on a different one", async () => {
    const r = await run(["start", "--agent", "moss", "--environment", "Box", "--level", "ask", "--folder", "app", "go"]);
    expect(r.code).toBe(0);
    expect(r.e.calls.slice(0, 2)).toEqual([
      ["agent.start", { backend: "moss-code", computer: "Box", root: "home/Box/app" }],
      ["session.setLevel", { id: "agent_1", level: "ask" }],
    ]);
    const other = await run(["start", "--agent", "moss", "--environment", "Box", "--folder", "home/Studio/app", "go"]);
    expect(other.code).toBe(1);
    expect(other.e.calls).toEqual([]);
    const tree = await run(["start", "--agent", "moss", "--folder", "home/Box/app", "go"]);
    expect(tree.e.calls[0]![1].computer).toBe("Box");
  });

  test("edit sets a coding task's level before new instructions and gives the reply its own id", async () => {
    const r = await run(["edit", "agent:one", "--level", "ask", "use", "blue", "--json"]);
    expect(r.e.calls.map(([m]) => m)).toEqual(["session.setLevel", "session.send"]);
    expect(r.e.calls[1]![1]).toMatchObject({ id: "one", message: { text: "use blue" } });
    expect(JSON.parse(r.out[0]!)).toEqual({ ok: true, session: "one", task: "follow:5:one", level: "ask", applies: "now" });
    const only = await run(["edit", "follow:5:one", "--level", "read-only"]);
    expect(only.e.calls).toEqual([["session.setLevel", { id: "one", level: "read-only" }]]);
    expect(only.out).toEqual(["Level read-only applies now."]);
    const bot = await run(["edit", "bot:1:s_luna", "make it shorter"]);
    expect(bot.out).toEqual(["Sent. The reply is task bot:5:s_luna."]);
  });

  test("edit never confirms automatic, changes a bot's level or silently ignores an environment", async () => {
    for (const args of [["agent:one", "--level", "automatic", "go"], ["bot:1:s_luna", "--level", "ask"], ["agent:one", "--environment", "Box"], ["agent:one"]]) {
      const r = await run(["edit", ...args]);
      expect(r.code).toBe(1);
      expect(r.e.calls).toEqual([]);
    }
  });

  test("start --agent --level: the session takes its level before the prompt is sent; a name not known is refused in one line", async () => {
    const h = await run(["start", "--agent", "cursor", "--folder", "proj", "--level", "accept-edits", "do it"]);
    expect(h.code).toBe(0);
    expect(h.out).toEqual(["Started agent:agent_1 (cursor) in home/Studio/proj at the level accept-edits."]);
    expect(h.e.calls.map((c) => c[0])).toEqual(["agent.start", "session.setLevel", "session.send"]);
    expect(h.e.calls[0]).toEqual(["agent.start", { backend: "cursor", computer: "Studio", root: "home/Studio/proj" }]);
    expect(h.e.calls[1]).toEqual(["session.setLevel", { id: "agent_1", level: "accept-edits" }]);
    expect(h.e.calls[2]![1]).toMatchObject({ id: "agent_1", message: { text: "do it" } });
    const j = await run(["start", "--agent", "cursor", "--folder", "proj", "--level", "read-only", "--json", "do it"]);
    expect(JSON.parse(j.out[0]!)).toEqual({ ok: true, task: "agent:agent_1", kind: "agent", session: "agent_1", backend: "cursor", root: "home/Studio/proj", level: "read-only" });
    const bad = await run(["start", "--agent", "cursor", "--folder", "proj", "--level", "yolo", "do it"]);
    expect(bad.code).toBe(1);
    expect(bad.err).toEqual(["moss task: no level yolo (the levels: read-only, ask, ask-risky, accept-edits, automatic)"]);
    expect(bad.e.calls).toEqual([]);
    const forBot = await run(["start", "--bot", "luna", "--level", "ask", "hello"]);
    expect(forBot.code).toBe(1);
    expect(forBot.e.calls).toEqual([]);
  });

  test("start --agent --level automatic: never confirmed by the command; the level waits for the person and the task starts at the level it has", async () => {
    const h = await run(["start", "--agent", "cursor", "--folder", "proj", "--level", "automatic", "do it"]);
    expect(h.code).toBe(0);
    expect(h.out).toEqual(["Started agent:agent_1 (cursor) in home/Studio/proj.", "The level automatic waits for you: set it in the session's level control in MOSS. The task runs at the level it has until then."]);
    expect(h.e.calls.map((c) => c[0])).toEqual(["agent.start", "session.send"]);
    expect(h.e.calls.some((c) => c[0] === "session.setLevel")).toBe(false);
    const j = await run(["start", "--agent", "cursor", "--folder", "proj", "--level", "automatic", "--json", "do it"]);
    expect(JSON.parse(j.out[0]!)).toMatchObject({ ok: true, task: "agent:agent_1", levelWaits: "automatic" });
    expect(JSON.parse(j.out[0]!).level).toBeUndefined();
  });

  test("start needs one target, words and, for an agent, a folder", async () => {
    expect((await run(["start", "hello"])).code).toBe(1);
    expect((await run(["start", "--bot", "luna", "--agent", "x", "hello"])).code).toBe(1);
    expect((await run(["start", "--bot", "luna"])).code).toBe(1);
    expect((await run(["start", "--agent", "cursor", "go"])).err.join("\n")).toContain("needs --folder");
  });

  test("result: text on stdout, exit 0; json shape", async () => {
    const h = await run(["result", "bot:5:s_luna"]);
    expect(h.code).toBe(0);
    expect(h.out).toEqual(["bot:5:s_luna: done", "ok then"]);
    const j = await run(["result", "agent:agent_1", "--json"]);
    expect(JSON.parse(j.out[0]!)).toEqual({ ok: true, task: "agent:agent_1", kind: "agent", session: "agent_1", state: "done", text: "agent says", sessionStatus: "idle" });
  });

  test("status exits 0 while it runs, 1 when it failed; result is 2 while unfinished", async () => {
    const e = engine({ logs: { s_luna: [user(5), started(6)], agent_1: [] }, views: { s_luna: { status: "prompting" }, agent_1: { status: "failed" } } });
    expect((await run2(["status", "bot:5:s_luna"], e, [], [])).code).toBe(0);
    expect((await run2(["result", "bot:5:s_luna"], e, [], [])).code).toBe(2);
    expect((await run2(["status", "agent:agent_1"], e, [], [])).code).toBe(1);
  });

  test("wait: 0 done, 2 timed out, and the waiting card is said once on stderr", async () => {
    expect((await run(["wait", "bot:5:s_luna"])).code).toBe(0);
    const e = engine({ logs: { s_luna: [user(5), started(6)] }, views: { s_luna: { status: "prompting", needsYou: { cards: 1, questions: 0 } } } });
    const out: string[] = [];
    const err: string[] = [];
    let t = 0;
    const code = await runTaskCommand(["wait", "bot:5:s_luna", "--timeout", "2"], { call: e.call, log: (l) => out.push(l), error: (l) => err.push(l), sleep: async (ms) => { t += ms; }, now: () => t, pollMs: 1000 });
    expect(code).toBe(2);
    expect(err).toHaveLength(1);
    expect(err[0]).toContain("waiting for you: 1 card in MOSS");
    expect(err[0]).toContain("cannot answer it");
    expect(out[0]).toBe("bot:5:s_luna: waiting for you: 1 card in MOSS (or on your phone) must be answered before it goes on; moss task cannot answer it");
    const j: string[] = [];
    t = 0;
    await runTaskCommand(["wait", "bot:5:s_luna", "--timeout", "1", "--json"], { call: e.call, log: (l) => j.push(l), error: () => {}, sleep: async (ms) => { t += ms; }, now: () => t, pollMs: 1000 });
    expect(JSON.parse(j[0]!)).toMatchObject({ ok: true, state: "waiting_for_you", timedOut: true, waitingFor: { cards: 1, questions: 0 } });
    expect((await run(["wait", "bot:5:s_luna", "--timeout", "x"])).code).toBe(1);
  });

  test("cancel and a failed task's exit", async () => {
    const e = engine({ logs: { s_luna: [user(5), started(6)] }, views: { s_luna: { status: "prompting" } } });
    const c = await run2(["cancel", "bot:5:s_luna"], e, [], []);
    expect(c.code).toBe(0);
    expect(c.out.at(-1)).toBe("Asked it to stop.");
    const bad = engine({ logs: { s_luna: [user(5), started(6), ended(7, "error")] }, views: { s_luna: {} } });
    expect((await run2(["result", "bot:5:s_luna"], bad, [], [])).code).toBe(1);
  });

  test("help and unknown things", async () => {
    const h = await run(["--help"]);
    expect(h.code).toBe(0);
    expect(h.out[0]).toContain("moss task start --bot");
    expect(h.e.calls).toEqual([]);
    expect((await run([])).code).toBe(1);
    expect((await run(["frob"])).code).toBe(1);
    expect((await run(["status", "nonsense"])).err.join("")).toContain("isn't a task id");
    const j = await run(["status", "nonsense", "--json"]);
    expect(JSON.parse(j.out[0]!)).toMatchObject({ ok: false, code: "bad_id" });
  });
});

test("moss selects the built-in coding session with its model, effort, folder and level before sending", async () => {
  const e = engine();
  const code = await runTaskCommand(["start", "--agent", "moss", "--computer", "Beta", "--folder", "home/Beta/app", "--model", "m1", "--effort", "high", "--level", "ask", "test"], { call: e.call, log() {}, error: console.error });
  expect(code).toBe(0);
  expect(e.calls[0]).toEqual(["agent.start", { backend: "moss-code", computer: "Beta", root: "home/Beta/app", model: "m1", effort: "high" }]);
  expect(e.calls.map(([m]) => m)).toEqual(["agent.start", "session.setLevel", "session.send"]);
});

test("send new uses this computer with two paired computers and sends the prompt on agent.start", async () => {
  const e = engine({ computers: [{ name: "Beta" }, { name: "Delta", link: "self" }] });
  const result = await runTaskCommand(["start", "--agent", "moss-code", "--folder", ".", "-"], {
    local: true, readStdin: async () => "check this", call: e.call, env: {}, cwd: "/Users/me/app", home: "/Users/me", log() {}, error: console.error,
  });
  expect(result).toBe(0);
  expect(e.calls.at(-1)).toEqual(["agent.start", { backend: "moss-code", computer: "Delta", root: "home/Delta/app", prompt: "check this" }]);
});

test("unknown agents list only names a person can start", async () => {
  const errors: string[] = [];
  await runTaskCommand(["start", "--agent", "oops", "--folder", "home/Beta/app", "test"], {
    call: async method => {
      if (method === "agent.backends") return { backends: [{ id: "moss-code", userStartable: true }, { id: "internal", userStartable: false }] };
      throw new Error("no agent backend named oops");
    }, log() {}, error: l => errors.push(l),
  });
  expect(errors[0]).toContain("Choose one of moss-code");
  expect(errors[0]).not.toContain("internal");
});

test("wait attaches once and catches a change even during its first snapshot", async () => {
  const { watchTask } = await import("../src/task/watch");
  let opens = 0, closes = 0, reads = 0;
  let tell: (e: Record<string, unknown>) => void;
  const calls: string[] = [];
  const output: string[] = [];
  const code = await runTaskCommand(["wait", "agent:s", "--timeout", "60"], {
    log: l => output.push(l), error: console.error, call: async () => { throw new Error("unexpected connection"); },
    watch: id => watchTask(id, async () => {
      opens++;
      return {
        onEvent(fn) { tell = fn; }, close() { closes++; },
        async request<T>(method: string) {
          calls.push(method);
          if (method === "session.get") {
            if (++reads === 1) tell({ type: "session_changed", session: { id } });
            return { session: { status: reads === 1 ? "prompting" : "idle" } } as T;
          }
          if (method === "session.history") return { events: [started(1), said(2, "done here"), ended(3)] } as T;
          return {} as T;
        },
      };
    }),
  });
  expect([code, opens, closes]).toEqual([0, 1, 1]);
  expect(calls).toEqual(["events.subscribe", "session.attach", "session.get", "session.get", "session.history"]);
  expect(output.at(-1)).toBe("done here");
});

test.each([
  [["start", "--agent", "moss-code", "--folder", ".", "--file", "home/Studio/a.md", "x"], "--file isn't for an agent's task"],
  [["start", "--agent", "moss-code", "--folder", ".", "--timeout", "5", "x"], "--timeout isn't for an agent's task"],
  [["start", "--agent", "moss-code", "--agent", "codex", "--folder", ".", "x"], "--agent is given twice"],
  [["start", "--bot", "Luna", "--folder", ".", "x"], "--folder isn't for a bot's task"],
  [["start", "--bot", "Luna", "--file", "/etc/hosts", "x"], "--file takes a path in the folder tree"],
  [["status", "agent:a", "--timeout", "5"], "status doesn't take --timeout"],
  [["wait", "agent:a", "--timeout", "5", "--timeout", "6"], "wait doesn't take --timeout twice"],
])("moss task %p is refused: an option the verb doesn't read is never passed over", async (argv, says) => {
  const err: string[] = [], asked: string[] = [];
  expect(await runTaskCommand(argv, { call: async (method) => { asked.push(method); return {}; }, log() {}, error: (l) => err.push(l) })).toBe(1);
  expect(err.join("\n")).toContain(says);
  expect(asked).toEqual([]);
});
