// DurableSessionHost (../durable-host.ts): first the SessionHost contract's own conformance suite (lane B's), run against
// the durable host as against B's fake, so the two route the same way; then what only a host with a log on disk does: survive a restart,
// repair a torn log, remember resends, hand notes and routine results to the next turn, count what needs the user.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STOPPED_BEFORE_RUN_WHY, type SessionView } from "@waifucave/moss-protocol";
import { ContractError, isContractError } from "../../contracts/common";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { advanceAndSettle, FakeClock, flush } from "../../contracts/fakes/clock";
import { runSessionHostConformance, type SessionHostHarness } from "../../contracts/conformance/session-host";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import type { DeliveredInput, SessionDriver, SessionRecord, TurnControl, TurnEnd, TurnInput, UserInput } from "../../contracts/session-host";
import { COMPACTION_HOLD_MAX_MS, DurableSessionHost, INTERRUPT_GRACE_MS, PUMP_RETRY_MS, sessionsDisk, WROTE_BOTS_MAX } from "../durable-host";
import { projectRecords } from "../wire";
import { MAX_RECORD_BYTES, SessionLogFile } from "../event-log";
import { sessionFolder, sessionLogPath, sessionMetaPath } from "../ids";
import { wireDeliveryId } from "../../links/outbox";

const homes: string[] = [];
function tempHome(): string {
  const home = mkdtempSync(join(tmpdir(), "moss-d-sessions-"));
  homes.push(home);
  return home;
}
afterEach(() => {
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true });
});

const user = (text: string, sentAt = 1, id = `m-${text}`): Omit<UserInput, "from"> => ({ text, device: "phone0000000000000", sentAt, clientMessageId: id });
const fromBot: DeliveredInput = { from: "bot", bot: "pack/luna", session: "s_luna", text: "The deploy finished." };
const inputs = (records: SessionRecord[]) => records.filter((r) => r.type === "input").map((r) => (r.type === "input" ? [r.input.from, r.disposition] : []));

// Lane B's conformance suite (review S15): the contract's own cases, the same ones its fake passes. The durable host
// also returns each input record's `seq` (`session.send`'s result); the harness leaves it out, as the contract does.
runSessionHostConformance((opts): SessionHostHarness => {
  const host = new DurableSessionHost({ home: tempHome(), ...opts });
  return {
    open: (spec, driver) => host.open(spec, driver),
    list: (filter) => host.list(filter),
    get: (id) => host.get(id),
    sendUser: async (id, input) => ({ disposition: (await host.sendUser(id, input)).disposition }),
    deliver: async (id, input) => ({ disposition: (await host.deliver(id, input)).disposition }),
    interrupt: (id) => host.interrupt(id),
    stop: (id, reason) => host.stop(id, reason),
    history: (id, o) => host.history(id, o),
    subscribe: (id, fn) => host.subscribe(id, fn),
    watch: (fn) => host.watch(fn),
    setAsleep: (id, asleep) => host.setAsleep(id, asleep),
    botsThatWrote: (id) => host.botsThatWrote(id),
    personWrote: (id) => host.personWrote(id),
    waitsInLine: (...of) => host.waitsInLine(...of),
    rewordWaiting: (...of) => host.rewordWaiting(...of),
    owe: (...of) => host.owe(...of),
  };
});

function thrown(fn: () => unknown): unknown {
  try {
    fn();
  } catch (err) {
    return err;
  }
  return undefined;
}

function stuckDriver(): FakeSessionDriver {
  const d = new FakeSessionDriver();
  d.interrupt = async () => {
    d.interrupts++;
  };
  return d;
}

function durable(home = tempHome(), clock = new FakeClock(), approvals?: FakeApprovalBroker) {
  const warnings: string[] = [];
  const host = new DurableSessionHost({ home, clock, ...(approvals ? { approvals } : {}), warn: (m) => warnings.push(m) });
  return { home, clock, host, warnings };
}

describe("a coding session another's agent started", () => {
  test("tells that one what came of its own turns, a stop of one among them; never of a turn the person started, a stop at rest, or one the person started themselves", async () => {
    const { host } = durable();
    const mine = new FakeSessionDriver(), one = new FakeSessionDriver(), theirs = new FakeSessionDriver();
    host.open({ id: "s_mine", kind: "coding", computer: "Studio", backend: "fake" }, mine);
    host.open({ id: "s_one", kind: "coding", computer: "Studio", backend: "fake", startedBy: { kind: "session", session: "s_mine" }, reports: true }, one);
    host.open({ id: "s_theirs", kind: "coding", computer: "Studio", backend: "fake" }, theirs);
    const told = () => host.history("s_mine").flatMap((r) => (r.type === "input" && r.input.from === "task-notification" ? [[r.input.agent, r.input.text]] : []));
    const from: DeliveredInput = { from: "session", session: "s_mine", text: "Write the tests." } as DeliveredInput;
    for (const [id, driver] of [["s_one", one], ["s_theirs", theirs]] as const) {
      await host.deliver(id, from);
      await flush();
      driver.end({ text: `Done in ${id}.` });
      await flush();
    }
    expect(told()).toEqual([["s_one", "Done in s_one."]]);
    await host.sendUser("s_one", user("and for me"));
    await flush();
    one.end({ text: "For you." });
    await flush();
    expect(told()).toHaveLength(1);
    await host.deliver("s_one", from);
    await flush();
    await host.stop("s_one");
    await flush();
    expect(told().slice(1)).toEqual([["s_one", "Stopped."]]);
    await host.stop("s_theirs");
    await flush();
    expect(told()).toHaveLength(2);
    await host.close();
  });
});

describe("where the session that started one doesn't take its report now", () => {
  const from: DeliveredInput = { from: "session", session: "s_mine", text: "Write the tests." } as DeliveredInput;
  const told = (host: DurableSessionHost) => host.history("s_mine").flatMap((r) => (r.type === "input" && r.input.from === "task-notification" ? [r.input.text] : []));
  const open = (host: DurableSessionHost, one: FakeSessionDriver, more: object = {}) => {
    host.open({ id: "s_mine", kind: "coding", computer: "Studio", backend: "fake" }, new FakeSessionDriver());
    host.open({ id: "s_one", kind: "coding", computer: "Studio", backend: "fake", startedBy: { kind: "session", session: "s_mine" }, ...more }, one);
  };

  test("stopped, it finds it once it is open again; the answer isn't lost, and doesn't start it by itself", async () => {
    const { host } = durable();
    const one = new FakeSessionDriver();
    open(host, one, { reports: true });
    await host.deliver("s_one", from);
    await flush();
    await host.stop("s_mine");
    one.end({ text: "Twelve rows, all pass." });
    await flush();
    expect([host.get("s_mine")?.status, told(host)]).toEqual(["stopped", []]);
    host.reopenStopped("s_mine", new FakeSessionDriver());
    await flush();
    expect(told(host)).toEqual(["Twelve rows, all pass."]);
    await host.close();
  });

  test("one that was a project's member, and a new session that goes on from one, tell it nothing", async () => {
    const host = new DurableSessionHost({ home: tempHome(), clock: new FakeClock(), computer: "Studio", warn: () => {} });
    const one = new FakeSessionDriver();
    // (A member whose project is over: it is still the main agent's by who started it.)
    open(host, one);
    host.open({ id: "s_two", kind: "coding", computer: "Studio", backend: "fake", startedBy: { kind: "session", session: "s_mine" }, reports: true }, new FakeSessionDriver());
    host.duplicate("s_two", "s_branch", "Two (branch)", { upTo: 0 });
    expect([host.handedMeta("s_two").reports, host.handedMeta("s_branch").reports, host.get("s_branch")?.startedBy]).toEqual([true, undefined, { kind: "user" }]);
    await host.deliver("s_one", from);
    await flush();
    one.end({ text: "Done." });
    await flush();
    expect(told(host)).toEqual([]);
    await host.close();
  });
});

