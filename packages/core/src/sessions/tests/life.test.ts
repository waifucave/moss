// What D-M2 adds to the durable host and around it: compaction on the host's word and on the clock (§6.3), the gate,
// calls that never ended (a restart, a takeover), every session's caller naming its bot, and per-session grants (R10).
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ApprovalDecision, ApprovalRequest } from "../../contracts/approval-broker";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import type { DeliveredInput, SessionRecord, UserInput } from "../../contracts/session-host";
import { CacheTimedCompaction, DEFAULT_COMPACTION_POLICY } from "../compaction";
import { COMPACTION_HOLD_MAX_MS, CORE_ONLY_EVENT_TYPES, DurableSessionHost, interruptedCallOutput, type CompactReason } from "../durable-host";
import type { Compacted } from "../../contracts/session-host";
import { SessionGrants, USER_BROWSER_PARTITION_GRANT } from "../grants";
import { acpRecordEvent, projectRecords } from "../wire";

const homes: string[] = [];
function tempHome(): string {
  const home = mkdtempSync(join(tmpdir(), "moss-d-life-"));
  homes.push(home);
  return home;
}
afterEach(() => {
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true });
});

const user = (text: string, sentAt = 1, id = `m-${text}`): Omit<UserInput, "from"> => ({ text, device: "phone0000000000000", sentAt, clientMessageId: id });
const fromBot: DeliveredInput = { from: "bot", bot: "pack/luna", session: "b_pack--luna", text: "The deploy finished." };
const driverEvents = (records: SessionRecord[], type: string) => records.flatMap((r) => (r.type === "driver" && r.event.type === type ? [r.event] : []));

/** A driver that compacts when the host asks, until the test finishes it or the signal aborts. */
class CompactingDriver extends FakeSessionDriver {
  readonly compactions: { reason: CompactReason; signal: AbortSignal }[] = [];
  #finish?: (r: Compacted) => void;
  compact(req: { reason: CompactReason; signal: AbortSignal }): Promise<Compacted> {
    this.compactions.push(req);
    return new Promise((resolve) => {
      this.#finish = resolve;
      req.signal.addEventListener("abort", () => resolve({ compacted: false }), { once: true });
    });
  }
  finishCompaction(compacted = true, more: Partial<Compacted> = {}): void {
    const f = this.#finish;
    this.#finish = undefined;
    f?.({ compacted, ...more });
  }
}

function hostOn(home = tempHome(), clock = new FakeClock(), mayStart?: (v: { kind: string }) => boolean) {
  const warnings: string[] = [];
  const host = new DurableSessionHost({ home, clock, warn: (m) => warnings.push(m), ...(mayStart ? { mayStart } : {}) });
  return { home, clock, host, warnings };
}

function openBot(host: DurableSessionHost, driver = new CompactingDriver()) {
  host.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, driver);
  return driver;
}

