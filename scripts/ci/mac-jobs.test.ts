// What a lane's own run leaves off the Macs (scripts/ci/mac-jobs.ts), and that nothing disappears by it: every unit and job it leaves out runs on Linux in the
// same run where it has a Linux leg, and on a Mac in every run that is not an own run (scripts/ci/plan-golden.json holds those to what they were).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { areasFor, CI_AREA_NAMES, QUIET_UNITS, type ReadFile } from "../ci-changes";
import { readStepMap } from "./acceptance-scope";
import { ON_GITHUB } from "./acceptance-units";
import { changedJobs, lockBringsNothing, MAC_OFF, macLine, macReach, STANDING_MAC_UNITS } from "./mac-jobs";
import { fullInclude, planFor, planForFiles, planForOwn, readWorkflow } from "./plan";

const CI = ".github/workflows/ci.yml";
const root = join(import.meta.dir, "..", "..");
const ciText = readFileSync(join(root, CI), "utf8");
type T = Record<string, string>;
const own = (files: string[], o: { base?: T; head?: T; force?: string[]; units?: string[] } = {}) => {
  const text = (t: T | undefined) => (p: string) => t?.[p] ?? "export const x = 1;\n";
  const read: ReadFile = text(o.head);
  return planForOwn(files, { read, texts: { base: text(o.base), head: text(o.head) }, ...(o.force !== undefined ? { force: o.force } : {}), ...(o.units !== undefined ? { units: o.units } : {}) });
};
const job = (p: { jobs: Array<{ id: string; checks: number; macos: number }> }, id: string) => p.jobs.find((j) => j.id === id);
const edited = (from: string, to: string) => { expect(ciText.split(from).length, from).toBeGreaterThan(1); return { base: { [CI]: ciText }, head: { [CI]: ciText.replace(from, to) } }; };

describe("the acceptance units on Macs", () => {
  test("a change to the shared harness runs every unit but the quiet ones on Linux (own-left.test.ts) and the standing ones on Macs; a line of it that names macOS runs every one on both", () => {
    const f = "scripts/acceptance/ui-steps.ts";
    const p = own([f], { base: { [f]: "const a = 1;\n" }, head: { [f]: "const a = 2;\n" } });
    expect(job(p, "acceptance-linux")!.checks).toBe(ON_GITHUB.length - QUIET_UNITS.length);
    expect(p.own.mac.units).toEqual(ON_GITHUB.filter((u) => STANDING_MAC_UNITS.includes(u)));
    expect(job(p, "acceptance")!.macos).toBe(STANDING_MAC_UNITS.length);
    const mac = own([f], { base: { [f]: "const a = 1;\n" }, head: { [f]: 'const a = process.platform === "darwin" ? 2 : 1;\n' } });
    expect([job(mac, "acceptance")!.macos, job(mac, "acceptance-linux")!.checks]).toEqual([ON_GITHUB.length, ON_GITHUB.length]);
    // the same word in a line the change leaves alone does not
    const old = 'const b = process.platform === "darwin";\n';
    expect(job(own([f], { base: { [f]: `const a = 1;\n${old}` }, head: { [f]: `const a = 2;\n${old}` } }), "acceptance")!.macos).toBe(STANDING_MAC_UNITS.length);
  });

  test("a unit's own step file, and a unit the lane names, run on a Mac as well as on Linux", () => {
    const p = own(["scripts/acceptance/computers-step.ts"]);
    // (helpers use this file too, so every unit but the quiet ones runs, and its own unit is on a Mac beside the standing ones)
    expect(p.own.mac.units).toEqual(ON_GITHUB.filter((u) => u === "computers" || STANDING_MAC_UNITS.includes(u)));
    expect([job(p, "acceptance-packaged")!.macos, job(p, "acceptance-linux")!.checks]).toEqual([1, ON_GITHUB.length - QUIET_UNITS.length]);
    // a step file no helper uses selects its unit alone, on both
    const map = readStepMap(root);
    const [file, units] = [...map.byFile].find(([, u]) => u.length < 4 && u.every((x) => ON_GITHUB.includes(x)))!;
    const alone = own([file]);
    expect([alone.units.slice().sort(), alone.own.mac.units.slice().sort()]).toEqual([[...units], [...units]]);
    for (const [f, u] of map.rowsOf) for (const x of u.filter((y) => ON_GITHUB.includes(y))) expect([f, own([f]).own.mac.units.includes(x)]).toEqual([f, true]);
    const named = own(["packages/core/src/sessions/store.ts"], { units: ["cards"] });
    expect([named.own.mac.units, job(named, "acceptance")!.macos, job(named, "acceptance-linux")!.checks]).toEqual([["cards"], 1, 1]);
  });

  test("the standing units are units of the matrix, chain and window-1 among them", () => {
    for (const u of STANDING_MAC_UNITS) expect(ON_GITHUB).toContain(u);
    expect(STANDING_MAC_UNITS).toEqual(expect.arrayContaining(["chain", "window-1"]));
  });
});

