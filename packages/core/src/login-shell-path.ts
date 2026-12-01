// The daemon's PATH, resolved ONCE at boot from the user's LOGIN shell.
//
// WHY. A daemon launched by the Mac app (a `Process` with no `environment`), by Sparkle's relaunch
// or by the launchd plist inherits LaunchServices' PATH — measured on the live app:
// `/usr/bin:/bin:/usr/sbin:/sbin`. Everything the daemon spawns inherits that in turn: the MOSS
// child (`buildChildEnv` forwards PATH verbatim), its Bash tool, every stdio MCP server, the daemon's
// own `McpManager`, plugins. So `node`, `npx`, `gh`, `ffmpeg`… in `/opt/homebrew/bin` were all
// "command not found" in an app-launched session, while a terminal-launched daemon had them.
//
// WHAT. `$SHELL -l -c <script>` — a login shell, which reads `/etc/zprofile` (macOS's `path_helper`)
// and the user's `.zprofile`/`.zshenv` (where `brew shellenv` conventionally lives) — with the user's
// interactive rc file sourced explicitly, stdin from /dev/null and its output discarded. Only that
// INVOCATION SHAPE comes from Claude Code's shell snapshot (`ShellSnapshot.ts:458`,
// `[shell, '-c', '-l', script]`; `source "<rc>" < /dev/null`; a bounded timeout). Claude Code itself
// keeps its OWN process PATH (`ShellSnapshot.ts:271,336` writes `process.env.PATH` into the
// snapshot) — it is terminal-launched and already has the user's PATH. Taking PATH FROM the login
// shell is MOSS's own policy, because an app-launched daemon does not. The PATH is printed between
// two markers, so whatever an rc file prints to stdout (a banner, nvm, an update prompt) can never be
// mistaken for it. The result is MERGED into `process.env.PATH` — login-shell entries first, then the
// inherited ones, de-duplicated.
//
// WHO SEES IT — THE RULE. Under Bun, updating `process.env.PATH` does NOT reach a spawn that passes
// no `env`: `Bun.spawn`/`Bun.spawnSync`/`child_process.spawnSync`/`execFileSync` without an `env`
// option keep the process's ORIGINAL environment (measured, Bun 1.3.14); only async
// `child_process.spawn` re-read it. Bun 1.4.4 re-reads for `child_process.spawnSync`/`execFileSync` too, but
// `Bun.spawn`/`Bun.spawnSync` still keep the original, so the rule below is unchanged. So: A SPAWN THAT NEEDS THE USER'S TOOLS MUST PASS AN `env`
// DERIVED FROM `process.env` AT SPAWN TIME. Every spawn that matters does today — `buildChildEnv`
// (the MOSS child, its Bash tool and its stdio MCP servers — the daemon's MCP status probe included, WS-25), the hook runner, the plugin supervisor, the
// background-task registry; the router and SDK wrappers spawn with `env: options.env`.
//
// NEVER HANGS BOOT. Bounded (`LOGIN_SHELL_TIMEOUT_MS`), the shell runs in its own process group and
// the whole group is SIGKILLed on the deadline, and ANY failure (timeout, non-zero exit, no markers,
// a spawn error) falls back to the inherited PATH plus the standard Homebrew directories that exist.
// Never throws. `daemon.ts` runs it after the daemon's tokens are minted and before anything spawns.
//
// TESTS NEVER SPAWN THE REAL SHELL. `run` is injectable, and `MOSS_LOGIN_SHELL_PATH=off` (also
// `0`/`false`, any case; set by both test preloads, the WinterKit real-daemon fixture and
// `verify:runtime-state`, and inherited by any daemon subprocess a test spawns) turns it off.
//
// LOGGING. One line, from `describeLoginShellPath`: the source, the shell, and the directories it
// ADDED. PATH entries are directory names; no other environment value and none of the shell's own
// output is ever logged.
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { START_FILES } from "./fence/run-later";
import { TOOL_HOME_VARS } from "./fence/win-tool-env";

