// `moss-core autostart enable|disable|status` (and `remove`, for an uninstaller), one mechanism
// across the three OSes. The OS registration is injected, so a test drives the whole flow against a
// temp directory and a recording runner and never touches real launchd, systemd or Task Scheduler.
//
// `enable` writes the daemon's definition (and the app's, when `spec.app` is set) and turns the login
// trigger on; `disable` turns only the trigger off, so the running pair keeps running and either side
// can still start the other through the OS; `remove` stops and removes everything.
import { hostTaskName } from "../../host/world";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  appTaskName, appUnitPath, loginLabel, loginUnitPath, parkedPlistPath, renderAppSchtasksXml,
  hostUnitPath, renderAppSystemdUnit, renderHostSchtasksXml, renderHostSystemdUnit, renderLaunchdPlist, renderSchtasksXml, renderSystemdUnit, renderXdgAutostart,
  schtasksTaskName, systemdUnitName, xdgAutostartPath, type LoginSpec,
} from "./render";

/** `enabled`: starts at login. `disabled`: installed, startable on demand, not at login. */
export type LoginState = "enabled" | "disabled" | "not-installed";
export interface LoginStatus {
  readonly state: LoginState;
  /** The login item's file (macOS LaunchAgents plist, Linux unit); `null` on Windows. */
  readonly unitPath: string | null;
  /** The OS's own view (`query` is "on"): the job is loaded (macOS), the unit is enabled (Linux), the
   *  task's logon trigger is on (Windows). */
  readonly registered: boolean;
  readonly label: string;
  /** Windows and Linux: whether the host's on-demand task or unit is defined (macOS: no such definition). */
  readonly host?: boolean;
  /** Linux: the service manager's own word for the daemon's unit (`systemctl --user is-active`: active, activating, inactive, failed…). */
  readonly unitState?: string;
  /** Linux with no user service manager to reach (no systemctl, no user bus: a container, WSL without systemd): what login start is there. */
  readonly note?: string;
}

/** What login start is on a Linux with no `systemctl --user` to reach: the desktop's autostart entry opens the app, and the app starts the
 *  engine (`autostart start` runs it directly, with no unit). */
export const NO_USER_MANAGER_NOTE = "starts when you open MOSS; this system has no user service manager";

/** A Task Scheduler definition to register (Windows). */
export interface TaskDef { readonly name: string; readonly xml: string }

/** How the manager touches the OS. The live set runs launchctl/systemctl/schtasks; tests pass fakes. */
export interface LoginOsDeps {
  /** After the files are written, make the OS see them and set the login trigger.
   *  macOS: bootstrap the job when login start is on and it is not loaded (which starts it).
   *  Linux: `daemon-reload`, then `enable --now` the daemon's unit, or `disable` it (no `--now`).
   *  Windows: `schtasks /Create /F /XML` each task. Returns false on failure. */
  register(spec: LoginSpec, opts: { readonly loginOn: boolean; readonly tasks: readonly TaskDef[]; readonly drop?: readonly string[] }): Promise<boolean>;
  /** Uninstall: stop and unregister everything (bootout / `disable --now` / `schtasks /Delete`). */
  unregister(spec: LoginSpec): Promise<void>;
  /** The OS's view: "on" when the job is loaded (macOS), the unit enabled (Linux) or the daemon's
   *  task has its logon trigger on (Windows); "off" when installed but not; "absent" otherwise. */
  query(spec: LoginSpec): Promise<"on" | "off" | "absent">;
  /** Linux: `systemctl --user daemon-reload`, after unit files were deleted. */
  reload?(spec: LoginSpec): Promise<void>;
  /** Windows: whether the host's task is registered (Linux reads its unit file). */
  hostDefined?(spec: LoginSpec): Promise<boolean>;
  /** Linux: whether `systemctl --user` can reach a user service manager. False: the engine is started directly and login start is the
   *  desktop's autostart entry alone. Absent: taken as there. */
  hasUserManager?(spec: LoginSpec): Promise<boolean>;
  /** Linux: the unit's state as the service manager says it (`is-active`), whether or not the engine under it answers yet. */
  unitState?(spec: LoginSpec): Promise<string | undefined>;
}

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function remove(path: string | null): void {
  if (path !== null && existsSync(path)) { try { rmSync(path); } catch { /* raced */ } }
}

/** The files `enable` (login on) or `disable` (off) leaves on macOS and Linux: each one written, with its text, and each one taken
 *  away. Windows keeps its definitions in Task Scheduler, not in files: undefined there. */