describe("CI's own definition, a selection script or a lockfile", () => {
  const macs = (p: { jobs: Array<{ id: string; macos: number }> }) => p.jobs.filter((j) => j.macos > 0).map((j) => [j.id, j.macos]);
  const LINUX = ["acceptance-linux", "packages", "gallery", "link", "scripts", "cli-linux", "typecheck"];

  test("everything still runs on Linux, and on Windows all but the installed suites (own-left.test.ts); on Macs only the jobs whose definition changed", () => {
    const gallery = own([CI], edited("name: gallery ${{ matrix.shard }} of 10", "name: gallery ${{ matrix.shard }} of ten"));
    expect(gallery.own.mode).toBe("full");
    // (the parity rows' macOS leg, a minute long, is all that is left)
    expect(macs(gallery)).toEqual([["parity-mac", 1]]);
    const scoped = planForFiles([CI]);
    expect(job(gallery, "core-linux-own")!.checks).toBe(job(scoped, "core-linux")!.checks);
    for (const id of LINUX) expect([id, job(gallery, ["typecheck", "scripts"].includes(id) ? id + "-own" : id)!.checks]).toEqual([id, job(scoped, id)!.checks]);
    expect([gallery.windows, gallery.own.left.length]).toEqual([scoped.windows - 23, 2]);
    const installers = own([CI], edited('what: "dmg, zip"', 'what: "dmg and zip"'));
    expect(macs(installers)).toEqual([["installers", 1], ["parity-mac", 1]]);
    const acceptance = own([CI], edited("name: acceptance · ${{ matrix.unit }}", "name: acceptance: ${{ matrix.unit }}".replace(": $", " - $")));
    expect(job(acceptance, "acceptance")!.macos).toBe(STANDING_MAC_UNITS.length);
    const macos = own([CI], edited("name: macOS (core, cli, scripts, verify, link)", "name: macOS (core, cli, scripts, verify and link)"));
    expect(job(macos, "macos")!.macos).toBe(3);
    // The machine's two halves on a Mac: an edit of the apps' own starts it alone, one of the steps they share starts both.
    const half = own([CI], edited("name: ${{ matrix.target }} (app)", "name: ${{ matrix.target }} (the apps)"));
    expect(macs(half)).toEqual([["machine-app-mac", 1], ["parity-mac", 1]]);
    expect(macs(own([CI], edited("run: bun scripts/workspaces.ts run test", "run: bun scripts/workspaces.ts  run test")))).toEqual([["machine", 1], ["machine-app-mac", 1], ["parity-mac", 1]]);
  });

  test("what every job shares changed, or the texts can't be compared: every Mac job, as before", () => {
    const all = planForFiles([CI]).macos;
    expect(all).toBeGreaterThan(30);
    expect(own([CI], edited("RUST_TOOLCHAIN: 1.99.1", "RUST_TOOLCHAIN: 1.99.2")).macos).toBe(all);
    // the `changes` job steers every other one: what an edit of it does to them is not read off its text
    expect(own([CI], edited("mac_off: ${{ steps.areas.outputs.mac_off }}", "mac_off: ${{ steps.areas.outputs.macs_off }}")).macos).toBe(all);
    expect(planForOwn([CI], { read: () => ciText }).macos).toBe(all);
    expect(own([".bun-version"], { base: { ".bun-version": "1" }, head: { ".bun-version": "2" } }).macos).toBe(planForFiles([".bun-version"]).macos);
    expect(own(["brand-new-top/x.ts"]).macos).toBe(planForFiles(["brand-new-top/x.ts"]).macos);
  });

  test("a selection script takes no Mac but the parity rows'; the rest of the same diff takes what it would alone", () => {
    expect(macs(own(["scripts/ci/plan.ts"]))).toEqual([["parity-mac", 1]]);
    const f = "packages/core/test/platform/keychain.darwin.test.ts";
    expect(job(own(["scripts/ci/plan.ts", f]), "macos")!.macos).toBeGreaterThan(0);
    expect(job(own(["scripts/ci/plan.ts", "scripts/build-daemon.ts"]), "sealed-core")!.macos).toBe(1);
  });

  test("a lockfile that brings no new package takes no Mac but the parity rows'; a new or bumped one, or a changed setting, takes every Mac job", () => {
    const lock = (packages: string, more = "") => `{\n  "lockfileVersion": 1,${more}\n  "workspaces": { "": { "name": "x", }, },\n  "packages": {\n${packages}\n  }\n}\n`;
    const a = '    "react": ["react@19.0.0", "", {}, "sha512-a"],\n    "zod": ["zod@4.0.0", "", {}, "sha512-b"],';
    expect(lockBringsNothing(lock(a), lock('    "react": ["react@19.0.0", "", {}, "sha512-a"],'))).toBe(true);
    expect(lockBringsNothing(lock(a), lock(`${a}\n    "@waifucave/x": ["@waifucave/x@workspace:plugins/x"],`))).toBe(true);
    expect(lockBringsNothing(lock(a), lock(a.replaceAll("4.0.0", "4.0.1")))).toBe(false);
    expect(lockBringsNothing(lock(a), lock(`${a}\n    "node-pty": ["node-pty@1.0.0", "", {}, "sha512-c"],`))).toBe(false);
    expect(lockBringsNothing(lock(a), lock(a, '\n  "trustedDependencies": ["node-pty"],'))).toBe(false);
    expect(lockBringsNothing(lock(a), "not a lock")).toBe(false);
    // the repo's own lock is read (a parse that failed would keep every Mac job for ever, unseen)
    const real = readFileSync(join(root, "bun.lock"), "utf8");
    expect(lockBringsNothing(real, real)).toBe(true);
    const files = ["bun.lock", "pnpm-lock.yaml"];
    expect(macs(own(files, { base: { "bun.lock": lock(a) }, head: { "bun.lock": lock('    "react": ["react@19.0.0", "", {}, "sha512-a"],') } }))).toEqual([["parity-mac", 1]]);
    expect(own(files, { base: { "bun.lock": lock(a) }, head: { "bun.lock": lock(a.replaceAll("19.0.0", "19.0.1")) } }).macos).toBe(planForFiles(files).macos);
  });

  test("a job's definition is compared as it is read: a comment or an anchor's place changes nothing", () => {
    expect([...changedJobs(ciText, `# a new comment\n${ciText}`)!]).toEqual([]);
    expect(changedJobs(ciText, "jobs: [")).toBeUndefined();
    expect(macReach(["package.json"], { base: () => "{}", head: () => "{ }" })).toBeUndefined();
  });
});

