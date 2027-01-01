// An own run with --at-once starts the same checks in parallel. The changes job fixes the two lists before any test
// starts. A slow runner, an incomplete page or a new job must never make a check disappear from the short list.
// To refresh the medians use scripts/pinned-bun scripts/ci/short-first.ts --rows <file.tsv> --write-table (job-limits.ts format).
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const SHORT_MINUTES = 15;
export const TYPICAL_FILE = join(import.meta.dir, "short-first.typical.json");
/** The jobs that only say how the others went, and the short report. */
const SUMS = /^(gate|lane gate|short tests\b.*)$/;
/** Their job needs another job's product (the packages, the Windows installers), so they can't start at once. */
export const AFTER_ANOTHER: readonly string[] = ["packages-installed", "stock-ubuntu-26", "installers-windows", "installers-windows-one-copy"];
const AFTER_NAMES = /^(packages installed · |stock ubuntu 26\.04 sandbox$|installers · win \(NSIS(\)$|, one copy: ))/;

type Pattern = string;
/** The parts whose changes wait for every test of theirs, the long ones too (the owner, 2026-12-24). A path ending in `/` or `-` is a prefix. */
export const SENSITIVE: Readonly<Record<string, readonly Pattern[]>> = {
  "the link between devices": ["native/link/", "native/phone-core/", "services/handshake/", "packages/core/src/links/", "packages/core/src/devices/", "packages/core/src/identity/", "packages/core/src/clock/",
    "packages/core/src/computers/", "packages/core/src/ipc/device-links.ts", "packages/core/src/ipc/link-clients.ts", "packages/protocol/src/devices.ts", "packages/protocol/src/rendezvous.ts",
    "packages/protocol/src/reach.ts", "packages/protocol/src/pair-words-card.ts", "packages/core/test/devices/", "packages/core/test/computers/"],
  "the sandbox": ["packages/core/src/fence/", "packages/core/src/security/", "packages/core/src/platform/", "packages/cli/src/sandbox-first-run.ts", "packages/cli/src/linux-sandbox-check.ts", "packages/cli/src/linux-supervisor-worker.ts",
    "packages/cli/src/linux-supervisor-worker.source.ts", "vendor/srt-win/", "native/win-launch/", "native/mount/", "packages/core/src/mount/",
    "packages/core/test/fence/", "scripts/ci/windows-fence/", "packaging/"],
  "the engine's start": ["packages/cli/src/main.ts", "packages/core/src/daemon.ts", "packages/core/src/daemon-", "packages/core/src/startup-guard.ts", "packages/core/src/lock.ts", "packages/core/src/moss-dir.ts",
    "packages/core/src/setup-state.ts", "packages/core/src/ipc/server.ts", "packages/core/src/host/", "packages/core/src/migration/", "packages/core/src/runtime-sdk/", "scripts/build-daemon.ts", "scripts/seal-bun-doors.ts"],
  "the plugin host": ["packages/core/src/plugin-host/", "packages/core/src/plugins/", "packages/core/src/plugin-downloads/", "packages/plugin-sdk/", "packages/core/test/plugin-host/"],
  "permission cards": ["packages/core/src/approvals/", "packages/core/src/ask-again.ts", "packages/core/test/approvals/"],
  "how conversations are stored and synced": ["packages/core/src/sessions/", "packages/core/src/sync/", "packages/core/src/ipc/sync.ts", "packages/core/src/streams/", "packages/core/src/append-log.ts", "packages/core/src/daemon-session-sync.ts",
    "packages/core/src/projector/", "packages/core/src/deletion/", "packages/protocol/src/events.ts", "packages/core/test/sessions/"],
};
/** The sensitive parts a change touches; every one when there is no diff to go on. */
export const sensitiveParts = (changed: readonly string[] | undefined): string[] => Object.entries(SENSITIVE)
  .filter(([, paths]) => changed === undefined || changed.some((f) => paths.some((p) => (/[/-]$/.test(p) ? f.startsWith(p) : f === p)))).map(([name]) => name);


export type Typical = Readonly<Record<string, number>>;
export const readTypical = (): Typical => (JSON.parse(readFileSync(TYPICAL_FILE, "utf8")) as { minutes: Typical }).minutes;

/** The middle value of each job's green runs, to a hundredth of a minute. */
export function typicalOf(rows: string): Typical {
  const all = new Map<string, number[]>();
  for (const l of rows.split("\n")) {
    const [name, conclusion, minutes] = l.split("\t");
    if (name === undefined || name.includes(" :: ") || conclusion !== "success" || !(Number(minutes) > 0) || !Number.isFinite(Number(minutes)) || SUMS.test(name)) continue;
    const times = all.get(name) ?? [];
    times.push(Number(minutes));
    all.set(name, times);
  }
  const middle = (v: number[]): number => {
    const s = v.toSorted((a, b) => a - b), h = s.length >> 1;
    return Math.round((s.length % 2 === 1 ? s[h]! : (s[h - 1]! + s[h]!) / 2) * 100) / 100;
  };
  return Object.fromEntries([...all].map(([n, v]) => [n, middle(v)] as const).sort(([a], [b]) => (a < b ? -1 : 1)));
}