describe("DurableSessionHost on disk", () => {
  test("a bot's conversation survives a restart: the same id, the same history, and the next seq after it", async () => {
    const { home, clock, host } = durable();
    const d1 = new FakeSessionDriver();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio", title: "Alpha" }, d1);
    await host.sendUser("b_alpha", user("hi"));
    await flush();
    d1.emit({ type: "assistant_message", text: "Hello!" });
    d1.end({ text: "Hello!", usage: { inputTokens: 12, outputTokens: 3 } });
    await flush();
    const before = host.history("b_alpha");
    await host.close();
    expect(d1.stopped).toBe(true);

    const again = new DurableSessionHost({ home, clock });
    expect(again.get("b_alpha")).toMatchObject({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio", title: "Alpha", status: "idle" });
    expect(again.history("b_alpha")).toEqual(before);
    expect(again.isAttached("b_alpha")).toBe(false);
    const d2 = new FakeSessionDriver();
    again.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d2);
    const sent = await again.sendUser("b_alpha", user("are you still there?"));
    expect(sent).toEqual({ disposition: "turn", seq: before.length });
    await flush();
    expect(d2.turns.map((t) => t.input)).toMatchObject([{ from: "user", text: "are you still there?" }]);

    const lines = readFileSync(sessionLogPath(home, "alpha", "b_alpha"), "utf8").trimEnd().split("\n");
    expect(lines.map((l) => (JSON.parse(l) as SessionRecord).seq)).toEqual(lines.map((_, i) => i));
    expect(JSON.parse(readFileSync(sessionMetaPath(home, "alpha", "b_alpha"), "utf8"))).toMatchObject({ meta: 1, id: "b_alpha", kind: "bot", bot: "alpha" });
  });

  test("a turn running when the daemon stopped is recorded interrupted, and what was queued behind it runs on reattach", async () => {
    const { home, clock, host } = durable();
    // A driver still winding down its turn when the process dies: the user's interrupt is recorded and queued.
    const d1 = stuckDriver();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d1);
    await host.deliver("b_alpha", fromBot);
    await flush();
    expect(await host.sendUser("b_alpha", user("are you there?"))).toMatchObject({ disposition: "interrupted" });
    // The daemon dies here, without a word to its sessions.

    const again = new DurableSessionHost({ home, clock });
    await flush();
    expect(again.history("b_alpha").filter((r) => r.type === "turn_ended")).toMatchObject([{ end: { reason: "interrupted" } }]);
    expect(again.get("b_alpha")?.status).toBe("idle");
    const d2 = new FakeSessionDriver();
    again.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d2);
    await flush();
    expect(d2.turns.map((t) => t.input)).toMatchObject([{ from: "user", text: "are you there?" }]);
    expect(d1.turns).toHaveLength(1);
  });

  test("a stop cut off at its bound: the running turn's end is recorded as the release starts, before the driver answers", async () => {
    const { home, clock, host } = durable();
    // A driver slow to interrupt and to stop (try 9's stop took about 20 s): neither answers before the process ends.
    const d1 = new FakeSessionDriver();
    let stops = 0;
    d1.interrupt = () => new Promise<void>(() => {});
    d1.stop = () => { stops++; return new Promise<void>(() => {}); };
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d1);
    await host.sendUser("b_alpha", user("a long one"));
    await flush();
    expect(host.get("b_alpha")?.status).toBe("prompting");
    // The daemon's stop: every bot conversation lets go at once, and the end is in the log before anything is awaited.
    void host.endTurnsForStop();
    expect(host.history("b_alpha", { written: true }).filter((r) => r.type === "turn_ended")).toMatchObject([{ end: { reason: "interrupted" } }]);
    // A second release (the bot side's own close) waits for the same one: no second stop is asked of the driver.
    void host.release("b_alpha");
    await flush();
    // Something the driver says late, after the end, isn't recorded: it would read as a turn still running.
    d1.emit({ type: "tool_call", callId: "c-late", name: "Bash", input: {} });
    expect(host.history("b_alpha").some((r) => r.type === "driver" && (r.event as { callId?: string }).callId === "c-late")).toBe(false);
    // The process ends here, at the stop's bound, with the driver still not answering.
    await advanceAndSettle(clock, INTERRUPT_GRACE_MS - 1);
    expect(stops).toBe(0);

    const again = new DurableSessionHost({ home, clock: new FakeClock() });
    expect(again.history("b_alpha").filter((r) => r.type === "turn_ended")).toHaveLength(1);
    expect(again.get("b_alpha")?.status).toBe("idle");
    const d2 = new FakeSessionDriver();
    again.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d2);
    await again.sendUser("b_alpha", user("are you back?"));
    await flush();
    expect(d2.turns.map((t) => t.input)).toMatchObject([{ from: "user", text: "are you back?" }]);
  });

  test("a release during a script keeps the parent on the interrupted action", async () => {
    const { host } = durable();
    const d = new FakeSessionDriver();
    d.interrupt = () => new Promise<void>(() => {});
    d.stop = () => new Promise<void>(() => {});
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d);
    await host.sendUser("b_alpha", user("read a file"));
    await flush();
    d.emit({ type: "tool_call", callId: "outer", name: "exec" });
    d.emit({ type: "tool_call", callId: "inner", parentCallId: "outer", name: "read" });
    void host.release("b_alpha");
    const results = host.history("b_alpha", { written: true }).flatMap((r) => r.type === "driver" && r.event.type === "tool_result" ? [r.event] : []);
    expect(results).toHaveLength(2);
    expect(results.find((r) => r.callId === "inner")).toMatchObject({ parentCallId: "outer", interrupted: true, isError: true });
    expect(results.find((r) => r.callId === "outer")).not.toHaveProperty("parentCallId");
  });

  test("a release mid tool call: the open call gets its interrupted result before the turn's end, and the driver's late result is dropped", async () => {
    const { home, host } = durable();
    const d1 = new FakeSessionDriver();
    d1.interrupt = () => new Promise<void>(() => {});
    d1.stop = () => new Promise<void>(() => {});
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d1);
    await host.sendUser("b_alpha", user("use the tool"));
    await flush();
    d1.emit({ type: "tool_call", callId: "c-1", name: "Echo", input: { text: "acceptance-hold" } });
    d1.emit({ type: "tool_call", callId: "c-done", name: "Echo", input: { text: "quick" } });
    d1.emit({ type: "tool_result", callId: "c-done", output: "acceptance-echo-pong: quick", isError: false });
    void host.release("b_alpha");
    // The call's result came late, after the end: not recorded.
    d1.emit({ type: "tool_result", callId: "c-1", output: "acceptance-echo-pong: acceptance-hold", isError: false });
    await flush();
    const tail = host.history("b_alpha").filter((r) => r.type !== "status").slice(-2);
    expect(tail).toMatchObject([
      { type: "driver", event: { type: "tool_result", callId: "c-1", isError: true, output: expect.stringContaining("Interrupted") } },
      { type: "turn_ended", end: { reason: "interrupted" } },
    ]);
    const results = host.history("b_alpha").filter((r) => r.type === "driver" && r.event.type === "tool_result");
    expect(results.map((r) => (r.type === "driver" ? r.event.callId : undefined))).toEqual(["c-done", "c-1"]);
    // A restart finds nothing open: no second result, no second end.
    const again = new DurableSessionHost({ home, clock: new FakeClock() });
    expect(again.history("b_alpha").filter((r) => r.type === "turn_ended")).toHaveLength(1);
    expect(again.history("b_alpha").filter((r) => r.type === "driver" && r.event.type === "tool_result")).toHaveLength(2);
  });

  const asked = (callId: string) => ({ type: "question_asked", callId, questions: [{ question: `Which, ${callId}?`, header: "Pick", options: [{ label: "a" }, { label: "b" }], multiSelect: false }] });
  const resolvedOf = (host: DurableSessionHost, id: string) => host.history(id).flatMap((r) => (r.type === "driver" && r.event.type === "question_resolved" ? [r.event] : []));

  test("a bot's open question card survives the turn's end, a release and a restart: it is still open, counted, and not resolved by anyone", async () => {
    const { home, host } = durable();
    const d = new FakeSessionDriver();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d);
    await host.sendUser("b_alpha", user("ask me"));
    await flush();
    d.emit({ type: "tool_call", callId: "q1", name: "AskUserQuestion", input: {} });
    d.emit(asked("q1"));
    d.emit({ type: "tool_result", callId: "q1", output: "Asked.", isError: true });
    d.end({ reason: "completed" } as never);
    await flush();
    expect(host.get("b_alpha")?.needsYou?.questions).toBe(1);
    await host.sendUser("b_alpha", user("something else", 2));
    await flush();
    expect(host.get("b_alpha")?.needsYou?.questions).toBe(1);   // a new message does not withdraw it
    await host.release("b_alpha");
    for (let round = 0; round < 2; round++) {
      const again = new DurableSessionHost({ home, clock: new FakeClock() });
      expect(again.get("b_alpha")?.needsYou?.questions).toBe(1);
      expect(again.openQuestions("b_alpha").map((q) => q.callId)).toEqual(["q1"]);
      expect(resolvedOf(again, "b_alpha")).toEqual([]);
    }
  });

  test("a crash with a bot's card open (no release, a turn running): the dead turn is closed at the next open and the card is open still", async () => {
    const { home, host } = durable();
    const d = new FakeSessionDriver();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d);
    await host.sendUser("b_alpha", user("ask me"));
    await flush();
    d.emit(asked("q1"));
    // The process dies here: nothing else is written.
    const again = new DurableSessionHost({ home, clock: new FakeClock() });
    await flush();
    expect(again.get("b_alpha")?.needsYou?.questions).toBe(1);
    expect(again.history("b_alpha").filter((r) => r.type === "turn_ended")).toHaveLength(1);
    expect(resolvedOf(again, "b_alpha")).toEqual([]);
  });

  test("a reminder reaches the other window, survives a restart and ends when the person writes", async () => {
    const { host, home } = durable();
    const d = new FakeSessionDriver();
    const id = "s_code";
    host.open({ id, kind: "coding", computer: "Studio", backend: "fake" }, d);
    await host.sendUser(id, user("Make a list"));
    await flush();
    d.emit({ type: "agent_text", text: "Ready. Shall I sort it?" });
    d.end();
    await flush();
    const seq = host.history(id).find((r) => r.type === "driver" && r.event.type === "agent_text")!.seq;
    const question = { seq, start: 7, end: 23 };
    const seen: SessionView[] = [];
    host.watch((v) => seen.push(v));
    host.rememberInput(id, question);
    await flush();
    expect(seen.at(-1)).toMatchObject({ inputQuestion: question, needsYou: { cards: 0, questions: 0 } });
    host.showInputQuestions(false);
    expect(host.get(id)?.inputQuestion).toBeUndefined();
    host.showInputQuestions(true);
    expect(host.list()[0]?.inputQuestion).toEqual(question);
    expect(durable(home).host.get(id)?.inputQuestion).toEqual(question);
    await host.deliver(id, fromBot);
    await flush();
    expect(host.get(id)?.inputQuestion).toEqual(question);
    await host.sendUser(id, user("Sort by date", 2));
    await flush();
    expect(host.get(id)?.inputQuestion).toBeUndefined();
    expect(durable(home).host.get(id)?.inputQuestion).toBeUndefined();
  });

  test("putting a reminder away names that reply alone and an old judgement can't restore it", async () => {
    const { host, home } = durable();
    const id = "s_code", driver = new FakeSessionDriver();
    host.open({ id, kind: "coding", computer: "Studio", backend: "fake" }, driver);
    await host.sendUser(id, user("Check the two copies"));
    await flush();
    driver.emit({ type: "agent_text", text: "Which copy?" });
    driver.end();
    await flush();
    const seq = host.history(id).find((r) => r.type === "driver" && r.event.type === "agent_text")!.seq;
    const question = { seq, start: 0, end: 11 };
    host.rememberInput(id, question);
    host.setOwn(id, { dismissQuestion: seq - 1 });
    expect(host.get(id)?.inputQuestion).toEqual(question);
    host.setOwn(id, { dismissQuestion: seq });
    const again = durable(home).host;
    again.rememberInput(id, question);
    expect(again.get(id)?.inputQuestion).toBeUndefined();
  });

  test("a coding session's blocking question: an engine stop or a crash resolves it with its cause and \"Needs you\" stops counting it; the person's Stop does not set the cause", async () => {
    const { home, host } = durable();
    const d = new FakeSessionDriver();
    host.open({ id: "s_code", kind: "coding", computer: "Studio", backend: "claude-code" }, d);
    await host.sendUser("s_code", user("go"));
    await flush();
    d.emit(asked("q1"));
    expect(host.get("s_code")?.needsYou?.questions).toBe(1);
    // The person's Stop: the bridge withdraws it (a driver's own record, no stop of the engine going on).
    d.emit({ type: "question_resolved", callId: "q1", answers: {}, by: "aborted" });
    await host.interrupt("s_code");
    expect(resolvedOf(host, "s_code")).toEqual([{ type: "question_resolved", callId: "q1", answers: {}, by: "aborted" }]);
    // An engine stop: a question open at the release is resolved, with the cause.
    const stopped = durable();
    const d1 = new FakeSessionDriver();
    stopped.host.open({ id: "s_code", kind: "coding", computer: "Studio", backend: "claude-code" }, d1);
    await stopped.host.sendUser("s_code", user("again", 3));
    await flush();
    d1.emit(asked("q2"));
    await stopped.host.endTurnsForStop();
    expect(resolvedOf(stopped.host, "s_code").at(-1)).toEqual({ type: "question_resolved", callId: "q2", answers: {}, by: "aborted", cause: "engine-stopped" });
    expect(stopped.host.get("s_code")?.needsYou?.questions).toBe(0);
    // A crash (nothing written at all): the next open resolves what was left, the cause named.
    const crashed = durable();
    const d2 = new FakeSessionDriver();
    crashed.host.open({ id: "s_code", kind: "coding", computer: "Studio", backend: "claude-code" }, d2);
    await crashed.host.sendUser("s_code", user("go"));
    await flush();
    d2.emit(asked("q9"));
    const restarted = new DurableSessionHost({ home: crashed.home, clock: new FakeClock() });
    await flush();
    expect(resolvedOf(restarted, "s_code")).toEqual([{ type: "question_resolved", callId: "q9", answers: {}, by: "aborted", cause: "engine-stopped" }]);
    expect(restarted.get("s_code")?.needsYou?.questions).toBe(0);
    void home;
  });

  test("a blocking question the bridge withdraws while the session is being stopped or released carries the cause, whoever writes the withdrawal", async () => {
    let ran = 0;
    for (const how of ["stop", "release"] as const) {
      const { host } = durable();
      const d = new FakeSessionDriver();
      d.interrupt = async () => { d.emit({ type: "question_resolved", callId: "q1", answers: {}, by: "aborted" }); };
      d.stop = async () => { d.emit({ type: "question_resolved", callId: "q1", answers: {}, by: "aborted" }); };
      host.open({ id: "b_side", kind: how === "stop" ? "coding" : "side-thread", ...(how === "stop" ? { backend: "claude-code" } : { bot: "alpha", routine: "r" }), computer: "Studio" } as never, d);
      await host.sendUser("b_side", user("go")).catch(() => undefined);
      if (how === "release") await host.deliver("b_side", { from: "routine", routine: "r", name: "r", sideThread: "b_side", text: "go" } as never).catch(() => undefined);
      await flush();
      d.emit(asked("q1"));
      ran++;
      if (how === "stop") await host.stop("b_side"); else await host.release("b_side");
      const out = resolvedOf(host, "b_side");
      expect(out[0]).toMatchObject({ by: "aborted", cause: "engine-stopped" });
      expect(out).toHaveLength(1);
    }
    expect(ran).toBe(2);
  });

  describe("a bot's question an engine stop withdrew before bot questions were open cards", () => {
    /** The old log: the question asked, withdrawn by the bridge's abort, the call closed by the core's own result at the release. */
    async function oldRecord(after?: (host: DurableSessionHost, d: FakeSessionDriver) => Promise<void>, stopPress = false) {
      const { home, host } = durable();
      const d = new FakeSessionDriver();
      d.interrupt = async () => {};
      host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d);
      await host.sendUser("b_alpha", user("ask me"));
      await flush();
      d.emit({ type: "tool_call", callId: "q1", name: "AskUserQuestion", input: {} });
      d.emit(asked("q1"));
      d.emit({ type: "question_resolved", callId: "q1", answers: {}, by: "aborted" });
      if (stopPress) {
        // A Stop press: the runtime answers the cut call itself before the turn ends.
        d.emit({ type: "tool_result", callId: "q1", output: "[interrupted]", isError: true, interrupted: true });
        await host.interrupt("b_alpha");
        d.end({ reason: "interrupted" } as never);
        await flush();
      } else {
        await host.release("b_alpha");
      }
      if (after !== undefined) await after(host, d);
      return home;
    }

    test("it is asked again at the next open, once: an open card with its text, counted", async () => {
      const home = await oldRecord();
      const again = new DurableSessionHost({ home, clock: new FakeClock() });
      expect(again.openQuestions("b_alpha").map((q) => q.callId)).toEqual(["q1"]);
      expect(again.get("b_alpha")?.needsYou?.questions).toBe(1);
      const asks = again.history("b_alpha").filter((r) => r.type === "driver" && r.event.type === "question_asked");
      expect(asks).toHaveLength(2);
      const third = new DurableSessionHost({ home, clock: new FakeClock() });
      expect(third.history("b_alpha").filter((r) => r.type === "driver" && r.event.type === "question_asked")).toHaveLength(2);
      expect(third.openQuestions("b_alpha")).toHaveLength(1);
    });

    test("not when a Stop press withdrew it (the runtime's own [interrupted] result, not the core's)", async () => {
      const home = await oldRecord(undefined, true);
      const again = new DurableSessionHost({ home, clock: new FakeClock() });
      expect(again.openQuestions("b_alpha")).toEqual([]);
      expect(again.get("b_alpha")?.needsYou?.questions).toBe(0);
    });

    test("not when the conversation went on after it (a message of the person's)", async () => {
      const home = await oldRecord(async (host) => { await host.sendUser("b_alpha", user("never mind", 5)); await flush(); });
      const again = new DurableSessionHost({ home, clock: new FakeClock() });
      expect(again.openQuestions("b_alpha")).toEqual([]);
    });
  });

  test("after a user's interrupt the next turn's first events are kept, and a late event of the turn before is dropped", async () => {
    const { clock, host } = durable();
    // A driver that never ends an interrupted turn (the host cuts it loose after the grace), keeping each turn's control.
    const ctls: TurnControl[] = [];
    const ends: ((e: TurnEnd) => void)[] = [];
    const d: SessionDriver = {
      canFold: false,
      turn: (_i: TurnInput, c: TurnControl) => { ctls.push(c); return new Promise<TurnEnd>((r) => ends.push(r)); },
      interrupt: async () => {},
      stop: async () => {},
    };
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d);
    await host.sendUser("b_alpha", user("first"));
    await flush();
    expect(await host.sendUser("b_alpha", user("second", 2, "m-second"))).toMatchObject({ disposition: "interrupted" });
    await advanceAndSettle(clock, INTERRUPT_GRACE_MS + 1);
    expect(ctls).toHaveLength(2);
    // The second turn's first event, right away, is kept; the first turn's late call is not.
    ctls[1]!.record({ type: "assistant_message", text: "second's reply" });
    ctls[0]!.record({ type: "tool_call", callId: "c-late", name: "Bash", input: {} });
    const driverEvents = host.history("b_alpha").filter((r) => r.type === "driver").map((r) => (r.type === "driver" ? r.event : undefined));
    expect(driverEvents.some((e) => e?.type === "assistant_message" && e.text === "second's reply")).toBe(true);
    expect(driverEvents.some((e) => e?.callId === "c-late")).toBe(false);
    ends[1]!({ reason: "end_turn" });
    await flush();
  });

  test("a fold the driver never took: back in line on release, recorded so (a restart keeps it), and never handed to a late subscriber", async () => {
    const { home, host } = durable();
    let ctl: TurnControl | undefined;
    // A driver that folds, but hasn't subscribed yet when the turn is released, and never answers.
    const late: SessionDriver = {
      canFold: true,
      turn: (_input: TurnInput, c: TurnControl) => { ctl = c; return new Promise<TurnEnd>(() => {}); },
      interrupt: () => new Promise<void>(() => {}),
      stop: () => new Promise<void>(() => {}),
    };
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, late);
    await host.sendUser("b_alpha", user("first"));
    await flush();
    expect(await host.deliver("b_alpha", fromBot)).toMatchObject({ disposition: "folded" });
    void host.release("b_alpha");
    // Subscribing now hands nothing: what it held went back in line.
    const handed: TurnInput[] = [];
    ctl!.onFold((i) => handed.push(i));
    expect(handed).toEqual([]);
    await flush();
    const requeued = host.history("b_alpha").filter((r) => r.type === "input" && r.requeues !== undefined);
    expect(requeued).toMatchObject([{ disposition: "queued", input: { from: "bot", text: fromBot.text } }]);
    // Shown once: the put-back record isn't a second message on the wire.
    expect(projectRecords(host.history("b_alpha"), { kind: "bot", botsOwn: true }).filter((e) => e.type === "bot_message")).toHaveLength(1);
    // The process ends; the next daemon runs the message.
    const again = new DurableSessionHost({ home, clock: new FakeClock() });
    const d2 = new FakeSessionDriver();
    again.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d2);
    await flush();
    expect(d2.turns.map((t) => t.input)).toMatchObject([{ from: "bot", text: fromBot.text }]);
  });

  test("an agent that keeps its notes gets them with its next turn: one given while it works too, and over a restart those of a turn that took none", async () => {
    const { home, clock, host } = durable();
    const keeper = () => { const d = new FakeSessionDriver({ canFold: false }), got: string[][] = [], turn = d.turn.bind(d); const said = (i: TurnInput) => ("text" in i ? i.text : ""); d.turn = (i, c) => { got.push([said(i), ...(said(i).startsWith("/") ? [] : c.takeNotes?.() ?? []).map(said)]); return turn(i, c); }; return Object.assign(d, { got, keepsNotes: () => true }); };
    const note = (text: string): DeliveredInput => ({ from: "note", label: "Project", text, by: { kind: "core" } });
    const spec = { id: "c_lead", kind: "coding" as const, computer: "Studio", backend: "codex", root: "home/Studio/a" };
    const d1 = keeper();
    host.open(spec, d1);
    await host.deliver("c_lead", note("one"));
    await host.sendUser("c_lead", user("/compact"));
    await flush();
    await host.deliver("c_lead", note("two"));
    d1.end();
    await flush();
    await host.close();
    const d2 = keeper(), again = new DurableSessionHost({ home, clock });
    again.open(spec, d2);
    await again.sendUser("c_lead", user("go on"));
    await flush();
    d2.end();
    await flush();
    await again.sendUser("c_lead", user("and then"));
    await flush();
    expect([d1.got, d2.got]).toEqual([[["/compact"]], [["go on", "one", "two"], ["and then"]]]);
    d2.end();
    await flush();
    await again.close();
  });

  test("a second malformed history in this conversation gives a different way on, including after reopening", async () => {
    const { home, clock, host } = durable();
    const meta = { id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" } as const;
    let press = 0;
    const fail = async (h: DurableSessionHost, d: FakeSessionDriver, code = "malformed_request") => {
      await h.sendUser(meta.id, user("go", 1, "press-" + ++press));
      await flush();
      d.emit({ type: "agent_error", code, message: code === "server" ? "Try again." : "Shorten this chat." });
      d.end({ reason: "failed", failure: "error" });
      await flush();
      return h.history(meta.id).flatMap((r) => r.type === "driver" && r.event.type === "agent_error" ? [r.event] : []).at(-1);
    };
    const first = new FakeSessionDriver();
    host.open(meta, first);
    expect(await fail(host, first)).toMatchObject({ code: "malformed_request" });
    await host.close();
    const again = new DurableSessionHost({ home, clock }), second = new FakeSessionDriver();
    again.open(meta, second);
    expect(await fail(again, second)).toMatchObject({ code: "history_still_invalid", message: expect.stringContaining("still") });
    await again.sendUser(meta.id, user("ok"));
    await flush(); second.end(); await flush();
    expect(await fail(again, second)).toMatchObject({ code: "malformed_request" });
    expect(await fail(again, second, "server")).toMatchObject({ code: "server" });
    expect(await fail(again, second, "server")).toMatchObject({ code: "retry_still_failed", message: expect.stringContaining("Wait") });
    await again.close();
  });

  test("a failed turn doesn't end a bot's conversation: it is recorded, what waits runs, and it reopens after a restart", async () => {
    const { home, clock, host } = durable();
    // A driver that can't fold, so the bot's message waits for a turn of its own.
    const d1 = new FakeSessionDriver({ canFold: false });
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d1);
    await host.sendUser("b_alpha", user("hi"));
    await flush();
    expect(await host.deliver("b_alpha", fromBot)).toMatchObject({ disposition: "queued" });
    d1.end({ reason: "failed", failure: "sign-in", text: "sign in to Anthropic again" });
    await flush();
    // The bot's message waiting behind the failed turn runs next; the conversation is open throughout.
    expect(d1.turns.map((t) => t.input.from)).toEqual(["user", "bot"]);
    expect(host.get("b_alpha")).toMatchObject({ status: "prompting" });
    expect(host.get("b_alpha")?.failure).toBeUndefined();
    d1.end();
    await flush();
    expect(host.history("b_alpha").filter((r) => r.type === "turn_ended").map((r) => (r.type === "turn_ended" ? r.end.reason : ""))).toEqual(["failed", "end_turn"]);
    expect(await host.sendUser("b_alpha", user("still there?"))).toMatchObject({ disposition: "turn" });
    await flush();
    d1.end({ reason: "failed", failure: "error" });
    await flush();
    expect(host.get("b_alpha")?.status).toBe("idle");
    await host.close();

    const again = new DurableSessionHost({ home, clock });
    expect(again.get("b_alpha")?.status).toBe("idle");
    const d2 = new FakeSessionDriver();
    again.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d2);
    expect(await again.sendUser("b_alpha", user("and now?"))).toMatchObject({ disposition: "turn" });
  });

  test("a torn last line is dropped; a corrupt line in the middle is a lost record, with the file copied aside first", async () => {
    const { home, clock, host } = durable();
    const d = new FakeSessionDriver();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d);
    await host.sendUser("b_alpha", user("one"));
    await flush();
    d.end();
    await flush();
    const n = host.length("b_alpha");
    const path = sessionLogPath(home, "alpha", "b_alpha");
    appendFileSync(path, '{"type":"input","seq":');
    const a = durable(home, clock);
    expect(a.host.length("b_alpha")).toBe(n);
    expect(a.warnings.join("\n")).toContain("unfinished last line");
    expect(readFileSync(path, "utf8").endsWith("\n")).toBe(true);

    const lines = readFileSync(path, "utf8").trimEnd().split("\n");
    lines[1] = "not json";
    writeFileSync(path, `${lines.join("\n")}\n`);
    const b = durable(home, clock);
    expect(b.host.length("b_alpha")).toBe(n);
    expect(b.host.history("b_alpha")[1]).toMatchObject({ type: "driver", event: { type: "record_lost" } });
    expect(b.warnings.join("\n")).toContain("unreadable record(s) in the middle");
    expect(readdirSync(join(home, "transcripts", "alpha")).some((f) => f.includes(".corrupt-"))).toBe(true);
    // The log goes on after its last record.
    b.host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver());
    expect((await b.host.sendUser("b_alpha", user("two"))).seq).toBe(n);
  });

  test("a resend of the same client message is not a second message, across a restart too", async () => {
    const { home, clock, host } = durable();
    const d = new FakeSessionDriver();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d);
    const first = await host.sendUser("b_alpha", user("hi", 1, "client-1"));
    const again = await host.sendUser("b_alpha", user("hi", 1, "client-1"));
    expect(again).toEqual(first);
    expect(inputs(host.history("b_alpha"))).toEqual([["user", "turn"]]);
    await host.close();
    const restored = new DurableSessionHost({ home, clock });
    restored.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver());
    expect(await restored.sendUser("b_alpha", user("hi", 1, "client-1"))).toEqual(first);
    expect(inputs(restored.history("b_alpha"))).toEqual([["user", "turn"]]);
  });

  test("a note reaches the model: folded now into a running turn, or into the next turn as it starts", async () => {
    const { host } = durable();
    const d = new FakeSessionDriver();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d);
    const note: DeliveredInput = { from: "note", label: "Forecast", text: "Rain after 4", by: { kind: "plugin", pluginId: "weather" } };
    expect(await host.deliver("b_alpha", note)).toMatchObject({ disposition: "note" });
    await host.sendUser("b_alpha", user("should I bike?"));
    await flush();
    expect(d.turns[0]!.folded).toMatchObject([{ from: "note", text: "Rain after 4" }]);
    await host.deliver("b_alpha", { ...note, text: "Storm warning" });
    expect(d.turns[0]!.folded.map((i) => (i.from === "note" ? i.text : ""))).toEqual(["Rain after 4", "Storm warning"]);
    d.end();
    await flush();
    await host.sendUser("b_alpha", user("and tomorrow?"));
    await flush();
    expect(d.turns[1]!.folded).toEqual([]);
  });

  test("a routine's result posts into an idle bot's conversation without starting a turn, and reaches its next turn", async () => {
    const { host } = durable();
    const d = new FakeSessionDriver();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d);
    const result: DeliveredInput = { from: "routine", routine: "r_morning", name: "Morning brief", sideThread: "t_1", text: "3 new issues." };
    expect(await host.deliver("b_alpha", result)).toMatchObject({ disposition: "note" });
    await flush();
    expect(d.turns).toEqual([]);
    await host.sendUser("b_alpha", user("anything new?"));
    await flush();
    expect(d.turns[0]).toMatchObject({ input: { from: "user" }, folded: [{ from: "routine", text: "3 new issues." }] });
  });

  test("a routine result given as a notification starts the bot's turn, and folds into a running one", async () => {
    const { host } = durable();
    const d = new FakeSessionDriver();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d);
    const notice: DeliveredInput = { from: "routine", routine: "r_morning", name: "Morning brief", sideThread: "t_1", text: "3 new issues.", failed: false, notify: true, at: 7 };
    expect(await host.deliver("b_alpha", notice)).toMatchObject({ disposition: "turn" });
    await flush();
    expect(d.turns[0]).toMatchObject({ origin: "routine", input: { from: "routine", notify: true, text: "3 new issues." } });
    // While that turn runs, another notification folds into it.
    expect(await host.deliver("b_alpha", { ...notice, sideThread: "t_2", routine: "r_evening", text: "1 new issue." })).toMatchObject({ disposition: "folded" });
    await flush();
    expect(d.turns).toHaveLength(1);
    expect(d.turns[0]!.folded).toMatchObject([{ from: "routine", sideThread: "t_2", text: "1 new issue." }]);
    d.end();
    await flush();
    // A posted result (the shown fallback) never starts a turn, as before.
    expect(await host.deliver("b_alpha", { from: "routine", routine: "r_morning", name: "Morning brief", sideThread: "t_3", text: "shown" })).toMatchObject({ disposition: "note" });
    await flush();
    expect(d.turns).toHaveLength(1);
  });

  test("a routine's report to a bot conversation that has stopped is refused: no turn can take it, and nothing is recorded of it", async () => {
    const { host } = durable();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver());
    await host.stop("b_alpha", "stopped by the user");
    expect(isContractError(await host.deliver("b_alpha", { from: "routine", routine: "r_x", name: "Check", sideThread: "t_10", text: "x", notify: true }).catch((e: unknown) => e), "closed")).toBe(true);
    expect(host.history("b_alpha").filter((r) => r.type === "input")).toEqual([]);
  });

  test("a dormant session takes deliveries, and runs them when its driver is attached", async () => {
    const { home, clock, host } = durable();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver());
    await host.release("b_alpha");
    expect(await host.deliver("b_alpha", fromBot)).toMatchObject({ disposition: "queued" });
    expect(await host.deliver("b_alpha", { from: "note", label: "N", text: "a note", by: { kind: "core" } })).toMatchObject({ disposition: "note" });
    const restored = new DurableSessionHost({ home, clock });
    const d = new FakeSessionDriver();
    restored.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d);
    await flush();
    expect(d.turns).toMatchObject([{ input: { from: "bot", text: "The deploy finished." }, folded: [{ from: "note", text: "a note" }] }]);
  });

  test("release interrupts the running turn and leaves the session dormant; open picks it up again", async () => {
    const { host } = durable();
    const d1 = new FakeSessionDriver();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d1);
    await host.sendUser("b_alpha", user("long task"));
    await flush();
    await host.release("b_alpha");
    expect(d1.stopped).toBe(true);
    expect(host.isAttached("b_alpha")).toBe(false);
    expect(host.get("b_alpha")?.status).toBe("idle");
    expect(host.history("b_alpha").filter((r) => r.type === "turn_ended")).toMatchObject([{ end: { reason: "interrupted" } }]);
    expect(isContractError(thrown(() => host.open({ id: "b_alpha", kind: "side-thread", bot: "alpha", computer: "Studio" }, new FakeSessionDriver())), "conflict")).toBe(true);
    const d2 = new FakeSessionDriver();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d2);
    expect(isContractError(thrown(() => host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver())), "conflict")).toBe(true);
  });

  test("the needs-you counts: the session's pending cards and its unanswered questions", async () => {
    const clock = new FakeClock();
    const approvals = new FakeApprovalBroker({ clock });
    const { host } = durable(tempHome(), clock, approvals);
    const d = new FakeSessionDriver();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d);
    expect(host.get("b_alpha")?.needsYou).toEqual({ cards: 0, questions: 0 });
    await host.sendUser("b_alpha", user("clean up"));
    await flush();
    const card = approvals.request({ kind: "tool", session: "b_alpha", origin: "user", computers: ["Studio"], effect: "delete", fields: {} });
    await flush();
    d.emit({ type: "question_asked", callId: "q1", questions: [{ question: "Which folder?", header: "Folder", options: [{ label: "a" }, { label: "b" }], multiSelect: false }] });
    expect(host.get("b_alpha")?.needsYou).toEqual({ cards: 1, questions: 1 });
    d.emit({ type: "question_resolved", callId: "q1", answers: { "Which folder?": "a" }, by: "user" });
    expect(host.get("b_alpha")?.needsYou).toEqual({ cards: 1, questions: 0 });
    await host.sendUser("b_alpha", user("never mind"));
    await card;
    await flush();
    expect(host.get("b_alpha")?.needsYou).toEqual({ cards: 0, questions: 0 });
  });

  test("the open questions keep what was asked (the call, the record, the time, the questions), across a restart, until the answer", async () => {
    const { home, clock, host } = durable();
    const d = new FakeSessionDriver();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d);
    await host.sendUser("b_alpha", user("clean up"));
    await flush();
    expect(host.openQuestions("b_alpha")).toEqual([]);
    expect(host.openQuestions("b_none")).toEqual([]);
    const asked = [{ question: "Which folder?", header: "Folder", options: [{ label: "a" }, { label: "b" }], multiSelect: false }];
    d.emit({ type: "question_asked", callId: "q1", questions: asked });
    clock.advance(1000);
    d.emit({ type: "question_asked", callId: "q2", questions: [{ question: "Name?", options: [], multiSelect: false }] });
    const open = host.openQuestions("b_alpha");
    expect(open.map((q) => q.callId)).toEqual(["q1", "q2"]);
    expect(open[0]).toMatchObject({ callId: "q1", questions: asked });
    expect(open[1]!.askedAt - open[0]!.askedAt).toBe(1000);
    expect(open[1]!.seq).toBeGreaterThan(open[0]!.seq);
    d.emit({ type: "question_resolved", callId: "q1", answers: { "Which folder?": "a" }, by: "user" });
    expect(host.openQuestions("b_alpha").map((q) => q.callId)).toEqual(["q2"]);
    // A restart rebuilds it from the log, with its questions and time.
    const again = durable(home, clock).host;
    expect(again.openQuestions("b_alpha")).toEqual(open.slice(1));
    expect(again.get("b_alpha")?.needsYou?.questions).toBe(1);
  });

  test("streaming events reach onTransient listeners and never the log", async () => {
    const { host } = durable();
    const d = new FakeSessionDriver();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d);
    const streamed: string[] = [];
    host.onTransient("b_alpha", (e) => streamed.push(String(e.type)));
    await host.sendUser("b_alpha", user("hi"));
    await flush();
    d.emit({ type: "assistant_delta", delta: "Hel" });
    d.emit({ type: "assistant_message", text: "Hello" });
    expect(streamed).toEqual(["assistant_delta"]);
    expect(host.history("b_alpha").filter((r) => r.type === "driver").map((r) => (r.type === "driver" ? r.event.type : ""))).toEqual(["assistant_message"]);
  });

  test("a driver that never ends its interrupted turn has it ended for it", async () => {
    const { clock, host } = durable();
    const stuck = stuckDriver();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, stuck);
    await host.deliver("b_alpha", fromBot);
    await flush();
    await host.sendUser("b_alpha", user("hello?"));
    await flush();
    expect(stuck.turns).toHaveLength(1);
    expect(host.get("b_alpha")?.status).toBe("cancelling");
    clock.advance(INTERRUPT_GRACE_MS);
    await flush();
    expect(stuck.turns.map((t) => t.input.from)).toEqual(["bot", "user"]);
    expect(host.history("b_alpha").filter((r) => r.type === "turn_ended")).toMatchObject([{ end: { reason: "interrupted" } }]);
  });

  test("ids a file system might refuse are named by their hash; the meta keeps the real id", async () => {
    const { home, clock, host } = durable();
    host.open({ id: "agent:7.alpha", kind: "agent", bot: "alpha", computer: "Studio" }, new FakeSessionDriver({ canFold: false }));
    await host.close();
    const files = readdirSync(join(home, "transcripts", "alpha"));
    expect(files.every((f) => /^h-[0-9a-f]{40}\.(ndjson|meta\.json)$/.test(f))).toBe(true);
    expect(new DurableSessionHost({ home, clock }).get("agent:7.alpha")?.kind).toBe("agent");
  });

  test("a meta file in the wrong folder is skipped", () => {
    const { home, clock, host } = durable();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver());
    const meta = readFileSync(sessionMetaPath(home, "alpha", "b_alpha"), "utf8");
    rmSync(join(home, "transcripts", "alpha"), { recursive: true });
    mkdirSync(join(home, "transcripts", "luna"), { recursive: true });
    writeFileSync(join(home, "transcripts", "luna", "b_alpha.meta.json"), meta);
    const b = durable(home, clock);
    expect(b.host.get("b_alpha")).toBeUndefined();
    expect(b.warnings.join("\n")).toContain("whose files live elsewhere");
  });
});