describe("the Mac jobs beside the units", () => {
  test("a core file that names macOS takes one Mac, and that one leg runs every part the three do but the link's", () => {
    const f = "packages/core/src/sessions/store.ts";
    const p = own([f], { head: { [f]: 'if (process.platform === "darwin") {}\n' } });
    expect(p.macos).toBe(1);
    const include = String((readWorkflow().jobs.macos as { strategy: { matrix: { include: string } } }).strategy.matrix.include);
    const one = (JSON.parse(/&& '(\[[^']*\])'/.exec(include)![1]!) as Array<{ shard: number; of: number; parts: string }>);
    expect(one.map((l) => [l.shard, l.of])).toEqual([[1, 1]]);
    const parts = (l: Array<{ parts?: unknown }>) => [...new Set(l.flatMap((x) => String(x.parts).split(" ")))].sort();
    expect(parts(one)).toEqual(parts(fullInclude(include)).filter((x) => x !== "link"));
  });

  test("each half of the machine's Mac leg runs for its own: the apps' for their build's sources, the other for a workspace file that names macOS, neither for one that names Windows alone", () => {
    const f = "apps/desktop/src/main/index.ts";
    expect(job(own([f], { head: { [f]: "if (isMac) {}\n" } }), "machine")!.macos).toBe(1);
    const win = job(own([f], { head: { [f]: "if (isWindows) {}\n" } }), "machine")!;
    expect([win.checks, win.macos]).toEqual([2, 0]);
    const build = own(["apps/moss/electron-builder.yml"]);
    expect([job(build, "machine")!.macos, job(build, "machine-app-mac")!.macos]).toEqual([0, 1]);
    // The daemon's build has no app in it, and what a leg of both had is had by the two: no Mac is taken for a half with nothing to do.
    const daemon = own(["scripts/build-daemon.ts"]);
    expect([job(daemon, "machine")!.macos, job(daemon, "machine-app-mac")?.macos]).toEqual([1, daemon.own.areas.app ? 1 : undefined]);
    const both = own([f, "apps/moss/electron-builder.yml"], { head: { [f]: "if (isMac) {}\n" } });
    expect([job(both, "machine")!.macos, job(both, "machine-app-mac")!.macos]).toEqual([1, 1]);
  });

  test("an area the lane names keeps its Mac job", () => {
    const f = "packages/core/src/sessions/store.ts";
    expect(job(own([f], { force: ["installers"] }), "installers")!.macos).toBe(1);
    expect(job(own([f], { force: ["daemon"] }), "sealed-core")!.macos).toBe(1);
    expect(job(own([f], { force: ["app"] }), "machine-app-mac")!.macos).toBe(1);
  });
});