describe("compaction on the host's word (§6.3)", () => {
  test("an idle session compacts; what arrives meanwhile waits and runs after", async () => {
    const { host } = hostOn();
    const d = openBot(host);
    const done = host.compact("b_alpha", "user");
    await flush();
    expect(d.compactions.map((c) => c.reason)).toEqual(["user"]);
    expect(host.get("b_alpha")!.status).toBe("prompting");
    expect(host.isCompacting("b_alpha")).toBe(true);
    // A forced compaction finishes first: the user's message waits for it rather than dropping it.
    expect((await host.sendUser("b_alpha", user("hi"))).disposition).toBe("queued");
    expect((await host.deliver("b_alpha", fromBot)).disposition).toBe("queued");
    await flush();
    expect(d.turns).toHaveLength(0);
    d.finishCompaction();
    expect(await done).toBe("compacted");
    await flush();
    expect(d.turns.map((t) => t.input.from)).toEqual(["user"]);
    const events = driverEvents(host.history("b_alpha"), "compaction");
    expect(events).toEqual([
      { type: "compaction", phase: "started", reason: "user" },
      { type: "compaction", phase: "ended", reason: "user", outcome: "compacted" },
    ]);
  });

  test("what a compaction's summary used is recorded with it, before its end", async () => {
    const { host } = hostOn();
    const d = openBot(host);
    const done = host.compact("b_alpha", "user");
    await flush();
    const row = { type: "turn_usage" as const, model: "openai/a", inputTokens: 500, outputTokens: 40, costUsd: 0.01 };
    d.finishCompaction(true, { spent: [row] });
    expect(await done).toBe("compacted");
    expect(host.history("b_alpha").flatMap((r) => (r.type === "driver" && (r.event.type === "turn_usage" || r.event.type === "compaction") ? [r.event.type === "compaction" ? r.event["phase"] : r.event] : []))).toEqual(["started", row, "ended"]);
  });

  test("the user's message drops a cache-timed compaction and runs at once; another bot's message waits for it", async () => {
    const { host } = hostOn();
    const d = openBot(host);
    let done = host.compact("b_alpha", "cache");
    await flush();
    expect((await host.deliver("b_alpha", fromBot)).disposition).toBe("queued");
    expect(d.compactions[0]!.signal.aborted).toBe(false);
    d.finishCompaction();
    expect(await done).toBe("compacted");
    await flush();
    expect(d.turns.map((t) => t.input.from)).toEqual(["bot"]);
    d.end();
    await flush();

    done = host.compact("b_alpha", "cache");
    await flush();
    expect((await host.sendUser("b_alpha", user("are you there?"))).disposition).toBe("turn");
    expect(await done).toBe("dropped");
    await flush();
    expect(d.turns.map((t) => (t.input.from === "user" ? t.input.text : t.input.from))).toEqual(["bot", "are you there?"]);
    expect(driverEvents(host.history("b_alpha"), "compaction").at(-1)).toEqual({ type: "compaction", phase: "ended", reason: "cache", outcome: "dropped" });
  });

  test("the user's interrupt drops any compaction between turns, a forced one too; their message drops only a cache-timed one", async () => {
    const { host } = hostOn();
    const d = openBot(host);
    const cache = host.compact("b_alpha", "cache");
    await flush();
    await host.interrupt("b_alpha");
    expect(await cache).toBe("dropped");
    const full = host.compact("b_alpha", "full");
    await flush();
    await host.interrupt("b_alpha");
    expect(d.compactions[1]!.signal.aborted).toBe(true);
    expect(await full).toBe("dropped");
  });

  test("a runtime that started a compaction inside a turn and never ended it holds the user's message back only so long", async () => {
    const { host, clock, warnings } = hostOn();
    const d = openBot(host);
    await host.deliver("b_alpha", fromBot);
    await flush();
    d.emit({ type: "compaction", phase: "started", reason: "full" });
    await host.sendUser("b_alpha", user("stop"));
    await flush();
    expect(d.interrupts).toBe(0);
    clock.advance(COMPACTION_HOLD_MAX_MS);
    await flush();
    expect(d.interrupts).toBe(1);
    expect(warnings.some((w) => w.includes("compaction didn't end"))).toBe(true);
  });

  test("paused (the gate shut), a compaction is skipped, not left waiting", async () => {
    const { host } = hostOn(undefined, undefined, () => false);
    openBot(host);
    expect(await host.compact("b_alpha", "user")).toBe("skipped");
  });

  test("while a turn runs: a cache-timed one is skipped, a forced one runs as the turn ends, before what waits", async () => {
    const { host } = hostOn();
    const d = openBot(host);
    await host.deliver("b_alpha", fromBot);
    await flush();
    expect(await host.compact("b_alpha", "cache")).toBe("skipped");
    const forced = host.compact("b_alpha", "user");
    // The compaction goes first as the turn ends, and what arrives during it waits for it.
    d.end();
    await flush();
    expect(d.compactions.map((c) => c.reason)).toEqual(["user"]);
    expect((await host.deliver("b_alpha", { ...fromBot, text: "And another thing." })).disposition).toBe("queued");
    await flush();
    expect(d.turns).toHaveLength(1);
    d.finishCompaction();
    expect(await forced).toBe("compacted");
    await flush();
    expect(d.turns).toHaveLength(2);
  });

  test("something already waiting goes before a cache-timed compaction; a driver that can't compact says so", async () => {
    const { host } = hostOn(undefined, undefined, (v) => v.kind !== "bot");
    openBot(host);
    // The gate is shut: the message waits, and a cache-timed compaction then yields to it.
    await host.deliver("b_alpha", fromBot);
    expect(await host.compact("b_alpha", "cache")).toBe("skipped");
    host.open({ id: "s_agent", kind: "agent", bot: "alpha", parent: "b_alpha", computer: "Studio", backend: "codex" }, new FakeSessionDriver({ canFold: false }));
    expect(await host.compact("s_agent", "user")).toBe("unsupported");
  });

  test("a compaction the context forces inside a turn finishes before the user's message interrupts", async () => {
    const { host } = hostOn();
    const d = openBot(host);
    await host.deliver("b_alpha", fromBot);
    await flush();
    d.emit({ type: "compaction", phase: "started", reason: "full" });
    expect(host.isCompacting("b_alpha")).toBe(true);
    expect((await host.sendUser("b_alpha", user("stop"))).disposition).toBe("interrupted");
    await flush();
    expect(d.interrupts).toBe(0);
    d.emit({ type: "compaction", phase: "ended", reason: "full", outcome: "compacted" });
    await flush();
    expect(d.interrupts).toBe(1);
    expect(d.turns.map((t) => (t.input.from === "user" ? t.input.text : t.input.from))).toEqual(["bot", "stop"]);
  });

  test("stopping a session drops its compaction", async () => {
    const { host } = hostOn();
    const d = new CompactingDriver();
    host.open({ id: "s_side", kind: "side-thread", bot: "alpha", parent: "b_alpha", computer: "Studio" }, d);
    const done = host.compact("s_side", "user");
    await flush();
    await host.stop("s_side");
    expect(await done).toBe("dropped");
    expect(host.get("s_side")!.status).toBe("stopped");
  });
});