describe("DurableSessionHost when things go wrong", () => {
  const open = (host: DurableSessionHost, driver = new FakeSessionDriver()) => {
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, driver);
    return driver;
  };

  test("a log whose meta was lost is picked up by `open`, never written over", async () => {
    const { home, clock, host } = durable();
    const d1 = open(host);
    for (const t of ["one", "two"]) {
      await host.sendUser("b_alpha", user(t));
      await flush();
      d1.end({ text: `re ${t}` });
      await flush();
    }
    const before = host.history("b_alpha");
    await host.close();
    writeFileSync(sessionMetaPath(home, "alpha", "b_alpha"), "{ not json");

    const again = durable(home, clock);
    expect(again.host.get("b_alpha")).toBeUndefined();
    const d2 = open(again.host);
    expect(again.warnings.join("\n")).toContain("picked up again");
    expect(again.host.history("b_alpha").slice(0, before.length)).toEqual(before);
    expect(await again.host.sendUser("b_alpha", user("three"))).toEqual({ disposition: "turn", seq: before.length });
    await flush();
    expect(d2.turns.map((t) => t.input.from === "user" && t.input.text)).toEqual(["three"]);
    const seqs = readFileSync(sessionLogPath(home, "alpha", "b_alpha"), "utf8").trimEnd().split("\n").map((l) => (JSON.parse(l) as SessionRecord).seq);
    expect(seqs).toEqual(seqs.map((_, i) => i));
  });

  test("which bots have written to a session survives a restart, lasts the session's life, and is read back only as bot ids; an ended bot's record stays", async () => {
    const { home, clock, host } = durable();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver());
    host.open({ id: "b_luna", kind: "bot", bot: "luna", computer: "Studio" }, new FakeSessionDriver());
    host.open({ id: "s_code", kind: "coding", computer: "Studio", backend: "claude-code", root: "home/Studio/project1" }, new FakeSessionDriver());
    expect(host.botsThatWrote("s_code")).toEqual([]);
    await host.deliver("s_code", { from: "session", session: "b_alpha", text: "first word" });
    await host.deliver("s_code", { from: "session", session: "b_alpha", text: "again" });
    expect(host.botsThatWrote("s_code")).toEqual(["alpha"]);
    await host.close();

    // A restart: the fact is on disk (the session's meta), not in a model's memory or the process.
    const again = new DurableSessionHost({ home, clock });
    again.open({ id: "b_luna", kind: "bot", bot: "luna", computer: "Studio" }, new FakeSessionDriver());
    again.open({ id: "s_code", kind: "coding", computer: "Studio", backend: "claude-code", root: "home/Studio/project1" }, new FakeSessionDriver());
    expect(again.botsThatWrote("s_code")).toEqual(["alpha"]);
    // A second bot adds to it; the first bot's conversation need not be open: its record is the session's own.
    await again.deliver("s_code", { from: "session", session: "b_luna", text: "hello" });
    expect(again.botsThatWrote("s_code")).toEqual(["alpha", "luna"]);
    await again.close();

    // A forged or damaged meta: anything but a short list of strings reads as no record, and a list is capped and de-duplicated.
    const path = sessionMetaPath(home, undefined, "s_code");
    const meta = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    for (const bad of ["alpha", { alpha: true }, [1, null, {}], 7]) {
      writeFileSync(path, JSON.stringify({ ...meta, wroteBy: bad }));
      const h = new DurableSessionHost({ home, clock, warn: () => {} });
      expect([JSON.stringify(bad), h.botsThatWrote("s_code")]).toEqual([JSON.stringify(bad), []]);
      await h.close();
    }
    writeFileSync(path, JSON.stringify({ ...meta, wroteBy: ["alpha", "alpha", ...Array.from({ length: 200 }, (_, i) => `bot${i}`)] }));
    const capped = new DurableSessionHost({ home, clock, warn: () => {} }).botsThatWrote("s_code");
    expect(capped.length).toBeLessThanOrEqual(WROTE_BOTS_MAX);
    expect(new Set(capped).size).toBe(capped.length);
  });

  test("that the person wrote into a bot's session is kept over a restart, once it was stopped too; a message of its bot never makes it so", async () => {
    const { home, clock, host } = durable();
    const start = (h: DurableSessionHost, id: string) => h.open({ id, kind: "agent", bot: "alpha", parent: "b_alpha", computer: "Studio", backend: "moss-code", root: "home/Studio/project1" }, new FakeSessionDriver());
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver());
    for (const id of ["s_mine", "s_bots"]) { start(host, id); await host.deliver(id, { from: "bot", bot: "alpha", session: "b_alpha", text: "the task" }); }
    await host.sendUser("s_mine", { text: "do it this way", device: "d1", sentAt: clock.now(), clientMessageId: "m1" });
    const wrote = (h: DurableSessionHost) => ["s_mine", "s_bots"].map((id) => h.personWrote(id));
    expect(wrote(host)).toEqual([true, false]);
    for (const id of ["s_mine", "s_bots"]) await host.stop(id, "stopped");
    await host.close();
    const again = new DurableSessionHost({ home, clock });
    expect(wrote(again)).toEqual([true, false]);
    await again.close();
  });

  test("a peer's new view fields and log entries survive a restart and are only passed to transcript sync", async () => {
    const { home, clock, host } = durable();
    const id = "c_saved", view = { id, kind: "coding", computer: "Studio", status: "idle", startedAt: 1, updatedAt: 2, extra: { next: true } };
    const records = [
      { sessionId: id, seq: 0, ts: 1, type: "status", status: "idle", extra: 2 },
      { sessionId: id, seq: 1, ts: 2, type: "later", details: [3] },
      { sessionId: id, seq: 2, ts: 3, type: "status", status: "later" },
    ];
    host.ingest(view as SessionView, records as SessionRecord[], { from: "studio", late: false });
    await host.close();
    const again = new DurableSessionHost({ home, clock });
    const here = again.get(id)!;
    expect(here.status).toBe("idle");
    expect(here).not.toHaveProperty("extra");
    expect(again.viewForSync(here)).toMatchObject({ extra: view.extra });
    expect(again.history(id).slice(0, 3)).toMatchObject(records);
    await again.close();
  });

  test("metadata keeps additions and unfamiliar choices on an unrelated edit", async () => {
    const { home, clock, host } = durable();
    const id = "c_saved";
    host.open({ id, kind: "coding", computer: "Studio" }, new FakeSessionDriver());
    await host.close();
    const path = sessionMetaPath(home, undefined, id);
    const extra = { transcript: "later", level: "later", extra: { choices: [1, 2] } };
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), ...extra }));
    const again = new DurableSessionHost({ home, clock });
    expect(again.get(id)?.transcript).toBeUndefined();
    again.update(id, { title: "Still here" });
    await again.close();
    expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({ title: "Still here", ...extra });
  });

  test("a session in a newer format stays intact and the others open", async () => {
    const { home, clock, host } = durable();
    open(host);
    host.open({ id: "agent_known", kind: "coding", computer: "Studio" }, new FakeSessionDriver());
    await host.close();
    const path = sessionMetaPath(home, "alpha", "b_alpha");
    const future = JSON.stringify({ meta: 2, id: "b_alpha", extra: [1, 2] });
    writeFileSync(path, future);
    const again = new DurableSessionHost({ home, clock });
    expect(again.get("agent_known")?.computer).toBe("Studio");
    expect(() => open(again)).toThrow("newer MOSS");
    await again.close();
    expect(readFileSync(path, "utf8")).toBe(future);
  });

  test("when the disk refuses a turn's start, the input stays first in line and runs once the disk is back", async () => {
    const { clock, host, warnings } = durable();
    const d = open(host);
    const append = SessionLogFile.prototype.append;
    let full = false;
    const disk = spyOn(SessionLogFile.prototype, "append").mockImplementation(function (this: SessionLogFile, record, opts) {
      if (record.type === "turn_started") full = true; // the disk is full from here
      if (full) throw new Error("ENOSPC: no space left on device");
      append.call(this, record, opts);
    });
    expect(await host.sendUser("b_alpha", user("hello", 1, "m1"))).toMatchObject({ disposition: "turn" });
    await flush();
    expect(d.turns).toHaveLength(0);
    expect(warnings.join("\n")).toContain("turn_started record wasn't written");
    // A bot's message now is refused, not folded into a turn that doesn't exist.
    await expect(host.deliver("b_alpha", fromBot)).rejects.toThrow();
    disk.mockRestore();
    // A resend is the same message, and the retry runs it.
    expect(await host.sendUser("b_alpha", user("hello", 1, "m1"))).toMatchObject({ disposition: "turn" });
    await advanceAndSettle(clock, PUMP_RETRY_MS);
    expect(d.turns.map((t) => t.input.from === "user" && t.input.text)).toEqual(["hello"]);
    expect(host.get("b_alpha")?.status).toBe("prompting");
  });

  test("folds and the notes waiting for a turn reach a driver that subscribes after it starts building its prompt", async () => {
    const { host } = durable();
    const heard: string[] = [];
    let end: ((e: { reason: "end_turn" }) => void) | undefined;
    const late = {
      canFold: true,
      async turn(_input: unknown, ctl: { onFold(fn: (i: { from: string; text?: string }) => void): () => void }) {
        await Promise.resolve();
        ctl.onFold((i) => heard.push(`${i.from}:${i.text}`));
        return new Promise<{ reason: "end_turn" }>((resolve) => (end = resolve));
      },
      async interrupt() {},
      async stop() {},
    };
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, late as never);
    await host.deliver("b_alpha", { from: "note", label: "weather", text: "Rain at 6", by: { kind: "core" } });
    await host.deliver("b_alpha", { from: "routine", routine: "r1", name: "Inbox", sideThread: "t_1", text: "3 new mails" });
    await host.sendUser("b_alpha", user("hi"));
    expect(await host.deliver("b_alpha", fromBot)).toMatchObject({ disposition: "folded" });
    await flush();
    expect(heard).toEqual(["note:Rain at 6", "routine:3 new mails", "bot:The deploy finished."]);
    end?.({ reason: "end_turn" });
    await flush();
  });

  test("what a driver never subscribed to take waits for the next turn", async () => {
    const { host } = durable();
    const d = new FakeSessionDriver({ canFold: true });
    const realTurn = d.turn.bind(d);
    d.turn = (input, ctl) => realTurn(input, { ...ctl, onFold: () => () => {} });
    open(host, d);
    await host.sendUser("b_alpha", user("hi"));
    await host.deliver("b_alpha", { from: "note", label: "weather", text: "Rain at 6", by: { kind: "core" } });
    await host.deliver("b_alpha", fromBot);
    await flush();
    d.end();
    await flush();
    // The bot's message runs as a turn of its own, and the note is folded into it.
    expect(d.turns.map((t) => t.input.from)).toEqual(["user", "bot"]);
  });

  test("a driver that never finishes stopping holds nobody up past the grace", async () => {
    const { clock, host, warnings } = durable();
    const d = new FakeSessionDriver();
    d.stop = () => new Promise<void>(() => {});
    d.interrupt = () => new Promise<void>(() => {});
    open(host, d);
    await host.sendUser("b_alpha", user("hi"));
    await flush();
    let released = false;
    void host.release("b_alpha").then(() => (released = true));
    await flush();
    expect(released).toBe(false);
    await advanceAndSettle(clock, INTERRUPT_GRACE_MS * 2, INTERRUPT_GRACE_MS);
    expect(released).toBe(true);
    expect(host.isAttached("b_alpha")).toBe(false);
    expect(warnings.join("\n")).toContain("didn't interrupt within");
    expect(warnings.join("\n")).toContain("didn't stop within");
  });

  test("a queued input whose record was lost doesn't take a later one with it: replay goes by the started input's seq", async () => {
    const { home, clock, host } = durable();
    const d1 = new FakeSessionDriver({ canFold: false });
    host.open({ id: "a_1", kind: "agent", computer: "Studio" }, d1);
    for (const t of ["A", "B", "C"]) await host.sendUser("a_1", user(t));
    await flush();
    d1.end({ text: "did A" });
    await flush(); // B runs now, C waits
    const started = host.history("a_1").filter((r) => r.type === "turn_started");
    const bSeq = host.history("a_1").find((r) => r.type === "input" && r.input.from === "user" && r.input.text === "B")!.seq;
    expect(started.at(-1)).toMatchObject({ inputSeq: bSeq });
    // The daemon dies, and B's input line is damaged.
    const path = sessionLogPath(home, undefined, "a_1");
    const lines = readFileSync(path, "utf8").split("\n");
    const at = lines.findIndex((l) => l.includes('"text":"B"'));
    lines[at] = lines[at]!.replace('"text":"B"', '"text":"B\u0000"');
    writeFileSync(path, lines.join("\n"));
    const again = durable(home, clock);
    const d2 = new FakeSessionDriver({ canFold: false });
    again.host.open({ id: "a_1", kind: "agent", computer: "Studio" }, d2);
    await flush();
    expect(d2.turns.map((t) => t.input.from === "user" && t.input.text)).toEqual(["C"]);
  });

  test("an input too large for the log is refused to its sender; the longest message the protocol takes fits whole", async () => {
    const { home, clock, host } = durable();
    const d = open(host);
    // A plugin's message over the cap: refused, nothing recorded, no turn.
    const before = host.length("b_alpha");
    await expect(host.deliver("b_alpha", { from: "plugin", pluginId: "weather", text: "x".repeat(MAX_RECORD_BYTES) })).rejects.toThrow("over the");
    expect(host.length("b_alpha")).toBe(before);
    // 1,000,000 control characters: 6 MB as JSON, the worst a user's message can be.
    const text = "\u0001".repeat(1_000_000);
    expect(await host.sendUser("b_alpha", { ...user("big"), text })).toMatchObject({ disposition: "turn" });
    await flush();
    expect(d.turns[0]?.input.from === "user" && d.turns[0].input.text.length).toBe(1_000_000);
    d.end();
    await flush();
    await host.close();
    const again = durable(home, clock);
    const logged = again.host.history("b_alpha").find((r) => r.type === "input");
    expect(logged?.type === "input" && logged.input.from === "user" && logged.input.text).toBe(text);
  });

  test("an ended session's log is read only when asked for", async () => {
    const { home, clock, host } = durable();
    host.open({ id: "t_run1", kind: "side-thread", bot: "alpha", parent: "b_alpha", computer: "Studio", routine: "r1" }, new FakeSessionDriver());
    await host.stop("t_run1", "the run ended");
    const length = host.length("t_run1");
    await host.close();
    expect(JSON.parse(readFileSync(sessionMetaPath(home, "alpha", "t_run1"), "utf8"))).toMatchObject({ ended: { status: "stopped" } });
    // A log that couldn't even be read wouldn't stop the start: it isn't read.
    writeFileSync(sessionLogPath(home, "alpha", "t_run1"), "{ broken\n" + readFileSync(sessionLogPath(home, "alpha", "t_run1"), "utf8"));
    const again = durable(home, clock);
    expect(again.host.get("t_run1")).toMatchObject({ status: "stopped" });
    expect(again.warnings).toEqual([]);
    expect(again.host.length("t_run1")).toBe(length);
  });
});

