// What a lane's own run leaves to the merge queue and the all-day run although the diff asks for it (scripts/ci-changes.ts, above QUIET_UNITS): a row per rule,
// with what keeps the jobs, what brings them back, and that the run says so. Every other run starts them as before (plan-golden.json holds those).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FENCE_FILES } from "../../packages/core/test/fence/win-parts";
import { matches, matchesAny, OTHER_SYSTEMS_TEST, ownScopeOf, QUIET_UNITS, type ReadFile, RUNS_WINDOWS_SUITES, workflowTests } from "../ci-changes";
import { ON_GITHUB } from "./acceptance-units";
import { planForFiles, planForOwn } from "./plan";
import { tracked } from "./test-reads";

const root = join(import.meta.dir, "..", "..");
const CI = ".github/workflows/ci.yml", LOCK = "bun.lock";
const real = (p: string): string => readFileSync(join(root, p), "utf8");
type T = Record<string, string>;
/** An own run of `files`; a file named in neither text differs by one plain line. */
const own = (files: string[], o: { base?: T; head?: T; force?: string[]; units?: string[] } = {}) => {
  const base = (p: string) => o.base?.[p] ?? "export const x = 1;\n", head = (p: string) => o.head?.[p] ?? "export const x = 2;\n";
  const read: ReadFile = head;
  const plan = planForOwn(files, { read, texts: { base, head }, ...(o.force !== undefined ? { force: o.force } : {}), ...(o.units !== undefined ? { units: o.units } : {}) });
  return { ...plan, said: ownScopeOf({ changed: files, own: plan.own, why: "a row" }).scope };
};
const checks = (p: { jobs: Array<{ id: string; checks: number }> }, id: string): number => p.jobs.find((j) => j.id === id)?.checks ?? 0;
/** [the ordinary call's jobs, the guard's]. The whole workflow: 4 end to end with the setup, the first run, 9 and 9 of the standard users, arm64 and x64 unit. */
const fence = (p: { jobs: Array<{ id: string; checks: number }> }) => [checks(p, "windows-fence"), checks(p, "windows-fence-guard")];
const APPROVALS = "packages/core/src/approvals/bot-check.ts", FENCE = "packages/core/src/fence/win-fenced.ts";
/** A lockfile whose agent runtime stays, or not, with another package bumped. */
const lock = (sdk: string, other: string) => `{\n  "packages": {\n    "@waifucave/clover-agent-sdk": ["@waifucave/clover-agent-sdk@${sdk}", "", {}, "x"],\n    "left-pad": ["left-pad@${other}", "", {}, "y"],\n  }\n}\n`;
const locks = (sdk: string) => ({ base: { [LOCK]: lock("0.0.1", "1.0.0") }, head: { [LOCK]: lock(sdk, "2.0.0") } });
const ci = (from: string, to: string) => { const t = real(CI); expect([from, t.split(from).length > 1]).toEqual([from, true]); return { base: { [CI]: t }, head: { [CI]: t.replace(from, to) } }; };

describe("rule 1: the approval checks alone", () => {
  test("the two standard-user suites stay out; the guard, the first run and the unit tests run, and the run says so", () => {
    const p = own([APPROVALS]);
    expect(fence(p)).toEqual([2, 4]); // (the first run and the x64 unit tests)
    expect(p.said).toContain("LEFT to the merge queue and the all-day run: the standard-user suites on Windows (of the sandbox's sources only the approval checks changed");
    expect(p.said).toContain("--areas windows or --units brings them back");
  });
  test("a sandbox source beside them, or the lane's word, runs every one", () => {
    expect(fence(own([APPROVALS, FENCE]))).toEqual([21, 4]);
    const named = own([APPROVALS], { force: ["windows"] });
    expect([fence(named), named.own.left]).toEqual([[21, 4], []]);
  });
});

