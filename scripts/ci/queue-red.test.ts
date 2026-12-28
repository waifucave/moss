import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./job-limits";
import { gateFailure, queueRun } from "./queue-red";

test("the queue reporter has read access alone and follows only its group's CI", () => {
  const wf = Bun.YAML.parse(readFileSync(join(ROOT, ".github/workflows/queue-red.yml"), "utf8")) as { permissions: object; on: object };
  expect(wf.permissions).toEqual({ contents: "read", actions: "read" });
  expect(Object.keys(wf.on)).toEqual(["merge_group"]);
  const own = { id: 2, head_sha: "head", head_branch: "group", event: "merge_group", status: "in_progress" };
  const others = [{ ...own, event: "push" }, { ...own, head_branch: "other" }, { ...own, head_sha: "previous" }];
  expect(queueRun(others, "head", "group")).toBeUndefined();
  expect(queueRun([...others, own], "head", "group")).toEqual(own);
});

test("a required failure is named while other jobs are open, first failure first", () => {
  const failure = gateFailure();
  const job = { name: "typecheck", status: "completed", conclusion: "failure", completed_at: "2026-12-24T12:05:00Z", html_url: "" };
  const early = { ...job, name: "gallery 3 of 10", completed_at: "2026-12-24T12:04:00Z" };
  const open = { ...job, name: "lockfiles", status: "queued", conclusion: null };
  expect(failure([job, open, early])).toEqual(early);
  expect(failure([{ ...job, conclusion: "timed_out" }])?.name).toBe("typecheck");
  expect(failure([open, { ...job, name: "lane gate" }, { ...job, name: "unknown" }, { ...job, conclusion: "cancelled" },
    { ...early, conclusion: "skipped" }, { ...job, conclusion: "success" }])).toBeUndefined();
});
