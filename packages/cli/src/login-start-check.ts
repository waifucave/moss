// What `moss-core supervise` (the login item's command) checks before it starts anything: the login item runs the HOME's engine
// copy, which no app's removal deletes, so once no MOSS app is installed any more the engine retires its own login item and exits 0
// (no link to other devices, no keychain, no network): core's platform/login/app-presence.ts decides, retire.ts takes the item away.
// "none" is asked again after LOGIN_RECHECK_MS (an update swapping the app); "unknown" (an app on a disk that isn't there) keeps
// the item. While an app is installed, on Linux the host's unit is pointed at it. Only on the dist profile's default home, a
// compiled binary running as the home's engine copy (or an AppImage's copied-out one), and never on a server install's home.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  appPresence, bunRunner, isDefaultMossHome, isServerHome, loginCheckApplies, repointHostUnit, resolveMossHome, resolveMossProfile, retireLoginItem,
  type AppPresence, type LoginSpec, type RetireResult,
} from "@waifucave/moss-core";

declare const __MOSS_TEST_BUILD__: string | false | undefined;

/** How long a login start that finds no app waits before it asks once more. */
export const LOGIN_RECHECK_MS = 30_000;

export interface LoginStartCheckDeps {
  applies(): boolean;
  server(): boolean;
  presence(): { presence: AppPresence; why: string };
  sleep(ms: number): Promise<unknown>;
  retire(): Promise<RetireResult>;
  repoint(): Promise<"unchanged" | "written" | "removed">;
  log(line: string): void;
}

/** "retired": the login item was taken away and the caller exits 0; "run": supervise goes on. Never throws: anything that fails
 *  keeps the item and runs. */
export async function loginStartCheck(d: LoginStartCheckDeps): Promise<"run" | "retired"> {
  try {
    if (!d.applies() || d.server()) return "run";
    let seen = d.presence();
    if (seen.presence === "none") {
      await d.sleep(LOGIN_RECHECK_MS);
      seen = d.presence();
    }
    if (seen.presence === "none") {
      const r = await d.retire();
      d.log(`login start: no MOSS app is installed any more (${seen.why}): the login item is removed (${r.removed.length} taken away${r.failed.length > 0 ? `; could not take away ${r.failed.join(", ")}` : ""}), and installing MOSS Code or MOSS registers it again`);
      return "retired";
    }
    if (seen.presence === "present") {
      const moved = await d.repoint();
      if (moved !== "unchanged") d.log(`login start: the host's unit ${moved} for the installed app (${seen.why})`);
    }
    return "run";
  } catch {
    return "run";
  }
}

/** The live check, run first by `case "supervise"`: exits 0 when it retired the login item. */
export async function loginStartCheckOrExit(): Promise<void> {
  const home = resolveMossHome();
  const profile = resolveMossProfile();
  const os = process.platform === "win32" ? "win32" : process.platform === "darwin" ? "darwin" : "linux";
  const userHome = homedir();
  const spec: LoginSpec = { os, bin: process.execPath, home, logsDir: join(home, "logs"), profile };
  const outcome = await loginStartCheck({
    applies: () => loginCheckApplies({ os, profile, home, defaultHome: isDefaultMossHome(home, profile), execPath: process.execPath, testBuild: typeof __MOSS_TEST_BUILD__ === "string", env: process.env, userHome }),
    server: () => isServerHome(home),
    presence: () => appPresence(home, os, { exists: existsSync, userHome, env: process.env }),
    sleep: (ms) => Bun.sleep(ms),
    retire: () => retireLoginItem(spec, bunRunner),
    repoint: () => repointHostUnit(spec, bunRunner),
    log: (line) => console.error(`[supervise] ${new Date().toISOString()} ${line}`),
  });
  if (outcome === "retired") process.exit(0);
}
