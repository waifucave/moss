// scripts/ci/plan.ts: what a run of ci.yml starts for a change.
import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { acceptanceUnits, areasFor, CI_AREA_NAMES, ownScopeOf, queueAreasFor, TIP_AREAS, type CiArea, type ReadFile } from "../ci-changes";
import { ON_GITHUB } from "./acceptance-units";
import { allReads, asChange, ROOT, tracked } from "./test-reads";
import { coreReadsTests, evaluate, ownTests, planFor, planForFiles, planForOwn, readWorkflow } from "./plan";
import { TARGETS } from "./full-run";

const ids = (files: string[] | undefined, event: "workflow_dispatch" | "push" | "pull_request" | "merge_group" = "workflow_dispatch", only = "all"): string[] =>
  planForFiles(files, event, only).jobs.map((j) => j.id);

describe("evaluate: the forms ci.yml's job conditions use", () => {
  const ctx = (event: "push" | "workflow_dispatch" | "pull_request", only = "all", areas: Record<string, boolean | string> = {}) => ({ event, only, areas });

  test("events, the manual input, areas, and/or with parentheses, always()", () => {
    expect(evaluate("github.event_name != 'pull_request' && (needs.changes.outputs.core == 'true' || needs.changes.outputs.cli == 'true')", ctx("push", "all", { cli: "true" }))).toBe(true);
    expect(evaluate("github.event_name != 'pull_request' && (needs.changes.outputs.core == 'true' || needs.changes.outputs.cli == 'true')", ctx("pull_request", "all", { cli: "true" }))).toBe(false);
    expect(evaluate("github.event_name != 'pull_request' && (needs.changes.outputs.core == 'true' || needs.changes.outputs.cli == 'true')", ctx("push", "all", {}))).toBe(false);
    expect(evaluate("(github.event_name == 'push' || github.event_name == 'workflow_dispatch') && github.event.inputs.only != 'acceptance-linux'", ctx("workflow_dispatch", "acceptance-linux"))).toBe(false);
    expect(evaluate("(github.event_name == 'push' || github.event_name == 'workflow_dispatch') && github.event.inputs.only != 'acceptance-linux'", ctx("push", "acceptance-linux"))).toBe(true);
    expect(evaluate("${{ always() && (github.event_name == 'push') }}", ctx("push"))).toBe(true);
    expect(evaluate(undefined, ctx("push"))).toBe(true);
  });

  test("a form it does not know throws, so a new kind of condition fails a test instead of running or skipping a job unseen", () => {
    expect(() => evaluate("contains(github.ref, 'x')", ctx("push"))).toThrow();
    expect(() => evaluate("github.actor == 'x'", ctx("push"))).toThrow();
  });
});

