// The engine's folder of MOSS Code's deb, laid out as the package lays it out, for the packaged computers run on a Linux
// runner (ci.yml's `acceptance-linux-packaged` job; lane MNL). The same pieces scripts/build-packages.ts stages for a deb,
// but the core is the test-marked one:
//
//   bun scripts/ci/stage-packaged-linux.ts <out>
//
//   1. the bundled plugins built from the committed files under plugins/ into <out>/plugins, and measured
//      (scripts/release/bundled-plugins.ts), as the deb's resources/plugins;
//   2. the test-marked core with that manifest compiled in (scripts/build-daemon.ts --test-build --plugins-manifest) and
//      the link sidecar (cargo), into <out>/daemon with plugin Bun beside the core (scripts/bundled-binaries.ts), as the
//      deb's resources/daemon;
//   3. the marker (a test-marked core) and the package's own gate on the binaries beside it.
//
// The mount launcher is not built here: native/mount/ci/install-as-package.sh installs it root's where the deb puts it, and
// the job copies this folder into the deb's place beside it. Linux x64 only, and for a CI runner: it builds, and starts nothing.
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { BUNDLED_MANIFEST_FILE } from "../../packages/core/src/bundled-plugins-dir";
import { bundledBinaryProblems, bundledFiles } from "../bundled-binaries";
import { LINK_BUILD, LINK_OUTPUT, linkBuildEnv } from "../build-packages";
import { daemonOutput } from "../build-daemon";
import { buildBundledPlugins, writeStagedManifest } from "../release/bundled-plugins";
import { testBuildMarkerProblems } from "../test-build";

const TARGET = "linux-x64" as const;

function must(what: string, cmd: readonly string[], cwd: string, env: Record<string, string | undefined> = process.env): void {
  console.log(`stage-packaged-linux: ${what}: ${cmd.join(" ")}`);
  const r = spawnSync(cmd[0]!, cmd.slice(1), { cwd, env: env as NodeJS.ProcessEnv, stdio: "inherit" });
  if (r.status !== 0) throw new Error(`${what} failed (exit ${r.status ?? r.signal})`);
}

async function main(argv: string[], root: string): Promise<number> {
  if (process.platform !== "linux" || process.arch !== "x64") { console.error("stage-packaged-linux: Linux x64 only"); return 2; }
  if (argv.length !== 1) { console.error("usage: bun scripts/ci/stage-packaged-linux.ts <out>"); return 2; }
  const out = resolve(argv[0]!);
  const daemon = join(out, "daemon");
  const plugins = join(out, "plugins");
  const manifestFile = join(out, BUNDLED_MANIFEST_FILE);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(daemon, { recursive: true });
  const built = await buildBundledPlugins(root, plugins, TARGET, { stage: { allowCiArtifacts: true } });
  const manifest = writeStagedManifest(plugins, manifestFile);
  console.log(`stage-packaged-linux: the bundled plugins: ${built.files.length} files built, ${Object.keys(manifest.files).length} measured`);
  must("the test-marked core", [process.execPath, "scripts/build-daemon.ts", "--target", TARGET, "--plugins-manifest", manifestFile, "--test-build"], root);
  must("the link sidecar", LINK_BUILD, root, linkBuildEnv(process.env, root));
  const core = join(root, ...daemonOutput(TARGET).split("/"));
  copyFileSync(core, join(daemon, "moss-core"));
  copyFileSync(join(root, ...LINK_OUTPUT.split("/")), join(daemon, "moss-link"));
  for (const f of bundledFiles(TARGET)) if (existsSync(join(dirname(core), f))) copyFileSync(join(dirname(core), f), join(daemon, f));
  for (const f of readdirSync(daemon)) chmodSync(join(daemon, f), 0o755);
  rmSync(manifestFile, { force: true });
  const marker = testBuildMarkerProblems("the staged moss-core", new Uint8Array(readFileSync(join(daemon, "moss-core"))), true);
  if (marker.length > 0) throw new Error(marker.join("; "));
  const gate = bundledBinaryProblems(daemon, TARGET, { kind: "dist" });
  if (gate.length > 0) throw new Error(`the package gate: ${gate.join("; ")}`);
  console.log(`stage-packaged-linux: ${daemon}: ${readdirSync(daemon).sort().join(", ")}; ${plugins}: ${readdirSync(plugins).sort().join(", ")}`);
  return 0;
}

if (import.meta.main) {
  try { process.exit(await main(process.argv.slice(2), resolve(import.meta.dir, "..", ".."))); }
  catch (err) { console.error(`stage-packaged-linux: ${(err as Error).message}`); process.exit(1); }
}
