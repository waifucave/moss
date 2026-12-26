// Where Git for Windows' bash is, for the two doors that run a line in it: a bot's Bash under the fence
// (`windowsShells`, win-fenced.ts) and a hook's command (`windowsHookShell`, spawn.ts). ONE lookup, never through the
// PATH (which a command could change). In order:
//   1. the setting `gitBashPath` (settings.json: bash.exe itself, or the Git for Windows folder), read live;
//   2. the two standard installs, `%ProgramFiles%\Git` (all users) and `%LOCALAPPDATA%\Programs\Git` (this user);
//   3. the install folder Git for Windows' installer records in the registry (`HKLM\SOFTWARE\GitForWindows`, the 32-bit
//      view of it, then `HKCU\Software\GitForWindows`: `InstallPath`);
//   4. Scoop's `apps\git\current` (`%SCOOP%`, else `%USERPROFILE%\scoop`; `%SCOOP_GLOBAL%`, else `%ProgramData%\scoop`).
// A place that holds no `bin\bash.exe` is passed over, so a stale setting or registry entry never hides a working install.
// Only Windows reads any of this; elsewhere nothing here is called.
import { programAnswer } from "../platform/program-answer";
import { existsSync, statSync } from "node:fs";
import { access } from "node:fs/promises";
import { join, win32 } from "node:path";
import { blocking } from "../loop-watch";
import { registryValue } from "../platform/win-registry";

/** What the lookup reads besides the environment: tests give their own. */
export interface GitBashSources {
  /** The setting's value (`gitBashPath`), when the person set one. */
  setting(): string | undefined;
  /** The install folders the registry names, in order. */
  registry(): string[];
}

/** An injected environment is a test's whole world, and so is any computer but Windows: no registry and no settings file are read for it. */
export const NO_GIT_BASH_SOURCES: GitBashSources = { setting: () => undefined, registry: () => [] };

// ── the setting, read live ────────────────────────────────────────────────────────────────────────────────────────
// `<MOSS home>/settings.json`, read again whenever the file changes (never a boot snapshot: no setting needs a restart).
// A file that doesn't parse keeps the last good value.
let settingMemo: { key: string; value: string | undefined } | undefined;

function liveSetting(home?: string): string | undefined {
  try {
    const { resolveMossHome } = require("../moss-dir") as typeof import("../moss-dir");
    const { loadSettings, gitBashPathFrom } = require("../settings") as typeof import("../settings");
    const file = join(home ?? resolveMossHome(), "settings.json");
    let st;
    try { st = statSync(file); } catch { settingMemo = { key: "missing", value: undefined }; return undefined; }
    const key = `${file}:${st.mtimeMs}:${st.size}`;
    if (settingMemo?.key === key) return settingMemo.value;
    const value = gitBashPathFrom(loadSettings(file));
    settingMemo = { key, value };
    return value;
  } catch {
    return settingMemo?.value;
  }
}

// ── the registry ──────────────────────────────────────────────────────────────────────────────────────────────────
/** `InstallPath` from `reg query` text: `    InstallPath    REG_SZ    C:\Program Files\Git`. */
export function installPathOf(regOutput: string): string | undefined {
  const m = /^\s*InstallPath\s+REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/im.exec(regOutput);
  return m?.[1];
}

const REGISTRY_KEYS: ReadonlyArray<readonly [root: "HKLM" | "HKCU", view: "64" | "32" | undefined]> = [
  ["HKLM", "64"],
  ["HKLM", "32"],
  ["HKCU", undefined],
];
const GIT_KEY = "SOFTWARE\\GitForWindows";
const REGISTRY_TTL_MS = 30_000;
let registryMemo: { at: number; paths: string[] } | undefined;

function liveRegistry(): string[] {
  if (registryMemo !== undefined && Date.now() - registryMemo.at < REGISTRY_TTL_MS) return registryMemo.paths;
  const paths: string[] = [];
  const reg = win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "reg.exe");
  for (const [root, view] of REGISTRY_KEYS) {
    try {
      const known = registryValue(root, GIT_KEY, "InstallPath", view);
      if (known !== undefined) { if (known !== null && known !== "" && !paths.includes(known)) paths.push(known); continue; }
      const r = blocking("reg query (child process)", () => programAnswer(reg, ["query", `${root}\\${GIT_KEY}`, "/v", "InstallPath", ...(view === undefined ? [] : [`/reg:${view}`])], { limitMs: 5_000 }));
      if (r.code !== 0) continue;
      const p = installPathOf(r.stdout);
      if (p !== undefined && !paths.includes(p)) paths.push(p);
    } catch { /* no registry to ask: the other places answer */ }
  }
  registryMemo = { at: Date.now(), paths };
  return paths;
}

/** The sources of this computer (the registry and the setting file of `home`, the home the daemon was started with where the
 *  caller has it; else the process's own, `MOSS_HOME` or `~/.moss`). */
export function gitBashSourcesFor(home?: string): GitBashSources {
  return { setting: () => liveSetting(home), registry: liveRegistry };
}

/** The sources of this computer, with the process's own MOSS home: what a call with the process's own environment reads. */
export const LIVE_GIT_BASH_SOURCES: GitBashSources = gitBashSourcesFor();

// ── what was there at the last look ──
// Whether a shell's file is there hardly ever changes while the engine runs, and asking can wait for seconds while Windows holds the disk (the engine's main thread
// stood still for 8.1 s in it). So the answer is the last look's, with a new look beside it off the main thread; a command that really starts looks anew first
// (`lookAtShells`), off the main thread too.
const lastLook = new Map<string, { began: number; is: boolean }>();
const looking = new Map<string, number>();
let lookNo = 0;

