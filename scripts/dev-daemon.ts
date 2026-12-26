/**
 * The DEV daemon: a compiled `moss-core` on the dev profile (`~/.moss-dev`, secret service
 * `com.waifucave.moss.core.dev`), on macOS, Linux and Windows.
 *
 *   bun run dev:daemon                     build, then `daemon run` on ~/.moss-dev (dev profile)
 *   bun run dev:daemon --dry-run [...]     print what the other flags would do, and stop: nothing built or started
 *
 * Every run but --dry-run also makes `<dev home>/bin/moss-plugin-bun` when it's missing, the pinned Bun changed, or
 * the copy there isn't the one recorded: a copy of that Bun, ad-hoc signed on macOS as
 * `com.waifucave.moss.core.plugin-bun.dev` (hardened runtime, bun-jit.entitlements), its digest recorded beside it, which
 * the dev daemon runs plugin code on, never on its own binary (#234's checks 5 and 6).
 *   bun run dev:daemon --no-build          reuse dist/dev/moss-core (moss-core.exe on Windows) as it is
 *   bun run dev:daemon --transition        macOS: build, sign, then the ONE-TIME Keychain transition, then exit
 *   bun run dev:daemon <moss args>       run any other verb through the dev binary (e.g. `credentials list`)
 *   bun scripts/dev-daemon.ts --no-build --cli [args]   exactly `moss-core [args]` (no args = the TUI) —
 *                                          what the `moss-dev` wrapper runs, so it gets the pre-start check
 *
 * Build, every OS: `packages/cli`'s own `compile:core`, output redirected to a temp file beside the binary
 * (`dev-daemon-lib.ts`'s `devCompileCommand`), sealed like a release (`seal-bun-doors.ts`: Bun's BUN_BE_BUN,
 * BUN_OPTIONS, BUN_INSPECT* and NODE_PATH doors closed; without the dist define, so the env overrides of the runtime
 * ladder still work here), then an atomic rename to `dist/dev/` — never over the running dev
 * daemon's file in place, and never at `dist/moss-core`, which the `verify:*` gates rebuild. Linux and Windows
 * stop there: the binary is unsigned, and its secrets go to the Secret Service or Credential Manager under the dev
 * service, which no partition list guards.
 *
 * macOS also signs it (WS-27). Keychain items take their partition list from their CREATOR
 * (`auth/app-token-acl.ts`'s header). A dev daemon run as Homebrew `bun` creates its items as bun's team, so
 * MOSS Code Dev is asked once per pairing token. A `moss-core` signed by MOSS's team (`MOSS_TEAM_ID`) under the
 * stable identifier `com.waifucave.moss.core.dev` creates them as MOSS's team — MOSS Code Dev (same team) reads
 * them silently — and its designated requirement, STATED at signing (`identifier "com.waifucave.moss.core.dev"
 * and anchor apple generic and certificate leaf[subject.OU] = "<team>"`, `dev-daemon-lib.ts`), survives every
 * rebuild and any MOSS-team certificate. The signing is `codesign --identifier com.waifucave.moss.core.dev
 * --options runtime,restrict --entitlements scripts/moss-core.entitlements -r=<the stated requirement>` (the dist
 * posture: the hardened runtime needs allow-unsigned-executable-memory for bun:ffi), then a check of the
 * signature's team and the binary's own `__keychain-ffi-probe`, before the rename.
 *
 * Identity (macOS): `security find-identity -v -p codesigning`, the one whose certificate's OU is MOSS's team
 * (Apple Development preferred over Developer ID Application), by hash. `MOSS_DEV_SIGN_IDENTITY` overrides.
 *
 * Environment handed to the binary: `MOSS_PROFILE=dev`, `MOSS_HOME` (default `~/.moss-dev`; the dist
 * home and every other install's are refused), and — because a compiled binary can neither `require` its way to
 * the npm platform package nor search `$PATH` for `ant` — `MOSS_RUNTIME_EXECUTABLE` and `MOSS_ANT_EXECUTABLE`
 * resolved here under bun, unless already set.
 *
 * THE TRANSITION (macOS, `--transition`, once, with the dev daemon stopped): the existing dev items were created by
 * `bun`, and the compiled binary's first read of each would prompt. This script — running under `bun`, their
 * creator — reads each value and hands it over a pipe to `dist/dev/moss-core __dev-keychain-adopt`, which
 * re-creates the item as itself (shadow, delete, add, read back; `auth/dev-keychain-transition.ts`). It is
 * crash-safe and idempotent: if interrupted, run it again; until it has run, this script refuses to start the
 * signed binary on the default dev home. It is ONE-WAY: afterwards a `bun`-run dev CLI or
 * daemon is prompted for every item, so dev-profile commands go through the signed binary from then on.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEV_KEYCHAIN_SERVICE, oldCreatorStillOwnsItems, transitionDevKeychain } from "../packages/core/src/auth/dev-keychain-transition";
import { keychainUnlocked } from "../packages/core/src/auth/keychain-ffi";
import { isDefaultMossHome } from "../packages/core/src/moss-dir";
import { devBundledDir } from "../packages/core/src/registry/bundled-stage";
import { bunPinProblem } from "./bun-pin";
import { describeDevDaemonPlan, devDaemonPlan, type DevDaemonPlan } from "./dev-daemon-lib";
import { buildDevEngine, buildDevPlugins, DevBuildError, devEngineEnv, devSigningIdentity, stageDevPluginBun, stageHolder, stageLinkSidecar, stageScreenApp, type DevBuildContext } from "./dev-engine";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_DIR = join(REPO_ROOT, "packages", "cli");

function die(message: string): never {
  console.error(`dev:daemon: ${message}`);
  process.exit(1);
}

/** The build steps (scripts/dev-engine.ts) on this checkout, their lines under this script's name. */
const ctx: DevBuildContext = { root: REPO_ROOT, identity: devSigningIdentity(), log: (line) => console.error(`dev:daemon: ${line}`) };

