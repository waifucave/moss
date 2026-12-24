// The short tests at once (a trial, `scripts/ci/lane start --at-once`): an own run in which every job that typically takes under SHORT_MINUTES starts
// immediately, on all systems, a Mac's beside Linux's instead of after them. The longer ones are in the run as before; the job `short tests` says when the
// short ones are through, and names the long ones still going.
//
//   bun scripts/ci/short-first.ts --repo owner/name --run <id> [--wait <minutes>]     what the run's short jobs say now, or once they are through; exits 0
//                                                                                    when all passed, 1 when one is red, 3 when they are not through
//   bun scripts/ci/short-first.ts --rows <file.tsv> --write-table                     renews short-first.typical.json from finished runs' jobs (the rows
//                                                                                    job-limits.ts describes: name, conclusion, minutes, run)
//
// Short: the middle value of a job's green runs, by its name with its leg, is under SHORT_MINUTES. A job no run has measured counts as short until it has
// itself run that long, so the answer never leaves one out unsaid. A job that waits for another's product (AFTER_ANOTHER) counts as long.
//
// Short is not enough for everything: a change to one of the SENSITIVE parts waits for its long tests too before it goes in, and the job's name says so.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const SHORT_MINUTES = 15;
export const TYPICAL_FILE = join(import.meta.dir, "short-first.typical.json");
/** The jobs that only say how the others went, and this one. */
const SUMS = /^(gate|lane gate|short tests\b.*)$/;
/** Their job needs the packages job's product, so they can't start at once. */
export const AFTER_ANOTHER: readonly string[] = ["packages-installed", "stock-ubuntu-26"];
const AFTER_NAMES = /^(packages installed · |stock ubuntu 26\.04 sandbox$)/;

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

export interface Job { name: string; status: string; conclusion: string | null; created_at: string; started_at: string | null; completed_at: string | null; html_url?: string }
export type Typical = Readonly<Record<string, number>>;
export const readTypical = (): Typical => (JSON.parse(readFileSync(TYPICAL_FILE, "utf8")) as { minutes: Typical }).minutes;

