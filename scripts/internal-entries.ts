// The compiled binary's own internal entries (lane MQ, mq-16). A compiled `moss-core` has no source files: a program MOSS starts "by its
// file" (a worker, a shim, a hook wrapper) must be started as the binary itself with an internal first argument that `packages/cli/src/main.ts`
// routes. Before mq-16 several were not routed, and the binary read the argument as an unknown command and printed its help (exit 0), so what
// was meant to run silently did not. This file proves it for the binary that ships, complete by construction: the entry list is DERIVED from
// main.ts's own dispatch (`process.argv[2] === "<entry>"` and the `argv.includes("__…")` workers), each entry is STARTED (bare, stdin closed, a
// throwaway home) and must not answer with the usage text or "unknown command", and a new entry is started by default (it fails here until it
// routes). Only the few that touch the network or a Keychain are listed as not started, with their reason. Used by `build:daemon` (on the host
// binary of every OS's job) and by scripts/release/internal-entries-check.ts (the installed binary on Linux).
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Entries main.ts routes that are NOT started here, with why. */
export const NOT_STARTED: Readonly<Record<string, string>> = {
  "__fetch-probe": "makes a network request (verify:sealed-core drives it against a loopback server)",
  "__keychain-ffi-probe": "asks the OS keychain (verify:runtimes' gate)",
  "__dev-keychain-adopt": "adopts the dev Keychain items (scripts/dev-daemon.ts --transition)",
  "__verify-feed": "needs an update feed's files (build:daemon --smoke drives it)",
};

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (name !== "node_modules" && name !== "test" && name !== "tests") walk(p, out); } else if (p.endsWith(".ts") && !p.endsWith(".test.ts")) out.push(p);
  }
  return out;
}

/** Every internal entry main.ts routes, from its source: the string literals and `export const NAME = "…"` constants in `process.argv[2] === X`
 *  and `process.argv.includes("__…")`, minus the plugin run probes (compiled out of a release: `MOSS_PLUGIN_RUN_PROBE=false`). */
