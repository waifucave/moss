// Which CI jobs a change needs (ci.yml's `changes` job). Each area lists the paths its jobs read; a change to CI itself,
// the toolchain, the root manifest or a lockfile runs every area but the Swift kits, which a change to CI itself runs. The names-and-layout checks and the gate run always.
// A path no area, no global list and no inert list knows runs EVERY area (fail closed): a new top-level folder, a new app or a
// new native library is mapped here when it is added, never run by accident with less than it needs.
//
//   bun scripts/ci-changes.ts --base <rev>   the files changed between <rev> and HEAD decide (a pull request's base,
//                                            the main a merge-queue group was built on, or a lane's merge-base with its
//                                            integration branch); a revision that cannot be read runs every area
//   bun scripts/ci-changes.ts --all          every area (a merge-queue group, a manual run of everything)
//   bun scripts/ci-changes.ts --tip          a push to an integration branch: the tip checks only (TIP_AREAS, with the names-and-layout job that always runs), no acceptance unit
//   bun scripts/ci-changes.ts --only-acceptance   no area but the acceptance run, every unit of it (a manual `only: acceptance`)
//   --own                                    with --base: a lane's OWN run (ownAreasFor below: the lane's own checks, Linux first, the other
//                                            systems' legs only for files that name them); it also prints the own run's outputs (OWN_OUTPUTS)
//   --areas a,b                              with --own: these areas run too (area names, or `parity`); ACCEPT_UNITS adds acceptance units
//   --refuse-empty                           a diff of no file is every area, not none (a lane's scoped or own run)
//   --queue --event merge_group|pull_request a merge-queue group or a pull request: the new map UNIONED with the frozen old one (ci/queue-map.ts), and
//                                            `expected_jobs`: the jobs the gate waits for that this run starts, so one left out for no reason is never green
//   --left                                   with --queue: this very content has been tested, or the queue tests it (ci/proven.ts, --why says which): no area
//   --why <text>                             what the scope line says about why (the event that chose it)
//
// Prints `<area>=true|false` per area, `acceptance_units=<json list>` (the acceptance units the run starts) and the scope
// (`scope=` one line, `scope_ran=` and `scope_skipped=` the areas that ran and the ones skipped as untouched), and appends
// the same lines to $GITHUB_OUTPUT when it is set. When the lane's diff hits the push paths of a workflow outside ci.yml that a lane
// that runs beside it (scripts/ci/lane-runs.ts COVERED), the scope line ends by naming it.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { planFor, readWorkflow } from "./ci/plan";
import { partsOf, sensitiveParts } from "./ci/short-first";
import { coveredFor } from "./ci/lane-runs";
import { legacyAreasFor } from "./ci/queue-map";
import { acceptanceUnitsFor, ACCEPTANCE_ALL, unitsWithRowsIn } from "./ci/acceptance-scope";
import { ON_GITHUB } from "./ci/acceptance-units";
import { changedJobs, changedLines, type MacOff, macLine, macReach, SELECTION, STANDING_MAC_UNITS, type Texts } from "./ci/mac-jobs";

export type CiArea =
  | "workspaces" | "daemon" | "app" | "packages" | "installers" | "gallery" | "typecheck" | "lockfiles"
  | "extension" | "core" | "cli" | "scripts" | "scriptsmac" | "codegen" | "swift" | "verify" | "tree" | "link" | "linuxrepo" | "adapters"
  | "acceptance" | "cowork" | "windows" | "corelinux" | "fenceguard" | "mount" | "previewdevice";

/** A path pattern: `dir/` is a prefix, a `*` matches within one segment, `**` across segments, else an exact path. A `!` in front
 *  takes the paths it matches back out of the patterns before it in the same list (an area's list only). */
type Pattern = string;

/** Changes to any of these run every area: CI itself, the toolchain, the root manifest and the lockfiles. */
export const CI_GLOBAL: readonly Pattern[] = [
  ".github/workflows/ci.yml", "scripts/ci-changes.ts", ".bun-version", ".bun-sha256", "package.json", "bun.lock", "pnpm-lock.yaml",
  "pnpm-workspace.yaml", "tsconfig.base.json", "bunfig.toml", ".npmrc", ".gitattributes",
  // the scoping itself: what ci-changes.ts imports (the acceptance units' list and the step-to-unit map) and the lane tool that starts and
  // previews a scoped run. A change to how a run is sized is checked by the largest run.
  "scripts/ci/acceptance-units.ts", "scripts/ci/acceptance-scope.ts", "scripts/ci/mac-jobs.ts", "scripts/ci/queue-map.ts", "scripts/ci/test-reads.ts", "scripts/ci/test-reads.test.ts", "scripts/ci/queue-map.test.ts", "scripts/ci/plan.ts", "scripts/ci/lane",
];

/** The Windows fence's own definition: the called workflow and its PowerShell. It is the `windows` area alone: it starts `windows-fence` (a Windows runner) and no macOS job.
 *  (`machine-windows` has no step for these files: its steps run on the workspaces, the daemon and the app. The merge queue's frozen map, scripts/ci/queue-map.ts, still sends it to the old areas.) */
const WINDOWS_CI: readonly Pattern[] = [".github/workflows/windows-fence.yml", "scripts/ci/windows-fence/", "scripts/ci/win-modules.ps1", "scripts/ci/win-default-profile.ps1"];

/** Paths no job reads: documents and the repository's own housekeeping. A change to only these runs no area (the names-and-layout
 *  checks and the gate run always). Everything else must be in an area, or it runs every area. */
// docs/ is inert but for what a test reads: the live gates' page (the app's test asserts it equals its generator's output), the three guides the
// core's tests pin (usage, release, settings) and the Cowork specs and notes its tests read, by exact file. A `!` takes those back out.
export const CI_INERT: readonly Pattern[] = ["docs/", "*.md", "LICENSE", ".gitignore", "!docs/live-gates/",
  "!docs/claude/release.md", "!docs/claude/settings-and-migrations.md", "!docs/claude/usage.md", "!docs/RELEASE-NOTES-cowork-schema.md",
  "!docs/cowork-execution-contracts.md", "!docs/cowork-host-protocol.md", "!docs/cowork-implementation.md", "!docs/cowork-native-worker.md", "!docs/cowork-spec.md"];

/** What the tests READ outside their own folder (scripts/ci/test-reads.ts finds them; scripts/ci/test-reads.test.ts holds this to it): each
 *  list is added to the area whose job runs those tests, so a change to a file a test reads starts the test. */
const READ_BY_CORE_MAC: readonly Pattern[] = [
  // the person's own apps on a Mac: each part's server is started there under the plugin fence (mac-parts-servers.test.ts)
  "plugins/moss/plugins/mac-*/**/*",
  // what the core's macOS tests read (the `*.darwin.test.ts` files and the ones marked with the darwin-only helper; the macOS legs run no other file):
  // the launcher's code identity, the app's file grants, the entitlements; and, on purpose, all of apple/ and the Cowork specs and notes (Cowork is
  // paused: nothing reaches a macOS leg by accident, a Cowork read keeps the leg it had)
  "apple/", "apps/desktop/src/main/ui/file-grants.ts", "packaging/macos/entitlements.mac.plist",
  // and what a macOS-run test IMPORTS from outside the core (scripts/ci/test-reads.ts: importsOf): the Cowork native helper script, the CLI's client
  "scripts/cowork-native-lib.ts", "packages/cli/src/client.ts",
  "docs/RELEASE-NOTES-cowork-schema.md", "docs/cowork-execution-contracts.md", "docs/cowork-host-protocol.md", "docs/cowork-implementation.md", "docs/cowork-native-worker.md", "docs/cowork-spec.md",
];
const READ_BY_CORE_LINUX: readonly Pattern[] = [
  // what only the core's Linux shards read (every core test file that is not darwin-only runs there and nowhere else): a change here starts
  // `core · linux` and no macOS leg. The plugins, the scripts and the examples are walked by the core's own scans (the plugin reach, the
  // daemon-spawn pin over scripts/, the SDK examples); the guides are three exact files (docs/claude/ has 18, tests pin these)
  "plugins/", "scripts/", "examples/", "packages/", "!packages/core/", "!packages/protocol/", "!packages/plugin-sdk/", "!packages/update-feed/", "assets/brand/moss-code/", "services/shared/", "services/forwarder/", "services/cloud/",
  "docs/claude/release.md", "docs/claude/settings-and-migrations.md", "docs/claude/usage.md",
  "apps/desktop/package.json", "apps/desktop/src/main/browser/network.ts", "apps/desktop/src/main/ui/", "VERSION", "VERSIONS.json", ".github/workflows/",
  // the pages and doors whose controls settings-list/chat-reach.test.ts holds against MOSS's own settings tools: a control added on the desktop or
  // a phone starts that test
  "apps/moss/src/main/settings-calls.ts", "apps/moss/src/main/window-settings.ts", "apps/moss/src/main/app-icon.ts", "apps/moss/src/main/engine.ts", "apps/moss/src/shared/view.ts",
  "apps/ios/Packages/MossPhoneKit/Sources/MossPhoneKit/Models/HostSettings.swift",
  "apps/android/shared/src/main/kotlin/com/waifucave/moss/phone/model/HostSettings.kt", "apps/android/shared/src/main/kotlin/com/waifucave/moss/phone/ui/SettingsScreen.kt",
  // the words of the local-network row in MOSS and on Android, which settings-list/app-rows.test.ts holds against each other
  "apps/moss/src/window/locales/", "apps/android/shared/src/main/assets/locales/ja.json",
  // a password the phones' core sealed, which the engine's row opens (approvals/unlock-sealed.test.ts)
  "native/phone-core/tests/fixtures/",
  // the real mount launcher the Linux live-folder rows run (core · linux installs it with this script)
  "native/mount/ci/install-for-tests.sh",
];
const READ_BY_SCRIPTS: readonly Pattern[] = [
  // brand-icons.test.ts reads the theme and the sidebar's, the conversation's and the plugin index's marks; packaging.test.ts checks every bundled plugin's moss.json;
  // the release tests read the bundled plugins; the preview tests read the canvas and the theme
  "plugins/",
  // the services' deploy tests read the services' wrangler configs and env example
  "services/",
];
const READ_BY_SCRIPTSMAC: readonly Pattern[] = [
  // the helper embed test reads the helper's own version, the Cowork bundle tests its pins and sources, the runtimes test the pins file and the core's runtime-sdk
  "VERSIONS.json", "apple/ComputerUse/VERSION", "apple/Cowork/", "apple/Winter/project.yml", "packages/cli/src/", "packages/core/src/", "packages/core/test/cowork/",
];
const READ_BY_WORKSPACES: readonly Pattern[] = [
  // the apps' tests of what a build may hold read the test build's markers
  "scripts/test-build.ts",
  // apps/desktop's file-log test imports the acceptance's evidence list (the one file; the steps' needle scan is a scripts test)
  "scripts/acceptance/evidence-lines.ts",
  // the opensky plugin's tests and its fetch script use the release's build-file reader and the plugins tree's signing plan
  "scripts/release/plugin-staging.ts", "scripts/release/plugin-signing.ts",
  // the word MOSS Screen listens for (apps/desktop/test/left-out.test.ts)
  "native/screen/macos/Sources/ScreenCore/LeftOut.swift",
  // the screen view's test of its Japanese reads the lines the screen helpers say
  "native/screen/windows/src/helper.rs", "native/screen/windows/src/injector.rs", "native/screen/linux/src/wayland/lines.rs",
  // the Creative and Office plugins' tests import the Craft editors' shared host theme
  "vendor/craft/",
  // the site's tests: its version, the release's file names, and the script that names the Android apps' files
  "VERSION", "scripts/release/artifacts.ts", "apps/android/scripts/sign-release.sh",
];
const READ_BY_MACHINE: readonly Pattern[] = ["docs/live-gates/", "native/input/macos/screen.mm"];
/** The terminal chat's row against a real engine (packages/cli/test/chat-engine.test.ts): the acceptance runs' engine, client and made-up provider, and of
 *  MOSS's plugins the two it can't do without; what the others do is the acceptance units' own to see. */