function plannedFiles(spec: LoginSpec, loginOn: boolean, direct = false): { writes: [string, string][]; removes: (string | null)[] } | undefined {
  if (spec.os === "darwin") {
    const item = loginUnitPath(spec)!;
    const parked = parkedPlistPath(spec);
    return { writes: [[loginOn ? item : parked, renderLaunchdPlist(spec)]], removes: [loginOn ? parked : item] };
  }
  if (spec.os === "linux") {
    const writes: [string, string][] = [[loginUnitPath(spec)!, renderSystemdUnit(spec)]];
    const removes: (string | null)[] = [];
    if (spec.app) {
      writes.push([appUnitPath(spec)!, renderAppSystemdUnit(spec)]);
      if (loginOn) writes.push([xdgAutostartPath(spec)!, renderXdgAutostart(spec, direct)]);
    }
    if (!loginOn) removes.push(xdgAutostartPath(spec));
    // The host's unit, refreshed on every enable and disable (an upgrade moves the executable); with no host installed, none stays.
    if (spec.host) writes.push([hostUnitPath(spec)!, renderHostSystemdUnit(spec)]);
    else removes.push(hostUnitPath(spec));
    return { writes, removes };
  }
  return undefined;
}

/** Whether `enable` from this spec would change nothing on disk (every file it writes already holds that text, every file it takes
 *  away is gone): an app then need not run it again at every start. Undefined on Windows (its tasks are the OS's, not files). */
export function enableWouldChangeNothing(spec: LoginSpec): boolean | undefined {
  return definitionsWouldChangeNothing(spec, true);
}

/** The same for `disable` (login start left off): whether its definitions are already the ones it would write. */
export function disableWouldChangeNothing(spec: LoginSpec): boolean | undefined {
  return definitionsWouldChangeNothing(spec, false);
}

function definitionsWouldChangeNothing(spec: LoginSpec, loginOn: boolean): boolean | undefined {
  const plan = plannedFiles(spec, loginOn);
  if (plan === undefined) return undefined;
  const read = (path: string): string | undefined => { try { return readFileSync(path, "utf8"); } catch { return undefined; } };
  // The autostart entry is written in either of its two forms (through the app's unit, or starting the app itself where there is no user
  // service manager), whichever this system needs: either one is what an enable would leave.
  const same = (path: string, text: string): boolean => {
    const have = read(path);
    if (have === text) return true;
    return spec.os === "linux" && path === xdgAutostartPath(spec) && have === renderXdgAutostart(spec, true);
  };
  return plan.writes.every(([path, text]) => same(path, text)) && plan.removes.every((path) => path === null || !existsSync(path));
}

/** Write the definitions for the OS, with the login trigger on or off. */
function writeDefinitions(spec: LoginSpec, loginOn: boolean, direct = false): { tasks: TaskDef[]; drop: string[] } {
  const plan = plannedFiles(spec, loginOn, direct);
  if (plan !== undefined) {
    for (const [path, text] of plan.writes) write(path, text);
    for (const path of plan.removes) remove(path);
    return { tasks: [], drop: [] };
  }
  const tasks: TaskDef[] = [{ name: schtasksTaskName(spec.profile), xml: renderSchtasksXml(spec, loginOn) }];
  if (spec.app) tasks.push({ name: appTaskName(spec.profile), xml: renderAppSchtasksXml(spec) });
  // The host's task: written again on every enable and disable; with no host installed, a task left by an older one is deleted.
  const drop: string[] = [];
  if (spec.host) tasks.push({ name: hostTaskName(spec.profile), xml: renderHostSchtasksXml(spec) });
  else drop.push(hostTaskName(spec.profile));
  return { tasks, drop };
}

/** Linux with no user service manager to reach: the definitions are still written (the engine is startable from them), but systemd is not
 *  asked for anything, and login start is the desktop's autostart entry. */
async function noUserManager(spec: LoginSpec, os: LoginOsDeps): Promise<boolean> {
  return spec.os === "linux" && (await os.hasUserManager?.(spec)) === false;
}

/** Turn login start on: write the definitions and register them. Idempotent. */
export async function loginEnable(spec: LoginSpec, os: LoginOsDeps): Promise<LoginStatus> {
  if (await noUserManager(spec, os)) {
    writeDefinitions(spec, true, true);
    return { state: spec.app ? "enabled" : "disabled", unitPath: loginUnitPath(spec), registered: true, label: loginLabel(spec.profile), note: NO_USER_MANAGER_NOTE };
  }
  const { tasks, drop } = writeDefinitions(spec, true);
  const ok = await os.register(spec, { loginOn: true, tasks, drop });
  return { state: ok ? "enabled" : "disabled", unitPath: loginUnitPath(spec), registered: ok, label: loginLabel(spec.profile) };
}

