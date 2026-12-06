// The compiled binary's own internal entries (lane MQ, mq-16). A compiled `moss-core` has no source files: a program MOSS starts "by its
// file" (a worker, a shim, a hook wrapper) must be started as the binary itself with an internal first argument that `packages/cli/src/main.ts`
// routes. Before mq-16 several were not routed, and the binary read the argument as an unknown command and printed its help (exit 0), so what
// was meant to run silently did not. This file proves it for the binary that ships: the entry list is DERIVED from main.ts's own routes, each
// entry is STARTED (bare, stdin closed, a throwaway MOSS home) and must not answer with the usage text, "unknown command" or a missing module.
//
// SAFETY, by construction, not by a list: a release binary refuses every test-keychain variable and (on macOS) a HOME that isn't the account's,
// so its environment can't be pointed at a throwaway Keychain. The gate therefore never lets it reach one: every process this file starts goes
// through ONE function (`runIsolated`), which on macOS runs it under a seatbelt that denies the two mach services every Keychain call needs (the
// same two the workflow workers are denied: `KEYCHAIN_MACH_SERVICES`), and on Linux gives it a session bus address that leads nowhere (no Secret
// Service). A test pins that this is the only spawn in this file. On Windows the OS offers no such wrapper, so there the guarantee is the CI
// runner (no MOSS item in its credential store) plus the reviewed `NOT_STARTED` list. Never run this on a person's own computer.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { KEYCHAIN_MACH_SERVICES } from "../packages/core/src/workflows/sandbox-guard";

/** Entries main.ts routes that are NOT started here, with why. */
export const NOT_STARTED: Readonly<Record<string, string>> = {
  "__fetch-probe": "makes a network request (verify:sealed-core drives it against a loopback server)",
  "__keychain-ffi-probe": "asks the OS keychain (verify:runtimes' gate)",
  "__dev-keychain-adopt": "adopts the dev Keychain items (scripts/dev-daemon.ts --transition)",
  "__verify-feed": "needs an update feed's files (build:daemon --smoke drives it)",
  "code-agent": "reads the harness token from the login Keychain first (agents/code-agent/relay.ts) and connects to the daemon's socket",
};

/** The account's home from the password database (never `$HOME`, which a caller can set to anything). */
export function accountHome(): string {
  return userInfo().homedir;
}
/** The seatbelt every process started here runs under on macOS: everything allowed except a lookup of the Keychain's mach services, a read of
 *  the account's `Library/Keychains` and any write under the account's home (the throwaway home and TMPDIR are under /var/folders, so entries
 *  still work; the gate keeps the real HOME on macOS only because a release refuses any other). */
export function keychainDenyProfile(home: string): string {
  const q = (p: string): string => `"${p.replace(/["\\]/g, "")}"`;
  return `(version 1)(allow default)(deny mach-lookup ${KEYCHAIN_MACH_SERVICES.map((n) => `(global-name "${n}")`).join(" ")})(deny file-read* (subpath ${q(`${home}/Library/Keychains`)}))(deny file-write* (subpath ${q(home)}))`;
}
export const KEYCHAIN_DENY_PROFILE = keychainDenyProfile(accountHome());
/** A session bus address that leads nowhere: no Secret Service, and no autolaunched bus either. */
export const NO_BUS = "unix:path=/nonexistent/moss-internal-entries-no-bus";

/** How `argv` is started here on `platform`: wrapped where the OS has a wrapper that denies the Keychain. */
export function isolatedArgv(argv: readonly string[], platform: NodeJS.Platform = process.platform): string[] {
  return platform === "darwin" ? ["/usr/bin/sandbox-exec", "-p", KEYCHAIN_DENY_PROFILE, ...argv] : [...argv];
}

/** The environment a process started here gets: `env` with no route to a Secret Service and no display or user bus. */
export function isolatedEnv(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env };
  for (const k of ["XDG_RUNTIME_DIR", "DISPLAY", "WAYLAND_DISPLAY", "DBUS_STARTER_ADDRESS", "DBUS_STARTER_BUS_TYPE"]) delete out[k];
  if (platform !== "win32") { out.DBUS_SESSION_BUS_ADDRESS = NO_BUS; out.DBUS_SYSTEM_BUS_ADDRESS = NO_BUS; }
  return out;
}

