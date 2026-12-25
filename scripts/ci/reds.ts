// What is red on lane-int/moss: the last finished run of every kind the all-day job starts (full-run.ts TARGETS), its red jobs with the row that
// is red and the first line of why, and since which commit each is red:
//
//   scripts/ci/lane reds                                                   prints it (reading only)
//   bun scripts/ci/reds.ts --repo owner/name [--summary <file>] [--fail]   the same; also as a run's summary, and exits 1 when anything is red
//                                                                          (.github/workflows/nightly-lane-int.yml, each time it starts the runs)
//   bun scripts/ci/reds.ts --repo owner/name --unasked [--summary <file>]  of the kinds main's gate does not ask for alone, for the summary of a landing
//                                                                          (ci.yml `already-tested`): it holds nothing up, and nobody lands without seeing it
//
// "Finished": a cancelled run is none, as in full-run.ts. "Since": the same row of the same job in the kind's earlier finished runs, newest first, until
// one passed it, with the changes that came in between: one of them made it red. A run in which the job or the row did not run says nothing either way; at most RUNS_BACK runs are looked at.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { BRANCH, isRunOf, SET_BRANCH, type Target, TARGETS } from "./full-run";

export const RUNS_BACK = 12;
const WHY_MAX = 240;

export interface Run { id: number; path: string; display_title: string; head_sha: string; status: string; conclusion: string | null; created_at: string; html_url: string }
export interface Job { id: number; name: string; conclusion: string | null; failed: string[] }
export interface Row { row: string; why: string }
export interface Red extends Row { job: string; url: string; since: { sha: string; at: string; runs: number }; /** The newest run before it that passed the row; undefined: none was found. */ green?: { sha: string; at: string } }
/** A change that came onto the branch: a join, or a commit made on it. */
export interface Change { sha: string; title: string }
/** What came in after a run that passed something, up to the one that is red for it, the newest first; `changes` undefined: GitHub did not say. */
export interface Between { green: string; red: string; changes?: Change[] }
export interface Kind { name: string; run?: Run; reds: Red[]; between?: Between[] }
export interface Doors { gh(args: string[]): string; sleep(ms: number): void }

/** A log's lines without GitHub's time before each, its colours and its marks. */
const linesOf = (log: string): string[] => log.split(/\r?\n/).map((l) => l.replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z /, "").replace(/\u001b\[[0-9;]*m/g, ""));
const short = (s: string): string => { const one = s.replace(/\s+/g, " ").trim(); return one.length > WHY_MAX ? `${one.slice(0, WHY_MAX)} (cut)` : one; };

