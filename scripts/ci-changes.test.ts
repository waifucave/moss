// scripts/ci-changes.ts: which CI jobs a change runs, for the kinds of change the lanes make.
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { units } from "./acceptance/shards";
import { NOT_ON_GITHUB, ON_GITHUB } from "./ci/acceptance-units";
import { COVERED, coveredPaths } from "./ci/lane-runs";
import { TARGETS } from "./ci/full-run";
import { fullInclude, planFor, planForFiles, planForOwn } from "./ci/plan";
import { acceptanceUnits, AT_ONCE_OUTPUTS, areasFor, besideFor, CI_AREA_NAMES, effectiveScope, isKnown, matches, matchesAny, OWN_MAC_OUTPUTS, OWN_OUTPUTS, PARKED, queueAreasFor, scopeOf, TIP_AREAS, unmapped, type CiArea, windowsUnitsFor } from "./ci-changes";

const on = (changed: string[]): CiArea[] => CI_AREA_NAMES.filter((a) => areasFor(changed)[a]);
/** Every area but the PARKED ones: what a run of everything takes (the parked ones only for their own sources). */
const EVERY = CI_AREA_NAMES.filter((a) => !PARKED.includes(a));

describe("ci-changes", () => {
  test("patterns: a folder prefix, a one-folder file prefix, globs, and exact paths", () => {
    expect(matches("apps/desktop/src/main/index.ts", "apps/")).toBe(true);
    expect(matches("appsx/a.ts", "apps/")).toBe(false);
    expect(matches("scripts/verify-runtimes-compiled.ts", "scripts/verify-")).toBe(true);
    expect(matches("scripts/verify-x/y.ts", "scripts/verify-")).toBe(false);
    expect(matches("plugins/moss/plugins/shell/package.json", "**/package.json")).toBe(true);
    expect(matches("package.json", "**/package.json")).toBe(true);
    expect(matches("services/hello/tsconfig.test.json", "**/tsconfig*.json")).toBe(true);
    expect(matches("VERSION", "VERSION")).toBe(true);
    expect(matches("VERSIONS.json", "VERSION")).toBe(false);
  });

  test("docs and reports run no area (only the names-and-layout checks and the gate)", () => {
    expect(on(["docs/moss-plan.md", "docs/research/2026-11-05-x.md", "README.md"])).toEqual([]);
  });

  test("a change to MOSS's own plugins: their tests, the app that loads them, the gallery and the typecheck", () => {
    // (and the acceptance run, which loads the bundled plugins: any plugin file but a test file starts every unit)
    // (and the core's and the scripts' suites, which walk plugins/ and read the bundled manifests, the theme and the marks)
    expect(on(["plugins/moss/plugins/shell/src/a.tsx", "plugins/moss/plugins/shell/test/a.test.ts"])).toEqual(["workspaces", "app", "gallery", "typecheck", "corelinux", "scripts", "acceptance"]);
    expect(on(["plugins/moss/plugins/shell/test/a.test.ts"])).toEqual(["workspaces", "app", "gallery", "typecheck", "corelinux", "scripts"]);
    expect(on(["plugins/moss/plugins/shell/package.json"])).toEqual(["workspaces", "app", "gallery", "typecheck", "lockfiles", "corelinux", "scripts", "acceptance"]);
    // Another top-level plugin (a bot's) is not loaded by the app's own build.
    expect(on(["plugins/alpha/tab/theme.json"])).toEqual(["workspaces", "gallery", "typecheck", "corelinux", "scripts", "acceptance"]);
  });

  test("the packages: packaging/ and the app's builder config build and open the Linux packages; an app change does too", () => {
    expect(on(["packaging/linux/after-install.sh"])).toEqual(["packages", "installers", "scripts"]);
    expect(on(["apps/desktop/electron-builder.yml"])).toEqual(["workspaces", "app", "packages", "installers", "typecheck", "scripts", "acceptance"]);
  });

  test("MOSS's packages and installers build when MOSS's builder config, host layout or icons change (not for its window's code alone)", () => {
    for (const f of ["apps/moss/electron-builder.yml", "apps/moss/scripts/host-helper.mjs", "apps/moss/build/icons/16x16.png", "apps/moss/package.json"]) {
      expect(areasFor([f]).packages, f).toBe(true);
      expect(areasFor([f]).installers, f).toBe(true);
    }
    expect(areasFor(["apps/moss/src/window/a.tsx"]).installers).toBe(false);
    expect(areasFor(["packaging/moss.rb.tmpl"]).installers).toBe(true);
    expect(areasFor(["scripts/release/artifacts.ts"]).packages).toBe(true);
  });

  test("the installers' release build runs for what makes them, never for code, CI's own files or a lockfile alone", () => {
    for (const f of ["scripts/release/lib.ts", "packaging/windows/installer.nsh", "apps/desktop/electron-builder.yml", "apps/desktop/package.json", "scripts/build-packages.ts", "packages/update-feed/src/index.ts"]) {
      expect(areasFor([f]).installers).toBe(true);
    }
    for (const f of ["bun.lock", ".bun-version", ".github/workflows/ci.yml", "packages/core/src/daemon.ts", "apps/desktop/src/main/index.ts", "packages/cli/src/main.ts"]) {
      expect(areasFor([f]).installers).toBe(false);
    }
    expect(areasFor(undefined).installers).toBe(true);
  });

  test("the merge queue's sweep (its own workflow): the scripts' tests, which run its step against stand-ins", () => {
    // (and the core's Linux shards: one of its tests reads every workflow's triggers; no macOS leg reads it)
    expect(on([".github/workflows/queue-sweep.yml"])).toEqual(["corelinux", "scripts"]);
  });

  test("a service's change: its tests and the typecheck", () => {
    // (and the scripts: the services' deploy tests read their wrangler configs)
    expect(on(["services/accounts/src/index.ts"])).toEqual(["workspaces", "typecheck", "scripts"]);
    // the forwarder also starts the core's Linux shards: the webhook proof there starts its Worker (routines/tests/forwarder-e2e.test.ts)
    expect(on(["services/forwarder/src/index.ts"])).toEqual(["workspaces", "typecheck", "corelinux", "scripts"]);
  });

  test("macOS: a merge-queue run takes four macOS jobs (its machine's two halves, the sealed-core gate's and the one for core, cli, scripts and verify, which runs in legs); a pull request takes none (the local gate); Swift runs on demand only", () => {
    type Job = { if?: string; "runs-on"?: string; strategy?: { matrix?: { include?: string | Array<{ runner: string }> } } };
    const jobs = (Bun.YAML.parse(readFileSync(join(import.meta.dir, "..", ".github", "workflows", "ci.yml"), "utf8")) as { jobs: Record<string, Job> }).jobs;
    type Event = "pull_request" | "merge_group" | "workflow_dispatch";
    const runsOn = (j: Job, event: Event): boolean => {
      const cond = j.if ?? "";
      if (cond.includes("github.event_name == 'workflow_dispatch'") && event !== "workflow_dispatch") return false;
      if (cond.includes("github.event_name != 'pull_request'") && event === "pull_request") return false;
      return true;
    };
    const isMac = (j: Job, event: Event): boolean => {
      if (j["runs-on"] === "macos-latest") return true;
      const include = j.strategy?.matrix?.include;
      if (typeof include === "string") return include.includes("macos");
      return (include ?? []).some((r) => r.runner.startsWith("macos"));
    };
    const macJobs = (changed: string[], event: Event = "merge_group"): string[] => {
      // (a pull request and a merge-queue group take the union with the old map; a lane's run the new map alone)
      const areas = event === "merge_group" || event === "pull_request" ? queueAreasFor(changed) : areasFor(changed);
      return Object.entries(jobs).flatMap(([id, j]) => {
        const wanted = [...(j.if ?? "").matchAll(/needs\.changes\.outputs\.(\w+) == 'true'/g)].some((m) => areas[m[1] as CiArea]);
        return wanted && runsOn(j, event) && isMac(j, event) ? [id] : [];
      });
    };
    // The machine job runs every machine, macOS among them, and never on a pull request.
    expect(fullInclude(jobs.machine!.strategy!.matrix!.include).map((r) => r.runner)).toEqual(["macos-latest", "ubuntu-24.04", "ubuntu-24.04-arm"]);
    expect(jobs.machine!.if).toContain("github.event_name != 'pull_request' && ");
    expect(jobs["machine-app-mac"]!.if).toContain("github.event_name != 'pull_request' && ");
    expect(macJobs(["packages/core/src/daemon.ts"])).toEqual(["machine", "sealed-core", "macos"]);
    expect(macJobs(["bun.lock"])).toEqual(["machine", "machine-app-mac", "sealed-core", "macos"]);
    expect(macJobs([".github/workflows/ci.yml"])).toEqual(["machine", "machine-app-mac", "sealed-core", "macos"]);
    expect(macJobs(["packages/cli/src/main.ts"])).toEqual(["machine", "sealed-core", "macos"]);
    // An apple/ change: the Swift kits on demand only; the core's tests read apple/ (the guest's sources, the Computer Use core, the plist pins), so its macos job runs.
    expect(macJobs(["apple/ComputerUse/WinterBrowserHost/Sources/Host.swift"])).toEqual(["macos"]);
    expect(macJobs(["apple/ComputerUse/WinterBrowserHost/Sources/Host.swift"], "workflow_dispatch")).toEqual(["macos", "swift"]);
    expect(on(["apple/ComputerUse/WinterBrowserHost/Sources/Host.swift"])).not.toContain("scriptsmac");
    expect(macJobs(["scripts/embed-runtimes.sh"])).toEqual(["macos"]);
    expect(on(["scripts/embed-runtimes.sh"])).toEqual(expect.arrayContaining(["scripts", "scriptsmac"]));
    // (the core's Linux shards read the plugins, no macOS leg of the core does: the machine's two halves only)
    expect(macJobs(["plugins/moss/plugins/shell/src/a.tsx"])).toEqual(["machine", "machine-app-mac"]);
    expect(macJobs(["docs/moss-plan.md"])).toEqual([]);
    // A pull request takes no hosted macOS runner, whatever it changes.
    for (const change of ["packages/core/src/daemon.ts", ".github/workflows/ci.yml", "apple/ComputerUse/WinterBrowserHost/Sources/Host.swift", "scripts/embed-runtimes.sh", "plugins/moss/plugins/shell/src/a.tsx"]) {
      expect(macJobs([change], "pull_request")).toEqual([]);
    }
  });

  // Owner's ruling, November 10: a pull request runs the quick Linux checks only; the four machines and everything
  // else run in the merge queue (and on a manual run). `gate` needs every job either path can run.
  test("a pull request runs only the quick Linux jobs; the merge queue and a manual run run every job; gate needs them all", () => {
    type Job = { if?: string; "runs-on"?: string; needs?: string | string[]; strategy?: { matrix?: { include?: unknown; runner?: string[] } } };
    const jobs = (Bun.YAML.parse(readFileSync(join(import.meta.dir, "..", ".github", "workflows", "ci.yml"), "utf8")) as { jobs: Record<string, Job> }).jobs;
    type Event = "pull_request" | "merge_group" | "workflow_dispatch" | "push";
    const can = (j: Job, event: Event): boolean => {
      const cond = j.if ?? "";
      // What tells whoever lands how the kinds the gate doesn't ask for last ran: a landing's two runs, and nobody waits for it.
      if (cond === "github.event_name == 'merge_group' || github.event_name == 'pull_request'") return event === "merge_group" || event === "pull_request";
      // Only `scope=own` prints this output, and only a manual run can be one.
      if (cond.includes("needs.changes.outputs.own == 'true' &&") && event !== "workflow_dispatch") return false;
      // The acceptance run and the lane gate: a push to an integration branch and a manual run only; with `|| merge_group`, a queue group too.
      if (cond.includes("github.event_name == 'push' || github.event_name == 'workflow_dispatch'")) {
        const queue = cond.includes("github.event_name == 'workflow_dispatch' || github.event_name == 'merge_group'");
        if (event !== "push" && event !== "workflow_dispatch" && !(queue && event === "merge_group")) return false;
      }
      if (cond.includes("github.event_name == 'workflow_dispatch'") && !cond.includes("github.event_name == 'push'") && event !== "workflow_dispatch") return false;
      if (cond.includes("github.event_name == 'pull_request'") && event !== "pull_request") return false;
      if (cond.includes("github.event_name != 'pull_request'") && event === "pull_request") return false;
      return true;
    };
    const runners = (j: Job): string[] => [...(j["runs-on"] !== undefined && !j["runs-on"].includes("${{") ? [j["runs-on"]] : []), ...fullInclude(j.strategy?.matrix?.include).map((r) => String(r.runner)), ...(j.strategy?.matrix?.runner ?? [])];
    const on = (event: Event): string[] => Object.keys(jobs).filter((id) => id !== "gate" && can(jobs[id]!, event)).sort();
    // What the merge queue takes besides what a pull request does: the acceptance runs, the CLI's and the mount's suites and the computers unit on Windows (the queue is the full run).
    const QUEUE_FULL = ["cli-linux", "cli-windows", "mount-tests", "acceptance", "acceptance-packaged", "acceptance-linux", "acceptance-linux-packaged", "computers-windows", "computers-windows-packaged"];
    // What a queue group never runs: the lane gate (a push's and a manual run's), the Windows acceptance, the peer probe and the device preview (manual runs by design).
    // (`core-linux-own` and `parity-mac` are an own run's: the core's Linux shards and the parity rows' macOS leg under ids of their own)
    const OWN_ONLY = ["core-linux-own", "parity-mac", "short-tests", "typecheck-own", "workspaces-at-once", "core-linux-at-once", "scripts-own"];
    const LANE_ONLY = ["lane-gate", "acceptance-windows", "win-peer-probe", "preview-device", "bridge-proof", "transfer-speed", "acceptance-upgrade"];
    expect(on("pull_request")).toEqual(["changes", "core-linux", "lockfiles", "names", "protocol-codegen", "scripts", "test-extension", "typecheck", "unasked", "workspaces-pr"]);
    for (const id of on("pull_request")) expect([id, runners(jobs[id]!).every((r) => r.startsWith("ubuntu-24.04") && !r.endsWith("-arm"))]).toEqual([id, true]);
    // The merge queue: every job a change can take, but the PR-only one, the dispatch-only ones and the lane's two.
    expect(on("merge_group")).toEqual(Object.keys(jobs).filter((id) => !["gate", "workspaces-pr", "swift", "swift-cowork-launcher", "libkrun-queue", ...OWN_ONLY, ...LANE_ONLY].includes(id)).sort());
    for (const id of ["machine", "machine-windows", "packages", "installers", "installers-windows-build", "installers-windows", "installers-windows-one-copy", "tree", "tree-windows", "link", "link-windows", "linux-repo-signatures", "gallery", "macos"]) {
      expect([id, on("merge_group").includes(id), on("workflow_dispatch").includes(id), on("push").includes(id), on("pull_request").includes(id)]).toEqual([id, true, true, true, false]);
    }
    // A push to an integration branch runs what a manual run does, but for the dispatch-only jobs (the Swift kits, Cowork).
    expect(on("push")).toEqual(on("workflow_dispatch").filter((id) => ![...OWN_ONLY, "swift", "swift-cowork-launcher", "libkrun-queue", "acceptance-windows", "win-peer-probe", "preview-device", "bridge-proof", "transfer-speed", "acceptance-upgrade"].includes(id)));
    expect(["lane-gate", on("pull_request").includes("lane-gate"), on("merge_group").includes("lane-gate"), on("push").includes("lane-gate"), on("workflow_dispatch").includes("lane-gate")]).toEqual(["lane-gate", false, false, true, true]);
    // The queue is the full run: every acceptance run, the CLI's and the mount's suites and the computers unit on Windows run in it, on a push's and a manual run's job types too, never on a pull request, and `gate` waits for each.
    for (const id of QUEUE_FULL) expect([id, on("pull_request").includes(id), on("merge_group").includes(id), on("push").includes(id), on("workflow_dispatch").includes(id)]).toEqual([id, false, true, true, true]);
    // The Windows acceptance (lane WA) is a manual run's only (and the all-day dispatch's, nightly-lane-int.yml): 25 jobs of half an hour each are not for every queue group.
    expect(["acceptance-windows", on("pull_request").includes("acceptance-windows"), on("merge_group").includes("acceptance-windows"), on("push").includes("acceptance-windows"), on("workflow_dispatch").includes("acceptance-windows")]).toEqual(["acceptance-windows", false, false, false, true]);
    // And the Windows peer folder's probe (lane XC, docs/windows-peer-folder.md §5 test 0).
    expect(["win-peer-probe", on("pull_request").includes("win-peer-probe"), on("merge_group").includes("win-peer-probe"), on("push").includes("win-peer-probe"), on("workflow_dispatch").includes("win-peer-probe")]).toEqual(["win-peer-probe", false, false, false, true]);
    // The device preview against the real tool: a manual run's (and a scoped run that changes the plugin), never a push, a pull request or a queue group; in no gate.
    expect(["preview-device", on("pull_request").includes("preview-device"), on("merge_group").includes("preview-device"), on("push").includes("preview-device"), on("workflow_dispatch").includes("preview-device")]).toEqual(["preview-device", false, false, false, true]);
    // The bridge proof (two real adapters against stand-in models): a manual run's (`only=bridge-proof`), never a push, a pull request or a queue group; in no gate.
    expect(["bridge-proof", on("pull_request").includes("bridge-proof"), on("merge_group").includes("bridge-proof"), on("push").includes("bridge-proof"), on("workflow_dispatch").includes("bridge-proof")]).toEqual(["bridge-proof", false, false, false, true]);
    // The file copy's speed table: a manual run's (`only=transfer-speed`), never a push, a pull request or a queue group; in no gate.
    expect(["transfer-speed", on("pull_request").includes("transfer-speed"), on("merge_group").includes("transfer-speed"), on("push").includes("transfer-speed"), on("workflow_dispatch").includes("transfer-speed")]).toEqual(["transfer-speed", false, false, false, true]);
    // The machines: Windows is its own job, so the lane gate can leave it out.
    expect(runners(jobs.machine!).sort()).toEqual(["macos-latest", "ubuntu-24.04", "ubuntu-24.04-arm"]);
    expect(runners(jobs["machine-windows"]!)).toEqual(["windows-latest"]);
    // gate: always (a run by hand that was ended has none), and it needs every job any of the three runs can take (the dispatch-only Cowork jobs aside, which
    // were never part of it).
    const gate = jobs.gate!;
    expect(gate.if).toBe("${{ always() && (!cancelled() || github.event_name != 'workflow_dispatch') }}");
    const needs = new Set(Array.isArray(gate.needs) ? gate.needs : [gate.needs]);
    const ran = new Set([...on("pull_request"), ...on("merge_group"), ...on("workflow_dispatch")].filter((id) => !["unasked", "swift-cowork-launcher", "libkrun-queue", ...LANE_ONLY].includes(id)));
    expect([...ran].filter((id) => !needs.has(id))).toEqual([]);
    // Everything the queue's full run adds is in `gate`, so a red one holds the landing.
    for (const id of QUEUE_FULL) expect([id, needs.has(id)]).toEqual([id, true]);
    // The PR's workspaces job is the machine job's step, on linux-x64.
    expect(JSON.stringify(jobs["workspaces-pr"])).toContain("scripts/with-private-secret-service.sh bun scripts/workspaces.ts run test");
  });

  test("any package's source runs the scripts job, whose source scans (the native channel's anti-wiring test) read every src/", () => {
    for (const f of ["packages/cli/src/worker-entry-probe.ts", "packages/test-harness/src/x.ts", "packages/core/src/daemon.ts", "scripts/build-daemon.ts"]) {
      expect([f, on([f]).includes("scripts")]).toEqual([f, true]);
    }
    const jobs = (Bun.YAML.parse(readFileSync(join(import.meta.dir, "..", ".github", "workflows", "ci.yml"), "utf8")) as { jobs: Record<string, { steps?: Array<{ run?: string; "working-directory"?: string }> }> }).jobs;
    const scan = jobs.scripts?.steps?.find((s) => (s.run ?? "").includes("anti-wiring.test.ts"));
    expect([scan?.["working-directory"], scan?.run]).toEqual(["packages/core", "bun test test/cowork/native/anti-wiring.test.ts"]);
  });

  test("the core: its own, the CLI's and the scripts' tests, the daemon, the packages that carry it, the compiled gates and the Swift kits (WinterKit runs its daemon); not the app", () => {
    const core = on(["packages/core/src/daemon.ts"]);
    expect(core).toEqual(["workspaces", "daemon", "packages", "typecheck", "core", "cli", "scripts", "scriptsmac", "verify", "acceptance"]);
    expect(core).not.toContain("app");
  });

  test("a model plugin alone runs the core's suite (lane A's catalog and generator check), and other plugins don't", () => {
    // (on its Linux shards: the catalog and generator check runs there only)
    expect(on(["plugins/moss/plugins/model-openai/moss.json"])).toContain("corelinux");
    expect(on(["plugins/moss/plugins/model-anthropic/src/catalog.ts"])).toContain("corelinux");
    // (any plugin runs it: the core's scans walk plugins/ and read the bundled manifests)
    expect(on(["plugins/moss/plugins/shell/src/a.tsx"])).toContain("corelinux");
    expect(on(["apps/moss/src/main/index.ts"])).not.toContain("corelinux");
  });

  test("the tree job (Linux and Windows) runs for the tree's and the computers' code and tests, and their conformance suites", () => {
    for (const f of ["packages/core/src/tree/index.ts", "packages/core/src/computers/registry.ts", "packages/core/test/tree/x.test.ts",
      "packages/core/test/computers/x.test.ts", "packages/core/src/contracts/tests/tree.test.ts", "packages/core/src/contracts/tests/computer-registry.test.ts",
      "packages/core/src/agents/backend.ts", "packages/core/src/agents/process/launch.ts", "packages/core/src/agents/tests/windows-path.test.ts",
      "plugins/moss/plugins/agent-cursor/moss.json", "plugins/moss/plugins/agent-gemini/moss.json"]) {
      expect(on([f]), f).toContain("tree");
    }
    expect(on(["packages/core/src/daemon.ts"])).not.toContain("tree");
    expect(on(["plugins/moss/plugins/agent-cursor/quirks.json"])).not.toContain("tree");
    expect(on(["packages/core/src/contracts/tests/secret-store.test.ts"])).not.toContain("tree");
    // The secrets file's code and tests (lane SF) take the Windows leg, whose step reads the file's key from Credential Manager.
    for (const f of ["packages/core/src/secrets/file-backend.ts", "packages/core/test/secrets/secrets-file-backend.test.ts", "packages/core/src/auth/secret-store.ts"]) expect(on([f]), f).toContain("tree");
  });

  test("the link job runs for the sidecar, the links, and the devices and identity under them; the sidecar's change builds the packages too", () => {
    // (no workspace package lives in native/: the sidecar's change takes no machine for the workspaces' tests)
    expect(on(["native/link/src/main.rs"])).toEqual(["packages", "link"]);
    for (const f of ["packages/core/src/links/sidecar-wire.ts", "packages/core/src/devices/registry.ts", "packages/core/src/identity/account.ts",
      "packages/core/src/contracts/link-transport.ts", "packages/core/src/clock/system-clock.ts", "packages/protocol/src/index.ts"]) expect(on([f]), f).toContain("link");
    expect(on(["packages/core/src/daemon.ts"])).not.toContain("link");
    expect(on(["native/link-sidecar/src/main.rs"])).not.toContain("link");
  });

  test("every CI step that runs the link tests requires the sidecar, so a missing build fails instead of skipping", () => {
    const jobs = (Bun.YAML.parse(readFileSync(join(import.meta.dir, "..", ".github", "workflows", "ci.yml"), "utf8")) as { jobs: Record<string, { steps?: Array<{ run?: string; env?: Record<string, string> }> }> }).jobs;
    const steps = Object.values(jobs).flatMap((j) => j.steps ?? []).filter((s) => /bun test\b.*\bsrc\/links\b|scripts\/ci\/link-tests\.ts/.test(s.run ?? ""));
    // The macOS job's, the Linux link job's and its Windows twin's (the same steps by YAML anchor), and the transfer speed job's three (fast on Linux and macOS, fast on Windows, shaped on Linux).
    expect(steps.length).toBe(6);
    for (const s of steps) expect(s.env?.MOSS_LINK_REQUIRE_BINARY).toBe("1");
  });

  test("the services' shared source and the sign-in stub run the core's suite (its account tests import them)", () => {
    expect(on(["services/shared/account-token.ts"])).toContain("corelinux");
    expect(on(["packages/test-harness/src/signin-stub.ts"])).toContain("corelinux");
    // (any package's source: the core's anti-wiring scan walks packages/)
    expect(on(["packages/test-harness/src/workers.ts"])).toContain("corelinux");
    expect(on(["services/push/src/index.ts"])).not.toContain("core");
  });

  test("the browser host's Swift tests run for its own folder only: not the rest of apple/, CI's own definition, the core, the toolchain or a lockfile", () => {
    expect(on(["apple/ComputerUse/WinterBrowserHost/Sources/Host.swift"])).toEqual(["core", "scripts", "swift"]);
    expect(on(["apple/ComputerUse/WinterBrowserHost/PROTOCOL.md"])).toContain("swift");
    for (const f of ["apple/ComputerUse/WinterCUCore/Package.swift", "apple/ComputerUse/PROTOCOL.md", "apple/Winter/project.yml", "apple/Cowork/WinterCoworkLauncher/Package.swift"]) expect(on([f]), f).not.toContain("swift");
    expect(on(["packages/protocol/generated/fixtures/x.json"])).not.toContain("swift");
    expect(on(["packages/protocol/src/methods.ts"])).not.toContain("swift");
    expect(on(["packages/cli/src/main.ts"])).not.toContain("swift");
    expect(on(["packages/core/src/daemon.ts"])).not.toContain("swift");
    for (const g of [".bun-version", "package.json", "bun.lock", "pnpm-lock.yaml", ".github/workflows/ci.yml", "scripts/ci-changes.ts"]) expect(on([g]), g).not.toContain("swift");
  });

  test("Cowork's launcher and libkrun queue run for Cowork's own sources only (the Swift packages, the engine's cowork folder)", () => {
    for (const f of ["apple/Cowork/WinterCoworkLauncher/Package.swift", "apple/Cowork/WinterCoworkLibkrun/scripts/prepare_queue.py", "packages/core/src/cowork/native/launcher.ts"]) expect(on([f]), f).toContain("cowork");
    for (const f of ["apple/ComputerUse/WinterBrowserHost/Sources/Host.swift", "packages/core/src/daemon.ts", "packages/protocol/src/cowork.ts", ".github/workflows/ci.yml", "scripts/ci-changes.ts", "bun.lock", ".bun-version"]) expect(on([f]), f).not.toContain("cowork");
  });

  test("the parked areas (swift, cowork): not for --all, a no-diff run or an unmapped path; for their own sources in another diff, a base that could not be read, or --parked", () => {
    expect([...PARKED]).toEqual(["swift", "cowork", "previewdevice"]);
    for (const a of PARKED) {
      expect(areasFor(undefined)[a], `${a}: no diff`).toBe(false);
      expect(areasFor(["newtop/x.ts"])[a], `${a}: unmapped`).toBe(false);
      expect(areasFor(undefined, "all")[a], `${a}: forced`).toBe(true);
      expect(areasFor(["newtop/x.ts"], "all")[a], `${a}: forced, unmapped`).toBe(true);
    }
    // `--all` with the lane's own diff: every other area (the first release's own), and the parked ones for their own sources.
    expect(CI_AREA_NAMES.filter((x) => areasFor(undefined, ["docs/a.md"])[x])).toEqual(EVERY);
    expect(CI_AREA_NAMES.filter((x) => areasFor(undefined, ["apple/Cowork/WinterCoworkLauncher/Package.swift"])[x])).toEqual(CI_AREA_NAMES.filter((x) => x !== "swift" && x !== "previewdevice"));
    expect(areasFor(undefined, ["apple/ComputerUse/WinterBrowserHost/Sources/Host.swift"]).swift).toBe(true);
    expect(areasFor(undefined, ["apple/ComputerUse/WinterBrowserHost/Sources/Host.swift"]).cowork).toBe(false);
  });

  test("CI itself runs every area but the installers and the parked ones; the toolchain, the root manifest or a lockfile likewise; no diff runs every area but the parked ones", () => {
    for (const f of [".github/workflows/ci.yml", "scripts/ci-changes.ts"]) expect(on([f])).toEqual(EVERY.filter((a) => a !== "installers"));
    for (const f of [".bun-version", "package.json", "bun.lock", "pnpm-lock.yaml", ".npmrc", ".gitattributes"]) expect(on([f]), f).toEqual(EVERY.filter((a) => a !== "installers"));
    expect(CI_AREA_NAMES.filter((a) => areasFor(undefined)[a])).toEqual(EVERY);
  });

  test("ci.yml has a job, or a matrix of them, behind every area, and the gate waits for them all", () => {
    const jobs = (Bun.YAML.parse(readFileSync(join(import.meta.dir, "..", ".github", "workflows", "ci.yml"), "utf8")) as { jobs: Record<string, { if?: string; needs?: string | string[] }> }).jobs;
    // A job may serve several areas (`… == 'true' || … == 'true'`), each step taking its own.
    const gated = Object.values(jobs).flatMap((j) => [...(j.if ?? "").matchAll(/needs\.changes\.outputs\.(\w+) == 'true'/g)].map((m) => m[1]!));
    // (and what an own run prints to turn a job ON: `workspaces-pr` on a manual run, the parity workflow for its own sources, the jobs only an own run has)
    expect([...new Set(gated)].sort()).toEqual([...CI_AREA_NAMES, "workspaceslinux", "parity_rows", "own", "at_once"].sort());
    const gateNeeds = jobs.gate?.needs;
    const all = Object.keys(jobs).filter((id) => !["gate", "unasked", "acceptance-windows", "win-peer-probe", "lane-gate", "swift-cowork-launcher", "libkrun-queue", "preview-device", "bridge-proof", "transfer-speed", "acceptance-upgrade"].includes(id));
    expect([...(Array.isArray(gateNeeds) ? gateNeeds : [])].sort()).toEqual(all.sort());
  });
});

