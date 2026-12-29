// A background command of a coding session goes with the engine, or with its agent's runtime: the conversation says it
// stopped, once, and the agent hears of it with its next message.
import { expect, spyOn, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeClock } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { DurableSessionHost } from "../durable-host";
import { SessionLogFile } from "../event-log";

const flush = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); };
const said = (text: string, id = `m-${text}`) => ({ text, device: "phone0000000000000", sentAt: 1, clientMessageId: id });
const spec = { id: "s_code", kind: "coding", computer: "Studio" } as const;
const stopped = (host: DurableSessionHost) => host.history("s_code").flatMap((r) => (r.type === "driver" && r.event.type === "bg_task_exited" ? [r.event] : []));
const text = (input: unknown): string => (input as { text: string }).text;

/** Waits, with a limit, for what the host tells once the drive holds it: a loaded machine takes longer than a few turns of the loop. */
async function until(done: () => boolean): Promise<void> {
  for (const end = Date.now() + 4_000; !done() && Date.now() < end;) await new Promise((r) => setTimeout(r, 2));
}
const saidStopped = (host: DurableSessionHost, task: string): Promise<void> => until(() => stopped(host).some((e) => e["taskId"] === task));

/** A driver that asks, as an agent's does, for what was stopped since its agent last heard. */
class Hearing extends FakeSessionDriver {
  readonly heard: string[] = [];
  override turn(...[input, ctl]: Parameters<FakeSessionDriver["turn"]>): ReturnType<FakeSessionDriver["turn"]> {
    this.heard.push(ctl.takeStopped?.() ?? "");
    return super.turn(input, ctl);
  }
}

async function running() {
  const home = mkdtempSync(join(tmpdir(), "cut-commands-"));
  const clock = new FakeClock();
  const host = new DurableSessionHost({ home, clock });
  const driver = new FakeSessionDriver({ canFold: false });
  host.open(spec, driver);
  await host.sendUser("s_code", said("Start the server."));
  await until(() => driver.turns.length === 1);
  host.taskStarted("s_code", "task_server", { title: "Run the dev server", kind: "command" });
  host.taskStarted("s_code", "task_tests", { title: "Run the tests", kind: "command" });
  host.taskEnded("s_code", "task_tests");
  driver.end({ text: "The server runs." });
  await until(() => host.history("s_code").some((r) => r.type === "turn_ended"));
  return { home, clock, host, driver };
}

test("a command still running when the engine stopped is said stopped, once, and the agent hears it with its next message", async () => {
  const { home, clock } = await running();
  const again = new DurableSessionHost({ home, clock });
  await saidStopped(again, "task_server");
  expect(stopped(again).filter((e) => e["taskId"] === "task_server")).toMatchObject([{ title: "Run the dev server", killed: true }]);
  const third = new DurableSessionHost({ home, clock });
  await saidStopped(third, "task_server");
  await flush();
  expect(stopped(third).filter((e) => e["taskId"] === "task_server")).toHaveLength(1);

  const next = new Hearing({ canFold: false });
  third.open(spec, next);
  await third.sendUser("s_code", said("Is it still up?"));
  await until(() => next.turns.length === 1);
  expect(next.heard[0]).toContain("Run the dev server");
  expect(next.heard[0]).not.toContain("Run the tests");
  // Beside the message, never inside it: what is read of the person's words (the go-back list's line) is theirs alone.
  expect(text(next.turns[0]!.input)).toBe("Is it still up?");
  // The conversation keeps the person's own words, and the next message has no line.
  expect(third.history("s_code").flatMap((r) => (r.type === "input" ? [text(r.input)] : []))).toEqual(["Start the server.", "Is it still up?"]);
  next.end({ text: "No, I will start it." });
  await until(() => third.history("s_code").filter((r) => r.type === "turn_ended").length === 2);
  await third.sendUser("s_code", said("Thanks."));
  await until(() => next.turns.length === 2);
  expect(next.heard[1]).toBe("");
});

test("a command that went with its agent's runtime is said stopped", async () => {
  const { host } = await running();
  host.tasksGone("s_code");
  await saidStopped(host, "task_server");
  expect(stopped(host).filter((e) => e["taskId"] === "task_server")).toMatchObject([{ title: "Run the dev server", killed: true }]);
  expect(host.tasks.list("s_code").filter((t) => t.endedAt === undefined)).toEqual([]);
});

test("a command the engine runs itself isn't said stopped when the agent's runtime ends, only when the engine does", async () => {
  const { home, clock, host } = await running();
  host.taskStarted("s_code", "task_shell", { title: "Watch the files", kind: "command", engine: true });
  host.tasksGone("s_code");
  await flush();
  expect(stopped(host).filter((e) => e["taskId"] === "task_shell")).toEqual([]);
  const again = new DurableSessionHost({ home, clock });
  await saidStopped(again, "task_shell");
  expect(stopped(again).filter((e) => e["taskId"] === "task_shell")).toMatchObject([{ killed: true }]);
});

test("a command that ended while the engine ran is not said again after a restart", async () => {
  const { home, clock, host } = await running();
  host.taskEnded("s_code", "task_server");
  await flush();
  const before = stopped(host).length;
  const again = new DurableSessionHost({ home, clock });
  await until(() => stopped(again).length >= before);
  await flush();
  expect(stopped(again)).toHaveLength(before);
});

test("an agent whose turn was cut off before it finished hears of it again", async () => {
  const { home, clock } = await running();
  const again = new DurableSessionHost({ home, clock });
  await flush();
  const next = new Hearing({ canFold: false });
  again.open(spec, next);
  await again.sendUser("s_code", said("Is it still up?"));
  await until(() => next.turns.length === 1);
  next.end({ reason: "interrupted" });
  await until(() => again.history("s_code").filter((r) => r.type === "turn_ended").length === 2);
  await again.sendUser("s_code", said("Well?"));
  await until(() => next.turns.length >= 2);
  expect(next.heard.at(-1)).toContain("Run the dev server");
});

test("a stopped command whose line can't be written at one start is said at the next", async () => {
  const { home, clock } = await running();
  const real = SessionLogFile.prototype.append;
  const spy = spyOn(SessionLogFile.prototype, "append").mockImplementation(function (this: SessionLogFile, record, opts) {
    if (record.type === "driver" && record.event.type === "bg_task_exited") throw new Error("no room");
    return real.call(this, record, opts);
  });
  try {
    await new DurableSessionHost({ home, clock, warn: () => {} }).close();
  } finally {
    spy.mockRestore();
  }
  const again = new DurableSessionHost({ home, clock });
  await saidStopped(again, "task_server");
  expect(stopped(again).filter((e) => e["taskId"] === "task_server")).toHaveLength(1);
});