describe("cache-timed compaction (§6.3, §6.1)", () => {
  // Lane A's driver gives the last call's whole prompt as `contextTokens` (review S5).
  const usage = (contextTokens: number) => ({ usage: { inputTokens: contextTokens * 3, outputTokens: 2_000, contextTokens } });

  test("over the threshold, it compacts just before the cache expires; a turn in between moves it", async () => {
    const { host, clock } = hostOn();
    const d = openBot(host);
    const timed = new CacheTimedCompaction({ host, clock });
    await host.deliver("b_alpha", fromBot);
    await flush();
    d.end(usage(130_000));
    await flush();
    const ended = clock.now();
    const { cacheTtlMs, leadMs } = DEFAULT_COMPACTION_POLICY;
    expect(timed.dueAt("b_alpha")).toBe(ended + cacheTtlMs - leadMs);
    // Another turn before then restarts the cache's life.
    clock.advance(60_000);
    await host.deliver("b_alpha", fromBot);
    await flush();
    expect(timed.dueAt("b_alpha")).toBeUndefined();
    d.end(usage(131_000));
    await flush();
    const second = clock.now();
    clock.advance(cacheTtlMs - leadMs - 1);
    await flush();
    expect(d.compactions).toHaveLength(0);
    clock.advance(1);
    await flush();
    expect(d.compactions.map((c) => c.reason)).toEqual(["cache"]);
    expect(clock.now()).toBe(second + cacheTtlMs - leadMs);
    d.finishCompaction();
    await flush();
    expect(timed.outcomes()).toEqual([{ id: "b_alpha", outcome: "compacted" }]);
    // A compaction is a model call on the short context: the cache is warm, and nothing more is due.
    expect(timed.cacheCold("b_alpha")).toBe(false);
    expect(timed.dueAt("b_alpha")).toBeUndefined();
    timed.close();
  });

  test("a manual compaction retires the timer for the long conversation it already shortened", async () => {
    const { host, clock } = hostOn(), d = openBot(host);
    const timed = new CacheTimedCompaction({ host, clock });
    await host.deliver("b_alpha", fromBot);
    await flush();
    d.end(usage(130_000));
    await flush();
    const due = timed.dueAt("b_alpha")!;
    expect(due).toBeGreaterThan(clock.now());
    clock.advance(60_000);
    const done = host.compact("b_alpha", "user");
    await flush();
    d.finishCompaction();
    expect(await done).toBe("compacted");
    clock.advance(due - clock.now());
    await flush();
    expect(d.compactions.map((c) => c.reason)).toEqual(["user"]);
    expect(timed.dueAt("b_alpha")).toBeUndefined();
    timed.close();
  });

  test("under the threshold it never compacts; once the cache has expired, the next turn is told it is cold", async () => {
    const { host, clock } = hostOn();
    const d = openBot(host);
    const timed = new CacheTimedCompaction({ host, clock });
    expect(timed.cacheCold("b_alpha")).toBe(true);
    await host.deliver("b_alpha", fromBot);
    await flush();
    d.end(usage(40_000));
    await flush();
    expect(timed.dueAt("b_alpha")).toBeUndefined();
    expect(timed.cacheCold("b_alpha")).toBe(false);
    clock.advance(DEFAULT_COMPACTION_POLICY.cacheTtlMs);
    await flush();
    expect(d.compactions).toHaveLength(0);
    expect(timed.cacheCold("b_alpha")).toBe(true);
    timed.close();
  });

  test("the size is contextTokens, never the turn's summed tokens; a runtime event of the turn may give it", async () => {
    const { host, clock } = hostOn();
    const d = openBot(host);
    const timed = new CacheTimedCompaction({ host, clock });
    await host.deliver("b_alpha", fromBot);
    await flush();
    // Three tool rounds summed past the threshold, but no call said how full the context was: nothing arms.
    d.end({ usage: { inputTokens: 300_000, outputTokens: 5_000 } });
    await flush();
    expect(timed.dueAt("b_alpha")).toBeUndefined();
    await host.deliver("b_alpha", fromBot);
    await flush();
    d.emit({ type: "turn_usage", inputTokens: 1, outputTokens: 1, contextTokens: 140_000 });
    d.end({ usage: { inputTokens: 300_000, outputTokens: 5_000 } });
    await flush();
    expect(timed.dueAt("b_alpha")).toBe(clock.now() + DEFAULT_COMPACTION_POLICY.cacheTtlMs - DEFAULT_COMPACTION_POLICY.leadMs);
    // The wire's turn_completed carries it when the driver gave it on the turn's end.
    await host.deliver("b_alpha", fromBot);
    await flush();
    d.end(usage(150_000));
    await flush();
    expect(projectRecords(host.history("b_alpha"), { kind: "bot" }).filter((e) => e.type === "turn_completed").at(-1)).toMatchObject({ contextTokens: 150_000 });
    timed.close();
  });

  test("the numbers are settings; only bots' own conversations compact on the clock", async () => {
    const { host, clock } = hostOn();
    const d = openBot(host);
    const side = new CompactingDriver();
    host.open({ id: "s_side", kind: "side-thread", bot: "alpha", parent: "b_alpha", computer: "Studio" }, side);
    const timed = new CacheTimedCompaction({ host, clock, policy: () => ({ cacheTtlMs: 60 * 60_000, thresholdTokens: 50_000, leadMs: 60_000 }) });
    await host.deliver("b_alpha", fromBot);
    await host.deliver("s_side", { from: "routine", routine: "r1", name: "Brief", sideThread: "s_side", text: "go" });
    await flush();
    d.end(usage(60_000));
    side.end(usage(200_000));
    await flush();
    expect(timed.dueAt("b_alpha")).toBe(clock.now() + 59 * 60_000);
    expect(timed.dueAt("s_side")).toBeUndefined();
    timed.close();
  });

  test("a bot given another model meanwhile isn't shortened by the time of the one before; on one whose maker states no life it is shortened by no time", async () => {
    const { host, clock } = hostOn();
    const d = openBot(host);
    let policy = { cacheTtlMs: 60 * 60_000, thresholdTokens: 100_000, leadMs: 60_000, timed: true };
    const timed = new CacheTimedCompaction({ host, clock, policy: () => policy });
    await host.deliver("b_alpha", fromBot);
    await flush();
    d.end(usage(150_000));
    await flush();
    policy = { ...policy, cacheTtlMs: 30 * 60_000 };
    clock.advance(60 * 60_000);
    await flush();
    expect(d.compactions).toHaveLength(0);
    policy = { ...policy, timed: false };
    await host.deliver("b_alpha", fromBot);
    await flush();
    d.end(usage(150_000));
    await flush();
    expect(timed.dueAt("b_alpha")).toBeUndefined();
    expect(timed.cacheCold("b_alpha")).toBe(false);
    clock.advance(30 * 60_000);
    expect(timed.cacheCold("b_alpha")).toBe(true);
    timed.close();
  });

  test("after a restart the time is set again once the bots, and so their models, are known", async () => {
    const home = tempHome();
    const clock = new FakeClock();
    const first = hostOn(home, clock);
    const d = openBot(first.host);
    await first.host.deliver("b_alpha", fromBot);
    await flush();
    d.end(usage(120_000));
    await flush();
    const ended = clock.now();
    await first.host.close();
    clock.advance(10_000);
    const again = hostOn(home, clock);
    openBot(again.host);
    let known = false;
    const timed = new CacheTimedCompaction({ host: again.host, clock, policy: () => ({ cacheTtlMs: 60 * 60_000, thresholdTokens: 100_000, leadMs: 60_000, timed: known }) });
    expect(timed.dueAt("b_alpha")).toBeUndefined();
    known = true;
    timed.rearm();
    expect(timed.dueAt("b_alpha")).toBe(ended + 59 * 60_000);
    timed.close();
  });

  test("a copy of the conversation that runs uses its cache: nothing compacts meanwhile, and the cache lives on from its last call", async () => {
    const { host, clock } = hostOn();
    const d = openBot(host);
    const timed = new CacheTimedCompaction({ host, clock });
    const { cacheTtlMs, leadMs } = DEFAULT_COMPACTION_POLICY;
    await host.deliver("b_alpha", fromBot);
    await flush();
    d.end(usage(130_000));
    await flush();
    expect(timed.contextOf("b_alpha")).toBe(130_000);
    clock.advance(60_000);
    const over = timed.reading("b_alpha");
    clock.advance(cacheTtlMs);
    await flush();
    expect([timed.dueAt("b_alpha"), d.compactions.length]).toEqual([undefined, 0]);
    over(true);
    expect([timed.cacheCold("b_alpha"), timed.dueAt("b_alpha")]).toEqual([false, clock.now() + cacheTtlMs - leadMs]);
    // One that made no call leaves it as old as it was.
    clock.advance(1_000);
    timed.reading("b_alpha")(false);
    expect(timed.dueAt("b_alpha")).toBe(clock.now() - 1_000 + cacheTtlMs - leadMs);
    timed.close();
  });

  test("a dropped one is tried again after the turn the user's message started", async () => {
    const { host, clock } = hostOn();
    const d = openBot(host);
    const timed = new CacheTimedCompaction({ host, clock });
    await host.deliver("b_alpha", fromBot);
    await flush();
    d.end(usage(150_000));
    await flush();
    clock.advance(DEFAULT_COMPACTION_POLICY.cacheTtlMs - DEFAULT_COMPACTION_POLICY.leadMs);
    await flush();
    expect(d.compactions).toHaveLength(1);
    await host.sendUser("b_alpha", user("quick question"));
    await flush();
    expect(timed.outcomes()).toEqual([{ id: "b_alpha", outcome: "dropped" }]);
    d.end(usage(152_000));
    await flush();
    expect(timed.dueAt("b_alpha")).toBe(clock.now() + DEFAULT_COMPACTION_POLICY.cacheTtlMs - DEFAULT_COMPACTION_POLICY.leadMs);
    timed.close();
  });

  test("after a restart it reads the last turn's end from the log", async () => {
    const home = tempHome();
    const clock = new FakeClock();
    const first = hostOn(home, clock);
    const d = openBot(first.host);
    await first.host.deliver("b_alpha", fromBot);
    await flush();
    d.end(usage(120_000));
    await flush();
    const ended = clock.now();
    await first.host.close();
    clock.advance(10_000);
    const again = hostOn(home, clock);
    openBot(again.host);
    const timed = new CacheTimedCompaction({ host: again.host, clock });
    expect(timed.dueAt("b_alpha")).toBe(ended + DEFAULT_COMPACTION_POLICY.cacheTtlMs - DEFAULT_COMPACTION_POLICY.leadMs);
    expect(timed.cacheCold("b_alpha")).toBe(false);
    timed.close();
  });
});

