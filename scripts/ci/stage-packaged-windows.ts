// The engine's folder of MOSS Code's Windows install, laid out as its installer lays it out, for the packaged computers
// run on a Windows runner (ci.yml's `computers-windows-packaged` job). The same pieces scripts/release/build.ts stages for
// the Windows installers, but the core is the test-marked one:
//
//   bun scripts/ci/stage-packaged-windows.ts <resources>
//
//   1. the bundled plugins built from the committed files under plugins/ into <resources>\plugins, and measured
//      (scripts/release/bundled-plugins.ts), as the install's resources\plugins;
//   2. the test-marked core with that manifest compiled in (scripts/build-daemon.ts --test-build --plugins-manifest), the
//      link sidecar, the terminal's pseudo-console helper, the sandbox's launcher (built by the job's own step, its digest
//      checked against the pin), the mount helper and plugin Bun, into <resources>\daemon, as the install's
//      resources\daemon;
//   3. the marker (a test-marked core).
//
// The job's sandbox setup and WinFsp's install run before this (setup copies the built core; this build replaces it).
// Windows x64 only, and for a CI runner: it builds, and starts nothing.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { BUNDLED_MANIFEST_FILE } from "../../packages/core/src/bundled-plugins-dir";
import { launcherProblem } from "../../packages/core/src/fence/windows-launcher";
import { bundledFiles } from "../bundled-binaries";
import { CONPTY_BUILD, CONPTY_OUTPUT, LINK_BUILD, LINK_OUTPUT, MOUNT_BUILD, MOUNT_OUTPUT, SRT_WIN_OUTPUT, linkBuildEnv } from "../build-packages";
import { WIN_LAUNCH_BUILD, WIN_LAUNCH_FILE, WIN_LAUNCH_OUTPUT } from "../release/win-launch";
import { daemonOutput } from "../build-daemon";
import { buildBundledPlugins, writeStagedManifest } from "../release/bundled-plugins";
import { testBuildMarkerProblems } from "../test-build";

const TARGET = "windows-x64" as const;

function must(what: string, cmd: readonly string[], cwd: string, env: Record<string, string | undefined> = process.env): void {
  console.log(`stage-packaged-windows: ${what}: ${cmd.join(" ")}`);
  const r = spawnSync(cmd[0]!, cmd.slice(1), { cwd, env: env as NodeJS.ProcessEnv, stdio: "inherit" });
  if (r.status !== 0) throw new Error(`${what} failed (exit ${r.status ?? r.signal})`);
}

async function main(argv: string[], root: string): Promise<number> {
  if (process.platform !== "win32" || process.arch !== "x64") { console.error("stage-packaged-windows: Windows x64 only"); return 2; }
  if (argv.length !== 1) { console.error("usage: bun scripts/ci/stage-packaged-windows.ts <resources>"); return 2; }
  const out = resolve(argv[0]!);
  const daemon = join(out, "daemon");
  const plugins = join(out, "plugins");
  const manifestFile = join(out, BUNDLED_MANIFEST_FILE);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(daemon, { recursive: true });
  const at = (rel: string) => join(root, ...rel.split("/"));
  const launcher = at(SRT_WIN_OUTPUT);
  const bad = launcherProblem(launcher, "x64");
  if (bad !== null) throw new Error(`the sandbox's launcher (built by the job's own step): ${bad}`);
  const built = await buildBundledPlugins(root, plugins, TARGET, { stage: { allowCiArtifacts: true } });
  const manifest = writeStagedManifest(plugins, manifestFile);
  console.log(`stage-packaged-windows: the bundled plugins: ${built.files.length} files built, ${Object.keys(manifest.files).length} measured`);
  must("the test-marked core", [process.execPath, "scripts/build-daemon.ts", "--target", TARGET, "--plugins-manifest", manifestFile, "--test-build"], root);
  must("the link sidecar", LINK_BUILD, root, linkBuildEnv(process.env, root));
  must("the terminal's pseudo-console helper", CONPTY_BUILD, root, linkBuildEnv(process.env, root));
  must("the cross-computer mount helper", MOUNT_BUILD, root, linkBuildEnv(process.env, root));
  must("the logon task's window-less launcher", WIN_LAUNCH_BUILD, root, linkBuildEnv(process.env, root));
  const core = at(daemonOutput(TARGET));
  copyFileSync(core, join(daemon, "moss-core.exe"));
  copyFileSync(at(`${LINK_OUTPUT}.exe`), join(daemon, "moss-link.exe"));
  copyFileSync(at(CONPTY_OUTPUT), join(daemon, "moss-conpty.exe"));
  copyFileSync(launcher, join(daemon, "srt-win.exe"));
  copyFileSync(at(`${MOUNT_OUTPUT}.exe`), join(daemon, "moss-mount.exe"));
  copyFileSync(at(WIN_LAUNCH_OUTPUT), join(daemon, WIN_LAUNCH_FILE));
  for (const f of bundledFiles(TARGET)) if (existsSync(join(dirname(core), f))) copyFileSync(join(dirname(core), f), join(daemon, f));
  rmSync(manifestFile, { force: true });
  const marker = testBuildMarkerProblems("the staged moss-core.exe", new Uint8Array(readFileSync(join(daemon, "moss-core.exe"))), true);
  if (marker.length > 0) throw new Error(marker.join("; "));
  console.log(`stage-packaged-windows: ${daemon}: ${readdirSync(daemon).sort().join(", ")}; ${plugins}: ${readdirSync(plugins).sort().join(", ")}`);
  return 0;
}

if (import.meta.main) {
  try { process.exit(await main(process.argv.slice(2), resolve(import.meta.dir, "..", ".."))); }
  catch (err) { console.error(`stage-packaged-windows: ${(err as Error).message}`); process.exit(1); }
}
