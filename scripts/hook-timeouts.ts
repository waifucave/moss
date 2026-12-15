// A test hook (beforeAll, beforeEach, afterAll, afterEach) that starts a process, a build or a compile and waits on it runs under bun's
// 5 s default unless it names its own timeout: the workspaces' `bun test` passes none. On a loaded runner such a hook times out, and bun
// reports it as "(fail) (unnamed) [5001 ms]" with no file's test named (the shell gallery's build did, three times in December).
// scripts/hook-timeouts.test.ts holds every test file that runs under that default to this: a hook whose body spawns, execs or builds,
// and a teardown that awaits in a file whose setup needed a timeout, name their timeout as the hook's second argument.
//
// The scan reads the SOURCE of each test file: it finds each hook call, skips strings, template literals, comments and regular
// expressions while matching its parentheses, and looks at what the call's first argument (the hook's body) calls. A process started
// through a helper of another file is not seen: the scan finds what is written in the hook, which is what a person adding one writes.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { workspacePackages } from "./workspaces";

export const ROOT = join(import.meta.dir, "..");

/** The repo's own helpers that start, build with, or stop another process, by exact name (never a prefix: an in-process
 *  `buildFixture()` is no process): the shell gallery's build, the test harness's workerd and daemons, the headless browser's stop. */
export const PROCESS_HELPERS: readonly string[] = ["buildGallery", "startWorker", "startTestDaemon", "startDaemons"];

/** What a hook's body calls that starts or waits on another process: a spawn or exec, a Bun build or shell, a process's exit, the
 *  headless browser's shutdown, or one of PROCESS_HELPERS. */
export const SLOW_CALL = new RegExp(
  [
    String.raw`\bBun\.spawn(?:Sync)?\s*\(`, String.raw`(?<![\w.])spawn(?:Sync)?\s*\(`, String.raw`\bexecFile(?:Sync)?\s*\(`, String.raw`\bexecSync\s*\(`,
    String.raw`(?<![\w.])exec\s*\(`, String.raw`\bexecAsync\s*\(`, String.raw`\bBun\.build\s*\(`, String.raw`\bBun\.\$\s*\``, String.raw`(?<![\w.])\$\s*\``,
    String.raw`\.exited\b`, String.raw`\bbrowser\??\.shutdown\s*\(`,
    ...PROCESS_HELPERS.map((name) => String.raw`\b${name}\s*\(`),
  ].join("|"),
);

export type HookCall = { hook: string; line: number; body: string; hasTimeout: boolean };