describe("planFor: the checks and macOS runners a run starts", () => {
  test("every area on a push: one macOS job per unit of the acceptance, the machine's two halves, the sealed core's, the core's three legs and the installers'", () => {
    const p = planForFiles(undefined, "push");
    expect(p.jobs.find((j) => j.id === "acceptance")!.checks).toBe(ON_GITHUB.length);
    expect(p.jobs.find((j) => j.id === "macos")!.macos).toBe(3);
    for (const half of ["machine", "machine-app-mac"]) expect([half, p.jobs.find((j) => j.id === half)!.macos]).toEqual([half, 1]);
    expect(p.jobs.find((j) => j.id === "acceptance-packaged")!.macos).toBe(1);
    // ...and the computers unit's packaged form, its own macOS job, and the mount helper's `go test` leg.
    // ...and the parity rows' macOS leg.
    expect(p.macos).toBe(ON_GITHUB.length + 3 + 2 + 1 + 1 + 1 + 1 + 1);
    // A push takes the Linux acceptance and the computers unit on Windows (two jobs), and none of the dispatch-only jobs.
    for (const id of ["acceptance-linux", "acceptance-linux-packaged", "computers-windows", "computers-windows-packaged"]) expect(p.jobs.map((j) => j.id)).toContain(id);
    for (const id of ["acceptance-windows", "swift", "swift-cowork-launcher", "libkrun-queue"]) expect(p.skipped).toContain(id);
  });

  test("a manual run of everything is a push's: the parked Swift kits and Cowork stay out; --parked adds them", () => {
    const push = ids(undefined, "push");
    const dispatch = ids(undefined, "workflow_dispatch");
    expect(dispatch.filter((id) => !push.includes(id)).sort()).toEqual([]); // (the Windows acceptance runs only with `--only acceptance-windows` and nightly, until it is green)
    const parked = planForFiles(undefined, "workflow_dispatch", "all", undefined, "all").jobs.map((j) => j.id);
    expect(parked.filter((id) => !push.includes(id)).sort()).toEqual(["libkrun-queue", "preview-device", "swift", "swift-cowork-launcher"]);
    // ... and the lane's own diff does it (what `lane start --all` sends): the host's folder runs the host's job and not Cowork's.
    const own = planForFiles(undefined, "workflow_dispatch", "all", undefined, ["apple/ComputerUse/WinterBrowserHost/Sources/Host.swift"]).jobs.map((j) => j.id);
    expect(own).toContain("swift");
    expect(own).not.toContain("swift-cowork-launcher");
    expect(planForFiles(undefined, "workflow_dispatch").jobs.find((j) => j.id === "acceptance-linux")!.checks).toBe(ON_GITHUB.length);
  });
    // Windows acceptance: only when asked, and then nothing else of the acceptance runs.
    const win = planForFiles(undefined, "workflow_dispatch", "acceptance-windows").jobs.map((j) => j.id);
    expect(win).toContain("acceptance-windows");
    for (const id of ["acceptance", "acceptance-linux"]) expect(win).not.toContain(id);
    expect(planForFiles(undefined, "workflow_dispatch", "acceptance-windows").jobs.find((j) => j.id === "acceptance-windows")!.checks).toBe(ON_GITHUB.length);
    for (const only of ["all", "acceptance", "acceptance-linux"]) expect(planForFiles(undefined, "workflow_dispatch", only).jobs.map((j) => j.id)).not.toContain("acceptance-windows");

  test("the device preview job: two macOS runners, an iPad's and an iPhone's, for `only=preview-device` (and for a scoped run that changes the plugin), never a push's", () => {
    const none = Object.fromEntries(CI_AREA_NAMES.map((a) => [a, false])) as Record<CiArea, boolean>;
    const only = planFor(none, [], "workflow_dispatch", "preview-device");
    expect(only.jobs.find((j) => j.id === "preview-device")).toMatchObject({ checks: 2, macos: 2 });
    expect(only.macos).toBe(2);
    expect(only.jobs.map((j) => j.id)).not.toContain("acceptance");
    expect(planFor({ ...none, previewdevice: true }, [], "workflow_dispatch", "all").jobs.map((j) => j.id)).toContain("preview-device");
    expect(planFor(none, [], "workflow_dispatch", "all").jobs.map((j) => j.id)).not.toContain("preview-device");
    expect(planFor({ ...none, previewdevice: true }, [], "push", "all").jobs.map((j) => j.id)).not.toContain("preview-device");
    expect(planForFiles(["plugins/preview/host/index.ts"]).jobs.map((j) => j.id)).toContain("preview-device");
  });

  test("acceptance-upgrade runs only when named", () => {
    const has = (p: { jobs: { id: string }[] }): boolean => p.jobs.some((j) => j.id === "acceptance-upgrade");
    // Named: a macOS runner for each of its two old builds, and none of the acceptance matrices beside it.
    const named = planForFiles(undefined, "workflow_dispatch", "acceptance-upgrade");
    expect(named.jobs.find((j) => j.id === "acceptance-upgrade")).toMatchObject({ checks: 2, macos: 2 });
    for (const id of ["acceptance", "acceptance-packaged", "acceptance-linux", "acceptance-linux-packaged", "acceptance-windows"]) expect([id, named.jobs.some((j) => j.id === id)]).toEqual([id, false]);
    // Not named: every other `only`, a full, scoped or own run, a push, a pull request and a merge-queue group never start it.
    const ci = Bun.YAML.parse(readFileSync(join(import.meta.dir, "..", "..", ".github", "workflows", "ci.yml"), "utf8")) as { on: { workflow_dispatch: { inputs: { only: { options: string[] } } } } };
    const others = ci.on.workflow_dispatch.inputs.only.options.filter((o) => o !== "acceptance-upgrade");
    expect(others).toContain("all");
    for (const only of others) expect([only, has(planForFiles(undefined, "workflow_dispatch", only, undefined, "all"))]).toEqual([only, false]);
    expect(has(planForFiles(["scripts/acceptance/upgrade-kept-step.ts"], "workflow_dispatch"))).toBe(false);
    expect(has(planForOwn(["scripts/acceptance/upgrade-kept-step.ts"], { parked: "all" }))).toBe(false);
    for (const event of ["push", "pull_request", "merge_group"] as const) expect([event, has(planForFiles(undefined, event))]).toEqual([event, false]);
    // The all-day workflow dispatches its own list of runs, and this is not one of them.
    expect(JSON.stringify(TARGETS)).not.toContain("acceptance-upgrade");
  });

  test("a document starts the names-and-layout check and the gates, and no runner but Linux's", () => {
    const p = planForFiles(["docs/moss-spec.md"]);
    expect(p.jobs.map((j) => j.id)).toEqual(["changes", "names", "lane-gate", "gate"]);
    expect(p.macos).toBe(0);
  });

  test("the iPhone apps and the phone core start no macOS job and no desktop acceptance", () => {
    for (const files of [["apps/ios/project.yml"], ["apps/ios/Packages/MossPhoneKit/Package.swift"], ["native/phone-core/src/lib.rs"]]) {
      const p = planForFiles(files);
      expect(p.macos, files.join()).toBe(0);
      expect(p.jobs.map((j) => j.id), files.join()).not.toContain("acceptance");
      expect(p.jobs.map((j) => j.id), files.join()).not.toContain("machine");
      expect(p.checks, files.join()).toBeLessThanOrEqual(6);
    }
  });

  test("a CI script or the acceptance harness's test takes none of the scripts' own macOS legs, but the core's Linux shards (its scans walk scripts/) and the parity rows with them; one unit's step file starts that unit", () => {
    expect(areasFor(["scripts/ci/weston.sh"]).scriptsmac).toBe(false);
    expect(areasFor(["scripts/acceptance/sealed-press.test.ts"]).scriptsmac).toBe(false);
    // the core's Linux shards walk scripts/ (its daemon-spawn pin reads every script); no macOS leg of the core does (the one Mac is the parity rows' leg, a minute long)
    for (const f of ["scripts/ci/weston.sh", "scripts/acceptance/sealed-press.test.ts"]) expect(planForFiles([f]).jobs.filter((j) => j.macos > 0).map((j) => [j.id, j.macos])).toEqual([["parity", 1]]);
    // ...except the one file the workspaces' file-log test loads (the evidence list, which the driver loads too): the workspaces' macOS leg
    // and every acceptance unit's (the 30 units, the computers unit's packaged form and that one leg; the parity rows' leg besides)
    const evidence = planForFiles(["scripts/acceptance/evidence-lines.ts"]);
    expect(evidence.units.length).toBe(30);
    expect(evidence.macos).toBe(33);
    const p = planForFiles(["scripts/acceptance/canvas-step.ts"]);
    expect(p.jobs.find((j) => j.id === "acceptance")!.checks).toBe(1);
    expect(p.jobs.filter((j) => j.macos > 0).map((j) => [j.id, j.macos])).toEqual([["parity", 1], ["acceptance", 1]]);
    expect(p.units).toEqual(["canvas"]);
    // The Linux acceptance takes the same one unit.
    expect(p.jobs.find((j) => j.id === "acceptance-linux")!.checks).toBe(1);
  });

  test("the iPhone workflow's own edit takes the core's Linux shards (one of its tests reads every workflow's triggers), and no macOS leg but the parity rows'", () => {
    const p = planForFiles([".github/workflows/ios.yml"]);
    expect(p.areas).toEqual(["corelinux", "scripts"]);
    expect(p.jobs.filter((j) => j.macos > 0).map((j) => [j.id, j.macos])).toEqual([["parity", 1]]);
    expect(p.jobs.map((j) => j.id)).toContain("core-linux");
  });

  test("a Windows-only edit starts the fence workflow (on a Windows runner) and no macOS runner but the parity rows'; the machine's Windows leg has no step for those files, so it stays out", () => {
    for (const f of [".github/workflows/windows-fence.yml", "scripts/ci/windows-fence/build-launcher.ps1"]) {
      const p = planForFiles([f]);
      expect(p.jobs.filter((j) => j.macos > 0).map((j) => j.id), f).toEqual(["parity"]);
      expect(p.areas, f).toContain("windows");
      const ids = p.jobs.map((j) => j.id);
      expect(ids, f).toEqual(expect.arrayContaining(["windows-fence"]));
      for (const id of ["machine", "machine-windows", "sealed-core", "macos"]) expect(ids, f).not.toContain(id);
    }
  });

  test("a change to the fence, the approval checks or the Windows launcher's sources starts the fence's guard (lane WS11), which the lane gate needs; a pull request never does", () => {
    for (const f of ["packages/core/src/fence/win-fenced.ts", "packages/core/src/approvals/bot-check.ts", ".github/workflows/windows-fence.yml", "packages/core/test/fence/win-fenced.e2e.test.ts", "scripts/build-srt-win.ps1", "vendor/srt-win/patches/0001-x.patch", "scripts/ci/windows-fence/build-launcher.ps1"]) {
      expect(planForFiles([f]).areas, f).toContain("fenceguard");
      expect(ids([f]), f).toContain("windows-fence-guard");
      expect(ids([f], "push"), f).toContain("windows-fence-guard");
      expect(ids([f], "pull_request"), f).not.toContain("windows-fence-guard");
    }
    for (const f of ["packages/core/src/daemon.ts", ".github/workflows/ios.yml", "vendor/srt-win/README.md"]) expect(ids([f]), f).not.toContain("windows-fence-guard");
  });

  test("a change to the Cowork launcher takes its Swift job and the patch queue's; nothing else does", () => {
    expect(ids(["apple/Cowork/WinterCoworkLauncher/Package.swift"])).toEqual(expect.arrayContaining(["swift-cowork-launcher", "libkrun-queue"]));
    expect(ids(["packages/core/src/daemon.ts"])).not.toContain("swift-cowork-launcher");
    expect(ids(["packages/core/src/daemon.ts"])).not.toContain("libkrun-queue");
    expect(ids(["packages/core/src/cowork/native/launcher.ts"])).toEqual(expect.arrayContaining(["swift-cowork-launcher", "libkrun-queue"]));
    // CI's own definition changes nearly everything, and neither Cowork's jobs nor the browser host's (parked: their own sources only).
    expect(ids([".github/workflows/ci.yml"])).toEqual(expect.arrayContaining(["acceptance"]));
    for (const id of ["swift-cowork-launcher", "libkrun-queue", "swift"]) expect(ids([".github/workflows/ci.yml"])).not.toContain(id);
  });

  test("an acceptance-only manual run starts the acceptance (both machines), the names check and the gates, and no suite", () => {
    const areas = Object.fromEntries(CI_AREA_NAMES.map((a) => [a, a === "acceptance"])) as ReturnType<typeof areasFor>;
    const p = planFor(areas, ON_GITHUB, "workflow_dispatch", "acceptance");
    expect(p.jobs.map((j) => j.id).sort()).toEqual(["acceptance", "acceptance-linux", "acceptance-linux-packaged", "acceptance-packaged", "changes", "gate", "lane-gate", "names"]);
    const mac = planFor(areas, ON_GITHUB, "workflow_dispatch", "acceptance-linux");
    expect(mac.jobs.map((j) => j.id)).not.toContain("acceptance");
    expect(mac.jobs.map((j) => j.id)).toContain("acceptance-linux");
  });

  test("a pull request starts none of the lane's or the macOS jobs", () => {
    const p = planForFiles(["packages/core/src/daemon.ts"], "pull_request");
    expect(p.macos).toBe(0);
    expect(p.jobs.map((j) => j.id)).not.toContain("acceptance");
    expect(p.jobs.map((j) => j.id)).not.toContain("lane-gate");
  });
});