/** Where this gate may run: GitHub's runners only. `CI=true` alone is set by many tools and by people in their own shell, and on Windows there is no
 *  isolation at all (Credential Manager belongs to the user whatever HOME says), so the gate asks for GitHub Actions itself. */
export function gateMayRun(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GITHUB_ACTIONS === "true" && (env.CI === "true" || env.MOSS_INTERNAL_ENTRIES === "1");
}
export const GATE_SKIPPED = "skipped: runs on CI only (GitHub Actions)";

/** macOS only: proves the seatbelt is in force with two tiny stand-in programs (not engine entries) run through `runIsolated`: a read under the
 *  account's `Library/Keychains` and a write under the account home are both denied, while a read of `/` and a write in TMPDIR still work. */
export function isolationProblems(): string[] {
  if (process.platform !== "darwin") return [];
  const home = accountHome();
  const probe = join(home, `.moss-isolation-probe-${process.pid}`);
  const tmp = mkdtempSync(join(tmpdir(), "moss-isolation-"));
  const problems: string[] = [];
  try {
    const run = (script: string) => runIsolated(["/bin/sh", "-c", script], { PATH: "/usr/bin:/bin" }, "", 10_000);
    const keychains = run(`ls '${home}/Library/Keychains' >/dev/null`);
    if (keychains.code === 0) problems.push("isolation: a read under ~/Library/Keychains was NOT denied");
    const write = run(`touch '${probe}'`);
    if (write.code === 0 || existsSync(probe)) problems.push("isolation: a write under the account home was NOT denied");
    if (run("ls / >/dev/null").code !== 0) problems.push("isolation: the control read of / failed (the seatbelt is broader than intended)");
    if (run(`touch '${join(tmp, "ok")}'`).code !== 0) problems.push("isolation: the control write in TMPDIR failed (entries could not run)");
  } finally {
    rmSync(probe, { force: true });
    rmSync(tmp, { recursive: true, force: true });
  }
  return problems;
}

/** THE spawn of this file (a test pins that there is no other): the program, isolated, with its input and a kill. */
function runIsolated(argv: readonly string[], env: NodeJS.ProcessEnv, input: string, timeout: number): { code: number | null; out: string; err: string; ms: number } {
  const full = isolatedArgv(argv);
  const t0 = Date.now();
  const r = spawnSync(full[0]!, full.slice(1), { env: isolatedEnv(env), input, encoding: "utf8", timeout, killSignal: "SIGKILL" });
  if (r.error !== undefined && (r.error as NodeJS.ErrnoException).code === "ENOENT") throw new Error(`${full[0]} is missing: the gate does not run a binary it can't isolate`);
  return { code: r.status, out: r.stdout ?? "", err: r.stderr ?? "", ms: Date.now() - t0 };
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (name !== "node_modules" && name !== "test" && name !== "tests") walk(p, out); } else if (p.endsWith(".ts") && !p.endsWith(".test.ts")) out.push(p);
  }
  return out;
}

/** The part of main.ts that matters: from the start-up audit to the line that parses the ordinary command line. */
function routeBlock(main: string): string[] {
  const lines = main.split("\n");
  const from = lines.findIndex((l) => l.startsWith("if (import.meta.main) {"));
  const to = lines.findIndex((l, i) => i > from && l.trim() === "const argv = process.argv.slice(2);");
  if (from < 0 || to < 0) throw new Error("main.ts no longer has its `if (import.meta.main) {` ... `const argv = process.argv.slice(2);` route block: update scripts/internal-entries.ts");
  return lines.slice(from, to);
}

const ROUTE_RE = /process\.argv\[2\] === ([A-Za-z_]\w*|"[^"]+")/g;
const INCLUDES_RE = /process\.argv\.includes\("(__[\w-]+)"\)/g;
/** An `argv` mention in the route block that is not a route (matched by exact substring), each with why. */
const NOT_A_ROUTE: readonly string[] = [
  'process.argv.includes("--worker")', // the fetch probe's own flag, inside the `__fetch-probe` route
  "process.argv[3]", // a route's own operand (`__worker-entry-probe <entry>`)
  "process.argv.slice(3)", // a route's own operands (`hook-shim ...`)
];