const READ_BY_CLI: readonly Pattern[] = ["scripts/acceptance/daemon.ts", "scripts/acceptance/client.ts", "scripts/acceptance/fake-anthropic.ts", "plugins/moss/moss.json", "plugins/moss/plugins/model-anthropic/"];
const READ_BY_EXTENSION: readonly Pattern[] = ["packages/core/src/computer-use/browser/"];

// The update feed's check is in the daemon's binary (packages/cli's `__verify-feed`) and, after E-M1, the app's updater.
const CORE: readonly Pattern[] = ["packages/core/", "packages/protocol/", "packages/plugin-sdk/", "packages/update-feed/"];

/** What each area's jobs read. */
export const CI_AREAS: Readonly<Record<CiArea, readonly Pattern[]>> = {
  // every workspace package's own tests, on all four machines
  // (the iPhone apps and the phone core are no workspace packages: they have their own workflows, so they take no machine here)
  workspaces: ["packages/", "apps/desktop/", "apps/moss/", "apps/*/package.json", "plugins/", "services/", "native/*/package.json", "examples/", "spikes/", "scripts/workspaces.ts", "scripts/with-private-secret-service.sh", ...READ_BY_WORKSPACES, ...READ_BY_MACHINE],
  daemon: [...CORE, "packages/cli/", "scripts/build-daemon.ts", "scripts/seal-bun-doors.ts", "scripts/verify-sealed-core.ts", "scripts/moss-core.entitlements", "native/screen/", ...READ_BY_MACHINE],
  // the app, and what it loads: MOSS's own plugins and the plugin SDK's UI API (E-M1)
  app: ["apps/desktop/", "apps/moss/", "plugins/moss/", "packages/plugin-sdk/", "packages/app-release/", "packages/protocol/src/card-order.ts", ...READ_BY_MACHINE],
  // the Linux packages: the app, its builder config, packaging/, the scripts that build them, and the daemon and the
  // link sidecar they carry (the job installs the deb and runs its `moss`)
  // (MOSS's packages are built beside MOSS Code's: its builder config, its host layout script and its icons)
  // (and the cross-computer mount launcher, native/mount, which the packages carry and install with its AppArmor entry)
  packages: ["apps/desktop/", "apps/moss/electron-builder.yml", "apps/moss/package.json", "apps/moss/scripts/host-helper.mjs", "apps/moss/build/", "packaging/", "scripts/build-packages.ts", "scripts/build-daemon.ts", "scripts/seal-bun-doors.ts", "scripts/release/", ...CORE, "packages/app-release/", "packages/cli/", "native/link/", "native/mount/", "native/screen/"],
  // the macOS and Windows installers (the unsigned release build: dmg, zip, NSIS), on macOS and Windows machines: only
  // what makes them, so a code change alone doesn't spend a macOS job on them (the app and daemon jobs build those)
  installers: ["apps/desktop/electron-builder.yml", "apps/desktop/package.json", "apps/moss/electron-builder.yml", "apps/moss/package.json", "apps/moss/scripts/host-helper.mjs", "apps/moss/build/", "packaging/", "scripts/release/", "scripts/build-daemon.ts", "scripts/seal-bun-doors.ts",
    "scripts/build-packages.ts", "packages/update-feed/",
    // the Windows installer carries the terminal's helper (moss-conpty.exe, native/conpty), built by the release build
    "native/conpty/", "native/win-launch/",
    // and the sandbox's launcher (srt-win.exe, built from the pinned source and patches, its digest checked against the pin)
    "scripts/build-srt-win.ps1", "vendor/srt-win/", "packages/core/src/fence/windows-launcher.ts",
    // the macOS installer carries the mount helper (moss-mount, native/mount/macos, Go), built by the release build
    "native/mount/macos/",
    // and the macOS installer carries the screen helper's app (MOSS Screen.app, native/screen/macos, swift), built with the daemon
    "native/screen/"],
  // (the galleries are built against the plugin SDK and the protocol the plugins import)
  gallery: ["plugins/", "packages/plugin-sdk/", "packages/protocol/"],
  typecheck: ["packages/", "apps/desktop/", "apps/moss/", "plugins/", "services/", "examples/", "scripts/", "**/tsconfig*.json"],
  lockfiles: ["**/package.json"],
  extension: ["extensions/", ...READ_BY_EXTENSION],
  // the core's sources and what its macOS tests read: `core · linux` and the three macOS legs
  core: [...CORE, ...READ_BY_CORE_MAC],
  // the Linux-only part of the core's reads: `core · linux` alone, no macOS leg (lane A's model plugins, which the core's catalog and
  // generator check reads, and the rest of READ_BY_CORE_LINUX: the account tests' services/shared and sign-in stub, the forwarder's Worker)
  corelinux: ["plugins/moss/plugins/model-*/**/*", ...READ_BY_CORE_LINUX],
  // the Windows fence's own files: the `windows-fence` job, on a Windows runner; nothing on macOS (`machine-windows` has no step for them)
  // (and the sources of the Windows-only core tests that job runs: the plugin host's pipe link and process, the plugin guard's run folder, the ACL read-back, the caller probe, the secrets store, the deletion's wait for a held folder)
  windows: [...WINDOWS_CI, "packages/core/src/plugin-host/", "packages/core/src/registry/plugin-run.ts", "packages/core/src/platform/win-acl.ts", "packages/core/src/platform/caller-probe.ts",
    "packages/core/src/secrets/", "packages/core/src/deletion/", "packages/core/test/platform/win-acl.test.ts"],
  // the fence and the approval checks, and the Windows launcher's own sources: the windows-fence setup and end-to-end jobs as a guard IN the lane gate
  // (`windows-fence-guard`, lane WS11), so a change that weakens the fence or its share refusal never reaches the integration branch green
  // (and the guard's own test file and the list of its parts: weakening the test weakens the guard)
  fenceguard: ["packages/core/src/fence/", "packages/core/src/approvals/", "packages/core/test/fence/win-fenced.e2e.test.ts", "packages/core/test/fence/win-parts.ts", "packages/core/test/fence/fails-closed.ts", ".github/workflows/windows-fence.yml", "scripts/build-srt-win.ps1", "vendor/srt-win/patches/",
    "scripts/ci/windows-fence/build-launcher.ps1", "scripts/ci/windows-fence/pinned-msvc.ps1", "scripts/ci/windows-fence/suite.ps1"],
  cli: [...CORE, "packages/cli/", ...READ_BY_CLI],
  // the repo scripts' tests read the core, the CLI, the app, the release inputs and the workflows; its job also runs the
  // repo-wide source scans (the native channel's anti-wiring test reads every package's src/ and scripts/), so any
  // package's source runs it: a CLI-only change that imports from the core once got past the core's skipped shards
  // Also what sits beside the repo's own tests and has no job of its own: the iPhone apps, the phone core and the native helpers (their own
  // workflows build them), the brand assets, the relay's infrastructure files, the release notes and feed, and the vendored patches: the
  // scripts' tests (the brand icons, the release and packaging checks, the rename scan) read them, so a change to one runs that one Linux job.
  scripts: ["scripts/", "packages/core/", "packages/cli/", "packages/*/src/**/*", "apps/desktop/", "apps/moss/", "apps/ios/", "apps/android/", "apple/", "packaging/", "VERSION", "VERSIONS.json", ".github/",
    "native/sandbox/", "native/input/", "native/link-sidecar/", "native/phone-core/", "native/mount/", "native/win-launch/", "native/screen/", "native/README.md", "assets/", "infra/", "releases/", "vendor/", ...READ_BY_SCRIPTS],
  // the scripts' few macOS-only tests (scripts/**/*.darwin.test.ts, on a macOS runner): the scripts themselves only, so
  // a change under apple/ alone takes no macOS runner for them (a push to main still runs every area)
  // (not the acceptance harness and CI's own scripts: no `*.darwin.test.ts` reads them, and a macOS job per leg is the dear part of a lane's run)
  scriptsmac: ["scripts/", "!scripts/acceptance/", "!scripts/ci/", "native/screen/", ...READ_BY_SCRIPTSMAC],
  codegen: ["packages/protocol/"],
  // PARKED (see PARKED): the browser host's Swift tests (apple/ComputerUse/WinterBrowserHost), on a macOS runner: that folder and nothing
  // else. The old Mac app's kits left this repository.
  swift: ["apple/ComputerUse/WinterBrowserHost/"],
  verify: [...CORE, "packages/cli/", "scripts/verify-", "scripts/stage-runtimes.ts", "scripts/fetch-ant.ts", "scripts/build-winter.ts", "VERSIONS.json"],
  // the tree and the computers on Linux and Windows (macOS runs them in the core suite): their code, their tests and
  // lane B's conformance suites for them
  tree: ["packages/core/src/computers/", "packages/core/src/tree/", "packages/core/test/computers/", "packages/core/test/tree/",
    "packages/core/src/contracts/tests/tree.test.ts", "packages/core/src/contracts/tests/computer-registry.test.ts",
    // an agent backend's bare command on PATH (its .exe or .cmd on Windows)
    "packages/core/src/agents/backend.ts", "packages/core/src/agents/process/launch.ts", "packages/core/src/agents/tests/windows-path.test.ts",
    "packages/core/src/agents/tests/typed-windows.test.ts",
    // the bundled agent plugins' manifests, whose bare commands that check is about
    "plugins/moss/plugins/agent-*/moss.json",
    // the secrets file on Windows (its key in Credential Manager, its ACL), and the store's door
    "packages/core/src/secrets/", "packages/core/test/secrets/", "packages/core/src/auth/secret-store.ts", "packages/core/test/fence/secrets-file-fence.test.ts",
    // the terminal's pseudo-console helper on Windows (moss-conpty): its Rust tests, its build and the terminals over it, on the Windows leg
    "native/conpty/", "native/win-launch/"],
  // the link sidecar (moss-link) built on every OS, and the core's link tests over it: the sidecar, the links, and
  // what they import (the devices and identity the handshake and pairing use, the contracts, the clock, the protocol)
  // The link tests start the handshake service's Worker through its node harness (services/handshake/test/node), so a change to the service starts them.
  link: ["native/link/", "packages/core/src/links/", "packages/core/src/devices/", "packages/core/src/identity/",
    "packages/core/src/contracts/", "packages/core/src/clock/", "packages/protocol/", "services/handshake/"],
  // the Linux repositories' signatures, checked with gpgv and sqv
  linuxrepo: ["scripts/release/linux-repo.ts", "scripts/release/linux-repo-verify.ts"],
  // the real pinned agent adapters, fetched from the public registry and started on Bun (the `agent adapters` job, and a
  // step of the macOS job): the agent plugins that declare one, the agents' code, and the lock generator
  adapters: ["plugins/moss/plugins/agent-*/**/*", "packages/core/src/agents/", "scripts/agent-adapter-lock.ts"],
  // the acceptance run (scripts/acceptance, one macOS job per unit): the engine, the app, the SDK and the bundled plugins it drives, its own
  // harness and the pins of its driver. Which UNITS a change starts is scripts/ci/acceptance-scope.ts (a step file starts its own unit); this
  // area is true when it starts any. iOS and the phone core are not in it: no unit starts them.
  acceptance: [...ACCEPTANCE_ALL, "scripts/acceptance/"],
  // PARKED: the Cowork Swift launcher's tests (a macOS job) and the libkrun patch queue's guards: Cowork's own sources only (the Swift
  // packages and the engine's cowork folder), on a manual run. Cowork is paused (spec §12).
  cowork: ["apple/Cowork/", "packages/core/src/cowork/"],
  // the cross-computer mount helper's own unit tests: `cargo test` for the Linux launcher and `go test` for the macOS helper (the `mount` job); what both read is native/mount/ itself
  mount: ["native/mount/"],
  // PARKED: the device preview plugin against the real tool (the `preview-device` job, a macOS runner that downloads baguette and drives a real simulator, some 20 minutes): the
  // plugin's own folder and the unit's own scripts. It runs when one of them changes, and by hand with `only=preview-device`: the engine code it runs on has tests of its own.
  previewdevice: ["plugins/preview/", "scripts/acceptance/preview-device-step.ts", "scripts/acceptance/simulator-real.ts", "scripts/acceptance/simulator-panel-shot.cjs", "scripts/acceptance/simulator-sample/"],
};