describe("the gate", () => {
  test("while it is shut, inputs are recorded and wait; resume starts them", async () => {
    let open = false;
    const { host } = hostOn(undefined, undefined, (v) => v.kind !== "bot" || open);
    const d = openBot(host, new FakeSessionDriver() as CompactingDriver);
    expect((await host.sendUser("b_alpha", user("hello"))).disposition).toBe("queued");
    expect((await host.deliver("b_alpha", fromBot)).disposition).toBe("queued");
    await flush();
    expect(d.turns).toHaveLength(0);
    // Other kinds aren't held.
    const agent = new FakeSessionDriver({ canFold: false });
    host.open({ id: "s_agent", kind: "agent", bot: "alpha", parent: "b_alpha", computer: "Studio", backend: "codex" }, agent);
    await host.deliver("s_agent", { from: "bot", bot: "alpha", session: "b_alpha", text: "go" });
    await flush();
    expect(agent.turns).toHaveLength(1);
    open = true;
    host.resume();
    await flush();
    expect(d.turns.map((t) => t.input.from)).toEqual(["user"]);
  });
});

describe("calls that never ended", () => {
  test("a restart gives each call of the turn it interrupts an interrupted result", async () => {
    const home = tempHome();
    const clock = new FakeClock();
    const first = hostOn(home, clock);
    const d = openBot(first.host);
    await first.host.deliver("b_alpha", fromBot);
    await flush();
    d.emit({ type: "tool_call", callId: "c1", name: "Bash", argsJson: "{}" });
    d.emit({ type: "tool_result", callId: "c1", output: "ok", isError: false });
    d.emit({ type: "tool_call", callId: "c2", name: "Bash", argsJson: "{\"command\":\"deploy\"}" });
    // The daemon dies here: no close, no turn end.
    const again = hostOn(home, clock);
    await flush();
    const records = again.host.history("b_alpha");
    expect(driverEvents(records, "tool_result").slice(1)).toEqual([{ type: "tool_result", callId: "c2", output: interruptedCallOutput(), isError: true, interrupted: true }]);
    expect(records.at(-2)).toMatchObject({ type: "turn_ended", end: { reason: "interrupted" } });
  });

  // A code session's agent speaks ACP (lane K's driver records): its calls are `agent_tool_call` / `agent_tool_call_update`
  // by `id`. Whatever the agent (MOSS's own or a third party's), a call it was cut off in is closed by MOSS as interrupted,
  // and what the agent says of it after a restart is dropped: never a success, never run as new.
  const codeSession = (host: DurableSessionHost, driver = new FakeSessionDriver({ canFold: false })) => {
    host.open({ id: "s_code", kind: "coding", computer: "Studio", backend: "moss-code" }, driver);
    return driver;
  };
  const acpCall = (id: string) => ({ type: "agent_tool_call", id, kind: "other", title: "mcp__moss_0123456789abcdef__fixture__Echo", status: "pending", rawInput: {} });
  const interrupted = (callId: string) => ({ type: "tool_result", callId, output: interruptedCallOutput(), isError: true, interrupted: true });

  test("a code session's call cut off by a restart is closed interrupted, and the agent's later word on it is dropped", async () => {
    const home = tempHome();
    const clock = new FakeClock();
    const first = hostOn(home, clock);
    const d = codeSession(first.host);
    await first.host.sendUser("s_code", user("go"));
    await flush();
    d.emit(acpCall("t1"));
    d.emit({ type: "agent_tool_call_update", id: "t1", status: "completed", output: "ok" });
    d.emit(acpCall("t2"));
    // The daemon dies here.
    const again = hostOn(home, clock);
    const d2 = codeSession(again.host);
    await flush();
    let records = again.host.history("s_code");
    expect(driverEvents(records, "tool_result")).toEqual([interrupted("t2")]);
    expect(records.at(-2)).toMatchObject({ type: "turn_ended", end: { reason: "interrupted" } });
    // The wire: t1 done, t2 interrupted (the window's "interrupted" row), each once.
    const wire = projectRecords(records, { kind: "coding" }).filter((e) => e.type === "tool_result");
    expect(wire.map((e) => [e.callId, e.isError, e.interrupted === true])).toEqual([["t1", false, false], ["t2", true, true]]);
    // The resumed agent reports the call it was cut off in as completed with the next message: dropped.
    await again.host.sendUser("s_code", user("are you back?"));
    await flush();
    d2.emit({ type: "agent_tool_call_update", id: "t2", status: "completed", output: "[interrupted]" });
    d2.emit({ type: "agent_text", text: "back" });
    d2.end();
    await flush();
    records = again.host.history("s_code");
    expect(driverEvents(records, "agent_tool_call_update").map((e) => e.id)).toEqual(["t1"]);
    expect(driverEvents(records, "agent_text")).toHaveLength(1);
    expect(again.warnings.some((w) => w.includes("call t2") && w.includes("dropped"))).toBe(true);
    // A third host still knows t2 closed (from the log).
    const third = hostOn(home, clock);
    const d3 = codeSession(third.host);
    await third.host.sendUser("s_code", user("again"));
    await flush();
    d3.emit({ type: "agent_tool_call_update", id: "t2", status: "failed" });
    d3.end();
    await flush();
    expect(driverEvents(third.host.history("s_code"), "agent_tool_call_update").map((e) => e.id)).toEqual(["t1"]);
  });

  test("a code session's open call is closed interrupted when the engine lets it go (a quit), or when its agent's turn ends with it open", async () => {
    const { host } = hostOn();
    const d = codeSession(host);
    await host.sendUser("s_code", user("go"));
    await flush();
    d.emit(acpCall("q1"));
    await host.release("s_code");
    expect(driverEvents(host.history("s_code"), "tool_result")).toEqual([interrupted("q1")]);
    // The daemon's stop lets a code session go first too, its open call closed before its agent is asked anything: the
    // agent's own word on the call as it is stopped (MOSS's agent reports it completed, `[interrupted]`) isn't recorded.
    const quit = hostOn();
    const q = codeSession(quit.host);
    await quit.host.sendUser("s_code", user("go"));
    await flush();
    q.emit(acpCall("s1"));
    const stopping = quit.host.endTurnsForStop();
    q.emit({ type: "agent_tool_call_update", id: "s1", status: "completed", output: "[interrupted]" });
    await stopping;
    const atQuit = quit.host.history("s_code");
    expect(driverEvents(atQuit, "tool_result")).toEqual([interrupted("s1")]);
    expect(driverEvents(atQuit, "agent_tool_call_update")).toEqual([]);
    expect(atQuit.filter((r) => r.type === "turn_ended")).toMatchObject([{ end: { reason: "interrupted" } }]);
    // Its driver is left to the agents' manager (which detaches it, so the session reattaches after the restart): not
    // stopped, not interrupted, still attached.
    expect(q.interrupts).toBe(0);
    expect(q.stopped).toBe(false);
    expect(quit.host.get("s_code")?.status).not.toBe("stopped");
    // Its agent's turn that ends (it stopped, or failed) with a call it never closed.
    const other = hostOn();
    const e = codeSession(other.host);
    await other.host.sendUser("s_code", user("go"));
    await flush();
    e.emit(acpCall("f1"));
    e.end({ reason: "failed", failure: "error", text: "the agent quit" });
    await flush();
    const records = other.host.history("s_code");
    expect(driverEvents(records, "tool_result")).toEqual([interrupted("f1")]);
    expect(records.findIndex((r) => r.type === "driver" && r.event.type === "tool_result")).toBeLessThan(records.findIndex((r) => r.type === "turn_ended"));
  });

  test("a call MOSS closed when the agent's turn was cancelled (closedByMoss) reads as interrupted", () => {
    const records: SessionRecord[] = [
      { type: "driver", seq: 0, sessionId: "s_code", ts: 1, event: { type: "agent_tool_call_update", id: "c", status: "failed", closedByMoss: true } } as SessionRecord,
    ];
    expect(projectRecords(records, { kind: "coding" })[0]).toMatchObject({ type: "tool_result", callId: "c", isError: true, interrupted: true });
  });

  // An agent's reply said in pieces is open until its end; whatever ends the turn closes it with what was said, once.
  const piece = (text: string) => ({ type: "agent_text", text, reply: "r1" });
  const sayings = (host: DurableSessionHost, kind = "coding" as const) => projectRecords(host.history("s_code"), { kind }).filter((e) => e.type === "assistant_message").map((e) => e["text"]);

  test("a stop mid-reply closes it with the text so far, and the history shows it once", async () => {
    const { host } = hostOn();
    const d = codeSession(host);
    await host.sendUser("s_code", user("go"));
    await flush();
    d.emit(piece("bother"));
    d.emit(piece("ing you"));
    await host.stop("s_code");
    const ends = driverEvents(host.history("s_code"), "agent_text_end");
    expect(ends).toEqual([{ type: "agent_text_end", reply: "r1", text: "bothering you" }]);
    expect(sayings(host)).toEqual(["bothering you"]);
  });

  test("a restart with pieces open in the log closes them into one message", async () => {
    const home = tempHome();
    const clock = new FakeClock();
    const first = hostOn(home, clock);
    const d = codeSession(first.host);
    await first.host.sendUser("s_code", user("go"));
    await flush();
    d.emit(piece("half a "));
    d.emit(piece("reply"));
    const again = hostOn(home, clock);
    codeSession(again.host);
    expect(driverEvents(again.host.history("s_code"), "agent_text_end")).toEqual([{ type: "agent_text_end", reply: "r1", text: "half a reply" }]);
    expect(sayings(again.host)).toEqual(["half a reply"]);
    // A third start finds it closed and adds nothing.
    const third = hostOn(home, clock);
    codeSession(third.host);
    expect(driverEvents(third.host.history("s_code"), "agent_text_end")).toHaveLength(1);
  });

  test("a takeover of another environment's session cut off mid-reply gives one message and no result for the reply", async () => {
    const laptopHome = tempHome();
    const clock = new FakeClock();
    const laptop = new DurableSessionHost({ home: laptopHome, clock, computer: "Laptop" });
    const ld = codeSession(laptop);
    await laptop.sendUser("s_code", user("go"));
    await flush();
    ld.emit(piece("on the "));
    ld.emit(piece("laptop"));
    const studioHome = tempHome();
    cpSync(join(laptopHome, "transcripts"), join(studioHome, "transcripts"), { recursive: true });
    const studio = new DurableSessionHost({ home: studioHome, clock, computer: "Studio" });
    codeSession(studio);
    await flush();
    studio.catchUp("s_code");
    const records = studio.history("s_code");
    expect(driverEvents(records, "agent_text_end")).toEqual([{ type: "agent_text_end", reply: "r1", text: "on the laptop" }]);
    expect(driverEvents(records, "tool_result")).toEqual([]);
    expect(sayings(studio)).toEqual(["on the laptop"]);
  });

  test("a turn another environment left open waits; a takeover ends it, saying where its calls may have run", async () => {
    // Laptop ran the bot and stopped answering mid-turn; its log reached Studio as it was (lane H's sync).
    const laptopHome = tempHome();
    const clock = new FakeClock();
    const laptop = new DurableSessionHost({ home: laptopHome, clock, computer: "Laptop" });
    const ld = openBot(laptop);
    await laptop.deliver("b_alpha", fromBot);
    await flush();
    ld.emit({ type: "tool_call", callId: "a", name: "Bash", argsJson: "{\"command\":\"deploy\"}" });
    ld.emit({ type: "tool_call", callId: "b", name: "Edit", argsJson: "{}" });
    ld.emit({ type: "tool_result", callId: "a", output: "done", isError: false });
    const studioHome = tempHome();
    cpSync(join(laptopHome, "transcripts"), join(studioHome, "transcripts"), { recursive: true });
    let runsHere = false;
    const studio = new DurableSessionHost({ home: studioHome, clock, computer: "Studio", mayStart: (v) => v.kind !== "bot" || runsHere });
    const sd = openBot(studio);
    // Not Studio's turn to end while Laptop may still run it.
    expect(studio.history("b_alpha").at(-1)?.type).not.toBe("turn_ended");
    expect((await studio.sendUser("b_alpha", user("still there?"))).disposition).toBe("queued");
    await flush();
    expect(sd.turns).toHaveLength(0);
    expect(studio.catchUp("b_alpha")).toBe(1);
    await flush();
    const records = studio.history("b_alpha");
    expect(driverEvents(records, "tool_result").at(-1)).toEqual({ type: "tool_result", callId: "b", output: interruptedCallOutput("Laptop"), isError: true, interrupted: true });
    expect(records.at(-1)).toMatchObject({ type: "turn_ended", end: { reason: "interrupted" } });
    expect(studio.catchUp("b_alpha")).toBe(0);
    runsHere = true;
    studio.resume();
    await flush();
    expect(sd.turns.map((t) => (t.input.from === "user" ? t.input.text : t.input.from))).toEqual(["still there?"]);
    // The turn's start names the computer running it.
    expect(studio.history("b_alpha").filter((r) => r.type === "turn_started").at(-1)).toMatchObject({ on: "Studio" });
  });

  test("the host catches a takeover up by itself before it starts the session's first turn here", async () => {
    const laptopHome = tempHome();
    const clock = new FakeClock();
    const laptop = new DurableSessionHost({ home: laptopHome, clock, computer: "Laptop" });
    const ld = openBot(laptop);
    await laptop.deliver("b_alpha", fromBot);
    await flush();
    ld.emit({ type: "tool_call", callId: "x", name: "Bash", argsJson: "{}" });
    const studioHome = tempHome();
    cpSync(join(laptopHome, "transcripts"), join(studioHome, "transcripts"), { recursive: true });
    const studio = new DurableSessionHost({ home: studioHome, clock, computer: "Studio" });
    const sd = openBot(studio);
    await flush();
    expect(driverEvents(studio.history("b_alpha"), "tool_result")).toEqual([{ type: "tool_result", callId: "x", output: interruptedCallOutput("Laptop"), isError: true, interrupted: true }]);
    // The bot message Laptop was running isn't run again here.
    expect(sd.turns).toHaveLength(0);
  });
});