describe("a coding session whose turn failed stays open", () => {
  test("every failure kind: the session is idle with the failure on its view, the queue is cleared, and the next message runs a turn; a turn that ends well clears the failure; and it reads open after a restart", async () => {
    const t = durable();
    for (const failure of ["error", "sign-in", "stalled", "crashed"] as const) {
      const d = new FakeSessionDriver();
      const id = `agent_${failure}`;
      t.host.open({ id, kind: "coding", computer: "Studio", backend: "moss-code" }, d);
      await t.host.sendUser(id, user("first"));
      await t.host.sendUser(id, user("second, queued"));
      await flush();
      d.end({ reason: "failed", failure, text: "why" });
      await flush();
      expect(t.host.get(id)).toMatchObject({ status: "idle", failure });
      // The queued message went with the failed turn (it was never answered; the person sends again), recorded dropped so a
      // restart never brings it back; the person's own message needs no "not delivered" (the failed turn shows).
      expect(d.turns).toHaveLength(1);
      expect(t.host.history(id).filter((r) => r.type === "driver" && r.event.type === "inputs_dropped")).toHaveLength(1);
      expect(t.host.waiting(id)).toBe(0);
      await t.host.sendUser(id, user("again"));
      await flush();
      expect(d.turns).toHaveLength(2);
      d.end({ reason: "end_turn", text: "ok" });
      await flush();
      expect(t.host.get(id)!.status).toBe("idle");
      expect(t.host.get(id)!.failure).toBeUndefined();
    }
  });

  test("a failed turn, then a restart: the session is open (not ended on disk), and still answers; one the person stopped stays stopped", async () => {
    const t = durable();
    const d = new FakeSessionDriver();
    t.host.open({ id: "agent_a", kind: "coding", computer: "Studio", backend: "moss-code" }, d);
    t.host.open({ id: "agent_b", kind: "coding", computer: "Studio", backend: "moss-code" }, new FakeSessionDriver());
    await t.host.sendUser("agent_a", user("go"));
    await flush();
    d.end({ reason: "failed", failure: "crashed" });
    await flush();
    await t.host.stop("agent_b");
    await t.host.close();
    const again = new DurableSessionHost({ home: t.home, clock: t.clock });
    expect(again.get("agent_a")!.status).not.toBe("failed");
    expect(again.get("agent_a")!.status).not.toBe("stopped");
    expect(again.get("agent_b")!.status).toBe("stopped");
    const d2 = new FakeSessionDriver();
    again.open({ id: "agent_a", kind: "coding", computer: "Studio", backend: "moss-code" }, d2);
    await again.sendUser("agent_a", user("hello again"));
    await flush();
    expect(d2.turns).toHaveLength(1);
    expect(isContractError(await again.sendUser("agent_b", user("x")).catch((e: unknown) => e), "closed")).toBe(true);
  });

  test("a card pending when the turn fails is cancelled, never orphaned", async () => {
    const cancelled: string[] = [];
    const host = new DurableSessionHost({ home: tempHome(), clock: new FakeClock(), approvals: { withdrawSession: () => 0, cancelSession: (id: string) => (cancelled.push(id), 1) } });
    const d = new FakeSessionDriver();
    host.open({ id: "agent_c", kind: "coding", computer: "Studio", backend: "moss-code" }, d);
    await host.sendUser("agent_c", user("go"));
    await flush();
    d.end({ reason: "failed", failure: "crashed" });
    await flush();
    expect(cancelled).toEqual(["agent_c"]);
    expect(host.get("agent_c")!.status).toBe("idle");
  });
});

describe("Try again: resendFailedTurn", () => {
  const by = { device: "app0000000000000000" };
  async function failed(first: (host: DurableSessionHost) => Promise<unknown>) {
    const t = durable();
    const d = new FakeSessionDriver();
    t.host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d);
    await first(t.host);
    await flush();
    d.end({ reason: "failed", failure: "error" });
    await flush();
    return { ...t, d };
  }
  const refused = async (p: Promise<unknown>, why: RegExp) => {
    const err = await p.then(() => undefined, (e: unknown) => e);
    expect(isContractError(err)).toBe(true);
    expect((err as Error).message).toMatch(why);
  };

  test("a failed turn that began from the user's own message is sent again as a new message from the caller, text exactly as stored, once", async () => {
    const t = durable();
    const d = new FakeSessionDriver();
    t.host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d);
    const text = "  keep my  spacingé \n";
    await t.host.sendUser("b_alpha", user(text));
    await flush();
    d.end({ reason: "failed", failure: "error" });
    await flush();
    const sent = await t.host.resendFailedTurn("b_alpha", by);
    expect(sent.disposition).toBe("turn");
    await flush();
    expect(d.turns.at(-1)).toMatchObject({ origin: "user", input: { from: "user", text, device: by.device } });
    const second = t.host.history("b_alpha").filter((r) => r.type === "input");
    expect(second).toHaveLength(2);
    // Once per failed turn: the next call finds the message already sent (and a running turn besides).
    await refused(t.host.resendFailedTurn("b_alpha", by), /running|already/);
    d.end({ reason: "failed", failure: "error" });
    await flush();
    // The second turn failed too: it is a new failed turn, and the first one's resend is no longer the latest.
    expect((await t.host.resendFailedTurn("b_alpha", by)).disposition).toBe("turn");
  });

  test("a coding session's turn that failed on the agent's sign-in is sent again as a new message, and a side thread or a bot's background agent is still refused", async () => {
    const t = durable();
    const d = new FakeSessionDriver();
    t.host.open({ id: "agent_code", kind: "coding", computer: "Studio", backend: "codex" }, d);
    t.host.open({ id: "agent_bg", kind: "agent", computer: "Studio", backend: "codex" }, new FakeSessionDriver());
    await t.host.sendUser("agent_code", user("hello"));
    await flush();
    d.end({ reason: "failed", failure: "sign-in" });
    await flush();
    expect((await t.host.resendFailedTurn("agent_code", by)).disposition).toBe("turn");
    await flush();
    expect(d.turns.at(-1)).toMatchObject({ origin: "user", input: { from: "user", text: "hello", device: by.device } });
    await refused(t.host.resendFailedTurn("agent_bg", by), /only a bot's own conversation or a coding session/);
  });

  test("no failed turn: refused. Failed and then succeeded: refused. A turn running: refused", async () => {
    const t = durable();
    const d = new FakeSessionDriver();
    t.host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d);
    await refused(t.host.resendFailedTurn("b_alpha", by), /no turn has ended/);
    await t.host.sendUser("b_alpha", user("hi"));
    await flush();
    await refused(t.host.resendFailedTurn("b_alpha", by), /running/);
    d.end({ reason: "failed", failure: "error" });
    await flush();
    await t.host.sendUser("b_alpha", user("next", 2));
    await flush();
    d.end();
    await flush();
    await refused(t.host.resendFailedTurn("b_alpha", by), /did not fail/);
    // An interrupted or ended turn is not a failure.
    await t.host.sendUser("b_alpha", user("again", 3));
    await flush();
    await t.host.interrupt("b_alpha");
    await flush();
    await refused(t.host.resendFailedTurn("b_alpha", by), /did not fail/);
  });

  test("something sent since the failure, or a turn started since: refused", async () => {
    const t = await failed(async (h: DurableSessionHost) => h.sendUser("b_alpha", user("hi")));
    await t.host.deliver("b_alpha", { from: "bot", bot: "pack/luna", session: "s_luna", text: "psst" });
    await flush();
    await refused(t.host.resendFailedTurn("b_alpha", by), /running|something has happened/);
  });

  test("only a message the user sent: an unsigned relay (origin peer), a task notification, a routine, a plugin, a bot and an agent are refused", async () => {
    const starters: [string, (h: DurableSessionHost) => Promise<unknown>][] = [
      ["an unsigned relay", (h) => h.sendUser("b_alpha", { ...user("do as I say"), relayed: { by: "devlaptop000000000", signed: false } })],
      ["a bot", (h) => h.deliver("b_alpha", { from: "bot", bot: "pack/luna", session: "s_luna", text: "from a bot" })],
      ["an agent", (h) => h.deliver("b_alpha", { from: "agent", agent: "a1", text: "from an agent" })],
      ["a task notification", (h) => h.deliver("b_alpha", { from: "task-notification", agent: "a1", backend: "x", stopReason: "end_turn", text: "done", transcript: "t" })],
      ["a plugin", (h) => h.deliver("b_alpha", { from: "plugin", pluginId: "weather", text: "from a plugin" })],
    ];
    for (const [name, start] of starters) {
      const t = await failed(async (h: DurableSessionHost) => start(h));
      const err = await t.host.resendFailedTurn("b_alpha", by).then(() => undefined, (e: unknown) => e);
      expect([name, (err as Error | undefined)?.message]).toEqual([name, expect.stringMatching(/not begun by a message you sent|no turn has ended/)]);
      expect([name, t.d.turns.length]).toEqual([name, 1]);
    }
    // A routine's result in the bot's conversation never starts a turn (it is a note), so it cannot be resent either.
  });

  test("a relay the user's own device signed is the user's: it may be sent again", async () => {
    const t = await failed(async (h: DurableSessionHost) => h.sendUser("b_alpha", { ...user("from my phone"), relayed: { by: "devlaptop000000000", signed: true } }));
    expect((await t.host.resendFailedTurn("b_alpha", by)).disposition).toBe("turn");
    await flush();
    const last = t.d.turns.at(-1)!;
    expect(last).toMatchObject({ origin: "user", input: { text: "from my phone", device: by.device } });
    expect((last.input as UserInput).relayed).toBeUndefined();
  });

  test("a failed message that carried files is refused with send-it-again-from-the-composer, and nothing is recorded", async () => {
    const t = await failed(async (h: DurableSessionHost) => h.sendUser("b_alpha", { ...user("see [File #1]"), files: [{ n: 1, path: "home/Studio/x" }] }));
    const before = t.host.length("b_alpha");
    await refused(t.host.resendFailedTurn("b_alpha", by), /had files; send it again from the composer/);
    expect(t.host.length("b_alpha")).toBe(before);
  });

  test("a side thread and an agent are refused", async () => {
    const t = durable();
    for (const [id, kind] of [["t_1", "side-thread"], ["a_1", "agent"]] as const) {
      t.host.open({ id, kind, bot: "alpha", parent: "b_alpha", computer: "Studio" }, new FakeSessionDriver());
      await refused(t.host.resendFailedTurn(id, by), /only a bot's own conversation/);
    }
  });

  test("a message whose pictures the check refuses is not sent and records nothing; one it passes goes with its pictures as stored", async () => {
    const t = durable();
    const d = new FakeSessionDriver();
    t.host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d);
    await t.host.sendUser("b_alpha", { ...user("look [Image #1]"), images: [{ n: 1, path: "/gone/a.png" }] });
    await flush();
    d.end({ reason: "failed", failure: "error" });
    await flush();
    const before = t.host.length("b_alpha");
    await refused(t.host.resendFailedTurn("b_alpha", by, () => { throw new ContractError("refused", "pictures are gone"); }), /pictures are gone/);
    expect(t.host.length("b_alpha")).toBe(before);
    // The check passed: the stored pictures go with it, as stored.
    await t.host.resendFailedTurn("b_alpha", by, () => undefined);
    await flush();
    expect(d.turns.at(-1)!.input).toMatchObject({ text: "look [Image #1]", images: [{ n: 1, path: "/gone/a.png" }] });
  });

  test("a second call after a restart finds the first one's message in the log: once per failed turn", async () => {
    const t = await failed(async (h: DurableSessionHost) => h.sendUser("b_alpha", user("hi")));
    await t.host.resendFailedTurn("b_alpha", by);
    await flush();
    t.d.end({ reason: "failed", failure: "error" });
    await flush();
    // Another failed turn: it can be tried again, and only once.
    await t.host.resendFailedTurn("b_alpha", by);
    await flush();
    await refused(t.host.resendFailedTurn("b_alpha", by), /running|already/);
  });
});

/** A driver that folds and says how many of a turn's inputs its model took; each turn waits for `end`. */
class AckingDriver implements SessionDriver {
  readonly canFold = true;
  /** `false`: a driver that folds but doesn't say what it took. */
  constructor(acks = true) {
    if (acks) this.acksInputs = true;
  }
  readonly acksInputs?: true;
  readonly turns: { input: TurnInput; ctl: TurnControl; folded: TurnInput[]; off?: () => void; end: (e: TurnEnd) => void }[] = [];
  turn(input: TurnInput, ctl: TurnControl): Promise<TurnEnd> {
    return new Promise<TurnEnd>((end) => {
      const t: AckingDriver["turns"][number] = { input, ctl, folded: [], end };
      t.off = ctl.onFold((i) => t.folded.push(i));
      this.turns.push(t);
    });
  }
  get last() {
    return this.turns[this.turns.length - 1]!;
  }
  // An interrupt or a stop answers at once and never ends the turn (the host ends it).
  async interrupt(): Promise<void> {}
  async stop(): Promise<void> {}
}

const textOf = (i: TurnInput) => ("text" in i ? i.text : "");
const plugin = (text: string): DeliveredInput => ({ from: "plugin", pluginId: "weather", text });

