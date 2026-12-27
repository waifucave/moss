// The table of Mac minutes (mac-minutes.ts): what counts as a Mac job's time, once each, and which workflows are read for it.
import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { macWorkflows, type MacJob, type MacRun, report, rowsOf } from "./mac-minutes";

const run = (id: number, over: Partial<MacRun> = {}): MacRun => ({ id, path: ".github/workflows/ci.yml", display_title: "CI · all · own", event: "workflow_dispatch", head_branch: "lane/x", status: "completed", conclusion: "success", created_at: "2026-12-22T10:00:00Z", ...over });
const job = (name: string, from: string | null, to: string | null, over: Partial<MacJob> = {}): MacJob => ({ id: 1, name, status: "completed", conclusion: "success", started_at: from === null ? null : `2026-12-22T${from}Z`, completed_at: to === null ? null : `2026-12-22T${to}Z`, labels: ["macos-latest"], ...over });

test("a Mac job's minutes count once: not a Linux job's, a skipped or waiting one's, nor the copies a re-run lists", () => {
  const rows = rowsOf([
    { run: run(1), jobs: [job("acceptance · chain", "10:00:00", "10:10:00"), job("acceptance · chain", "10:00:00", "10:10:00", { id: 2 }), job("macOS (core) 1/3", "10:00:00", "10:20:00"), job("macOS (core) 2/3", "10:00:00", "10:20:00"),
      job("lint", "10:00:00", "11:00:00", { labels: ["ubuntu-24.04"] }), job("swift", "10:00:00", "11:00:00", { conclusion: "skipped" }), job("wait", "10:00:00", null, { status: "queued", conclusion: null })] },
    { run: run(2, { path: ".github/workflows/ios.yml", display_title: "iOS apps · quick", conclusion: "cancelled", head_branch: "lane/y" }), jobs: [job("ios", "10:00:00", null, { status: "in_progress", conclusion: null, labels: ["xcode-27"] })] },
  ], new Date("2026-12-22T10:30:00Z"));
  expect(rows.map((r) => [r.job, r.minutes, r.cancelled])).toEqual([["ci | acceptance · chain", 10, false], ["ci | macOS (core)", 20, false], ["ci | macOS (core)", 20, false], ["ios | ios", 30, true]]);
  const lines = report(rows, 1);
  expect(lines[0]).toBe("4 Mac jobs, 80 minutes, 1.3 Macs busy on average over 1.0 h; 30 minutes (38%) in runs that ended cancelled");
  expect(lines.some((l) => /^\s+40\s+50%\s+2\s+0\s+ci \| macOS \(core\)$/.test(l))).toBe(true);
});

test("the workflows read are the ones that name a Mac, or call one that does", () => {
  const { mac, known } = macWorkflows(resolve(import.meta.dir, "..", ".."));
  for (const f of ["ci.yml", "ios.yml", "ios-pull-request.yml", "pictures.yml"]) expect([f, mac.has(f)]).toEqual([f, true]);
  for (const f of ["services-dry-run.yml", "push-ends-older.yml"]) expect([f, known.has(f), mac.has(f)]).toEqual([f, true, false]);
});
