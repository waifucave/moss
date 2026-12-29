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
import { existsSync, statSync } from "node:fs";
import { stat } from "node:fs/promises";
import { win32 } from "node:path";
import { programAnswer } from "../platform/program-answer";
import { pathWithin } from "./fold";
import { blocking } from "../loop-watch";
import { runHelper } from "./win-profile";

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

// `reg.exe` writes its text in the console's code page when its output is piped, not UTF-8: a value with a letter outside
// ASCII (`C:\Users\José\bin` on the PATH) comes back garbled, the folder "doesn't exist" and is dropped from a command's PATH.
// When `reg.exe`'s text holds anything outside ASCII, the two keys are read again by Windows PowerShell, which prints
// every name and value as base64 of its UTF-8 (ASCII text, so no code page can touch it). Only then: the common case stays
// the fast `reg.exe` read.
const NON_ASCII = /[^\x00-\x7f]/;

const REG_EXACT_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$u = [Text.Encoding]::UTF8",
  "function B([string]$s) { [Convert]::ToBase64String($u.GetBytes($s)) }",
  "foreach ($e in @(@('M', [Microsoft.Win32.Registry]::LocalMachine, 'SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'), @('U', [Microsoft.Win32.Registry]::CurrentUser, 'Environment'))) {",
  "  $k = $e[1].OpenSubKey($e[2])",
  "  if ($null -eq $k) { continue }",
  "  foreach ($n in $k.GetValueNames()) {",
  "    $kind = $k.GetValueKind($n).ToString()",
  "    if ($kind -ne 'String' -and $kind -ne 'ExpandString') { continue }",
  "    $v = [string]$k.GetValue($n, '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)",
  "    Write-Output ($e[0] + ' ' + (B $n) + ' ' + $kind + ' ' + (B $v))",
  "  }",
  "}",
].join("\n");

/** The argv that reads both environment keys exactly (see above). */
export function regExactArgs(systemRoot: string): string[] {
  return [win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
    "-EncodedCommand", Buffer.from(REG_EXACT_SCRIPT, "utf16le").toString("base64")];
}

/** The values `regExactArgs`'s output holds (`M|U <base64 name> String|ExpandString <base64 value>`, a line each); null when it holds no machine value (the read failed). */
export function parseRegExact(stdout: string): { machine: RegValue[]; user: RegValue[] } | null {
  const machine: RegValue[] = [];
  const user: RegValue[] = [];
  const text = (b64: string) => Buffer.from(b64, "base64").toString("utf8");
  for (const line of stdout.split(/\r?\n/)) {
    const m = /^([MU]) ([A-Za-z0-9+/=]*) (String|ExpandString) ([A-Za-z0-9+/=]*)\s*$/.exec(line);
    if (m === null) continue;
    (m[1] === "M" ? machine : user).push({ name: text(m[2]!), type: m[3] === "String" ? "REG_SZ" : "REG_EXPAND_SZ", data: text(m[4]!) });
  }
  return machine.length === 0 ? null : { machine, user };
}

/** The person's machine and user environment from the registry (the engine runs as the person), by `reg.exe` at its
 *  full System32 path, arguments as argv. Null when either key can't be read, or off Windows. */
export function readPersonEnv(systemRoot: string, o: { query?: (key: string) => string | null; exact?: () => { machine: RegValue[]; user: RegValue[] } | null } = {}): PersonEnv | null {
  const query = o.query ?? ((key: string) => {
    if (process.platform !== "win32") return null;
    const r = blocking("reg query (child process)", () => programAnswer(win32.join(systemRoot, "System32", "reg.exe"), ["query", key], { limitMs: 15_000 }));
    return r.code === 0 ? r.stdout : null;
  });
  const m = query(MACHINE_KEY);
  if (m === null) return null;
  // A user with no variable of their own has the key all the same; unreadable, the machine's alone.
  const u = query(USER_KEY) ?? "";
  const byName = (vals: readonly RegValue[]) => new Map(vals.map((v) => [v.name.toUpperCase(), v] as const));
  if (NON_ASCII.test(m) || NON_ASCII.test(u)) {
    const exact = (o.exact ?? (() => {
      if (process.platform !== "win32") return null;
      const [exe, ...args] = regExactArgs(systemRoot);
      const r = blocking("reg query, exact values (child process)", () => programAnswer(exe!, args, { limitMs: 30_000 }));
      return r.code === 0 ? parseRegExact(r.stdout) : null;
    }))();
    if (exact !== null) return { machine: byName(exact.machine), user: byName(exact.user) };
  }
  return { machine: byName(parseRegQuery(m)), user: byName(parseRegQuery(u)) };
}