test("a job of one acceptance unit runs when the run's units name it, and not otherwise", () => {
  const cond = "needs.changes.outputs.acceptance == 'true' && contains(fromJSON(needs.changes.outputs.acceptance_units), 'computers')";
  const ctx = { event: "workflow_dispatch" as const, only: "acceptance", areas: { acceptance: "true" } };
  expect(evaluate(cond, { ...ctx, units: ["main", "computers"] })).toBe(true);
  expect(evaluate(cond, { ...ctx, units: ["main"] })).toBe(false);
  expect(evaluate(cond, { ...ctx, areas: { acceptance: "false" }, units: ["computers"] })).toBe(false);
});

// A lane's OWN run (ci-changes.ts ownAreasFor, `scripts/ci/lane start`'s default). The files' texts are given here, so a row does not
// depend on what a file of the tree says today (a stand-in reader; a path it does not list reads as an ordinary file with no guard).
describe("own: a lane's own checks", () => {
  const texts = (t: Record<string, string> = {}): ReadFile => (p) => t[p] ?? "export const x = 1;\n";
  const own = (files: string[], t: Record<string, string> = {}, more: { force?: string[]; units?: string[] } = {}) => planForOwn(files, { read: texts(t), ...more });
  const jobIds = (p: { jobs: Array<{ id: string }> }) => p.jobs.map((j) => j.id);
  const BUILDS = ["machine", "machine-windows", "sealed-core", "sealed-core-windows", "packages", "packages-installed", "stock-ubuntu-26", "installers", "installers-windows-build", "installers-windows", "installers-windows-one-copy", "parity", "windows-fence", "windows-fence-guard", "acceptance", "acceptance-linux", "acceptance-packaged", "acceptance-linux-packaged", "computers-windows", "computers-windows-packaged"];

  test("own: a core test file alone runs its own job and nothing that builds", () => {
    // The links' tests run in the core's Linux shards (every core file but the macOS ones) and in the link job (scripts/ci/link-tests.ts, over the sidecar).
    const p = own(["packages/core/src/links/tests/session-delivery-hosts.test.ts"]);
    expect(p.own.mode).toBe("tests");
    expect(jobIds(p).sort()).toEqual(["changes", "core-linux-old-bwrap", "core-linux-own", "gate", "lane-gate", "link", "lockfiles", "names", "protocol-codegen", "typecheck-own"]);
    for (const id of [...BUILDS, "macos", "link-windows", "cli-linux", "cli-windows", "scripts-own", "workspaces-pr"]) expect([id, jobIds(p).includes(id)]).toEqual([id, false]);
    expect(p.macos).toBe(0);
    expect(p.windows).toBe(0);
    // The same file in the scoped run started the builds, the Windows fence and parity: 49 checks, 5 on macOS (lane/link-stop-older-test, run 49610655034), and
    // twenty-one more since: the link job runs its tests in three parts on each Linux machine, the packages are installed in a job of their own, and the
    // Windows fence's rows are shared out over more runners (win-parts.ts).
    expect(planForFiles(["packages/core/src/links/tests/session-delivery-hosts.test.ts"]).checks).toBe(70);
    // A core test with no other home: the Linux shards alone.
    expect(jobIds(own(["packages/core/test/sessions/rename.test.ts"])).filter((id) => !["changes", "names", "typecheck-own", "lockfiles", "protocol-codegen", "lane-gate", "gate"].includes(id)).sort()).toEqual(["core-linux-old-bwrap", "core-linux-own"]);
    // The app's UI test runs over the built app, on the machines only: that is its own job (a stand-in text that names no system: Linux and macOS legs).
    const ui = own(["apps/desktop/test/ui-smoke.test.ts"]);
    expect(jobIds(ui)).toEqual(expect.arrayContaining(["machine", "workspaces-pr"]));
    expect(ui.own.areas.app).toBe(true);
    expect(jobIds(ui)).not.toContain("packages");
    // A workspace package's test: the workspaces' tests on linux-x64 alone.
    const ws = own(["plugins/moss/plugins/shell/test/styles.test.ts"]);
    expect(jobIds(ws)).toContain("workspaces-pr");
    for (const id of ["machine", "machine-windows", "gallery", "acceptance"]) expect([id, jobIds(ws).includes(id)]).toEqual([id, false]);
  });

  test("own: the app's window tests run on Linux when their diff holds code too: a helper beside them, or a source", () => {
    // Lane ctl-machine-job-hang's run 51319176294: the browser tests with their fixtures were "code", and every app step was skipped under a green run.
    const test = "apps/desktop/test/browser.test.ts", fixture = "apps/desktop/test/browser/fixture-main.ts";
    const t = { [test]: 'join(import.meta.dir, "browser", "fixture-main.ts")\n' };
    for (const files of [[test, fixture], [fixture], [test, "apps/desktop/src/main/index.ts"]]) {
      const p = own(files, t);
      expect(p.own.mode).toBe("code");
      expect([files.join(" "), p.own.areas.app]).toEqual([files.join(" "), true]);
      // No Mac: it is for the app's build. Windows only for a test that a Windows step names (this one, at two display scales).
      expect(p.jobs.find((j) => j.id === "machine")).toMatchObject({ checks: 2, macos: 0 });
      expect(jobIds(p)).not.toContain("machine-app-mac");
      expect([files.join(" "), jobIds(p).includes("machine-windows")]).toEqual([files.join(" "), files.includes(test)]);
    }
    // An import names it without its ending.
    const fake = "apps/moss/test/fake-engine/engine.ts";
    expect(own([fake], { "apps/moss/test/ui.test.ts": 'import { startFakeEngine } from "./fake-engine/engine";\n' }).own.areas.app).toBe(true);
    // The app's other tests and its sources start no window test by themselves, as before.
    expect(own(["apps/desktop/test/quit-order.test.ts", "apps/desktop/src/main/index.ts"]).own.areas.app).toBe(false);
    // A changed build file, or the area named, takes every machine. On a Mac that is the apps' half, and the other one only where it has something to do.
    for (const p of [own([fixture, "apps/desktop/electron-builder.yml"], t), own([fixture], t, { force: ["app"] }), own(["apps/desktop/electron-builder.yml"])]) {
      expect(jobIds(p)).toContain("machine-windows");
      const engineHalf = p.own.areas.workspaces || p.own.areas.daemon ? 1 : 0;
      expect(p.jobs.find((j) => j.id === "machine")).toMatchObject({ checks: 2 + engineHalf, macos: engineHalf });
      expect(p.jobs.find((j) => j.id === "machine-app-mac")).toMatchObject({ checks: 1, macos: 1 });
    }
  });

  test("own: a darwin test starts the macOS leg", () => {
    const p = own(["packages/core/test/platform/keychain.darwin.test.ts"]);
    expect(jobIds(p)).toContain("macos");
    expect(p.own.areas.core).toBe(true);
    // (in one leg: the link's tests, two legs' work, are not in it; a links file that names macOS takes the three)
    expect(p.macos).toBe(1);
    const l = "packages/core/src/links/peer.ts";
    expect(own([l], { [l]: 'if (process.platform === "darwin") {}\n' }).jobs.find((j) => j.id === "macos")!.macos).toBe(3);
    // and a core test marked with the darwin-only helper runs on Linux and on the macOS job
    const mixed = own(["packages/core/test/sessions/x.test.ts"], { "packages/core/test/sessions/x.test.ts": 'import { darwinTest } from "../helpers/darwin-only";\n' });
    expect(jobIds(mixed)).toEqual(expect.arrayContaining(["macos", "core-linux-own"]));
    // a core source with a darwin guard in its text: its Linux shards and the macOS leg; none without one
    const guarded = own(["packages/core/src/sessions/store.ts"], { "packages/core/src/sessions/store.ts": 'if (process.platform === "darwin") {}\n' });
    expect(guarded.own.mode).toBe("code");
    expect(jobIds(guarded)).toEqual(expect.arrayContaining(["macos", "core-linux-own"]));
    expect(guarded.own.macBy).toBe("packages/core/src/sessions/store.ts");
    const plain = own(["packages/core/src/sessions/store.ts"]);
    expect(jobIds(plain)).not.toContain("macos");
    expect(jobIds(plain)).toContain("core-linux-own");
    // a file-name marker names it too (the scripts' macOS tests)
    expect(jobIds(own(["scripts/release/sign.darwin.test.ts"]))).toContain("macos");
    // (a scripts test with a mac name but no .darwin. suffix runs in the Linux scripts job only: that is where it runs)
    expect(jobIds(own(["scripts/ci/stage-packaged-mac.test.ts"]))).not.toContain("macos");
  });

  test("own: a file with a win32 guard starts the Windows job", () => {
    const f = "packages/core/src/sessions/store.ts";
    const p = own([f], { [f]: 'export const sep = process.platform === "win32" ? "\\\\" : "/";\n' });
    // the Windows fence workflow runs the core's Windows tests; the CLI's Windows leg runs its suite over the core
    expect(jobIds(p)).toEqual(expect.arrayContaining(["windows-fence", "cli-windows"]));
    expect(p.windows).toBeGreaterThan(0);
    expect(p.own.windowsBy).toBe(f);
    expect(jobIds(p)).not.toContain("macos");
    // without the guard: no Windows job at all
    expect(own([f]).windows).toBe(0);
    // a links file that names Windows: the link job's Windows twin
    const l = "packages/core/src/links/peer.ts";
    expect(jobIds(own([l], { [l]: "const isWin = process.platform === 'win32';\n" }))).toEqual(expect.arrayContaining(["link", "link-windows"]));
    // a test a Windows-only step lists by name names Windows (src/links/tests/pairing.test.ts is in the fence workflow's unit run)
    expect(jobIds(own(["packages/core/src/links/tests/pairing.test.ts"]))).toContain("windows-fence");
  });

  test("own: forcing core starts all Linux shards without requesting a platform build", () => {
    const p = own(["packages/core/src/bots/records.ts", "packages/core/src/contracts/fakes/bot-records.ts", "packages/protocol/src/bots.ts"], {}, { force: ["core"] });
    expect(p.jobs.find((j) => j.id === "core-linux-own")?.checks).toBe(3);
    expect(jobIds(p)).toEqual(expect.arrayContaining(["names", "lockfiles", "protocol-codegen", "typecheck-own", "workspaces-pr", "cli-linux", "scripts-own"]));
    for (const id of [...BUILDS, "link", "macos", "cli-windows"]) expect(p.skipped).toContain(id);
    const count = (f: string, force: string[] = []) => own([f], {}, { force }).jobs.find((j) => j.id === "windows-fence")?.checks;
    expect(count("packages/core/src/plugin-host/api/outside-process.ts")).toBe(2);
    expect(count("packages/core/src/bots/records.ts", ["windows"])).toBe(25);
    expect(count("scripts/ci/windows-fence/standard-user.ps1")).toBe(25);
    expect(jobIds(own(["packages/protocol/src/devices.ts"]))).toContain("link");
    expect(jobIds(own(["packages/core/src/bots/records.ts"], {}, { force: ["link"] }))).toContain("link");
    expect(jobIds(own(["scripts/acceptance/computers-step.ts"]))).toContain("computers-windows");
  });

  test("own: --areas packages starts the packages job", () => {
    const f = "packages/core/src/sessions/store.ts";
    expect(jobIds(own([f]))).not.toContain("packages");
    const p = own([f], {}, { force: ["packages"] });
    expect(jobIds(p)).toEqual(expect.arrayContaining(["packages", "packages-installed", "stock-ubuntu-26"]));
    // its own sources start it without being named
    expect(jobIds(own(["packaging/linux/moss.desktop"]))).toContain("packages");
    // parity by name; an acceptance unit by name; a name it does not know is refused
    expect(jobIds(own([f], {}, { force: ["parity"] }))).toContain("parity");
    const u = own([f], {}, { units: ["cards"] });
    expect(u.units).toEqual(["cards"]);
    expect(u.jobs.find((j) => j.id === "acceptance")!.checks).toBe(1);
    expect(() => own([f], {}, { force: ["nope"] })).toThrow("--areas takes area names");
    expect(() => own([f], {}, { units: ["nope"] })).toThrow("--units takes acceptance units");
    expect(() => own([f], {}, { force: ["acceptance"] })).toThrow("name the units with --units");
  });

  test("own: an unmapped path is every area", () => {
    const p = own(["brand-new-top/x.ts"]);
    expect(p.own.mode).toBe("full");
    expect(p.own.fullWhy).toContain("no area maps");
    expect(p.checks).toBe(planForFiles(["brand-new-top/x.ts"]).checks);
    // CI's own definition and a lockfile: what a scoped run takes, every leg
    for (const f of [".github/workflows/ci.yml", "bun.lock"]) expect([f, own([f]).checks]).toEqual([f, planForFiles([f]).checks]);
    // no diff: every job
    expect(planForOwn(undefined).checks).toBe(planForFiles(undefined).checks);
  });

  test("own: builds, packages and acceptance only for their own sources; the window's own code starts the units that press on it", () => {
    // The shell plugin's code (MOSS Code's window): the window units and the cards unit, on macOS and Linux; its test or gallery alone: none.
    const shell = own(["plugins/moss/plugins/shell/client/own-bar.ts"]);
    expect(shell.units).toEqual(["window-1", "window-2", "window-3", "cards", "moss"]);
    // The base theme's colours and the shell's bar start the `moss` unit, on macOS and on Linux (`acceptance` and `acceptance-linux` take one list); a test or the gallery of either alone: none
    for (const f of ["plugins/moss/plugins/base-theme/theme.css", "plugins/moss/plugins/base-theme/theme.json"]) {
      const theme = own([f]);
      expect([f, theme.units]).toEqual([f, ["moss"]]);
      expect(jobIds(theme)).toEqual(expect.arrayContaining(["acceptance", "acceptance-linux"]));
    }
    expect(own(["plugins/moss/plugins/base-theme/test/theme.test.ts"]).units).toEqual([]);
    expect(jobIds(shell)).toEqual(expect.arrayContaining(["workspaces-pr", "gallery", "acceptance", "acceptance-linux"]));
    for (const id of ["machine", "machine-windows", "packages", "installers", "parity", "macos", "computers-windows"]) expect([id, jobIds(shell).includes(id)]).toEqual([id, false]);
    expect(own(["plugins/moss/plugins/shell/gallery/screens.tsx"]).units).toEqual([]);
    // the engine at large: no acceptance unit (the merge queue's run has them all); a unit's step file: that unit
    expect(own(["packages/core/src/sessions/store.ts"]).units).toEqual([]);
    expect(own(["scripts/acceptance/canvas-step.ts"]).units).toEqual(["canvas"]);
    // the daemon's build: the machines (with Windows) and the sealed core, and the scope line says the machines' macOS leg ran; the parity workflow's own file: parity
    const build = own(["scripts/build-daemon.ts"]);
    expect(jobIds(build)).toEqual(expect.arrayContaining(["machine", "machine-windows", "sealed-core"]));
    expect(ownScopeOf({ changed: ["scripts/build-daemon.ts"], own: build.own, why: "t" }).scope).toContain("macOS legs ran");
    // a bundled plugin's manifest or panel picture (the bar's buttons): the window units too
    expect(own(["plugins/scene/moss.json"]).units).toEqual(["window-1", "window-2", "window-3", "cards"]);
    // the fence guard's own test, named by path in its area: the guard (a Windows job of the lane gate), and a test the tree's list names: the tree job
    expect(jobIds(own(["packages/core/test/fence/win-fenced.e2e.test.ts"]))).toContain("windows-fence-guard");
    expect(jobIds(own(["packages/core/src/contracts/tests/computer-registry.test.ts"]))).toContain("tree");
    expect(jobIds(own([".github/workflows/parity.yml"]))).toContain("parity");
    expect(jobIds(own(["packages/core/test/parity/linux/x.test.ts"]))).toEqual(expect.arrayContaining(["parity"]));
  });

  test("own: the outputs only an own run prints are inert in every other run (an empty value keeps each job's own condition)", () => {
    const wf = Bun.YAML.parse(readFileSync(join(import.meta.dir, "..", "..", ".github", "workflows", "ci.yml"), "utf8")) as { jobs: Record<string, { if?: string; outputs?: Record<string, string> }> };
    // every output a job's condition reads is one the changes job declares (an undeclared one would read empty on GitHub and never here)
    const declared = Object.keys(wf.jobs.changes!.outputs ?? {});
    const read = new Set(Object.values(wf.jobs).flatMap((j) => [...(j.if ?? "").matchAll(/needs\.changes\.outputs\.(\w+)/g)].map((m) => m[1]!)));
    expect([...read].filter((o) => !declared.includes(o))).toEqual([]);
  });
});

