// Whether a MOSS app is still installed on this computer, read by the engine's login start (`moss-core supervise`, the
// CLI's login-start-check.ts) before it starts anything. The login item runs the HOME's engine copy
// (`<home>/bin/daemon/moss-core`, update/engine-copy.ts), which no app's removal deletes: once both apps are gone (dragged
// to the Trash, `apt remove`, `dnf remove`, an AppImage deleted, an install folder deleted by hand) the engine retires its
// own login item (retire.ts) instead of starting at every login.
//
// "present": an app record under the home (`<home>/apps/{code,moss}.json`, read strictly as host/world.ts reads it) whose
// app executable is on disk, or an app at one of its fixed install places. "unknown": no app found, but a record names an
// app whose folder's parent is missing too (an external disk not mounted, a translocated copy's mount gone), or (Linux) a
// folder inside an AppImage's own mount, which says where it ran, not where it is, or a record can't be read: the item is
// kept. "none": neither.
//
// A server install (`moss-core server install`, packages/cli/src/server-install.ts) is never an app's: its home carries
// `<home>/server-install.json`, which only `server install` writes and only `server uninstall` removes, or, from before
// that record, `<home>/install.json` saying `server`.
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync } from "node:fs";
import { join, posix, win32 } from "node:path";
import { APP_RECORDS_DIR, AppInstallRecord } from "@waifucave/moss-protocol";
import { APP_RECORD_MAX_BYTES } from "../../host/world";
import { engineBinaryPath } from "../../update/engine-copy";
import { readInstallMarker } from "../../update/install-marker";
import type { MossProfile } from "../../profile";
import type { DaemonPlatform } from "../transport";
import { isAppImage } from "./host-exe";

export type AppPresence = "present" | "unknown" | "none";

/** A server install's own record under the home: written by `server install`, removed by `server uninstall`, by nothing else. */
export const SERVER_RECORD = "server-install.json";

const pathOf = (os: DaemonPlatform) => (os === "win32" ? win32 : posix);

const APP_RECORDS_MAX = 64;

/** Every app record under the home (`<home>/apps/*.json`), each read as host/world.ts reads one: a regular file, never through a link,
 *  at most APP_RECORD_MAX_BYTES, the protocol's shape. All of them, not only each program's newest: an older record may name a copy that
 *  is still installed. `unreadable`: how many files there could not be read as one (a link, too large, not the shape, past the count
 *  read): each says nothing about whether its app is installed, so the login start keeps the item. */
export function appRecords(home: string): { records: AppInstallRecord[]; unreadable: number } {
  let names: string[];
  try { names = readdirSync(join(home, APP_RECORDS_DIR)).filter((n) => n.endsWith(".json")); } catch { return { records: [], unreadable: 0 }; }
  const records: AppInstallRecord[] = [];
  let unreadable = Math.max(0, names.length - APP_RECORDS_MAX);
  for (const name of names.slice(0, APP_RECORDS_MAX)) {
    let fd: number;
    try { fd = openSync(join(home, APP_RECORDS_DIR, name), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)); } catch { unreadable++; continue; }
    try {
      const st = fstatSync(fd);
      if (!st.isFile() || st.size > APP_RECORD_MAX_BYTES) { unreadable++; continue; }
      const buf = Buffer.alloc(st.size);
      const n = readSync(fd, buf, 0, st.size, 0);
      const parsed = AppInstallRecord.safeParse(JSON.parse(buf.subarray(0, n).toString("utf8")));
      if (!parsed.success) unreadable++;
      else if (parsed.data.program === "code" || parsed.data.program === "moss") records.push(parsed.data);
    } catch {
      unreadable++;
    } finally {
      closeSync(fd);
    }
  }
  return { records, unreadable };
}

/** Linux: a path inside an AppImage's own mount (its runtime mounts the image at a `.mount_<name>` folder while it runs): such a record
 *  names where a running AppImage was, not where it is installed, so its absence says nothing. */
export function inAppImageMount(path: string): boolean {
  return path.split("/").some((part) => part.startsWith(".mount_"));
}

/** The executable that says a recorded app is still there: macOS the bundle's Info.plist; Linux the app's binary in its folder, or the
 *  AppImage file itself; Windows the app's .exe in its install folder. */
export function recordedAppExecutable(rec: Pick<AppInstallRecord, "program" | "bundlePath">, os: DaemonPlatform): string {
  const p = pathOf(os);
  if (os === "darwin") return p.join(rec.bundlePath, "Contents", "Info.plist");
  if (os === "linux") return isAppImage(rec.bundlePath) ? rec.bundlePath : p.join(rec.bundlePath, rec.program === "moss" ? "moss-app" : "moss-code");
  return p.join(rec.bundlePath, rec.program === "moss" ? "MOSS.exe" : "MOSS Code.exe");
}