/** One run of a program, awaited (never on the engine's event loop): argv, a bound. */
export type ToolExec = (argv: readonly string[], o?: { timeoutMs?: number }) => Promise<{ code: number; stdout: string; stderr: string }>;
/** The default: Bun's own spawn, killed at its bound. */
const spawnExec: ToolExec = async (argv, o = {}) => {
  if (process.platform === "win32") return runHelper(argv, { timeoutMs: o.timeoutMs ?? 15_000 });
  const p = Bun.spawn([...argv], { stdout: "pipe", stderr: "pipe", stdin: "ignore", windowsHide: true });
  const timer = setTimeout(() => { try { p.kill(); } catch { /* gone */ } }, o.timeoutMs ?? 15_000);
  try {
    const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { code, stdout, stderr };
  } finally { clearTimeout(timer); }
};

/** The person's environment as one command reads it (the reviewer's should-fix 3): both keys read by `reg.exe`
 *  awaited, never on the engine's event loop, and every folder they name (the PATH entries, the tool homes) checked
 *  with an awaited stat, each bounded (`statBoundMs`): an entry that doesn't answer in time (a UNC share that hangs)
 *  counts as absent and is named once in the log. `exists` answers from those checks only. */
export interface PersonEnvNow { readonly env: PersonEnv | null; readonly exists: (p: string) => boolean; readonly ms: number; readonly cached: boolean }
const lateNamed = new Set<string>();
/** The person's home for the shared read when its asker named none: the engine's own profile. */
function personHome(processEnv: Record<string, string | undefined> = process.env): string | undefined {
  const h = processEnv.USERPROFILE ?? processEnv.HOME;
  return h !== undefined && win32.isAbsolute(h) ? h : undefined;
}

/** The tools' own folders under the home, held whether or not a variable names them (the coordinator's ruling on run
 *  46657704509: `~\.dotnet` was a write root because DOTNET_ROOT wasn't set): a command never writes where the person's
 *  toolchains, SDKs, version managers and dependency stores live. A Windows command has its own profile, so none of
 *  these is its own cache. `go/pkg`, not `go`: the module and build caches, while `~\go\src` may hold projects. */
export const WELL_KNOWN_TOOL_HOMES: readonly string[] = [
  ".rustup", ".cargo", ".dotnet", ".bun", ".nvm", ".pyenv", ".volta", ".deno", ".jdks", ".sdkman", ".gradle", ".m2",
  ".nuget", ".conda", ".pnpm-store", "go/pkg", "scoop", "anaconda3", "miniconda3",
];