// The plans of every run that is not an own run, held to what they were before it existed (plan-golden.json, from 99e18767af's ci.yml).
test("scoped/all/queue/tip plans unchanged", () => {
  const file = join(import.meta.dir, "plan-golden.json");
  const golden = JSON.parse(readFileSync(file, "utf8")) as { samples: Record<string, string[]>; scoped: Record<string, string>; pull_request: Record<string, string>; all: string; merge_group: string; tip: string };
  const ids = (a: Record<CiArea, boolean>, u: string[], ev: "workflow_dispatch" | "push" | "pull_request" | "merge_group") => planFor(a, u, ev).jobs.map((j) => `${j.id}:${j.checks}`).sort().join(" ");
  const units = (a: Record<CiArea, boolean>, f: string[] | undefined) => (a.acceptance ? acceptanceUnits(f) : []);
  const tip = Object.fromEntries(CI_AREA_NAMES.map((a) => [a, TIP_AREAS.includes(a)])) as Record<CiArea, boolean>;
  const now = { samples: golden.samples, scoped: {} as Record<string, string>, pull_request: {} as Record<string, string>, all: "", merge_group: "", tip: ids(tip, [], "push") };
  for (const [name, files] of Object.entries(golden.samples)) {
    const s = areasFor(files);
    const pr = queueAreasFor(files);
    now.scoped[name] = ids(s, units(s, files), "workflow_dispatch");
    now.pull_request[name] = ids(pr, units(pr, files), "pull_request");
    const all = areasFor(undefined, files);
    const group = queueAreasFor(undefined, files);
    now.all = ids(all, units(all, undefined), "workflow_dispatch");
    now.merge_group = ids(group, units(group, undefined), "merge_group");
  }
  if (process.env.PLAN_GOLDEN_WRITE === "1") writeFileSync(file, `${JSON.stringify({ "//": (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>)["//"], ...now }, null, 1)}\n`);
  expect(now.scoped).toEqual(golden.scoped);
  expect(now.pull_request).toEqual(golden.pull_request);
  expect(now.all).toBe(golden.all);
  expect(now.merge_group).toBe(golden.merge_group);
  expect(now.tip).toBe(golden.tip);
});