/** The apps' fixed install places (their executables): macOS /Applications and ~/Applications; Linux the packages' /opt folders; Windows
 *  the per-user installers' folders under %LOCALAPPDATA%\Programs. */
export function fixedAppExecutables(os: DaemonPlatform, userHome: string, env: Record<string, string | undefined> = process.env): string[] {
  if (os === "darwin") {
    return ["/Applications", posix.join(userHome, "Applications")].flatMap((dir) => ["MOSS Code.app", "MOSS.app"].map((app) => posix.join(dir, app, "Contents", "Info.plist")));
  }
  if (os === "linux") return ["/opt/moss-code/moss-code", "/opt/moss/moss-app"];
  const local = env.LOCALAPPDATA !== undefined && env.LOCALAPPDATA !== "" ? env.LOCALAPPDATA : win32.join(userHome, "AppData", "Local");
  return [win32.join(local, "Programs", "@waifucavemoss-desktop", "MOSS Code.exe"), win32.join(local, "Programs", "@waifucavemoss-moss", "MOSS.exe")];
}

export interface PresenceDeps {
  exists(path: string): boolean;
  userHome: string;
  env: Record<string, string | undefined>;
}

/** Whether a MOSS app is installed: see the file's head. `why` names what decided it, for the one log line. */
export function appPresence(home: string, os: DaemonPlatform, d: PresenceDeps): { presence: AppPresence; why: string } {
  const p = pathOf(os);
  const { records, unreadable } = appRecords(home);
  for (const rec of records) {
    const exe = recordedAppExecutable(rec, os);
    if (d.exists(exe)) return { presence: "present", why: `${rec.program}'s record: ${exe}` };
  }
  for (const exe of fixedAppExecutables(os, d.userHome, d.env)) {
    if (d.exists(exe)) return { presence: "present", why: exe };
  }
  if (unreadable > 0) return { presence: "unknown", why: `${unreadable} app record(s) under ${join(home, APP_RECORDS_DIR)} could not be read` };
  for (const rec of records) {
    if (os === "linux" && inAppImageMount(rec.bundlePath)) return { presence: "unknown", why: `${rec.bundlePath} is an AppImage's mount, not where it is installed` };
    const parent = p.dirname(rec.bundlePath);
    if (!d.exists(rec.bundlePath) && !d.exists(parent)) return { presence: "unknown", why: `${rec.bundlePath}'s folder ${parent} is not there` };
  }
  return { presence: "none", why: records.length === 0 ? "no app record and no app at its install place" : `${records.map((r) => r.bundlePath).join(", ")} gone and no app at its install place` };
}

/** Whether this home is a server install's (never an app's): its own record, or the marker `server install` wrote. */
export function isServerHome(home: string): boolean {
  try {
    if (lstatSync(join(home, SERVER_RECORD)).isFile()) return true;
  } catch {
    // none
  }
  return readInstallMarker(home)?.kind === "server";
}

/** Linux: where an AppImage's app copies the engine out to (app-release's `copyOutOfAppImage`), which an older login item names. */
export function appImageEngineCopy(env: Record<string, string | undefined>, userHome: string): string {
  const dataHome = env.XDG_DATA_HOME !== undefined && env.XDG_DATA_HOME !== "" ? env.XDG_DATA_HOME : posix.join(userHome, ".local", "share");
  return posix.join(dataHome, "moss", "bin", "moss-core");
}

/** Whether the login start's app check applies to this run: the dist profile on its default home, a compiled binary (not a source run
 *  under Bun, not a test-marked build), running as the home's engine copy or an AppImage's copied-out one. */
export function loginCheckApplies(o: {
  os: DaemonPlatform;
  profile: MossProfile;
  home: string;
  defaultHome: boolean;
  execPath: string;
  testBuild: boolean;
  env: Record<string, string | undefined>;
  userHome: string;
  realpath?: (p: string) => string;
}): boolean {
  if (o.profile !== "dist" || !o.defaultHome || o.testBuild) return false;
  if (/[\\/]bun(\.exe)?$/i.test(o.execPath)) return false;
  const real = (path: string): string | undefined => { try { return (o.realpath ?? realpathSync)(path); } catch { return undefined; } };
  const norm = (path: string | undefined): string | undefined => (path === undefined ? undefined : o.os === "win32" ? path.toLowerCase() : path);
  const self = norm(real(o.execPath));
  if (self === undefined) return false;
  const copies = [engineBinaryPath(o.home, o.os), ...(o.os === "linux" ? [appImageEngineCopy(o.env, o.userHome)] : [])];
  return copies.some((c) => norm(real(c)) === self);
}