/** Both dev:daemon and dev:moss start the same checked binary. The caller owns only the process it starts. */
export async function prepareDevDaemon(argv: string[], base = process.env) {
  // `bun run` itself swallows the first `--`.
  const pkg = JSON.parse(readFileSync(join(CLI_DIR, "package.json"), "utf8")) as { scripts: Record<string, string> };
  let plan: DevDaemonPlan;
  try {
    plan = devDaemonPlan({ argv, env: base, platform: process.platform, compileCoreScript: pkg.scripts["compile:core"] ?? "", pid: process.pid });
  } catch (err) {
    die((err as Error).message);
  }
  if (plan.dryRun) {
    for (const line of describeDevDaemonPlan(plan)) console.log(line);
    process.exit(0);
  }
  // release.ts's check: the dev daemon is compiled by, and runs on, the Bun CI tests (`.bun-version`).
  const pin = bunPinProblem(REPO_ROOT);
  if (pin !== null) die(`${pin} — run it with the pinned Bun: scripts/pinned-bun run dev:daemon`);
  const binary = join(REPO_ROOT, ...plan.binary.split("/"));
  const home = plan.home;
  try {
    if (plan.build !== undefined) {
      buildDevEngine(ctx, plan.build, binary);
      stageLinkSidecar(ctx, binary, plan.build.sign, true);
      await stageScreenApp(ctx, dirname(binary), plan.build.sign);
      stageHolder(ctx, dirname(binary), plan.build.sign);
    }
    if (!existsSync(binary)) die(`${binary} does not exist — run without --no-build`);
    // --no-build: the sidecar as last built, copied and signed (macOS, as a build signs), never built here.
    if (plan.build === undefined) stageLinkSidecar(ctx, binary, process.platform === "darwin", false);
    // Plugin code never runs on the core's binary: its own Bun, beside it (with --no-build too, when it's missing).
    stageDevPluginBun(ctx, home);
    // The bundled plugins, built from this checkout's plugins/ for this computer (B-M2's dev layout), with the folders their build
    // files stage (pinned, checked, from dist/dev/plugin-fetch-cache): the compiled dev core loads them from the dev stage, through a
    // private copy of its verified bytes, as a release loads its own.
    await buildDevPlugins(ctx, home, join(REPO_ROOT, "dist", "dev", "plugin-fetch-cache"));
    ctx.log(`bundled plugins in ${devBundledDir(home)}`);
  } catch (err) {
    // One line, never a stack: a build step's refusal, or a plugin download whose bytes don't match their pin.
    die(err instanceof DevBuildError ? err.message : `the bundled plugins: ${(err as Error).message}`);
  }
  const env = devEngineEnv(REPO_ROOT, base, plan.env, ctx.log);

  if (plan.transition) {
    console.error(`dev:daemon: moving the dev Keychain items (${home}) from bun to ${binary} — the dev daemon must be stopped`);
    let outcome;
    try {
      outcome = await transitionDevKeychain({ binary, home, env, log: (line) => console.error(`  ${line}`) });
    } catch (err) {
      die(`transition refused: ${(err as Error).message}`);
    }
    if (outcome.kind === "stopped") die(`transition stopped at ${outcome.account} (${outcome.reason}); ${outcome.adopted.length} adopted so far — run it again`);
    console.error(`dev:daemon: transition done — ${outcome.adopted.length} adopted, ${outcome.skipped.length} left as they were${outcome.skipped.length > 0 ? ` (${outcome.skipped.join(", ")})` : ""}${outcome.restored.length > 0 ? `, ${outcome.restored.length} restored from an earlier run` : ""}`);
    process.exit(0);
  }

  // macOS, before the transition: every item on the dev home is bun's, and the signed binary's first read of each
  // would prompt: refuse and say what to run. (Only the default dev home holds the dev service's items.)
  if (plan.os === "macos" && isDefaultMossHome(home, "dev") && keychainUnlocked(null) && oldCreatorStillOwnsItems({ keychain: null, service: DEV_KEYCHAIN_SERVICE })) {
    die("the dev Keychain items still belong to bun — stop any bun-run dev daemon, then run `bun run dev:daemon --transition` once");
  }

  return { binary, args: plan.args, env };
}

if (import.meta.main) {
  const { binary, args, env } = await prepareDevDaemon(process.argv.slice(2));
  const child = spawn(binary, args, { stdio: "inherit", env });
  const signals = process.platform === "win32" ? (["SIGINT", "SIGTERM"] as const) : (["SIGINT", "SIGTERM", "SIGHUP"] as const);
  for (const sig of signals) process.on(sig, () => { try { child.kill(sig); } catch { /* gone */ } });
  child.on("close", (code, signal) => process.exit(code ?? (signal !== null ? 1 : 0)));
}
