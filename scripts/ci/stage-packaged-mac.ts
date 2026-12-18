// The engine's folder of a Mac app, laid out as the release lays it out, for the packaged computers run on a macOS runner
// (ci.yml's `acceptance-packaged` job; lane MNM). The same steps as scripts/release/build.ts takes for a Mac, but for the
// test-marked core and signed ad hoc instead of with the Developer ID:
//
//   bun scripts/ci/stage-packaged-mac.ts <out>
//
//   1. the bundled plugins built from the committed files under plugins/ into <out>/Resources/plugins, and measured
//      (scripts/release/bundled-plugins.ts), as the app's Resources/plugins (a compiled core takes its bundled plugins only
//      from `<…>/Resources/plugins` beside its `daemon/` folder: packages/core/src/bundled-plugins-dir.ts);
//   2. the test-marked core with that manifest compiled in (scripts/build-daemon.ts --test-build --plugins-manifest), the
//      link sidecar (cargo) and the mount helper (Go), into <out>/Resources/daemon with plugin Bun and the process holder beside the
//      core (scripts/bundled-binaries.ts), and the screen helper's app, MOSS Screen.app (swift build, `--require-screen`:
//      never staged without it), as the app's Resources/daemon;
//   3. each staged binary signed ad hoc with the release's identifier, options and entitlements (scripts/release/lib.ts
//      RESOURCE_BINARIES; the screen app as a bundle, under its own identifier), then the package gate and the mount helper's
//      signature check.
//
// macOS only, and for a CI runner: it builds and signs, and starts nothing.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { BUNDLED_MANIFEST_FILE } from "../../packages/core/src/bundled-plugins-dir";
import { bundledBinaryProblems, chmodStaged, requiredScreenProblem, stageBuilt } from "../bundled-binaries";
import { LINK_BUILD, LINK_OUTPUT, MOUNT_MAC_BUILD, MOUNT_MAC_DIR, MOUNT_MAC_OUTPUT, goProblem, linkBuildEnv, mountMacEnv } from "../build-packages";
import { daemonOutput } from "../build-daemon";
import { buildBundledPlugins, writeStagedManifest } from "../release/bundled-plugins";
import { RESOURCE_BINARIES, signOptions } from "../release/lib";
import { testBuildMarkerProblems } from "../test-build";

const TARGET = "darwin-arm64" as const;

/** codesign's arguments for each staged binary, ad hoc: the release's identifier, options and entitlements, no identity. The screen app's
 *  path is a folder: codesign signs the whole bundle. */
export function adhocSignArgs(daemonDir: string, root: string): string[][] {
  return RESOURCE_BINARIES.map((b) => ["codesign", "--force", "--sign", "-", "--options", signOptions({ restrict: b.restrict }), "--identifier", b.identifier,
    ...(b.entitlements === undefined ? [] : ["--entitlements", join(root, b.entitlements)]), join(daemonDir, b.file)]);
}

function must(what: string, cmd: readonly string[], cwd: string, env: Record<string, string | undefined> = process.env): void {
  console.log(`stage-packaged-mac: ${what}: ${cmd.join(" ")}`);
  const r = spawnSync(cmd[0]!, cmd.slice(1), { cwd, env: env as NodeJS.ProcessEnv, stdio: "inherit" });
  if (r.status !== 0) throw new Error(`${what} failed (exit ${r.status ?? r.signal})`);
}

async function main(argv: string[], root: string): Promise<number> {
  if (process.platform !== "darwin" || process.arch !== "arm64") { console.error("stage-packaged-mac: a Mac on Apple silicon only"); return 2; }
  if (argv.length !== 1) { console.error("usage: bun scripts/ci/stage-packaged-mac.ts <out>"); return 2; }
  const out = resolve(argv[0]!);
  const daemon = join(out, "Resources", "daemon");
  const plugins = join(out, "Resources", "plugins");
  const manifestFile = join(out, BUNDLED_MANIFEST_FILE);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(daemon, { recursive: true });
  const built = await buildBundledPlugins(root, plugins, TARGET, { stage: { allowCiArtifacts: true } });
  const manifest = writeStagedManifest(plugins, manifestFile);
  console.log(`stage-packaged-mac: the bundled plugins: ${built.files.length} files built, ${Object.keys(manifest.files).length} measured`);
  // Without the build's internal-entries gate (scripts/internal-entries.ts gateMayRun; the machine job runs it): its test
  // engines record their starts in the account's test records folder (packages/core/src/mount/engine-records.ts), and a
  // record of another home that ran since boot stands for another MOSS install, which this run's engines then rightly
  // keep their live folders from (engine-mounts.ts otherHomesDenyThis).
  const { MOSS_INTERNAL_ENTRIES: _gate, ...buildEnv } = process.env;
  must("the test-marked core", [process.execPath, "scripts/build-daemon.ts", "--target", TARGET, "--plugins-manifest", manifestFile, "--require-screen", "--test-build"], root, { ...buildEnv, CI: "false" });
  must("the link sidecar", LINK_BUILD, root, linkBuildEnv(process.env, root));
  const goV = spawnSync("go", ["version"], { encoding: "utf8", env: mountMacEnv(process.env) as NodeJS.ProcessEnv });
  const problem = goProblem(goV.status === 0 ? goV.stdout : undefined, readFileSync(join(root, MOUNT_MAC_DIR, "go.mod"), "utf8"));
  if (problem !== undefined) throw new Error(problem);
  must("the mount helper", MOUNT_MAC_BUILD, join(root, MOUNT_MAC_DIR), mountMacEnv(process.env));
  const core = join(root, ...daemonOutput(TARGET).split("/"));
  copyFileSync(core, join(daemon, "moss-core"));
  copyFileSync(join(root, ...LINK_OUTPUT.split("/")), join(daemon, "moss-link"));
  copyFileSync(join(root, ...MOUNT_MAC_OUTPUT.split("/")), join(daemon, "moss-mount"));
  stageBuilt(dirname(core), daemon, TARGET);
  chmodStaged(daemon);
  const noScreen = requiredScreenProblem(daemon, TARGET);
  if (noScreen !== undefined) throw new Error(noScreen);
  const marker = testBuildMarkerProblems("the staged moss-core", new Uint8Array(readFileSync(join(daemon, "moss-core"))), true);
  if (marker.length > 0) throw new Error(marker.join("; "));
  for (const args of adhocSignArgs(daemon, root)) must(`sign ${args[args.length - 1]!.slice(daemon.length + 1)} ad hoc`, args, root);
  const gate = bundledBinaryProblems(daemon, TARGET, { kind: "dist" });
  if (gate.length > 0) throw new Error(`the package gate: ${gate.join("; ")}`);
  must("the mount helper's signature", ["bash", "scripts/mount-helper-signature.sh", join(daemon, "moss-mount")], root);
  console.log(`stage-packaged-mac: ${daemon}: ${readdirSync(daemon).sort().join(", ")}; ${plugins}: ${readdirSync(plugins).sort().join(", ")}`);
  return 0;
}

if (import.meta.main) {
  try { process.exit(await main(process.argv.slice(2), resolve(import.meta.dir, "..", ".."))); }
  catch (err) { console.error(`stage-packaged-mac: ${(err as Error).message}`); process.exit(1); }
}
