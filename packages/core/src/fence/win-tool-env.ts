// Windows: the person's installed tools for a fenced command (lane PW, the controller's release blocker: a pool command
// found no tool by name). The engine runs as the person; at each command it reads the person's MACHINE and USER
// environment from the registry (not the PATH the daemon started with, so a tool installed an hour ago is found):
//  - PATH: the machine `Path`, then the user `Path`, variables expanded, entries that don't exist and duplicates
//    dropped; it goes AFTER the fixed Git and System32 folders (`winChildEnv`), and an entry that is one of the
//    command's write roots or lies inside one is never on it (a command could plant a program there for the next);
//  - PATHEXT as the machine has it;
//  - a fixed list of tool-home variables (`TOOL_HOME_VARS`), each only when its value is a folder that exists. Never
//    the whole environment: user variables are where people keep API keys;
//  - RUSTUP_HOME at the person's `.rustup` (read only: the rustup proxies in `.cargo\bin` find their toolchains there).
//    CARGO_HOME stays the command's own (the person's `.cargo` holds credentials).
// The same PATH read feeds the bot sandbox's PATH folders (`hostPathFolders`), so what is on a command's PATH and what
// is write-denied by name agree.
import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { win32 } from "node:path";
import { pathWithin } from "./fold";

/** One registry value of an environment key. */
export interface RegValue { readonly name: string; readonly type: string; readonly data: string }

/** The person's machine and user environment as stored (names upper-cased as keys). */
export interface PersonEnv { readonly machine: ReadonlyMap<string, RegValue>; readonly user: ReadonlyMap<string, RegValue> }

/** The tool-home variables a command gets when the machine or the person has them, each only when its value is a folder
 *  that exists. From what the runner image and the common installers set: a JDK, Go, .NET, the Android SDK and NDK,
 *  nvm-windows, pnpm, Scoop, Chocolatey, vcpkg, pyenv-win, Conda, Gradle, Maven, Volta, Deno, Bun. Not GOPATH (its
 *  module cache would be the person's), not CARGO_HOME (the person's `.cargo` holds credentials), not any *_TOKEN or
 *  *_KEY: none of these is a secret's place. */
export const TOOL_HOME_VARS: readonly string[] = [
  "JAVA_HOME", "GOROOT", "DOTNET_ROOT", "ANDROID_HOME", "ANDROID_SDK_ROOT", "ANDROID_NDK_HOME", "ANDROID_NDK_ROOT",
  "NVM_HOME", "NVM_SYMLINK", "PNPM_HOME", "SCOOP", "SCOOP_GLOBAL", "ChocolateyInstall", "VCPKG_ROOT",
  "VCPKG_INSTALLATION_ROOT", "PYENV", "PYENV_ROOT", "PYENV_HOME", "CONDA", "GRADLE_HOME", "MAVEN_HOME", "M2_HOME",
  "VOLTA_HOME", "DENO_INSTALL", "BUN_INSTALL",
];

const MACHINE_KEY = "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment";
const USER_KEY = "HKCU\\Environment";

/** `reg query <key>`'s values, or null when it can't be read. */
export function parseRegQuery(stdout: string): RegValue[] {
  const out: RegValue[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const m = /^\s{2,}(.+?)\s{2,}(REG_[A-Z_]+)\s{2,}(.*)$/.exec(line) ?? /^\s{2,}(.+?)\s{2,}(REG_[A-Z_]+)\s*$/.exec(line);
    if (m === null) continue;
    out.push({ name: m[1]!.trim(), type: m[2]!, data: (m[3] ?? "").trim() });
  }
  return out;
}

/** The person's machine and user environment from the registry (the engine runs as the person), by `reg.exe` at its
 *  full System32 path, arguments as argv. Null when either key can't be read, or off Windows. */
export function readPersonEnv(systemRoot: string, o: { query?: (key: string) => string | null } = {}): PersonEnv | null {
  const query = o.query ?? ((key: string) => {
    if (process.platform !== "win32") return null;
    const r = spawnSync(win32.join(systemRoot, "System32", "reg.exe"), ["query", key], { encoding: "utf8", windowsHide: true, timeout: 15_000 });
    return r.status === 0 ? r.stdout : null;
  });
  const m = query(MACHINE_KEY);
  if (m === null) return null;
  // A user with no variable of their own has the key all the same; unreadable, the machine's alone.
  const u = query(USER_KEY) ?? "";
  const byName = (vals: RegValue[]) => new Map(vals.map((v) => [v.name.toUpperCase(), v] as const));
  return { machine: byName(parseRegQuery(m)), user: byName(parseRegQuery(u)) };
}

/** `%NAME%` expanded from the person's user, then machine, then the engine's own environment (its USERPROFILE is the
 *  person's); a name found nowhere is left as written. */
export function expandEnv(value: string, env: PersonEnv, processEnv: Record<string, string | undefined> = process.env): string {
  const proc = new Map(Object.entries(processEnv).map(([k, v]) => [k.toUpperCase(), v] as const));
  return value.replace(/%([^%\r\n]+)%/g, (whole, name: string) => {
    const k = name.toUpperCase();
    return env.user.get(k)?.data ?? env.machine.get(k)?.data ?? proc.get(k) ?? whole;
  });
}