// The merge queue (main's protection): a queued PR is tested on top of the latest main before it lands, which needs CI,
// and so `gate`, to run on its merge group, with the areas taken from the group's own base.
describe("CI on a merge-queue group", () => {
  const ci = Bun.YAML.parse(readFileSync(join(import.meta.dir, "..", ".github", "workflows", "ci.yml"), "utf8")) as {
    on: Record<string, unknown>;
    jobs: Record<string, { if?: string; outputs?: Record<string, string>; steps?: { id?: string; run?: string; env?: Record<string, string> }[] }>;
  };

  test("the changes job hands on every area: its outputs are exactly the areas ci-changes.ts writes", () => {
    // A job keyed to an area the outputs leave out reads an empty string, is skipped every time, and the gate passes.
    const outputs = ci.jobs.changes?.outputs ?? {};
    // …and the acceptance units the run starts and its scope, which the acceptance jobs' matrix and the lane gate read, and an own run's outputs.
    expect(Object.keys(outputs).sort()).toEqual([...CI_AREA_NAMES, ...OWN_OUTPUTS, ...OWN_MAC_OUTPUTS, ...AT_ONCE_OUTPUTS, "screen_tests", "diff_base", "acceptance_units", "scope", "scope_ran", "scope_skipped", "left_to", "repeats", "covered"].sort());
    expect(ci.jobs.macos?.steps).toContainEqual(expect.objectContaining({
      if: "needs.changes.outputs.screen_tests == 'true' && contains(matrix.parts, 'scripts')",
      run: "swift test --package-path native/screen/macos",
    }));
    // (who has tested a landing's very content is another step's answer: scripts/ci/proven.test.ts)
    for (const [name, value] of Object.entries(outputs)) expect(value, name).toBe(`\${{ steps.${name === "covered" ? "beside" : ["left_to", "repeats"].includes(name) ? "asked" : "areas"}.outputs.${name} }}`);
  });

  test("ci.yml runs on merge_group, and gate runs whatever happened", () => {
    expect(Object.keys(ci.on)).toContain("merge_group");
    expect(ci.jobs.gate?.if).toBe("${{ always() && (!cancelled() || github.event_name != 'workflow_dispatch') }}");
  });

  test("the changes job compares a group with the base it was built on", () => {
    const step = ci.jobs.changes?.steps?.find((s) => s.id === "areas");
    expect(step?.env?.GROUP_BASE).toBe("${{ github.event.merge_group.base_sha }}");
    expect(step?.run).toContain('merge_group)');
    // The group is the full run: every area, the parked ones only for their own sources changed since the group's base.
    expect(step?.run).toContain('--all --queue --event merge_group --parked-base "$GROUP_BASE"');
  });
});