/** Areas that build parts the first release does not ship, on a macOS runner (the old Chrome extension's native host, Cowork's launcher):
 *  they run ONLY when their own sources change (CI_AREAS), never for CI's own definition, the toolchain, a lockfile, an unmapped path
 *  or `--all` (a lane's `--all` and a no-diff run leave them out; `--parked` and `lane start --parked` run them). Nothing is deleted:
 *  the jobs, the workflows and the sources stay, and the gate treats a skipped one as passed. */
export const PARKED: readonly CiArea[] = ["swift", "cowork", "previewdevice"];

/** What a push to an integration branch runs (besides the names and layout checks, which always run): the Linux typecheck, the lockfile check
 *  and the protocol codegen check, a few minutes in all. The full run is the merge queue's and the all-day run's (nightly-lane-int.yml). */
export const TIP_AREAS: readonly CiArea[] = ["typecheck", "lockfiles", "codegen"];

export const CI_AREA_NAMES = Object.keys(CI_AREAS) as CiArea[];

function globToRegex(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*" && glob[i + 1] === "*") {
      re += "(?:.*/)?";
      i += glob[i + 2] === "/" ? 2 : 1;
    } else if (c === "*") re += "[^/]*";
    else re += c.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

/** Whether any pattern of a list takes `path` (a `!pattern` takes it back out). */
export function matchesAny(path: string, patterns: readonly Pattern[]): boolean {
  return patterns.some((g) => !g.startsWith("!") && matches(path, g)) && !patterns.some((g) => g.startsWith("!") && matches(path, g.slice(1)));
}

export function matches(path: string, pattern: Pattern): boolean {
  if (pattern.includes("*")) return globToRegex(pattern).test(path);
  if (pattern.endsWith("/")) return path.startsWith(pattern);
  // `scripts/verify-` style: a file-name prefix within one folder
  if (pattern.endsWith("-")) return path.startsWith(pattern) && !path.slice(pattern.length).includes("/");
  return path === pattern;
}

/** Areas CI_GLOBAL turns on only through these of its files: the installers' release build (a macOS and a Windows machine for a
 *  quarter of an hour) through none, so a change keeps to three macOS jobs, and the parked areas through none either. A push to
 *  main still runs every other area. */
export const NARROW_GLOBAL: Readonly<Partial<Record<CiArea, readonly Pattern[]>>> = { swift: [], installers: [], cowork: [], previewdevice: [] };

/** Whether a path is in any list of this file (an area, CI_GLOBAL, CI_INERT): the ones that are not run every area. */
export function isKnown(path: string): boolean {
  const known = (patterns: readonly Pattern[]): boolean => matchesAny(path, patterns);
  return known(CI_GLOBAL) || known(CI_INERT) || CI_AREA_NAMES.some((a) => known(CI_AREAS[a]));
}

/** The paths of `changed` that run every area: the ones no list knows (fail closed). */
export function unmapped(changed: readonly string[]): string[] {
  return changed.filter((p) => !isKnown(p));
}

/** The areas `changed` takes (every one for no diff or a path no area maps), but for the PARKED ones, which only their own sources
 *  take. `parked` says what decides those: the default is `changed` itself (no diff: none), a list of paths is another diff
 *  (`lane start --all` keeps them to the lane's own changes), "all" runs them (a base that could not be read, `--parked`). */
export function areasFor(changed: readonly string[] | undefined, parked?: readonly string[] | "all"): Record<CiArea, boolean> {
  const decides = parked ?? changed;
  const ownSources = (a: CiArea): boolean => decides === "all" || (decides !== undefined && decides.some((p) => matchesAny(p, CI_AREAS[a])));
  const touched = changed === undefined || unmapped(changed).length > 0 ? undefined : changed;
  const touches = (patterns: readonly Pattern[]): boolean => touched !== undefined && touched.some((p) => matchesAny(p, patterns));
  const all = touches(CI_GLOBAL);
  return Object.fromEntries(CI_AREA_NAMES.map((a) => {
    if (PARKED.includes(a)) return [a, ownSources(a)];
    if (touched === undefined) return [a, true];
    if (a === "acceptance") return [a, acceptanceUnits(touched).length > 0];
    const narrow = NARROW_GLOBAL[a];
    return [a, (narrow === undefined ? all : touches(narrow)) || touches(CI_AREAS[a])];
  })) as Record<CiArea, boolean>;
}

/** What a pull request and the merge queue take: the UNION of the new map and the frozen old one (scripts/ci/queue-map.ts). A lane's own run is
 *  scoped by the new map alone; main's gate never selects less than it did before lanes were scoped. */
export function queueAreasFor(changed: readonly string[] | undefined, parked?: readonly string[] | "all"): Record<CiArea, boolean> {
  const now = areasFor(changed, parked);
  const old = legacyAreasFor(changed) as Partial<Record<CiArea, boolean>>;
  return Object.fromEntries(CI_AREA_NAMES.map((a) => [a, now[a] || old[a] === true])) as Record<CiArea, boolean>;
}

/** The acceptance units (of ON_GITHUB) `changed` starts: every one for no diff, a path no list knows, or CI's own definition, the
 *  toolchain, the root manifest or a lockfile; else what scripts/ci/acceptance-scope.ts selects. */
export function acceptanceUnits(changed: readonly string[] | undefined): string[] {
  if (changed === undefined || unmapped(changed).length > 0 || changed.some((p) => matchesAny(p, CI_GLOBAL))) return [...ON_GITHUB];
  return acceptanceUnitsFor(changed);
}

/** The names of the workflows that run beside a lane's run for this diff (scripts/ci/lane-runs.ts COVERED): the run starts them and its gates read them. No
 *  diff to go on (`undefined`): none named. */
export function besideFor(changed: readonly string[] | undefined, root = resolve(import.meta.dir, "..")): string[] {
  if (changed === undefined || changed.length === 0) return [];
  return coveredFor(changed, { root }).map((file) => (Bun.YAML.parse(readFileSync(join(root, ".github", "workflows", file), "utf8")) as { name?: string }).name ?? file);
}

function changedSince(base: string, head = "HEAD"): string[] | undefined {
  try {
    // No rename detection: a file moved out of one area into another counts in BOTH (the old path is a change too).
    return execFileSync("git", ["diff", "--name-only", "--no-renames", base, head], { encoding: "utf8" }).split("\n").filter(Boolean);
  } catch {
    return undefined; // no such revision here: run everything rather than guess
  }
}