export function internalEntries(root: string): string[] {
  const main = readFileSync(join(root, "packages/cli/src/main.ts"), "utf8");
  const sources = [...walk(join(root, "packages/core/src")), ...walk(join(root, "packages/cli/src"))].map((f) => readFileSync(f, "utf8"));
  const constant = (name: string): string => {
    const re = new RegExp(`export const ${name}\\s*(?::\\s*string)?\\s*=\\s*"([^"]+)"`);
    for (const s of sources) { const m = re.exec(s); if (m) return m[1]!; }
    throw new Error(`main.ts routes process.argv[2] === ${name}, whose value this check can't find`);
  };
  const found = new Set<string>();
  for (const line of main.split("\n")) {
    if (/^\s*\/\//.test(line) || line.includes("MOSS_PLUGIN_RUN_PROBE")) continue;
    for (const m of line.matchAll(/process\.argv\[2\] === ([A-Za-z_]\w*|"[^"]+")/g)) found.add(m[1]!.startsWith('"') ? m[1]!.slice(1, -1) : constant(m[1]!));
    for (const m of line.matchAll(/process\.argv\.includes\("(__[\w-]+)"\)/g)) found.add(m[1]!);
  }
  return [...found].sort();
}

/** Start every entry of `binary` that isn't listed as not started: a returned string per problem (none = all well). */
export function internalEntryProblems(binary: string, root: string, env: NodeJS.ProcessEnv): { started: string[]; problems: string[] } {
  const started: string[] = [];
  const problems: string[] = [];
  for (const entry of internalEntries(root)) {
    if (NOT_STARTED[entry] !== undefined) continue;
    const r = spawnSync(binary, [entry], { env, input: "", encoding: "utf8", timeout: 8_000, killSignal: "SIGKILL" });
    const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
    if (out.includes("— commands:") || out.includes("unknown command")) problems.push(`${entry}: the binary answered with its usage text / unknown command: ${out.slice(0, 120).replace(/\s+/g, " ")}`);
    else started.push(entry);
  }
  return { started, problems };
}

/** The hook wrapper as Claude Code starts a hook: the binary's `hook-shim --timeout N -- <hook>` with a pipe on stdin (the hook's JSON), no
 *  terminal, and Claude Code's kind of environment. POSIX hooks (`/bin/sh`) for exit 2 (the shim's exit is 2, its stderr passes), a JSON
 *  deny (passed on), a JSON allow (dropped) and one that outlasts its timeout (skipped, exit 0); on Windows only that the wrapper's own
 *  usage answers (the route exists). */
export function hookShimProblems(binary: string, env: NodeJS.ProcessEnv): string[] {
  const problems: string[] = [];
  const shim = (timeoutMs: number, script: string, stdin = '{"hook_event_name":"PreToolUse","tool_name":"Bash"}') => {
    const t0 = Date.now();
    const r = spawnSync(binary, ["hook-shim", "--timeout", String(timeoutMs), "--", "/bin/sh", "-c", script], { env: { ...env, CLAUDE_PROJECT_DIR: tmpdir() }, input: stdin, encoding: "utf8", timeout: 20_000, killSignal: "SIGKILL" });
    return { code: r.status, out: r.stdout ?? "", err: r.stderr ?? "", ms: Date.now() - t0 };
  };
  const row = (name: string, ok: boolean, got: unknown): void => { if (!ok) problems.push(`hook-shim: ${name}: ${JSON.stringify(got).slice(0, 240)}`); };
  if (process.platform === "win32") {
    const r = spawnSync(binary, ["hook-shim"], { env, input: "", encoding: "utf8", timeout: 20_000 });
    row("the route exists (its own usage answers)", (r.stderr ?? "").includes("moss hook shim: usage"), { code: r.status, err: r.stderr });
    return problems;
  }
  const exit2 = shim(3000, "cat >/dev/null; echo blocked-by-plugin >&2; exit 2");
  row("a hook that exits 2: the shim exits 2 and its stderr passes", exit2.code === 2 && exit2.err.includes("blocked-by-plugin"), exit2);
  const deny = shim(3000, `cat >/dev/null; printf '%s' '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"no"}}'`);
  row("a JSON deny passes through", deny.code === 0 && deny.out.includes('"permissionDecision":"deny"'), deny);
  const allow = shim(3000, `cat >/dev/null; printf '%s' '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow"}}'`);
  row("a JSON allow is dropped", allow.code === 0 && !allow.out.includes("allow"), allow);
  const slow = shim(300, "sleep 5");
  row("a hook past its timeout is skipped (exit 0, why on stderr), and ended", slow.code === 0 && slow.err.includes("ran past 300 ms; skipped") && slow.ms < 4_000, slow);
  const saw = shim(3000, `grep -q PreToolUse && printf '%s' '{"systemMessage":"hook-saw-its-input"}'`);
  row("started as Claude Code starts one (stdin a pipe with the hook's JSON, no terminal), the hook sees its input", saw.code === 0 && saw.out.includes("hook-saw-its-input"), saw);
  // A release refuses to start in an environment that gives it TLS trust (the door audit, before any route): for the shim that is its own refusal
  // exit (78), which Claude Code reads as a hook error that blocks nothing; it must never be 2, which would block every tool.
  const tls = spawnSync(binary, ["hook-shim", "--timeout", "3000", "--", "/bin/sh", "-c", "exit 0"], { env: { ...env, NODE_EXTRA_CA_CERTS: "/nonexistent/ca.pem" }, input: "{}", encoding: "utf8", timeout: 20_000, killSignal: "SIGKILL" });
  row("an environment the release refuses (extra CAs) never ends the shim with 2 (Claude Code's block)", tls.status !== 2, { code: tls.status, err: tls.stderr });
  return problems;
}

/** `build:daemon`'s line for the host binary (throws on any problem). `makeEnv` is its probe environment for a given home. */
export function internalEntriesLine(binary: string, root: string, makeEnv: (home: string) => NodeJS.ProcessEnv): string {
  const home = mkdtempSync(join(tmpdir(), "moss-internal-entries-"));
  try {
    const env = makeEnv(home);
    const { started, problems } = internalEntryProblems(binary, root, env);
    problems.push(...hookShimProblems(binary, env));
    if (problems.length > 0) throw new Error(`internal entries: ${problems.join("; ")}`);
    return `internal entries start (${started.length} started: ${started.join(" ")}; not started: ${Object.keys(NOT_STARTED).join(" ")}); the hook shim passes exit 2, a deny, drops an allow, skips a slow hook`;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