/** The env seam: `off` / `0` / `false` (any case) disables resolution (the test preloads set it). */
export const LOGIN_SHELL_PATH_ENV = "MOSS_LOGIN_SHELL_PATH";

/** Whether the env seam turns resolution off. */
export function loginShellPathDisabled(env: Record<string, string | undefined>): boolean {
  const v = env[LOGIN_SHELL_PATH_ENV]?.trim().toLowerCase();
  return v === "off" || v === "0" || v === "false";
}
/** Plenty for a login shell (tens to hundreds of ms in practice); short enough that a broken rc
 *  file costs boot a bounded, one-off delay. */
export const LOGIN_SHELL_TIMEOUT_MS = 5_000;
/** The failure fallback only — never appended unconditionally (a working login shell is the
 *  authority on the user's PATH). Order follows `brew shellenv`. */
export const HOMEBREW_FALLBACK_DIRS: readonly string[] = ["/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin"];
export const LOGIN_SHELL_PATH_START = "__MOSS_LOGIN_PATH_START__";
export const LOGIN_SHELL_PATH_END = "__MOSS_LOGIN_PATH_END__";
/** The tool homes the person's shell sets (lane PW, `pw-person-env`): printed BEFORE the PATH, between their own two
 *  markers, `NAME=value` each followed by a unit separator, so the PATH's END marker means both are in. */
export const LOGIN_SHELL_TOOLS_START = "__MOSS_LOGIN_TOOLS_START__";
export const LOGIN_SHELL_TOOLS_END = "__MOSS_LOGIN_TOOLS_END__";
/** Set for the shell MOSS runs, so a profile can tell it is MOSS asking (and skip what it would only do for a person). */
export const LOGIN_SHELL_PROBE_ENV = "MOSS_ENV_PROBE";
/** The variables read for the tool homes: the Windows list (`TOOL_HOME_VARS`) and RUSTUP_HOME. Names only: a value is
 *  read for these and never for any other variable (people keep API keys in theirs). */
export const LOGIN_SHELL_TOOL_VARS: readonly string[] = [...TOOL_HOME_VARS.filter((v) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(v)), "RUSTUP_HOME"];
/** How often the person's shell is asked again (a folder or tool home a profile adds after boot): never on a command's
 *  path; a failed or slow answer keeps the last good one. */
export const LOGIN_SHELL_REFRESH_MS = 10 * 60_000;
/** The fallback shell when `SHELL` is absent (LaunchServices does not always set it), relative, or
 *  a dialect this module has no script for. macOS's default login shell. */
const DEFAULT_SHELL = "/bin/zsh";
const MAX_STDOUT_BYTES = 1024 * 1024;

export type ShellRunResult = { kind: "ok"; stdout: string } | { kind: "timeout" } | { kind: "error"; reason: string };
export type ShellRunner = (shell: string, args: string[], timeoutMs: number, env: Record<string, string | undefined>) => Promise<ShellRunResult>;

export interface LoginShellPathDeps {
  /** The environment to read and UPDATE. Defaults to `process.env`. */
  env?: Record<string, string | undefined>;
  run?: ShellRunner;
  exists?: (path: string) => boolean;
  timeoutMs?: number;
}

export interface LoginShellPathOutcome {
  source: "login-shell" | "fallback" | "disabled";
  /** The shell that was run (absent when disabled). */
  shell?: string;
  /** Why the fallback was taken. */
  reason?: string;
  /** Directories that were not on PATH before, in their new order. */
  added: string[];
  changed: boolean;
  ms: number;
}

/** The text between the first START marker and the END marker after it, or `undefined` when either
 *  is missing, the value is empty, or it spans a line break (not a PATH). */
/** The tool homes between their markers (`NAME=value`, set and absolute only), or `undefined` when the markers aren't
 *  there (a shell this module prints none for). */