/** The scope of a run, in words a person reads: what ran, what was skipped as untouched, and why the run is as big as it is. */
export function scopeOf(input: { changed: readonly string[] | undefined; areas: Record<CiArea, boolean>; units: readonly string[]; why: string; base?: string; onlyAcceptance?: boolean }): { scope: string; ran: string[]; skipped: string[] } {
  const ran = CI_AREA_NAMES.filter((a) => input.areas[a]);
  const skipped = CI_AREA_NAMES.filter((a) => !input.areas[a]);
  const units = `${input.units.length} of ${ON_GITHUB.length} acceptance units`;
  if (input.onlyAcceptance === true) return { scope: `ACCEPTANCE ONLY: ${units}; no other area (${input.why})`, ran, skipped };
  const full = skipped.every((a) => PARKED.includes(a)) && input.units.length === ON_GITHUB.length;
  const parkedOff = skipped.filter((a) => PARKED.includes(a));
  // A run of everything still leaves the parked areas to their own sources; it says so, so "FULL" is never read as "all of them".
  const note = parkedOff.length > 0 ? `; parked, not run (none of their own sources changed): ${parkedOff.join(" ")}; lane start --parked runs them` : "";
  if (input.changed === undefined) return { scope: `FULL RUN: every area, ${units} (${input.why}${note})`, ran, skipped };
  const stray = unmapped(input.changed);
  const files = `${input.changed.length} file(s) changed${input.base !== undefined ? ` since ${input.base}` : ""}`;
  if (stray.length > 0) return { scope: `FULL RUN: every area, ${units}: ${stray.length} changed path(s) no area maps, e.g. ${stray.slice(0, 3).join(", ")} (fail closed; ${files}${note})`, ran, skipped };
  if (full) return { scope: `FULL RUN: every area, ${units}, as the ${files} touched them all (${input.why}${note})`, ran, skipped };
  // Two areas are narrower than their names: said in the line, so a reader never takes `corelinux` for the core's whole suite or `windows` for the Windows legs.
  const narrow = [
    input.areas.corelinux && !input.areas.core ? "corelinux: core · linux only, no macOS leg" : "",
    input.areas.windows ? "windows: windows-fence only" : "",
  ].filter((n) => n !== "");
  return { scope: `SCOPED RUN: ${ran.length} of ${CI_AREA_NAMES.length} areas ran, ${skipped.length} skipped as untouched; ${units} (${files}; ${input.why}${narrow.length > 0 ? `; ${narrow.join("; ")}` : ""})`, ran, skipped };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// A lane's OWN run (`--own`, `scripts/ci/lane start`'s default): the lane's own checks, the ones a lane is handed over on. The full run
// in main's merge queue guards main. An own run takes:
//   1. always: names and layout (its own job), the typecheck, the lockfiles and the protocol codegen (TIP_AREAS);
//   2. the unit tests of what the diff touches, on Linux; their macOS and Windows legs only when a changed file NAMES that system
//      (namesSystems: the per-OS lists, a file-name marker, a platform guard in the file's text, a test a macOS- or Windows-only step lists by name);
//   3. a diff of test files only: each file's own job (testHomes: the jobs that run it, read from the workflows' own steps), nothing that
//      builds or packages;
//   4. builds, packages, installers, the sealed core, the Windows fence, parity and acceptance units only for their own sources (OWN_SOURCES,
//      OWN_UNITS), or when the lane names them (`--areas`, `--units`);
//   5. a path no list knows, CI's own definition, the toolchain or a lockfile: every area a scoped run takes (fail closed); no diff: every job;
//   6. on Macs, less than that (scripts/ci/mac-jobs.ts): a unit's Mac twin only for its own files, a named unit or the standing few, and for CI's own
//      definition or a lockfile only the Mac jobs the change can be shown to touch. What stays out is said in the run's scope line.
// What an own run adds to the `changes` job's outputs (OWN_OUTPUTS) is printed by an own run ONLY: every other run prints none of them, and
// each job that reads one reads it so that an empty value changes nothing (`!= 'false'`, or `== 'true'` to turn a job ON).
// ---------------------------------------------------------------------------------------------------------------------------------

/** The outputs only an own run prints:
 *   own              'true': the lane gate also counts the Linux jobs a scoped run's lane gate leaves to the queue (cli-linux, mount, the Linux and packaged acceptance)
 *   workspaceslinux  'true': `workspaces-pr` (the workspaces' tests on linux-x64) runs on this manual run too
 *   macos_legs       'false': the `macos` job stays out (no changed file names macOS)
 *   windows_legs     'false': the Windows twins of Linux jobs stay out (machine-windows, link-windows, tree-windows, cli-windows)
 *   windows_suite    run the installed launcher and standard-user suites as well as the Windows unit tests
 *   windows_fence    'false': the Windows fence workflow stays out (none of its own sources, no core or CLI file that names Windows)
 *   windows_users    'false': the two standard-user suites of that workflow stay out (`leavesSuites`; the end-to-end job is the guard's then, or out too)
 *   windows_arm      'false': its arm64 job stays out (no Windows source in the diff)
 *   parity_rows      'false': the parity workflow stays out (none of its own sources)
 *   corelinux_reads  'true': `core · linux` runs as ONE job of the core test files that read, import or sit beside the change (scripts/ci/plan.ts
 *                    `--core-reads`), not the three shards: the core's own sources are not in the diff, and the core's scans of the plugins, the
 *                    scripts, the examples and the guides are why the area is on at all; the full run and the queue run the three shards */
export const OWN_OUTPUTS = ["own", "windows_suite", "workspaceslinux", "macos_legs", "windows_legs", "windows_fence", "windows_users", "windows_arm", "parity_rows", "corelinux_reads"] as const;
export type OwnOutput = (typeof OWN_OUTPUTS)[number];
/** And two lists only an own run prints (scripts/ci/mac-jobs.ts):
 *   mac_off    the Mac jobs left out while their Linux legs run, space separated (a job reads it with `contains`, so an empty one leaves nothing out)
 *   mac_units  a JSON list: the acceptance units that run on a Mac (`acceptance`, `acceptance-packaged`); the others read `acceptance_units` as before */
export const OWN_MAC_OUTPUTS = ["mac_off", "mac_units"] as const;
/** Reporting and scheduling only. Never change which areas, platforms or units the lane needs. */
export const AT_ONCE_OUTPUTS = ["at_once", "parts", "long_too", "expected_jobs"] as const;

/** What builds, packages or seals, and the workflows an own run takes only for their OWN sources (rule 4). An own run keeps an area of
 *  this list only when the scoped map takes it AND a changed path is in its list here. */
export const OWN_SOURCES: Readonly<Partial<Record<CiArea | "parity" | "windows_suite", readonly Pattern[]>>> = {
  // The installed launcher, Bash and PowerShell, startup tasks and interactive refusal. Other Windows consumers need the unit jobs only.
  windows_suite: [...CI_AREAS.fenceguard, ...WINDOWS_CI, "vendor/srt-win/", "packages/core/test/fence/", "packages/cli/src/sandbox/", "packages/core/src/platform/win-", "native/win-launch/"],
  // The guard checks setup, command refusals and removal for each fence or approval change.
  fenceguard: CI_AREAS.fenceguard,
  // The sidecar exercises pairing, the transport and its wire protocol. Unrelated schemas and contract fakes stay in the unit suites.
  link: ["native/link/", "services/handshake/", "packages/core/src/links/", "packages/core/src/devices/", "packages/core/src/identity/", "packages/core/src/clock/",
    "packages/core/src/contracts/link-transport.ts", "packages/core/src/contracts/device-registry.ts", "packages/core/src/contracts/clock.ts",
    ...["devices", "pair-words-card", "rendezvous", "reach", "roles", "rpc", "events", "methods", "moss", "jsonrpc", "ndjson", "conn-writer", "common", "index"].map((name) => "packages/protocol/src/" + name + ".ts")],
  // Installer layouts and their native helpers on macOS and Windows.
  installers: CI_AREAS.installers,
  // The daemon's build and seal (the machines' daemon steps and the sealed core): the build scripts, the compiled entry points, the seal
  daemon: ["scripts/build-daemon.ts", "scripts/seal-bun-doors.ts", "scripts/verify-sealed-core.ts", "scripts/moss-core.entitlements", "scripts/ci/unhandled-rejection-compiled.ts",
    "packages/cli/package.json", "packages/cli/src/main.ts", "packages/cli/src/*-worker.ts", "packages/cli/src/*-worker.source.ts", "native/screen/"],
  // the app's build (the machines' app steps): the builder configs, the app manifests and their build folders and scripts
  app: ["apps/desktop/electron-builder.yml", "apps/desktop/package.json", "apps/desktop/build/", "apps/desktop/scripts/", "apps/desktop/electron.vite.config.ts", "apps/desktop/vite.config.ts",
    "apps/moss/electron-builder.yml", "apps/moss/package.json", "apps/moss/build/", "apps/moss/scripts/", "apps/moss/electron.vite.config.ts", "apps/moss/vite.config.ts"],
  // the Linux packages: packaging/, the build scripts, the builder configs and the release scripts that stage them
  packages: ["packaging/", "scripts/build-packages.ts", "scripts/build-daemon.ts", "scripts/seal-bun-doors.ts", "scripts/release/", "apps/desktop/electron-builder.yml",
    "apps/moss/electron-builder.yml", "apps/moss/package.json", "apps/moss/scripts/host-helper.mjs", "apps/moss/build/"],
  // the compiled gates (the macOS job's verify steps): their scripts and the runtimes' pins
  verify: ["scripts/verify-", "scripts/stage-runtimes.ts", "scripts/fetch-ant.ts", "scripts/build-winter.ts", "VERSIONS.json"],
  // the parity workflow and what it runs: its workflow, its scripts and the core's parity rows
  parity: [".github/workflows/parity.yml", "scripts/ci/parity/", "packages/core/test/parity/"],
};
// (the installers' list, CI_AREAS.installers, is already only what makes them; the Windows fence's own sources are the `windows` area and the
// fence guard's are `fenceguard`; the mount's are `mount`; the parked areas take only their own sources in every run)

/** The sources the `moss` unit presses on: the shell plugin's code and the base theme (not their tests, nor the shell's gallery). */
const MOSS_UNIT_PATHS: readonly Pattern[] = ["plugins/moss/plugins/shell/", "plugins/moss/plugins/base-theme/", "!plugins/moss/plugins/shell/test/", "!plugins/moss/plugins/shell/gallery/", "!plugins/moss/plugins/base-theme/test/"];

/** What the `browser` unit's row about apps presses on (app-access-step.ts): the OpenSky plugins, with the version they pin, and the engine's cards about apps
 *  and the person's browser. A new pin and new cards came in together, their own run left this unit out, and row 74 went red on the integration branch. */
const APP_CARD_PATHS: readonly Pattern[] = [
  "plugins/moss/plugins/opensky/", "plugins/moss/plugins/opensky-browser/", "!plugins/moss/plugins/opensky/test/", "!plugins/moss/plugins/opensky-browser/test/",
  "packages/core/src/approvals/app-access.ts", "packages/core/src/approvals/app-access-link.ts", "packages/core/src/approvals/browser-choice.ts", "packages/protocol/src/access-card.ts",
];

/** The acceptance units an own run starts for a source that is not a step file (rule 4's "the unit's own sources"), beside what
 *  acceptance-scope.ts maps (a step file starts its unit; the harness every unit): MOSS Code's window (the shell plugin's own code, not
 *  its tests or gallery) is what the window units press on, and the cards unit approves in a frame of it. Lane g5-bar-buttons'
 *  run 49599991397 went red in `acceptance · window-3` over its own bar change; g5-panel-resize's 49610463987 in `acceptance-linux · cards`. */
export const OWN_UNITS: ReadonlyArray<{ paths: readonly Pattern[]; units: readonly string[] }> = [
  // (and the bundled plugins' manifests and panel pictures: the bar's buttons come from them, and that run's diff changed both)
  { paths: ["plugins/moss/plugins/shell/", "plugins/*/moss.json", "plugins/*/plugins/*/moss.json", "plugins/**/assets/panel.svg", "!plugins/moss/plugins/shell/test/", "!plugins/moss/plugins/shell/gallery/"],
    units: ["window-1", "window-2", "window-3", "cards"] },
  // The `moss` unit presses on the shell's bar and the base theme's colours (its glass-bar row reads the bar; lane g5-top-layers changed the shell's bar,
  // its own run left this unit out, and row 121 went red on the integration branch). The unit runs wherever the acceptance matrix does (macOS and Linux).
  { paths: MOSS_UNIT_PATHS, units: ["moss"] },
  { paths: APP_CARD_PATHS, units: ["browser"] },
  // Its row about Stop (stop-click-step.ts): what ends a computer use call when the bots are paused.
  { paths: ["packages/core/src/runtime-sdk/turn-loop/held-acts.ts"], units: ["browser"] },
];

// What an own run leaves to the merge queue and the all-day run although the diff asks for it (the owner of the runs' word, 2026-12-25). From the jobs of about 1,000
// own runs of 20 to 24 December: none of these found a fault of a lane's own that nothing else in its run found. Each is said in the scope line (`OwnScope.left`),
// and the lane brings it back with `--areas windows` or `--units <unit>`. One that goes red in the all-day run for a lane's own fault comes back here.
//   1. A change to the approval checks alone: the two standard-user suites on Windows. The fence's guard (Bash and PowerShell end to end) stays.
//   2. A change to CI's own files or a lockfile, and to no source of the Windows sandbox: those suites, and the guard. Kept when what RUNS the suites changed
//      (`suitesReached`): the workflow and its scripts, their jobs in ci.yml, a new agent SDK, a new Bun, or anything it cannot judge.
//   3. A change to files every acceptance unit shares: the QUIET_UNITS on Linux, unless their own files changed or a changed line names macOS.
//   4. No Windows source: the Windows fence's arm64 job (its x64 twin runs).

/** The units whose reds always came with five others or more in the same run. */
export const QUIET_UNITS: readonly string[] = ["media", "creative", "acp", "surface-copy-host"];

/** What makes the installed Windows suites run: their workflow, and every script of this repo it calls. */
export const RUNS_WINDOWS_SUITES: readonly Pattern[] = [...WINDOWS_CI, "scripts/build-srt-win.ps1", "scripts/build-daemon.ts", "scripts/ci/bun-install-retry.sh"];

/** The sources the two standard-user suites are for: OWN_SOURCES.windows_suite without the approval checks (rule 1). */
const WINDOWS_USERS_SOURCES: readonly Pattern[] = [...OWN_SOURCES.windows_suite!, "!packages/core/src/approvals/"];

/** The agent runtime in a text of bun.lock, by its first package (they are all released as one version); undefined when it cannot be read. */
function agentSdkIn(lock: string | undefined): string | undefined {
  if (lock === undefined) return undefined;
  const lines = lock.split("\n").filter((l) => /^\s*"(?:[^"]*\/)?@waifucave\/clover-agent-sdk": \[/.test(l)).map((l) => l.trim());
  return lines.length === 0 ? undefined : lines.sort().join("\n");
}

/** Which of the changed files that start every area (CI_GLOBAL) reaches the Windows suites, in words; undefined when none does (rule 2). */
export function suitesReached(global: readonly string[], texts: Texts | undefined): string | undefined {
  for (const f of global) {
    if (SELECTION.includes(f) || f === "pnpm-lock.yaml") continue;
    const before = texts?.base(f), after = texts?.head(f);
    if (f === "bun.lock") {
      const a = agentSdkIn(before), b = agentSdkIn(after);
      if (a === undefined || b === undefined || a !== b) return "a new agent SDK";
    } else if (f === ".github/workflows/ci.yml") {
      const jobs = before === undefined || after === undefined ? undefined : changedJobs(before, after);
      if (jobs === undefined) return "what every job of ci.yml shares";
      if (jobs.has("windows-fence") || jobs.has("windows-fence-guard")) return "the suites' own jobs in ci.yml";
    } else return f;
  }
  return undefined;
}

/** The acceptance units a lane's own scope also starts on WINDOWS (`acceptance-windows`, which a run starts only when asked: `scripts/ci/lane start` asks for
 *  these after the own run, `--only acceptance-windows --units <these>`): row 121 went red on `acceptance-windows · moss` as well. Apps are found and
 *  opened by each system's own driver, so the `browser` unit too. */
export const OWN_WINDOWS_UNITS: ReadonlyArray<{ paths: readonly Pattern[]; units: readonly string[] }> = [{ paths: MOSS_UNIT_PATHS, units: ["moss"] }, { paths: APP_CARD_PATHS, units: ["browser"] }];

/** The units of OWN_WINDOWS_UNITS a diff needs on Windows (test files never count), in ON_GITHUB's order. */
export function windowsUnitsFor(changed: readonly string[] | undefined): string[] {
  const units = new Set<string>();
  for (const m of OWN_WINDOWS_UNITS) if ((changed ?? []).some((p) => !TEST_FILE.test(p) && matchesAny(p, m.paths))) for (const u of m.units) units.add(u);
  return ON_GITHUB.filter((u) => units.has(u));
}

/** What only the acceptance run reads of the scripts: its harness and step files, and its driver and pins (ACCEPTANCE_ALL's scripts). */
const ACCEPTANCE_OWN: readonly Pattern[] = ["scripts/acceptance/", "scripts/ci/acceptance-unit.ts", "scripts/heavy", "scripts/pinned-bun", "scripts/with-private-secret-service.sh"];