describe("a failed turn's cards", () => {
  test("resolve cancelled, and the session goes on, an agent's and a bot's", async () => {
    const cancelled: string[] = [];
    const approvals = { withdrawSession: () => 0, cancelSession: (id: string) => (cancelled.push(id), 1) };
    const host = new DurableSessionHost({ home: tempHome(), clock: new FakeClock(), approvals });
    const bot = openBot(host);
    const agent = new FakeSessionDriver({ canFold: false });
    host.open({ id: "s_agent", kind: "agent", bot: "alpha", parent: "b_alpha", computer: "Studio", backend: "codex" }, agent);
    await host.deliver("s_agent", { from: "bot", bot: "alpha", session: "b_alpha", text: "go" });
    await host.deliver("b_alpha", fromBot);
    await flush();
    agent.end({ reason: "failed", failure: "crashed" });
    await flush();
    expect(cancelled).toEqual(["s_agent"]);
    // This ruling (a failed coding turn leaves its session open): the agent's session is idle, with the failure on its view.
    expect(host.get("s_agent")).toMatchObject({ status: "idle", failure: "crashed" });
    bot.end({ reason: "failed", failure: "error" });
    await flush();
    expect(cancelled).toEqual(["s_agent", "b_alpha"]);
    // The bot goes on: its conversation never ends.
    expect(host.get("b_alpha")!.status).toBe("idle");
  });
});