/** The middle value of each job's green runs, to a tenth of a minute. */
export function typicalOf(rows: string): Typical {
  const all = new Map<string, number[]>();
  for (const l of rows.split("\n")) {
    const [name, conclusion, minutes] = l.split("\t");
    if (name === undefined || name.includes(" :: ") || conclusion !== "success" || !(Number(minutes) > 0) || SUMS.test(name)) continue;
    all.set(name, [...(all.get(name) ?? []), Number(minutes)]);
  }
  const middle = (v: number[]): number => { const s = v.toSorted((a, b) => a - b), h = s.length >> 1; return s.length % 2 === 1 ? s[h]! : Math.round((s[h - 1]! + s[h]!) * 5) / 10; };
  return Object.fromEntries([...all].map(([n, v]) => [n, middle(v)] as const).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** How long ago the run began its jobs, by the first of them: with the wait for a machine, which is what a person waits. */
export const since = (jobs: readonly Job[], now: Date): number => (jobs.length === 0 ? 0 : (now.getTime() - Math.min(...jobs.map((j) => Date.parse(j.created_at)))) / 60_000);
const minutesOf = (j: Job, now: Date): number => (j.started_at === null ? 0 : ((j.completed_at === null ? now.getTime() : Date.parse(j.completed_at)) - Date.parse(j.started_at)) / 60_000);
/** Whether a job's name with its leg is typically short; undefined: never measured. */
export function isShort(name: string, typical: Typical): boolean | undefined {
  if (AFTER_NAMES.test(name)) return false;
  const t = typical[name];
  return t === undefined ? undefined : t < SHORT_MINUTES;
}

export interface Verdict { passed: Job[]; red: Job[]; open: Job[]; /** The long ones, finished or not. */ long: Job[]; through: boolean }
/** What a run's jobs say at this moment. A skipped job is no job. */
export function judge(jobs: readonly Job[], typical: Typical, now: Date): Verdict {
  const ran = jobs.filter((j) => j.conclusion !== "skipped" && !SUMS.test(j.name));
  const short = ran.filter((j) => isShort(j.name, typical) ?? (j.status !== "completed" ? minutesOf(j, now) < SHORT_MINUTES : true));
  const long = ran.filter((j) => !short.includes(j));
  const open = short.filter((j) => j.status !== "completed");
  const passed = short.filter((j) => j.status === "completed" && (j.conclusion === "success" || j.conclusion === "neutral"));
  const red = short.filter((j) => j.status === "completed" && !passed.includes(j));
  return { passed, red, open, long, through: open.length === 0 };
}

const names = (js: readonly Job[]): string => js.map((j) => j.name).join(", ");
/** The answer in lines, the first of them alone enough. */
export function said(v: Verdict, minutes: number): string[] {
  const n = v.passed.length + v.red.length;
  const longRed = v.long.filter((j) => j.status === "completed" && !["success", "neutral"].includes(j.conclusion ?? "")), going = v.long.filter((j) => j.status !== "completed");
  return [
    `${v.through ? `the short tests are through after ${Math.round(minutes)} min` : `${v.open.length} short job(s) not through after ${Math.round(minutes)} min`}: ${v.passed.length} of ${n} finished ones passed${v.red.length > 0 ? `, red: ${names(v.red)}` : ""}`,
    ...(v.open.length > 0 ? [`not through: ${names(v.open)}`] : []),
    ...(longRed.length > 0 ? [`red among the long ones already: ${names(longRed)}`] : []),
    `long ones still going: ${going.length === 0 ? "none" : names(going)}`,
  ];
}

export interface Doors { jobs(): Job[]; now(): Date; sleep(ms: number): void; say(line: string): void }
export const LOOK_EVERY_MS = 60_000;
/** Looks once a minute until the short ones are through, or `minutes` have gone by. A red one is said when it is seen. */
export function watch(d: Doors, a: { typical: Typical; minutes: number }): { verdict: Verdict; minutes: number } {
  const began = d.now().getTime(), told = new Set<string>();
  // GitHub lists a run's jobs a little after they may start: two looks have to agree that none is open.
  let verdict: Verdict = { passed: [], red: [], open: [], long: [], through: false }, agreed = 0, age = 0;
  for (;;) {
    let jobs: Job[] | undefined;
    try { jobs = d.jobs(); } catch (e) { d.say(`GitHub didn't answer (${(e as Error).message.split("\n")[0]}); asked again`); }
    const minutes = (d.now().getTime() - began) / 60_000;
    if (jobs !== undefined) {
      verdict = judge(jobs, a.typical, d.now());
      age = since(jobs, d.now());
      for (const j of verdict.red) if (!told.has(j.name)) { told.add(j.name); d.say(`::error title=short tests::${j.name} is red (${j.conclusion}) ${j.html_url ?? ""}`); }
      agreed = verdict.through && verdict.passed.length + verdict.red.length > 0 ? agreed + 1 : 0;
      if (agreed >= 2) return { verdict, minutes: age };
    }
    if (minutes >= a.minutes) return { verdict: { ...verdict, through: false }, minutes: age };
    d.sleep(LOOK_EVERY_MS);
  }
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const flag = (n: string): string => { const i = argv.indexOf(n); return i === -1 ? "" : (argv[i + 1] ?? ""); };
  if (flag("--rows") !== "") {
    const minutes = typicalOf(readFileSync(flag("--rows"), "utf8"));
    if (argv.includes("--write-table")) writeFileSync(TYPICAL_FILE, `${JSON.stringify({ about: `The middle value of each job's green runs, in minutes, by its name with its leg: what scripts/ci/short-first.ts calls short (under ${SHORT_MINUTES}). Rebuilt by its --rows <file> --write-table.`, minutes }, null, 2)}\n`);
    else console.log(JSON.stringify(minutes, null, 2));
    process.exit(0);
  }
  const repo = flag("--repo"), run = flag("--run");
  if (repo === "" || run === "") { console.error("usage: short-first.ts --repo owner/name --run <id> [--wait <minutes>], or --rows <file.tsv> [--write-table]"); process.exit(2); }
  const jobs = (): Job[] => execFileSync("gh", ["api", "--paginate", `repos/${repo}/actions/runs/${run}/jobs?per_page=50`, "--jq", ".jobs[] | {name, status, conclusion, created_at, started_at, completed_at, html_url}"],
    { encoding: "utf8", maxBuffer: 1 << 26, timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] }).split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as Job);
  const typical = readTypical(), wait = Number(flag("--wait") || "0");
  let verdict: Verdict, minutes: number;
  if (wait > 0) ({ verdict, minutes } = watch({ jobs, now: () => new Date(), sleep: (ms) => Bun.sleepSync(ms), say: (l) => console.log(l) }, { typical, minutes: wait }));
  else {
    const all = jobs(), now = new Date();
    verdict = judge(all, typical, now);
    minutes = since(all, now);
  }
  const lines = said(verdict, minutes), but = process.env["LONG_TOO"] ?? "";
  if (but !== "") lines.push(`not enough alone: this change touches ${but}, so its long tests come before it goes in`);
  console.log(lines.join("\n"));
  if (process.env["GITHUB_STEP_SUMMARY"]) {
    console.log(`::notice title=short tests::${lines.join(". ")}`);
    appendFileSync(process.env["GITHUB_STEP_SUMMARY"], `### Short tests\n\n${lines.map((l) => `- ${l}`).join("\n")}\n`);
  }
  process.exit(verdict.red.length > 0 ? 1 : verdict.through ? 0 : 3);
}