/** Paths that name macOS (rule 2a) and Windows, by list. */
const MAC_LISTED: readonly Pattern[] = [...READ_BY_CORE_MAC, "native/*/macos/", "**/*.darwin.test.ts", "packages/core/test/helpers/darwin-only.ts", "**/*.swift", "**/*.mm", "**/*.plist", "**/*.entitlements"];
const WIN_LISTED: readonly Pattern[] = [...WINDOWS_CI, ...CI_AREAS.windows, "native/*/windows/", "native/conpty/", "native/win-launch/", "vendor/srt-win/", "**/*.ps1", "**/*.cmd", "**/*.bat"];
/** A file-name or folder marker (rule 2b): `.darwin.`, `-mac`, `macos/`; `.win32.`, `-win`, `windows-`, … (never "window" or "machine"). */
const MAC_MARK = /(?:^|[/._-])(?:darwin|macos|mac)(?:[/._-]|$)/i;
const WIN_MARK = /(?:^|[/._-])(?:win32|windows|win)(?:[/._-]|$)/i;
/** A platform guard in a file's text (rule 2c): the platform's literal and the repo's own names for the check, the core's darwin-only test
 *  helper (packages/core/test/helpers/darwin-only.ts: onDarwin, darwinTest, darwinDescribe) among them. Leaning to more: the bare literal counts. */
