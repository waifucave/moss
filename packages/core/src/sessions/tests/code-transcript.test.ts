import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MossSessionEvent, SessionEvent } from "@waifucave/moss-protocol";
import { reportingTasks } from "../../agents/moss-code/backend";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { DurableSessionHost } from "../durable-host";
import { projectRecords } from "../wire";

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

const spec = { id: "s_code", kind: "coding", computer: "Studio", backend: "moss-code" } as const;
const lines = (host: DurableSessionHost) => projectRecords(host.history(spec.id), spec)
  .filter(e => e.type === "continuity_warning" || e.type === "bg_task_exited");
const open = () => {
  const home = mkdtempSync(join(tmpdir(), "moss-code-lines-"));
  homes.push(home);
  const clock = new FakeClock(), host = new DurableSessionHost({ home, clock });
  return { host, reopen: () => new DurableSessionHost({ home, clock }) };
};

test("a Code log reopens with one interruption, the background outcomes and the measured compaction, without live retries or private text", async () => {
  const { host, reopen } = open();
  const driver = new FakeSessionDriver(), id = spec.id;
  host.open(spec, driver);
  await host.sendUser(id, { device: "phone0000000000000", sentAt: 1, clientMessageId: "m-go", text: "go" });
  await flush();
  const retry = { type: "system", subtype: "api_retry", max_retries: 8, retry_delay_ms: 500, error: "private retry text" };
  const compact = { type: "system", subtype: "compact_boundary", compact_metadata: { pre_tokens: 317_842, summary: "private summary" } };
  const start = { type: "system", subtype: "task_started", task_type: "local_bash" };
  const unsaved = { type: "system", subtype: "informational", level: "warning", content: "It is no longer being saved." };
  async function* frames() {
    yield { ...unsaved, parent_tool_use_id: "child" };
    yield { ...unsaved, level: "notice" };
    yield { ...unsaved, prevent_continuation: true };
    // Windows: one for each of MOSS's own file rules.
    for (let i = 0; i < 600; i++) yield { ...unsaved, content: `The deny rule Read(//**/secret-${i}) may not hold where it was meant to: it names no drive.` };
    yield unsaved;
    yield { ...retry, attempt: 1, error_status: 503 };
    yield { ...retry, attempt: 1, parent_tool_use_id: "child" };
    yield { ...retry, attempt: 1 };
    yield { ...retry, attempt: 2 };
    yield { ...start, task_id: "a", description: "Check labels" };
    yield { ...start, task_id: "b", description: "Count labels" };
    yield { ...start, task_id: "c", description: "Watch labels" };
    yield { ...start, task_id: "d", description: "Foreground", is_backgrounded: false };
    yield { type: "system", subtype: "task_updated", task_id: "a", patch: { status: "failed" } };
    yield { type: "system", subtype: "task_notification", task_id: "a", status: "failed" };
    yield { type: "system", subtype: "task_notification", task_id: "b", status: "completed" };
    yield { type: "system", subtype: "task_notification", task_id: "c", status: "killed" };
    yield { type: "system", subtype: "task_notification", task_id: "d", status: "completed" };
    yield { ...compact, parent_tool_use_id: "child" };
    yield compact;
    yield { ...compact, compact_metadata: { pre_tokens: 0 } };
  }
  const query = reportingTasks(frames() as never, {
    started: (task, info) => host.taskStarted(id, task, info),
    ended: (task, failed, killed) => host.taskEnded(id, task, failed, killed),
    compacted: n => host.compacted(id, n),
    retrying: r => host.retrying(id, r),
    warned: t => host.warned(id, t),
    gone() {},
  });
  for await (const _ of query as AsyncIterable<unknown>) { /* drain the backend's own observer */ }
  driver.end();
  await flush();
  // Its next start says again what it found at the last one: that is no news.
  host.tasksGone(id);
  host.warned(id, unsaved.content);
  const [warned, ...kept] = lines(host);
  expect(warned).toMatchObject({ type: "continuity_warning", warning: "runtime_notice", text: unsaved.content });
  expect(kept.map(e => e.warning ?? e.title)).toEqual(["connection_problem", "Check labels", "Count labels", "Watch labels", "compacted", "compacted"]);
  expect(kept[1]).toMatchObject({ failed: true, killed: false, exitCode: null });
  expect(kept[2]).toMatchObject({ failed: false, killed: false });
  expect(kept[3]).toMatchObject({ killed: true });
  expect(kept[4]?.preTokens).toBe(317_842);
  expect(kept[5]).not.toHaveProperty("preTokens");
  for (const event of kept) expect(SessionEvent.parse(event)).toMatchObject(event);
  expect(JSON.stringify(host.history(id))).not.toMatch(/provider_retry|private retry text|private summary/);
  await host.close();
  const again = reopen();
  again.open(spec, new FakeSessionDriver());
  expect(lines(again)).toEqual([warned!, ...kept]);
  await again.close();
});

test("a requested compaction has one ending even when the runtime reports its boundary, and only success stays", async () => {
  const { host, reopen } = open();
  let measured: number | undefined = 33_615, success = true;
  const driver = Object.assign(new FakeSessionDriver(), {
    async compact() {
      host.compacted(spec.id, measured);
      return { compacted: success };
    },
  });
  host.open(spec, driver);
  expect(await host.compact(spec.id, "user")).toBe("compacted");
  success = false;
  expect(await host.compact(spec.id, "user")).toBe("failed");
  success = true;
  measured = undefined;
  expect(await host.compact(spec.id, "user")).toBe("compacted");
  expect(lines(host).map(e => e.preTokens)).toEqual([33_615, undefined]);
  expect(projectRecords(host.history(spec.id), { kind: "bot" }).some(e => e.warning === "compacted")).toBe(false);
  await host.close();
  const again = reopen();
  expect(lines(again).map(e => e.preTokens)).toEqual([33_615, undefined]);
  await again.close();
});

test("old successful compaction records are readable without a size, invalid counts and failed boundaries are omitted", () => {
  const old = { type: "driver", seq: 1, sessionId: spec.id, ts: 1, event: { type: "compaction", phase: "ended", outcome: "compacted" } } as const;
  const projected = projectRecords([old, { ...old, seq: 2, event: { ...old.event, preTokens: "123" } }, { ...old, seq: 3, event: { ...old.event, outcome: "dropped" } }], spec);
  expect(projected.map(e => e.warning)).toEqual(["compacted", "compacted"]);
  for (const e of projected) expect(e).not.toHaveProperty("preTokens");
});

test("only a Code task's final core report carries its link to the folded row", () => {
  const record = { type: "input", seq: 1, sessionId: spec.id, ts: 1, disposition: "note" } as const;
  const note = { from: "note", by: { kind: "core" }, label: "Background command", text: "Stopped.", task: "a" } as const;
  const task = { from: "task", status: "failed", text: "Missing.", task: "b" } as const;
  const notes = projectRecords([
    { ...record, input: note },
    { ...record, input: task },
    { ...record, input: { ...task, status: "event" } },
    { ...record, input: { ...note, by: { kind: "plugin", pluginId: "fruit" } } },
  ], spec);
  expect(notes.map(e => e.taskId)).toEqual(["a", "b", undefined, undefined]);
  for (const e of notes.slice(0, 2)) expect(MossSessionEvent.parse(e)).toMatchObject(e);
  expect(projectRecords([{ ...record, input: note }], { kind: "agent" })[0]).not.toHaveProperty("taskId");
});