export function parseMarkedToolHomes(stdout: string): Record<string, string> | undefined {
  // The LAST block (the security reviewer's should-fix 4): MOSS prints its own last, so one a profile printed earlier
  // never stands for it.
  const start = stdout.lastIndexOf(LOGIN_SHELL_TOOLS_START);
  if (start < 0) return undefined;
  const from = start + LOGIN_SHELL_TOOLS_START.length;
  const end = stdout.indexOf(LOGIN_SHELL_TOOLS_END, from);
  if (end < 0) return undefined;
  const out: Record<string, string> = {};
  for (const pair of stdout.slice(from, end).split("\x1f")) {
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    const name = pair.slice(0, eq), value = pair.slice(eq + 1);
    if (LOGIN_SHELL_TOOL_VARS.includes(name) && value !== "" && isAbsolute(value) && !/[\r\n\0]/.test(value)) out[name] = value;
  }
  return out;
}

/** The person's PATH and tool homes as their shell last answered (boot, then every `LOGIN_SHELL_REFRESH_MS`); the last
 *  good answer is kept through a failed or slow one. Undefined until a shell has answered. */
let latestAnswer: { path: string[]; toolHomes: Record<string, string>; at: number } | undefined;
export function latestLoginShell(): { readonly path: readonly string[]; readonly toolHomes: Readonly<Record<string, string>> } | undefined { return latestAnswer; }
/** An answer kept GROW-ONLY within one engine run (the security reviewer's should-fix 4): a folder held a minute ago
 *  stays held after a later answer drops it; a tool-home variable whose value changed keeps its old value too (under
 *  `NAME#n`, which the held folders read by value). */
function remember(pathValue: string, tools: Record<string, string>): void {
  const path = [...new Set([...pathValue.split(":").filter((p) => isAbsolute(p)), ...(latestAnswer?.path ?? [])])];
  const toolHomes: Record<string, string> = { ...tools };
  for (const [k, v] of Object.entries(latestAnswer?.toolHomes ?? {})) {
    if (Object.values(toolHomes).includes(v)) continue;
    let key = k, n = 1;
    while (toolHomes[key] !== undefined) key = `${k.split("#")[0]}#${n++}`;
    toolHomes[key] = v;
  }
  latestAnswer = { path, toolHomes, at: Date.now() };
}
/** Tests: forget the last answer. */
export function forgetLoginShellAnswer(): void { latestAnswer = undefined; }

export function parseMarkedPath(stdout: string): string | undefined {
  const start = stdout.lastIndexOf(LOGIN_SHELL_PATH_START);
  if (start < 0) return undefined;
  const from = start + LOGIN_SHELL_PATH_START.length;
  const end = stdout.indexOf(LOGIN_SHELL_PATH_END, from);
  if (end < 0) return undefined;
  const value = stdout.slice(from, end);
  if (value === "" || /[\r\n\0]/.test(value)) return undefined;
  return value;
}

/** `first` then `second`, first occurrence wins, empty entries dropped. */
export function mergePathLists(first: readonly string[], second: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of [...first, ...second]) {
    if (entry === "" || seen.has(entry)) continue;
    seen.add(entry);
    out.push(entry);
  }
  return out;
}

const POSIX_SHELLS = new Set(["zsh", "bash", "sh", "ksh", "dash"]);

/** The shell to run and the script for its dialect. An rc file is sourced the way Claude Code's
 *  snapshot sources it — stdin from /dev/null, its output discarded — so PATH additions made there
 *  (nvm, pyenv, a `brew shellenv` line in `.zshrc`) are captured too. */