const MAC_TEXT = /["'`]darwin["'`]|\b(?:onDarwin|isDarwin|isMac|onMac|IS_MAC|IS_DARWIN|darwinTest|darwinDescribe)\b|helpers\/darwin-only/;
const WIN_TEXT = /["'`]win32["'`]|\b(?:isWin|isWindows|onWindows|IS_WIN|IS_WINDOWS)\b/;

/** A test file whose own name says the one system it runs on, never Windows: `*.linux.test.ts`, `*.darwin.test.ts` (there is none for Windows). No Windows job runs
 *  one, so in an own run a change to it calls for none, whatever folder it stands in (`scripts/ci/own-left.test.ts` checks that no Windows step takes such a file). */
export const OTHER_SYSTEMS_TEST = /\.(?:linux|darwin)\.test\.tsx?$/;

/** The workspaces' own files: what `scripts/workspaces.ts run test` runs on the machines (the core and the CLI have jobs of their own). */
const WORKSPACE_FILES: readonly Pattern[] = [...CI_AREAS.workspaces, "!packages/core/", "!packages/cli/"];

/** A test file by name (the core's, the scripts' and the workspaces' runners take these). A `.proof.ts` runs in a named step and counts as code. */
export const TEST_FILE = /(?:\.test|_test|\.spec|_spec)\.(?:js|jsx|ts|tsx|mjs|cjs|mts|cts)$/;

/** Reads a changed file's text; `undefined` when it cannot (deleted and not in the base either): then it names both systems. */
export type ReadFile = (path: string) => string | undefined;

/** A `bun test` a workflow step runs: the job (the ci.yml job that starts it), the systems it runs on, and the paths it names
 *  (repo paths: an exact file, a folder ending in `/`, or a glob). */
export interface StepTests { job: string; env: string[]; cond: string; os: Array<"linux" | "macos" | "windows">; exact: string[]; prefixes: string[] }

type WfStep = { run?: string; if?: string; "working-directory"?: string };
type WfJob = { "runs-on"?: string; uses?: string; if?: string; defaults?: { run?: { "working-directory"?: string } }; strategy?: { matrix?: Record<string, unknown> }; steps?: WfStep[] };

function osOf(runner: string): "linux" | "macos" | "windows" | undefined {
  return runner.startsWith("ubuntu") ? "linux" : runner.startsWith("macos") ? "macos" : runner.startsWith("windows") ? "windows" : undefined;
}

function jobOses(job: WfJob): Array<"linux" | "macos" | "windows"> {
  const runners: string[] = [];
  const runsOn = job["runs-on"] ?? "";
  if (!runsOn.includes("${{")) runners.push(runsOn);
  const m = job.strategy?.matrix ?? {};
  // (an include written as one expression over JSON lists, an own run's shorter one among them: every leg of each)
  const include = typeof m.include === "string" ? [...m.include.matchAll(/'(\[[^']*\])'/g)].flatMap((x) => JSON.parse(x[1]!) as Array<Record<string, unknown>>) : m.include;
  for (const l of (Array.isArray(include) ? include : []) as Array<Record<string, unknown>>) if (typeof l.runner === "string") runners.push(l.runner);
  if (Array.isArray(m.runner)) runners.push(...(m.runner as string[]));
  return [...new Set(runners.map(osOf).filter((o): o is "linux" | "macos" | "windows" => o !== undefined))];
}

/** The paths after each `bun test` of a step's script (flags and their values left out). */
function bunTestArgs(run: string): string[] {
  const out: string[] = [];
  for (const m of run.matchAll(/bun(?:\.exe)? test\b([^\n;&|"]*(?:"[^"\n]*"[^\n;&|"]*)*)/g)) {
    const tokens = m[1]!.match(/"[^"]*"|\S+/g) ?? [];
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i]!;
      if (t === "-t" || t === "--timeout" || t === "--test-name-pattern") { i++; continue; }
      if (t.startsWith("-") || t.startsWith('"') || t.includes("${{") || t.includes("$")) continue;
      out.push(t.replace(/^\.\//, ""));
    }
  }
  return out;
}

/** Every `bun test` the workflows' steps run, with the ci.yml job behind it: ci.yml's own jobs, and the called workflows' jobs under the
 *  ci.yml job that calls them (windows-fence.yml's under `windows-fence`, its setup and end-to-end jobs under `windows-fence-guard` too; parity.yml's
 *  under `parity`). Read from the workflows each time, so a step that starts running a file moves its home with it. */
export function workflowTests(root: string = resolve(import.meta.dir, "..")): StepTests[] {
  const read = (file: string) => (Bun.YAML.parse(readFileSync(join(root, ".github", "workflows", file), "utf8")) as { jobs: Record<string, WfJob> }).jobs;
  const out: StepTests[] = [];
  const add = (ci: string, job: WfJob) => {
    const oses = jobOses(job);
    for (const step of job.steps ?? []) {
      if (step.run === undefined || !step.run.includes("bun")) continue;
      const args = bunTestArgs(step.run);
      if (args.length === 0) continue;
      const wd = (step["working-directory"] ?? job.defaults?.run?.["working-directory"] ?? "").replace(/^\.\//, "").replace(/\/?$/, "/").replace(/^\/$/, "");
      const cond = step.if ?? "";
      const os = oses.filter((o) => {
        const name = o === "linux" ? "Linux" : o === "macos" ? "macOS" : "Windows";
        if (new RegExp(`runner\\.os == '${name}'`).test(cond)) return true;
        if (/runner\.os == '/.test(cond)) return false;
        return !new RegExp(`runner\\.os != '${name}'`).test(cond);
      });
      const env = [...cond.matchAll(/env\.([A-Z_]+) == 'true'/g)].map((x) => x[1]!);
      const exact: string[] = [];
      const prefixes: string[] = [];
      for (const a of args) {
        const p = wd + a;
        if (/\.(?:[cm]?[jt]sx?)$/.test(p) && !p.includes("*")) exact.push(p);
        else prefixes.push(p.includes("*") ? p : p.replace(/\/?$/, "/"));
      }
      out.push({ job: ci, env, cond, os, exact, prefixes });
    }
  };
  const ci = read("ci.yml");
  for (const [id, job] of Object.entries(ci)) {
    // The apps' half on a Mac runs `machine`'s own steps (a YAML alias), which are counted there for every system: read again here, a test the three
    // systems run would look like a Mac's alone.
    if (id === "machine-app-mac") continue;
    if (job.uses !== undefined) {
      const called = read(job.uses.replace(/^\.\/\.github\/workflows\//, ""));
      for (const [cid, cjob] of Object.entries(called)) if (id !== "windows-fence-guard" || cid === "e2e" || cid === "setup") add(id, cjob);
    } else add(id, job);
  }
  return out;
}

const covers = (s: StepTests, path: string): "exact" | "folder" | undefined =>
  s.exact.includes(path) ? "exact" : s.prefixes.some((p) => (p.includes("*") ? matches(path, p) : path.startsWith(p))) ? "folder" : undefined;

/** Whether a changed file names macOS or Windows (rule 2): by list, by its name, by a guard in its text, or (a test) by being named
 *  file by file in a step that runs only on that system. A file whose text cannot be read names both (leaning to more). A test named for one system
 *  (`OTHER_SYSTEMS_TEST`) names no other, whatever its text says. */
export function namesSystems(path: string, read: ReadFile, steps: readonly StepTests[] = []): { mac: boolean; windows: boolean } {
  const text = /\.(?:[cm]?[jt]sx?|json|ya?ml|sh|ps1|rs|go|swift|mm?)$/.test(path) ? read(path) : "";
  const listedMac = steps.some((s) => s.os.length > 0 && s.os.every((o) => o === "macos") && covers(s, path) === "exact");
  const listedWin = steps.some((s) => s.os.length > 0 && s.os.every((o) => o === "windows") && covers(s, path) === "exact");
  return {
    mac: !path.endsWith(".linux.test.ts") && (text === undefined || matchesAny(path, MAC_LISTED) || MAC_MARK.test(path) || MAC_TEXT.test(text) || listedMac),
    windows: !OTHER_SYSTEMS_TEST.test(path) && (text === undefined || matchesAny(path, WIN_LISTED) || WIN_MARK.test(path) || WIN_TEXT.test(text) || listedWin),
  };
}

/** The setters an own run turns on for a test file's own job (rule 3): area names, OWN_OUTPUTS, or both. */
type Setter = Array<CiArea | OwnOutput>;

/** The ci.yml jobs a test can call home, and what turns each on in an own run (the jobs that build or package are no test's home). The macOS
 *  job's steps go by the env they test (CORE, CLI, …). */
const HOME_JOBS: Readonly<Record<string, Setter>> = {
  link: ["link"], "link-windows": ["link", "windows_legs"], tree: ["tree"], "tree-windows": ["tree", "windows_legs"],
  "core-linux-old-bwrap": ["corelinux"], "cli-linux": ["cli"], "cli-windows": ["cli", "windows_legs"], "agent-adapters": ["adapters"],
  "windows-fence": ["windows", "windows_fence"], "windows-fence-guard": ["fenceguard"], parity: ["parity_rows"], names: [], "test-extension": ["extension"],
};
const MACOS_ENV: Readonly<Record<string, CiArea>> = { CORE: "core", CLI: "cli", SCRIPTS: "scriptsmac", VERIFY: "verify", LINK: "link", ADAPTERS: "adapters" };

/** Where a test file runs (rule 3), as the setters that start those jobs in an own run; `undefined` when no job is known to run it (the
 *  whole diff is then taken as code). A Linux home always counts; a macOS or Windows one only when the file names that system. */
export function testHomes(path: string, named: { mac: boolean; windows: boolean }, steps: readonly StepTests[], read: ReadFile): Setter | undefined {
  const homes: Setter = [];
  const ran = (s: StepTests) => s.os.includes("linux") || (named.mac && s.os.includes("macos")) || (named.windows && s.os.includes("windows"));
  for (const s of steps) {
    if (covers(s, path) === undefined) continue;
    if (s.job === "macos") {
      if (!named.mac) continue;
      homes.push("macos_legs", ...s.env.flatMap((e) => (MACOS_ENV[e] === undefined ? [] : [MACOS_ENV[e]!])));
      continue;
    }
    if (s.job === "machine" || s.job === "machine-windows") {
      // The machines build: a test is at home there only when no other job can run it, the app's UI tests over the built app
      // and the daemon's headless browser test over its pinned install (the CLI's Windows rows there run in cli-windows too).
      if (!ran(s)) continue;
      const app = /\bAPP\b|app-build|moss-build/.test(s.cond);
      if (!app && !path.startsWith("packages/core/test/browser/headless")) continue;
      homes.push(app ? "app" : "daemon", ...(s.job === "machine-windows" ? ["windows_legs" as const] : []));
      continue;
    }
    const set = HOME_JOBS[s.job];
    if (set === undefined || !ran(s)) continue; // a build's or a package's step, or a leg of a system the file does not name
    homes.push(...set);
  }
  // The runners that pick their files themselves (scripts/platform-tests.ts, scripts/workspaces.ts, scripts/ci/link-tests.ts).
  if (path.startsWith("packages/core/src/links/")) homes.push("link", ...(named.windows ? ["windows_legs" as const] : []), ...(named.mac ? ["macos_legs" as const] : []));
  if (path.startsWith("packages/core/")) {
    const darwin = path.endsWith(".darwin.test.ts") || /helpers\/darwin-only/.test(read(path) ?? "helpers/darwin-only");
    if (path.startsWith("packages/core/test/parity/")) homes.push("parity_rows");
    else if (!path.endsWith(".darwin.test.ts")) homes.push("corelinux");
    if (darwin) homes.push("core", "macos_legs");
  } else if (path.startsWith("packages/cli/")) {
    homes.push("cli");
    if (named.mac) homes.push("macos_legs");
  } else if (path.startsWith("scripts/")) {
    homes.push(path.endsWith(".darwin.test.ts") ? "scriptsmac" : "scripts");
    if (path.endsWith(".darwin.test.ts")) homes.push("macos_legs");
  } else if (path.startsWith("extensions/")) {
    homes.push("extension");
  } else if (matchesAny(path, WORKSPACE_FILES)) {
    homes.push("workspaceslinux");
    // the machines run the workspaces' tests on macOS and Windows (no build: only their workspaces step runs)
    if (named.mac || named.windows) homes.push("workspaces");
    if (named.windows) homes.push("windows_legs");
  }
  return homes.length === 0 ? undefined : homes;
}

/** Whether a changed file is one of the app's window tests (a `bun test` step over the built app names it) or a helper such a test starts or imports (its text names
 *  the helper's file). Lane ctl-machine-job-hang's own run 51319176294 was green with every app step skipped: a fixture beside its tests made the diff "code". */
export function touchesAppTests(path: string, steps: readonly StepTests[], read: ReadFile): boolean {
  const root = /^apps\/[^/]+\/test\//.exec(path)?.[0];
  if (root === undefined) return false;
  const tests = steps.filter((s) => s.os.includes("linux") && /\bAPP\b|app-build|moss-build/.test(s.cond)).flatMap((s) => s.exact);
  if (tests.includes(path)) return true;
  if (TEST_FILE.test(path)) return false;
  const file = path.split("/").at(-1)!;
  const bare = path.slice(root.length).replace(/\.[cm]?[jt]sx?$/, "");
  return tests.some((t) => t.startsWith(root) && (read(t)?.includes(`"${file}"`) === true || read(t)?.includes(`"./${bare}"`) === true));
}

export interface OwnScope {
  areas: Record<CiArea, boolean>;
  outputs: Record<OwnOutput, boolean>;
  units: string[];
  /** What takes a Mac: the Mac jobs left out, and the acceptance units that run on one (a part of `units`). */
  mac: { off: MacOff[]; units: string[] };
  /** What the diff asks for and this run leaves to the merge queue and the all-day run, each with its reason (rules 1 to 4 above `QUIET_UNITS`). */
  left: string[];
  /** full: the scoped set (fail closed); tests: a diff of test files only; code: anything else. */
  mode: "full" | "tests" | "code";
  /** The first changed file that named macOS and Windows (for the scope line), if any. */
  macBy?: string;
  windowsBy?: string;
  /** Why the run fell back to the scoped set (mode full). */
  fullWhy?: string;
}

const ARM_LEFT = "the Windows fence's arm64 job (no Windows source changed; its x64 twin ran)";

/** A file of Windows' own: by the lists, or by a marker in its name. (A core file whose TEXT names Windows starts the unit tests on x64 alone.) */
const isWindowsSource = (p: string): boolean => !OTHER_SYSTEMS_TEST.test(p) && (matchesAny(p, WIN_LISTED) || matchesAny(p, WINDOWS_USERS_SOURCES) || WIN_MARK.test(p));

/** Whether a changed line of `f` names macOS; a file whose texts can't be compared counts as one. */
function namesMacIn(f: string, texts: Texts | undefined): boolean {
  const before = texts?.base(f), after = texts?.head(f);
  return before === undefined && after === undefined || changedLines(before ?? "", after ?? "").some((l) => MAC_TEXT.test(l));
}

/** The areas and outputs of a lane's own run. `read` reads a changed file's text (HEAD's, else the base's); `force` the areas the lane
 *  names (`--areas`, also `parity`), `units` the acceptance units it names (`--units`); `parked` as areasFor's. */
export function ownAreasFor(changed: readonly string[] | undefined, opts: { read: ReadFile; force?: readonly string[]; units?: readonly string[]; parked?: readonly string[] | "all"; root?: string; texts?: Texts }): OwnScope {
  const force = opts.force ?? [];
  const bad = force.filter((a) => a !== "parity" && !CI_AREA_NAMES.includes(a as CiArea));
  if (bad.length > 0) throw new Error(`ci-changes: --areas takes area names (${CI_AREA_NAMES.join(", ")}, parity), not ${bad.join(", ")}`);
  // (the acceptance run is its units: named with --units, never as an area)
  if (force.includes("acceptance")) throw new Error("ci-changes: --areas does not take acceptance: name the units with --units (e.g. --units cards,window-1)");
  const badUnits = (opts.units ?? []).filter((u) => !ON_GITHUB.includes(u));
  if (badUnits.length > 0) throw new Error(`ci-changes: --units takes acceptance units on GitHub (${ON_GITHUB.join(", ")}), not ${badUnits.join(", ")}`);
  const scoped = areasFor(changed, opts.parked);
  // (the scoped set's outputs: every leg; the machines run the workspaces' tests on linux-x64 already, so `workspaces-pr` stays out)
  const outputs = Object.fromEntries(OWN_OUTPUTS.map((o) => [o, o !== "workspaceslinux" && o !== "corelinux_reads"])) as Record<OwnOutput, boolean>;
  const fullWhy = changed === undefined ? "no diff to go on" : unmapped(changed).length > 0 ? `${unmapped(changed).length} changed path(s) no area maps, e.g. ${unmapped(changed).slice(0, 3).join(", ")}`
    : changed.some((p) => matchesAny(p, CI_GLOBAL)) ? `CI's own definition, the toolchain or a lockfile changed (${changed.filter((p) => matchesAny(p, CI_GLOBAL)).slice(0, 3).join(", ")})` : undefined;
  if (fullWhy !== undefined) {
    // Rule 5: as big as a scoped run (every area for no diff), with every leg; a named unit is added.
    const units = [...new Set([...(scoped.acceptance ? acceptanceUnits(changed) : []), ...(opts.units ?? [])])];
    const areas = { ...scoped, acceptance: units.length > 0 };
    for (const a of force) if (a !== "parity") areas[a as CiArea] = true;
    const list = ON_GITHUB.filter((u) => units.includes(u));
    const left: string[] = [];
    if (changed !== undefined && unmapped(changed).length === 0 && !force.includes("windows")) {
      const others = changed.filter((p) => !matchesAny(p, CI_GLOBAL));
      const source = others.filter((p) => !OTHER_SYSTEMS_TEST.test(p)).find((p) => matchesAny(p, WINDOWS_USERS_SOURCES) || matchesAny(p, RUNS_WINDOWS_SUITES));
      if (source === undefined && suitesReached(changed.filter((p) => matchesAny(p, CI_GLOBAL)), opts.texts) === undefined) {
        const guard = force.includes("fenceguard") || others.some((p) => matchesAny(p, OWN_SOURCES.fenceguard!));
        outputs.windows_users = false;
        areas.fenceguard = guard;
        left.push(`the standard-user suites on Windows${guard ? "" : " and the fence's guard"} (CI's own files or a lockfile changed, and neither the sandbox${guard ? "" : ", the approval checks"} nor what runs the suites)`);
        if (!others.some(isWindowsSource)) { outputs.windows_arm = false; left.push(ARM_LEFT); }
      }
    }
    // Rule 6: every Linux and Windows leg; on Macs the jobs the change to CI or a lockfile can reach, and what the rest of the diff takes there.
    const global = (changed ?? []).filter((p) => matchesAny(p, CI_GLOBAL));
    const reach = changed === undefined || unmapped(changed).length > 0 ? undefined : macReach(global, opts.texts);
    if (reach === undefined) return { areas, outputs, units: list, mac: { off: [], units: list }, left, mode: "full", fullWhy };
    const rest = ownAreasFor(changed!.filter((p) => !global.includes(p)), opts);
    outputs.macos_legs = rest.outputs.macos_legs || reach.has("macos");
    // (the installers do not run for every edit of ci.yml, NARROW_GLOBAL: an edit of their own job does run them)
    if ([...reach].some((id) => id === "installers" || id.startsWith("installers-"))) areas.installers = true;
    const off = rest.mac.off.filter((o) => !reach.has(o === "mount" ? "mount-tests" : o === "macos-legs" ? "macos" : o === "app-half" ? "machine-app-mac" : o)).filter((o) => o !== "macos-legs" || !areas.link);
    const macUnits = new Set([...rest.mac.units, ...(reach.has("acceptance") ? STANDING_MAC_UNITS : []), ...(reach.has("acceptance-packaged") ? ["computers"] : [])]);
    return { areas, outputs, units: list, mac: { off, units: list.filter((u) => macUnits.has(u)) }, left, mode: "full", fullWhy };
  }
  const files = changed!;
  // What can call for a Windows job: every changed file but the tests that other systems alone run.
  const onWindows = files.filter((p) => !OTHER_SYSTEMS_TEST.test(p));
  const steps = workflowTests(opts.root);
  const named = new Map(files.map((p) => [p, namesSystems(p, opts.read, steps)]));
  const macBy = files.find((p) => named.get(p)!.mac);
  const windowsBy = files.find((p) => named.get(p)!.windows);
  const none = Object.fromEntries(CI_AREA_NAMES.map((a) => [a, false])) as Record<CiArea, boolean>;
  const areas: Record<CiArea, boolean> = { ...none };
  // The app's window tests and their helpers in a diff of code: they run on Linux; the Mac and the Windows machine stay for the app's build.
  let appTestsOnly = false;
  for (const a of TIP_AREAS) areas[a] = true;
  for (const o of OWN_OUTPUTS) outputs[o] = false;
  outputs.own = true;
  const turnOn = (s: CiArea | OwnOutput) => { if ((OWN_OUTPUTS as readonly string[]).includes(s)) outputs[s as OwnOutput] = true; else areas[s as CiArea] = true; };
  const homes = files.every((p) => TEST_FILE.test(p)) ? files.map((p) => testHomes(p, named.get(p)!, steps, opts.read)) : undefined;
  const mode: "tests" | "code" = homes !== undefined && homes.every((h) => h !== undefined) ? "tests" : "code";
  if (mode === "tests") {
    for (const h of homes!) for (const s of h!) turnOn(s);
    // A test an area's list names by its exact path is that area's (the fence guard's end-to-end test, the tree's conformance suites); the
    // fence guard runs for every change it guards (its tests included), and the parked areas for their own sources, as in every run.
    for (const p of files) for (const a of CI_AREA_NAMES) if (CI_AREAS[a].includes(p)) turnOn(a);
    for (const a of ["fenceguard", ...PARKED] as CiArea[]) if (scoped[a]) areas[a] = true;
    if (areas.windows) outputs.windows_fence = true;
  } else {
    const touches = (patterns: readonly Pattern[], only?: (p: string) => boolean) => files.some((p) => (only === undefined || only(p)) && matchesAny(p, patterns));
    const namesIn = (a: CiArea, sys: "mac" | "windows") => files.some((p) => named.get(p)![sys] && matchesAny(p, a === "workspaces" ? WORKSPACE_FILES : CI_AREAS[a]));
    // Rule 2: the Linux test jobs a scoped run takes, as they are.
    for (const a of ["corelinux", "cli", "scripts", "extension", "tree", "linuxrepo", "adapters", "gallery", "mount", "windows", ...PARKED] as CiArea[]) areas[a] = scoped[a];
    if (areas.windows && onWindows.length < files.length) areas.windows = areasFor(onWindows, opts.parked).windows;
    // The core's tests: its Linux shards; its macOS legs when a core file names macOS.
    if (scoped.core) { areas.corelinux = true; areas.core = namesIn("core", "mac"); }
    areas.scriptsmac = scoped.scriptsmac && (namesIn("scriptsmac", "mac") || touches(["native/screen/"]));
    // The workspaces' tests: linux-x64 (`workspaces-pr`); the machines (no build: only their workspaces step) when a workspace file names a system.
    outputs.workspaceslinux = scoped.workspaces;
    areas.workspaces = scoped.workspaces && (namesIn("workspaces", "mac") || namesIn("workspaces", "windows"));
    // Rule 4: builds, packages and the compiled gates for their own sources only (the installers' area is only that already).
    for (const a of ["daemon", "app", "packages", "verify"] as CiArea[]) areas[a] = scoped[a] && touches(OWN_SOURCES[a]!);
    if (!areas.app && files.some((p) => touchesAppTests(p, steps, opts.read))) { areas.app = true; appTestsOnly = true; }
    for (const a of ["installers", "fenceguard", "link"] as const) areas[a] = touches(OWN_SOURCES[a]!);
    outputs.parity_rows = touches(OWN_SOURCES.parity!);
    // The macOS job: a core, CLI, link or adapters file that names macOS, the scripts' macOS tests, or the compiled gates.
    outputs.macos_legs = areas.core || areas.scriptsmac || areas.verify || ["cli", "link", "adapters"].some((a) => scoped[a as CiArea] && namesIn(a as CiArea, "mac"));
    // The Windows twins (machine-windows, link-windows, tree-windows, cli-windows): a file of theirs that names Windows; machine-windows builds too.
    outputs.windows_legs = ["workspaces", "link", "tree", "cli"].some((a) => scoped[a as CiArea] && namesIn(a as CiArea, "windows")) || areas.daemon || (areas.app && !appTestsOnly);
    // The Windows fence workflow runs the core's Windows-only tests: its own sources (the `windows` area), or a core or CLI file that names Windows.
    outputs.windows_fence = areas.windows || ((scoped.core || scoped.cli) && (namesIn("core", "windows") || namesIn("cli", "windows")));
  }
  outputs.windows_suite = force.includes("windows") || onWindows.some((p) => matchesAny(p, OWN_SOURCES.windows_suite!));
  if (outputs.windows_suite) outputs.windows_fence = true;
  const left: string[] = [];
  outputs.windows_users = outputs.windows_suite && (force.includes("windows") || onWindows.some((p) => matchesAny(p, WINDOWS_USERS_SOURCES)));
  const elsewhere = files.find((p) => OTHER_SYSTEMS_TEST.test(p) && matchesAny(p, OWN_SOURCES.windows_suite!));
  if (!outputs.windows_fence && elsewhere !== undefined) left.push(`the Windows fence's jobs (${elsewhere} is by its name a test of another system alone)`);
  if (outputs.windows_suite && !outputs.windows_users) left.push("the standard-user suites on Windows (of the sandbox's sources only the approval checks changed; the fence's guard ran)");
  // The computers step selects both Windows layouts. A shared acceptance helper selects every unit.
  // Rule 4's acceptance: the harness and step files (acceptance-scope.ts) and OWN_UNITS; none for the engine, the app or the plugins at large.
  const harness = files.filter((p) => !TEST_FILE.test(p) && matchesAny(p, ACCEPTANCE_OWN));
  // (rule 3 of what is left out: a shared file alone does not start the quiet units)
  const own = new Set(harness.map((f) => acceptanceUnitsFor([f])).filter((u) => u.length < ON_GITHUB.length).flat().concat(unitsWithRowsIn(harness)));
  const macShared = harness.some((f) => acceptanceUnitsFor([f]).length === ON_GITHUB.length && namesMacIn(f, opts.texts));
  const quiet = macShared ? [] : (harness.length > 0 ? acceptanceUnitsFor(harness) : []).filter((u) => QUIET_UNITS.includes(u) && !own.has(u) && !(opts.units ?? []).includes(u));
  const units = new Set<string>([...(harness.length > 0 ? acceptanceUnitsFor(harness).filter((u) => !quiet.includes(u)) : []), ...(opts.units ?? [])]);
  if (mode === "code") for (const m of OWN_UNITS) if (files.some((p) => !TEST_FILE.test(p) && matchesAny(p, m.paths))) for (const u of m.units) units.add(u);
  // What the lane names: those areas with the legs their jobs need (as a scoped run would start them), and parity by name.
  for (const a of force) {
    if (a === "parity") { outputs.parity_rows = true; continue; }
    // A package name requests its Linux suite. Platform-specific files still add their own legs above.
    if (a === "core") { areas.corelinux = true; continue; }
    areas[a as CiArea] = true;
    if (a === "app") appTestsOnly = false;
    if (["scriptsmac", "verify", "link", "adapters"].includes(a)) outputs.macos_legs = true;
    if (["workspaces", "link", "tree", "daemon", "app"].includes(a)) outputs.windows_legs = true;
    if (a === "windows") outputs.windows_fence = true;
    if (a === "workspaces") outputs.workspaceslinux = true;
  }
  if (areas.daemon || (areas.app && !appTestsOnly)) outputs.windows_legs = true;
  // The core's Linux shards for a diff that only feeds the core's scans: one job of the test files that read the change (the core's own sources,
  // packages/core, are not in the diff, and the lane named neither core nor corelinux). A change to the core, protocol, plugin-sdk or update-feed
  // takes `scoped.core`; a changed file of packages/core (a test, a fixture) is the core's own as well.
  outputs.corelinux_reads = areas.corelinux && !areas.core && !scoped.core && !force.some((a) => a === "core" || a === "corelinux") && !files.some((p) => p.startsWith("packages/core/"));
  // the fence workflow's job starts on the core, the CLI or the `windows` area: the last says it runs
  if (outputs.windows_fence) areas.windows = true;
  outputs.windows_arm = outputs.windows_fence && (force.includes("windows") || files.some(isWindowsSource));
  if (outputs.windows_fence && !outputs.windows_arm) left.push(ARM_LEFT);
  const quietLeft = quiet.filter((u) => !units.has(u));
  if (quietLeft.length > 0) left.push(`the acceptance units ${quietLeft.join(", ")} (only files every unit shares changed)`);
  const list = ON_GITHUB.filter((u) => units.has(u));
  areas.acceptance = list.length > 0;
  // Rule 6. The units on Macs: the lane's own (a step file maps to the unit its rows are, one that helpers use as well too), the ones it names, and for the shared harness the standing few, or every
  // one when a changed line of it names macOS (or its text can't be compared).
  const macUnits = new Set<string>(opts.units ?? []);
  if (mode === "code") for (const m of OWN_UNITS) if (files.some((p) => !TEST_FILE.test(p) && matchesAny(p, m.paths))) for (const u of m.units) macUnits.add(u);
  for (const u of unitsWithRowsIn(harness)) macUnits.add(u);
  for (const f of harness) {
    const takes = acceptanceUnitsFor([f]);
    for (const u of takes.length < ON_GITHUB.length || namesMacIn(f, opts.texts) ? takes : STANDING_MAC_UNITS) macUnits.add(u);
  }
  // The Mac jobs beside them: a build for its own sources; the machine's Mac leg also when a workspace file names macOS; the macOS job in one leg when
  // the link's tests (two legs' work) are not in it.
  const off: MacOff[] = [];
  const workspacesMac = areas.workspaces && (force.includes("workspaces") || files.some((p) => named.get(p)!.mac && matchesAny(p, WORKSPACE_FILES)));
  const machineMac = workspacesMac || areas.daemon || (areas.app && !appTestsOnly);
  // (its two halves: the workspaces' tests and the daemon, and the apps, whose job asks for the area itself)
  if (!machineMac || (!areas.workspaces && !areas.daemon)) off.push("machine");
  if (!machineMac) off.push("app-half");
  if (!areas.daemon) off.push("sealed-core");
  if (!areas.installers) off.push("installers");
  if (!areas.mount) off.push("mount");
  if (!areas.link) off.push("macos-legs");
  return { areas, outputs, units: list, mac: { off, units: list.filter((u) => macUnits.has(u)) }, left, mode, ...(macBy !== undefined ? { macBy } : {}), ...(windowsBy !== undefined ? { windowsBy } : {}) };
}

/** Which scope a manual run really gets. A `scoped` or `all` run started by hand on a lane's own branch (`lane/**`) is an OWN run unless the
 *  starter says why (the `why` input, or `areas`): two dozen lanes each starting ~100 jobs by hand is what fills the macOS runners. Never on
 *  main, an integration branch (`lane-int/**`, which the all-day dispatch runs), a merge-queue group or a push; and a run with no base
 *  commit already runs everything (fail closed), so there is nothing to lower. */
export function effectiveScope(i: { asked: string; ref: string; event: string; why?: string; areas?: string; hasBase: boolean }): { scope: string; lowered?: string } {
  const ref = i.ref.replace(/^refs\/heads\//, "");
  const lane = ref.startsWith("lane/");
  const given = (i.why ?? "").trim() !== "" || (i.areas ?? "").trim() !== "";
  if (i.event !== "workflow_dispatch" || !lane || !i.hasBase || given || (i.asked !== "scoped" && i.asked !== "all")) return { scope: i.asked };
  return { scope: "own", lowered: `asked ${i.asked}, ran own: no reason given (why=)` };
}

/** An own run's scope line: what ran, which systems' legs and why, what was left to the merge queue's full run. Never read as a full run. */
export function ownScopeOf(input: { changed: readonly string[] | undefined; own: OwnScope; why: string; base?: string }): { scope: string; ran: string[]; skipped: string[] } {
  const { own } = input;
  const ran = CI_AREA_NAMES.filter((a) => own.areas[a]);
  const skipped = CI_AREA_NAMES.filter((a) => !own.areas[a]);
  const units = `${own.units.length} of ${ON_GITHUB.length} acceptance units`;
  const left = own.left.length === 0 ? "" : `; LEFT to the merge queue and the all-day run: ${own.left.join("; ")}; --areas windows or --units brings them back`;
  const files = input.changed === undefined ? "no diff" : `${input.changed.length} file(s) changed${input.base !== undefined ? ` since ${input.base}` : ""}`;
  if (own.mode === "full") {
    return { scope: `OWN RUN, NOT A FULL RUN, as big as a scoped run (fail closed: ${own.fullWhy}): ${ran.length} of ${CI_AREA_NAMES.length} areas ran, every Linux${own.left.length === 0 ? " and Windows" : ""} leg${own.mac.off.length === 0 && own.mac.units.length === own.units.length ? " and every Mac job" : ""}; ${units}; ${macLine(own.mac.units, own.mac.off)}${left} (${files}; ${input.why})`, ran, skipped };
  }
  // (the machines have no Linux-only form: when they run, for a build's own sources or a named system, their macOS leg runs with them)
  const machines = own.areas.workspaces || own.areas.daemon || own.areas.app;
  const reads = own.outputs.corelinux_reads ? "; core · linux ran as one job of the core tests that read the change (the full run and the queue run the three shards)" : "";
  const leg = (on: boolean, by: string | undefined, sys: string) => (on ? `${sys} legs ran${by !== undefined ? ` (${by} names ${sys})` : " (for a build's own sources or named by --areas)"}` : `no ${sys} leg (no changed file names ${sys})`);
  const what = own.mode === "tests" ? "a diff of test files only: each file's own job, nothing that builds or packages" : "the Linux tests of what changed; builds, packages, parity and acceptance only for their own sources";
  return {
    scope: `OWN RUN, NOT A FULL RUN: ${what}; ${ran.length} of ${CI_AREA_NAMES.length} areas ran${own.outputs.workspaceslinux ? " (and the workspaces' tests on linux-x64)" : ""}${reads}; ${leg(own.outputs.macos_legs || machines, own.macBy, "macOS")}; ${leg(own.outputs.windows_legs || own.outputs.windows_fence, own.windowsBy, "Windows")}; ${units}; ${macLine(own.mac.units, own.mac.off)}${left}; the merge queue's full run checks the rest (${files}; ${input.why})`,
    ran, skipped,
  };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const flag = (name: string): string | undefined => { const at = argv.indexOf(name); return at === -1 ? undefined : (argv[at + 1] ?? ""); };
  // `--effective-scope <asked> --ref <ref> --event <event> [--has-base] [--why-input <text>] [--areas-input <list>]`: the scope a manual run really gets
  // (effectiveScope), printed as `scope=` and, when it was lowered, `lowered=`. ci.yml's `changes` job reads it before choosing the run.
  if (argv.includes("--effective-scope")) {
    const r = effectiveScope({ asked: flag("--effective-scope") ?? "", ref: flag("--ref") ?? "", event: flag("--event") ?? "", why: flag("--why-input"), areas: flag("--areas-input"), hasBase: argv.includes("--has-base") });
    console.log(`scope=${r.scope}`);
    console.log(`lowered=${r.lowered ?? ""}`);
    process.exit(0);
  }
  // `--windows-units --base <rev> [--head <rev>]`: the acceptance units the diff also needs on Windows (OWN_WINDOWS_UNITS), as a JSON list; nothing else printed.
  if (argv.includes("--windows-units")) {
    const diff = flag("--base") === undefined ? undefined : changedSince(flag("--base")!, flag("--head"));
    if (diff === undefined) { console.log("null"); process.exit(0); }
    console.log(JSON.stringify(windowsUnitsFor(diff)));
    process.exit(0);
  }
  const onlyAcceptance = argv.includes("--only-acceptance");
  const tip = argv.includes("--tip");
  // `--only-area <name>`: no area but that one (a manual `only: preview-device`), no acceptance unit.
  const onlyArea = flag("--only-area") as CiArea | undefined;
  if (onlyArea !== undefined && !CI_AREA_NAMES.includes(onlyArea)) { console.error(`ci-changes: --only-area takes an area (${CI_AREA_NAMES.join(", ")}), not ${onlyArea}`); process.exit(2); }
  // `--only-none`: no area and no acceptance unit (a manual `only: bridge-proof`, `only: transfer-speed` or `only: macos`, whose own job runs without any area of this file).
  // `--left` (a landing whose very content has been tested, or a pull request the queue tests: scripts/ci/proven.ts): likewise, and the scope line says who did.
  const left = argv.includes("--left");
  const onlyNone = argv.includes("--only-none") || left;
  const queueEvent = argv.includes("--queue") ? flag("--event") : undefined;
  if (argv.includes("--queue") && queueEvent !== "merge_group" && queueEvent !== "pull_request") { console.error("ci-changes: --queue takes --event merge_group or --event pull_request"); process.exit(2); }
  if (left && (queueEvent === undefined || (flag("--why") ?? "") === "")) { console.error("ci-changes: --left is a landing's (--queue) and says who tests its content (--why)"); process.exit(2); }
  const base = flag("--base");
  const parkedBase = flag("--parked-base");
  // `--head <rev>`: the diff's other end (default HEAD): `scripts/ci/lane gate <branch>` asks what a scoped run of a branch's head would pick.
  const head = flag("--head");
  let changed = onlyAcceptance || tip || onlyArea !== undefined || onlyNone ? [] : argv.includes("--all") || base === undefined ? undefined : changedSince(base, head);
  // `--refuse-empty` (a lane's scoped run): a base that counts NO changed file is not a scope, it is a mistake (the base is HEAD, or the lane has
  // nothing of its own): the run starts every job (the parked ones too: not knowing is not a reason to skip) rather than a green over nothing.
  const emptyDiff = changed !== undefined && !onlyAcceptance && onlyArea === undefined && !onlyNone && changed.length === 0 && argv.includes("--refuse-empty");
  if (emptyDiff) changed = undefined;
  // The parked areas (PARKED): their own sources in the diff, else nothing. A forced run (`--parked`), or a diff that could not be read
  // (a base this runner cannot fetch), runs them: not knowing is not a reason to skip.
  const parkedDiff = parkedBase === undefined ? undefined : changedSince(parkedBase);
  const unreadable = emptyDiff || (base !== undefined && !argv.includes("--all") && changed === undefined) || (parkedBase !== undefined && parkedDiff === undefined);
  const parked = argv.includes("--parked") || unreadable ? "all" : parkedDiff;
  // `--queue`: a pull request or a merge-queue group takes the old map too (queueAreasFor)
  const areaMap = argv.includes("--queue") ? queueAreasFor : areasFor;
  // A manual run of the acceptance alone may name its units (the `units` input, as ACCEPT_UNITS): a diagnostic of one row costs two jobs, not the whole matrix.
  // An own run adds them to its own, with the areas the lane names (`--areas a,b`, the `areas` input).
  const pick = (process.env.ACCEPT_UNITS ?? "").split(",").map((u) => u.trim()).filter((u) => u !== "");
  const ownRun = argv.includes("--own") && !tip && !onlyAcceptance && onlyArea === undefined && !onlyNone;
  let own: OwnScope | undefined;
  if (ownRun) {
    // A changed file's text (rule 2c): HEAD's, else the base's (a deleted file); neither: it names both systems.
    const read: ReadFile = (p) => {
      try { return readFileSync(p, "utf8"); } catch { /* deleted here */ }
      try { return base === undefined ? undefined : execFileSync("git", ["show", `${base}:${p}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); } catch { return undefined; }
    };
    try {
      const show = (rev: string, p: string) => { try { return execFileSync("git", ["show", `${rev}:${p}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1 << 28 }); } catch { return undefined; } };
      const texts: Texts | undefined = base === undefined ? undefined : { base: (p) => show(base, p), head: (p) => show(head ?? "HEAD", p) };
      own = ownAreasFor(changed, { read, ...(texts !== undefined ? { texts } : {}), force: (flag("--areas") ?? "").split(",").map((a) => a.trim()).filter((a) => a !== ""), units: pick, parked });
    } catch (e) { console.error((e as Error).message); process.exit(2); }
  }
  const areas: Record<CiArea, boolean> = tip ? (Object.fromEntries(CI_AREA_NAMES.map((a) => [a, TIP_AREAS.includes(a)])) as Record<CiArea, boolean>)
    : onlyAcceptance ? { ...(Object.fromEntries(CI_AREA_NAMES.map((a) => [a, false])) as Record<CiArea, boolean>), acceptance: true }
    : onlyArea !== undefined ? { ...(Object.fromEntries(CI_AREA_NAMES.map((a) => [a, false])) as Record<CiArea, boolean>), [onlyArea]: true }
    : onlyNone ? (Object.fromEntries(CI_AREA_NAMES.map((a) => [a, false])) as Record<CiArea, boolean>)
    : own !== undefined ? own.areas
    : areaMap(changed, parked);
  if (onlyArea === "link" && flag("--areas") === "typecheck") areas.typecheck = true;
  const units = onlyAcceptance ? ON_GITHUB.filter((u) => pick.length === 0 || pick.includes(u)) : own !== undefined ? own.units : areas.acceptance ? acceptanceUnits(changed) : [];
  let why = flag("--why") ?? (changed === undefined ? "no diff to go on" : "the diff decides");
  if (emptyDiff) why = `the base ${base!.slice(0, 12)} counts NO changed file: a scoped run over nothing would check nothing, so every job runs. ${why}`;
  else if (base !== undefined && !argv.includes("--all") && !onlyAcceptance && changed === undefined) why = `the base ${base.slice(0, 12)} could not be read here: fail closed. ${why}`;
  const baseShort = base !== undefined && changed !== undefined ? { base: base.slice(0, 9) } : {};
  const scoped = own !== undefined ? ownScopeOf({ changed, own, why, ...baseShort }) : scopeOf({ changed, areas, units, why, ...baseShort, onlyAcceptance });
  if (left) scoped.scope = `NOTHING IS TESTED HERE BUT NAMES AND LAYOUT: ${why}`;
  if (tip) scoped.scope = `TIP CHECKS ONLY, NOT A FULL RUN: names and layout, ${TIP_AREAS.join(", ")} (${why}); the full run is the merge queue's and the all-day run's`;
  const { ran, skipped } = scoped;
  // The workflows that run beside this one for the lane's own diff (a run of everything still has the lane's diff when lane
  // start passes it as --parked-base): said in the scope line, which the lane gate prints and annotates.
  const also = besideFor(changed ?? parkedDiff);
  // (a scope the run lowered to own says so first: which scope really ran)
  const lowered = flag("--lowered") ?? "";
  const atOnce = own !== undefined && argv.includes("--at-once");
  const named = (lowered ? lowered + "; " : "") + (atOnce ? "SHORT TESTS AT ONCE; " : "") + scoped.scope;
  const scope = also.length === 0 ? named : `${named}; beside it, on a lane's branch started with it and read by its gates: ${also.join(", ")}`;
  const lines = [
    ...CI_AREA_NAMES.map((a) => `${a}=${areas[a]}`),
    `screen_tests=${(changed ?? parkedDiff)?.some(p => p.startsWith("native/screen/")) ?? true}`,
    // (an own run's outputs: no other run prints them, so every job reads exactly what it read before)
    ...(own !== undefined ? [...OWN_OUTPUTS.map((o) => `${o}=${own!.outputs[o]}`), `mac_off=${own.mac.off.join(" ")}`, `mac_units=${JSON.stringify(own.mac.units)}`] : []),
    `acceptance_units=${JSON.stringify(units)}`,
    `scope=${scope}`,
    `scope_ran=${ran.join(" ")}`,
    `scope_skipped=${skipped.join(" ")}`,
  ];
  if (queueEvent === "merge_group" || queueEvent === "pull_request") {
    const waits = [readWorkflow().jobs.gate?.needs ?? []].flat();
    lines.push(`expected_jobs=${JSON.stringify(planFor(areas, units, queueEvent).jobs.map((j) => j.id).filter((id) => waits.includes(id)))}`);
  }
  console.log(left ? "ci-changes: no area" : changed === undefined ? "ci-changes: every area" : `ci-changes: ${changed.length} file(s) changed`);
  if (own) {
    const plan = planFor({ ...areas, ...own.outputs, at_once: atOnce }, units, "workflow_dispatch", "all", undefined, own.mac);
    if (atOnce) {
      const parts = partsOf(plan.names);
      const longToo = sensitiveParts(changed).join(", ");
      // Every selected id in the final gate has to succeed. Its other ids are deliberately skipped.
      const expected = plan.jobs.map((j) => j.id).filter((id) => !["gate", "lane-gate", "preview-device", "swift-cowork-launcher", "libkrun-queue"].includes(id));
      lines.push("at_once=true", `parts=${JSON.stringify(parts)}`, `long_too=${longToo}`, `expected_jobs=${JSON.stringify(expected)}`);
      const summary = [`### ${parts.short.length} short checks, ${parts.long.length} long checks`,
        "The short result is progress only. The run needs both parts.", ...(longToo ? [`Wait for the long checks before joining changes to ${longToo}.`] : []),
        "", "#### Short", ...parts.short.map((n) => "- " + n), "", "#### Long", ...parts.long.map((n) => "- " + n), ""].join("\n");
      if (process.env.GITHUB_OUTPUT && process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
    }
    const omitted = plan.skipped.map((job) => {
      const reason = ["acceptance-upgrade", "bridge-proof", "transfer-speed", "win-peer-probe", "acceptance-windows"].includes(job) ? "separate manual dispatch"
        : job.includes("computers") || job.endsWith("-packaged") ? "computers unit not selected"
        : job.startsWith("acceptance") ? "no acceptance unit selected"
        : job === "core-linux-old-bwrap" && own.outputs.corelinux_reads ? "only core scans read this change"
        : "no matching source, platform or explicit request";
      return "Left out " + job + " — " + reason;
    });
    if (own.outputs.windows_fence && !own.outputs.windows_suite) {
      for (const job of ["setup", "e2e", "first-run", "standard-user", "standard-user-interactive"]) omitted.push("Left out windows-fence/" + job + " — Windows unit tests only");
    }
    for (const what of own.left) omitted.push("Left to the merge queue and the all-day run: " + what);
    for (const unit of ON_GITHUB) if (!units.includes(unit)) omitted.push("Left out acceptance and acceptance-linux / " + unit + " — no matching step, shared harness change or request" + (QUIET_UNITS.includes(unit) ? " (a change to shared files alone does not start this one)" : ""));
    for (const unit of units) if (!own.mac.units.includes(unit)) omitted.push("Left out acceptance / " + unit + " — Linux only here (acceptance-linux ran it)");
    omitted.unshift("On Macs: " + macLine(own.mac.units, own.mac.off));
    for (const line of omitted) console.log(line);
    if (process.env.GITHUB_OUTPUT && process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, ["### Own run omissions", ...omitted.map((line) => "- " + line), ""].join("\n"));
  }
  for (const l of lines) console.log(l);
  const out = process.env.GITHUB_OUTPUT;
  if (out !== undefined && out !== "") appendFileSync(out, `${lines.join("\n")}\n`);
}