// The lane gate: lanes work on `lane-int/*` branches with no pull request, so CI runs on a push to them and by hand on a
// lane's own branch, and `lane-gate` is the one result a lane reads: `gate` without the Windows jobs, plus the acceptance run.
describe("CI for the lanes", () => {
  type Job = { if?: string; needs?: string | string[]; "runs-on"?: string; uses?: string; strategy?: { matrix?: { unit?: string; include?: unknown; runner?: string[] } } };
  const ci = Bun.YAML.parse(readFileSync(join(import.meta.dir, "..", ".github", "workflows", "ci.yml"), "utf8")) as {
    on: { push?: { branches?: string[] }; workflow_dispatch?: { inputs?: Record<string, unknown> } };
    concurrency: { group: string; "cancel-in-progress": string };
    jobs: Record<string, Job>;
  };
  const needsOf = (id: string): string[] => { const n = ci.jobs[id]!.needs; return Array.isArray(n) ? n : n === undefined ? [] : [n]; };
  // A job that calls one of this repo's workflows (`uses: ./.github/workflows/<file>`) runs on that workflow's jobs' runners.
  const runnersOf = (j: Job): string[] => j.uses?.startsWith("./.github/workflows/")
    ? Object.values((Bun.YAML.parse(readFileSync(join(import.meta.dir, "..", j.uses.slice(2)), "utf8")) as { jobs: Record<string, Job> }).jobs)
      .filter((c) => (j as { with?: { legs?: string } }).with?.legs !== "mac" || !(c.if ?? "").includes("inputs.legs != 'mac'")).flatMap((c) => runnersOf(c))
    : [...(j["runs-on"] !== undefined && !j["runs-on"].includes("${{") ? [j["runs-on"]] : []), ...fullInclude(j.strategy?.matrix?.include).map((r) => r.runner), ...(j.strategy?.matrix?.runner ?? [])].filter((r): r is string => typeof r === "string");

  test("a push to an integration branch runs CI, a newer push or manual run on a ref cancels the one it supersedes, a merge group never does, and a run of an integration branch is never cancelled while it runs", () => {
    expect(ci.on.push?.branches).toEqual(["lane-int/**"]);
    expect(Object.keys(ci.on)).toEqual(expect.arrayContaining(["pull_request", "merge_group", "push", "workflow_dispatch"]));
    // A push is the integration branch's tip: the run that is running finishes, one newer push waits behind it and a still newer one
    // replaces the waiting one (GitHub's concurrency without cancel-in-progress), so the tip gets whole runs. A pull request and a
    // lane's own manual run still cancel the run they supersede.
    expect(ci.concurrency["cancel-in-progress"]).toBe("${{ github.event_name != 'merge_group' && github.event_name != 'push' }}");
    expect(ci.concurrency.group).toContain("github.head_ref || github.ref");
    // A manual run of the acceptance alone is its own group.
    expect(ci.concurrency.group).toContain("github.event.inputs.only");
    // A re-run (attempt 2 on) is a group of its own, one per run: it never takes the branch's waiting place or cancels the newer run in it.
    expect(ci.concurrency.group).toEndWith("${{ github.run_attempt != '1' && format('-rerun-{0}', github.run_id) || '' }}");
    expect(Object.keys(ci.on.workflow_dispatch?.inputs ?? {})).toEqual(["only", "units", "scope", "areas", "base", "parked", "keep", "at_once", "from", "why"]);
    // The scope input defaults to everything: only `scripts/ci/lane start` asks for an own or a scoped run, with the base it counts from.
    expect((ci.on.workflow_dispatch!.inputs!.scope as { default: string }).default).toBe("all");
    expect((ci.on.workflow_dispatch!.inputs!.scope as { options: string[] }).options).toEqual(["all", "scoped", "own"]);
  });

  test("a full run's lane gate names the merges since the branch's last green full run, says a red as an error with them, read only, and never fails for it", () => {
    const lane = ci.jobs["lane-gate"] as Job & { permissions?: Record<string, string>; steps?: Array<{ name?: string; if?: string; "continue-on-error"?: boolean; env?: Record<string, string>; run?: string }> };
    expect(lane.permissions).toEqual({ contents: "read", actions: "read" });
    const step = lane.steps?.find((x) => x.name === "Merges since the last green full run");
    expect(step?.if).toBe("${{ always() && github.event_name == 'workflow_dispatch' && github.event.inputs.only == 'all' && github.event.inputs.scope == 'all' && startsWith(github.ref_name, 'lane-int/') }}");
    expect(step?.["continue-on-error"]).toBe(true);
    // Counted from the newest GREEN one started before this one; with none in reach, from the newest completed one (never a cancelled one).
    expect(step?.run).toContain('(map(select(.conclusion == \\"success\\"))[0] // .[0])');
    expect(step?.run).toContain("::error title=the full run of $BRANCH is red::");
    expect(step?.run).toContain("status=completed");
    expect(step?.run).toContain(".id < $RUN_ID");
    expect(step?.run).toContain('.conclusion == \\"success\\" or .conclusion == \\"failure\\"');
    expect(step?.env?.RUN_ID).toBe("${{ github.run_id }}");
    // Not this head's own earlier attempt, and only the branch's own line (each commit's first parent), never a lane's sync merges.
    expect(step?.run).toContain('.head_sha != \\"$HEAD_SHA\\"');
    expect(step?.run).toContain(".parents[0].sha");
    expect(step?.run).toContain("c = p[c]");
    // It runs before the gate's own verdict, so its lines are in the summary of a red run too.
    const names = (lane.steps ?? []).map((x) => x.name);
    expect(names.indexOf("Merges since the last green full run")).toBeLessThan(names.indexOf("Every job passed, or was not needed"));
  });

  test("an upload is never a job's verdict, and a failed one is a warning and a summary line naming the artifact", () => {
    type Step = { id?: string; name?: string; uses?: string; if?: string; shell?: string; "continue-on-error"?: boolean; env?: Record<string, string>; with?: Record<string, unknown>; run?: string };
    let uploads = 0;
    for (const [id, job] of Object.entries(ci.jobs)) {
      const steps = ((job as Job & { steps?: Step[] }).steps ?? []);
      // A step's id is its job's alone: a second `upload` would make the later warning read the wrong upload.
      const ids = steps.map((x) => x.id).filter((x): x is string => x !== undefined);
      expect(new Set(ids).size, id).toBe(ids.length);
      steps.forEach((step, i) => {
        if (!step.uses?.startsWith("actions/upload-artifact@")) return;
        uploads++;
        expect(step["continue-on-error"], `${id}: ${String(step.with?.name)}`).toBe(true);
        expect(step.id, `${id}: ${String(step.with?.name)}`).toBeDefined();
        // The step right after it says so when it failed: a warning and the artifact's name in the job's summary.
        const say = steps[i + 1]!;
        expect(say.if, `${id}: ${String(step.with?.name)}`).toBe(`\${{ !cancelled() && steps.${step.id}.outcome == 'failure' }}`);
        expect(say.env?.ARTIFACT).toBe(String(step.with?.name));
        expect(say.shell).toBe("bash");
        expect(say.run).toContain("::warning title=artifact not kept::$ARTIFACT");
        expect(say.run).toContain('>> "$GITHUB_STEP_SUMMARY"');
      });
    }
    // Twenty-one upload steps in the file (the bridge proof's and the upgrade pair's among them); machine-windows and machine-app-mac run machine's steps (a YAML alias), so its
    // two count again in each, and so does the installers' one (`installers-windows-build` runs `installers`' steps).
    expect(uploads).toBe(21);
  });

  test("the parity workflow and its scripts start the parity job (it runs on the core's Linux area)", () => {
    for (const f of [".github/workflows/parity.yml", "scripts/ci/parity/as-standard-user.ps1"]) expect(on([f]), f).toContain("corelinux");
    expect(ci.jobs["parity"]!.if).toContain("needs.changes.outputs.corelinux == 'true'");
  });

  // The jobs a lane's own run asks before it takes a Mac: the types and the packages' tests.
  const QUICK = ["typecheck-own", "workspaces-pr", "core-linux-own", "scripts-own"];
  // `parity` keeps its macOS leg in every run but an own one, where `parity-mac` has it; `transfer-speed` and `acceptance-upgrade` are manual runs
  // (`only=transfer-speed`, `only=acceptance-upgrade`) with no Linux job to wait for.
  const macJobs = () => Object.keys(ci.jobs).filter((id) => id !== "parity" && id !== "transfer-speed" && id !== "acceptance-upgrade" && runnersOf(ci.jobs[id]!).some((r) => r.startsWith("macos")));

  test("only ordinary own runs hold Macs for the typecheck and package tests. A skipped need lets it start", () => {
    const mac = macJobs();
    expect(mac.sort()).toEqual(["acceptance", "acceptance-packaged", "installers", "machine", "machine-app-mac", "macos", "mount-tests", "parity-mac", "preview-device", "sealed-core", "swift", "swift-cowork-launcher"]);
    for (const id of mac) {
      expect(needsOf(id), id).toEqual(["changes", ...QUICK]);
      // `!cancelled()` keeps a job whose need was SKIPPED (an area run without it) running; a plain `if:` over a skipped need skips it.
      expect(ci.jobs[id]!.if, id).toStartWith("${{ !cancelled() && needs.typecheck-own.result != 'failure' && needs.workspaces-pr.result != 'failure' && needs.core-linux-own.result != 'failure' && needs.scripts-own.result != 'failure' && (");
    }
    // In an own run no Mac is left in `parity`: it gives its macOS leg to `parity-mac`.
    expect((ci.jobs.parity as { with?: unknown }).with).toEqual({ legs: "${{ needs.changes.outputs.own == 'true' && 'no-mac' || '' }}" });
    expect((ci.jobs["parity-mac"] as { with?: unknown }).with).toEqual({ legs: "mac" });
    // The Windows jobs (and the parity workflow's) wait for none of them, and none of them waits for another.
    for (const id of Object.keys(ci.jobs).filter((x) => runnersOf(ci.jobs[x]!).some((r) => r.startsWith("windows")))) expect([id, needsOf(id).filter((n) => QUICK.includes(n))]).toEqual([id, []]);
    for (const id of QUICK) expect([id, needsOf(id)]).toEqual([id, ["changes"]]);
  });

  test("full runs start the Mac jobs alongside the Linux checks", () => {
    for (const event of ["workflow_dispatch", "push", "merge_group"] as const) {
      const p = planForFiles(undefined, event);
      expect([event, ...[...QUICK, "parity-mac"].filter((id) => !p.skipped.includes(id))]).toEqual([event]);
      expect(p.jobs.find((j) => j.id === "core-linux")?.checks).toBe(3);
    }
    // One set of steps under both ids, so the core's tests of an own run and of the full one are the same.
    for (const k of ["name", "runs-on", "timeout-minutes", "strategy", "env", "steps"] as const) expect([k, (ci.jobs["core-linux-own"] as unknown as Record<string, unknown>)[k]]).toEqual([k, (ci.jobs["core-linux"] as unknown as Record<string, unknown>)[k]]);
  });

  test("a run by hand that is only a Mac's has nothing to wait for: `only: macos` (the core's macOS tests, or the files named), an acceptance unit, the device preview", () => {
    const none = Object.fromEntries(CI_AREA_NAMES.map((a) => [a, false])) as Record<CiArea, boolean>;
    const row = planFor(none, [], "workflow_dispatch", "macos", undefined, { off: ["macos-legs"], units: [] });
    expect(row.jobs.map((j) => [j.id, j.macos])).toEqual([["changes", 0], ["names", 0], ["macos", 1], ["lane-gate", 0], ["gate", 0]]);
    const unit = planFor({ ...none, acceptance: true }, ["window-1"], "workflow_dispatch", "acceptance");
    const device = planFor({ ...none, previewdevice: true }, [], "workflow_dispatch", "preview-device");
    for (const p of [row, unit, device]) { expect(p.macos).toBeGreaterThan(0); expect(QUICK.filter((id) => !p.skipped.includes(id))).toEqual([]); }
    // The `changes` job gives that run one leg and no area; a named file that is no macOS test of the core fails the step (a green that ran nothing).
    const stepOf = (id: string, name: string) => (ci.jobs[id] as unknown as { steps: Array<{ name?: string; run?: string }> }).steps.find((x) => x.name === name)!.run!;
    const areas = stepOf("changes", "Which areas changed");
    expect(areas).toMatch(/"\$ONLY" = macos \]; then\n(?:\s*#.*\n)*\s*bun scripts\/ci-changes\.ts --only-none .*\n\s*echo "mac_off=macos-legs" >> "\$GITHUB_OUTPUT"/);
    const step = stepOf("macos", "Core · the macOS tests");
    expect(step).toContain('--list --only-file "$list"');
    expect(step).toContain("not a test file of the core that runs on a Mac");
  });

  test("a red typecheck with the macOS legs skipped is NOT passed, in `gate` and in the lane gate", () => {
    const stepOf = (id: string) => (ci.jobs[id] as unknown as { steps: Array<{ name?: string; run?: string }> }).steps.find((st) => st.name === "Every job passed, or was not needed")!.run!;
    const needs = { changes: "success", names: "success", typecheck: "failure", machine: "skipped", macos: "skipped", acceptance: "skipped", "sealed-core": "skipped" };
    const exit = (run: string, own: string, n: Record<string, string>) => Bun.spawnSync(["bash", "-c", run], { stdout: "pipe", stderr: "pipe", env: { ...process.env, OWN: own, NEEDS: JSON.stringify(Object.fromEntries(Object.entries(n).map(([k, v]) => [k, { result: v }]))) } }).exitCode;
    for (const [id, own] of [["gate", ""], ["lane-gate", "true"], ["lane-gate", ""]] as const) {
      expect([id, own, exit(stepOf(id), own, needs)]).toEqual([id, own, 1]);
      expect([id, own, exit(stepOf(id), own, { ...needs, typecheck: "success" })]).toEqual([id, own, 0]);
    }
  });

  test("the shell's code and the base theme also start the moss unit on Windows (acceptance-windows, which a run starts only when asked); tests, the gallery and the rest do not", () => {
    expect(windowsUnitsFor(["plugins/moss/plugins/shell/client/Divider.tsx"])).toEqual(["moss"]);
    expect(windowsUnitsFor(["plugins/moss/plugins/base-theme/theme.css"])).toEqual(["moss"]);
    expect(windowsUnitsFor(["plugins/moss/plugins/shell/test/tab-pill.test.tsx", "plugins/moss/plugins/shell/gallery/screens.tsx", "packages/core/src/a.ts"])).toEqual([]);
    expect(windowsUnitsFor(undefined)).toEqual([]);
  });

  test("the OpenSky plugins and the engine's cards about apps start the browser unit, on Windows too; their tests do not", () => {
    for (const f of ["plugins/moss/plugins/opensky/moss.build.json", "plugins/moss/plugins/opensky-browser/moss.build.json", "packages/core/src/approvals/app-access.ts", "packages/core/src/approvals/app-access-link.ts",
      "packages/core/src/approvals/browser-choice.ts", "packages/protocol/src/access-card.ts"]) {
      expect([f, planForOwn([f]).own.units, windowsUnitsFor([f])]).toEqual([f, ["browser"], ["browser"]]);
    }
    for (const f of ["plugins/moss/plugins/opensky/test/app-access.test.ts", "packages/core/test/approvals/browser-choice.test.ts", "packages/core/src/approvals/broker.ts"]) expect([f, planForOwn([f]).own.units, windowsUnitsFor([f])]).toEqual([f, [], []]);
  });

  test("the lane gate is the gate without the Windows jobs, plus the acceptance run and the fence's guard", () => {
    const windows = Object.keys(ci.jobs).filter((id) => runnersOf(ci.jobs[id]!).some((r) => r.startsWith("windows")));
    expect(windows.sort()).toEqual(["acceptance-windows", "cli-windows", "computers-windows", "computers-windows-packaged", "installers-windows", "installers-windows-build", "installers-windows-one-copy", "link-windows", "machine-windows", "parity", "sealed-core-windows", "transfer-speed", "tree-windows", "win-peer-probe", "windows-fence", "windows-fence-guard"]);
    const gate = needsOf("gate");
    const lane = needsOf("lane-gate");
    // The one Windows job in the lane gate (lane WS11): the fence's end-to-end guard, for a change to the fence, the approval
    // checks or the Windows launcher's sources, so one that weakens the fence can't reach an integration branch green.
    // (the jobs the queue's full run adds to `gate` stay out of it: a lane reads its own scoped run through the lane gate as before; `acceptance` is in both)
    const queueOnly = ["cli-linux", "cli-windows", "mount-tests", "acceptance-packaged", "acceptance-linux", "acceptance-linux-packaged", "computers-windows", "computers-windows-packaged"];
    // The Linux ones of those the lane gate waits for too, and counts in an own run only (there they can be the lane's own checks): its last step drops them otherwise.
    const ownOnly = ["cli-linux", "mount-tests", "acceptance-packaged", "acceptance-linux", "acceptance-linux-packaged"];
    // The short report includes Windows. Only the overall gate waits for it.
    expect(gate).toContain("short-tests");
    expect(lane.sort()).toEqual([...gate.filter((id) => !windows.includes(id) && !queueOnly.includes(id) && id !== "acceptance" && id !== "short-tests"), "acceptance", "windows-fence-guard", ...ownOnly].sort());
    const verdict = (ci.jobs["lane-gate"] as Job & { steps: Array<{ name?: string; run?: string; env?: Record<string, string> }> }).steps.find((st) => st.name === "Every job passed, or was not needed")!;
    expect(verdict.env!.OWN).toBe("${{ needs.changes.outputs.own }}");
    expect(verdict.run).toContain(`if [ "$OWN" != true ]; then NEEDS="$(echo "$NEEDS" | jq 'del(${ownOnly.map((id) => `.["${id}"]`).join(", ")})')"; fi`);
    expect(ci.jobs["windows-fence-guard"]!.if).toContain("needs.changes.outputs.fenceguard == 'true'");
    expect((ci.jobs["windows-fence-guard"] as { with?: Record<string, unknown> }).with).toEqual({ only: "e2e" });
    // Every job the full gate needs is a Windows job or the lane gate's too: nothing weakens `gate`.
    // (`acceptance-windows` is the one Windows job in neither gate: the Windows acceptance run is evidence, not a requirement, until its rows are classed)
    for (const id of windows.filter((x) => x !== "acceptance-windows" && x !== "win-peer-probe" && x !== "transfer-speed")) expect([id, gate.includes(id)]).toEqual([id, true]);
    expect(["acceptance-windows", gate.includes("acceptance-windows"), lane.includes("acceptance-windows")]).toEqual(["acceptance-windows", false, false]);
    expect(["cli-windows", gate.includes("cli-windows"), lane.includes("cli-windows")]).toEqual(["cli-windows", true, false]);
    expect(["computers-windows", gate.includes("computers-windows"), lane.includes("computers-windows")]).toEqual(["computers-windows", true, false]);
    expect(["computers-windows-packaged", gate.includes("computers-windows-packaged"), lane.includes("computers-windows-packaged")]).toEqual(["computers-windows-packaged", true, false]);
    expect(["win-peer-probe", gate.includes("win-peer-probe"), lane.includes("win-peer-probe")]).toEqual(["win-peer-probe", false, false]);
    expect(["transfer-speed", gate.includes("transfer-speed"), lane.includes("transfer-speed")]).toEqual(["transfer-speed", false, false]);
    expect(ci.jobs["lane-gate"]!.if).toContain("always()");
    expect(ci.jobs.gate!.if).toBe("${{ always() && (!cancelled() || github.event_name != 'workflow_dispatch') }}");
  });

  test("the acceptance run is one macOS job per unit the run needs (the changes job's list, of ON_GITHUB), and every unit of shards.ts is on GitHub or says why not (NOT_ON_GITHUB)", () => {
    const acceptance = ci.jobs.acceptance!;
    expect(acceptance["runs-on"]).toBe("macos-latest");
    // The matrix is the changes job's list: the Linux run takes it whole, the macOS one the part of it an own run gives Macs (empty in every other run,
    // which then takes the whole list too: scripts/ci/mac-jobs.test.ts), and both wait for the changes job and its `acceptance` area.
    expect(acceptance.strategy!.matrix!.unit).toBe("${{ fromJSON(needs.changes.outputs.mac_units || needs.changes.outputs.acceptance_units) }}");
    expect(ci.jobs["acceptance-linux"]!.strategy!.matrix!.unit).toBe("${{ fromJSON(needs.changes.outputs.acceptance_units) }}");
    for (const id of ["acceptance", "acceptance-linux"]) {
      // (the macOS one also waits for the quick Linux jobs, see "a head that is not sound on Linux starts no macOS job")
      expect(needsOf(id), id).toEqual(id === "acceptance" ? ["changes", "typecheck-own", "workspaces-pr", "core-linux-own", "scripts-own"] : ["changes"]);
      expect(ci.jobs[id]!.if, id).toContain("needs.changes.outputs.acceptance == 'true'");
    }
    // The units a run can start are ON_GITHUB: the line a new unit is added to.
    const matrix = [...ON_GITHUB];
    const known = units().map((u) => u.id as string);
    // One name once, and one that exists.
    expect(new Set(matrix).size).toBe(matrix.length);
    for (const u of matrix) expect(known).toContain(u);
    // The chain is the long pole and every row no other unit names: it always runs.
    expect(matrix).toContain("chain");
    // A unit that exists is on GitHub or has its reason not to be, never neither and never both: adding a unit to
    // shards.ts fails here until its lane adds ONE name to the matrix line of ci.yml or one entry to NOT_ON_GITHUB.
    for (const id of known) {
      const where = [matrix.includes(id) ? "the matrix" : "", NOT_ON_GITHUB[id] !== undefined ? "NOT_ON_GITHUB" : ""].filter(Boolean);
      expect([id, where.length]).toEqual([id, 1]);
    }
    for (const reason of Object.values(NOT_ON_GITHUB)) expect(reason.length).toBeGreaterThan(20);
  });

  test("the macOS job's legs deal the core's tests in thirds and between them run every part the one job ran", () => {
    const legs = fullInclude(ci.jobs.macos!.strategy!.matrix!.include) as unknown as Array<{ shard: number; of: number; parts: string }>;
    expect(legs.map((l) => [l.shard, l.of])).toEqual([[1, 3], [2, 3], [3, 3]]);
    // (the link tests on two legs, each its own part of them: scripts/ci/link-tests.test.ts)
    expect(legs.map((l) => l.parts)).toEqual(["cli scripts verify", "link", "link adapters helper"]);
    const run = JSON.stringify(ci.jobs.macos);
    expect(run).toContain("--darwin --shard ${{ matrix.shard }}/${{ matrix.of }}");
    // A step waits for its part of the parts, never for a leg's number, so the one leg of an own run (scripts/ci/mac-jobs.test.ts) runs every step the three do.
    expect(run).not.toContain("matrix.shard ==");
  });
  test("the real agent adapters' proof runs for the agent plugins and the agents' code, on Linux x64 and arm64 and in the macOS job, on GitHub only (never a pull request), and both gates wait for it", () => {
    expect(on(["plugins/moss/plugins/agent-codex/quirks.json"])).toContain("adapters");
    expect(on(["packages/core/src/agents/backend.ts"])).toContain("adapters");
    expect(on(["plugins/moss/plugins/shell/src/a.tsx"])).not.toContain("adapters");
    type Job = { if?: string; needs?: string | string[]; strategy?: { matrix?: { runner?: string[] } }; steps?: Array<{ run?: string; env?: Record<string, string> }> };
    const jobs = (Bun.YAML.parse(readFileSync(join(import.meta.dir, "..", ".github", "workflows", "ci.yml"), "utf8")) as { jobs: Record<string, Job> }).jobs;
    const job = jobs["agent-adapters"]!;
    expect(job.if).toContain("github.event_name != 'pull_request'");
    expect(job.strategy?.matrix?.runner).toEqual(["ubuntu-24.04", "ubuntu-24.04-arm"]);
    // The switch the proof refuses to run without is set by these two places only.
    const proofSteps = (j: Job) => (j.steps ?? []).filter((x) => (x.run ?? "").includes("adapter-real.proof.ts"));
    expect(proofSteps(job).map((x) => x.env?.MOSS_REAL_ADAPTERS)).toEqual(["1"]);
    expect(proofSteps(jobs.macos!).map((x) => x.env?.MOSS_REAL_ADAPTERS)).toEqual(["1"]);
    expect(Object.entries(jobs).filter(([, j]) => proofSteps(j).length > 0).map(([id]) => id).sort()).toEqual(["agent-adapters", "macos"]);
    for (const gate of ["lane-gate", "gate"]) expect([gate, (jobs[gate]!.needs as string[]).includes("agent-adapters")]).toEqual([gate, true]);
  });
});

describe("the path-to-area map", () => {
  test("a `!` pattern takes paths back out of the patterns before it; an area's own list is the only place it is read", () => {
    expect(matchesAny("scripts/embed-runtimes.sh", ["scripts/", "!scripts/ci/"])).toBe(true);
    expect(matchesAny("scripts/ci/lane", ["scripts/", "!scripts/ci/"])).toBe(false);
    expect(matchesAny("docs/a.md", ["scripts/", "!scripts/ci/"])).toBe(false);
  });

  // Each row: the files, the areas they start (every area is listed: a new area, or a path that starts one it should not, shows here),
  // and the acceptance units. "all" is every unit of ON_GITHUB.
  type Row = { name: string; files: string[]; areas: CiArea[]; units: string[] | "all" };
  const ROWS: Row[] = [
    { name: "a document", files: ["docs/moss-spec.md", "README.md", "follow_up.md", "LICENSE"], areas: [], units: [] },
    // The iPhone apps and the phone core have their own workflows: no desktop job, no macOS runner, only the scripts' Linux tests.
    { name: "the iPhone apps", files: ["apps/ios/project.yml", "apps/ios/Apps/MOSS/Assets.xcassets/AccentColor.colorset/Contents.json", "apps/ios/Packages/MossPhoneKit/Package.swift", "apps/ios/Apps/MOSS/Assets.xcassets/AppIcon.appiconset/Contents.json"], areas: ["scripts"], units: [] },
    { name: "the iOS workflows", files: [".github/workflows/ios.yml", ".github/workflows/ios-pull-request.yml"], areas: ["corelinux","scripts"], units: [] },
    { name: "the phone core (lane PC, when it lands)", files: ["native/phone-core/src/lib.rs", "native/phone-core/Cargo.toml"], areas: ["scripts"], units: [] },
    { name: "the native helpers", files: ["native/sandbox/windows-probe.cs", "native/input/macos/Package.swift", "native/link-sidecar/src/main.rs"], areas: ["scripts"], units: [] },
    // The macOS installer, the daemon and the packages carry the screen helper's app, built with the daemon.
    { name: "the screen helper's app", files: ["native/screen/macos/Package.swift", "native/screen/README.md"], areas: ["daemon", "packages", "installers", "scripts", "scriptsmac"], units: [] },
    { name: "the link sidecar", files: ["native/link/src/main.rs"], areas: ["packages", "link"], units: [] },
    { name: "the cross-computer mount launcher", files: ["native/mount/src/linux/mod.rs", "native/mount/Cargo.toml"], areas: ["packages", "scripts", "mount"], units: [] },
    { name: "the macOS mount helper", files: ["native/mount/macos/main.go", "native/mount/macos/go.mod"], areas: ["installers", "packages", "scripts", "mount"], units: [] },
    { name: "the logon task's launcher on Windows", files: ["native/win-launch/src/win.rs", "native/win-launch/Cargo.toml"], areas: ["scripts", "installers", "tree"], units: [] },
    { name: "the terminal's helper on Windows", files: ["native/conpty/src/win.rs", "native/conpty/Cargo.toml"], areas: ["installers", "tree"], units: [] },
    // The harness and its steps: a test file starts none, a step file its own unit, anything shared every unit.
    { name: "the acceptance's evidence list (the driver and apps/desktop's file-log test load it)", files: ["scripts/acceptance/evidence-lines.ts"], areas: ["workspaces", "typecheck", "corelinux", "scripts", "acceptance"], units: "all" },
    { name: "a test of the acceptance harness", files: ["scripts/acceptance/sealed-press.test.ts"], areas: ["typecheck", "corelinux", "scripts"], units: [] },
    { name: "one unit's step file", files: ["scripts/acceptance/canvas-step.ts"], areas: ["typecheck", "corelinux", "scripts", "acceptance"], units: ["canvas"] },
    { name: "the acceptance driver", files: ["scripts/acceptance/run.ts"], areas: ["typecheck", "corelinux", "scripts", "acceptance"], units: "all" },
    { name: "the window's steps", files: ["scripts/acceptance/ui-steps.ts"], areas: ["typecheck", "corelinux", "scripts", "acceptance"], units: "all" },
    { name: "a fixture of the acceptance", files: ["scripts/acceptance/fixtures/acceptance-ui/moss.json"], areas: ["typecheck", "corelinux", "scripts", "acceptance"], units: "all" },
    { name: "the unit runner", files: ["scripts/ci/acceptance-unit.ts"], areas: ["typecheck", "corelinux", "scripts", "acceptance"], units: "all" },
    // CI's own scripts take no macOS leg of the scripts' darwin tests: none reads them.
    { name: "the lane script", files: ["scripts/ci/lane"], areas: ["workspaces", "daemon", "app", "packages", "gallery", "typecheck", "lockfiles", "extension", "core", "corelinux", "windows", "fenceguard", "cli", "scripts", "scriptsmac", "codegen", "verify", "tree", "link", "linuxrepo", "adapters", "acceptance", "mount"], units: "all" },
    { name: "the Windows fence's CI scripts", files: ["scripts/ci/windows-fence/hold-account.ts", "scripts/ci/windows-fence/remove.ps1"], areas: ["typecheck", "corelinux", "windows", "scripts"], units: [] },
    // The sources of the Windows-only core tests (the windows-fence unit job's step for the plugin host, the guard, the ACL read-back and the secrets store) start the `windows` area as well as the core's.
    { name: "a source the Windows-only core tests exercise", files: ["packages/core/src/platform/win-acl.ts", "packages/core/src/plugin-host/link.ts"], areas: ["workspaces", "daemon", "packages", "typecheck", "core", "windows", "cli", "scripts", "scriptsmac", "verify", "acceptance"], units: "all" },
    // The fence, the approval checks and the Windows launcher's sources start the fence's guard (lane WS11): the windows-fence end-to-end job IN the lane gate.
    { name: "the fence's source", files: ["packages/core/src/fence/win-fenced.ts"], areas: ["workspaces", "daemon", "packages", "typecheck", "core", "fenceguard", "cli", "scripts", "scriptsmac", "verify", "acceptance"], units: "all" },
    { name: "the approval checks", files: ["packages/core/src/approvals/bot-check.ts"], areas: ["workspaces", "daemon", "packages", "typecheck", "core", "fenceguard", "cli", "scripts", "scriptsmac", "verify", "acceptance"], units: "all" },
    { name: "the Windows launcher's build script", files: ["scripts/build-srt-win.ps1"], areas: ["installers", "typecheck", "corelinux", "fenceguard", "scripts", "scriptsmac"], units: [] },
    { name: "the Windows launcher's patches", files: ["vendor/srt-win/patches/0001-x.patch"], areas: ["installers", "fenceguard", "scripts"], units: [] },
    { name: "the Windows launcher's CI build", files: ["scripts/ci/windows-fence/build-launcher.ps1"], areas: ["typecheck", "corelinux", "windows", "fenceguard", "scripts"], units: [] },
    { name: "a script the macOS tests read", files: ["scripts/embed-runtimes.sh"], areas: ["typecheck", "corelinux", "scripts", "scriptsmac"], units: [] },
    // The shared packages start everything that builds on them.
    { name: "the protocol", files: ["packages/protocol/src/agents.ts", "packages/protocol/generated/moss/agents.json"], areas: ["workspaces", "daemon", "packages", "gallery", "typecheck", "core", "cli", "scripts", "codegen", "verify", "link", "acceptance"], units: "all" },
    { name: "the plugin SDK", files: ["packages/plugin-sdk/src/views.ts", "packages/plugin-sdk/generated/catalog.json"], areas: ["workspaces", "daemon", "app", "packages", "gallery", "typecheck", "core", "cli", "scripts", "verify", "acceptance"], units: "all" },
    { name: "the engine's source", files: ["packages/core/src/agents/driver.ts"], areas: ["workspaces", "daemon", "packages", "typecheck", "core", "cli", "scripts", "scriptsmac", "verify", "adapters", "acceptance"], units: "all" },
    { name: "the engine's tests only", files: ["packages/core/test/fence/win-fenced.test.ts"], areas: ["workspaces", "daemon", "packages", "typecheck", "core", "cli", "scripts", "verify"], units: [] },
    { name: "a service", files: ["services/push/src/index.ts", "services/push/wrangler.jsonc"], areas: ["workspaces", "typecheck", "scripts"], units: [] },
    { name: "an app of the desktop's", files: ["apps/moss/src/main/press.ts", "apps/desktop/src/main/ui/brokers.ts"], areas: ["workspaces", "app", "packages", "typecheck", "corelinux", "scripts", "acceptance"], units: "all" },
    { name: "an app's tests only", files: ["apps/moss/test/press-sequences.test.ts"], areas: ["workspaces", "app", "typecheck", "scripts"], units: [] },
    { name: "the SDK's examples directory", files: ["examples/sample-echo/src/index.ts"], areas: ["workspaces", "typecheck", "corelinux"], units: [] },
    { name: "the Cowork launcher", files: ["apple/Cowork/WinterCoworkLauncher/Package.swift"], areas: ["core", "scripts", "scriptsmac", "cowork"], units: [] },
    { name: "the old Chrome extension's native host", files: ["apple/ComputerUse/WinterBrowserHost/Sources/Host.swift"], areas: ["core", "scripts", "swift"], units: [] },
    { name: "the rest of apple/ (the Computer Use core)", files: ["apple/ComputerUse/WinterCUCore/Package.swift"], areas: ["core","scripts"], units: [] },
    { name: "the Android apps", files: ["apps/android/moss/build.gradle.kts", ".github/workflows/android.yml"], areas: ["corelinux", "scripts"], units: [] },
    { name: "the brand assets and the release notes", files: ["assets/brand/lockup-on-dark.svg", "releases/notes/0.113.0.md"], areas: ["scripts"], units: [] },
  ];

  for (const row of ROWS) {
    test(`${row.name}: ${row.areas.join(" ") || "no area"}; ${row.units === "all" ? "every acceptance unit" : row.units.length === 0 ? "no acceptance unit" : `the ${row.units.join(", ")} unit`}`, () => {
      // Every area, in CI_AREA_NAMES' order.
      expect(on(row.files)).toEqual(CI_AREA_NAMES.filter((a) => row.areas.includes(a)));
      expect(acceptanceUnits(row.files)).toEqual(row.units === "all" ? [...ON_GITHUB] : ON_GITHUB.filter((u) => (row.units as string[]).includes(u)));
      expect(unmapped(row.files)).toEqual([]);
    });
  }

  test("a path no area maps runs every area and every unit (fail closed), the inert ones run none", () => {
    for (const f of ["newtop/x.ts", "apps/watch/build.gradle", "native/newlib/src/lib.rs", "Makefile", "docs-but-not/x.md"]) {
      expect([f, isKnown(f)]).toEqual([f, false]);
      expect(on([f]), f).toEqual(EVERY);
      expect(acceptanceUnits([f]), f).toEqual([...ON_GITHUB]);
    }
    // One stray path in an otherwise small change: everything.
    expect(on(["docs/a.md", "apps/watch/x.kt"])).toEqual(EVERY);
    for (const f of ["docs/a/b.md", "README.md", "CONTRIBUTING.md", ".gitignore"]) expect([f, isKnown(f), on([f])]).toEqual([f, true, []]);
    // A change with no files (an empty diff) runs nothing; no diff to go on runs everything.
    expect(on([])).toEqual([]);
    expect(areasFor(undefined).acceptance).toBe(true);
    expect(acceptanceUnits(undefined)).toEqual([...ON_GITHUB]);
  });

  test("every tracked file is mapped: no path of this checkout runs the whole table by accident", () => {
    const tracked = Bun.spawnSync(["git", "ls-files"], { cwd: join(import.meta.dir, ".."), stdout: "pipe" }).stdout.toString().split("\n").filter(Boolean);
    expect(unmapped(tracked)).toEqual([]);
  });

  test("a folder of native/ that holds a workspace package is covered by the workspaces' tests", () => {
    for (const dir of readdirSync(join(import.meta.dir, "..", "native"), { withFileTypes: true })) {
      if (dir.isDirectory() && existsSync(join(import.meta.dir, "..", "native", dir.name, "package.json"))) expect(areasFor([`native/${dir.name}/src/x.ts`]).workspaces, dir.name).toBe(true);
    }
  });

  test("a rename counts both paths: a file moved out of one area into another is a change to both", () => {
    // ci-changes reads `git diff --name-only --no-renames`: the old path is a change too (the source holds the flag).
    expect(readFileSync(join(import.meta.dir, "ci-changes.ts"), "utf8")).toContain('"--no-renames"');
  });

  test("what builds on a package starts when the package changes: the jobs of a dependent's source are the jobs of the dependency's", () => {
    const root = join(import.meta.dir, "..");
    const dirs = ["packages", "services", "examples", "extensions"].flatMap((d) => readdirSync(join(root, d), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => `${d}/${e.name}`))
      .concat(["apps/desktop", "apps/moss", "plugins/moss/plugins/shell"]);
    const pkgs = new Map<string, { dir: string; deps: string[] }>();
    for (const dir of dirs) {
      const file = join(root, dir, "package.json");
      if (!existsSync(file)) continue;
      const p = JSON.parse(readFileSync(file, "utf8")) as { name: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
      pkgs.set(p.name, { dir, deps: Object.entries({ ...p.dependencies, ...p.devDependencies }).filter(([, v]) => v.startsWith("workspace:")).map(([k]) => k) });
    }
    const dependentsOf = (name: string, seen = new Set<string>()): Set<string> => {
      for (const [other, p] of pkgs) if (p.deps.includes(name) && !seen.has(other)) { seen.add(other); dependentsOf(other, seen); }
      return seen;
    };
    // The jobs a source file of a package starts on a lane's manual run (a test file starts no unit, so a source file stands for it).
    const jobsOf = (dir: string): string[] => planForFiles([`${dir}/src/__probe.ts`]).jobs.map((j) => j.id).sort();
    // What a dependency's change does NOT have to start of its dependent's: jobs behind the dependent's own files. (The engine's own
    // test-harness is a dev dependency of the engine, whose suites run on the core's own areas; the services' account tests import
    // the harness's stub, which the `core` area names itself: ci-changes.ts.) The apps' builds and window tests are behind the `app` area alone, as
    // their steps in `machine` and `machine-windows` are: on a Mac they are a job, so it shows here.
    const OWN: Record<string, string[]> = {
      "packages/core": ["tree", "link", "adapters", "windows-fence"],
      "packages/test-harness": ["core", "daemon", "verify", "cli", "cli-linux", "cli-windows", "macos", "sealed-core", "sealed-core-windows", "core-linux", "machine", "machine-windows", "packages", "packages-installed", "stock-ubuntu-26", "windows-fence", "agent-adapters", "link", "tree", "link-windows", "tree-windows", "scripts", "acceptance", "gallery", "installers", "installers-windows", "installers-windows-build", "installers-windows-one-copy", "linux-repo-signatures", "test-extension", "lockfiles", "codegen"],
    };
    const missing: string[] = [];
    for (const [name, p] of pkgs) {
      for (const dependent of dependentsOf(name)) {
        const d = pkgs.get(dependent)!;
        const need = jobsOf(d.dir).filter((j) => !jobsOf(p.dir).includes(j) && !(OWN[p.dir] ?? []).includes(j) && j !== "machine-app-mac");
        if (need.length > 0 && p.dir.startsWith("packages/")) missing.push(`${p.dir} -> ${d.dir}: ${need.join(" ")}`);
      }
    }
    expect(missing).toEqual([]);
  });
});

// The lanes merged into lane-int/moss between 2026-11-17 and 2026-11-24 (git log origin/main..origin/lane-int/moss): each one's real
// changed files (trimmed to a file or two per folder), the areas a manual scoped run takes for them, the acceptance units and whether a
// macOS runner starts. A lane that touched the engine or the app still takes the whole table, as it must; one that touched the iPhone apps,
// a service, a CI script or an engine test file takes a few Linux jobs. A change to the map that moves one of these shows here.
describe("regression list: the lanes of this week", () => {
  type Lane = { lane: string; what: string; files: string[]; areas: CiArea[]; units: string[] | "all"; macos: boolean };
  const LANES: Lane[] = [
    { lane: "press under load", what: "PL: the main-process press gates, the stall watch, the app log", files: ["apps/desktop/src/main/index.ts","apps/desktop/test/send-gate-load.test.ts","apps/moss/src/main/index.ts","apps/moss/test/moss-app-log.test.ts","packages/app-release/src/app-log.ts","packages/app-release/src/stall-watch.ts","packages/app-release/test/app-log-safety.test.ts","packages/app-release/test/stall-watch.test.ts","apps/desktop/test/send-gate-sequences.test.ts","apps/moss/test/file-log.test.ts","apps/moss/test/press-load.test.ts","apps/moss/test/press-sequences.test.ts","apps/moss/src/window/conversation/Conversation.tsx","apps/moss/test/window.test.tsx"],
      areas: ["workspaces","app","packages","typecheck","corelinux","scripts","acceptance"], units: "all", macos: true },
    { lane: "iOS apps", what: "IA: the two iPhone apps and their workflow", files: ["apps/ios/Packages/MossPhoneKit/Sources/MossPhoneKit/Views/PairingScreen.swift",".github/workflows/ios.yml","apps/ios/.gitignore","apps/ios/Apps/MOSS/Assets.xcassets/AccentColor.colorset/Contents.json","apps/ios/Apps/MOSSCode/Assets.xcassets/AccentColor.colorset/Contents.json","apps/ios/Apps/MOSS/Assets.xcassets/AppIcon.appiconset/Contents.json","apps/ios/project.yml"],
      areas: ["corelinux","scripts"], units: [], macos: true },
    { lane: "devices and pairing settings", what: "DV: pairing by QR, device names, the relay choice", files: ["apps/moss/src/main/engine.ts","apps/moss/src/shared/view.ts","apps/moss/src/window/settings/SettingsPage.tsx","apps/moss/test/ma2-pages.test.tsx","docs/devices-map.md","packages/protocol/src/devices.ts","plugins/moss/plugins/settings/client/SettingsModal.tsx","packages/core/src/devices/names.ts","packages/core/src/ipc/device-links.ts","packages/core/src/links/pairing.ts","packages/core/test/ipc/device-links.test.ts","apps/desktop/src/main/ui/tree-calls.ts","apps/desktop/test/runtime.test.ts","apps/desktop/test/tree-calls.test.ts"],
      areas: ["workspaces","daemon","app","packages","gallery","typecheck","core","corelinux","cli","scripts","scriptsmac","codegen","verify","link","acceptance"], units: "all", macos: true },
    { lane: "Windows fence WS5/WS6", what: "WS: sandbox remove on Windows", files: ["packages/cli/src/main.ts","packages/core/src/fence/win-fenced.ts","packages/core/src/index.ts","packages/core/test/fence/win-fenced.e2e.test.ts","scripts/ci/windows-fence/remove.ps1","scripts/ci/windows-fence/hold-account.ts"],
      areas: ["workspaces","daemon","packages","typecheck","core","corelinux","windows","fenceguard","cli","scripts","scriptsmac","verify","acceptance"], units: "all", macos: true },
    { lane: "push service", what: "the push service's topics per phone app", files: ["services/push/wrangler.jsonc","services/push/src/apns.ts","services/push/src/env.ts","services/push/src/fcm.ts","services/push/src/index.ts","services/push/src/push-do.ts","services/push/test/fake-log.ts","services/push/test/node/fakes.ts","services/push/test/notifier-integration.test.ts","services/push/test/push.test.ts","services/push/test/routing.test.ts","services/push/vitest.config.ts"],
      areas: ["workspaces","typecheck","scripts"], units: [], macos: true },
    { lane: "phone push routing", what: "the notifier, the registry and the engine's pairing record", files: ["plugins/moss/plugins/push/src/notifier.ts","packages/core/src/daemon.ts","packages/core/src/notify/core-updates.ts","packages/plugin-sdk/src/api/plugin-api.ts","packages/protocol/src/push-routing.ts","packages/protocol/test/push-routing.test.ts","plugins/moss/plugins/notifications/src/notifier.ts","packages/core/src/contracts/device-registry.ts","packages/core/src/devices/registry.ts","packages/core/src/identity/sas.ts","packages/core/src/links/pairing.ts","packages/core/test/ipc/link-clients.test.ts","packages/plugin-sdk/src/views.ts","packages/protocol/generated/moss/core.json"],
      areas: ["workspaces","daemon","app","packages","gallery","typecheck","core","corelinux","cli","scripts","scriptsmac","codegen","verify","link","acceptance"], units: "all", macos: true },
    { lane: "phone start", what: "a paired phone starts a coding session", files: ["packages/core/src/agents/tests/adapter-card.test.ts","packages/protocol/test/session-graph.test.ts","packages/core/test/ipc/link-clients.test.ts","packages/protocol/generated/moss/agents.json","packages/protocol/src/agents.ts","packages/protocol/test/remote-start.test.ts","packages/core/src/contracts/device-registry.ts","packages/core/src/daemon.ts","packages/core/src/devices/tests/registry.test.ts"],
      areas: ["workspaces","daemon","packages","gallery","typecheck","core","cli","scripts","scriptsmac","codegen","verify","link","adapters","acceptance"], units: "all", macos: true },
    { lane: "agents early start", what: "the idle timer of an early-started agent", files: ["packages/core/src/agents/driver.ts"],
      areas: ["workspaces","daemon","packages","typecheck","core","cli","scripts","scriptsmac","verify","adapters","acceptance"], units: "all", macos: true },
    { lane: "CI lane wait", what: "scripts/ci/lane polls once a minute", files: ["scripts/ci/lane"],
      areas: ["workspaces","daemon","app","packages","gallery","typecheck","lockfiles","extension","core","corelinux","windows","fenceguard","cli","scripts","scriptsmac","codegen","verify","tree","link","linuxrepo","adapters","acceptance","mount"], units: "all", macos: true },
    { lane: "composer model read", what: "the composer's model read and acceptance row 11", files: ["plugins/moss/plugins/composer/client/entry.tsx","scripts/acceptance/ui-steps.ts"],
      areas: ["workspaces","app","gallery","typecheck","corelinux","scripts","acceptance"], units: "all", macos: true },
    { lane: "core test only", what: "one engine test file", files: ["packages/core/test/fence/win-fenced.test.ts"],
      areas: ["workspaces","daemon","packages","typecheck","core","cli","scripts","verify"], units: [], macos: true },
    { lane: "plugin-sdk views", what: "the SDK's generated views.ts", files: ["packages/plugin-sdk/src/views.ts"],
      areas: ["workspaces","daemon","app","packages","gallery","typecheck","core","cli","scripts","verify","acceptance"], units: "all", macos: true },
  ];
  for (const l of LANES) {
    test(`${l.lane} (${l.what}): ${l.areas.join(" ")}; ${l.units === "all" ? "every unit" : l.units.length === 0 ? "no unit" : l.units.join(" ")}; ${l.macos ? "macOS runners" : "no macOS runner"}`, () => {
      expect(on(l.files)).toEqual(l.areas);
      expect(acceptanceUnits(l.files)).toEqual(l.units === "all" ? [...ON_GITHUB] : l.units);
      expect(planForFiles(l.files).macos > 0).toBe(l.macos);
      expect(unmapped(l.files)).toEqual([]);
    });
  }
});

describe("the scope a run states", () => {
  const all = (changed: string[] | undefined) => { const areas = areasFor(changed); return scopeOf({ changed, areas, units: areas.acceptance ? acceptanceUnits(changed) : [], why: "a manual scoped run", base: "8ce5aef0b" }); };

  test("a diff that touches the paths of a workflow beside the run names it; others, and a run with no diff, name none", () => {
    expect(besideFor(["packages/core/src/secrets/moss-secret-store.ts"])).toEqual(["deb mount"]);
    expect(besideFor(["scripts/release/headless-keyring-check.sh"])).toEqual(["deb mount"]);
    expect(besideFor(["native/mount/src/main.rs"])).toEqual(["deb mount", "fedora mount"]);
    expect(besideFor(["packaging/linux/after-install.sh"])).toEqual(["local-ports-apparmor", "deb mount", "fedora mount"]);
    expect(besideFor(["apps/desktop/electron-builder.yml"])).toEqual(["deb mount", "fedora mount"]);
    expect(besideFor([".github/workflows/fedora-mount.yml"])).toEqual(["fedora mount"]);
    expect(besideFor(["packages/core/src/agents/moss-code/backend.ts"])).toEqual(["local-model"]);
    for (const none of [["apps/desktop/src/main/index.ts", "scripts/acceptance/router-step.ts"], undefined, []]) expect(besideFor(none)).toEqual([]);
  });

  test("a run whose areas are narrower than their names says so: corelinux without core is the Linux shards only, windows is the fence only", () => {
    expect(all([".github/workflows/queue-sweep.yml"]).scope).toContain("corelinux: core · linux only, no macOS leg");
    expect(all(["docs/claude/usage.md"]).scope).toContain("corelinux: core · linux only, no macOS leg");
    expect(all([".github/workflows/windows-fence.yml"]).scope).toContain("windows: windows-fence only");
    // the core's own sources run the macOS legs too: no such note
    expect(all(["packages/core/src/daemon.ts"]).scope).not.toContain("no macOS leg");
    expect(all(["scripts/cowork-native-lib.ts"]).scope).not.toContain("no macOS leg");
  });

  test("a scoped run says SCOPED RUN, how many areas ran and were skipped, and the acceptance units; a full one says FULL RUN", () => {
    const s = all(["apps/ios/project.yml"]);
    expect(s.scope).toBe("SCOPED RUN: 1 of 27 areas ran, 26 skipped as untouched; 0 of 30 acceptance units (1 file(s) changed since 8ce5aef0b; a manual scoped run)");
    expect(s.ran).toEqual(["scripts"]);
    expect(s.skipped).toContain("acceptance");
    expect(all(undefined).scope).toStartWith("FULL RUN: every area, 30 of 30 acceptance units");
    // ... and it says the parked areas stayed out, and how to run them.
    expect(all(undefined).scope).toContain("parked, not run (none of their own sources changed): swift cowork previewdevice; lane start --parked runs them");
    // CI's own definition runs every area but the installers and the parked ones: still a scoped run, which says so.
    expect(all([".github/workflows/ci.yml"]).scope).toStartWith("SCOPED RUN: 23 of 27 areas ran, 4 skipped as untouched; 30 of 30 acceptance units");
    expect(all([".github/workflows/ci.yml", "packaging/linux/after-install.sh"]).scope).toStartWith("FULL RUN: every area, 30 of 30 acceptance units, as the 2 file(s) changed since 8ce5aef0b touched them all");
    // A change to a parked area's own sources runs it, and the full run then has nothing left out but the installers' kind of skips.
    expect(all(["apple/ComputerUse/WinterBrowserHost/Sources/Host.swift"]).ran).toContain("swift");
    expect(all(["apple/ComputerUse/WinterBrowserHost/Sources/Host.swift"]).scope).not.toContain("parked, not run");
  });

  test("the device preview area (parked): its own sources only, and `--only-area` runs it alone with no acceptance unit", () => {
    for (const f of ["plugins/preview/moss.json", "plugins/preview/host/index.ts", "scripts/acceptance/preview-device-step.ts", "scripts/acceptance/simulator-real.ts", "scripts/acceptance/simulator-sample/Sample.swift"]) expect(areasFor([f]).previewdevice, f).toBe(true);
    for (const f of [".github/workflows/ci.yml", "package.json", "plugins/media/moss.json", "scripts/ci-changes.ts", "packages/core/src/plugin-host/api/outside-spawns.ts", "packages/core/src/plugin-downloads/store.ts"]) expect(areasFor([f]).previewdevice, f).toBe(false);
    expect(areasFor(undefined).previewdevice).toBe(false);
    const out = Bun.spawnSync([process.execPath, join(import.meta.dir, "ci-changes.ts"), "--only-area", "previewdevice", "--why", "a manual run of only: preview-device"], { stdout: "pipe", env: { ...process.env, GITHUB_OUTPUT: "" } }).stdout.toString();
    expect(out).toContain("previewdevice=true\n");
    expect(out).toContain("acceptance=false\n");
    expect(out).toContain("workspaces=false\n");
    expect(out).toContain("acceptance_units=[]\n");
    expect(out).toContain("scope=SCOPED RUN: 1 of 27 areas ran");
  });

  test("`--only-none` (a manual `only=bridge-proof`) runs no area and no acceptance unit", () => {
    const out = Bun.spawnSync([process.execPath, join(import.meta.dir, "ci-changes.ts"), "--only-none", "--why", "a manual run of only: bridge-proof"], { stdout: "pipe", env: { ...process.env, GITHUB_OUTPUT: "" } }).stdout.toString();
    for (const a of CI_AREA_NAMES) expect(out).toContain(`${a}=false\n`);
    expect(out).toContain("acceptance_units=[]\n");
  });

  test("a path no area maps says so in the scope: the run is full because it could not be sure", () => {
    const s = all(["apps/watch/x.kt"]).scope;
    expect(s).toContain("FULL RUN");
    expect(s).toContain("1 changed path(s) no area maps, e.g. apps/watch/x.kt (fail closed");
  });

  test("an acceptance-only run says so", () => {
    const areas = Object.fromEntries(CI_AREA_NAMES.map((a) => [a, a === "acceptance"])) as Record<CiArea, boolean>;
    expect(scopeOf({ changed: [], areas, units: ON_GITHUB, why: "a manual run of only: acceptance", onlyAcceptance: true }).scope).toBe("ACCEPTANCE ONLY: 30 of 30 acceptance units; no other area (a manual run of only: acceptance)");
  });

  test("the CLI prints the same lines the workflow's outputs carry", () => {
    const run = (args: string[]) => Bun.spawnSync([process.execPath, join(import.meta.dir, "ci-changes.ts"), ...args], { stdout: "pipe", env: { ...process.env, GITHUB_OUTPUT: "" } }).stdout.toString();
    const out = run(["--all", "--why", "a push to an integration branch runs everything"]);
    expect(out).toContain("acceptance=true");
    expect(out).toContain(`acceptance_units=${JSON.stringify([...ON_GITHUB])}`);
    expect(out).toContain("scope=FULL RUN: every area, 30 of 30 acceptance units (a push to an integration branch runs everything; parked, not run");
    expect(out).toContain("swift=false\n");
    expect(out).toContain("cowork=false\n");
    // `--parked` runs them; `--parked-base` runs them for the lane's own diff (the base is read from this repository's history).
    expect(run(["--all", "--parked", "--why", "x"])).toContain("scope=FULL RUN: every area, 30 of 30 acceptance units (x)");
    expect(run(["--all", "--parked-base", "0000000000000000000000000000000000000000", "--why", "x"])).toContain("cowork=true\n");
    expect(run(["--only-acceptance", "--why", "x"])).toContain("workspaces=false\n");
    // A base that cannot be read here runs every area, and the scope says why.
    const bad = run(["--base", "0000000000000000000000000000000000000000", "--why", "a manual scoped run"]);
    expect(bad).toContain("scope=FULL RUN: every area");
    expect(bad).toContain("could not be read here: fail closed");
  });
});

// Where the full run happens: a push to an integration branch runs the tip checks, the merge queue runs everything, the all-day workflow
// starts the rest (owner's decision of 2026-12-15).
describe("the shape of the full run", () => {
  const root = join(import.meta.dir, "..");
  const text = (f: string): string => readFileSync(join(root, ".github", "workflows", f), "utf8");
  const ci = Bun.YAML.parse(text("ci.yml")) as { jobs: Record<string, { "timeout-minutes"?: number; steps?: Array<{ name?: string; uses?: string; env?: Record<string, string>; with?: Record<string, string> }> }> };
  const cli = (args: string[]): string => Bun.spawnSync([process.execPath, join(import.meta.dir, "ci-changes.ts"), ...args], { stdout: "pipe", env: { ...process.env, GITHUB_OUTPUT: "" } }).stdout.toString();

  test("--tip: only the typecheck, the lockfiles and the protocol codegen, no acceptance unit, and a scope that says it is not a full run", () => {
    const out = cli(["--tip", "--why", "a push"]);
    for (const a of CI_AREA_NAMES) expect([a, out.includes(`\n${a}=true\n`)]).toEqual([a, TIP_AREAS.includes(a)]);
    expect(TIP_AREAS).toEqual(["typecheck", "lockfiles", "codegen"]);
    expect(out).toContain("acceptance_units=[]\n");
    expect(out).toContain("scope=TIP CHECKS ONLY, NOT A FULL RUN");
  });

  test("the changes job: a push runs the tip checks, a merge group runs every area (the parked ones for their own sources), a manual run is as before", () => {
    const steps = (Bun.YAML.parse(text("ci.yml")) as { jobs: Record<string, { steps: Array<{ id?: string; run?: string }> }> }).jobs.changes!.steps;
    const run = steps.find((x) => x.id === "areas")!.run!;
    expect(run).toContain('push) bun scripts/ci-changes.ts --tip ');
    expect(run).toContain('bun scripts/ci-changes.ts --all --queue --event merge_group --parked-base "$GROUP_BASE"');
    expect(run).not.toContain("a push to an integration branch runs everything");
    // The queue's flags give every area and every unit, the parked ones apart.
    const out = cli(["--all", "--queue", "--event", "merge_group", "--parked-base", "0000000000000000000000000000000000000000", "--why", "q"]);
    for (const a of CI_AREA_NAMES) expect([a, out.includes(`\n${a}=true\n`)]).toEqual([a, true]);
    expect(out).toContain(`acceptance_units=${JSON.stringify([...ON_GITHUB])}`);
    expect(queueAreasFor(undefined).acceptance).toBe(true);
  });

  test("typecheck has time for a slow runner, and the pinned headless build's install is kept, keyed by the pin and its digests", () => {
    expect(ci.jobs.typecheck!["timeout-minutes"]).toBeGreaterThanOrEqual(30);
    const machine = ci.jobs.machine!.steps!;
    const cache = machine.findIndex((x) => x.uses?.startsWith("actions/cache@"));
    const test = machine.findIndex((x) => x.name === "Daemon · Headless browser test");
    expect(cache).toBeGreaterThan(-1);
    expect(cache).toBeLessThan(test);
    expect(machine[cache]!.with!.key).toContain("headless-shell.pins.json");
    expect(machine[cache]!.with!.key).toContain("integrity.json");
    expect(machine[test]!.env!.MOSS_HEADLESS_DIR).toBe("${{ runner.temp }}/moss-headless");
    expect(machine[cache]!.with!.path).toBe("${{ runner.temp }}/moss-headless/cft");
  });

  test("the all-day workflow: a push to lane-int/moss and two schedules, one at a time, a force input, and every workflow that left the push trigger is dispatched on lane-int/moss and can be", () => {
    const nightly = Bun.YAML.parse(text("nightly-lane-int.yml")) as { on: { push: unknown; schedule: Array<{ cron: string }>; workflow_dispatch: { inputs: Record<string, { default: unknown }> } }; jobs: Record<string, { if?: string; concurrency?: unknown }> };
    expect(nightly.on.push).toEqual({ branches: ["lane-int/moss"] });
    expect(nightly.jobs.dispatch!.concurrency).toEqual({ group: "full-run-lane-int", "cancel-in-progress": false });
    expect([nightly.jobs.dispatch!.if, nightly.jobs["job-limits"]!.if]).toEqual([undefined, "${{ github.event_name != 'push' && github.event.inputs.ended != 'true' }}"]);
    expect(nightly.on.schedule).toHaveLength(2);
    const hours = nightly.on.schedule.map((c) => Number(c.cron.split(" ")[1]));
    expect(Math.abs(hours[1]! - hours[0]!)).toBe(12);
    for (const c of nightly.on.schedule) expect(c.cron.split(" ")[0]).not.toBe("0");
    expect(nightly.on.workflow_dispatch.inputs.force!.default).toBe(false);
    const body = text("nightly-lane-int.yml");
    expect(body).toContain('bun scripts/ci/full-run.ts --repo "$REPO" --event "$EVENT" $FORCE');
    expect(TARGETS.filter((t) => t.file === "ci.yml")).toEqual([{ file: "ci.yml", title: "CI · all · all", inputs: { only: "all", scope: "all" } }, { file: "ci.yml", title: "CI · acceptance-windows · all", inputs: { only: "acceptance-windows" } }]);
    const left = ["ios.yml", "ios-engine.yml", "phone-core.yml", "wm-win-mount-rows.yml", "android.yml", "android-engine.yml", "deb-mount.yml", "fedora-mount.yml", "local-ports-apparmor.yml", "services-dry-run.yml", "screen-joined.yml", "local-model.yml"];
    expect(TARGETS.map((t) => t.file).filter((f) => f !== "ci.yml")).toEqual(left);
    for (const f of left) {
      expect([f, TARGETS.find((t) => t.file === f)!.inputs]).toEqual([f, undefined]);
      const doc = Bun.YAML.parse(text(f)) as { on: { push: { branches?: string[]; "branches-ignore"?: string[] }; workflow_dispatch: unknown } };
      const onLaneInt = doc.on.push.branches === undefined ? !(doc.on.push["branches-ignore"] ?? []).includes("lane-int/**") : doc.on.push.branches.some((b) => b.startsWith("lane-int"));
      expect([f, onLaneInt, "workflow_dispatch" in doc.on]).toEqual([f, false, true]);
    }
    // The job-limits check runs here and fails on a job over 70% of its limit, so the committed table cannot go stale unseen.
    expect(body).toContain("bun scripts/ci/job-limits.ts --rows \"$RUNNER_TEMP/rows.tsv\" --fail-on-flag");
    // ci.yml names a manual run, so the skip check can tell a full run from a scoped one.
    expect(text("ci.yml")).toContain("run-name: ${{ github.event_name == 'workflow_dispatch' && format('CI · {0} · {1}{2}', inputs.only, inputs.scope, inputs.keep && ' · kept' || '') || '' }}");
  });

  test("a push to lane-int starts ci.yml's quick checks and no other workflow but the one that starts the full run when it is due (the rest run in the merge queue and all day on its tip)", () => {
    for (const f of readdirSync(join(root, ".github", "workflows")).filter((x) => x.endsWith(".yml") && x !== "ci.yml" && x !== "nightly-lane-int.yml")) {
      const doc = Bun.YAML.parse(text(f)) as { on?: string | string[] | { push?: { branches?: string[]; "branches-ignore"?: string[] } | null } };
      // A bare `on: push` (or `on: [push, …]`, or `push:` with nothing under it) is every branch, lane-int too.
      const bare = doc.on === "push" || (Array.isArray(doc.on) && doc.on.includes("push")) || (typeof doc.on === "object" && !Array.isArray(doc.on) && doc.on !== null && "push" in doc.on && doc.on.push === null);
      const push = bare ? {} : typeof doc.on === "object" && !Array.isArray(doc.on) && doc.on !== null ? (doc.on.push ?? undefined) : undefined;
      // `push:` with no branch list is every branch, lane-int too, unless branches-ignore names it.
      const onLaneInt = push === undefined ? false
        : push.branches !== undefined ? push.branches.some((b) => b.startsWith("lane-int") || b === "**" || b === "*")
        : !(push["branches-ignore"] ?? []).includes("lane-int/**");
      expect([f, onLaneInt]).toEqual([f, false]);
    }
  });

  // The workflows that run beside a lane's own run (scripts/ci/lane-runs.ts COVERED) are dispatched by its `changes` job when the diff touches their paths,
  // and read by its gates. Those below start on a push to a lane's branch too, when it touches their files: the own run then takes that run of the head.
  test("a push to a lane/** branch starts no workflow that its own run starts, but for the two that always did", () => {
    const PUSH_ON_LANE = ["deno-notices.yml", "package-manifests.yml", "phone-licences.yml"];
    const onLane = (f: string): boolean => {
      const doc = Bun.YAML.parse(text(f)) as { on?: { push?: { branches?: string[] } | null } };
      const push = doc.on?.push;
      return push !== undefined && push !== null && (push.branches === undefined || push.branches.some((b) => b === "lane/**" || b === "**" || b === "lane/*"));
    };
    for (const { file: f } of COVERED) {
      expect([f, onLane(f)]).toEqual([f, PUSH_ON_LANE.includes(f)]);
      const doc = Bun.YAML.parse(text(f)) as { on: { workflow_dispatch: unknown } };
      expect(coveredPaths(f)).toContain(`.github/workflows/${f}`);
      expect("workflow_dispatch" in doc.on).toBe(true);
    }
    for (const f of PUSH_ON_LANE) expect([f, onLane(f)]).toEqual([f, true]);
    // These two run on a push to main and in the all-day run too; the stock Ubuntu one in the merge queue (its paths) and weekly.
    for (const f of ["local-ports-apparmor.yml", "local-model.yml"]) {
      const doc = Bun.YAML.parse(text(f)) as { on: { push: { branches: string[] }; merge_group?: { paths: string[] }; schedule?: unknown[] } };
      expect(doc.on.push.branches).toEqual(["main"]);
      expect([f, (doc.on.merge_group?.paths.length ?? 0) > 0, doc.on.schedule?.length ?? 0]).toEqual([f, f === "local-ports-apparmor.yml", f === "local-ports-apparmor.yml" ? 1 : 0]);
      expect(TARGETS.map((t) => t.file)).toContain(f);
    }
  });

  test("ci.yml's `changes` job alone can cancel and dispatch runs (actions: write), and the starter's reason is an input", () => {
    const ci = Bun.YAML.parse(text("ci.yml")) as { permissions: Record<string, string>; on: { workflow_dispatch: { inputs: Record<string, { type: string; default: unknown }> } }; jobs: Record<string, { permissions?: Record<string, string>; steps?: Array<{ name?: string; if?: string; "continue-on-error"?: boolean; run?: string }> }> };
    expect(ci.permissions).toEqual({ contents: "read", packages: "read", actions: "read" });
    expect(ci.jobs.changes!.permissions).toEqual({ contents: "read", packages: "read", actions: "write" });
    for (const [id, j] of Object.entries(ci.jobs)) if (id !== "changes") expect([id, j.permissions?.actions === "write"]).toEqual([id, false]);
    expect(ci.on.workflow_dispatch.inputs.why).toEqual(expect.objectContaining({ type: "string", default: "" }));
    const step = ci.jobs.changes!.steps!.find((st) => (st.name ?? "").startsWith("Older heads"))!;
    expect(step["continue-on-error"]).toBe(true);
    expect(step.if).toContain("startsWith(github.head_ref || github.ref_name, 'lane/')");
    expect(step.run).toContain("lane-runs.ts cancel-older");
    expect(step.run).toContain("|| true");
  });
});

// Scoped becomes own unless said why: one decision (effectiveScope), read by ci.yml's `changes` job.
describe("effectiveScope", () => {
  const lane = { ref: "lane/l1-x", event: "workflow_dispatch", hasBase: true };
  test("a scoped or full run by hand on a lane's branch is an own run unless a reason is given", () => {
    expect(effectiveScope({ ...lane, asked: "scoped" })).toEqual({ scope: "own", lowered: "asked scoped, ran own: no reason given (why=)" });
    expect(effectiveScope({ ...lane, asked: "all" })).toEqual({ scope: "own", lowered: "asked all, ran own: no reason given (why=)" });
    expect(effectiveScope({ ...lane, asked: "scoped", why: "   " }).scope).toBe("own");
    expect(effectiveScope({ ...lane, asked: "scoped", ref: "refs/heads/lane/l1-x" }).scope).toBe("own");
  });
  test("with a reason (why, or areas) it runs as asked; an own run stays own", () => {
    expect(effectiveScope({ ...lane, asked: "scoped", why: "probe" })).toEqual({ scope: "scoped" });
    expect(effectiveScope({ ...lane, asked: "all", why: "release check" })).toEqual({ scope: "all" });
    expect(effectiveScope({ ...lane, asked: "scoped", areas: "packages" })).toEqual({ scope: "scoped" });
    expect(effectiveScope({ ...lane, asked: "own" })).toEqual({ scope: "own" });
  });
  test("never on main, lane-int/**, a merge group, a push or the all-day dispatch; no base commit already runs everything", () => {
    for (const ref of ["main", "lane-int/moss", "lane-int/x", "gh-readonly-queue/main/pr-1-abc", "cowork/output-integration"]) expect([ref, effectiveScope({ ...lane, ref, asked: "all" }).scope]).toEqual([ref, "all"]);
    for (const event of ["merge_group", "push", "schedule", "pull_request"]) expect([event, effectiveScope({ ...lane, event, asked: "all" }).scope]).toEqual([event, "all"]);
    // (nightly-lane-int.yml dispatches `only=all scope=all` on lane-int/moss)
    expect(effectiveScope({ asked: "all", ref: "lane-int/moss", event: "workflow_dispatch", hasBase: false })).toEqual({ scope: "all" });
    expect(effectiveScope({ ...lane, asked: "scoped", hasBase: false })).toEqual({ scope: "scoped" });
  });
  test("the scope line of an own run says which scope really ran, when it was lowered", () => {
    const out = Bun.spawnSync([process.execPath, join(import.meta.dir, "ci-changes.ts"), "--own", "--refuse-empty", "--base", "HEAD", "--lowered", "asked scoped, ran own: no reason given (why=)", "--why", "a lane's own run"], { cwd: join(import.meta.dir, ".."), stdout: "pipe", stderr: "pipe", env: { ...process.env, GITHUB_OUTPUT: "" } }).stdout.toString();
    expect(out).toMatch(/^scope=asked scoped, ran own: no reason given \(why=\); OWN RUN, NOT A FULL RUN/m);
    const cli = Bun.spawnSync([process.execPath, join(import.meta.dir, "ci-changes.ts"), "--effective-scope", "scoped", "--ref", "lane/x", "--event", "workflow_dispatch", "--has-base", "--why-input", "", "--areas-input", ""], { cwd: join(import.meta.dir, ".."), stdout: "pipe", stderr: "pipe" }).stdout.toString();
    expect(cli).toBe("scope=own\nlowered=asked scoped, ran own: no reason given (why=)\n");
  });
});

// A lane's own run (`--own`, ownAreasFor): what the script prints, and the lane gate's count of it.
describe("own runs", () => {
  const run = (args: string[]) => Bun.spawnSync([process.execPath, join(import.meta.dir, "ci-changes.ts"), ...args], { cwd: join(import.meta.dir, ".."), stdout: "pipe", stderr: "pipe", env: { ...process.env, GITHUB_OUTPUT: "" } });
  const keys = (out: string) => out.split("\n").map((l) => l.split("=")[0]!);

  test("only an own run prints the own outputs; every other kind prints exactly what it did", () => {
    for (const args of [["--all"], ["--tip"], ["--only-acceptance"], ["--refuse-empty", "--base", "HEAD"], ["--all", "--queue"]]) {
      const out = run(args).stdout.toString();
      for (const o of [...OWN_OUTPUTS, ...OWN_MAC_OUTPUTS]) expect([args.join(" "), o, keys(out).includes(o)]).toEqual([args.join(" "), o, false]);
    }
    // A base that counts no file is every job (as a scoped run's), said as an own run that is not a full run, every leg on.
    const out = run(["--own", "--refuse-empty", "--base", "HEAD", "--why", "a lane's own run"]).stdout.toString();
    for (const o of OWN_OUTPUTS) expect(out).toContain(`${o}=${o !== "workspaceslinux" && o !== "corelinux_reads"}`);
    expect(out).toMatch(/^mac_off=$/m);
    expect(out).toContain(`mac_units=${JSON.stringify(ON_GITHUB)}`);
    expect(out).toMatch(/^scope=OWN RUN, NOT A FULL RUN, as big as a scoped run \(fail closed: no diff to go on\)/m);
  });

  test("an area or a unit the lane names that does not exist is refused before anything runs", () => {
    const bad = run(["--own", "--base", "HEAD", "--areas", "nope"]);
    expect(bad.exitCode).toBe(2);
    expect(bad.stderr.toString()).toContain("--areas takes area names");
    const units = Bun.spawnSync([process.execPath, join(import.meta.dir, "ci-changes.ts"), "--own", "--base", "HEAD", "--refuse-empty"], { cwd: join(import.meta.dir, ".."), stdout: "pipe", stderr: "pipe", env: { ...process.env, GITHUB_OUTPUT: "", ACCEPT_UNITS: "cards,nope" } });
    expect(units.exitCode).toBe(2);
    expect(units.stderr.toString()).toContain("--units takes acceptance units");
  });

  test("the lane gate counts the Linux jobs the queue adds in an own run only", () => {
    const ci = Bun.YAML.parse(readFileSync(join(import.meta.dir, "..", ".github", "workflows", "ci.yml"), "utf8")) as { jobs: Record<string, { steps?: Array<{ name?: string; run?: string }> }> };
    const step = ci.jobs["lane-gate"]!.steps!.find((s) => s.name === "Every job passed, or was not needed")!;
    const verdict = (own: string, needs: Record<string, string>) => Bun.spawnSync(["bash", "-c", step.run!], { stdout: "pipe", stderr: "pipe", env: { ...process.env, OWN: own, NEEDS: JSON.stringify(Object.fromEntries(Object.entries(needs).map(([k, v]) => [k, { result: v }]))) } }).exitCode;
    const red = { changes: "success", "core-linux": "success", "cli-linux": "failure" };
    expect(verdict("true", red)).toBe(1);
    expect(verdict("", red)).toBe(0);
    expect(verdict("true", { ...red, "cli-linux": "skipped" })).toBe(0);
    expect(verdict("", { ...red, "core-linux": "failure" })).toBe(1);
  });
});
