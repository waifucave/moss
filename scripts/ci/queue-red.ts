// Only a report. A failed gate dependency is useful as soon as it fails, while the other jobs can still give us their results.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { matches, readLimits, ROOT } from "./job-limits";

type Job = { name: string; status: string; conclusion: string | null; completed_at: string | null; html_url: string };
type Run = { id: number; head_sha: string; head_branch: string; event: string; status: string };

export function queueRun(runs: Run[], head: string, branch: string): Run | undefined {
  return runs.find(r => r.event === "merge_group" && r.head_sha === head && r.head_branch === branch);
}

export function gateFailure() {
  const { jobs } = Bun.YAML.parse(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")) as { jobs: Record<string, { needs?: string[] }> };
  const needed = new Set(jobs.gate?.needs ?? []);
  const limits = readLimits().limits.filter(l => l.kind === "job" && l.key.startsWith("ci.yml:"));
  return (list: Job[]) => list.filter(j => {
    if (j.status !== "completed" || (j.conclusion !== "failure" && j.conclusion !== "timed_out")) return false;
    const candidates = matches(limits, j.name);
    return candidates.length > 0 && candidates.every(l => needed.has(l.key.slice("ci.yml:".length).split("/")[0]!));
  }).sort((a, b) => (a.completed_at ?? "").localeCompare(b.completed_at ?? ""))[0];
}

if (import.meta.main) {
  const { GITHUB_REPOSITORY, GITHUB_SHA, GITHUB_REF_NAME, GITHUB_EVENT_NAME } = process.env;
  if (!GITHUB_REPOSITORY || !GITHUB_SHA || !GITHUB_REF_NAME || GITHUB_EVENT_NAME !== "merge_group") throw new Error("Expected a merge queue group");
  const api = (path: string, pick: string) => execFileSync("gh", ["api", "--paginate", "repos/" + GITHUB_REPOSITORY + "/actions/" + path, "--jq", pick],
    { encoding: "utf8", timeout: 60_000, maxBuffer: 8 << 20 }).trim().split("\n").filter(Boolean).map(s => JSON.parse(s));
  const failure = gateFailure();
  let unseen = 0;
  for (;;) {
    try {
      const runs = api("workflows/ci.yml/runs?event=merge_group&head_sha=" + GITHUB_SHA + "&per_page=100", ".workflow_runs[] | {id,head_sha,head_branch,event,status}");
      const run = queueRun(runs, GITHUB_SHA, GITHUB_REF_NAME);
      if (run) {
        const jobs = api("runs/" + run.id + "/jobs?per_page=100", ".jobs[] | {name,status,conclusion,completed_at,html_url}");
        const red = failure(jobs);
        if (red) {
          console.log("::error title=Queue check failed::" + red.name + " (" + red.conclusion + ") " + red.html_url);
          process.exit(1);
        }
        if (run.status === "completed" || jobs.some(j => j.name === "gate" && j.status === "completed")) break;
        unseen = 0;
      } else unseen++;
    } catch { unseen++; }
    if (unseen >= 5) { console.log("::warning::No early result available. See the CI gate for the verdict."); break; }
    Bun.sleepSync(120_000);
  }
}