const HOOK = /\b(beforeAll|beforeEach|afterAll|afterEach)\s*\(/g;

/** Where the regular expression or string starting at `i` ends (the index after its closing character). */
function skipQuoted(src: string, i: number, quote: string): number {
  for (let j = i + 1; j < src.length; j++) {
    const c = src[j];
    if (c === "\\") { j++; continue; }
    if (c === quote) return j + 1;
    if (c === "\n" && quote !== "`") return j + 1;
  }
  return src.length;
}

function skipRegex(src: string, i: number): number {
  let inClass = false;
  for (let j = i + 1; j < src.length; j++) {
    const c = src[j];
    if (c === "\\") { j++; continue; }
    if (c === "\n") return j;
    if (inClass) { if (c === "]") inClass = false; continue; }
    if (c === "[") inClass = true;
    else if (c === "/") return j + 1;
  }
  return src.length;
}

/** Whether a `/` at `i` starts a regular expression (not a division): what comes before it is an operator, an opener or a keyword. */
function regexAt(src: string, i: number): boolean {
  let k = i - 1;
  while (k >= 0 && /\s/.test(src[k]!)) k--;
  if (k < 0) return true;
  if (/[(,=:[!&|?{};+\-*%<>~^]/.test(src[k]!)) return true;
  const word = /(?:return|typeof|in|of|case|void|throw|await|yield)$/.exec(src.slice(Math.max(0, k - 6), k + 1));
  return word !== null && !/[\w$]/.test(src[k - word[0].length] ?? "");
}

/** The index of the parenthesis that closes the one at `open`, and the top-level commas between them; -1 when the source ends first. */
export function closeOf(src: string, open: number): { close: number; commas: number[] } {
  const commas: number[] = [];
  const stack: string[] = [];
  const pairs: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
  let i = open;
  while (i < src.length) {
    const c = src[i]!;
    const n = src[i + 1];
    if (c === "/" && n === "/") { const e = src.indexOf("\n", i); i = e < 0 ? src.length : e; continue; }
    if (c === "/" && n === "*") { const e = src.indexOf("*/", i + 2); i = e < 0 ? src.length : e + 2; continue; }
    if (c === '"' || c === "'") { i = skipQuoted(src, i, c); continue; }
    if (c === "`") { i = skipTemplate(src, i); continue; }
    if (c === "/" && regexAt(src, i)) { i = skipRegex(src, i); continue; }
    if (c in pairs) stack.push(pairs[c]!);
    else if (c === ")" || c === "]" || c === "}") {
      stack.pop();
      if (stack.length === 0) return { close: i, commas };
    } else if (c === "," && stack.length === 1) commas.push(i);
    i++;
  }
  return { close: -1, commas };
}

/** The index after a template literal starting at `i`, its `${...}` parts matched as code. */
function skipTemplate(src: string, i: number): number {
  for (let j = i + 1; j < src.length; j++) {
    const c = src[j];
    if (c === "\\") { j++; continue; }
    if (c === "`") return j + 1;
    if (c === "$" && src[j + 1] === "{") {
      // match the braces of the substitution as code, from its opening brace
      const { close } = closeBraces(src, j + 1);
      if (close < 0) return src.length;
      j = close;
    }
  }
  return src.length;
}

function closeBraces(src: string, open: number): { close: number } {
  // a `{` opens: reuse the parenthesis matcher, which tracks every opener
  const r = closeOf(src, open);
  return { close: r.close };
}

/** Every hook call in a test file's source, with its body and whether it names a timeout (a second argument). */
export function hookCalls(src: string): HookCall[] {
  const out: HookCall[] = [];
  for (const m of src.matchAll(HOOK)) {
    const at = m.index!;
    // a hook's name in a comment, a string or an import list is not a call
    const lineStart = src.lastIndexOf("\n", at) + 1;
    const before = src.slice(lineStart, at);
    if (/\/\/|^\s*\*|import\s*\{/.test(before) || /["'`]\s*$/.test(before)) continue;
    const open = at + m[0].length - 1;
    const { close, commas } = closeOf(src, open);
    if (close < 0) continue;
    const bodyEnd = commas[0] ?? close;
    const body = src.slice(open + 1, bodyEnd);
    const rest = commas.length > 0 ? src.slice(commas[0]! + 1, close).trim() : "";
    out.push({ hook: m[1]!, line: src.slice(0, at).split("\n").length, body, hasTimeout: rest.length > 0 });
  }
  return out;
}

/** The hooks of a source that name no timeout and need one:
 *  - a hook whose body starts or waits on a process or a build (SLOW_CALL);
 *  - a teardown (afterAll, afterEach) that awaits something, in a file whose setup names a timeout: what the setup started
 *    slowly, the teardown stops (a harness's stop waits up to 10 s for its process to exit). */
export function untimedSlowHooks(src: string): HookCall[] {
  const hooks = hookCalls(src);
  const slowSetup = hooks.some((h) => h.hook.startsWith("before") && h.hasTimeout);
  return hooks.filter((h) => !h.hasTimeout && (SLOW_CALL.test(h.body) || (slowSetup && h.hook.startsWith("after") && /\bawait\b/.test(h.body))));
}

/** Test files git tracks, outside vendored trees and the spikes (no CI job runs them). */
export function trackedTestFiles(root = ROOT): string[] {
  return execFileSync("git", ["ls-files", "-z", "--", "*.test.ts", "*.test.tsx"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 })
    .split("\0")
    .filter((f) => f && !f.startsWith("vendor/") && !f.startsWith("spikes/") && !f.includes("/node_modules/"));
}

/** Path prefixes (as `bun test` takes its filters) of the tests CI runs with a plain `bun test` (no `--timeout`) outside the workspaces run:
 *  ci.yml's winter-for-chrome job, the daemon's headless-browser step, the CLI's Windows server-install step and the Cowork anti-wiring step. */
export const PLAIN_BUN_TEST_DIRS: readonly string[] = [
  "extensions/winter-for-chrome/",
  "packages/core/test/browser/headless",
  "packages/cli/test/durable.test.ts", "packages/cli/test/self-update.test.ts", "packages/cli/test/plugins-install.test.ts", "packages/cli/test/server-install.test.ts", "packages/cli/test/plugin-bun-install.test.ts",
  "packages/core/test/cowork/native/anti-wiring.test.ts",
];

/** The path prefixes of the tests that run under bun's 5 s default: every workspace package `scripts/workspaces.ts run test` runs (its `test` script,
 *  not a job of its own), and PLAIN_BUN_TEST_DIRS. The core's and the CLI's own jobs, and the parity and Windows-fence workflows, pass a
 *  `--timeout` (20 s and up) to the rest of their tests. */
export function defaultTimeoutDirs(root = ROOT): string[] {
  const pkgs = workspacePackages(root).filter((p) => p.scripts.test !== undefined && !p.ownJob);
  return [...pkgs.map((p) => `${p.dir}/`), ...PLAIN_BUN_TEST_DIRS].sort();
}

/** The tracked test files that run under bun's 5 s default. */
export function defaultTimeoutTestFiles(root = ROOT): string[] {
  const dirs = defaultTimeoutDirs(root);
  return trackedTestFiles(root).filter((f) => dirs.some((d) => f.startsWith(d)));
}
