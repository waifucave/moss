import { expect, test } from "bun:test";
import { HelperLimit } from "../moss-code/helper-limit";

const start = (task: string, call: string) => ({ type: "system", subtype: "task_started", task_id: task, tool_use_id: call, task_type: "local_agent" });
const end = (task: string) => ({ type: "system", subtype: "task_notification", task_id: task });
const result = (call: string) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: call }] } });

test("three sessions with twenty helpers fill the shared pool before the tasks even start", () => {
  const pool = new HelperLimit();
  const [a, b, c, d] = [1, 2, 3, 4].map(() => pool.session(new AbortController().signal));
  for (const owner of [a!, b!, c!]) for (let i = 0; i < 20; i++) expect(owner.reserve(String(i))).toBeUndefined();
  expect(d!.reserve("1")).toContain("limit of 60 helpers");
  a!.frame(start("task", "1"));
  a!.frame(result("1"));
  b!.frame(end("task"));
  expect(d!.reserve("1")).toContain("Wait for one to finish.");
  a!.frame(end("task"));
  a!.frame(end("task"));
  expect(d!.reserve("1")).toBeUndefined();
  expect(d!.reserve("2")).toBeDefined();
});

test("refusal, a nested task ending and the session closing give places back once, with a live limit", () => {
  let max = 2;
  const pool = new HelperLimit(() => max);
  const stop = new AbortController();
  const a = pool.session(stop.signal), b = pool.session(new AbortController().signal);
  expect(a.reserve("one")).toBeUndefined();
  expect(a.reserve("two")).toBeUndefined();
  a.frame(result("one"));
  max = 1;
  expect(b.reserve("one")).toContain("limit of 1");
  a.frame({ ...start("nested", "two"), parent_tool_use_id: "main" });
  a.frame({ type: "system", subtype: "task_updated", task_id: "nested", patch: { status: "failed" } });
  expect(a.reserve("again")).toBeUndefined();
  stop.abort();
  a.close();
  expect(b.reserve("one")).toBeUndefined();
  expect(b.reserve("two")).toBeDefined();
  max = 2;
  expect(b.reserve("two")).toBeUndefined();
});

test("workflow and ordinary helpers give back the same places at child, workflow or session end", () => {
  const pool = new HelperLimit(() => 1);
  const a = pool.session(new AbortController().signal), b = pool.session(new AbortController().signal);
  expect(a.workflow("run", "first")).toBeUndefined();
  expect(b.reserve("one")).toContain("Wait for one");
  a.frame(end("first"));
  expect(b.reserve("one")).toBeUndefined();
  expect(a.workflow("run", "second")).toContain("Wait for one");
  b.frame(result("one"));
  expect(a.workflow("run", "second")).toBeUndefined();
  a.frame(end("run"));
  expect(b.reserve("two")).toBeUndefined();
  a.frame(end("second"));
  expect(a.reserve("three")).toContain("Wait for one");
});
