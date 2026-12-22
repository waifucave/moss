// The engine's login start retiring its own login item once no MOSS app is installed (app-presence.ts says "none"), and, while
// one is, pointing the host's user unit at the app that is there (Linux). Run by `moss-core supervise` before it starts anything
// (the CLI's login-start-check.ts), from inside the login item's own job, so:
//   * files first, and its own job is never stopped: on macOS no `bootout` (it would end this process before the files go): the
//     LaunchAgents plist and the parked copy are deleted, the loaded job ends when this process exits 0 (KeepAlive is crash-only)
//     and is gone at the next login; on Linux `disable` without `--now`, the app's and the host's units stopped, the unit files and
//     the XDG entry deleted and systemd reloaded; on Windows the tasks deleted (`schtasks /Delete /F`, its own last), none ended.
//   * nothing else: never the home (`~/.moss`) or the engine copy in it. An app installed again registers the item again.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { hostTaskName, hostUnitName } from "../../host/world";
import { hostExecutable } from "./host-exe";
import { schtasksExe, type Runner } from "./live";
import {
  appTaskName, appUnitName, appUnitPath, hostUnitPath, loginUnitPath, parkedPlistPath, renderHostSystemdUnit, schtasksTaskName, systemdUnitName,
  xdgAutostartPath, type LoginSpec,
} from "./render";

export interface RetireResult {
  /** What was taken away: files, and on Windows the tasks. */
  readonly removed: string[];
  /** What could not be. */
  readonly failed: string[];
}

function removeFile(path: string | null, r: { removed: string[]; failed: string[] }): void {
  if (path === null || !existsSync(path)) return;
  try {
    rmSync(path, { force: true });
    r.removed.push(path);
  } catch {
    r.failed.push(path);
  }
}

/** Takes away the login item and what it starts (see the file's head). Never throws. */
export async function retireLoginItem(spec: LoginSpec, run: Runner): Promise<RetireResult> {
  const r = { removed: [] as string[], failed: [] as string[] };
  try {
    if (spec.os === "darwin") {
      removeFile(loginUnitPath(spec), r);
      removeFile(parkedPlistPath(spec), r);
      return r;
    }
    if (spec.os === "linux") {
      // Off at login first (its symlink in default.target.wants), never stopped: this process is the unit's own.
      await run(["systemctl", "--user", "disable", systemdUnitName(spec.profile)]);
      await run(["systemctl", "--user", "stop", appUnitName(spec.profile)]);
      await run(["systemctl", "--user", "stop", hostUnitName(spec.profile)]);
      for (const path of [hostUnitPath(spec), appUnitPath(spec), xdgAutostartPath(spec), loginUnitPath(spec)]) removeFile(path, r);
      await run(["systemctl", "--user", "daemon-reload"]);
      return r;
    }
    // Windows: the host's and the app's tasks, then its own; none is ended (its own would end this process).
    for (const name of [hostTaskName(spec.profile), appTaskName(spec.profile), schtasksTaskName(spec.profile)]) {
      const q = await run([schtasksExe(), "/Query", "/TN", name]);
      if (!q.ok) continue;
      if ((await run([schtasksExe(), "/Delete", "/F", "/TN", name])).ok) r.removed.push(name);
      else r.failed.push(name);
    }
  } catch {
    // said by what is (not) in the lists
  }
  return r;
}

/** Linux: the host's user unit written for the app that is installed now (`hostExecutable`'s one rule), or taken away when none
 *  carries a host; systemd reloaded when it changed. Elsewhere nothing. Never throws. */
export async function repointHostUnit(spec: LoginSpec, run: Runner, exists: (p: string) => boolean = existsSync): Promise<"unchanged" | "written" | "removed"> {
  if (spec.os !== "linux") return "unchanged";
  try {
    const path = hostUnitPath(spec)!;
    const host = hostExecutable(spec.home, "linux", exists);
    if (host === undefined) {
      if (!existsSync(path)) return "unchanged";
      rmSync(path, { force: true });
      await run(["systemctl", "--user", "daemon-reload"]);
      return "removed";
    }
    const text = renderHostSystemdUnit({ ...spec, host: { bin: host.bin } });
    let now: string | undefined;
    try { now = readFileSync(path, "utf8"); } catch { now = undefined; }
    if (now === text) return "unchanged";
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    await run(["systemctl", "--user", "daemon-reload"]);
    return "written";
  } catch {
    return "unchanged";
  }
}