/** Turn login start off, keeping the daemon startable on demand and the running pair running. */
export async function loginDisable(spec: LoginSpec, os: LoginOsDeps): Promise<LoginStatus> {
  if (await noUserManager(spec, os)) {
    writeDefinitions(spec, false, true);
    return { state: "disabled", unitPath: loginUnitPath(spec), registered: false, label: loginLabel(spec.profile), note: NO_USER_MANAGER_NOTE };
  }
  const { tasks, drop } = writeDefinitions(spec, false);
  await os.register(spec, { loginOn: false, tasks, drop });
  return { state: "disabled", unitPath: loginUnitPath(spec), registered: false, label: loginLabel(spec.profile) };
}

/** Uninstall: stop and remove the daemon's and the app's units, tasks and entries. Idempotent. */
export async function loginRemove(spec: LoginSpec, os: LoginOsDeps): Promise<LoginStatus> {
  await os.unregister(spec);
  remove(loginUnitPath(spec));
  if (spec.os === "darwin") remove(parkedPlistPath(spec));
  remove(appUnitPath(spec));
  remove(hostUnitPath(spec));
  remove(xdgAutostartPath(spec));
  // The files are gone: systemd reads the units again, so none of them lingers loaded (unregister reloaded before they went).
  if (spec.os === "linux") await os.reload?.(spec);
  return { state: "not-installed", unitPath: loginUnitPath(spec), registered: false, label: loginLabel(spec.profile) };
}

/** Write the definitions again for what is installed now, login start kept as it is (`autostart refresh`: an uninstaller that leaves
 *  the other app, so the host's definition moves to that app's copy). With nothing registered, or nothing that would change, nothing is written. */
export async function loginRefresh(spec: LoginSpec, os: LoginOsDeps): Promise<LoginStatus> {
  const st = await loginStatus(spec, os);
  if (st.state === "not-installed") return st;
  // macOS and Linux: definitions already the ones it would write are left alone (the same planning `enable` and `disable` use); Windows
  // can't say, and registers them again.
  if ((st.state === "enabled" ? enableWouldChangeNothing(spec) : disableWouldChangeNothing(spec)) === true) return st;
  return st.state === "enabled" ? loginEnable(spec, os) : loginDisable(spec, os);
}

/** Whether login start is on, off, or not installed. */
export async function loginStatus(spec: LoginSpec, os: LoginOsDeps): Promise<LoginStatus> {
  const unitPath = loginUnitPath(spec);
  // No user service manager to reach: login start is the desktop's autostart entry, and there is no unit state to ask for.
  const direct = await noUserManager(spec, os);
  const q = direct ? (existsSync(xdgAutostartPath(spec)!) ? "on" : "off") : await os.query(spec);
  let state: LoginState;
  if (spec.os === "darwin") state = existsSync(unitPath!) ? "enabled" : existsSync(parkedPlistPath(spec)) ? "disabled" : "not-installed";
  else if (spec.os === "linux") state = !existsSync(unitPath!) ? "not-installed" : q === "on" ? "enabled" : "disabled";
  else state = q === "on" ? "enabled" : q === "off" ? "disabled" : "not-installed";
  const host = spec.os === "linux" ? existsSync(hostUnitPath(spec)!) : spec.os === "win32" ? (await os.hostDefined?.(spec)) === true : undefined;
  const unitState = spec.os === "linux" && !direct ? await os.unitState?.(spec) : undefined;
  return { state, unitPath, registered: q === "on", label: loginLabel(spec.profile), ...(host !== undefined ? { host } : {}), ...(unitState !== undefined ? { unitState } : {}), ...(direct ? { note: NO_USER_MANAGER_NOTE } : {}) };
}

/** Read a written unit back (diagnostics/tests). */
export function readUnit(spec: LoginSpec): string | null {
  const path = loginUnitPath(spec);
  if (path === null || !existsSync(path)) return null;
  return readFileSync(path, "utf8");
}

/** macOS: the plist to bootstrap the daemon from, whichever of the login item and the parked copy
 *  exists; `null` when neither does. */
export function launchdPlistToLoad(spec: LoginSpec): string | null {
  const item = loginUnitPath(spec);
  if (item !== null && existsSync(item)) return item;
  const parked = parkedPlistPath(spec);
  return existsSync(parked) ? parked : null;
}

export { schtasksTaskName, systemdUnitName };