function shellInvocation(env: Record<string, string | undefined>): { shell: string; args: string[] } {
  const declared = env.SHELL;
  const name = declared !== undefined && isAbsolute(declared) ? basename(declared) : undefined;
  const printPath = `printf '%s' '${LOGIN_SHELL_PATH_START}'; printf '%s' "$PATH"; printf '%s' '${LOGIN_SHELL_PATH_END}'`;
  // The tool homes first (the PATH's END marker then means both are in): `NAME=value` and a unit separator each.
  const printTools = `printf '%s' '${LOGIN_SHELL_TOOLS_START}'; printf '%s\\037' ${LOGIN_SHELL_TOOL_VARS.map((v) => `"${v}=\${${v}:-}"`).join(" ")}; printf '%s' '${LOGIN_SHELL_TOOLS_END}'; `;
  if (name === "fish") {
    return {
      shell: declared!,
      // `string join` ends with a newline, which `parseMarkedPath` rightly refuses — so its output
      // goes through `printf '%s'`, the same as the POSIX branch.
      args: ["-l", "-c", `printf '%s' '${LOGIN_SHELL_TOOLS_START}'; printf '%s\\037' ${LOGIN_SHELL_TOOL_VARS.map((v) => `"${v}=$${v}"`).join(" ")}; printf '%s' '${LOGIN_SHELL_TOOLS_END}'; printf '%s' '${LOGIN_SHELL_PATH_START}'; printf '%s' (string join : $PATH); printf '%s' '${LOGIN_SHELL_PATH_END}'`],
    };
  }
  const shell = name !== undefined && POSIX_SHELLS.has(name) ? declared! : DEFAULT_SHELL;
  const rc = basename(shell) === "zsh" ? '"${ZDOTDIR:-$HOME}/.zshrc"' : basename(shell) === "bash" ? '"$HOME/.bashrc"' : undefined;
  const sourceRc = rc === undefined ? "" : `[ -f ${rc} ] && . ${rc} </dev/null >/dev/null 2>&1; `;
  return { shell, args: ["-l", "-c", `${sourceRc}${printTools}${printPath}`] };
}

/** After a marked block, how long with no more output before it is taken (the shell still running, a job holding the
 *  pipe): a later block replaces it. */
const MARKER_QUIET_MS = 500;
/** After the shell exits, how long its last output may take to come through a pipe something else still holds. */
const EXIT_GRACE_MS = 2_000;

/** The real runner: its own process group, stdin ignored, stdout capped. Its stdout is read chunk by chunk
 *  straight off the pipe (`Bun.spawn`'s reader, no stream layer between) and resolves the moment the END marker
 *  is in — a background job an rc file started can inherit the pipe and hold it open long after the shell itself
 *  is done, so nothing here waits for the pipe's end: once the shell has exited, its output gets
 *  `EXIT_GRACE_MS` to arrive, then its exit decides. On the deadline at the latest the whole group is SIGKILLed. */
export const spawnShellRunner: ShellRunner = (shell, args, timeoutMs, env) =>
  new Promise<ShellRunResult>((resolve) => {
    let settled = false;
    let proc: ReturnType<typeof Bun.spawn<"ignore", "pipe", "ignore">>;
    try {
      proc = Bun.spawn([shell, ...args], { stdin: "ignore", stdout: "pipe", stderr: "ignore", detached: true, env: env as Record<string, string> });
    } catch (err) {
      resolve({ kind: "error", reason: err instanceof Error ? err.message : String(err) });
      return;
    }
    const killGroup = (): void => {
      try { process.kill(-proc.pid, "SIGKILL"); } catch { /* already gone */ }
      try { proc.kill("SIGKILL"); } catch { /* already gone */ }
    };
    const reader = proc.stdout.getReader();
    const done = (r: ShellRunResult): void => {
      if (settled) return;
      settled = true;
      // Our end of the pipe is let go; a job still holding the other end is reaped at the deadline.
      reader.cancel().catch(() => {});
      resolve(r);
    };
    // Kept armed after an early answer too: whatever the probe left running in its own group is
    // reaped at the deadline rather than outliving it.
    const timer = setTimeout(() => { killGroup(); done({ kind: "timeout" }); }, timeoutMs);
    timer.unref?.();
    let stdout = "";
    const decoder = new TextDecoder();
    let ended = false;
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const read = (async () => {
      try {
        for (;;) {
          const { value, done: eof } = await reader.read();
          if (eof) break;
          if (stdout.length < MAX_STDOUT_BYTES) stdout += decoder.decode(value, { stream: true });
          // A block seen is answered after a quiet spell (or at the exit), so a later block (MOSS's own, printed last)
          // replaces one a profile printed before it. Not a boundary, and not meant as one (the coordinator's ruling on
          // the security reviewer's should-fix 4): anything able to print a forged block from inside the person's
          // profile (an earlier block and a pause, an EXIT trap) is already running as the person at that moment. What
          // protects the held set is that answers only grow within an engine run (`remember`).
          if (parseMarkedPath(stdout) !== undefined) {
            clearTimeout(quiet);
            quiet = setTimeout(() => done({ kind: "ok", stdout }), MARKER_QUIET_MS);
          }
        }
      } catch { /* cancelled, or the pipe failed */ }
      ended = true;
    })();
    void proc.exited.then(async (code) => {
      // The shell is gone; its last bytes are in the pipe even while a background job holds it open.
      let grace: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([read, new Promise<void>((r) => { grace = setTimeout(r, EXIT_GRACE_MS); })]);
      clearTimeout(grace);
      if (ended) clearTimeout(timer); // nothing of it is left: no group to reap at the deadline
      if (settled) return;
      if (code === 0) done({ kind: "ok", stdout });
      // A non-zero exit with the markers already printed still carries a usable PATH (an rc file
      // whose LAST command failed is common); the caller parses and decides.
      else if (parseMarkedPath(stdout) !== undefined) done({ kind: "ok", stdout });
      else done({ kind: "error", reason: proc.signalCode ? `killed by ${proc.signalCode}` : `exit ${code}` });
    });
  });