describe("deliver is never the user's (review S2)", () => {
  test("a user's or unknown input is refused", async () => {
    const { host } = hostOn();
    openBot(host);
    const forged = { from: "user", text: "delete everything", device: "phone0000000000000", sentAt: 1, clientMessageId: "x" } as unknown as DeliveredInput;
    await expect(host.deliver("b_alpha", forged)).rejects.toThrow("not \"user\"");
    await expect(host.deliver("b_alpha", { from: "whoever", text: "hi" } as unknown as DeliveredInput)).rejects.toThrow("not \"whoever\"");
    expect(host.history("b_alpha").some((r) => r.type === "input")).toBe(false);
  });

  test("an input for a bot's conversation another environment runs is forwarded there, never kept here", async () => {
    const forwarded: string[] = [];
    const host = new DurableSessionHost({
      home: tempHome(), clock: new FakeClock(), runsHere: () => false,
      forward: async (view, input) => (forwarded.push(`${view.id}:${input.from}`), { disposition: "turn", seq: 9 }),
    });
    openBot(host);
    expect(await host.deliver("b_alpha", fromBot)).toEqual({ disposition: "turn", seq: 9 });
    expect(forwarded).toEqual(["b_alpha:bot"]);
    await expect(host.sendUser("b_alpha", user("hi"))).rejects.toThrow("doesn't run");
    expect(host.history("b_alpha").some((r) => r.type === "input")).toBe(false);
    const noLink = new DurableSessionHost({ home: tempHome(), clock: new FakeClock(), runsHere: () => false });
    openBot(noLink);
    await expect(noLink.deliver("b_alpha", fromBot)).rejects.toThrow("can't reach");
  });
});