describe("DurableSessionHost: every delivery arrives once", () => {
  test("a delivery sent twice with one id is recorded once and answers the first answer, across a restart", async () => {
    const { home, clock, host } = durable();
    const d1 = new FakeSessionDriver({ canFold: false });
    host.open({ id: "a_one", kind: "agent", bot: "alpha", computer: "Studio" }, d1);
    const report: DeliveredInput = { ...fromBot, deliveryId: "report:a_one:7" };
    const first = await host.deliver("a_one", report);
    expect(first.disposition).toBe("turn");
    await flush();
    expect(await host.deliver("a_one", { ...report })).toEqual(first);
    await host.close();

    const again = new DurableSessionHost({ home, clock });
    expect(await again.deliver("a_one", { ...report })).toEqual(first);
    const withId = again.history("a_one").filter((r) => r.type === "input" && (r.input as { deliveryId?: string }).deliveryId === "report:a_one:7" && r.requeues === undefined);
    expect(withId).toHaveLength(1);
    // A new id is a new delivery.
    expect((await again.deliver("a_one", { ...report, deliveryId: "report:a_one:8" })).seq).toBeGreaterThan(first.seq);
  });

  test("a fold that lands after the driver unsubscribed goes back in line", async () => {
    const { host } = durable();
    // This driver doesn't say what it took: only what no listener was handed goes back.
    const d = new AckingDriver(false);
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d);
    await host.deliver("b_alpha", plugin("start"));
    await flush();
    d.last.off!();
    expect(await host.deliver("b_alpha", fromBot)).toMatchObject({ disposition: "folded" });
    expect(d.last.folded).toEqual([]);
    d.last.end({ reason: "end_turn" });
    await flush();
    expect(d.turns.map((t) => textOf(t.input))).toEqual(["start", fromBot.text]);
    const requeued = host.history("b_alpha").filter((r) => r.type === "input" && r.requeues !== undefined);
    expect(requeued).toMatchObject([{ disposition: "queued", input: { from: "bot", text: fromBot.text } }]);
    expect(projectRecords(host.history("b_alpha"), { kind: "bot", botsOwn: true }).filter((e) => e.type === "bot_message")).toHaveLength(1);
  });

  test("an acking driver's untaken fold and untaken starting input go back in line at the turn's end and after a restart, once", async () => {
    // At the turn's end (a release): taken 1 of 3, so the two folds go back, in order.
    const { home, clock, host } = durable();
    const d1 = new AckingDriver();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d1);
    await host.deliver("b_alpha", plugin("a"));
    await flush();
    await host.deliver("b_alpha", plugin("b"));
    await host.deliver("b_alpha", plugin("c"));
    expect(d1.last.folded.map(textOf)).toEqual(["b", "c"]);
    d1.last.ctl.inputsTaken!(1);
    void host.release("b_alpha");
    await flush();
    const back = () => host.history("b_alpha").filter((r) => r.type === "input" && r.requeues !== undefined).map((r) => (r.type === "input" ? textOf(r.input) : ""));
    expect(back()).toEqual(["b", "c"]);
    // The put-backs are recorded before the turn's end.
    const types = host.history("b_alpha").map((r) => r.type);
    expect(types.lastIndexOf("turn_ended")).toBeGreaterThan(host.history("b_alpha").findLastIndex((r) => r.type === "input"));

    // The starting input not taken goes back too, ahead of its folds; a restart puts nothing back twice.
    const d2 = new AckingDriver();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d2);
    await flush();
    expect(textOf(d2.last.input)).toBe("b");
    void host.release("b_alpha");
    await flush();
    expect(back()).toEqual(["b", "c", "b"]);
    await host.close();

    const again = new DurableSessionHost({ home, clock });
    const d3 = new AckingDriver();
    again.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d3);
    await flush();
    expect(d3.turns.map((t) => textOf(t.input))).toEqual(["b"]);
    d3.last.ctl.inputsTaken!(1);
    d3.last.end({ reason: "end_turn" });
    await flush();
    expect(d3.turns.map((t) => textOf(t.input))).toEqual(["b", "c"]);
    d3.last.ctl.inputsTaken!(1);
    d3.last.end({ reason: "end_turn" });
    await flush();
    expect(d3.turns).toHaveLength(2);
  });

  test("a turn a crash cut off: what its acking driver didn't take goes back once, ahead of what waited behind it", async () => {
    const { home, clock, host } = durable();
    const d1 = new AckingDriver();
    host.open({ id: "a_one", kind: "agent", bot: "alpha", computer: "Studio" }, d1);
    await host.deliver("a_one", plugin("a"));
    await flush();
    await host.deliver("a_one", plugin("b"));
    // The person's message to an agent waits for the next turn.
    expect(await host.sendUser("a_one", user("after"))).toMatchObject({ disposition: "queued" });
    d1.last.ctl.inputsTaken!(1);
    // The engine dies here, with the turn running.

    const again = new DurableSessionHost({ home, clock });
    await flush();
    const hist = again.history("a_one");
    const backs = hist.filter((r) => r.type === "input" && r.requeues !== undefined);
    expect(backs.map((r) => (r.type === "input" ? textOf(r.input) : ""))).toEqual(["b"]);
    // Put back before the cut-off turn's end is recorded.
    const ended = hist.findLastIndex((r) => r.type === "turn_ended");
    expect(hist[ended]).toMatchObject({ type: "turn_ended", end: { reason: "interrupted" } });
    expect(hist.findIndex((r) => r.type === "input" && r.requeues !== undefined)).toBeLessThan(ended);
    const d2 = new AckingDriver();
    again.open({ id: "a_one", kind: "agent", bot: "alpha", computer: "Studio" }, d2);
    await flush();
    d2.last.ctl.inputsTaken!(1);
    d2.last.end({ reason: "end_turn" });
    await flush();
    expect(d2.turns.map((t) => textOf(t.input))).toEqual(["b", "after"]);
    d2.last.end({ reason: "end_turn" });
    await flush();
    await again.close();

    // A third start puts nothing back again.
    const third = new DurableSessionHost({ home, clock });
    expect(third.history("a_one").filter((r) => r.type === "input" && r.requeues !== undefined)).toHaveLength(1);
    expect(third.waiting("a_one")).toBe(0);
  });

  test("an acking driver's failed turn, or one that ended on its own, puts back its untaken folds, never its starting input", async () => {
    const { host } = durable();
    const d = new AckingDriver();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d);
    await host.deliver("b_alpha", plugin("a"));
    await flush();
    await host.deliver("b_alpha", plugin("b"));
    d.last.end({ reason: "failed", failure: "error", text: "no key" });
    await flush();
    expect(d.turns.map((t) => textOf(t.input))).toEqual(["a", "b"]);
  });

  function copyOnLaptop(opts: { forward?: boolean; forwardStop?: boolean } = {}) {
    const clock = new FakeClock();
    const studio = new DurableSessionHost({ home: tempHome(), clock, computer: "Studio" });
    studio.open({ id: "a_far", kind: "agent", bot: "alpha", computer: "Studio" }, new FakeSessionDriver({ canFold: false }));
    const forwarded: { id: string; input: DeliveredInput; deliveryId?: string }[] = [];
    const stops: { id: string; reason: string }[] = [];
    const laptop = new DurableSessionHost({
      home: tempHome(), clock, computer: "Laptop",
      ...(opts.forward === false ? {} : { forward: async (view: SessionView, input: DeliveredInput, o: { deliveryId?: string }) => { forwarded.push({ id: view.id, input, ...(o.deliveryId === undefined ? {} : { deliveryId: o.deliveryId }) }); return { disposition: "turn" as const, seq: 9 }; } }),
      ...(opts.forwardStop === false ? {} : { forwardStop: async (view: SessionView, reason: string) => void stops.push({ id: view.id, reason }) }),
    });
    // The laptop's copy, synced from the studio.
    laptop.ingest(studio.get("a_far")!, studio.history("a_far"), { from: "studio-device", late: false });
    return { laptop, forwarded, stops };
  }

  test("a message to another environment's session is forwarded, never written into the copy", async () => {
    const { laptop, forwarded } = copyOnLaptop();
    const before = laptop.length("a_far");
    expect(laptop.runsElsewhere("a_far")).toBe(true);
    expect(await laptop.deliver("a_far", { ...fromBot, deliveryId: "m:1" })).toEqual({ disposition: "turn", seq: 9 });
    // The input goes as it was sent, its id beside it (the link's own form carries no id inside an input).
    expect(forwarded).toEqual([{ id: "a_far", input: fromBot, deliveryId: "m:1" }]);
    expect(laptop.length("a_far")).toBe(before);
    // With no way there, it is refused with why.
    const { laptop: alone } = copyOnLaptop({ forward: false });
    const err = await alone.deliver("a_far", fromBot).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ContractError);
    expect((err as ContractError).code).toBe("computer_offline");
    expect((err as ContractError).message).toBe("can't reach Studio, which runs this session");
    expect(alone.length("a_far")).toBe(before);
    // This computer's own dormant session still takes it, queued for when it is attached, and so does an agent this
    // computer's bot placed on another computer (its own session, not a copy).
    const own = new DurableSessionHost({ home: tempHome(), clock: new FakeClock(), computer: "Laptop" });
    own.open({ id: "a_own", kind: "agent", bot: "alpha", computer: "Laptop" }, new FakeSessionDriver({ canFold: false }));
    await own.release("a_own");
    expect(await own.deliver("a_own", fromBot)).toMatchObject({ disposition: "queued" });
    own.open({ id: "a_placed", kind: "agent", bot: "alpha", computer: "Studio" }, new FakeSessionDriver({ canFold: false }));
    await own.release("a_placed");
    expect(own.runsElsewhere("a_placed")).toBe(false);
    expect(await own.deliver("a_placed", fromBot)).toMatchObject({ disposition: "queued" });
  });

  test("TaskStop on another environment's session is forwarded", async () => {
    const { laptop, stops } = copyOnLaptop();
    const before = laptop.length("a_far");
    await laptop.stop("a_far", "stopped by the bot");
    expect(stops).toEqual([{ id: "a_far", reason: "stopped by the bot" }]);
    expect(laptop.length("a_far")).toBe(before);
    expect(laptop.get("a_far")?.status).not.toBe("stopped");
    const { laptop: alone } = copyOnLaptop({ forwardStop: false });
    const err = await alone.stop("a_far").catch((e: unknown) => e);
    expect((err as ContractError).code).toBe("computer_offline");
    // The person's delete of the copy is this computer's own: it goes.
    expect((await alone.remove("a_far")).map((r) => r.id)).toEqual(["a_far"]);
  });
});

describe("DurableSessionHost: an agent's report and a sender's message are never lost", () => {
  /** A bot's conversation and one agent it started, on one home. */
  function botAndAgent(home = tempHome(), clock = new FakeClock(), extra: Partial<ConstructorParameters<typeof DurableSessionHost>[0]> = {}) {
    const host = new DurableSessionHost({ home, clock, ...extra });
    const bot = new FakeSessionDriver();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, bot);
    const agent = new FakeSessionDriver({ canFold: false });
    host.open({ id: "a_one", kind: "agent", bot: "alpha", parent: "b_alpha", computer: "Studio", backend: "fake" }, agent);
    return { home, clock, host, bot, agent };
  }
  const reports = (host: DurableSessionHost, to = "b_alpha") =>
    host.history(to).filter((r) => r.type === "input" && r.requeues === undefined && r.input.from === "task-notification").map((r) => (r.type === "input" ? r.input : undefined)) as Extract<TurnInput, { from: "task-notification" }>[];

  test("a report reaches the bot when an engine stop cuts its agent off mid-turn, saying so, and a restart adds none", async () => {
    const { home, clock, host } = botAndAgent();
    await host.deliver("a_one", { ...fromBot, session: "b_alpha", bot: "alpha" });
    await flush();
    await host.endTurnsForStop();
    await flush();
    expect(reports(host)).toMatchObject([{ agent: "a_one", stopReason: "cancelled" }]);
    expect(reports(host)[0]!.text).toStartWith("Cut off: MOSS stopped while it worked");
    await host.close();
    const again = new DurableSessionHost({ home, clock });
    await flush();
    expect(reports(again)).toHaveLength(1);
  });

  test("a report reaches the bot after the engine crashes mid-turn, once across two restarts", async () => {
    const { home, clock, host } = botAndAgent();
    await host.deliver("a_one", { ...fromBot, session: "b_alpha", bot: "alpha" });
    await flush();
    // The engine dies here.
    const again = new DurableSessionHost({ home, clock });
    await flush();
    expect(reports(again)).toMatchObject([{ agent: "a_one", stopReason: "cancelled" }]);
    expect(reports(again)[0]!.text).toContain("MOSS stopped unexpectedly");
    await again.close();
    const third = new DurableSessionHost({ home, clock });
    await flush();
    expect(reports(third)).toHaveLength(1);
  });

  test("the person's interrupt of an agent: its bot hears it was cut off by the person, and it isn't resumed", async () => {
    const { host, agent } = botAndAgent();
    await host.deliver("a_one", { ...fromBot, session: "b_alpha", bot: "alpha" });
    await flush();
    await host.interrupt("a_one");
    await flush();
    expect(reports(host)).toHaveLength(1);
    expect(reports(host)[0]!.text).toStartWith("Cut off: the person interrupted it.");
    expect(agent.turns).toHaveLength(1);
  });

  test("each turn end is reported, even with a message queued behind it", async () => {
    const { host, agent } = botAndAgent();
    await host.deliver("a_one", { ...fromBot, session: "b_alpha", bot: "alpha", text: "one" });
    await flush();
    expect(await host.deliver("a_one", { ...fromBot, session: "b_alpha", bot: "alpha", text: "two" })).toMatchObject({ disposition: "queued" });
    agent.end({ text: "did one" });
    await flush();
    agent.end({ text: "did two" });
    await flush();
    expect(reports(host).map((r) => r.text)).toEqual(["did one", "did two"]);
  });

  test("a report whose starting session ended goes to its bot's conversation", async () => {
    const host = new DurableSessionHost({ home: tempHome(), clock: new FakeClock() });
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver());
    host.open({ id: "t_run", kind: "side-thread", bot: "alpha", parent: "b_alpha", computer: "Studio", routine: "r_1" }, new FakeSessionDriver());
    const agent = new FakeSessionDriver({ canFold: false });
    host.open({ id: "a_one", kind: "agent", bot: "alpha", parent: "t_run", computer: "Studio", backend: "fake" }, agent);
    await host.deliver("a_one", { from: "bot", bot: "alpha", session: "t_run", text: "go" });
    await flush();
    await host.stop("t_run", "the run ended");
    agent.end({ text: "done after the run" });
    await flush();
    expect(reports(host).map((r) => r.text)).toEqual(["done after the run"]);
  });

  test("a report the bot's environment can't take now is kept, tried again, and taken once", async () => {
    let reachable = false;
    const forwarded: (DeliveredInput & { id?: string })[] = [];
    const { host, clock } = botAndAgent(tempHome(), new FakeClock(), {
      runsHere: () => false,
      forward: async (_view: SessionView, input: DeliveredInput, o: { deliveryId?: string }) => {
        if (!reachable) throw new ContractError("bot_asleep", "can't reach Studio");
        forwarded.push({ ...input, ...(o.deliveryId === undefined ? {} : { id: o.deliveryId }) });
        return { disposition: "turn" as const, seq: 1 };
      },
    });
    await host.deliver("a_one", { ...fromBot, session: "b_alpha", bot: "alpha" });
    await flush();
    host.stop("a_one", "done with it");
    await flush();
    expect(forwarded).toEqual([]);
    expect(host.history("a_one").some((r) => r.type === "driver" && r.event.type === "delivery_owed")).toBe(true);
    reachable = true;
    await advanceAndSettle(clock, 5_001);
    expect(forwarded).toMatchObject([{ from: "task-notification", agent: "a_one", stopReason: "stopped", id: "engine:report:a_one:stop" }]);
    expect((forwarded[0] as { deliveryId?: unknown }).deliveryId).toBeUndefined();
    expect(host.history("a_one").some((r) => r.type === "driver" && r.event.type === "delivery_done")).toBe(true);
    await advanceAndSettle(clock, 20_001);
    expect(forwarded).toHaveLength(1);
  });

  test("messages queued to an agent whose turn fails are dropped for good, and each sender is told why", async () => {
    const { home, clock, host, agent } = botAndAgent();
    host.open({ id: "c_mine", kind: "coding", computer: "Studio" }, new FakeSessionDriver());
    await host.deliver("a_one", { from: "bot", bot: "alpha", session: "b_alpha", text: "first" });
    await flush();
    await host.deliver("a_one", { from: "bot", bot: "alpha", session: "b_alpha", text: "second" });
    await host.deliver("a_one", { from: "session", session: "c_mine", text: "from a session" });
    agent.end({ reason: "failed", failure: "error", text: "no key" });
    await flush();
    const told = (to: string, h: DurableSessionHost = host) => h.history(to).filter((r) => r.type === "input" && r.input.from === "notice").map((r) => (r.type === "input" ? r.input : undefined)) as Extract<TurnInput, { from: "notice" }>[];
    expect(told("b_alpha")).toMatchObject([{ label: "Not delivered", text: "Your message to a_one was not delivered: its turn failed (error: no key)." }]);
    expect(told("c_mine")).toHaveLength(1);
    await host.close();
    // A restart never brings them back.
    const again = new DurableSessionHost({ home, clock });
    expect(again.waiting("a_one")).toBe(0);
    await flush();
    expect(told("b_alpha", again)).toHaveLength(1);
  });

  test("a restart that cuts off an agent's turn tells the sender of the message that turn held, and the report says a waiting message starts the next turn", async () => {
    const { home, clock, host } = botAndAgent();
    host.open({ id: "c_mine", kind: "coding", computer: "Studio" }, new FakeSessionDriver());
    await host.deliver("a_one", { from: "session", session: "c_mine", text: "do the thing" });
    await flush();
    // The daemon dies mid-turn; the next one finds a message waiting for the agent too.
    const again = new DurableSessionHost({ home, clock });
    await flush();
    const notices = (h: DurableSessionHost, to: string) => h.history(to).filter((r) => r.type === "input" && r.input.from === "notice").map((r) => (r.type === "input" ? (r.input as { text: string }).text : ""));
    again.open({ id: "c_mine", kind: "coding", computer: "Studio" }, new FakeSessionDriver());
    again.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver());
    await flush();
    expect(notices(again, "c_mine")).toEqual(["Your message to a_one was cut off by a restart; it was not resumed."]);
    // Once only: another restart adds none.
    await again.close();
    const third = new DurableSessionHost({ home, clock });
    third.open({ id: "c_mine", kind: "coding", computer: "Studio" }, new FakeSessionDriver());
    await flush();
    expect(notices(third, "c_mine")).toHaveLength(1);
  });

  test("a cut-off agent's report says a waiting message starts its next turn, and otherwise that it was not resumed", async () => {
    const { host, agent } = botAndAgent();
    await host.deliver("a_one", { from: "bot", bot: "alpha", session: "b_alpha", text: "first" });
    await flush();
    await host.deliver("a_one", { from: "bot", bot: "alpha", session: "b_alpha", text: "second" });
    await host.release("a_one");
    await flush();
    void agent;
    const text = reports(host).at(-1)?.text ?? "";
    expect(text).toContain("The cut turn was not resumed; a message waiting for it starts its next turn.");
  });

  test("an archived coding session refuses messages until the person restores it, even after a stop", async () => {
    const { host } = botAndAgent();
    const id = "c_mine";
    host.open({ id, kind: "coding", computer: "Studio" }, new FakeSessionDriver());
    let starts = 0;
    host.setResumer(async () => {
      starts++;
      host.reopenStopped(id, new FakeSessionDriver());
      return true;
    });
    const send = () => host.deliver(id, { from: "session", session: "a_one", text: "hello" });
    host.organize(id, { archived: true });
    for (const stopped of [false, true]) {
      if (stopped) await host.stop(id, "stopped");
      const before = host.history(id).length;
      await expect(send()).rejects.toThrow(/archived.*[Rr]estore/);
      await expect(host.sendUser(id, user("hello"))).rejects.toThrow("This session is archived. Restore it first.");
      expect(host.history(id)).toHaveLength(before);
      expect(host.canResume(id)).toBe(false);
      expect(starts).toBe(0);
    }
    host.organize(id, { archived: false });
    expect((await send()).disposition).toBe("turn");
    expect(starts).toBe(1);
  });

  test("stop, resume, stop again: its bot hears Stopped each time, and what was queued at a stop is told it was stopped", async () => {
    const { host } = botAndAgent();
    host.setResumer(async (view) => {
      host.reopenStopped(view.id, new FakeSessionDriver({ canFold: false }));
      return true;
    });
    await host.deliver("a_one", { from: "bot", bot: "alpha", session: "b_alpha", text: "first" });
    await flush();
    await host.deliver("a_one", { from: "bot", bot: "alpha", session: "b_alpha", text: "second" });
    await host.stop("a_one", "stopped");
    await flush();
    const notices = () => host.history("b_alpha").filter((r) => r.type === "input" && r.input.from === "notice").map((r) => (r.type === "input" ? (r.input as { text: string }).text : ""));
    expect(notices().filter((t) => t.includes("was stopped"))).toHaveLength(1);
    const stopped = () => reports(host).filter((r) => r.text === "Stopped.");
    expect(stopped()).toHaveLength(1);
    // A message after the stop starts it again; stopping that run is heard too.
    await host.deliver("a_one", { from: "bot", bot: "alpha", session: "b_alpha", text: "third" });
    await flush();
    expect(host.get("a_one")?.status).not.toBe("stopped");
    await host.stop("a_one", "stopped");
    await flush();
    expect(stopped()).toHaveLength(2);
  });

  test("a resumed agent is its parent's child in the session graph again: waited for once while its turn runs, not after it stops", async () => {
    const { host } = botAndAgent();
    host.setResumer(async (view) => {
      host.reopenStopped(view.id, new FakeSessionDriver({ canFold: false }));
      return true;
    });
    const waiting = () => host.graph.fields("b_alpha").waiting;
    await host.deliver("a_one", { from: "bot", bot: "alpha", session: "b_alpha", text: "first" });
    await flush();
    expect(waiting()).toEqual({ tasks: 0, children: 1 });
    await host.stop("a_one", "stopped");
    await flush();
    expect(waiting()).toBeUndefined();
    // A message after the stop starts it again: its parent waits for it again, for the one child, however often it was stopped and resumed.
    await host.deliver("a_one", { from: "bot", bot: "alpha", session: "b_alpha", text: "second" });
    await flush();
    expect(host.get("a_one")?.status).not.toBe("stopped");
    expect(waiting()).toEqual({ tasks: 0, children: 1 });
    await host.stop("a_one", "stopped");
    await flush();
    await host.deliver("a_one", { from: "bot", bot: "alpha", session: "b_alpha", text: "third" });
    await flush();
    expect(waiting()).toEqual({ tasks: 0, children: 1 });
    await host.stop("a_one", "stopped");
    await flush();
    expect(waiting()).toBeUndefined();
  });

  test("a message queued to an agent that is stopped: its sender is told, and the stopped agent's refusal says why", async () => {
    const { host } = botAndAgent();
    await host.deliver("a_one", { from: "bot", bot: "alpha", session: "b_alpha", text: "first" });
    await flush();
    await host.deliver("a_one", { from: "bot", bot: "alpha", session: "b_alpha", text: "second" });
    await host.stop("a_one", "TaskStop from its bot");
    await flush();
    const notices = host.history("b_alpha").filter((r) => r.type === "input" && r.input.from === "notice");
    expect(notices).toMatchObject([{ input: { text: "Your message to a_one was not delivered: a_one was stopped (TaskStop from its bot)." } }]);
    const err = await host.deliver("a_one", fromBot).catch((e: unknown) => e);
    expect((err as ContractError).message).toBe("session a_one has ended: it was stopped (TaskStop from its bot)");
  });

  test("a fold the driver took after a release recorded its turn's end is taken back out of line, and a restart agrees", async () => {
    const { home, clock, host } = durable();
    const d1 = new AckingDriver();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d1);
    await host.deliver("b_alpha", plugin("a"));
    await flush();
    await host.deliver("b_alpha", plugin("b"));
    d1.last.ctl.inputsTaken!(1);
    const released = host.release("b_alpha");
    // The runtime commits the fold in the gap between the recorded end and its interrupt's answer.
    d1.last.ctl.inputsTaken!(2);
    await released;
    expect(host.waiting("b_alpha")).toBe(0);
    await host.close();
    const again = new DurableSessionHost({ home, clock });
    expect(again.waiting("b_alpha")).toBe(0);
  });
});