test("no job or unit is lost: a full run takes every unit on Macs and on Linux, and each job's whole matrix", () => {
  const areas = Object.fromEntries(CI_AREA_NAMES.map((a) => [a, true])) as ReturnType<typeof areasFor>;
  const p = planFor(areas, ON_GITHUB, "merge_group");
  expect([job(p, "acceptance")!.macos, job(p, "acceptance-linux")!.checks]).toEqual([ON_GITHUB.length, ON_GITHUB.length]);
  for (const [id, n] of [["machine", 1], ["machine-app-mac", 1], ["sealed-core", 1], ["installers", 1], ["macos", 3], ["mount-tests", 1], ["acceptance-packaged", 1]] as const) expect([id, job(p, id)!.macos]).toEqual([id, n]);
});

// What the Mac's one job ran in 45 of its 50 minutes (2027-01-02), its two halves run: every step of it is in one of them, and in one alone.
test("the machine's two Mac halves have every part of the machine job between them, none twice, and both gates ask for both", () => {
  const jobs = readWorkflow().jobs as Record<string, { needs?: string[]; env?: Record<string, string>; steps?: unknown[]; strategy?: { matrix?: { include?: unknown } } }>;
  const whole = (id: string) => fullInclude(jobs[id]!.strategy!.matrix!.include) as Array<{ target: string; parts: string }>;
  const mac = [...whole("machine"), ...whole("machine-app-mac")].filter((l) => l.target === "darwin-arm64").map((l) => l.parts.split(", "));
  const others = [...whole("machine"), ...whole("machine-windows")].filter((l) => l.target !== "darwin-arm64");
  expect(others.map((l) => [l.target, l.parts])).toEqual(["linux-x64", "linux-arm64", "windows-x64"].map((t) => [t, "workspaces, daemon, app"]));
  expect(mac).toEqual([["workspaces", "daemon"], ["app"]]);
  expect(mac.flat()).toEqual(others[0]!.parts.split(", "));
  // The same steps under each id, each part's switched by the leg's own list.
  for (const id of ["machine-app-mac", "machine-windows"]) expect([jobs[id]!.steps, jobs[id]!.env]).toEqual([jobs.machine!.steps, jobs.machine!.env]);
  for (const [name, part] of [["WORKSPACES", "workspaces"], ["DAEMON", "daemon"], ["APP", "app"]] as const) expect(jobs.machine!.env![name]).toBe(`\${{ contains(matrix.parts, '${part}') && needs.changes.outputs.${part} }}`);
  for (const gate of ["gate", "lane-gate"]) expect(jobs[gate]!.needs).toEqual(expect.arrayContaining(["machine", "machine-app-mac"]));
  // ci.yml looks for a name anywhere in the list of what is left out.
  for (const a of MAC_OFF) for (const b of MAC_OFF) if (a !== b) expect([a, b, a.includes(b)]).toEqual([a, b, false]);
});

test("the run says what it left off the Macs, in one line", () => {
  expect(macLine(["chain", "window-1"], ["macos-legs"])).toBe(`${ON_GITHUB.length - 2} acceptance units on Macs not run here; the all-day run has them`);
  expect(macLine(ON_GITHUB, [])).toBe("nothing was left off the Macs");
  expect(macLine([], ["machine", "app-half", "installers"])).toContain("nor the workspaces' tests and the engine's build on a Mac, the Mac build and its window test, the Mac installer; the all-day run has them");
});