export async function readPersonEnvNow(o: { systemRoot: string; home?: string; exec?: ToolExec; statBoundMs?: number; isFolder?: (p: string) => Promise<boolean>; log?: (line: string) => void; processEnv?: Record<string, string | undefined> }): Promise<PersonEnvNow> {
  const t0 = Date.now();
  if (process.platform !== "win32" && o.exec === undefined) return { env: null, exists: () => false, ms: 0, cached: false };
  const exec = o.exec ?? spawnExec;
  const reg = win32.join(o.systemRoot, "System32", "reg.exe");
  const q = async (key: string) => { try { const r = await exec([reg, "query", key], { timeoutMs: 15_000 }); return r.code === 0 ? r.stdout : null; } catch { return null; } };
  const [m, u] = await Promise.all([q(MACHINE_KEY), q(USER_KEY)]);
  if (m === null) return { env: null, exists: () => false, ms: Date.now() - t0, cached: false };
  const byName = (vals: readonly RegValue[]) => new Map(vals.map((v) => [v.name.toUpperCase(), v] as const));
  // A letter outside ASCII in what `reg.exe` printed: both keys again, exactly (see `NON_ASCII`).
  const exact = NON_ASCII.test(m) || NON_ASCII.test(u ?? "")
    ? await (async () => { try { const r = await exec(regExactArgs(o.systemRoot), { timeoutMs: 30_000 }); return r.code === 0 ? parseRegExact(r.stdout) : null; } catch { return null; } })()
    : null;
  const env: PersonEnv = exact !== null ? { machine: byName(exact.machine), user: byName(exact.user) } : { machine: byName(parseRegQuery(m)), user: byName(parseRegQuery(u ?? "")) };
  // Every folder it names, checked once, together.
  const names = new Set<string>();
  const add = (x: string) => { const v = x.trim().replace(/^"(.*)"$/, "$1"); if (v !== "" && win32.isAbsolute(v)) names.add(v); };
  for (const v of [env.machine.get("PATH"), env.user.get("PATH")]) if (v !== undefined) for (const e of expandEnv(v.data, env, o.processEnv).split(";")) add(e);
  for (const name of TOOL_HOME_VARS) { const v = env.user.get(name.toUpperCase()) ?? env.machine.get(name.toUpperCase()); if (v !== undefined) add(expandEnv(v.data, env, o.processEnv)); }
  // The home's candidates whoever asks first (run 46657704509: the bot sandbox's draw, `latestPersonPathValue`, asked
  // with no home, the read was shared with the command's draw within 2 s, `.rustup` was never looked at, so it counted
  // as missing: a write root, and RUSTUP_HOME dropped).
  const home = o.home ?? personHome(o.processEnv);
  const rustup = env.user.get("RUSTUP_HOME") ?? env.machine.get("RUSTUP_HOME");
  if (rustup !== undefined) add(expandEnv(rustup.data, env, o.processEnv));
  if (home !== undefined) { add(win32.join(home, ".rustup")); for (const n of WELL_KNOWN_TOOL_HOMES) add(win32.join(home, ...n.split("/"))); }
  // The person's dependency stores (`childStoreEnv`), checked with the rest.
  if (home !== undefined) for (const p of Object.values(storeCandidates(env, home, o.processEnv))) add(p);
  const isDir = o.isFolder ?? (async (p: string) => { try { return (await stat(p)).isDirectory(); } catch { return false; } });
  const bound = o.statBoundMs ?? 2_000;
  const existing = new Set<string>();
  await Promise.all([...names].map(async (p) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((done) => { timer = setTimeout(() => done("late"), bound); });
    const r = await Promise.race([isDir(p), late]).finally(() => clearTimeout(timer));
    if (r === "late") { if (!lateNamed.has(fold(p))) { lateNamed.add(fold(p)); o.log?.(`[win-fence] the person's PATH or tool folder ${p} didn't answer within ${bound} ms: left out`); } return; }
    if (r) existing.add(fold(p));
  }));
  return { env, exists: (p) => existing.has(fold(p)), ms: Date.now() - t0, cached: false };
}

/** The person's environment for this command: one read shared by every caller within `PERSON_ENV_FRESH_MS` (the
 *  command's draw, its child's environment, the bot sandbox's PATH folders), concurrent asks joining the read in
 *  flight. */
const PERSON_ENV_FRESH_MS = 2_000;
let personLatest: { at: number; value: PersonEnvNow } | undefined;
let personPending: Promise<PersonEnvNow> | undefined;
export function personEnvNow(o: Parameters<typeof readPersonEnvNow>[0]): Promise<PersonEnvNow> {
  if (personLatest !== undefined && Date.now() - personLatest.at < PERSON_ENV_FRESH_MS) return Promise.resolve({ ...personLatest.value, cached: true });
  personPending ??= readPersonEnvNow(o).then((value) => { personLatest = { at: Date.now(), value }; return value; }).finally(() => { personPending = undefined; });
  return personPending;
}
/** The person's PATH as one value from the latest read, without waiting (the bot sandbox's draw is synchronous); a read
 *  is started when it is stale. Undefined until a read has answered: the caller then judges by the engine's own. */
export function latestPersonPathValue(systemRoot = process.env.SystemRoot ?? "C:\\Windows"): string | undefined {
  if (personLatest === undefined || Date.now() - personLatest.at >= PERSON_ENV_FRESH_MS) void personEnvNow({ systemRoot }).catch(() => undefined);
  const v = personLatest?.value;
  return v === undefined || v.env === null ? undefined : personPathFolders(v.env, { exists: v.exists }).join(";");
}
/** The person's tool homes from the latest read, wherever they are (`toolHomeFolders` anywhere), without waiting; a
 *  read is started when it is stale. Undefined until a read has answered. */