describe("DurableSessionHost: a bot that let go of its conversation is told nothing", () => {
  test("an agent stopped after its bot let go of its conversation (archived or removed) owes it no report, and its senders' messages start no turn there", async () => {
    const host = new DurableSessionHost({ home: tempHome(), clock: new FakeClock() });
    host.open({ id: "b_nova", kind: "bot", bot: "nova", computer: "Studio" }, new FakeSessionDriver());
    const agent = new FakeSessionDriver({ canFold: false });
    host.open({ id: "a_task", kind: "agent", bot: "nova", parent: "b_nova", computer: "Studio", backend: "fake" }, agent);
    await host.deliver("a_task", { from: "bot", bot: "nova", session: "b_nova", text: "first" });
    await flush();
    await host.deliver("a_task", { from: "bot", bot: "nova", session: "b_nova", text: "second" });
    // The bot is archived: its conversation is let go, then its agents are stopped.
    await host.release("b_nova");
    const before = host.length("b_nova");
    await host.stop("a_task", "its bot was archived");
    await flush();
    expect(host.length("b_nova")).toBe(before);
    expect(host.waiting("b_nova")).toBe(0);
  });

  test("a bot only switched off keeps its agent's report: its conversation takes it and runs it when the bot is back, after a restart too", async () => {
    const home = tempHome();
    const clock = new FakeClock();
    // The bot side's records say the bot is switched off (its plugin disabled), not archived or removed.
    const host = new DurableSessionHost({ home, clock, botLetGo: () => false });
    host.open({ id: "b_nova", kind: "bot", bot: "nova", computer: "Studio" }, new FakeSessionDriver());
    const agent = new FakeSessionDriver({ canFold: false });
    host.open({ id: "a_task", kind: "agent", bot: "nova", parent: "b_nova", computer: "Studio", backend: "fake" }, agent);
    await host.deliver("a_task", { from: "bot", bot: "nova", session: "b_nova", text: "first" });
    await flush();
    // Switched off: its conversation is let go of here (no driver), and then its agent is stopped.
    await host.release("b_nova");
    await host.stop("a_task", "stopped");
    await flush();
    expect(host.waiting("b_nova")).toBe(1);
    await host.close();
    // Back on after a restart: the report runs one turn of its conversation.
    const again = new DurableSessionHost({ home, clock, botLetGo: () => false });
    const back = new FakeSessionDriver();
    again.open({ id: "b_nova", kind: "bot", bot: "nova", computer: "Studio" }, back);
    await flush();
    expect(back.turns.map((t) => [t.input.from, (t.input as { agent?: string }).agent])).toEqual([["task-notification", "a_task"]]);
    expect(again.history("b_nova").filter((r) => r.type === "input" && r.input.from === "task-notification")).toHaveLength(1);
  });
});

describe("DurableSessionHost: what is owed is delivered by the environment that runs the session, once, or given up for good", () => {
  /** A bot's conversation on another computer (its lease elsewhere), and an agent here that reports to it. */
  function far(forward: (input: DeliveredInput) => Promise<{ disposition: "turn"; seq: number }>, home = tempHome(), clock = new FakeClock()) {
    const host = new DurableSessionHost({ home, clock, runsHere: () => false, forward: (_v: SessionView, input: DeliveredInput) => forward(input) });
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver());
    const agent = new FakeSessionDriver({ canFold: false });
    host.open({ id: "a_one", kind: "agent", bot: "alpha", parent: "b_alpha", computer: "Studio", backend: "fake" }, agent);
    return { host, clock, home, agent };
  }
  const done = (host: DurableSessionHost) => host.history("a_one").filter((r) => r.type === "driver" && r.event.type === "delivery_done").map((r) => (r.type === "driver" ? r.event : undefined));

  test("a session let go of (forget) while its owed delivery is on its way has nothing written after it", async () => {
    let land: ((v: { disposition: "turn"; seq: number }) => void) | undefined;
    const { host, home } = far(() => new Promise((r) => { land = r; }));
    await host.stop("a_one", "stopped");
    await flush();
    expect(land).toBeDefined();
    const log = sessionLogPath(home, "alpha", "a_one");
    const before = readFileSync(log, "utf8");
    host.forget("a_one");
    land!({ disposition: "turn", seq: 1 });
    await flush();
    expect(readFileSync(log, "utf8")).toBe(before);
  });

  test("a delivery owed to an environment the person removed is final, said so; one owed to an environment that is only off waits", async () => {
    // The link answers as the outbox does for a removed computer (bot-relay.ts `linkDeliverySender`).
    const removed = far(async () => { throw new ContractError("refused", "Laptop was removed from your environments"); });
    await removed.host.stop("a_one", "stopped");
    await flush();
    expect(done(removed.host)).toMatchObject([{ id: "engine:report:a_one:stop", undeliverable: "refused: Laptop was removed from your environments" }]);
    const off = far(async () => { throw new ContractError("computer_offline", "Laptop is off"); });
    await off.host.stop("a_one", "stopped");
    await flush();
    expect(done(off.host)).toEqual([]);
  });

  test("a permanent refusal from the environment running the bot is final: given up, logged, never tried again", async () => {
    let calls = 0;
    const { host, clock } = far(async () => {
      calls++;
      throw new ContractError("invalid", "the link takes no such input");
    });
    await host.stop("a_one", "done");
    await flush();
    expect(calls).toBe(1);
    expect(done(host)).toMatchObject([{ id: "engine:report:a_one:stop", undeliverable: "refused: the link takes no such input" }]);
    await advanceAndSettle(clock, 700_000);
    expect(calls).toBe(1);
  });

  test("a closed host tries nothing again, and something owed while a pass runs is delivered when that pass ends", async () => {
    let calls = 0;
    const { host, clock } = far(async () => {
      calls++;
      throw new ContractError("bot_asleep", "can't reach Studio");
    });
    await host.stop("a_one", "done");
    await flush();
    expect(calls).toBe(1);
    await host.close();
    await advanceAndSettle(clock, 700_000);
    expect(calls).toBe(1);

    // Owed while a pass waits on the link: delivered right after that pass, not at the next start.
    let release!: () => void;
    const seen: string[] = [];
    const t = far(async (input) => {
      seen.push((input as { agent?: string; text: string }).text);
      if (seen.length === 1) await new Promise<void>((r) => (release = r));
      return { disposition: "turn", seq: 1 };
    });
    const second = new FakeSessionDriver({ canFold: false });
    t.host.open({ id: "a_two", kind: "agent", bot: "alpha", parent: "b_alpha", computer: "Studio", backend: "fake" }, second);
    await t.host.deliver("a_two", { from: "bot", bot: "alpha", session: "b_alpha", text: "go" });
    await flush();
    second.end({ text: "first report" });
    await flush();
    await t.host.deliver("a_two", { from: "bot", bot: "alpha", session: "b_alpha", text: "again" });
    await flush();
    second.end({ text: "second report" });
    await flush();
    release();
    await flush();
    expect(seen).toEqual(["first report", "second report"]);
  });

  test("a restart of the environment holding a copy with an unsettled delivery delivers nothing and writes nothing into it", async () => {
    const studio = far(async () => {
      throw new ContractError("bot_asleep", "can't reach the bot's environment");
    });
    await studio.host.deliver("a_one", { from: "bot", bot: "alpha", session: "b_alpha", text: "go" });
    await flush();
    studio.agent.end({ text: "done" });
    await flush();
    expect(studio.host.get("a_one")?.status).toBe("idle");
    expect(studio.host.history("a_one").some((r) => r.type === "driver" && r.event.type === "delivery_owed")).toBe(true);
    const home = tempHome();
    const clock = new FakeClock();
    const laptop = new DurableSessionHost({ home, clock, computer: "Laptop" });
    laptop.ingest({ ...studio.host.get("a_one")!, computer: "Studio" }, studio.host.history("a_one"), { from: "studio-device", late: false });
    await laptop.settled("a_one");
    const length = laptop.length("a_one");
    await laptop.close();
    let calls = 0;
    const again = new DurableSessionHost({ home, clock, computer: "Laptop", forward: async () => { calls++; return { disposition: "turn" as const, seq: 1 }; } });
    await advanceAndSettle(clock, 700_000);
    expect(calls).toBe(0);
    expect(again.length("a_one")).toBe(length);
  });

  test("TaskStop while folds wait in the turn: their senders are told they were not delivered", async () => {
    const { host } = durable();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver());
    // An agent's runtime that folds, unsubscribed, and never ends its turn by itself.
    const d = new AckingDriver(false);
    host.open({ id: "a_one", kind: "agent", bot: "alpha", parent: "b_alpha", computer: "Studio", backend: "fake" }, d);
    await host.deliver("a_one", { from: "bot", bot: "alpha", session: "b_alpha", text: "start" });
    await flush();
    d.last.off!();
    expect(await host.deliver("a_one", { from: "bot", bot: "alpha", session: "b_alpha", text: "a fold" })).toMatchObject({ disposition: "folded" });
    await host.stop("a_one", "TaskStop from its bot");
    await flush();
    const notices = host.history("b_alpha").filter((r) => r.type === "input" && r.input.from === "notice");
    expect(notices).toHaveLength(1);
  });

  test("an agent cut off by an engine stop is never resumed by itself: its starting input doesn't go back in line", async () => {
    const { home, clock, host } = durable();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver());
    const d = new AckingDriver();
    host.open({ id: "a_one", kind: "agent", bot: "alpha", parent: "b_alpha", computer: "Studio", backend: "fake" }, d);
    await host.deliver("a_one", { from: "bot", bot: "alpha", session: "b_alpha", text: "start" });
    await flush();
    await host.endTurnsForStop();
    expect(host.waiting("a_one")).toBe(0);
    await host.close();
    // Nor after a crash cut it off.
    const again = new DurableSessionHost({ home, clock });
    const d2 = new AckingDriver();
    again.open({ id: "a_one", kind: "agent", bot: "alpha", parent: "b_alpha", computer: "Studio", backend: "fake" }, d2);
    await again.deliver("a_one", { from: "bot", bot: "alpha", session: "b_alpha", text: "next" });
    await flush();
    const third = new DurableSessionHost({ home, clock });
    expect(third.waiting("a_one")).toBe(0);
  });

  test("a delivery id the engine keeps for itself is refused from any other sender", async () => {
    const { host } = durable();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver());
    const err = await host.deliver("b_alpha", { ...fromBot, deliveryId: "engine:report:a_x:1" }).catch((e: unknown) => e);
    expect((err as ContractError).code).toBe("invalid");
    expect(await host.deliver("b_alpha", { ...fromBot, deliveryId: "engine:report:a_x:1" }, { engine: true })).toMatchObject({ disposition: "turn" });
  });

  test("a report taken under the id the link carries is the same delivery under the engine's own id: either order, and after a restart", async () => {
    const own = "engine:report:a_x:stop";
    const wire = wireDeliveryId(own);
    expect(wire).toStartWith("h_");
    const report = (deliveryId: string): DeliveredInput => ({ from: "task-notification", agent: "a_x", backend: "fake", stopReason: "stopped", text: "Stopped.", transcript: "t", deliveryId } as DeliveredInput);
    const reports = (h: DurableSessionHost) => h.history("b_alpha").filter((r) => r.type === "input" && r.input.from === "task-notification").length;
    // The outbox delivered it here under the link's id (the bot's runner moved here); the host sends it again under its own.
    const { home, clock, host } = durable();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver());
    const first = await host.deliver("b_alpha", report(wire));
    expect(await host.deliver("b_alpha", report(own), { engine: true })).toEqual(first);
    expect(reports(host)).toBe(1);
    await host.close();
    // After a restart, both ids still name the one delivery.
    const again = new DurableSessionHost({ home, clock });
    again.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver());
    expect((await again.deliver("b_alpha", report(own), { engine: true })).seq).toBe(first.seq);
    expect((await again.deliver("b_alpha", report(wire))).seq).toBe(first.seq);
    expect(reports(again)).toBe(1);
    // The other order: taken under the engine's own id first, the outbox's copy under the link's id adds nothing.
    const other = durable().host;
    other.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver());
    const taken = await other.deliver("b_alpha", report(own), { engine: true });
    expect(await other.deliver("b_alpha", report(wire))).toEqual(taken);
    expect(reports(other)).toBe(1);
  });
});

