// Main's queue says red as soon as it is red (.github/workflows/queue-red.yml, on merge_group only): once a job the `gate` needs has failed, the landing
// can't pass any more, so the rest of its ci.yml run is ended, and `gate`, which waits for every job, says red within minutes instead of when the
// slowest of them is through (2026-12-24: a job red at 14:43 held the queue until 16:02).
//
//   bun scripts/ci/queue-red.ts --repo owner/name (--sha <the group's head> | --run <id>) [--file ci.yml] [--event merge_group] [--every 120]
//
// * It only ever ends a run that is red already: a job `gate` needs ended neither green nor skipped. A job outside `gate` ends nothing, and neither
//   does a name it can't place, a list it can't read or a run it can't find: the queue then reports as it did before.
// * It decides nothing. The verdict stays `gate`'s, over the same jobs as before: the red one is red there, and a job ended for this is `cancelled`,
//   which `gate` never takes for passed.
// * Two reads a round (a group has some 150 jobs), one round in two minutes: a repository's Actions token has 1,000 requests an hour.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { matches, readLimits, ROOT, type Limit } from "./job-limits";

export interface Job { id: number; name: string; status: string; conclusion: string | null; completed_at: string | null; html_url: string }

/** The jobs of a workflow file by their display names, and the ids its `gate` needs. */
export interface Plan { limits: Limit[]; needs: ReadonlySet<string>; gate: string; prefix: string }

export function readPlan(file = "ci.yml", root = ROOT): Plan {
  const jobs = (Bun.YAML.parse(readFileSync(join(root, ".github", "workflows", file), "utf8")) as { jobs: Record<string, { name?: string; needs?: string | string[] }> }).jobs;
  const prefix = `${file}:`;
  const needs = jobs.gate?.needs ?? [];
  return { limits: readLimits(root).limits.filter((l) => l.kind === "job" && l.key.startsWith(prefix)), needs: new Set(typeof needs === "string" ? [needs] : needs), gate: jobs.gate?.name ?? "gate", prefix };
}

/** Whether `gate` needs the job of this name: every job of the file the name can be is one of its needs. A name that is none of the file's isn't. */
export function counts(plan: Plan, name: string): boolean {
  const ids = matches(plan.limits, name).map((l) => l.key.slice(plan.prefix.length).split("/")[0]!);
  return ids.length > 0 && ids.every((id) => plan.needs.has(id));
}

const ended = (j: Job): boolean => j.status === "completed";
const passed = (j: Job): boolean => j.conclusion === "success" || j.conclusion === "skipped" || j.conclusion === "neutral";

/** What a round finds: the jobs that make the landing red, the first of them first; whether others still run; and whether `gate` has its turn already. */
export function look(plan: Plan, jobs: readonly Job[]): { red: Job[]; open: number; over: boolean } {
  const gate = jobs.find((j) => j.name === plan.gate);
  const others = jobs.filter((j) => j !== gate);
  return {
    red: others.filter((j) => ended(j) && !passed(j) && counts(plan, j.name)).sort((a, b) => (a.completed_at ?? "").localeCompare(b.completed_at ?? "")),
    open: others.filter((j) => !ended(j)).length,
    over: gate !== undefined && gate.status !== "queued" && gate.status !== "waiting" && gate.status !== "pending",
  };
}

export interface Doors {
  /** The run of the workflow for this head, once it is there. */
  find(): Promise<number | undefined>;
  jobs(run: number): Promise<Job[]>;
  end(run: number): Promise<void>;
  wait(): Promise<void>;
  say(line: string): void;
}

/** Rounds without an answer in a row after which it gives up: about twenty minutes. */
export const BLIND_ROUNDS = 10;

/** Watches one run until it is red (and ends it) or has nothing left to end. */
export async function watch(plan: Plan, d: Doors): Promise<"ended" | "over" | "blind"> {
  let run: number | undefined;
  for (let blind = 0; ;) {
    try {
      run ??= await d.find();
      if (run === undefined) throw new Error("its run isn't there yet");
      const { red, open, over } = look(plan, await d.jobs(run));
      blind = 0;
      if (over) { d.say("queue red: the gate has its turn: nothing to end"); return "over"; }
      if (red.length > 0) {
        const names = red.map((j) => `${j.name} (${j.conclusion})`).join(", ");
        // All others are through: the gate speaks by itself now.
        if (open === 0) { d.say(`queue red: ${names}; every other job has ended, the gate says it`); return "over"; }
        d.say(`::error title=the queue is red::${names}. ${open} other job(s) are ended, and the gate says red.`);
        for (const j of red) d.say(`queue red: ${j.html_url}`);
        await d.end(run);
        return "ended";
      }
    } catch (err) {
      d.say(`queue red: ${(err instanceof Error ? err.message : String(err)).split("\n")[0]!.slice(0, 200)}`);
      if (++blind >= BLIND_ROUNDS) { d.say("::warning title=queue red::it can't read or end the run: the queue reports once every job has ended"); return "blind"; }
    }
    await d.wait();
  }
}

if (import.meta.main) {
  const arg = (name: string): string | undefined => { const at = process.argv.indexOf(`--${name}`); return at < 0 ? undefined : process.argv[at + 1]; };
  const repo = arg("repo"), sha = arg("sha"), file = arg("file") ?? "ci.yml";
  if (repo === undefined || (sha === undefined && arg("run") === undefined)) { console.error("queue-red: --repo and --sha or --run"); process.exit(2); }
  const api = async (path: string, method = "GET"): Promise<unknown> => {
    const r = await fetch(`${process.env.GITHUB_API_URL ?? "https://api.github.com"}/repos/${repo}/actions/${path}`, {
      method, signal: AbortSignal.timeout(30_000), headers: { accept: "application/vnd.github+json", authorization: `Bearer ${process.env.GH_TOKEN ?? ""}`, "x-github-api-version": "2022-11-28" },
    });
    if (!r.ok) throw new Error(`${method} ${path.split("?")[0]}: ${r.status}`);
    return method === "GET" ? await r.json() : undefined;
  };
  await watch(readPlan(file), {
    find: async () => {
      if (arg("run") !== undefined) return Number(arg("run"));
      return ((await api(`workflows/${file}/runs?event=${arg("event") ?? "merge_group"}&head_sha=${sha}&per_page=1`)) as { workflow_runs: { id: number }[] }).workflow_runs[0]?.id;
    },
    // The newest attempt's jobs, every page.
    jobs: async (run) => {
      const out: Job[] = [];
      for (let page = 1; ; page++) {
        const got = (await api(`runs/${run}/jobs?per_page=100&page=${page}`)) as { total_count: number; jobs: Job[] };
        out.push(...got.jobs);
        if (got.jobs.length < 100 || out.length >= got.total_count) return out;
      }
    },
    end: async (run) => { await api(`runs/${run}/cancel`, "POST"); },
    wait: () => Bun.sleep(Number(arg("every") ?? 120) * 1000),
    say: (line) => console.log(line),
  });
}
