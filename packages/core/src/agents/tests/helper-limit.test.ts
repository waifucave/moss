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

test("an agent a message wakes again is a new task of its call: it holds a place until it ends once more", () => {
  const pool = new HelperLimit(() => 1);
  const a = pool.session(new AbortController().signal);
  expect(a.reserve("one")).toBeUndefined();
  a.frame(start("t1", "one"));
  a.frame(end("t1"));
  a.frame(start("t2", "one"));
  a.frame(result("one"));
  expect(a.reserve("two")).toContain("limit of 1");
  a.frame(end("t2"));
  expect(a.reserve("two")).toBeUndefined();
});

const alive = new AbortController().signal;

test("workflows wait in order across sessions, with no place held by a waiter or promised to a nested Agent", async () => {
  const pool = new HelperLimit(() => 1);
  const a = pool.session(alive), b = pool.session(alive), c = pool.session(alive);
  expect(await a.workflow("run", "first", "First", alive)).toBe("start");
  const second = b.workflow("run", "child", "Second", alive);
  const third = c.workflow("run", "child", "Third", alive);
  const fourth = a.workflow("run", "last", "Last", alive);
  expect(a.reserve("nested")).toContain("Wait for one");
  a.frame(end("first"));
  expect(a.reserve("ordinary")).toContain("Wait for one");
  expect(await second).toBe("start");
  expect(c.waiting("run")?.label).toBe("Third");
  b.frame(end("run"));
  expect(await third).toBe("start");
  b.frame(end("child"));
  expect(a.waiting("run")?.label).toBe("Last");
  c.frame(end("child"));
  expect(await fourth).toBe("start");
  a.frame(end("run"));
  expect(b.reserve("one")).toBeUndefined();
  const next = a.workflow("next", "agent", "Next", alive);
  b.frame(result("one"));
  expect(await next).toBe("start");
  a.close(); b.close(); c.close();
});

test("aborting a request, ending its parent or closing its session immediately removes its wait", async () => {
  for (const by of ["request", "parent", "session", "close"]) {
    const pool = new HelperLimit(() => 1);
    const stop = new AbortController(), session = new AbortController();
    const a = pool.session(alive), b = pool.session(session.signal), c = pool.session(alive);
    expect(a.reserve("hold")).toBeUndefined();
    const waiting = b.workflow("run", "second", "Second", stop.signal);
    const next = c.workflow("run", "third", "Third", alive);
    if (by === "request") stop.abort();
    if (by === "parent") b.frame(end("run"));
    if (by === "session") session.abort();
    if (by === "close") b.close();
    expect(await waiting).toBe("stop");
    expect(b.waiting("run")).toBeUndefined();
    expect(c.waiting("run")).toBeDefined();
    a.close();
    expect(await next).toBe("start");
    b.close(); c.close();
  }
});

test("a closing session takes back its own wait before freeing its running helpers", async () => {
  const pool = new HelperLimit(() => 2);
  const stop = new AbortController();
  const a = pool.session(stop.signal), b = pool.session(alive);
  expect(a.reserve("one")).toBeUndefined();
  expect(await a.workflow("run", "two", "Two", alive)).toBe("start");
  const pending = a.workflow("run", "three", "Three", alive);
  const next = b.workflow("run", "four", "Four", alive);
  stop.abort();
  expect(await pending).toBe("stop");
  expect(await next).toBe("start");
  expect(b.reserve("five")).toBeUndefined();
  expect(b.reserve("six")).toContain("Wait for one");
  a.close(); b.close();
});