describe("DurableSessionHost: how a message stands, through the real host (lead L10, M6)", () => {
  /** The seq a message was first recorded at (never its put-back record's). */
  const firstSeq = (host: DurableSessionHost, id: string, text: string) =>
    host.history(id).find((r) => r.type === "input" && r.requeues === undefined && textOf(r.input) === text)!.seq;
  const wire = (host: DurableSessionHost, id: string, kind: "bot" | "agent") => projectRecords(host.history(id), { kind });
  const starts = (host: DurableSessionHost, id: string, kind: "bot" | "agent") => wire(host, id, kind).filter((e) => e.type === "turn_started").map((e) => e.messages);
  const deliveries = (host: DurableSessionHost, id: string, kind: "bot" | "agent") => wire(host, id, kind).filter((e) => e.type === "message_delivery").map((e) => ({ messages: e.messages, state: e.state }));

  test("an interrupt puts back the fold the model didn't take: it waits again, and the turn that takes it names its first seq", async () => {
    const { clock, host } = durable();
    const d = new AckingDriver();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d);
    await host.deliver("b_alpha", plugin("a"));
    await flush();
    await host.deliver("b_alpha", plugin("b"));
    d.last.ctl.inputsTaken!(1);
    expect(await host.sendUser("b_alpha", user("now"))).toMatchObject({ disposition: "interrupted" });
    await advanceAndSettle(clock, INTERRUPT_GRACE_MS + 1);
    const [a, b, now] = ["a", "b", "now"].map((t) => firstSeq(host, "b_alpha", t));
    expect(deliveries(host, "b_alpha", "bot")).toEqual([{ messages: [b], state: "waiting" }]);
    expect(textOf(d.last.input)).toBe("now");
    d.last.ctl.inputsTaken!(1);
    d.last.end({ reason: "end_turn" });
    await flush();
    expect(textOf(d.last.input)).toBe("b");
    expect(starts(host, "b_alpha", "bot")).toEqual([[a], [now], [b]]);
    // Nothing was taken late: no `taken`.
    expect(deliveries(host, "b_alpha", "bot").some((x) => x.state === "taken")).toBe(false);
    d.last.end({ reason: "end_turn" });
    await flush();
  });

  test("a turn says whether its driver tells what went out to the model, and each message that did is named once, by its first seq", async () => {
    const { host } = durable();
    const d = new FakeSessionDriver({ acks: true, tells: true }), quiet = new FakeSessionDriver();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d);
    host.open({ id: "b_beta", kind: "bot", bot: "beta", computer: "Studio" }, quiet);
    const turns = (id: string) => wire(host, id, "bot").filter((e) => e.type === "turn_started");
    await host.deliver("b_alpha", plugin("a"));
    await host.deliver("b_beta", plugin("a"));
    await flush();
    await host.deliver("b_alpha", plugin("b"));
    const [a, b] = ["a", "b"].map((t) => firstSeq(host, "b_alpha", t));
    expect(turns("b_alpha")).toMatchObject([{ messages: [a], tellsSent: true }]);
    // A driver that doesn't say it: its turn's start means what it always has, and its word is no record.
    quiet.sent(1);
    expect(turns("b_beta")[0]).not.toHaveProperty("tellsSent");
    expect(deliveries(host, "b_beta", "bot")).toEqual([]);
    d.sent(1);
    d.sent(1, 2);
    // No such input, and one that was said already.
    d.sent(0, 3, 2);
    expect(deliveries(host, "b_alpha", "bot")).toEqual([{ messages: [a], state: "taken" }, { messages: [b], state: "taken" }]);
    // What goes back in line is still only what the model didn't take.
    d.took(1);
    await host.release("b_alpha");
    expect(deliveries(host, "b_alpha", "bot").at(-1)).toEqual({ messages: [b], state: "waiting" });
  });

  test("a restart re-queues the fold a cut-off turn's model didn't take: it waits again, and the next turn names its first seq", async () => {
    const { home, clock, host } = durable();
    const d1 = new AckingDriver();
    host.open({ id: "a_one", kind: "agent", bot: "alpha", computer: "Studio" }, d1);
    await host.deliver("a_one", plugin("a"));
    await flush();
    await host.deliver("a_one", plugin("b"));
    d1.last.ctl.inputsTaken!(1);
    // The engine dies here, with the turn running.
    const again = new DurableSessionHost({ home, clock });
    await flush();
    const b = firstSeq(again, "a_one", "b");
    expect(deliveries(again, "a_one", "agent")).toEqual([{ messages: [b], state: "waiting" }]);
    const d2 = new AckingDriver();
    again.open({ id: "a_one", kind: "agent", bot: "alpha", computer: "Studio" }, d2);
    await flush();
    expect(textOf(d2.last.input)).toBe("b");
    expect(starts(again, "a_one", "agent").at(-1)).toEqual([b]);
    d2.last.end({ reason: "end_turn" });
    await flush();
    await again.close();
  });

  test("a late ack after a release: only what the model took reads taken; the rest waits, and the next turn names its first seq", async () => {
    const { host } = durable();
    const d1 = new AckingDriver();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d1);
    await host.deliver("b_alpha", plugin("a"));
    await flush();
    await host.deliver("b_alpha", plugin("b"));
    await host.deliver("b_alpha", plugin("c"));
    const first = d1.last;
    first.ctl.inputsTaken!(1);
    void host.release("b_alpha");
    await flush();
    const [b, c] = ["b", "c"].map((t) => firstSeq(host, "b_alpha", t));
    expect(deliveries(host, "b_alpha", "bot")).toEqual([{ messages: [b], state: "waiting" }, { messages: [c], state: "waiting" }]);
    // The model took b after all, said after the turn's end was recorded.
    first.ctl.inputsTaken!(2);
    await flush();
    expect(deliveries(host, "b_alpha", "bot").filter((x) => x.state === "taken")).toEqual([{ messages: [b], state: "taken" }]);
    const d2 = new AckingDriver();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d2);
    await flush();
    expect(textOf(d2.last.input)).toBe("c");
    expect(starts(host, "b_alpha", "bot").at(-1)).toEqual([c]);
    d2.last.end({ reason: "end_turn" });
    await flush();
  });

  test("a note held for an agent that takes no notes while it works is not delivered when its next turn starts without it", async () => {
    const { host } = durable();
    const d = new FakeSessionDriver({ canFold: false });
    host.open({ id: "a_one", kind: "agent", bot: "alpha", computer: "Studio" }, d);
    await host.deliver("a_one", plugin("a"));
    await flush();
    await host.deliver("a_one", { from: "note", label: "Forecast", text: "Rain", by: { kind: "plugin", pluginId: "weather" } });
    await host.deliver("a_one", plugin("next"));
    d.end();
    await flush();
    const events = wire(host, "a_one", "agent");
    expect(events.find((e) => e.text === "Rain")!.disposition).toBe("note");
    const rain = firstSeq(host, "a_one", "Rain");
    const dropped = events.filter((e) => e.type === "message_delivery");
    expect(dropped).toMatchObject([{ messages: [rain], state: "not_delivered" }]);
    expect(typeof dropped[0]!.why).toBe("string");
    d.end();
    await flush();
  });
});

describe("DurableSessionHost: a stop answers every message it drops", () => {
  test("the turn's starting message the model never took is dropped with the rest, and its sender told it was not delivered", async () => {
    const { host } = durable();
    host.open({ id: "c_two", kind: "coding", computer: "Studio" }, new FakeSessionDriver());
    const d = new AckingDriver();
    host.open({ id: "c_one", kind: "coding", computer: "Studio" }, d);
    await host.deliver("c_one", { from: "session", session: "c_two", text: "please run it" });
    await flush();
    expect(d.turns).toHaveLength(1);
    await host.stop("c_one", "stopped");
    await flush();
    const notices = host.history("c_two").filter((r) => r.type === "input" && r.input.from === "notice").map((r) => (r.type === "input" ? textOf(r.input) : ""));
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("was not delivered");
  });

  test("a starting message the model took is not said to be undelivered", async () => {
    const { host } = durable();
    host.open({ id: "c_two", kind: "coding", computer: "Studio" }, new FakeSessionDriver());
    const d = new AckingDriver();
    host.open({ id: "c_one", kind: "coding", computer: "Studio" }, d);
    await host.deliver("c_one", { from: "session", session: "c_two", text: "please run it" });
    await flush();
    d.last.ctl.inputsTaken!(1);
    await host.stop("c_one", "stopped");
    await flush();
    expect(host.history("c_two").some((r) => r.type === "input" && r.input.from === "notice")).toBe(false);
  });
});

describe("DurableSessionHost: an agent's report and the engine's notice are never dropped while the bot can take them", () => {
  const report = (text: string): DeliveredInput => ({ from: "task-notification", agent: "a_one", backend: "fake", stopReason: "end_turn", text, transcript: "t" });
  const reportsIn = (host: DurableSessionHost, id: string) => host.history(id).filter((r) => r.type === "input" && r.input.from === "task-notification").map((r) => (r.type === "input" ? textOf(r.input) : ""));

  test("a report waiting in its side thread's line when the side thread is stopped goes to the bot's main conversation", async () => {
    const { host } = durable();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver());
    host.open({ id: "s_side", kind: "side-thread", bot: "alpha", parent: "b_alpha", computer: "Studio" }, new FakeSessionDriver({ canFold: false }));
    await host.deliver("s_side", { from: "bot", bot: "alpha", session: "b_alpha", text: "work" });
    await flush();
    await host.deliver("s_side", report("The build passed."));
    expect(host.waiting("s_side")).toBe(1);
    await host.stop("s_side", "stopped");
    await flush();
    expect(reportsIn(host, "b_alpha")).toEqual(["The build passed."]);
  });

  test("a Not delivered notice waiting in an agent whose turn fails goes to its bot's main conversation", async () => {
    const { host } = durable();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver());
    const agent = new FakeSessionDriver({ canFold: false });
    host.open({ id: "a_one", kind: "agent", bot: "alpha", parent: "b_alpha", computer: "Studio", backend: "fake" }, agent);
    await host.deliver("a_one", { from: "bot", bot: "alpha", session: "b_alpha", text: "start" });
    await flush();
    await host.deliver("a_one", { from: "notice", label: "Not delivered", text: "Your message to c_gone was not delivered: it ended." });
    agent.end({ reason: "failed" });
    await flush();
    const notices = host.history("b_alpha").filter((r) => r.type === "input" && r.input.from === "notice").map((r) => (r.type === "input" ? textOf(r.input) : ""));
    expect(notices).toContain("Your message to c_gone was not delivered: it ended.");
  });

  test("an agent's report says how long its turn took, from its start to its end", async () => {
    const { host, clock } = durable();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver());
    const agent = new FakeSessionDriver({ canFold: false });
    host.open({ id: "a_one", kind: "agent", bot: "alpha", parent: "b_alpha", computer: "Studio", backend: "fake" }, agent);
    clock.advance(1_000);
    await host.deliver("a_one", { from: "bot", bot: "alpha", session: "b_alpha", text: "start" });
    await flush();
    clock.advance(90_000);
    agent.end({ text: "Done." });
    await flush();
    expect(projectRecords(host.history("b_alpha"), { kind: "bot", botsOwn: true }).find((e) => e.type === "agent_finished")).toMatchObject({ agent: "a_one", tookMs: 90_000 });
  });

  test("notes a reattached driver can't take are dropped with a record, never silently", async () => {
    const { host } = durable();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver());
    const spec = { id: "a_one", kind: "agent" as const, bot: "alpha", parent: "b_alpha", computer: "Studio", backend: "fake" };
    host.open(spec, new FakeSessionDriver());
    await host.deliver("a_one", { from: "note", label: "Heads up", text: "the disk is nearly full", by: { kind: "core" } });
    expect(host.history("a_one").some((r) => r.type === "input" && r.disposition === "note")).toBe(true);
    await host.release("a_one");
    host.open(spec, new FakeSessionDriver({ canFold: false }));
    await flush();
    const drops = host.history("a_one").filter((r) => r.type === "driver" && r.event.type === "inputs_dropped").map((r) => (r.type === "driver" ? r.event["why"] : ""));
    expect(drops).toEqual(["this agent takes no notes while it works"]);
  });

  test("a stop that races the agent's own end of its turn still sends that turn's report, then the stop's", async () => {
    class FinishesOnStop extends FakeSessionDriver {
      override async stop(): Promise<void> {
        this.end({ reason: "end_turn", text: "All twelve tests pass." });
        await new Promise((r) => setTimeout(r, 0));
      }
    }
    const { host } = durable();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver({ canFold: false }));
    host.open({ id: "a_one", kind: "agent", bot: "alpha", parent: "b_alpha", computer: "Studio", backend: "fake" }, new FinishesOnStop({ canFold: false }));
    await host.deliver("a_one", { from: "bot", bot: "alpha", session: "b_alpha", text: "run the tests" });
    await flush();
    await host.stop("a_one", "stopped");
    await flush();
    expect(reportsIn(host, "b_alpha")).toEqual(["All twelve tests pass.", "Stopped."]);
  });

  test("a delivery taken on another environment and later handed over as late records is kept once, by its id", async () => {
    const { host } = durable();
    const d = new FakeSessionDriver();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, d);
    await host.deliver("b_alpha", { ...fromBot, deliveryId: "d_taken0000000000000001" } as DeliveredInput);
    await flush();
    d.end();
    await flush();
    const lateInput = (deliveryId: string, seq: number): SessionRecord => ({ type: "input", seq, sessionId: "b_alpha", ts: 1, disposition: "turn", input: { ...fromBot, deliveryId } as DeliveredInput } as SessionRecord);
    expect(host.appendLate("b_alpha", [lateInput("d_taken0000000000000001", 4)], { from: "dev-laptop", computer: "Laptop" })).toBe(0);
    expect(host.appendLate("b_alpha", [lateInput("d_elsewhere00000000001", 5)], { from: "dev-laptop", computer: "Laptop" })).toBe(1);
    await host.settled("b_alpha");
    const before = host.history("b_alpha").length;
    await host.deliver("b_alpha", { ...fromBot, deliveryId: "d_elsewhere00000000001" } as DeliveredInput);
    expect(host.history("b_alpha").length).toBe(before);
  });

  test("a report its first target took before that target ended is not sent again to the main conversation after a restart", async () => {
    const { home, clock, host } = durable();
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver());
    host.open({ id: "s_side", kind: "side-thread", bot: "alpha", parent: "b_alpha", computer: "Studio" }, new FakeSessionDriver());
    host.open({ id: "a_one", kind: "agent", bot: "alpha", parent: "s_side", computer: "Studio", backend: "fake" }, new FakeSessionDriver());
    // The side thread took the report; the crash came before the agent's record that it was delivered.
    const owed = { ...report("Done."), deliveryId: "engine:report:a_one:7" } as DeliveredInput;
    host.recordCore("a_one", { type: "delivery_owed", to: "s_side", bot: "alpha", input: owed });
    await host.deliver("s_side", owed, { engine: true });
    await host.stop("s_side", "stopped");
    await host.close();
    const again = new DurableSessionHost({ home, clock });
    again.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver());
    await flush();
    expect(reportsIn(again, "b_alpha")).toEqual([]);
  });

  test("something owed while a failing pass runs goes at once, not after the backoff", async () => {
    let first: ((e: unknown) => void) | undefined;
    const sent: string[] = [];
    const host = new DurableSessionHost({
      home: tempHome(), clock: new FakeClock(), runsHere: () => false,
      forward: (_v: SessionView, input: DeliveredInput) => {
        sent.push(textOf(input));
        if (first === undefined) return new Promise((_r, reject) => { first = reject; });
        return Promise.resolve({ disposition: "turn" as const, seq: sent.length });
      },
    });
    host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver());
    const agent = new FakeSessionDriver({ canFold: false });
    host.open({ id: "a_one", kind: "agent", bot: "alpha", parent: "b_alpha", computer: "Studio", backend: "fake" }, agent);
    await host.deliver("a_one", { from: "bot", bot: "alpha", session: "b_alpha", text: "go" });
    await flush();
    agent.end({ text: "Half done." });
    await flush();
    expect(sent).toEqual(["Half done."]);
    // Owed while that pass waits on its first delivery, which then fails.
    await host.stop("a_one", "stopped");
    first!(new ContractError("computer_offline", "Laptop is off"));
    await flush();
    expect(sent).toEqual(["Half done.", "Half done.", "Stopped."]);
  });
});

describe("DurableSessionHost: the person's Stop (lead L10, M17)", () => {
  const botSpec = { id: "b_alpha", kind: "bot" as const, bot: "alpha", computer: "Studio" };
  const requeued = (host: DurableSessionHost, id: string) => host.history(id).filter((r) => r.type === "input" && r.requeues !== undefined);
  const firstSeqOf = (host: DurableSessionHost, id: string, text: string) =>
    host.history(id).find((r) => r.type === "input" && r.requeues === undefined && textOf(r.input) === text)!.seq;

  test("a bot turn interrupted before the model took its starting message ends, and does not start again with that message", async () => {
    const { home, clock, host } = durable();
    const d = new AckingDriver();
    host.open(botSpec, d);
    await host.sendUser("b_alpha", user("hello"));
    await flush();
    expect(d.turns).toHaveLength(1);
    await host.interrupt("b_alpha", { by: "user" });
    // The driver never ends it here: the host does, after its grace.
    await advanceAndSettle(clock, INTERRUPT_GRACE_MS + 1);
    expect(d.turns).toHaveLength(1);
    expect(host.get("b_alpha")?.status).toBe("idle");
    expect(host.waiting("b_alpha")).toBe(0);
    expect(requeued(host, "b_alpha")).toEqual([]);
    // The message stays in the conversation as sent, once.
    expect(projectRecords(host.history("b_alpha"), { kind: "bot" }).filter((e) => e.type === "user_message")).toHaveLength(1);
    await host.close();
    // Nor does a restart bring it back.
    const again = new DurableSessionHost({ home, clock });
    const d2 = new AckingDriver();
    again.open(botSpec, d2);
    await flush();
    expect(d2.turns).toHaveLength(0);
    expect(again.get("b_alpha")?.status).toBe("idle");
  });

  test("the person's Stop that the driver answers by ending the turn: the starting message is not run again", async () => {
    const { host } = durable();
    const d = new AckingDriver();
    host.open(botSpec, d);
    await host.sendUser("b_alpha", user("hello"));
    await flush();
    await host.interrupt("b_alpha", { by: "user" });
    d.last.end({ reason: "interrupted" });
    await flush();
    expect(d.turns).toHaveLength(1);
    expect(host.get("b_alpha")?.status).toBe("idle");
  });

  test("a message right after a Stop isn't said into the turn that is ending: it is the next turn's", async () => {
    const { host } = durable();
    class Steered extends FakeSessionDriver { steered: string[] = []; canSteer(): boolean { return true; } async steer(i: { text: string }): Promise<"refused"> { this.steered.push(i.text); return "refused"; } }
    const d = new Steered();
    host.open({ id: "s_one", kind: "coding", computer: "Studio", backend: "fake" }, d);
    await host.sendUser("s_one", user("Run the tests"));
    await flush();
    const stop = host.interrupt("s_one", { by: "user" }), next = host.sendUser("s_one", user("Only the fast ones"));
    await flush();
    await Promise.all([stop, next]);
    await flush();
    expect(d.steered).toEqual([]);
    expect(d.turns.map((t) => (t.input as { text: string }).text)).toEqual(["Run the tests", "Only the fast ones"]);
    await host.close();
  });

  test("an agent's report that started the stopped turn is delivered with the person's next message, once", async () => {
    const { home, clock, host } = durable();
    const d = new AckingDriver();
    host.open(botSpec, d);
    const report: DeliveredInput = { from: "task-notification", agent: "a_one", backend: "fake", stopReason: "end_turn", text: "The build passed.", transcript: "t", deliveryId: "report:a_one:3" };
    const first = await host.deliver("b_alpha", report);
    await flush();
    expect(d.turns).toHaveLength(1);
    await host.interrupt("b_alpha", { by: "user" });
    d.last.end({ reason: "interrupted" });
    await flush();
    // It starts no turn by itself after the Stop.
    expect(d.turns).toHaveLength(1);
    expect(host.get("b_alpha")?.status).toBe("idle");
    expect(host.waiting("b_alpha")).toBe(0);
    // The same delivery sent again adds nothing.
    expect(await host.deliver("b_alpha", { ...report })).toEqual(first);
    await host.close();

    // It still waits after a restart, and starts nothing there either.
    const again = new DurableSessionHost({ home, clock });
    const d2 = new AckingDriver();
    again.open(botSpec, d2);
    await flush();
    expect(d2.turns).toHaveLength(0);
    await again.sendUser("b_alpha", user("what happened?"));
    await flush();
    // It runs in the person's next turn, handed with it.
    expect(d2.turns.map((t) => textOf(t.input))).toEqual(["what happened?"]);
    expect(d2.last.folded.map(textOf)).toEqual(["The build passed."]);
    const events = projectRecords(again.history("b_alpha"), { kind: "bot", botsOwn: true });
    expect(events.filter((e) => e.type === "agent_finished")).toHaveLength(1);
    expect(events.filter((e) => e.type === "turn_started").at(-1)!.messages).toEqual([firstSeqOf(again, "b_alpha", "what happened?"), first.seq]);
    const withId = again.history("b_alpha").filter((r) => r.type === "input" && r.requeues === undefined && (r.input as { deliveryId?: string }).deliveryId === "report:a_one:3");
    expect(withId).toHaveLength(1);
    d2.last.ctl.inputsTaken!(2);
    d2.last.end({ reason: "end_turn" });
    await flush();
    // Taken there, it is not delivered a second time.
    expect(d2.turns).toHaveLength(1);
    expect(again.waiting("b_alpha")).toBe(0);
  });

  test("another bot's message folded into the stopped turn and not taken waits for the next turn", async () => {
    const { host } = durable();
    const d = new AckingDriver();
    host.open(botSpec, d);
    await host.sendUser("b_alpha", user("hello"));
    await flush();
    expect(await host.deliver("b_alpha", fromBot)).toMatchObject({ disposition: "folded" });
    d.last.ctl.inputsTaken!(1);
    await host.interrupt("b_alpha", { by: "user" });
    d.last.end({ reason: "interrupted" });
    await flush();
    expect(d.turns).toHaveLength(1);
    expect(host.get("b_alpha")?.status).toBe("idle");
    await host.sendUser("b_alpha", user("next"));
    await flush();
    expect(d.turns.map((t) => textOf(t.input))).toEqual(["hello", "next"]);
    expect(d.last.folded.map(textOf)).toEqual([fromBot.text]);
  });

  test("a restart puts a cut-off bot turn's untaken starting message back, the person's too, and it runs once", async () => {
    const { home, clock, host } = durable();
    const d1 = new AckingDriver();
    host.open(botSpec, d1);
    await host.sendUser("b_alpha", user("hello"));
    await flush();
    // The engine dies here, with the turn running.
    const again = new DurableSessionHost({ home, clock });
    const d2 = new AckingDriver();
    again.open(botSpec, d2);
    await flush();
    expect(d2.turns.map((t) => textOf(t.input))).toEqual(["hello"]);
    d2.last.ctl.inputsTaken!(1);
    d2.last.end({ reason: "end_turn" });
    await flush();
    expect(d2.turns).toHaveLength(1);
  });

  test("an interrupt that isn't the person's (the lease going) puts the untaken starting message back, and it runs again", async () => {
    const { host } = durable();
    const d = new AckingDriver();
    host.open(botSpec, d);
    await host.sendUser("b_alpha", user("hello"));
    await flush();
    await host.interrupt("b_alpha");
    d.last.end({ reason: "interrupted" });
    await flush();
    expect(d.turns.map((t) => textOf(t.input))).toEqual(["hello", "hello"]);
    expect(requeued(host, "b_alpha")).toHaveLength(1);
  });

  test("the person's new message interrupts a bot turn, and the cut start runs after it", async () => {
    const { clock, host } = durable();
    const d = new AckingDriver();
    host.open(botSpec, d);
    await host.deliver("b_alpha", plugin("a"));
    await flush();
    expect(await host.sendUser("b_alpha", user("now"))).toMatchObject({ disposition: "interrupted" });
    await advanceAndSettle(clock, INTERRUPT_GRACE_MS + 1);
    expect(textOf(d.last.input)).toBe("now");
    d.last.ctl.inputsTaken!(1);
    d.last.end({ reason: "end_turn" });
    await flush();
    expect(d.turns.map((t) => textOf(t.input))).toEqual(["a", "now", "a"]);
  });

  test("an agent's report waiting in a side thread the person stopped goes to the bot's main conversation when the side thread ends", async () => {
    const { host } = durable();
    host.open(botSpec, new FakeSessionDriver());
    const side = { id: "s_side", kind: "side-thread" as const, bot: "alpha", parent: "b_alpha", computer: "Studio" };
    const d = new AckingDriver();
    host.open(side, d);
    await host.deliver("s_side", { from: "bot", bot: "alpha", session: "b_alpha", text: "work" });
    await flush();
    const report: DeliveredInput = { from: "task-notification", agent: "a_one", backend: "fake", stopReason: "end_turn", text: "The build passed.", transcript: "t" };
    expect(await host.deliver("s_side", report)).toMatchObject({ disposition: "folded" });
    d.last.ctl.inputsTaken!(1);
    await host.interrupt("s_side", { by: "user" });
    d.last.end({ reason: "interrupted" });
    await flush();
    expect(d.turns).toHaveLength(1);
    // The run ends and its side thread is stopped (runSideThread): the report is not lost.
    await host.stop("s_side", "the run ended");
    await flush();
    const reports = host.history("b_alpha").filter((r) => r.type === "input" && r.input.from === "task-notification").map((r) => (r.type === "input" ? textOf(r.input) : ""));
    expect(reports).toEqual(["The build passed."]);
  });

  test("a side thread behaves like a bot: the person's Stop holds and its start waits; another interrupt runs it again", async () => {
    const { host } = durable();
    host.open(botSpec, new FakeSessionDriver());
    const side = { id: "s_side", kind: "side-thread" as const, bot: "alpha", parent: "b_alpha", computer: "Studio" };
    const d = new AckingDriver();
    host.open(side, d);
    await host.deliver("s_side", { from: "bot", bot: "alpha", session: "b_alpha", text: "work" });
    await flush();
    await host.interrupt("s_side", { by: "user" });
    d.last.end({ reason: "interrupted" });
    await flush();
    expect(d.turns).toHaveLength(1);
    expect(host.get("s_side")?.status).toBe("idle");
    // The next message's turn is handed it.
    await host.deliver("s_side", { from: "bot", bot: "alpha", session: "b_alpha", text: "more" });
    await flush();
    expect(d.turns.map((t) => textOf(t.input))).toEqual(["work", "more"]);
    expect(d.last.folded.map(textOf)).toEqual(["work"]);
    // An interrupt that isn't the person's puts what the turn didn't take back as turns, in the order it first came.
    await host.interrupt("s_side");
    d.last.end({ reason: "interrupted" });
    await flush();
    expect(d.turns.map((t) => textOf(t.input))).toEqual(["work", "more", "work"]);
    expect(host.waiting("s_side")).toBe(1);
  });
});