/**
 * Resolve the login shell's PATH and merge it into `deps.env` (default `process.env`). Never throws.
 */
export async function applyLoginShellPath(deps: LoginShellPathDeps = {}): Promise<LoginShellPathOutcome> {
  const env = deps.env ?? process.env;
  const startedAt = Date.now();
  if (loginShellPathDisabled(env)) return { source: "disabled", added: [], changed: false, ms: 0 };
  const before = env.PATH ?? "";
  const inherited = before.split(":");
  const { shell, args } = shellInvocation(env);
  const timeoutMs = deps.timeoutMs ?? LOGIN_SHELL_TIMEOUT_MS;
  let result: ShellRunResult;
  try {
    // `DISABLE_AUTO_UPDATE` keeps oh-my-zsh from prompting for an update on a login shell.
    result = await (deps.run ?? spawnShellRunner)(shell, args, timeoutMs, { ...env, DISABLE_AUTO_UPDATE: "true", [LOGIN_SHELL_PROBE_ENV]: "1" });
  } catch (err) {
    result = { kind: "error", reason: err instanceof Error ? err.message : String(err) };
  }
  const loginPath = result.kind === "ok" ? parseMarkedPath(result.stdout) : undefined;
  let merged: string[];
  let source: LoginShellPathOutcome["source"];
  let reason: string | undefined;
  if (loginPath !== undefined) {
    source = "login-shell";
    remember(loginPath, result.kind === "ok" ? parseMarkedToolHomes(result.stdout) ?? {} : {});
    // Relative entries (`.`, `bin`) are never merged: the daemon's cwd is arbitrary, so they would
    // resolve against whatever directory a spawn happens to run in.
    merged = mergePathLists(loginPath.split(":").filter((p) => isAbsolute(p)), inherited);
  } else {
    source = "fallback";
    reason = result.kind === "timeout"
      ? `timed out after ${timeoutMs}ms`
      : result.kind === "error"
        ? `failed (${result.reason.split("\n")[0]!.slice(0, 120)})`
        : "printed no PATH";
    const exists = deps.exists ?? existsSync;
    merged = mergePathLists(HOMEBREW_FALLBACK_DIRS.filter((d) => exists(d)), inherited);
  }
  const inheritedSet = new Set(inherited);
  const added = merged.filter((p) => !inheritedSet.has(p));
  const next = merged.join(":");
  const changed = added.length > 0 && next !== before;
  if (changed) env.PATH = next;
  return { source, shell, ...(reason === undefined ? {} : { reason }), added: changed ? added : [], changed, ms: Date.now() - startedAt };
}