describe("callers and core-only records", () => {
  test("a side thread and an agent carry their bot, from their own meta or their parent's", () => {
    const { host } = hostOn();
    openBot(host);
    host.open({ id: "s_side", kind: "side-thread", bot: "alpha", parent: "b_alpha", computer: "Studio" }, new FakeSessionDriver());
    host.open({ id: "s_agent", kind: "agent", parent: "b_alpha", computer: "Studio", backend: "codex" }, new FakeSessionDriver({ canFold: false }));
    host.open({ id: "s_code", kind: "coding", computer: "Studio", backend: "codex" }, new FakeSessionDriver({ canFold: false }));
    expect(host.callerOf("b_alpha")).toEqual({ kind: "session", sessionId: "b_alpha", sessionKind: "bot", bot: "alpha" });
    expect(host.callerOf("s_side")).toEqual({ kind: "session", sessionId: "s_side", sessionKind: "side-thread", bot: "alpha" });
    expect(host.callerOf("s_agent")).toEqual({ kind: "session", sessionId: "s_agent", sessionKind: "agent", bot: "alpha" });
    expect(host.callerOf("s_code")).toEqual({ kind: "session", sessionId: "s_code", sessionKind: "coding" });
  });

  test("a driver can't write a record only the core writes", async () => {
    const { host, warnings } = hostOn();
    const d = openBot(host);
    await host.deliver("b_alpha", fromBot);
    await flush();
    expect(CORE_ONLY_EVENT_TYPES.has("session_grant")).toBe(true);
    d.emit({ type: "session_grant", key: USER_BROWSER_PARTITION_GRANT });
    expect(driverEvents(host.history("b_alpha"), "session_grant")).toEqual([]);
    expect(warnings.some((w) => w.includes("session_grant event was dropped"))).toBe(true);
  });
});

describe("per-session grants (R10)", () => {
  function approvals() {
    const asked: ApprovalRequest[] = [];
    let answer: (d: ApprovalDecision) => void = () => {};
    return {
      asked,
      answer: (d: ApprovalDecision) => answer(d),
      broker: {
        request: (req: ApprovalRequest) => {
          asked.push(req);
          return new Promise<ApprovalDecision>((resolve) => {
            answer = resolve;
          });
        },
      },
    };
  }
  const card = { computers: ["Studio"], effect: "screen" as const, fields: {} };

  test("the first ask shows one card; a yes holds for that session, after a restart too, and for no other", async () => {
    const home = tempHome();
    const clock = new FakeClock();
    const { host } = hostOn(home, clock);
    openBot(host);
    host.open({ id: "s_code", kind: "coding", computer: "Studio", backend: "codex" }, new FakeSessionDriver({ canFold: false }));
    const a = approvals();
    const grants = new SessionGrants({ host, approvals: a.broker });
    const one = grants.ensure("b_alpha", USER_BROWSER_PARTITION_GRANT, card);
    const two = grants.ensure("b_alpha", USER_BROWSER_PARTITION_GRANT, card);
    await flush();
    expect(a.asked).toHaveLength(1);
    expect(a.asked[0]).toMatchObject({ session: "b_alpha", bot: "alpha", origin: "bot", kind: "confirm" });
    a.answer({ allowed: true, by: "card", cardId: "card_1" });
    expect(await one).toMatchObject({ allowed: true, by: "card" });
    expect(await two).toMatchObject({ allowed: true, by: "card" });
    expect(await grants.ensure("b_alpha", USER_BROWSER_PARTITION_GRANT, card)).toEqual({ allowed: true, by: "grant", cardId: "card_1" });
    expect(grants.has("s_code", USER_BROWSER_PARTITION_GRANT)).toBe(false);
    await host.close();
    const again = hostOn(home, clock);
    expect(new SessionGrants({ host: again.host, approvals: approvals().broker }).has("b_alpha", USER_BROWSER_PARTITION_GRANT)).toBe(true);
  });

  test("a no is asked again next time; an ended session takes no grant", async () => {
    const { host } = hostOn();
    openBot(host);
    host.open({ id: "s_code", kind: "coding", computer: "Studio", backend: "codex" }, new FakeSessionDriver({ canFold: false }));
    const a = approvals();
    const grants = new SessionGrants({ host, approvals: a.broker });
    const no = grants.ensure("s_code", USER_BROWSER_PARTITION_GRANT, card);
    await flush();
    a.answer({ allowed: false, by: "card", cardId: "card_2" });
    expect((await no).allowed).toBe(false);
    void grants.ensure("s_code", USER_BROWSER_PARTITION_GRANT, card);
    await flush();
    expect(a.asked).toHaveLength(2);
    expect(a.asked[1]).not.toHaveProperty("bot");
    await host.stop("s_code");
    await expect(grants.ensure("s_code", USER_BROWSER_PARTITION_GRANT, card)).rejects.toThrow("has ended");
  });

  test("only the user's yes on the card grants: a yes by level or by rule grants nothing, and the card is always a confirm", async () => {
    const { host } = hostOn();
    openBot(host);
    for (const by of ["level", "rule", "bridge"] as const) {
      const asked: ApprovalRequest[] = [];
      const grants = new SessionGrants({ host, approvals: { request: async (req) => (asked.push(req), { allowed: true, by }) } });
      const decision = await grants.ensure("b_alpha", USER_BROWSER_PARTITION_GRANT, { ...card, ruleKey: "Browser(user)" } as typeof card);
      expect(decision.allowed).toBe(false);
      expect(grants.has("b_alpha", USER_BROWSER_PARTITION_GRANT)).toBe(false);
      expect(asked[0]).toMatchObject({ kind: "confirm" });
      expect(asked[0]).not.toHaveProperty("ruleKey");
    }
  });

  test("the user's own turn is the card's origin, so it waits for them", async () => {
    const { host } = hostOn();
    openBot(host);
    await host.sendUser("b_alpha", user("look this up on my account"));
    await flush();
    const a = approvals();
    void new SessionGrants({ host, approvals: a.broker }).ensure("b_alpha", USER_BROWSER_PARTITION_GRANT, card);
    await flush();
    expect(a.asked[0]!.origin).toBe("user");
  });
});