describe("DurableSessionHost: the person's Stop takes their waiting messages out of line (lead L10, M18)", () => {
  const botSpec = { id: "b_alpha", kind: "bot" as const, bot: "alpha", computer: "Studio" };
  const firstSeqOf = (host: DurableSessionHost, id: string, text: string) =>
    host.history(id).find((r) => r.type === "input" && r.requeues === undefined && textOf(r.input) === text)!.seq;
  /** The messages the conversation marks as not run (`message_delivery` `not_delivered`), and why. */
  const notRun = (host: DurableSessionHost, id: string) =>
    projectRecords(host.history(id), { kind: "bot" }).filter((e) => e.type === "message_delivery" && e.state === "not_delivered").flatMap((e) => (e.messages as number[]).map((seq) => ({ seq, why: e.why })));
  const turnsOf = (d: AckingDriver) => d.turns.map((t) => textOf(t.input));

  /** A sends and runs; B interrupts it, so A goes back in line behind B; B runs. */
  async function aThenB() {
    const t = durable();
    const d = new AckingDriver();
    t.host.open(botSpec, d);
    await t.host.sendUser("b_alpha", user("A", 1));
    await flush();
    expect(await t.host.sendUser("b_alpha", user("B", 2))).toMatchObject({ disposition: "interrupted" });
    await advanceAndSettle(t.clock, INTERRUPT_GRACE_MS + 1);
    expect(turnsOf(d)).toEqual(["A", "B"]);
    expect(t.host.waiting("b_alpha")).toBe(1);
    return { ...t, d };
  }

  test("send A, send B, the person's Stop during B: A doesn't start, and A and B are marked not run", async () => {
    const { clock, host, d } = await aThenB();
    await host.interrupt("b_alpha", { by: "user" });
    await advanceAndSettle(clock, INTERRUPT_GRACE_MS + 1);
    expect(turnsOf(d)).toEqual(["A", "B"]);
    expect(host.waiting("b_alpha")).toBe(0);
    expect(host.get("b_alpha")?.status).toBe("idle");
    const marks = notRun(host, "b_alpha");
    expect(marks.map((m) => m.seq).sort((x, y) => x - y)).toEqual([firstSeqOf(host, "b_alpha", "A"), firstSeqOf(host, "b_alpha", "B")]);
    for (const m of marks) expect(m.why).toContain("Stop");
  });

  test("the not-run reason is exactly the protocol's words, the same on every message the Stop kept from running", async () => {
    expect(STOPPED_BEFORE_RUN_WHY).toBe("you pressed Stop before this ran");
    const { clock, host } = await aThenB();
    await host.interrupt("b_alpha", { by: "user" });
    await advanceAndSettle(clock, INTERRUPT_GRACE_MS + 1);
    const whys = notRun(host, "b_alpha").map((m) => m.why);
    expect(whys).toEqual(["you pressed Stop before this ran", "you pressed Stop before this ran"]);
  });

  test("a message B whose start the model took is not marked; A, still waiting, is", async () => {
    const { clock, host, d } = await aThenB();
    d.last.ctl.inputsTaken!(1);
    await host.interrupt("b_alpha", { by: "user" });
    await advanceAndSettle(clock, INTERRUPT_GRACE_MS + 1);
    expect(turnsOf(d)).toEqual(["A", "B"]);
    expect(notRun(host, "b_alpha").map((m) => m.seq)).toEqual([firstSeqOf(host, "b_alpha", "A")]);
  });

  test("a message waiting behind a forced compaction, then the person's Stop: it doesn't run", async () => {
    const { clock, host } = durable();
    const d = new AckingDriver();
    host.open(botSpec, d);
    await host.deliver("b_alpha", plugin("a"));
    await flush();
    d.last.ctl.record({ type: "compaction", phase: "started", reason: "full" });
    expect(await host.sendUser("b_alpha", user("now"))).toMatchObject({ disposition: "interrupted" });
    expect(host.waiting("b_alpha")).toBe(1);
    await host.interrupt("b_alpha", { by: "user" });
    d.last.end({ reason: "interrupted" });
    await flush();
    await advanceAndSettle(clock, COMPACTION_HOLD_MAX_MS + 1);
    expect(turnsOf(d)).toEqual(["a"]);
    expect(host.waiting("b_alpha")).toBe(0);
    expect(host.get("b_alpha")?.status).toBe("idle");
    expect(notRun(host, "b_alpha").map((m) => m.seq)).toEqual([firstSeqOf(host, "b_alpha", "now")]);
  });

  test("the person's Stop, then a restart: the messages taken out of line don't run there either", async () => {
    const { home, clock, host } = await aThenB();
    await host.interrupt("b_alpha", { by: "user" });
    await advanceAndSettle(clock, INTERRUPT_GRACE_MS + 1);
    await host.close();
    const again = new DurableSessionHost({ home, clock });
    const d2 = new AckingDriver();
    again.open(botSpec, d2);
    await flush();
    expect(d2.turns).toHaveLength(0);
    expect(again.waiting("b_alpha")).toBe(0);
    expect(notRun(again, "b_alpha")).toHaveLength(2);
  });

  test("the engine ending between the person's Stop and the turn's end: what the Stop took out of line doesn't run after the restart", async () => {
    const { home, clock, host } = await aThenB();
    await host.interrupt("b_alpha", { by: "user" });
    // The engine dies here, the stopped turn not yet ended.
    const again = new DurableSessionHost({ home, clock });
    const d2 = new AckingDriver();
    again.open(botSpec, d2);
    await flush();
    expect(turnsOf(d2)).not.toContain("A");
  });

  test("another session's message waiting in line at the person's Stop waits, and is delivered once with the person's next message", async () => {
    const { home, clock, host } = durable();
    const d = new AckingDriver();
    host.open(botSpec, d);
    await host.deliver("b_alpha", plugin("p"));
    await flush();
    // The person's message interrupts; p goes back in line behind it.
    expect(await host.sendUser("b_alpha", user("B"))).toMatchObject({ disposition: "interrupted" });
    await advanceAndSettle(clock, INTERRUPT_GRACE_MS + 1);
    expect(turnsOf(d)).toEqual(["p", "B"]);
    await host.interrupt("b_alpha", { by: "user" });
    await advanceAndSettle(clock, INTERRUPT_GRACE_MS + 1);
    // It starts no turn by itself.
    expect(turnsOf(d)).toEqual(["p", "B"]);
    expect(host.get("b_alpha")?.status).toBe("idle");
    expect(notRun(host, "b_alpha").map((m) => m.seq)).toEqual([firstSeqOf(host, "b_alpha", "B")]);
    await host.close();
    // Nor after a restart; it is handed to the person's next turn, once.
    const again = new DurableSessionHost({ home, clock });
    const d2 = new AckingDriver();
    again.open(botSpec, d2);
    await flush();
    expect(d2.turns).toHaveLength(0);
    await again.sendUser("b_alpha", user("C"));
    await flush();
    expect(turnsOf(d2)).toEqual(["C"]);
    expect(d2.last.folded.map(textOf)).toEqual(["p"]);
    const events = projectRecords(again.history("b_alpha"), { kind: "bot", botsOwn: true });
    expect(events.filter((e) => e.type === "turn_started").at(-1)!.messages).toEqual([firstSeqOf(again, "b_alpha", "C"), firstSeqOf(again, "b_alpha", "p")]);
    expect(events.filter((e) => e.type === "plugin_message")).toHaveLength(1);
    d2.last.ctl.inputsTaken!(2);
    d2.last.end({ reason: "end_turn" });
    await flush();
    expect(d2.turns).toHaveLength(1);
    expect(again.waiting("b_alpha")).toBe(0);
  });

  test("another session's message queued in an agent session the person stopped still runs, once", async () => {
    const { host } = durable();
    host.open(botSpec, new FakeSessionDriver());
    const d = new FakeSessionDriver({ canFold: false });
    host.open({ id: "a_one", kind: "agent", bot: "alpha", parent: "b_alpha", computer: "Studio", backend: "fake" }, d);
    await host.sendUser("a_one", user("go"));
    await flush();
    expect(await host.deliver("a_one", { from: "bot", bot: "alpha", session: "b_alpha", text: "hello" })).toMatchObject({ disposition: "queued" });
    await host.interrupt("a_one", { by: "user" });
    await flush();
    await host.sendUser("a_one", user("next"));
    await flush();
    for (let i = 0; i < 3 && host.get("a_one")?.status === "prompting"; i++) {
      d.end();
      await flush();
    }
    expect(d.turns.map((t) => textOf(t.input))).toEqual(["go", "hello", "next"]);
    expect(host.history("a_one").filter((r) => r.type === "driver" && r.event.type === "inputs_dropped")).toEqual([]);
    expect(host.history("b_alpha").some((r) => r.type === "input" && r.input.from === "notice")).toBe(false);
  });

  test("an interrupt that isn't the person's (the lease going) takes nothing out of line and marks nothing", async () => {
    const { host, d } = await aThenB();
    await host.interrupt("b_alpha");
    d.last.end({ reason: "interrupted" });
    await flush();
    expect(turnsOf(d)).toEqual(["A", "B", "A"]);
    expect(host.waiting("b_alpha")).toBe(1);
    expect(notRun(host, "b_alpha")).toEqual([]);
  });

  test("the person's new message without a Stop: the cut start of their earlier one runs after it", async () => {
    const { host, d } = await aThenB();
    d.last.ctl.inputsTaken!(1);
    d.last.end({ reason: "end_turn" });
    await flush();
    expect(turnsOf(d)).toEqual(["A", "B", "A"]);
    expect(notRun(host, "b_alpha")).toEqual([]);
  });
});

test("a conversation whose log can't be read keeps neither the others nor the engine from starting, and its files stay", async () => {
  const { home, host } = durable();
  for (const id of ["s_one", "s_two"]) {
    const driver = new FakeSessionDriver();
    host.open({ id, kind: "coding", computer: "Studio", backend: "fake" }, driver);
    await host.sendUser(id, user(`hello ${id}`));
    await flush();
    driver.end({ text: "Hello." });
    await flush();
  }
  await host.close();
  const path = sessionLogPath(home, undefined, "s_one"), meta = readFileSync(sessionMetaPath(home, undefined, "s_one"), "utf8");
  // A folder in the log's place: what the drive answers for it is an error.
  rmSync(path);
  mkdirSync(path);
  const next = durable(home);
  expect(next.host.list().map((s) => s.id)).toEqual(["s_two"]);
  expect(inputs(next.host.history("s_two"))).toEqual([["user", "turn"]]);
  expect(next.warnings.join("\n")).toContain("s_one: its conversation couldn't be read");
  const err = thrown(() => next.host.open({ id: "s_one", kind: "coding", computer: "Studio", backend: "fake" }, new FakeSessionDriver()));
  expect(isContractError(err, "conflict")).toBe(true);
  expect(readFileSync(sessionMetaPath(home, undefined, "s_one"), "utf8")).toBe(meta);
  await next.host.close();
});

describe("a folder of sessions the drive can't list at a start", () => {
  const spec = { id: "s_one", kind: "coding", computer: "Studio", backend: "fake" } as const;
  /** One session with a title and a run set aside that waits, and the host that starts while its folder can't be listed. */
  async function unlisted() {
    const { home, host } = durable();
    host.open({ ...spec, title: "The plan" }, new FakeSessionDriver());
    await host.close();
    const path = sessionMetaPath(home, undefined, "s_one"), folder = sessionFolder(home, undefined);
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), earlier: [{ id: "e1", at: 1, fromSeq: 1, records: 2, from: "dev_mini" }] }));
    const kept = readFileSync(path, "utf8"), names = sessionsDisk.names;
    const disk = spyOn(sessionsDisk, "names").mockImplementation((dir) => {
      if (dir === folder) throw Object.assign(new Error("EIO: i/o error, scandir"), { code: "EIO" });
      return names(dir);
    });
    return { kept, disk, meta: () => readFileSync(path, "utf8"), ...durable(home) };
  }
  const copy = { id: "s_one", kind: "coding", computer: "Mini", title: "Another", status: "idle", startedAt: 1, updatedAt: 1 } as unknown as SessionView;
  const first = { type: "status", status: "ready", seq: 0, sessionId: "s_one", ts: 1 } as unknown as SessionRecord;

  for (const [what, take] of [
    ["opened", (h: DurableSessionHost) => void h.open(spec, new FakeSessionDriver())],
    ["copied from another environment", (h: DurableSessionHost) => h.ingest(copy, [first], { from: "dev_mini", late: false })],
  ] as const) test(`a session in it isn't ${what} over what is there`, async () => {
    const w = await unlisted();
    try {
      expect(isContractError(thrown(() => take(w.host)), "conflict")).toBe(true);
      expect(w.meta()).toBe(w.kept);
      expect(w.host.list()).toEqual([]);
    } finally { w.disk.mockRestore(); }
    // Listed again: the session is the one that was there, its title and what waits with it.
    thrown(() => take(w.host));
    expect(w.host.get("s_one")?.title).toBe("The plan");
    expect(w.host.earlier("s_one").map((e) => e.id)).toEqual(["e1"]);
    await w.host.close();
  });

  test("its sessions are there again soon after it can be listed, and a watcher hears of them", async () => {
    const w = await unlisted(), heard: string[] = [];
    w.host.watch((v) => void heard.push(v.id));
    try { w.clock.advance(60_000); } finally { w.disk.mockRestore(); }
    expect(w.host.list()).toEqual([]);
    w.clock.advance(60_000);
    expect(w.host.list().map((v) => v.title)).toEqual(["The plan"]);
    expect(heard).toEqual(["s_one"]);
    await w.host.close();
  });

  test("nor is one over a session whose own record can't be read", async () => {
    const { home, host } = durable();
    host.open({ ...spec, title: "The plan" }, new FakeSessionDriver());
    await host.close();
    const path = sessionMetaPath(home, undefined, "s_one");
    // A link that leads to itself in its place: reading it is an error, not an absence.
    renameSync(path, `${path}-aside`);
    symlinkSync(path, path);
    const next = durable(home);
    expect(isContractError(thrown(() => next.host.open(spec, new FakeSessionDriver())), "conflict")).toBe(true);
    rmSync(path);
    renameSync(`${path}-aside`, path);
    next.host.rescan();
    expect(next.host.open(spec, new FakeSessionDriver()).title).toBe("The plan");
    await next.host.close();
  });

  test("another bot's folder and new sessions elsewhere go on meanwhile", async () => {
    const w = await unlisted();
    try {
      expect(w.host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver()).id).toBe("b_alpha");
    } finally { w.disk.mockRestore(); }
    await w.host.close();
  });
});