/** The rows a job's log says are red, each with the first line of why, and those it says passed. A row tried again counts as it ended. */
export function rowsOf(log: string): { red: Row[]; passed: Set<string> } {
  const red = new Map<string, string>(), passed = new Set<string>();
  const is = (row: string, why: string) => { if (!red.has(row)) red.set(row, short(why)); passed.delete(row); };
  const isnt = (row: string) => { red.delete(row); passed.add(row); };
  const all = linesOf(log);
  let file = "", error = "", unit = false;
  for (const l of all) {
    let m: RegExpExecArray | null;
    // The acceptance's rows, and what a unit is red for beside them.
    if ((m = /^acceptance: step (\d+): (PASS|FAIL|BLOCKED|INCONCLUSIVE)\b:? ?(.*)$/.exec(l))) { if (m[2] === "PASS") isnt(`row ${m[1]}`); else is(`row ${m[1]}`, `${m[2] === "FAIL" ? "" : `${m[2]}: `}${m[3]}`); }
    else if ((m = /^### acceptance: .* (FAIL|PASS)\b/.exec(l))) unit = m[1] === "FAIL";
    else if (unit && red.size === 0 && (m = /^- (.+)$/.exec(l))) is("beside its rows", m[1]!);
    // bun's tests: the error stands above the test's line; the file is the group's.
    else if ((m = /^##\[group\](\S+\.(?:test|spec)\.[a-z]+):$/.exec(l))) { file = m[1]!; error = ""; }
    else if ((m = /^\((pass|fail)\) (.*?)(?: \[[\d.]+m?s\])?$/.exec(l))) {
      // (The list of failures at the end repeats each without its file's group.)
      const known = [...red.keys()].some((k) => k.endsWith(`: ${m![2]}`));
      if (m[1] === "pass") passed.add(`${file}: ${m[2]}`); else if (!known) is(`${file}: ${m[2]}`, error === "" ? "no error line (a time limit?)" : error);
      error = "";
    }
    else if (error === "" && (m = /^error: (.+)$/.exec(l))) error = m[1]!;
    // The phone apps' tests, some of them run twice.
    else if ((m = /error: -\[(\S+ \S+?)\] : (.+)$/.exec(l))) error = m[2]!;
    else if ((m = /^Test Case '-\[(\S+ \S+?)\]' (passed|failed)/.exec(l))) { if (m[2] === "passed") isnt(m[1]!); else is(m[1]!, error); error = ""; }
    // The Windows mount's rows.
    else if ((m = /^\[wm\] EXPECT FAILED: ([^:]+): (.+)$/.exec(l))) is(m[1]!, m[2]!);
  }
  return { red: [...red].map(([row, why]) => ({ row, why })), passed };
}

/** For a log that names no row: what it said was not so, else its last line before the step ended. */
function lastWords(log: string): string {
  const all = linesOf(log), end = all.findIndex((l) => l.startsWith("##[error]Process completed"));
  const before = all.slice(0, end === -1 ? all.length : end).filter((l) => l.trim() !== "" && !l.startsWith("##[endgroup]"));
  const not = before.filter((l) => /^\[[\w-]+\] [\w.]+=false\b/.test(l));
  const said = all.filter((l) => /^##\[error\]/.test(l) && !l.startsWith("##[error]Process completed")).map((l) => l.slice("##[error]".length));
  return short(not.length > 0 ? not.join("; ") : said[0] ?? before.at(-1) ?? "its log says nothing");
}

const nameOf = (t: Target): string => (t.title === undefined ? t.file : `${t.file} (${t.title})`);
/** A job that only says whether the others passed. */
const isSum = (j: Job): boolean => j.failed.length > 0 && j.failed.every((s) => /^Every (job|part) passed/.test(s));
const GREEN = "success", SILENT = ["skipped", "neutral", null];

/** The last finished run of every kind, and what is red in it. */
export function readReds(d: Doors, repo: string, targets: readonly Target[] = TARGETS): Kind[] {
  const ask = (args: string[]): string => {
    for (let i = 1; ; i++) {
      try { return d.gh(args); } catch (e) { if (i === 3) throw e; d.sleep(i * 5_000); } // (GitHub answers some job lists with HTTP 502, once in a while)
    }
  };
  const parsed = <T>(text: string): T[] => text.split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as T);
  const runs = [BRANCH, SET_BRANCH].flatMap((branch) => [1, 2, 3].flatMap((page) => parsed<Run>(ask(["api", "--method", "GET", `repos/${repo}/actions/runs`, "-f", `branch=${branch}`, "-f", "event=workflow_dispatch", "-f", "per_page=100", "-f", `page=${page}`,
    "--jq", ".workflow_runs[] | {id, path, display_title, head_sha, status, conclusion, created_at, html_url}"]))))
    .filter((r) => r.status === "completed" && !["cancelled", "skipped"].includes(r.conclusion ?? "")).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const jobs = new Map<number, Job[]>(), logs = new Map<number, string>();
  const jobsOf = (r: Run): Job[] => {
    let js = jobs.get(r.id);
    if (js === undefined) jobs.set(r.id, js = parsed<Job>(ask(["api", "--paginate", `repos/${repo}/actions/runs/${r.id}/jobs?per_page=30`, "--jq", '.jobs[] | {id, name, conclusion, failed: [.steps[]? | select(.conclusion == "failure") | .name]}'])));
    return js;
  };
  const logOf = (j: Job): string => {
    let log = logs.get(j.id);
    if (log === undefined) { try { log = ask(["api", `repos/${repo}/actions/jobs/${j.id}/logs`]); } catch { log = ""; } logs.set(j.id, log); } // (GitHub keeps logs for a time only)
    return log;
  };

  const betweens = new Map<string, Between>();
  /** The branch's own line from the red commit back to the green one: its joins and the commits made on it, not what each join brought. */
  const betweenOf = (green: string, red: string): Between => {
    const key = `${green}...${red}`;
    let b = betweens.get(key);
    if (b === undefined) {
      b = { green, red };
      try {
        const all = new Map(parsed<Change & { parents: string[] }>(ask(["api", "--paginate", `repos/${repo}/compare/${key}?per_page=100`, "--jq", '.commits[] | {sha, parents: [.parents[].sha], title: (.commit.message | split("\n")[0])}'])).map((c) => [c.sha, c]));
        b.changes = [];
        for (let c = all.get(red); c !== undefined; c = all.get(c.parents[0] ?? "")) b.changes.push({ sha: c.sha, title: c.title });
      } catch { /* said as not known */ }
      betweens.set(key, b);
    }
    return b;
  };

  return targets.map((t): Kind => {
    const mine = runs.filter((r) => isRunOf(t, r)), run = mine[0], name = nameOf(t);
    if (run === undefined) return { name, reds: [] };
    if (run.conclusion === GREEN) return { name, run, reds: [] };
    const own = { sha: run.head_sha, at: run.created_at, runs: 1 };
    const failed = jobsOf(run).filter((j) => j.conclusion !== GREEN && !SILENT.includes(j.conclusion));
    const said = failed.filter((j) => !isSum(j));
    const reds: Red[] = [];
    for (const j of said.length > 0 ? said : failed) {
      const log = logOf(j);
      const at = { job: j.name, url: `${run.html_url}/job/${j.id}` };
      const rows = rowsOf(log).red;
      // A red with no row of its own is the job's: it is red as long as the job is.
      const whole = rows.length === 0;
      const open: Red[] = (whole ? [{ row: j.failed[0] ?? "the job", why: j.conclusion === "failure" ? lastWords(log) : `it ended as ${j.conclusion} (its time limit, or stopped)` }] : rows).map((r) => ({ ...at, ...r, since: { ...own } }));
      reds.push(...open);
      for (const before of mine.slice(1, 1 + RUNS_BACK)) {
        const left = open.filter((r) => r.green === undefined);
        if (left.length === 0) break;
        const then = jobsOf(before).find((x) => x.name === j.name), when = { sha: before.head_sha, at: before.created_at };
        if (then === undefined || SILENT.includes(then.conclusion) || then.conclusion === "cancelled") continue;
        const was = then.conclusion === GREEN || whole ? undefined : rowsOf(logOf(then));
        for (const r of left) {
          if (then.conclusion === GREEN || was?.passed.has(r.row) === true) r.green = when;
          else if (whole || was?.red.some((x) => x.row === r.row) === true) r.since = { ...when, runs: r.since.runs + 1 };
        }
      }
    }
    if (reds.length === 0) reds.push({ job: "the run", url: run.html_url, row: "no job", why: `it ended as ${run.conclusion} and no job says why`, since: own });
    const pairs = new Map(reds.flatMap((r) => (r.green === undefined ? [] : [[`${r.green.sha} ${r.since.sha}`, [r.green.sha, r.since.sha]] as const])));
    return { name, run, reds, between: [...pairs.values()].map(([green, red]) => betweenOf(green, red)) };
  });
}

const sha = (s: string): string => s.slice(0, 10);
const day = (iso: string): string => iso.slice(0, 16).replace("T", " ");
const sinceWords = (r: Red): string => `red since ${sha(r.since.sha)} (${day(r.since.at)} UTC${r.since.runs > 1 ? `, ${r.since.runs} runs` : ""})${r.green === undefined ? "; no earlier run that passed it was found" : `; passed at ${sha(r.green.sha)} (${day(r.green.at)} UTC)`}`;
const head = (kinds: readonly Kind[]): string => { const red = kinds.filter((k) => k.reds.length > 0).length; return red === 0 ? `Nothing is red in the last finished runs of ${BRANCH}.` : `${red} of ${kinds.length} kinds of run are red on ${BRANCH}, each at its last finished run.`; };
/** Each job's reds, those that only follow another (the acceptance says so) apart: they are named in one line. */
const byJob = (k: Kind): { job: string; url: string; reds: Red[]; after: string[] }[] => [...Map.groupBy(k.reds, (r) => r.job)].map(([job, all]) => {
  const follows = (r: Red): boolean => /^\(follows step \d+'s failure/.test(r.why);
  const reds = all.filter((r) => !follows(r));
  return { job, url: all[0]!.url, reds: reds.length > 0 ? reds : all, after: reds.length > 0 ? all.filter(follows).map((r) => r.row) : [] };
});
const afterWords = (rows: readonly string[]): string => `likely only because of what is above: ${rows.join(", ")}`;

const CHANGES_MAX = 40;
const betweenWords = (b: Between): string => (b.changes === undefined ? `what came in between ${sha(b.green)} and ${sha(b.red)} could not be read`
  : `${b.changes.length} change${b.changes.length === 1 ? "" : "s"} came in after ${sha(b.green)}, up to ${sha(b.red)}${b.changes.length > CHANGES_MAX ? ` (the newest ${CHANGES_MAX} here)` : ""}:`);

export function asText(kinds: readonly Kind[]): string {
  const out = [head(kinds), ""];
  for (const k of [...kinds].sort((a, b) => Number(b.reds.length > 0) - Number(a.reds.length > 0))) {
    if (k.run === undefined) { out.push(`none   ${k.name}: no finished run found`); continue; }
    out.push(`${k.reds.length > 0 ? "RED  " : "green"}  ${k.name}  ${sha(k.run.head_sha)}  ${day(k.run.created_at)} UTC  ${k.run.html_url}`);
    for (const { job, reds, after } of byJob(k)) {
      out.push(`       ${job}`);
      for (const r of reds) out.push(`         ${r.row}: ${r.why}`, `           ${sinceWords(r)}`);
      if (after.length > 0) out.push(`         ${afterWords(after)}`);
    }
    for (const b of k.between ?? []) out.push(`       ${betweenWords(b)}`, ...(b.changes ?? []).slice(0, CHANGES_MAX).map((c) => `         ${sha(c.sha)} ${short(c.title)}`));
  }
  return `${out.join("\n")}\n`;
}

/** The kinds the gate of main does not ask for: every one but ci.yml's full run. */
export const UNASKED: readonly Target[] = TARGETS.filter((t) => t.inputs?.only !== "all");
/** For a landing's summary: each of those kinds, the commit its last finished run was on, and what was red. */
export function asLanding(kinds: readonly Kind[]): string {
  const red = kinds.filter((k) => k.reds.length > 0);
  return [`### Not asked by main's gate: the last finished run of each on ${BRANCH}`, "", `${red.length === 0 ? "None of them was red." : `${red.length} of ${kinds.length} were red: ${red.map((k) => k.name).join(", ")}.`} This holds nothing up.`, "",
    ...kinds.flatMap((k) => (k.run === undefined ? [`- ${k.name}: no finished run found`]
      : [`- ${k.reds.length > 0 ? "**RED**" : "green"} [${k.name}](${k.run.html_url}) at ${sha(k.run.head_sha)}, ${day(k.run.created_at)} UTC`, ...k.reds.map((r) => `  - ${code(r.job)} ${code(r.row)}: ${code(r.why)}`)])), ""].join("\n");
}

/** A log's words as code: nothing in them is markup, a link or a mention. */
const code = (s: string): string => `\`${s.replaceAll("`", "'")}\``;
export function asSummary(kinds: readonly Kind[]): string {
  const out = [`### ${head(kinds)}`, ""];
  for (const k of kinds.filter((x) => x.reds.length > 0)) {
    out.push(`**[${k.name}](${k.run!.html_url})** at ${sha(k.run!.head_sha)}, ${day(k.run!.created_at)} UTC`, "");
    for (const { job, url, reds, after } of byJob(k)) {
      out.push(`- [${job}](${url})`);
      for (const r of reds) out.push(`  - ${code(r.row)}: ${code(r.why)}<br>${sinceWords(r)}`);
      if (after.length > 0) out.push(`  - ${afterWords(after)}`);
    }
    for (const b of k.between ?? []) out.push("", betweenWords(b), "", ...(b.changes ?? []).slice(0, CHANGES_MAX).map((c) => `- ${sha(c.sha)} ${code(short(c.title))}`));
    out.push("");
  }
  const none = kinds.filter((k) => k.run === undefined);
  if (none.length > 0) out.push(`No finished run found: ${none.map((k) => k.name).join(", ")}.`, "");
  return `${out.join("\n")}\n`;
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const flag = (n: string): string => { const i = argv.indexOf(n); return i === -1 ? "" : (argv[i + 1] ?? ""); };
  const gh = (args: string[]): string => execFileSync("gh", args, { encoding: "utf8", maxBuffer: 1 << 28, timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] });
  const unasked = argv.includes("--unasked");
  const kinds = readReds({ gh, sleep: (ms) => Bun.sleepSync(ms) }, flag("--repo") || gh(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"]).trim(), unasked ? UNASKED : TARGETS);
  process.stdout.write(asText(kinds));
  if (flag("--summary") !== "") appendFileSync(flag("--summary"), unasked ? asLanding(kinds) : asSummary(kinds));
  if (unasked && process.env["GITHUB_ACTIONS"] === "true") console.log(`::notice title=not asked by main's gate::${kinds.filter((k) => k.reds.length > 0).map((k) => `${k.name} RED at ${sha(k.run!.head_sha)}`).join("; ") || "none of these kinds was red in its last finished run"}`);
  process.exit(argv.includes("--fail") && kinds.some((k) => k.reds.length > 0) ? 1 : 0);
}