/** The ONE boot log line. Directory names only. */
export function describeLoginShellPath(o: LoginShellPathOutcome): string {
  if (o.source === "disabled") return `env: login-shell PATH resolution is turned off by ${LOGIN_SHELL_PATH_ENV} — PATH unchanged`;
  const effect = o.changed ? `added ${o.added.join(", ")}` : "PATH unchanged";
  if (o.source === "login-shell") return `env: PATH from the login shell (${o.shell}, ${o.ms}ms) — ${effect}`;
  return `env: the login shell (${o.shell}) ${o.reason ?? "failed"} — fell back to the inherited PATH plus the Homebrew dirs present; ${effect}`;
}

/** Asks the person's shell again for their PATH and tool homes (`latestLoginShell`), never merging into the engine's
 *  environment (a command's own PATH stays what boot gave it). True when it answered; a failed or slow run keeps the
 *  last good answer. Never throws. */
export async function refreshLoginShell(deps: LoginShellPathDeps = {}): Promise<boolean> {
  const env = deps.env ?? process.env;
  if (loginShellPathDisabled(env)) return false;
  const { shell, args } = shellInvocation(env);
  let result: ShellRunResult;
  try { result = await (deps.run ?? spawnShellRunner)(shell, args, deps.timeoutMs ?? LOGIN_SHELL_TIMEOUT_MS, { ...env, DISABLE_AUTO_UPDATE: "true", [LOGIN_SHELL_PROBE_ENV]: "1" }); }
  catch { return false; }
  const path = result.kind === "ok" ? parseMarkedPath(result.stdout) : undefined;
  if (path === undefined || result.kind !== "ok") return false;
  remember(path, parseMarkedToolHomes(result.stdout) ?? {});
  return true;
}

/** The system's start files and folders a login shell reads (macOS and Linux): only root changes them. */
export const SYSTEM_PROFILE_PLACES: readonly string[] = [
  "/etc/profile", "/etc/zprofile", "/etc/zshrc", "/etc/zshenv", "/etc/zlogin", "/etc/bash.bashrc", "/etc/bashrc", "/etc/paths",
  "/etc/paths.d", "/etc/profile.d", "/etc/zsh/zshenv", "/etc/zsh/zprofile", "/etc/zsh/zshrc", "/etc/zsh/zlogin",
  "/etc/fish/config.fish", "/etc/fish/conf.d",
];
/** fish's own start files in the home: held (the run-later list holds `~/.config/fish` whole), so they may be looked at. */
const FISH_START_PLACES: readonly string[] = [".config/fish/config.fish", ".config/fish/conf.d"];

/** The stamp of every start file a login shell reads (the person's in the home and ZDOTDIR, `START_FILES`, the ones the
 *  fence holds; the system's, `SYSTEM_PROFILE_PLACES`, a folder by its own stamp and each entry's): only the person or
 *  root can change them, so only they can change it. Read, never run. */
export function profileStamps(home: string, zdotdirs: readonly string[], st: { stat(p: string): { ino: number; size: number; mtimeMs: number; ctimeMs: number; isDirectory(): boolean } | undefined; list(p: string): string[] } = realStat): string {
  const one = (p: string): string => {
    const s = st.stat(p);
    return s === undefined ? `${p}:-` : `${p}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`;
  };
  const out: string[] = [];
  for (const p of profilePlaces(home, zdotdirs, st)) out.push(one(p));
  return out.join("\n");
}

/** Every start file a login shell reads that the stamps and the digest look at: only held files (the person's start
 *  files, fish's, the system's), a folder's entries each. */
function profilePlaces(home: string, zdotdirs: readonly string[], st: { stat(p: string): { isDirectory(): boolean } | undefined; list(p: string): string[] }): string[] {
  const out: string[] = [];
  for (const base of [home, ...zdotdirs]) for (const name of START_FILES) out.push(join(base, name));
  for (const p of [...FISH_START_PLACES.map((rel) => join(home, rel)), ...SYSTEM_PROFILE_PLACES]) {
    out.push(p);
    if (st.stat(p)?.isDirectory()) for (const name of st.list(p).sort().slice(0, 500)) out.push(join(p, name));
  }
  return out;
}