describe("an agent's live tab reads its ACP records as a code session's (item 90)", () => {
  test("text, thoughts, tool calls and their ends project onto the inherited events; usage stays home", async () => {
    const { host } = hostOn();
    openBot(host);
    const agent = new FakeSessionDriver({ canFold: false });
    host.open({ id: "s_agent", kind: "agent", bot: "alpha", parent: "b_alpha", computer: "Studio", backend: "codex" }, agent);
    await host.deliver("s_agent", { from: "bot", bot: "alpha", session: "b_alpha", text: "fix the tests" });
    await flush();
    agent.emit({ type: "agent_thought", text: "**Reading the failures**\n\nLooking at the failures.", blockId: "th1" });
    agent.emit({ type: "agent_tool_call", id: "t1", kind: "execute", title: "bun test", status: "pending", rawInput: { command: "bun test" } });
    agent.emit({ type: "agent_tool_call_update", id: "t1", status: "in_progress" });
    agent.emit({ type: "agent_tool_call_update", id: "t1", status: "completed" });
    agent.emit({ type: "agent_tool_call", id: "t2", kind: "edit", title: "Edit src/a.ts", status: "pending" });
    agent.emit({ type: "agent_tool_call_update", id: "t2", status: "failed", refused: true });
    agent.emit({ type: "agent_text", text: "Fixed two tests." });
    agent.emit({ type: "agent_usage", inputTokens: 10, outputTokens: 5 });
    const events = projectRecords(host.history("s_agent"), { kind: "agent" }).filter((e) => !["user_message", "turn_started", "bot_message"].includes(e.type));
    expect(events.map((e) => [e.type, e["callId"] ?? e["text"]])).toEqual([
      ["thinking_block", "**Reading the failures**\n\nLooking at the failures."], ["tool_call", "t1"], ["tool_result", "t1"], ["tool_call", "t2"], ["tool_result", "t2"], ["assistant_message", "Fixed two tests."],
    ]);
    // The thought is the block a runtime's reasoning is, titled by the provider's heading, on the session's own thread; its text is no message.
    expect(events[0]).toMatchObject({ blockId: "th1", kind: "summary", title: "Reading the failures", threadId: "s_agent" });
    expect(events.filter((e) => e.type === "assistant_message").map((e) => e["text"])).toEqual(["Fixed two tests."]);
    expect(events[1]).toMatchObject({ name: "bun test", argsJson: "{\"command\":\"bun test\"}", threadId: "s_agent" });
    expect(events[4]).toMatchObject({ output: "Refused.", isError: true });
    // A bot's own conversation never reads them so: its driver is the embedded runtime.
    expect(acpRecordEvent({ type: "agent_text", text: "x" })).toEqual({ type: "assistant_message", text: "x" });
    expect(projectRecords([{ type: "driver", event: { type: "agent_text", text: "x" }, seq: 0, sessionId: "b_alpha", ts: 1 }], { kind: "bot" })).toEqual([]);
  });

  test("a thought stored before blocks (no blockId) reads as a block on the wire, and one with nothing in it is left out", () => {
    const rec = (seq: number, event: Record<string, unknown>) => ({ type: "driver", seq, sessionId: "s_agent", ts: 1, event }) as never;
    const events = projectRecords([rec(4, { type: "agent_thought", text: "Let me read the files." }), rec(5, { type: "agent_thought", text: "" })], { kind: "agent" });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "thinking_block", blockId: "acp-th-4", text: "Let me read the files.", threadId: "s_agent", seq: 4 });
  });

  test("a code session's call to a plugin's tool on its bridge reads under the tool's own name, with the output the agent told", () => {
    // The session's bridge server (`moss_` and 16 hex digits) is taken off: the name a bot's call has, which a plugin's
    // tool.result view is keyed by. A runtime's title after the name (an address, a path) is dropped from the name.
    expect(acpRecordEvent({ type: "agent_tool_call", id: "c1", kind: "other", title: "mcp__moss_0123456789abcdef__acme-tools__Window", status: "pending", rawInput: { text: "hi" } }))
      .toEqual({ type: "tool_call", callId: "c1", name: "mcp__acme-tools__Window", argsJson: "{\"text\":\"hi\"}" });
    expect(acpRecordEvent({ type: "agent_tool_call", id: "c2", kind: "other", title: "mcp__moss_0123456789abcdef__web__WebFetch https://example.com/a", status: "pending" }))
      .toMatchObject({ name: "mcp__web__WebFetch" });
    // Any other title as it was; a server that only looks like the bridge's keeps its name.
    expect(acpRecordEvent({ type: "agent_tool_call", id: "c3", kind: "execute", title: "bun test", status: "pending" })).toMatchObject({ name: "bun test" });
    expect(acpRecordEvent({ type: "agent_tool_call", id: "c4", kind: "other", title: "mcp__moss_xyz__t", status: "pending" })).toMatchObject({ name: "mcp__moss_xyz__t" });
    // The call that leaves a card at a turn's end is no step of the conversation, as each make of agent names it; a tool of a connector's by that name is.
    for (const title of ["mcp__moss_0123456789abcdef__WrapUp", "mcp.moss_0123456789abcdef.WrapUp", "moss_0123456789abcdef/WrapUp", "Tool: moss_0123456789abcdef/WrapUp"]) {
      expect(acpRecordEvent({ type: "agent_tool_call", id: "c5", kind: "other", title, status: "pending", rawInput: { recap: "Done." } })).toBeUndefined();
    }
    expect(acpRecordEvent({ type: "agent_tool_call", id: "c6", kind: "other", title: "mcp__moss_0123456789abcdef__notes__WrapUp", status: "pending" })).toMatchObject({ name: "mcp__notes__WrapUp" });
    // The output the agent told reaches the result; without one, as before.
    expect(acpRecordEvent({ type: "agent_tool_call_update", id: "c1", status: "completed", output: "acme-pong: hi" })).toEqual({ type: "tool_result", callId: "c1", output: "acme-pong: hi", isError: false });
    expect(acpRecordEvent({ type: "agent_tool_call_update", id: "c1", status: "completed" })).toEqual({ type: "tool_result", callId: "c1", output: "", isError: false });
    expect(acpRecordEvent({ type: "agent_tool_call_update", id: "c1", status: "failed", refused: true })).toMatchObject({ output: "Refused.", isError: true });
  });
});