export function latestPersonToolHomes(home: string, systemRoot = process.env.SystemRoot ?? "C:\\Windows"): string[] | undefined {
  if (personLatest === undefined || Date.now() - personLatest.at >= PERSON_ENV_FRESH_MS) void personEnvNow({ systemRoot, home }).catch(() => undefined);
  const v = personLatest?.value;
  return v === undefined || v.env === null ? undefined : toolHomeFolders(v.env, home, { exists: v.exists, anywhere: true });
}

/** The folders of the engine's own Path, for JUDGING only when the registry couldn't be read (never a command's PATH):
 *  a PATH folder at the home's top then still never becomes a write root. */
export function enginePathFolders(processEnv: Record<string, string | undefined> = process.env): string[] {
  const out: string[] = [];
  for (const raw of (processEnv.Path ?? processEnv.PATH ?? "").split(";")) {
    const e = raw.trim().replace(/^"(.*)"$/, "$1");
    if (e === "" || !win32.isAbsolute(e) || out.some((x) => fold(x) === fold(e))) continue;
    out.push(win32.normalize(e).replace(/[\\/]+$/, "") || e);
  }
  return out;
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

/** The person's dependency stores a fenced command reads (lane PW, `pw-win-deps`): each tool pointed at the person's
 *  own store READ-ONLY, by the tool's own read-only door, so a build finds what the person already fetched without a
 *  command ever writing their store (the profile read grant lets it read the home; no store is a write root). What a
 *  command fetches new goes to its own per-command folders, as before.
 *   - NuGet: NUGET_FALLBACK_PACKAGES, the person's package folder (NUGET_PACKAGES or `~\.nuget\packages`): a fallback
 *     folder is only read.
 *   - Gradle: GRADLE_RO_DEP_CACHE, the person's `caches` (GRADLE_USER_HOME or `~\.gradle`), when it holds `modules-2`.
 *     The wrapper's distribution isn't shared: a `gradlew` whose version isn't in the command's own home downloads it.
 *   - Maven 3.9 and later: MAVEN_ARGS `-Dmaven.repo.local.tail=` the person's `~\.m2\repository`, a read-only tail
 *     (left out when the path holds a space, a quote, a `%` or one of `&|^<>`: MAVEN_ARGS is split on spaces and expanded
 *     inside `mvn.cmd`). Their settings.xml stays
 *     read-denied (a secret place), so a `localRepository` it moves isn't followed.
 *   - Go: GOPROXY the person's module download cache as a file proxy (`file:///…/pkg/mod/cache/download`), then `off`:
 *     modules they fetched come from their cache into the command's own; never the person's own GOPROXY (a proxy URL can
 *     carry their credentials, `https://user:token@proxy`, and a pool account has no network to use it anyway).
 *   - Python: PYTHONUSERBASE, the person's user base (`%APPDATA%\Python`): what they installed with `--user` imports; a
 *     `pip install --user` from a command is refused there (use a virtual environment).
 *   - R: R_LIBS the command's own library first (`<run home>\R\library`, where `install.packages` writes: the first
 *     library that can be written), then the person's user library read-only behind it (theirs as set, else
 *     `%LOCALAPPDATA%\R\win-library` or `Documents\R\win-library`, `%v` for R's version); R_LIBS_USER the command's own
 *     too, so a writable `Documents` (the fully automatic level) never takes a bot's install into the person's library.
 *   - Yarn's global folder needs nothing: it is under the person's AppData, read through the profile grant, and its
 *     `bin` is on their PATH.
 *  And two redirects to the command's own folders: pnpm's store (`npm_config_store_dir`: with PNPM_HOME passed on, its
 *  store would be in the person's tool home; across drives, at the project's volume root) and bun's install cache
 *  (`BUN_INSTALL_CACHE_DIR`: with BUN_INSTALL passed on, in the person's tool home), and GOFLAGS `-modcacherw` for the
 *  command's own module cache. Never CARGO_HOME: see the runner
 *  proofs (win-path.e2e). */
export const STORE_VARS: readonly string[] = ["NUGET_FALLBACK_PACKAGES", "GRADLE_RO_DEP_CACHE", "MAVEN_ARGS", "GOPROXY", "GOFLAGS", "PYTHONUSERBASE", "R_LIBS", "R_LIBS_USER", "npm_config_store_dir", "BUN_INSTALL_CACHE_DIR"];
/** The command's own R library, in its run folder (made with it). */
export const commandRLibrary = (runHome: string): string => win32.join(runHome, "R", "library");

/** The credential files beside the stores where the person MOVED them (their own variables, resolved as the stores are):
 *  Gradle's `gradle.properties` under GRADLE_USER_HOME, Cargo's `credentials` and `credentials.toml` under CARGO_HOME, npm's
 *  global config under NPM_CONFIG_PREFIX (`etc\npmrc`) and the one `npm_config_globalconfig` names, the per-user one `npm_config_userconfig` names and pip's `PIP_CONFIG_FILE`. The default places are
 *  the secret-read list's; these are read-denied to every fenced command with them. */
export function movedStoreFiles(env: PersonEnv | null, processEnv?: Record<string, string | undefined>): { other: string[]; globalNpm: string[] } {
  const out: string[] = [];
  const globalNpm: string[] = [];
  if (env === null) return { other: out, globalNpm };
  const gradle = regValue(env, "GRADLE_USER_HOME", processEnv);
  if (gradle !== undefined && win32.isAbsolute(gradle)) out.push(win32.join(gradle, "gradle.properties"));
  const cargo = regValue(env, "CARGO_HOME", processEnv);
  if (cargo !== undefined && win32.isAbsolute(cargo)) out.push(win32.join(cargo, "credentials"), win32.join(cargo, "credentials.toml"));
  const prefix = regValue(env, "NPM_CONFIG_PREFIX", processEnv);
  if (prefix !== undefined && win32.isAbsolute(prefix)) globalNpm.push(win32.join(prefix, "etc", "npmrc"));
  const global = regValue(env, "NPM_CONFIG_GLOBALCONFIG", processEnv);
  if (global !== undefined && win32.isAbsolute(global)) globalNpm.push(win32.normalize(global));
  // npm's per-user config (`npm_config_userconfig`, the person's `.npmrc` moved) and pip's (`PIP_CONFIG_FILE`: index URLs with a token): the
  // default places are the secret-read list's, these are the same files where the person moved them.
  const user = regValue(env, "NPM_CONFIG_USERCONFIG", processEnv);
  if (user !== undefined && win32.isAbsolute(user)) out.push(win32.normalize(user));
  const pip = regValue(env, "PIP_CONFIG_FILE", processEnv);
  if (pip !== undefined && win32.isAbsolute(pip)) out.push(win32.normalize(pip));
  return { other: out, globalNpm };
}

export function movedStoreSecrets(env: PersonEnv | null, processEnv?: Record<string, string | undefined>): string[] {
  const { other, globalNpm } = movedStoreFiles(env, processEnv);
  return [...other, ...globalNpm];
}

/** Whether the person can change a file's permissions, from one try at opening it for WRITE_DAC (`open`: whether it opened, and the Windows error when
 *  not). Only ACCESS_DENIED (5) is a no: that is a file the person can't change (a machine-wide npm prefix an administrator installed). A file another
 *  program has open (a sharing or lock violation, 32 and 33) is tried again briefly; if it is still busy it counts as changeable, so the stamp is tried
 *  and a lock never counts as permission denied. Any other error (the path is gone, a
 *  name Windows can't open) is not an answer about the permissions either: changeable, the stamp decides. */
export async function canChangePermissions(open: () => { opened: boolean; error: number }, o: { sleep: (ms: number) => Promise<void>; retries?: number; pauseMs?: number }): Promise<boolean> {
  for (let i = 0; ; i++) {
    const r = open();
    if (r.opened) return true;
    if (r.error === 5) return false;
    if ((r.error === 32 || r.error === 33) && i < (o.retries ?? 3)) { await o.sleep(o.pauseMs ?? 150); continue; }
    return true;
  }
}

/** `movedStoreSecrets` that a deny can be stamped on: a file the person can't write (a machine-wide npm prefix an administrator
 *  installed, outside their home) can't carry a deny of theirs either (SetNamedSecurityInfo answers access denied), and one
 *  such path would refuse every command. Those are left out and named once to `say`; a path inside the home, or one that
 *  isn't there, stays (the home is the person's own). `writable` is the person's own write test of a file. */
export async function stampableStoreSecrets(paths: readonly string[], o: { home: string; exists?: (p: string) => boolean; writable: (p: string) => boolean | Promise<boolean>; say?: (line: string, path: string) => void }): Promise<string[]> {
  const exists = o.exists ?? existsSync;
  const out: string[] = [];
  for (const p of paths) {
    if (pathWithin(p, o.home, "windows") || !exists(p) || await o.writable(p)) { out.push(p); continue; }
    o.say?.(storePermissionNotice(p), p);
  }
  return out;
}

export const storePermissionNotice = (p: string) => `a credential file the person can't change (${p}) can't be denied by name to a command; it is left to its own permissions`;

/** Match the pinned launcher's read-only ACL failure for this exact file. A sharing
 *  violation, a different object or an unrelated access error leaves the refusal intact. */
export function npmReadStampDenied(path: string, result: { code: number; stderr: string; stdout: string }): boolean {
  if (result.code !== 1) return false;
  const line = (result.stderr || result.stdout).trim().split(/\r?\n/, 1)[0]!.toLowerCase();
  return [path, win32.toNamespacedPath(path)].some((name) => {
    const p = name.toLowerCase();
    return line === `srt-win: deny '${p}': recompose '${p}' (sbaceset { grant: none, deny: some(readdeny), deny_fdc: false, deny_delete: false }): recompose '${p}': setnamedsecurityinfow('${p}'): win32_error=0x00000005`;
  });
}

const regValue = (env: PersonEnv, name: string, processEnv?: Record<string, string | undefined>): string | undefined => {
  const v = env.user.get(name.toUpperCase()) ?? env.machine.get(name.toUpperCase());
  if (v === undefined) return undefined;
  const x = expandEnv(v.data, env, processEnv).trim().replace(/^"(.*)"$/, "$1");
  return x === "" ? undefined : x;
};

/** The folders `childStoreEnv` checks (statted with the PATH's, bounded, off the command's thread): each store's
 *  marker folder. */
export function storeCandidates(env: PersonEnv, home: string, processEnv?: Record<string, string | undefined>): { nuget: string; gradle: string; maven: string; goDownload: string; python: string; rLocal: string; rDocs: string } {
  const gopath = (regValue(env, "GOPATH", processEnv) ?? win32.join(home, "go")).split(";")[0]!.trim();
  const modcache = regValue(env, "GOMODCACHE", processEnv) ?? win32.join(gopath, "pkg", "mod");
  return {
    nuget: regValue(env, "NUGET_PACKAGES", processEnv) ?? win32.join(home, ".nuget", "packages"),
    gradle: win32.join(regValue(env, "GRADLE_USER_HOME", processEnv) ?? win32.join(home, ".gradle"), "caches", "modules-2"),
    maven: win32.join(home, ".m2", "repository"),
    goDownload: win32.join(modcache, "cache", "download"),
    python: regValue(env, "PYTHONUSERBASE", processEnv) ?? win32.join(home, "AppData", "Roaming", "Python"),
    rLocal: win32.join(home, "AppData", "Local", "R", "win-library"),
    rDocs: win32.join(home, "Documents", "R", "win-library"),
  };
}

/** A path as a `file://` URL for GOPROXY (`file:///C:/Users/me/go/pkg/mod/cache/download`), or undefined for one that
 *  isn't a plain drive path or holds a comma or a pipe (GOPROXY's separators). */
export function goFileProxy(path: string): string | undefined {
  const p = win32.normalize(path).replace(/[\\/]+$/, "");
  if (!/^[A-Za-z]:\\/.test(p) || /[,|%#?]/.test(p)) return undefined;
  return `file:///${p.replace(/\\/g, "/").split("/").map((seg, i) => (i === 0 ? seg : encodeURIComponent(seg))).join("/")}`;
}

/** The variables a fenced command gets for the person's dependency stores and its own redirects (`STORE_VARS`). */
export function childStoreEnv(env: PersonEnv | null, o: { home: string; runHome: string; exists?: (p: string) => boolean; processEnv?: Record<string, string | undefined> }): Record<string, string> {
  const out: Record<string, string> = {
    npm_config_store_dir: win32.join(o.runHome, "AppData", "Local", "pnpm", "store"),
    BUN_INSTALL_CACHE_DIR: win32.join(o.runHome, ".bun", "install", "cache"),
    // The command's own module cache is thrown away with its run folder: writable, so nothing read-only is left behind.
    GOFLAGS: "-modcacherw",
  };
  if (env === null) return out;
  const exists = o.exists ?? isFolder;
  const c = storeCandidates(env, o.home, o.processEnv);
  if (exists(c.nuget)) out.NUGET_FALLBACK_PACKAGES = c.nuget;
  if (exists(c.gradle)) out.GRADLE_RO_DEP_CACHE = win32.dirname(c.gradle);
  if (exists(c.maven) && !/[\s"'%&|^<>]/.test(c.maven)) out.MAVEN_ARGS = `-Dmaven.repo.local.tail=${c.maven}`;
  const proxy = exists(c.goDownload) ? goFileProxy(c.goDownload) : undefined;
  if (proxy !== undefined) out.GOPROXY = `${proxy},off`;
  if (exists(c.python)) out.PYTHONUSERBASE = c.python;
  const own = commandRLibrary(o.runHome);
  const rSet = regValue(env, "R_LIBS_USER", o.processEnv);
  const person = rSet ?? (exists(c.rLocal) ? `${c.rLocal}\\%v` : exists(c.rDocs) ? `${c.rDocs}\\%v` : undefined);
  out.R_LIBS_USER = own;
  out.R_LIBS = person === undefined ? own : `${own};${person}`;
  return out;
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
  // The default `~\.rustup` judged by its own stat when the shared read has no answer for it (run 46661513296:
  // "RUSTUP_HOME in the command: (unset)").
  if (rustup !== "" && win32.isAbsolute(rustup) && (exists(rustup) || (rustupSet === undefined && isFolder(rustup))) && !inRoot(rustup)) vars.RUSTUP_HOME = rustup;
  return { path, ...(pathext === undefined || pathext === "" ? {} : { pathext }), vars };
}

/** The person's tool homes that lie under their home (the `TOOL_HOME_VARS` set in the registry, and RUSTUP_HOME, or
 *  `~\.rustup` when unset), each an existing folder: never a write root, nor inside one (as the home's PATH folders).
 *  What runs from them runs for the person too (rustup's toolchains, a JDK, an SDK), and `childToolEnv` passes a tool
 *  home on only when it lies in no write root: at the fully automatic level `.rustup` was a root, so a command's
 *  RUSTUP_HOME was its per-command folder and `cargo` by name found no toolchain. */
export function toolHomeFolders(env: PersonEnv | null, home: string, o: { exists?: (p: string) => boolean; processEnv?: Record<string, string | undefined>; anywhere?: boolean } = {}): string[] {
  const exists = o.exists ?? isFolder;
  const out: string[] = [];
  // The home's own tool folders are judged by a stat of their own when the shared read has no answer for them (a read
  // late or failed: the coordinator's ruling on run 46661513296, a tool home is never a root because a read was late).
  const add = (value: string, local = false) => {
    const v = value.trim();
    if (local && v !== "" && win32.isAbsolute(v) && !exists(v) && isFolder(v)) { if (!out.some((x) => fold(x) === fold(v))) out.push(v); return; }
    // `anywhere`: wherever it is (the security reviewer's should-fix: a Scoop or pyenv folder on another drive, inside a
    // project's root, is the person's as much as one under the home).
    if (v === "" || !win32.isAbsolute(v) || !exists(v) || (o.anywhere !== true && !pathWithin(v, home, "windows")) || fold(v) === fold(home)) return;
    if (!out.some((x) => fold(x) === fold(v))) out.push(v);
  };
  if (env !== null) {
    for (const name of TOOL_HOME_VARS) {
      const v = env.user.get(name.toUpperCase()) ?? env.machine.get(name.toUpperCase());
      if (v !== undefined) add(expandEnv(v.data, env, o.processEnv));
    }
  }
  const rustupSet = env === null ? undefined : env.user.get("RUSTUP_HOME") ?? env.machine.get("RUSTUP_HOME");
  if (rustupSet === undefined || env === null) add(win32.join(home, ".rustup"), true);
  else add(expandEnv(rustupSet.data, env, o.processEnv));
  // The tools' well-known folders under the home, whether or not a variable names them, and whether or not the
  // registry could be read.
  for (const n of WELL_KNOWN_TOOL_HOMES) add(win32.join(home, ...n.split("/")), true);
  return out;
}

/** The person's PATH folders that lie under their home (never a write root, never inside one, write-denied by name). */
export function homePathFolders(folders: readonly string[], home: string): string[] {
  return folders.filter((f) => pathWithin(f, home, "windows") && fold(f) !== fold(home));
}
