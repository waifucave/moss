import { afterEach, expect, spyOn, test } from "bun:test";
import { SessionLogFile } from "../event-log";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { DurableSessionHost, INTERRUPT_GRACE_MS } from "../durable-host";

const homes: string[] = [];
const home = () => {
  const dir = mkdtempSync(join(tmpdir(), "moss-session-recovery-"));
  homes.push(dir);
  return dir;
};
afterEach(async () => {
  await flush();
  for (const dir of homes.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const code = { id: "c_work", kind: "coding" as const, computer: "Studio" };
const user = (text: string) => ({ text, clientMessageId: `m-${text}`, sentAt: 1, device: "desk" });

for (const first of ["person", "delivery"] as const) {
  test(`retry from a ${first} after Stop and restart answers the original send without resuming`, async () => {
    const options = { home: home(), clock: new FakeClock(), computer: code.computer };
    const host = new DurableSessionHost(options);
    const driver = new FakeSessionDriver({ canFold: false });
    host.open(code, driver);
    const delivery = { from: "session" as const, session: "c_lead", text: "check it", deliveryId: "check-once" };
    const sent = await host.sendUser(code.id, user("go"));
    const queued = await host.deliver(code.id, delivery);
    driver.end();
    await flush();
    driver.end();
    await flush();
    await host.stop(code.id);
    const count = host.length(code.id);
    await host.close();

    const next = new DurableSessionHost(options);
    const resumed = new FakeSessionDriver();
    let starts = 0;
    next.setResumer(async ({ id }) => { starts++; next.reopenStopped(id, resumed); return true; });
    if (first === "person") expect(await next.sendUser(code.id, user("go"))).toEqual(sent);
    else expect(await next.deliver(code.id, delivery)).toEqual(queued);
    expect(starts).toBe(0);
    expect(next.length(code.id)).toBe(count);
    expect(next.get(code.id)?.status).toBe("stopped");
    await next.sendUser(code.id, user("new"));
    expect(await next.deliver(code.id, delivery)).toEqual(queued);
    expect(await next.sendUser(code.id, user("go"))).toEqual(sent);
    expect(starts).toBe(1);
    expect(resumed.turns.map((t) => t.input)).toMatchObject([{ text: "new" }]);
    expect(next.waiting(code.id)).toBe(0);
    await next.close();
  });
}

test("a restart of a copy leaves the running turn and question for the next page from its keeper", async () => {
  const clock = new FakeClock();
  const options = { home: home(), clock, computer: "Laptop" };
  const host = new DurableSessionHost({ home: home(), clock, computer: code.computer });
  const driver = new FakeSessionDriver();
  host.open(code, driver);
  await host.sendUser(code.id, user("go"));
  driver.emit({ type: "question_asked", callId: "q", questions: [] });
  await flush();
  const copy = new DurableSessionHost(options);
  const from = { from: "studio", late: false };
  copy.ingest(host.get(code.id)!, host.history(code.id), from);
  await copy.close();
  const next = new DurableSessionHost(options);
  await flush();
  const count = host.length(code.id);
  expect(next.head(code.id)).toBe(count);
  expect(next.get(code.id)?.status).toBe("prompting");
  expect(next.openQuestions(code.id)).toHaveLength(1);
  driver.emit({ type: "question_resolved", callId: "q", answers: {}, by: "user" });
  driver.emit({ type: "agent_text", text: "Done." });
  driver.end();
  await flush();
  next.ingest(host.get(code.id)!, host.history(code.id, { afterSeq: count - 1 }), from);
  await flush();
  expect(next.get(code.id)?.status).toBe("idle");
  expect(next.openQuestions(code.id)).toHaveLength(0);
  expect(next.history(code.id).filter((r) => r.type === "driver" && r.event.text === "Done.")).toHaveLength(1);
  await host.close();
  await next.close();
});

test("a bot following a live turn keeps its place through a restart and detach", async () => {
  const clock = new FakeClock(), bot = { id: "b_alpha", bot: "alpha", kind: "bot" as const, computer: code.computer };
  const host = new DurableSessionHost({ home: home(), clock, computer: code.computer });
  host.open(bot, new FakeSessionDriver());
  await host.sendUser(bot.id, user("go"));
  const options = { home: home(), clock, computer: "Laptop", runsHere: () => false, mayStart: () => false };
  const copy = new DurableSessionHost(options);
  copy.ingest(host.get(bot.id)!, host.history(bot.id), { from: "studio", late: false });
  await copy.close();
  const next = new DurableSessionHost(options);
  next.open(bot, new FakeSessionDriver());
  await next.close();
  expect(next.head(bot.id)).toBe(host.length(bot.id));
  await host.close();
});

test("messages set aside on another environment stay single across retries and a restart", async () => {
  const options = { home: home(), clock: new FakeClock(), computer: code.computer };
  const host = new DurableSessionHost(options);
  const bot = { id: "b_alpha", bot: "alpha", kind: "bot" as const, computer: code.computer };
  host.open(bot, new FakeSessionDriver());
  await flush();
  const delivery = { from: "session" as const, session: "c_lead", text: "check it", deliveryId: "check-late" };
  const input = { type: "input" as const, sessionId: bot.id, ts: 1, disposition: "turn" as const };
  const from = { from: "laptop", computer: "Laptop" };
  host.appendLate(bot.id, [
    { ...input, seq: 1, input: { from: "user", ...user("there") } },
    { ...input, seq: 2, input: delivery },
  ], from);
  await flush();
  const count = host.length(bot.id);
  const [, person, report] = host.history(bot.id).filter((r) => r.type === "input");
  expect(host.sentAs(bot.id, user("there").clientMessageId)).toEqual({ seq: person!.seq });
  await host.close();

  const next = new DurableSessionHost(options);
  const driver = new FakeSessionDriver();
  next.open(bot, driver);
  expect(await next.deliver(bot.id, delivery)).toEqual({ seq: report!.seq, disposition: "turn" });
  expect(await next.sendUser(bot.id, user("there"))).toEqual({ seq: person!.seq, disposition: "turn" });
  expect(next.length(bot.id)).toBe(count);
  expect(driver.turns).toHaveLength(0);
  await next.close();
});

test("Stop holds through a crash before an interrupted turn answers", async () => {
  const options = { home: home(), clock: new FakeClock(), computer: code.computer };
  const bot = { id: "b_alpha", bot: "alpha", kind: "bot" as const, computer: code.computer };
  const host = new DurableSessionHost(options);
  const driver = new FakeSessionDriver({ acks: true });
  driver.interrupt = async () => {};
  host.open(bot, driver);
  const sent = await host.sendUser(bot.id, user("go"));
  await host.deliver(bot.id, { from: "session", session: "c_other", text: "also" });
  await host.interrupt(bot.id, { by: "user" });
  expect(driver.running).toBe(true);
  const next = new DurableSessionHost(options);
  const resumed = new FakeSessionDriver();
  next.open(bot, resumed);
  await flush();
  expect(resumed.turns).toHaveLength(0);
  const dropped = next.history(bot.id).flatMap((r) => r.type === "driver" && r.event.type === "inputs_dropped" ? r.event.orders as number[] : []);
  expect(dropped).toEqual([sent.seq]);
  await next.sendUser(bot.id, user("next"));
  expect(resumed.turns).toMatchObject([{ input: { text: "next" }, folded: [{ text: "also" }] }]);
  await next.close();
});

test("an attachment retry is only answered from a confirmed message", async () => {
  const host = new DurableSessionHost({ home: home(), clock: new FakeClock() });
  host.open(code, new FakeSessionDriver());
  await flush();
  const input = user("with a picture");
  const pending = host.sendUser(code.id, input);
  const early = host.sentAs(code.id, input.clientMessageId);
  const sent = await pending;
  expect(early).toBeUndefined();
  expect(host.sentAs(code.id, input.clientMessageId)).toEqual({ seq: sent.seq });
  await host.close();
});

test("a read marker that can't be saved doesn't turn a delivered message into a failed send", async () => {
  const host = new DurableSessionHost({ home: home(), clock: new FakeClock() });
  const driver = new FakeSessionDriver();
  host.open(code, driver);
  const mark = spyOn(host, "setOwn").mockImplementation(() => { throw new Error("ENOSPC"); });
  const input = user("go");
  const first = await host.sendUser(code.id, input);
  mark.mockRestore();
  expect(await host.sendUser(code.id, input)).toEqual(first);
  expect(driver.turns).toHaveLength(1);
  await host.close();
});

test("Send now leaves a queued message in place if its withdrawal cannot be written", async () => {
  class Steers extends FakeSessionDriver {
    steered = 0;
    canSteer() { return true; }
    async steer() { this.steered++; return "delivered" as const; }
  }
  const host = new DurableSessionHost({ home: home(), clock: new FakeClock() });
  const driver = new Steers({ canFold: false });
  host.open(code, driver);
  await host.sendUser(code.id, user("first"));
  const waiting = await host.sendUser(code.id, { ...user("next"), wait: true });
  const full = spyOn(SessionLogFile.prototype, "append").mockImplementation(() => { throw new Error("ENOSPC"); });
  try {
    await expect(host.sendWaiting(code.id, waiting.seq)).rejects.toThrow("ENOSPC");
  } finally { full.mockRestore(); }
  expect(host.waitingMessages(code.id)).toMatchObject([{ text: "next" }]);
  expect(driver.steered).toBe(0);
  driver.end();
  await flush();
  expect(driver.turns).toMatchObject([{ input: { text: "first" } }, { input: { text: "next" } }]);
  await host.close();
});

test("a failed opening record leaves no live session and the same id can start again", async () => {
  const options = { home: home(), clock: new FakeClock() };
  const host = new DurableSessionHost(options);
  const full = spyOn(SessionLogFile.prototype, "append").mockImplementation(() => { throw new Error("ENOSPC"); });
  try {
    expect(() => host.open(code, new FakeSessionDriver())).toThrow("ENOSPC");
  } finally { full.mockRestore(); }
  expect(host.get(code.id)).toBeUndefined();
  expect(host.graph.has(code.id)).toBe(false);
  const next = new DurableSessionHost(options);
  expect(next.get(code.id)).toBeUndefined();
  await next.close();
  host.open(code, new FakeSessionDriver());
  await host.sendUser(code.id, user("go"));
  expect(host.history(code.id)[0]).toMatchObject({ type: "status", status: "ready" });
  await host.close();
});

test("a fork keeps literal session ids in the person's message and the answer", async () => {
  const host = new DurableSessionHost({ home: home(), clock: new FakeClock(), computer: code.computer });
  const driver = new FakeSessionDriver();
  host.open(code, driver);
  await host.sendUser(code.id, user(code.id));
  driver.emit({ type: "agent_text", threadId: code.id, text: code.id });
  driver.end({ text: code.id });
  await flush();
  const id = "c_fork";
  host.duplicate(code.id, id, undefined, { upTo: host.length(code.id) });
  await flush();
  const records = host.history(id);
  expect(records.every((r) => r.sessionId === id)).toBe(true);
  expect(records.find((r) => r.type === "input")).toMatchObject({ input: { text: code.id } });
  expect(records.find((r) => r.type === "driver")).toMatchObject({ event: { threadId: id, text: code.id } });
  expect(records.find((r) => r.type === "turn_ended")).toMatchObject({ end: { text: code.id } });
  await host.close();
});

class SlowCompaction extends FakeSessionDriver {
  readonly finish = Promise.withResolvers<{ compacted: boolean }>();
  calls = 0;
  compact() { this.calls++; return this.finish.promise; }
}

test("Stop releases a stalled compaction, and a late result cannot end the next turn", async () => {
  const clock = new FakeClock(), host = new DurableSessionHost({ home: home(), clock });
  const driver = new SlowCompaction();
  host.open(code, driver);
  let result: string | undefined;
  void host.compact(code.id, "user").then((value) => { result = value; });
  await flush();
  expect(driver.calls).toBe(1);
  await host.interrupt(code.id, { by: "user" });
  await host.sendUser(code.id, user("after"));
  clock.advance(INTERRUPT_GRACE_MS);
  await flush();
  expect(result).toBe("dropped");
  expect(host.compactingOf(code.id)).toBeUndefined();
  expect(driver.turns).toHaveLength(1);
  driver.finish.resolve({ compacted: true });
  await flush();
  expect(host.get(code.id)?.status).toBe("prompting");
  const ends = host.history(code.id).flatMap((r) => r.type === "driver" && r.event.type === "compaction" && r.event.phase === "ended" ? [r.event.outcome] : []);
  expect(ends).toEqual(["dropped"]);
  await host.close();
});

for (const end of ["stop", "release", "interrupt", "failure"] as const) {
  test(`a compaction waiting on a turn gets an answer on ${end}`, async () => {
    const host = new DurableSessionHost({ home: home(), clock: new FakeClock() });
    const driver = new SlowCompaction();
    host.open(code, driver);
    await host.sendUser(code.id, user("go"));
    let result: string | undefined;
    void host.compact(code.id, "user").then((value) => { result = value; });
    expect(host.compactingOf(code.id)).toBe("waits");
    if (end === "failure") driver.end({ reason: "failed", failure: "error" });
    else if (end === "interrupt") await host.interrupt(code.id, { by: "user" });
    else if (end === "release") await host.release(code.id);
    else await host.stop(code.id);
    await flush();
    expect(result).toBe(end === "failure" ? "failed" : "dropped");
    expect(host.compactingOf(code.id)).toBeUndefined();
    expect(driver.calls).toBe(0);
    await host.close();
  });
}