// All these diffs are against the same checkout. Keep one listing for the file, never across lane commands.
const checkout = tracked();
test("own-tests: a change to release.yml lists scripts/release/release.test.ts, in the scripts' Linux job", () => {
  const t = ownTests([".github/workflows/release.yml"], ROOT, checkout);
  expect(t.find((x) => x.test === "scripts/release/release.test.ts")).toMatchObject({ why: "reads .github/workflows/release.yml", job: "scripts · linux", os: ["linux"] });
  // a changed test is listed, and a test beside a changed source
  expect(ownTests(["scripts/ci/plan.ts"], ROOT, checkout).map((x) => x.test)).toEqual(expect.arrayContaining(["scripts/ci/plan.test.ts"]));
});

// An own run whose diff leaves the core's own sources alone runs `core · linux` as ONE job of the core tests that read the change (corelinux_reads).
describe("own: the core's Linux job for a diff that only feeds its scans", () => {
  const stand = (p: string) => (p === "x" ? undefined : "export const x = 1;\n");
  const own = (files: string[], force: string[] = []) => planForOwn(files, { read: stand, force });
  const core = (p: { jobs: Array<{ id: string; checks: number }> }) => p.jobs.find((j) => j.id === "core-linux" || j.id === "core-linux-own")?.checks;

  test("an own run of a plugin-only diff runs the core tests that read it, not the three shards", () => {
    for (const f of ["plugins/moss/plugins/companion-web/src/web-host.ts", "plugins/moss/plugins/shell/client/Shell.tsx", "scripts/dev-daemon.ts", "examples/sample-echo/src/index.ts", "docs/claude/usage.md"]) {
      const p = own([f]);
      expect([f, p.own.areas.corelinux, p.own.outputs.corelinux_reads, core(p)]).toEqual([f, true, true, 1]);
      expect(p.jobs.map((j) => j.id)).not.toContain("core-linux-old-bwrap");
      expect(ownScopeOf({ changed: [f], own: p.own, why: "x" }).scope).toContain("core · linux ran as one job of the core tests that read the change (the full run and the queue run the three shards)");
    }
  });

  test("an own run that changes packages/core runs the three shards", () => {
    for (const files of [["packages/core/src/sessions/store.ts"], ["packages/core/test/sessions/rename.test.ts"], ["packages/core/test/fixtures/x.json", "plugins/moss/plugins/shell/client/Shell.tsx"], ["packages/protocol/src/events.ts"]]) {
      const p = own(files);
      expect([files.join(), p.own.outputs.corelinux_reads, core(p)]).toEqual([files.join(), false, 3]);
      expect(p.jobs.map((j) => j.id)).toContain("core-linux-old-bwrap");
    }
    // the lane naming core or corelinux asks for the whole suite, and a run that fails closed is as big as a scoped run
    for (const force of [["core"], ["corelinux"]]) expect([force, core(own(["plugins/moss/plugins/shell/client/Shell.tsx"], force))]).toEqual([force, 3]);
    const closed = planForOwn(undefined, { read: stand });
    expect([closed.own.mode, closed.own.outputs.corelinux_reads, core(closed)]).toEqual(["full", false, 3]);
    expect(core(own(["brand-new-top/x.ts"]))).toBe(3);
  });

  test("the full run and the queue always run the three shards", () => {
    const f = ["plugins/moss/plugins/shell/client/Shell.tsx"];
    expect(core(planForFiles(undefined, "workflow_dispatch"))).toBe(3);
    expect(core(planForFiles(undefined, "merge_group"))).toBe(3);
    expect(core(planForFiles(f, "merge_group"))).toBe(3);
    expect(core(planForFiles(f, "pull_request"))).toBe(3);
    expect(core(planForFiles(f, "workflow_dispatch"))).toBe(3);
    expect(core(planFor(areasFor(undefined), [], "push"))).toBe(3);
    // the workflow's own form of the axis is the one read: a leg count that the output decides
    expect(core(planFor({ ...areasFor(f), corelinux_reads: true }, [], "workflow_dispatch"))).toBe(1);
    expect(() => evaluate("needs.changes.outputs.corelinux_reads == 'true' || x", { event: "push", only: "all", areas: {} })).toThrow();
  });

  test("the core-reads step cannot hide plan.ts's failure", () => {
    const wf = readWorkflow() as unknown as { jobs: Record<string, { steps: Array<{ name?: string; run?: string; shell?: string }> }> };
    const step = wf.jobs["core-linux"]!.steps.find((x) => (x.run ?? "").includes("plan.ts --core-reads"))!;
    const line = step.run!.split("\n").find((l) => l.includes("plan.ts --core-reads"))!;
    // a pipe without pipefail (the default shell is `bash -e`) takes the last command's status: the list would be empty and the step green
    expect(line).not.toContain("|");
    expect(line).toMatch(/>\s*"\$RUNNER_TEMP\/core-reads\.txt"/);
  });

  test("the files are those a read, an import or a neighbour reaches, the core's own, none of the macOS-only ones", () => {
    const t = coreReadsTests(["plugins/moss/plugins/companion-web/src/web-host.ts"], ROOT, checkout);
    expect(t.length).toBeGreaterThan(0);
    expect(t.every((x) => x.startsWith("packages/core/") && !x.endsWith(".darwin.test.ts"))).toBe(true);
    expect(t).toContain("packages/core/src/agents/tests/plugin-reach.test.ts");
    // a file nothing reads: none, and the job says so and passes
    expect(coreReadsTests(["VERSIONS.json.nothing"], ROOT, checkout)).toEqual([]);
    // A test that names the file from its own folder: join(import.meta.dir, "../src/…").
    expect(coreReadsTests(["packages/core/src/agents/claude-code/hook-shim.ts"], ROOT, checkout)).toContain("packages/core/test/hook-shim-exemption.test.ts");
  });

  // The scans are found from the tests' own text (test-reads.ts), so a new core test that walks a top-level folder is in the list with no entry
  // here; this row fails if the list ever misses one of them (a change of the scan, of the filter, of how a folder read is matched).
  test("every core test that walks a whole top-level folder is in the job for a change in that folder", () => {
    const t = checkout;
    const walkers = allReads(ROOT, t).filter((r) => r.test.startsWith("packages/core/") && !r.test.endsWith(".darwin.test.ts") && r.owners.includes("corelinux") && /^[a-z]+\/$/.test(r.read));
    expect(walkers.length).toBeGreaterThan(5);
    for (const dir of [...new Set(walkers.map((w) => w.read))]) {
      const changed = [...t.files].filter((f) => f.startsWith(dir) && !f.startsWith("packages/")).sort()[0] ?? [...t.files].filter((f) => f.startsWith(dir) && !f.startsWith("packages/core/") && !/^packages\/(protocol|plugin-sdk|update-feed)\//.test(f)).sort()[0];
      if (changed === undefined || !planForOwn([changed], { read: stand }).own.outputs.corelinux_reads) continue;
      const got = new Set(coreReadsTests([changed], ROOT, t));
      for (const w of walkers.filter((x) => x.read === dir)) expect([dir, w.test, got.has(w.test)]).toEqual([dir, w.test, true]);
    }
    expect(asChange("scripts/")).toBe("scripts/__any__");
  }, 120_000);
});

describe("ios.yml", () => {
  type InputDef = { type?: string; default?: unknown; description?: string };
  type StepDef = { id?: string; name?: string; if?: string; run?: string; env?: Record<string, string> };
  type JobDef = { name?: string; if?: string; needs?: string | string[]; strategy?: { matrix: Record<string, unknown[]> }; steps: StepDef[] };
  type IosWorkflow = { on: { workflow_dispatch: { inputs: Record<string, InputDef> } }; jobs: Record<string, JobDef> };
  const readIos = (): IosWorkflow =>
    Bun.YAML.parse(readFileSync(join(import.meta.dir, "..", "..", ".github", "workflows", "ios.yml"), "utf8")) as IosWorkflow;

  test("workflow_dispatch declares quick (boolean, default false) and only_tests (string, default empty)", () => {
    const wf = readIos();
    expect(wf.on.workflow_dispatch.inputs.quick).toMatchObject({ type: "boolean", default: false });
    expect(wf.on.workflow_dispatch.inputs.only_tests).toMatchObject({ type: "string", default: "" });
  });

  test("the package is built before boot and only the UI runs retry and name failed cases", () => {
    const { jobs } = readIos();
    for (const id of ["package", "ui", "quick-ui", "tall-card"]) {
      const commands = jobs[id]!.steps.map((step) => step.run ?? "").join("\n");
      const boot = commands.indexOf("Scripts/simulator.py boot");
      expect(boot, id).toBeGreaterThan(-1);
      expect(commands.indexOf("Scripts/simulator.py test -xctestrun"), id).toBeGreaterThan(boot);
      if (id === "ui" || id === "quick-ui") {
        expect(commands, id).toContain("-retry-tests-on-failure -test-iterations 2");
        expect(commands, id).toContain("Scripts/second-attempts.sh");
      } else {
        expect(commands, id).not.toContain("-retry-tests-on-failure");
      }
      if (id === "package") {
        const build = commands.indexOf("xcodebuild build-for-testing -scheme MossPhoneKit");
        expect(build).toBeGreaterThan(-1);
        expect(build).toBeLessThan(boot);
        expect(commands).not.toContain("xcodebuild test -scheme");
      }
    }
  });

  test("a full run gives every UI test of both apps to one of the parts, checks that each has a result, and the verdict waits for every job", () => {
    const { jobs } = readIos();
    const ui = jobs.ui!;
    expect(ui.needs).toBe("build");
    expect(ui.if).toBe("${{ !inputs.quick && !inputs.tall_card_repeat }}");
    // The parts of each app are 1 to the number its tests are dealt into: one short, and the tests dealt to it would run nowhere.
    const { app, part, exclude } = ui.strategy!.matrix as { app: string[]; part: number[]; exclude: { app: string; part: number }[] };
    const parts = Object.fromEntries(app.map((a) => [a, part.filter((p) => !exclude.some((e) => e.app === a && e.part === p))]));
    const upTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
    expect(parts).toEqual({ MOSS: upTo(12), MOSSCode: upTo(10) });
    const of = "${{ matrix.app == 'MOSS' && 12 || 10 }}";
    expect(ui.name).toBe("UI tests · ${{ matrix.app }} · ${{ matrix.part }} of " + of);
    expect(ui.steps.find((s) => s.run?.includes("ui-parts.py deal"))!.env!.OF).toBe(of);
    const run = ui.steps.map((s) => s.run ?? "").join("\n");
    // The tests are what the built bundle lists, dealt into as many parts as the matrix has; nothing is skipped by name.
    expect(run).toContain("-enumerate-tests");
    expect(run).toContain('Scripts/ui-parts.py deal "$RUNNER_TEMP/tests.json" Scripts/ui-test-times.json "$PART" "$OF"');
    expect(run).toContain('Scripts/ui-parts.py ran "$RUNNER_TEMP/part.txt" "$RUNNER_TEMP/ui.log"');
    expect(run).not.toContain("-skip-testing");
    const gate = jobs.ios!;
    expect(gate.if).toBe("${{ always() && (!cancelled() || github.event_name != 'workflow_dispatch') }}");
    expect(gate.needs).toEqual(["build", "package", "release", "ui", "smallest", "quick-ui", "tall-card"]);
    expect(gate.steps[0]!.env!.WANTED).toBe("build package release ${{ inputs.quick && (inputs.only_tests != '' && 'quick-ui' || 'build') || (inputs.tall_card_repeat && 'tall-card' || 'ui smallest') }} ${{ contains(inputs.only_tests, 'SmallestPhoneUITests') && !inputs.tall_card_repeat && 'smallest' || '' }}");
    // What ui-parts.py leaves out of the parts runs in the job of its own, on every full run, and for both apps.
    const smallest = jobs.smallest!;
    expect(smallest.if).toBe("${{ !inputs.tall_card_repeat && (!inputs.quick || contains(inputs.only_tests, 'SmallestPhoneUITests')) }}");
    expect(smallest.strategy!.matrix.app).toEqual(["MOSS", "MOSSCode"]);
    expect(smallest.steps.map((s) => s.run ?? "").join("\n")).toContain('"-only-testing:${APP}UITests/SmallestPhoneUITests"');
  });

  test("quick runs the builds, the package tests, the Release check and the only_tests UI classes, and no other UI test; the default run and the pictures are unchanged", () => {
    const wf = readIos();
    const quick = wf.jobs["quick-ui"]!;
    expect(quick.if).toContain("inputs.quick");
    expect(quick.if).toContain("inputs.only_tests != ''");
    const quickUi = quick.steps.find((s) => s.id === "quick_ui")!;
    expect(quickUi.run).toContain("MOSSUITests/*");
    expect(quickUi.run).toContain("MOSSCodeUITests/*");
    expect(quickUi.run).toContain("Executed [1-9][0-9]* test");
    for (const id of ["build", "package", "release"]) expect(wf.jobs[id]!.if, id).toBeUndefined();
    for (const id of ["ui", "tall-card"]) expect(wf.jobs[id]!.if, id).toContain("!inputs.quick");
    // Pictures jobs behave as before (independent of quick).
    expect(wf.jobs["pictures-before"]!.if).toBe("github.event_name == 'workflow_dispatch' && inputs.pictures");
    expect(wf.jobs["pictures-after"]!.if).toBe("github.event_name == 'workflow_dispatch' && inputs.pictures");
    // The all-day run still dispatches ios.yml and android.yml without quick (full run).
    for (const file of ["ios.yml", "android.yml"]) expect([file, TARGETS.filter((t) => t.file === file).map((t) => t.inputs)]).toEqual([file, [undefined]]);
  });
});

describe("the workflows a version waits for", () => {
  test("end a fetch that brings nothing for a minute, so the checkout tries it again", () => {
    for (const name of ["ci", "round", "ios", "ios-engine", "android", "android-engine", "windows-fence", "deb-mount", "fedora-mount", "local-ports-apparmor", "services-dry-run", "nightly-lane-int", "release"]) {
      const { env } = Bun.YAML.parse(readFileSync(join(import.meta.dir, "..", "..", ".github", "workflows", `${name}.yml`), "utf8")) as { env?: Record<string, string> };
      expect([name, env?.GIT_HTTP_LOW_SPEED_LIMIT, env?.GIT_HTTP_LOW_SPEED_TIME]).toEqual([name, "1000", "60"]);
    }
  });
});