describe("rule 2: CI's own files or a lockfile, and no source of the sandbox", () => {
  test("the standard-user suites and the guard stay out, for a lockfile, for ci.yml and for the scripts that size a run; the first run and the unit tests run", () => {
    for (const [files, o] of [[[LOCK, "pnpm-lock.yaml"], locks("0.0.1")], [[CI], ci("name: gallery ${{ matrix.shard }} of 10", "name: gallery ${{ matrix.shard }} of ten")], [["scripts/ci/plan.ts", "scripts/ci-changes.ts"], {}]] as const) {
      const p = own([...files], o);
      expect([files[0], p.own.mode, fence(p)]).toEqual([files[0], "full", [2, 0]]);
      expect(p.said).toContain("LEFT to the merge queue and the all-day run: the standard-user suites on Windows and the fence's guard (CI's own files or a lockfile changed");
    }
  });
  test("what runs the suites keeps them: their workflow and scripts, their jobs in ci.yml, what every job shares, a new agent SDK, a new Bun, a text it can't read", () => {
    const kept: Array<[string, string[], Parameters<typeof own>[1]]> = [
      ["the workflow", [LOCK, ".github/workflows/windows-fence.yml"], locks("0.0.1")], ["a script of it", [LOCK, "scripts/ci/windows-fence/standard-user.ps1"], locks("0.0.1")],
      ["the daemon it installs", [LOCK, "scripts/build-daemon.ts"], locks("0.0.1")], ["its job", [CI], ci("name: windows fence guard", "name: the windows fence guard")],
      ["the shared env", [CI], ci('RUST_TOOLCHAIN: 1.99.1', 'RUST_TOOLCHAIN: 1.99.2')], ["the agent SDK", [LOCK], locks("0.0.2")], ["Bun", [".bun-version"], {}], ["Bun beside a lockfile", [LOCK, ".bun-version", ".bun-sha256"], locks("0.0.1")],
      ["no lockfile to read", [LOCK], { base: { [LOCK]: "" }, head: { [LOCK]: "" } }], ["the sandbox", [LOCK, FENCE], locks("0.0.1")], ["a path no list knows", [LOCK, "nobody/knows.this"], locks("0.0.1")],
    ];
    for (const [what, files, o] of kept) { const p = own(files, o); expect([what, fence(p), p.own.left]).toEqual([what, [21, 4], []]); }
    expect(fence(planForOwn(undefined))).toEqual([21, 4]);
  });
  test("the approval checks beside a lockfile keep the guard; the lane's word keeps every one", () => {
    expect(fence(own([LOCK, APPROVALS], locks("0.0.1")))).toEqual([2, 4]);
    expect(fence(own([LOCK], { ...locks("0.0.1"), force: ["windows"] }))).toEqual([21, 4]);
  });
  test("the list of what runs the suites holds every script the workflow and its own scripts call", () => {
    const wf = real(".github/workflows/windows-fence.yml");
    const called = [...new Set([...wf.matchAll(/(?:run: (?:bash |bun )?)(scripts\/[\w./-]+)/g)].map((m) => m[1]!))];
    expect(called.length).toBeGreaterThan(8);
    expect(called.filter((f) => !matchesAny(f, RUNS_WINDOWS_SUITES))).toEqual([]);
  });
});

describe("rule 3: files every acceptance unit shares", () => {
  const shared = "scripts/acceptance/ui-steps.ts";
  test("the quiet units stay out, and the run names them", () => {
    const p = own([shared]);
    expect(p.units).toEqual(ON_GITHUB.filter((u) => !QUIET_UNITS.includes(u)));
    expect(p.said).toContain(`the acceptance units ${ON_GITHUB.filter((u) => QUIET_UNITS.includes(u)).join(", ")} (only files every unit shares changed)`);
  });
  test("a quiet unit runs for its own step file, when the lane names it, and when a changed shared line names macOS", () => {
    for (const [file, unit] of [["scripts/acceptance/creative-step.ts", "creative"], ["scripts/acceptance/media-step.ts", "media"]] as const) expect([file, own([file, shared]).units.includes(unit)]).toEqual([file, true]);
    expect(own([shared], { units: ["acp"] }).units).toEqual(ON_GITHUB.filter((u) => u === "acp" || !QUIET_UNITS.includes(u)));
    expect(own([shared], { head: { [shared]: 'export const x = process.platform === "darwin";\n' } }).units).toEqual([...ON_GITHUB]);
  });
  test("they are units of the matrix, and none of the areas an own run never leaves out", () => {
    for (const u of QUIET_UNITS) expect(ON_GITHUB).toContain(u);
    for (const u of ["chain", "host", "cards", "reopen", "browser", "computers", "plugin-app", "archive"]) expect(QUIET_UNITS).not.toContain(u);
  });
});