export interface Parts { short: string[]; long: string[] }
export function partsOf(names: readonly string[], typical = readTypical()): Parts {
  const parts: Parts = { short: [], long: [] };
  const tests = names.filter((n) => !SUMS.test(n));
  if (tests.some((n) => !n || n.includes("${{") || n.includes("undefined"))) throw new Error("Unresolved check name in the own run");
  if (new Set(tests).size !== tests.length) throw new Error("Two planned checks have the same name");
  for (const n of tests) {
    const long = AFTER_NAMES.test(n) || (typical[n] ?? 0) >= SHORT_MINUTES;
    (long ? parts.long : parts.short).push(n);
  }
  return parts;
}

export interface Job { name: string; status: string; conclusion: string | null; created_at?: string }

/** Include the wait for a runner, even when the report itself started late. Never use this time for a verdict. */
export function elapsed(jobs: readonly Job[], now: number): string | undefined {
  const starts = jobs.map(j => Date.parse(j.created_at ?? "")).filter(Number.isFinite);
  if (!starts.length) return undefined;
  const minutes = Math.max(0, now - Math.min(...starts)) / 60_000;
  return `${minutes.toFixed(1)} minutes since the first job was queued, including time waiting for runners.`;
}
export function judge(parts: Parts, jobs: readonly Job[]) {
  // A skipped alternative (e.g. the ordinary typecheck) may have the same display name as the selected job.
  const byName = new Map<string, Job[]>();
  for (const j of jobs) if (j.conclusion !== "skipped") byName.set(j.name, [...(byName.get(j.name) ?? []), j]);
  const result = (names: string[]) => {
    const open: string[] = [], red: string[] = [];
    for (const name of names) {
      const rows = byName.get(name) ?? [];
      if (rows.length > 1) red.push(`${name} (ran twice)`);
      else if (rows[0]?.status !== "completed") open.push(name);
      else if (rows[0].conclusion !== "success") red.push(`${name} (${rows[0].conclusion})`);
    }
    return { open, red, passed: names.length - open.length - red.length };
  };
  return { short: result(parts.short), long: result(parts.long) };
}

export function report({ short, long }: ReturnType<typeof judge>): string[] {
  const first = short.red.length ? "short part red" : short.open.length || !short.passed ? "short part incomplete" : "short part green";
  const second = long.red.length ? "long part red" : long.open.length ? "long part still running" : long.passed ? "long part finished" : "no long jobs";
  return [
    `${first}, ${second} (${short.passed} short and ${long.passed} long passed). Only the finished run gives the overall result.`,
    ...short.red.map((n) => `short job red: ${n}`),
    ...long.red.map((n) => `long job red: ${n}`),
    ...(short.open.length ? [`short jobs still due: ${short.open.join(", ")}`] : []),
    ...(long.open.length ? [`long jobs still due: ${long.open.join(", ")}`] : []),
  ];
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const flag = (n: string): string => { const i = argv.indexOf(n); return i === -1 ? "" : (argv[i + 1] ?? ""); };
  if (flag("--rows") !== "") {
    const minutes = typicalOf(readFileSync(flag("--rows"), "utf8"));
    if (argv.includes("--write-table")) {
      const about = `Median minutes per successful job, by matrix leg. Short means under ${SHORT_MINUTES} minutes. Refresh with short-first.ts --rows <file> --write-table.`;
      writeFileSync(TYPICAL_FILE, `${JSON.stringify({ about, minutes }, null, 2)}\n`);
    }
    else console.log(JSON.stringify(minutes, null, 2));
    process.exit(0);
  }

  const parts = JSON.parse(process.env.EXPECTED ?? "{}") as Parts;
  if (!parts.short?.length || !Array.isArray(parts.long)) throw new Error("No short test plan");
  const path = `repos/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}/jobs?per_page=100`;
  // The workflow's read-only token. No check is started or repeated here. A missing result stays pending, even when
  // every result GitHub has returned so far was green. The job's own time limit also fails an incomplete report.
  for (;;) {
    let jobs: Job[];
    try {
      const rows = execFileSync("gh", ["api", "--paginate", path, "--jq", ".jobs[] | {name,status,conclusion,created_at}"],
        { encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] });
      jobs = rows.trim().split("\n").map((l) => JSON.parse(l) as Job);
    } catch { console.log("The job list did not answer. No verdict yet."); Bun.sleepSync(60_000); continue; }
    const verdict = judge(parts, jobs);
    const lines = report(verdict);
    console.log(lines[0]);
    const time = elapsed(jobs, Date.now());
    if (time) { lines.push(time); if (verdict.short.open.length && !verdict.short.red.length) console.log(time); }
    if (verdict.short.open.length) console.log(`Waiting for ${verdict.short.open.length} short jobs, including ${verdict.short.open.slice(0, 3).join(", ")}`);
    if (verdict.short.red.length || !verdict.short.open.length) {
      for (const n of verdict.short.red) console.log(`::error title=short job red::${n}`);
      if (process.env.LONG_TOO) lines.push(`Wait for the long jobs too. The change touches ${process.env.LONG_TOO}.`);
      console.log(lines.slice(1).join("\n"));
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, "### Short tests\n\n" + lines.map((l) => "- " + l).join("\n") + "\n");
      process.exit(verdict.short.red.length ? 1 : 0);
    }
    Bun.sleepSync(60_000);
  }
}