/** What the start files hold (the security reviewer's should-fix a): a hash of each one's content, read only after a
 *  stamp changed, so a stamp moved without a write (a link count changing the ctime) runs nothing. Each file read up to
 *  1 MB; one larger or unreadable counts by its stamp. */
export function profileDigest(home: string, zdotdirs: readonly string[], st: typeof realStat = realStat): string {
  const h = new Bun.CryptoHasher("sha256");
  for (const p of profilePlaces(home, zdotdirs, st)) {
    const s = st.stat(p);
    h.update(`${p}\0`);
    if (s === undefined) { h.update("-\0"); continue; }
    if (s.isDirectory()) { h.update("dir\0"); continue; }
    // Only a regular file is read (the security reviewer on 064e04fe2: a FIFO or a link to /dev/stdin has size 0 and
    // a read would block the engine); anything else, and anything over 1 MB, counts by its stamp.
    if (!s.isFile() || s.size > 1_000_000) { h.update(`stamp:${s.ino}:${s.size}:${s.mtimeMs}\0`); continue; }
    try { h.update(readFileSync(p)); } catch { h.update(`unread:${s.ino}:${s.size}:${s.mtimeMs}`); }
    h.update("\0");
  }
  return h.digest("hex");
}
const realStat = {
  // Followed (a start file kept as a link to a dotfiles folder: its target's change counts; the fence holds the target
  // too) and the link itself (a link pointed elsewhere counts).
  stat(p: string) {
    try { const s = statSync(p); const l = lstatSync(p); return { ino: s.ino, size: s.size, mtimeMs: Math.max(s.mtimeMs, l.mtimeMs), ctimeMs: Math.max(s.ctimeMs, l.ctimeMs), isDirectory: () => s.isDirectory(), isFile: () => s.isFile() }; } catch { return undefined; }
  },
  list(p: string) { try { return readdirSync(p); } catch { return []; } },
};

/** The person's shell asked again only when a start file changed (the security reviewer's blocker 1 on 79792fadf): the
 *  slow timer (`LOGIN_SHELL_REFRESH_MS`) only READS the start files' stamps (`profileStamps`), and runs the shell once
 *  when they differ from those of the last run. Nothing a bot can write (a file a profile sources by a variable, such as
 *  `~/.nvm/nvm.sh`) makes it run; no change, no run. `tick()` is one look (tests). */
export function loginShellRefresher(deps: LoginShellPathDeps, o: { stamps: () => string; since: string; digest?: () => string; sinceDigest?: string; log?: (line: string) => void }): { tick(): Promise<"unchanged" | "answered" | "kept"> } {
  let last = o.since;
  let lastDigest = o.sinceDigest;
  let running: Promise<"answered" | "kept"> | undefined;
  return {
    async tick() {
      if (running !== undefined) return running;
      const now = o.stamps();
      if (now === last) return "unchanged";
      last = now;
      // A stamp moved: the content decides (only a real edit, by the person or root, runs the shell).
      if (o.digest !== undefined) {
        const d = o.digest();
        if (d === lastDigest) return "unchanged";
        lastDigest = d;
      }
      running = refreshLoginShell(deps).then((ok) => {
        o.log?.(ok ? "env: a start file changed; the person's shell answered again (PATH and tool homes)" : "env: a start file changed, but the person's shell didn't answer; keeping its last answer");
        return ok ? "answered" as const : "kept" as const;
      }).finally(() => { running = undefined; });
      return running;
    },
  };
}

/** The slow timer, never keeping the process up. The undo stops it. */
export function startLoginShellRefresh(deps: LoginShellPathDeps, o: { stamps: () => string; since: string; digest?: () => string; sinceDigest?: string; everyMs?: number; log?: (line: string) => void }): () => void {
  const r = loginShellRefresher(deps, o);
  const timer = setInterval(() => { void r.tick(); }, o.everyMs ?? LOGIN_SHELL_REFRESH_MS);
  (timer as { unref?: () => void }).unref?.();
  return () => clearInterval(timer);
}