/** Every internal entry main.ts routes, from its source (minus the plugin run probes, compiled out of a release), and every `argv` mention in
 *  the route block that the two recognised shapes did NOT account for (a `switch`, `startsWith`, a table, `Bun.argv`, an alias...): a route this
 *  derivation can't see must be handled on purpose, never lost silently. */
export function routesOf(root: string): { entries: string[]; unexplained: string[] } {
  const main = readFileSync(join(root, "packages/cli/src/main.ts"), "utf8");
  const sources = [...walk(join(root, "packages/core/src")), ...walk(join(root, "packages/cli/src"))].map((f) => readFileSync(f, "utf8"));
  const constant = (name: string): string => {
    const re = new RegExp(`export const ${name}\\s*(?::\\s*string)?\\s*=\\s*"([^"]+)"`);
    for (const s of sources) { const m = re.exec(s); if (m) return m[1]!; }
    throw new Error(`main.ts routes process.argv[2] === ${name}, whose value this check can't find`);
  };
  const found = new Set<string>();
  const unexplained: string[] = [];
  for (const line of routeBlock(main)) {
    if (/^\s*\/\//.test(line) || !/\bargv\b/i.test(line) || line.includes("MOSS_PLUGIN_RUN_PROBE")) continue;
    let used = false;
    for (const m of line.matchAll(ROUTE_RE)) { found.add(m[1]!.startsWith('"') ? m[1]!.slice(1, -1) : constant(m[1]!)); used = true; }
    for (const m of line.matchAll(INCLUDES_RE)) { found.add(m[1]!); used = true; }
    if (!used && !NOT_A_ROUTE.some((x) => line.includes(x))) unexplained.push(line.trim());
  }
  return { entries: [...found].sort(), unexplained };
}
export function internalEntries(root: string): string[] {
  return routesOf(root).entries;
}

/** Phrases that mean "started" did not happen, whatever the exit code. */
const BAD_OUTPUT = ["— commands:", "unknown command", "Cannot find module", "ModuleNotFound", "Module not found"];

/** Start every entry of `binary` that isn't listed as not started: a string per problem (none = all well). */
export function internalEntryProblems(binary: string, root: string, env: NodeJS.ProcessEnv): { started: string[]; problems: string[] } {
  const started: string[] = [];
  const problems: string[] = [];
  const { entries, unexplained } = routesOf(root);
  for (const line of unexplained) problems.push(`main.ts mentions argv in its route block in a shape this check doesn't read: ${line.slice(0, 120)}`);
  for (const entry of entries) {
    if (NOT_STARTED[entry] !== undefined) continue;
    const r = runIsolated([binary, entry], env, "", 8_000);
    const text = `${r.out}${r.err}`;
    const bad = BAD_OUTPUT.find((p) => text.includes(p));
    if (text.includes("moss-core: refusing to start")) problems.push(`${entry}: the start-up audit refused it, so it was not started: ${text.slice(0, 120).replace(/\s+/g, " ")}`);
    else if (bad !== undefined) problems.push(`${entry}: ${bad}: ${text.slice(0, 120).replace(/\s+/g, " ")}`);
    else started.push(entry);
  }
  return { started, problems };
}

/** The hook wrapper as Claude Code starts a hook: `hook-shim --timeout N -- <hook>` with a pipe on stdin (the hook's JSON), no terminal, and
 *  Claude Code's kind of environment. POSIX hooks (`/bin/sh`) for exit 2 (the shim's exit is 2, its stderr passes), a JSON deny (passed on), a
 *  JSON allow (dropped), one that outlasts its timeout (skipped, exit 0), and, in an environment a release refuses (extra CAs), that the shim
 *  STILL RUNS its hook and returns the deny while `--version`, `daemon run` and `-p hook-shim` exit 78 (`expectRefusal`: a release build; false
 *  for a stand-in from source or a test-marked build). On Windows only that the wrapper's own usage answers (the route exists). */
export function hookShimProblems(binary: string, env: NodeJS.ProcessEnv, expectRefusal = true): string[] {
  const problems: string[] = [];
  const claudeEnv = { ...env, CLAUDE_PROJECT_DIR: tmpdir() };
  const shim = (timeoutMs: number, script: string, e: NodeJS.ProcessEnv = claudeEnv, stdin = '{"hook_event_name":"PreToolUse","tool_name":"Bash"}') =>
    runIsolated([binary, "hook-shim", "--timeout", String(timeoutMs), "--", "/bin/sh", "-c", script], e, stdin, 20_000);
  const row = (name: string, ok: boolean, got: unknown): void => { if (!ok) problems.push(`hook-shim: ${name}: ${JSON.stringify(got).slice(0, 240)}`); };
  if (process.platform === "win32") {
    const r = runIsolated([binary, "hook-shim"], env, "", 20_000);
    row("the route exists (its own usage answers)", r.err.includes("moss hook shim: usage"), r);
    return problems;
  }
  const DENY = `cat >/dev/null; printf '%s' '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"no"}}'`;
  const exit2 = shim(3000, "cat >/dev/null; echo blocked-by-plugin >&2; exit 2");
  row("a hook that exits 2: the shim exits 2 and its stderr passes", exit2.code === 2 && exit2.err.includes("blocked-by-plugin"), exit2);
  const deny = shim(3000, DENY);
  row("a JSON deny passes through", deny.code === 0 && deny.out.includes('"permissionDecision":"deny"'), deny);
  const allow = shim(3000, `cat >/dev/null; printf '%s' '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow"}}'`);
  row("a JSON allow is dropped", allow.code === 0 && !allow.out.includes("allow"), allow);
  const slow = shim(300, "sleep 5");
  row("a hook past its timeout is skipped (exit 0, why on stderr), and ended", slow.code === 0 && slow.err.includes("ran past 300 ms; skipped") && slow.ms < 4_000, slow);
  const saw = shim(3000, `grep -q PreToolUse && printf '%s' '{"systemMessage":"hook-saw-its-input"}'`);
  row("started as Claude Code starts one (stdin a pipe with the hook's JSON, no terminal), the hook sees its input", saw.code === 0 && saw.out.includes("hook-saw-its-input"), saw);
  // An environment a release refuses: a company CA in Claude Code's settings `env`. The shim opens no TLS connection and reads no key, so the
  // audit exempts it (exit 78 would fail open and switch off every plugin deny hook); every other start stays refused.
  const tlsEnv = { ...claudeEnv, NODE_EXTRA_CA_CERTS: "/nonexistent/ca.pem" };
  const tlsDeny = shim(3000, DENY, tlsEnv);
  row("with extra CAs in the environment the shim still RUNS its hook and returns the deny", tlsDeny.code === 0 && tlsDeny.out.includes('"permissionDecision":"deny"'), tlsDeny);
  if (expectRefusal) {
    for (const args of [["--version"], ["daemon", "run"], ["-p", "hook-shim"]]) {
      const r = runIsolated([binary, ...args], tlsEnv, "", 20_000);
      row(`\`${args.join(" ")}\` with the same extra CAs is still refused (exit 78)`, r.code === 78, r);
    }
  }
  return problems;
}

/** `build:daemon`'s line for the host binary (throws on any problem). `makeEnv` is its probe environment for a given home. */
export function internalEntriesLine(binary: string, root: string, makeEnv: (home: string) => NodeJS.ProcessEnv, expectRefusal = true): string {
  const home = mkdtempSync(join(tmpdir(), "moss-internal-entries-"));
  try {
    const env = makeEnv(home);
    // Off macOS nothing refuses a non-account HOME, so the throwaway folder is the home there (a macOS release needs the account's own, and is
    // kept from the Keychain by the seatbelt instead).
    if (process.platform !== "darwin") { env.HOME = home; env.USERPROFILE = home; }
    const { started, problems } = internalEntryProblems(binary, root, env);
    problems.push(...isolationProblems(), ...hookShimProblems(binary, env, expectRefusal));
    if (problems.length > 0) throw new Error(`internal entries: ${problems.join("; ")}`);
    return `internal entries start (${started.length} started: ${started.join(" ")}; not started: ${Object.keys(NOT_STARTED).join(" ")}); the hook shim passes exit 2, a deny, drops an allow, skips a slow hook, and runs under extra CAs while every other start is refused`;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