const isFolder = (p: string) => { try { return statSync(p).isDirectory(); } catch { return false; } };
const fold = (p: string) => win32.normalize(p).replace(/[\\/]+$/, "").toLowerCase();

/** The person's PATH folders: the machine `Path`, then the user `Path`, expanded, each a folder that exists, without
 *  duplicates. */
export function personPathFolders(env: PersonEnv, o: { exists?: (p: string) => boolean; processEnv?: Record<string, string | undefined> } = {}): string[] {
  const exists = o.exists ?? isFolder;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const v of [env.machine.get("PATH"), env.user.get("PATH")]) {
    if (v === undefined) continue;
    for (const raw of expandEnv(v.data, env, o.processEnv).split(";")) {
      const e = raw.trim().replace(/^"(.*)"$/, "$1");
      if (e === "" || !win32.isAbsolute(e)) continue;
      const k = fold(e);
      if (seen.has(k) || !exists(e)) continue;
      seen.add(k);
      out.push(win32.normalize(e).replace(/[\\/]+$/, "") || e);
    }
  }
  return out;
}

/** The person's PATH as one value (machine, then user, expanded and checked), or undefined when the registry can't be
 *  read (`hostPathFolders` then falls back to the daemon's own). */
export function personPathValue(systemRoot = process.env.SystemRoot ?? "C:\\Windows"): string | undefined {
  const env = readPersonEnv(systemRoot);
  return env === null ? undefined : personPathFolders(env).join(";");
}

/** What a fenced command adds to its fixed environment from the person's: the PATH tail (minus every entry at or inside
 *  one of `writeRoots`), PATHEXT, the tool homes and RUSTUP_HOME. */
export interface ChildToolEnv { readonly path: readonly string[]; readonly pathext?: string; readonly vars: Readonly<Record<string, string>> }

export function childToolEnv(env: PersonEnv | null, o: { home: string; writeRoots: readonly string[]; exists?: (p: string) => boolean; processEnv?: Record<string, string | undefined> }): ChildToolEnv {
  if (env === null) return { path: [], vars: {} };
  const exists = o.exists ?? isFolder;
  const inRoot = (p: string) => o.writeRoots.some((r) => pathWithin(p, r, "windows"));
  const path = personPathFolders(env, { exists, ...(o.processEnv ? { processEnv: o.processEnv } : {}) }).filter((p) => !inRoot(p));
  const pathextRaw = env.machine.get("PATHEXT")?.data;
  const pathext = pathextRaw === undefined ? undefined : expandEnv(pathextRaw, env, o.processEnv);
  const vars: Record<string, string> = {};
  for (const name of TOOL_HOME_VARS) {
    const v = env.user.get(name.toUpperCase()) ?? env.machine.get(name.toUpperCase());
    if (v === undefined) continue;
    const value = expandEnv(v.data, env, o.processEnv).trim();
    if (value === "" || !win32.isAbsolute(value) || !exists(value) || inRoot(value)) continue;
    vars[name] = value;
  }
  const rustupSet = env.user.get("RUSTUP_HOME") ?? env.machine.get("RUSTUP_HOME");
  const rustup = rustupSet === undefined ? win32.join(o.home, ".rustup") : expandEnv(rustupSet.data, env, o.processEnv).trim();
  if (rustup !== "" && win32.isAbsolute(rustup) && exists(rustup) && !inRoot(rustup)) vars.RUSTUP_HOME = rustup;
  return { path, ...(pathext === undefined || pathext === "" ? {} : { pathext }), vars };
}

/** The person's tool homes that lie under their home (the `TOOL_HOME_VARS` set in the registry, and RUSTUP_HOME, or
 *  `~\.rustup` when unset), each an existing folder: never a write root, nor inside one (as the home's PATH folders).
 *  What runs from them runs for the person too (rustup's toolchains, a JDK, an SDK), and `childToolEnv` passes a tool
 *  home on only when it lies in no write root: at the fully automatic level `.rustup` was a root, so a command's
 *  RUSTUP_HOME was its per-command folder and `cargo` by name found no toolchain. */
export function toolHomeFolders(env: PersonEnv | null, home: string, o: { exists?: (p: string) => boolean; processEnv?: Record<string, string | undefined> } = {}): string[] {
  if (env === null) return [];
  const exists = o.exists ?? isFolder;
  const out: string[] = [];
  const add = (value: string) => {
    const v = value.trim();
    if (v === "" || !win32.isAbsolute(v) || !exists(v) || !pathWithin(v, home, "windows") || fold(v) === fold(home)) return;
    if (!out.some((x) => fold(x) === fold(v))) out.push(v);
  };
  for (const name of TOOL_HOME_VARS) {
    const v = env.user.get(name.toUpperCase()) ?? env.machine.get(name.toUpperCase());
    if (v !== undefined) add(expandEnv(v.data, env, o.processEnv));
  }
  const rustupSet = env.user.get("RUSTUP_HOME") ?? env.machine.get("RUSTUP_HOME");
  add(rustupSet === undefined ? win32.join(home, ".rustup") : expandEnv(rustupSet.data, env, o.processEnv));
  return out;
}

/** The person's PATH folders that lie under their home (never a write root, never inside one, write-denied by name). */
export function homePathFolders(folders: readonly string[], home: string): string[] {
  return folders.filter((f) => pathWithin(f, home, "windows") && fold(f) !== fold(home));
}