describe("rule 4: the Windows fence's arm64 job", () => {
  const names = { head: { "packages/core/src/sessions/store.ts": 'export const w = process.platform === "win32";\n' } };
  test("a core file that only names Windows in its text runs the x64 unit tests alone", () => {
    const p = own(["packages/core/src/sessions/store.ts"], names);
    expect(fence(p)).toEqual([1, 0]);
    expect(p.said).toContain("the Windows fence's arm64 job (no Windows source changed; its x64 twin ran)");
  });
  test("a Windows source, by its place or its name, or the lane's word, runs it", () => {
    for (const f of ["packages/core/src/secrets/store.ts", "packages/core/src/platform/win-acl.ts", "packages/core/src/shell/win-shell.ts"]) expect([f, fence(own([f], { head: { [f]: 'export const w = "win32";\n' } }))[0]! >= 2]).toEqual([f, true]);
    expect(own(["packages/core/src/sessions/store.ts"], { ...names, force: ["windows"] }).own.outputs.windows_arm).toBe(true);
  });
});

describe("rule 5: a test named for another system", () => {
  const LINUX = "packages/core/test/fence/names-pty.linux.test.ts", DARWIN = "packages/core/test/fence/x.darwin.test.ts", ANY = "packages/core/test/fence/fenced-process.test.ts";
  test("a changed *.linux or *.darwin test calls for no Windows job, whatever its text says, and the run says so", () => {
    for (const f of [LINUX, DARWIN]) {
      const p = own([f], { head: { [f]: 'export const here = process.platform === "win32" || process.platform === "darwin";\n' } });
      expect([f, fence(p), p.own.left.length]).toEqual([f, [0, 0], 1]);
      expect(p.said).toContain(`the Windows fence's jobs (${f} is by its name a test of another system alone)`);
    }
    // each still runs at home: Linux's on Linux and on no Mac, the Mac's on a Mac
    expect([own([LINUX]).own.areas.corelinux, checks(own([LINUX]), "macos"), checks(own([DARWIN]), "macos") > 0]).toEqual([true, 0, true]);
  });
  test("anything else in the change that calls for Windows keeps its jobs, and so does the lane's word", () => {
    for (const other of [ANY, FENCE, APPROVALS, "packages/core/src/secrets/store.ts"]) expect([other, fence(own([LINUX, other]))]).toEqual([other, fence(own([other]))]);
    expect(fence(own([LINUX, FENCE]))).toEqual([21, 4]);
    expect([fence(own([LINUX], { force: ["windows"] })), own([LINUX], { force: ["windows"] }).own.left]).toEqual([fence(own([ANY])), []]);
    expect(fence(own([ANY]))[0]).toBeGreaterThan(20);
  });
  test("no Windows job runs such a file, and no Mac job a Linux one: what makes the rule safe", () => {
    const files = [...tracked(root).files].filter((f) => OTHER_SYSTEMS_TEST.test(f)), steps = workflowTests(root);
    expect(files.length).toBeGreaterThan(50);
    const taken = (f: string, os: "windows" | "macos") => steps.filter((s) => s.os.includes(os) && (s.exact.includes(f) || s.prefixes.some((p) => (p.includes("*") ? matches(f, p) : f.startsWith(p))))).map((s) => s.job);
    // the steps that name their files (windows-fence.yml), and the end-to-end jobs' own list
    for (const f of files) expect([f, taken(f, "windows"), f.endsWith(".linux.test.ts") ? taken(f, "macos") : []]).toEqual([f, [], []]);
    for (const f of FENCE_FILES) expect(OTHER_SYSTEMS_TEST.test(f.path)).toBe(false);
    // The scripts that pick a Windows job's files themselves (scripts/workspaces.ts, scripts/ci/link-tests.ts) take every test of their folders: none stands there.
    for (const f of files) expect([f, /^(?:packages\/core|scripts)\//.test(f) && !f.startsWith("packages/core/src/links/")]).toEqual([f, true]);
  });
});

test("the merge queue, a scoped run and the all-day run start every one of them", () => {
  expect(fence(planForFiles(["packages/core/test/fence/names-pty.linux.test.ts"]))[0]).toBeGreaterThan(0);
  for (const files of [[APPROVALS], [LOCK], ["scripts/acceptance/ui-steps.ts"]]) {
    const p = planForFiles(files);
    if (files[0] !== "scripts/acceptance/ui-steps.ts") expect([files[0], fence(p)]).toEqual([files[0], [21, 4]]);
    else expect(p.jobs.find((j) => j.id === "acceptance-linux")!.checks).toBe(ON_GITHUB.length);
  }
});