/** Looks whether `path` is there, off the main thread, and keeps the answer, unless a look that began after it has answered already. */
async function lookAt(path: string, there: (path: string) => Promise<boolean> = onDisk): Promise<void> {
  const began = ++lookNo;
  looking.set(path, (looking.get(path) ?? 0) + 1);
  try {
    const is = await there(path);
    if (began > (lastLook.get(path)?.began ?? 0)) lastLook.set(path, { began, is });
  } finally {
    const left = looking.get(path)! - 1;
    if (left === 0) looking.delete(path); else looking.set(path, left);
  }
}
const onDisk = (path: string): Promise<boolean> => access(path).then(() => true, () => false);

/** Whether `path` is there, as the last look found it; a new look goes beside the answer (one at a time). Only a path never looked at is asked in place. */
export function thereAtLastLook(path: string, there?: (path: string) => Promise<boolean>): boolean {
  const known = lastLook.get(path);
  if (known === undefined) { const is = existsSync(path); lastLook.set(path, { began: ++lookNo, is }); return is; }
  if (!looking.has(path)) void lookAt(path, there);
  return known.is;
}

/** Every place a shell may be in (`findGitBash`'s, and Windows PowerShell's), looked at anew off the main thread: a command's start waits for it, and
 *  never takes the answer of a look that began before it. */
export async function lookAtShells(env: Readonly<Record<string, string | undefined>>, sources: GitBashSources, there?: (path: string) => Promise<boolean>): Promise<void> {
  const places: string[] = [];
  findGitBash(env, (p) => { places.push(p); return false; }, sources);
  const ps = powershellPath(env);
  if (ps !== null) places.push(ps);
  await Promise.all(places.map((p) => lookAt(p, there)));
}

/** `lookAtShells` for a command this process starts on Windows; at once elsewhere, where neither shell is looked for. */
export function lookAtShellsHere(home?: string): Promise<void> {
  return process.platform === "win32" ? lookAtShells(process.env, gitBashSourcesFor(home)) : Promise.resolve();
}

/** Windows PowerShell in System32, never found through PATH. */
export function powershellPath(env: Readonly<Record<string, string | undefined>>): string | null {
  return env.SystemRoot ? win32.join(env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe") : null;
}

// ── the lookup ────────────────────────────────────────────────────────────────────────────────────────────────────
/** `bash.exe` of a place named as a file or as Git's folder: the file itself when it is named `bash.exe`, else the folder's
 *  `bin\bash.exe`. Either way it sits in a `bin` folder of an install folder that is not a drive's root: the fence reads
 *  the install folder (two levels up) for the shell's own files, so a lone `bash.exe` never names a whole drive. */
function bashAt(place: string, exists: (p: string) => boolean): string | undefined {
  const p = place.replace(/^"(.*)"$/, "$1");
  if (!win32.isAbsolute(p)) return undefined;
  const at = win32.basename(p).toLowerCase() === "bash.exe" ? win32.normalize(p) : win32.join(p, "bin", "bash.exe");
  const install = win32.dirname(win32.dirname(at));
  if (win32.basename(win32.dirname(at)).toLowerCase() !== "bin" || install === win32.parse(at).root) return undefined;
  return exists(at) ? at : undefined;
}

/** Where Git for Windows' bash is (see the top of this file), or null. `env` is what `%ProgramFiles%` and the rest are read from. */
export function findGitBash(
  env: Readonly<Record<string, string | undefined>> = process.env,
  exists: (path: string) => boolean = thereAtLastLook,
  sources: GitBashSources = env === process.env && process.platform === "win32" ? LIVE_GIT_BASH_SOURCES : NO_GIT_BASH_SOURCES,
): string | null {
  // The setting comes read by `gitBashPathFrom` (settings.ts, the one reader: trimmed, blank is unset).
  const set = (() => { try { return sources.setting(); } catch { return undefined; } })();
  const standard = [env.ProgramFiles && win32.join(env.ProgramFiles, "Git"), env.LOCALAPPDATA && win32.join(env.LOCALAPPDATA, "Programs", "Git")];
  const scoop = (root: string | undefined) => (root ? win32.join(root, "apps", "git", "current") : undefined);
  const scoopPlaces = [
    scoop(env.SCOOP || (env.USERPROFILE ? win32.join(env.USERPROFILE, "scoop") : undefined)),
    scoop(env.SCOOP_GLOBAL || (env.ProgramData ? win32.join(env.ProgramData, "scoop") : undefined)),
  ];
  const registry = (() => { try { return sources.registry(); } catch { return []; } })();
  for (const place of [set, ...standard, ...registry, ...scoopPlaces]) {
    if (typeof place !== "string" || place === "") continue;
    const at = bashAt(place, exists);
    if (at !== undefined) return at;
  }
  return null;
}

/** Whether `findGitBash` finds Git Bash, with the files it looks for checked asynchronously (the engine's main thread never waits on a
 *  folder): the places it would look at are listed first, then checked, then the lookup runs again on what is there. */
export async function gitBashInstalled(mossHome: string): Promise<boolean> {
  // The setting and the registry are read once for both lookups (the registry's answer is the fence's own, kept for a while).
  const live = gitBashSourcesFor(mossHome);
  const setting = (() => { try { return live.setting(); } catch { return undefined; } })();
  const registry = (() => { try { return live.registry(); } catch { return []; } })();
  const sources = { setting: () => setting, registry: () => registry };
  await lookAtShells(process.env, sources);
  return findGitBash(process.env, undefined, sources) !== null;
}
