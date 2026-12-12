// Starting the daemon through the OS (spec §3.1: "each starts the other through the OS"), never as the
// caller's child, so the daemon outlives the app or the CLI that started it and the OS restarts it
// after a crash:
//   macOS:   launchctl kickstart gui/<uid>/<label>; if the job isn't loaded (login start off, or after
//            a bootout), launchctl bootstrap from the login item or the parked plist
//   Linux:   systemctl --user start moss-core.service; with no user service manager to reach (no systemctl, no user bus: a
//            container, WSL without systemd), the engine's own `supervise`, started directly in a session of its own
//   Windows: schtasks /Run /TN \MOSS\moss-core
// The app's side calls this as `moss-core daemon start` when no daemon answers, and so does the CLI.
import { closeSync, existsSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { launchdPlistToLoad } from "./manager";
import { hasUserManager, launchdDomain, schtasksExe, type Runner } from "./live";
import { LAUNCHD_PROCESS_TYPE, SUPERVISE_ARGS, loginLabel, loginUnitPath, schtasksTaskName, systemdUnitName, type LoginSpec } from "./render";

export type DaemonStartResult = "started" | "not-installed" | "failed";

/** `launchctl print`'s answer for the job says it is loaded with a spawn type other than the item's, and not running. */
export function loadedStale(printed: { ok: boolean; out: string }): boolean {
  if (!printed.ok) return false;
  const type = /\bspawn type = (\w+)/.exec(printed.out)?.[1];
  return type !== undefined && type !== LAUNCHD_PROCESS_TYPE.toLowerCase() && /\bstate = not running\b/.test(printed.out);
}

/** The item on disk names this engine's ProcessType (an item written by an older engine doesn't: reloading it would change nothing). */
function itemSaysType(plist: string): boolean {
  try { return readFileSync(plist, "utf8").includes(`<key>ProcessType</key><string>${LAUNCHD_PROCESS_TYPE}</string>`); } catch { return false; }
}

/** Starts the engine's own entry detached from the caller and returns its pid. A seam: a test records the start instead of making it. */
export type EngineSpawner = (argv: readonly string[], env: Record<string, string>, logFile: string) => number | undefined;

/** The environment the engine's unit would give it: the caller's, without the app shell's own variables, and `MOSS_HOME` (and the dev
 *  profile) set as the unit sets them. */
export function directEngineEnv(spec: LoginSpec, base: Record<string, string | undefined> = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined || k.startsWith("ELECTRON_") || k === "NODE_OPTIONS" || k === "MOSS_PROFILE") continue;
    env[k] = v;
  }
  env.MOSS_HOME = spec.home;
  if (spec.profile === "dev") env.MOSS_PROFILE = "dev";
  return env;
}

/** The live spawner: the engine in its own session and process group (so it outlives the app or the terminal that started it), no stdin,
 *  its output appended to its own log file. */
export const detachedEngine: EngineSpawner = (argv, env, logFile) => {
  mkdirSync(join(logFile, ".."), { recursive: true });
  const fd = openSync(logFile, "a");
  try {
    const proc = Bun.spawn([...argv], { env, stdin: "ignore", stdout: fd, stderr: fd, detached: true });
    proc.unref();
    return proc.pid;
  } finally {
    closeSync(fd);
  }
};

export async function startDaemonThroughOs(spec: LoginSpec, run: Runner, spawnEngine: EngineSpawner = detachedEngine): Promise<DaemonStartResult> {
  if (spec.os === "darwin") {
    const domain = await launchdDomain(run);
    // A job loaded from an older item (another ProcessType: launchd keeps a loaded job's definition until it is booted out) is
    // loaded again from the item on disk, but only while it isn't running: a running supervise, an engine still starting, is
    // never stopped for it. Booted out, the kickstart below fails and the bootstrap loads the new item, which starts it.
    const target = `${domain}/${loginLabel(spec.profile)}`;
    const item = launchdPlistToLoad(spec);
    if (item !== null && itemSaysType(item) && loadedStale(await run(["launchctl", "print", target]))) await run(["launchctl", "bootout", target]);
    if ((await run(["launchctl", "kickstart", target])).ok) return "started";
    const plist = launchdPlistToLoad(spec);
    if (plist === null) return "not-installed";
    if ((await run(["launchctl", "bootstrap", domain, plist])).ok) return "started";
    // A bootstrap that fails while the job is being loaded by someone else (the login's own load, an install registering
    // the item again) leaves it loaded a moment later: ask once more before giving up, so the FIRST ask works.
    return (await run(["launchctl", "kickstart", `${domain}/${loginLabel(spec.profile)}`])).ok ? "started" : "failed";
  }
  if (spec.os === "linux") {
    if ((await run(["systemctl", "--user", "start", systemdUnitName(spec.profile)])).ok) return "started";
    const unit = loginUnitPath(spec);
    if (unit === null || !existsSync(unit)) return "not-installed";
    // The unit is there but `systemctl --user` cannot be reached (no systemctl, no user bus): the engine is started directly.
    if (!(await hasUserManager(run)) && existsSync(spec.bin)) {
      try {
        spawnEngine([spec.bin, ...SUPERVISE_ARGS], directEngineEnv(spec), join(spec.logsDir, "supervise.out.log"));
        return "started";
      } catch { return "failed"; }
    }
    return "failed";
  }
  if ((await run([schtasksExe(), "/Run", "/TN", schtasksTaskName(spec.profile)])).ok) return "started";
  return (await run([schtasksExe(), "/Query", "/TN", schtasksTaskName(spec.profile)])).ok ? "failed" : "not-installed";
}
