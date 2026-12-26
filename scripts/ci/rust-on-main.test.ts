// The Rust libraries main keeps for every branch (rust-on-main.yml): a job finds an entry only when it asks with main's name, folders, toolchain and
// variables, and nothing but main writes one. What differs is no error on GitHub, only a silent miss, so both sides are held together here.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { linkBuildEnv } from "../build-packages";

const dir = join(import.meta.dir, "../../.github/workflows");
type Row = Record<string, string>;
type Step = { name?: string; uses?: string; run?: string; if?: string; with?: Record<string, string | boolean> };
type Job = { "runs-on": string; if?: string; env?: Row; permissions?: Row; strategy?: { matrix?: { include?: Row[]; runner?: string[] } | string }; steps?: Step[] };
type Workflow = { env?: Row; permissions?: Row; jobs: Record<string, Job> };
const read = (f: string) => Bun.YAML.parse(readFileSync(join(dir, f), "utf8")) as Workflow;

const system = (runner: string) => (runner.startsWith("windows") ? "windows" : runner.startsWith("ubuntu") ? (runner.endsWith("-arm") ? "linux-arm64" : "linux-x64") : "mac");
const folders = (s: unknown) => String(s).trim().split("\n").map((x) => x.trim());
/** What the action counts into its key, as a workflow or a job sets it. */
const keyed = (w: Workflow, j: Job) => Object.fromEntries(Object.entries({ ...w.env, ...j.env }).filter(([k]) => /^(CARGO|CC|CFLAGS|CXX|CMAKE|RUST)/.test(k)).sort());
const rows = (j: Job): Row[] => {
  const m = typeof j.strategy?.matrix === "object" ? j.strategy.matrix : {};
  return j["runs-on"].includes("matrix.runner") ? (m.include ?? m.runner!.map((runner) => ({ runner }))) : [{ runner: j["runs-on"] }];
};

const MAIN = "rust-on-main.yml";
const main = read(MAIN), writer = main.jobs.libraries!;
const writes = writer.steps!.find((s) => s.uses?.startsWith("Swatinem/rust-cache@"))!;
const kept = new Map(rows(writer).map((r) => [`on-main-${r.keeps} ${system(r.runner!)}`, { runner: r.runner!, folders: folders(r.folders) }]));

const steps = readdirSync(dir).filter((f) => f.endsWith(".yml") && f !== MAIN).flatMap((f) => {
  const w = read(f);
  return Object.entries(w.jobs).flatMap(([id, job]) => (job.steps ?? []).filter((s) => s.uses?.startsWith("Swatinem/rust-cache@")).map((step) => ({ at: `${f}:${id}`, f, w, job, step })));
});
const readers = steps.filter((s) => String(s.step.with?.["shared-key"]).startsWith("on-main-"));

test("every job that reads an entry asks for it exactly as main writes it, and writes none itself", () => {
  const read = new Set<string>();
  for (const { at, w, job, step } of readers) {
    expect([at, step.uses, step.with!["save-if"], keyed(w, job)]).toEqual([at, writes.uses!, false, keyed(main, writer)]);
    expect([at, job.steps!.filter((s) => s.uses?.startsWith("dtolnay/rust-toolchain@")).map((s) => s.with!.toolchain)]).toEqual([at, ["${{ env.RUST_TOOLCHAIN }}"]]);
    for (const r of rows(job)) {
      const name = `${step.with!["shared-key"]} ${system(r.runner!)}`, entry = kept.get(name);
      const asked = step.with!.workspaces === "${{ matrix.folders }}" ? r.folders : step.with!.workspaces;
      expect([at, name, folders(asked)]).toEqual([at, name, entry?.folders ?? ["(main keeps no such entry)"]]);
      // The iPhone's entries are made for one image each, whose name they carry.
      if (name.startsWith("on-main-phone-ios-")) expect([at, r.runner!, name]).toEqual([at, entry!.runner, `on-main-phone-ios-${r.runner} mac`]);
      read.add(name);
    }
  }
  expect([...read].sort()).toEqual([...kept.keys()].sort()); // and main keeps none that nobody reads
});

test("both Android jobs that build the phone core read the same two entries, and build it for the ABIs main built", () => {
  const command = (j: Job) => j.steps!.flatMap((s) => s.run?.match(/cargo ndk .*/g) ?? []).map((c) => c.replace(/ -o \S+/, ""));
  const mains = command(writer);
  expect(mains).toHaveLength(1);
  for (const at of ["android-engine.yml:emulator", "phone-core.yml:android"]) {
    const here = readers.filter((r) => r.at === at);
    expect([at, here.map((r) => r.step.with!["shared-key"])]).toEqual([at, ["on-main-link", "on-main-phone-android"]]);
    expect([at, command(here[0]!.job)]).toEqual([at, mains]);
  }
});

test("what still has a Rust cache of its own: the editors' builds and an old spike, nothing in the gate", () => {
  expect([...new Set(steps.filter((s) => !readers.includes(s)).map((s) => s.f))].sort()).toEqual(["craft-build.yml", "picture-craft.yml", "spike-s1.yml"]);
});

test("main alone writes the entries, with no secret and no right but reading", () => {
  expect(writer.if).toBe("github.ref == 'refs/heads/main'");
  expect([main.permissions, writer.permissions, main.jobs.entries!.permissions]).toEqual([{ contents: "read" }, undefined, { actions: "read" }]);
  expect(readFileSync(join(dir, MAIN), "utf8")).not.toContain("secrets.");
});

test("the shipped entries are built with the flags of linkBuildEnv, on every system", () => {
  const run = writer.steps!.find((s) => s.name === "What is shipped, with its flags")!.run!;
  const list = run.match(/const flags = (\[[\s\S]*?\n\s*\]);/)![1]!;
  for (const [platform, HOME, root] of [["linux", "/home/r", "/w/moss"], ["darwin", "/Users/r", "/w/moss"], ["win32", "C:\\Users\\r", "D:\\a\\moss"]] as const) {
    const CARGO_HOME = `${HOME}/.cargo`;
    const flags = new Function("process", "HOME", "USERPROFILE", "CARGO_HOME", `return ${list}`)({ platform, cwd: () => root }, HOME, undefined, CARGO_HOME) as string[];
    expect(flags).toEqual(linkBuildEnv({ HOME, CARGO_HOME }, root, platform).CARGO_ENCODED_RUSTFLAGS!.split("\x1f"));
  }
});
