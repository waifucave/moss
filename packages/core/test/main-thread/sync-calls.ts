// The inventory of synchronous calls in the engine's source that can wait on a folder, a process or another program:
// every reference to a sync function of `node:fs` or `node:child_process` (called, or passed on as a value: `lstat =
// lstatSync`, `o.rename ?? renameSync`; imported, required or `await import`ed), `Bun.spawnSync`, `Bun.sleepSync`, `Bun.which`,
// a Glob's `scanSync`, `Atomics.wait`, and the file, security, process and wait functions of the system libraries called
// through FFI (`k.CreateFileW!(…)`, `c.openat(…)`; a plain name such as `close` or `poll` only in a file that uses FFI).
//
// Read with the TypeScript parser, so comments and strings never count and an import's local name (`readFileSync as rf`)
// is followed. Keyed by file, call and count, never by line: an edit that moves a call changes nothing here.
//
// Deliberately out: sqlite (its own store, under the MOSS home), crypto and compression (CPU, no wait), and the test
// support folders inside src (`tests/`, `testing/`, `fakes/`), which the engine does not load.
//
//   bun test/main-thread/sync-calls.ts --write     rewrite sync-calls.txt from the source, keeping every reason already
//                                                  given; a new entry gets "UNJUDGED", which the test refuses until judged
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import * as fs from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import ts from "typescript";

export const SRC = join(import.meta.dir, "..", "..", "src");
export const LIST = join(import.meta.dir, "sync-calls.txt");

/** The sync functions of the modules that can wait: every `*Sync` of node:fs, and child_process's. */
const FS_SYNC = new Set(Object.keys(fs).filter((k) => k.endsWith("Sync")));
const CP_SYNC = new Set(["execSync", "execFileSync", "spawnSync"]);
const MODULES: Record<string, Set<string>> = { "node:fs": FS_SYNC, fs: FS_SYNC, "node:child_process": CP_SYNC, child_process: CP_SYNC };
/** MOSS's own blocking questions to a program (`platform/program-answer.ts`) and to git (`platform/git-ask.ts`), counted where they are asked: their callers
 *  would leave the list otherwise. */
const OWN_SYNC = new Set(["programAnswer", "askGit"]);
const syncOf = (specifier: string): Set<string> | undefined => MODULES[specifier] ?? (/(^|\/)(program-answer|git-ask)$/.test(specifier) ? OWN_SYNC : undefined);
const BUN_SYNC = new Set(["spawnSync", "sleepSync", "which"]);
/** System library functions called through FFI that open, look at, change or wait on a file, a folder or a process. */
export const FFI_CALLS = new Set([
  "RegGetValueW", "CreateFileW", "GetFileAttributesW", "GetFileAttributesExW", "GetLongPathNameW", "GetShortPathNameW", "FindFirstFileW", "FindFirstFileExW",
  "FindNextFileW", "GetFinalPathNameByHandleW", "GetFileInformationByHandle", "GetFileInformationByHandleEx", "SetSecurityInfo", "GetSecurityInfo",
  "SetNamedSecurityInfoW", "GetNamedSecurityInfoW", "SetFileSecurityW", "GetFileSecurityW", "MoveFileExW", "MoveFileW", "DeleteFileW",
  "RemoveDirectoryW", "CreateDirectoryW", "GetVolumeInformationW", "GetVolumeInformationByHandleW", "GetVolumePathNameW", "DeviceIoControl",
  "ReadFile", "WriteFile", "FlushFileBuffers", "CreateHardLinkW", "CreateSymbolicLinkW", "WaitForSingleObject", "WaitForMultipleObjects",
  "ConnectNamedPipe", "CreateProcessW", "CreateProcessAsUserW", "CreateProcessWithLogonW", "LogonUserW", "CreateToolhelp32Snapshot",
  "openat", "unlinkat", "mkdirat", "renameat", "renameatx_np", "renameat2", "fstatat", "readlinkat", "linkat", "symlinkat", "fchmodat", "fchownat",
  "getattrlist", "fgetattrlist", "statfs", "fstatfs", "getxattr", "fgetxattr", "setxattr", "fsetxattr", "waitpid", "flock",
  "CloseHandle", "FindFirstFileNameW", "FindNextFileNameW", "TerminateProcess", "TerminateJobObject", "AssignProcessToJobObject", "LockFileEx",
  "UnlockFileEx", "GetFileType", "NtQueryInformationFile", "GetNamedPipeInfo", "RmStartSession", "RmRegisterResources", "RmGetList", "RmEndSession",
  "waitid", "acl_get_file", "fclonefileat", "mknodat", "renamex_np",
]);
/** The same for names too plain to tell from a method of anything else (`x.close()`): counted only in a file that uses FFI. */
export const FFI_PLAIN_CALLS = new Set(["close", "read", "write", "poll", "connect", "recvmsg", "sendmsg", "readdir", "fdopendir", "closedir", "fcntl", "ioctl", "dup2"]);

/** The folders inside src that hold test support only. */
const TEST_SUPPORT = /(^|\/)(tests|testing|fakes)\//;

export function sourceFiles(dir = SRC): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") && !e.name.endsWith(".d.ts")) out.push(p);
    }
  };
  walk(dir);
  return out.map((p) => relative(dir, p).split(sep).join("/")).filter((p) => !TEST_SUPPORT.test(p)).sort();
}

/** Each sync call's name in one file, with how many times it is referenced there. */
export function syncCallsIn(text: string, file = "x.ts"): Map<string, number> {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const named = new Map<string, string>(); // a local binding → the module's own name
  const spaces = new Map<string, Set<string>>(); // `fs` of `import * as fs`, `import fs` → its sync set
  let usesFfi = false;
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue;
    if (st.moduleSpecifier.text === "bun:ffi" || /(^|\/)ffi$/.test(st.moduleSpecifier.text)) usesFfi = true;
    const set = syncOf(st.moduleSpecifier.text);
    const c = st.importClause;
    if (set === undefined || c === undefined || c.isTypeOnly) continue;
    if (c.name !== undefined) spaces.set(c.name.text, set);
    const b = c.namedBindings;
    if (b !== undefined && ts.isNamespaceImport(b)) spaces.set(b.name.text, set);
    if (b !== undefined && ts.isNamedImports(b)) {
      for (const el of b.elements) {
        const orig = (el.propertyName ?? el.name).text;
        if (set.has(orig) && !el.isTypeOnly) named.set(el.name.text, orig);
      }
    }
  }
  const out = new Map<string, number>();
  const add = (k: string) => out.set(k, (out.get(k) ?? 0) + 1);
  const inType = (n: ts.Node): boolean => {
    for (let p = n.parent; p !== undefined; p = p.parent) {
      if (ts.isTypeNode(p) || ts.isTypeQueryNode(p)) return true;
      if (ts.isStatement(p) || ts.isExpressionStatement(p)) return false;
    }
    return false;
  };
  /** The module set of `require("node:fs")` or `import("node:fs")` (awaited or not), else undefined. */
  const loaded = (e: ts.Expression | undefined): Set<string> | undefined => {
    while (e !== undefined && (ts.isAwaitExpression(e) || ts.isParenthesizedExpression(e) || ts.isAsExpression(e))) e = e.expression;
    if (e === undefined || !ts.isCallExpression(e) || e.arguments.length !== 1 || !ts.isStringLiteral(e.arguments[0]!)) return undefined;
    const isRequire = ts.isIdentifier(e.expression) && e.expression.text === "require";
    if (!isRequire && e.expression.kind !== ts.SyntaxKind.ImportKeyword) return undefined;
    return syncOf((e.arguments[0] as ts.StringLiteral).text);
  };
  const visit = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n)) return;
    // `const { readSync } = require("node:fs")`, `const fs = await import("node:fs")`.
    if (ts.isVariableDeclaration(n)) {
      const set = loaded(n.initializer);
      if (set !== undefined && ts.isIdentifier(n.name)) spaces.set(n.name.text, set);
      if (set !== undefined && ts.isObjectBindingPattern(n.name)) {
        for (const el of n.name.elements) {
          const orig = el.propertyName !== undefined && ts.isIdentifier(el.propertyName) ? el.propertyName.text : ts.isIdentifier(el.name) ? el.name.text : undefined;
          if (orig !== undefined && set.has(orig) && ts.isIdentifier(el.name)) named.set(el.name.text, orig);
        }
      }
    }
    // `require("node:fs").realpathSync(…)`.
    if (ts.isPropertyAccessExpression(n) && !ts.isIdentifier(n.expression) && loaded(n.expression)?.has(n.name.text) === true) add(n.name.text);
    // Bun's Glob walks a folder synchronously in `scanSync`.
    if (ts.isPropertyAccessExpression(n) && n.name.text === "scanSync") add("Glob.scanSync");
    if (ts.isIdentifier(n) && named.has(n.text) && !inType(n)) {
      const p = n.parent;
      // Not the name of a property (`x.readFileSync` of something else, `{ lstat: … }`'s key), nor a declaration.
      const asProperty = (ts.isPropertyAccessExpression(p) && p.name === n) || (ts.isPropertyAssignment(p) && p.name === n) || ((ts.isFunctionDeclaration(p) || ts.isVariableDeclaration(p) || ts.isParameter(p) || ts.isMethodDeclaration(p) || ts.isBindingElement(p)) && (p.name === n || (ts.isBindingElement(p) && p.propertyName === n)));
      if (!asProperty) add(named.get(n.text)!);
    }
    if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression)) {
      const set = spaces.get(n.expression.text);
      if (set !== undefined && set.has(n.name.text)) add(n.name.text);
      if (n.expression.text === "Bun" && BUN_SYNC.has(n.name.text)) add(`Bun.${n.name.text}`);
      if (n.expression.text === "Atomics" && n.name.text === "wait") add("Atomics.wait");
    }
    if (ts.isCallExpression(n)) {
      let callee: ts.Expression = n.expression;
      const asserted = ts.isNonNullExpression(callee);
      while (ts.isNonNullExpression(callee) || ts.isParenthesizedExpression(callee)) callee = callee.expression;
      // A plain name is a library's when it is called through the library's symbols: `lib.symbols.close(…)`, `c.close!(…)`,
      // `lib.poll(…)` (the names the engine gives its FFI handles), never `this.close()` or `stream.write(…)`.
      const ffiHandle = (e: ts.Expression): boolean => (ts.isPropertyAccessExpression(e) && e.name.text === "symbols") || (ts.isIdentifier(e) && /^(lib|libc|c|k|l|at|sys)$/.test(e.text));
      const plainOk = usesFfi && ts.isPropertyAccessExpression(callee) && FFI_PLAIN_CALLS.has(callee.name.text) && (asserted || ffiHandle(callee.expression));
      if (ts.isPropertyAccessExpression(callee) && (FFI_CALLS.has(callee.name.text) || plainOk) && !(ts.isIdentifier(callee.expression) && (callee.expression.text === "Bun" || spaces.has(callee.expression.text)))) add(`ffi ${callee.name.text}`);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

export interface Entry { file: string; call: string; n: number; reason: string }

/** Every entry the source has now, sorted by file then call (plain code-point order, the same on every system). */
export function scan(dir = SRC): Entry[] {
  const out: Entry[] = [];
  for (const file of sourceFiles(dir)) {
    const text = readFileSync(join(dir, file), "utf8").replace(/\r\n/g, "\n");
    for (const [call, n] of syncCallsIn(text, file)) out.push({ file, call, n, reason: "" });
  }
  return out.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.call < b.call ? -1 : a.call > b.call ? 1 : 0));
}

/** The checked-in list: `<file> | <call> | <count> | <reason>`, `#` lines and blank lines ignored. */
export function parseList(text: string): Entry[] {
  const out: Entry[] = [];
  for (const raw of text.replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const [file, call, n, ...rest] = line.split(" | ");
    out.push({ file: file!.trim(), call: (call ?? "").trim(), n: Number(n), reason: rest.join(" | ").trim() });
  }
  return out;
}

export const HEADER = `# The engine's synchronous calls that can wait on a folder, a process or another program (test/main-thread/sync-calls.ts).
# One line per file and call: <file under packages/core/src> | <call> | <how many> | <reason>.
# A reason says why the call can't hold the engine's main thread on a folder it doesn't own, or puts it in a group:
#   TO FIX (LS)          lane LS makes it asynchronous or takes it off the main thread
#   NOT YET JUDGED (LS)  not read yet; lane LS judges it
#   kept sync: <why>     judged: it stays synchronous, for the reason given
#   off the main thread: generated, never typed: daemon.ts doesn't reach the file by its imports, and a worker, a child
#                        process or the CLI does (OFF_MAIN_ENTRIES)
# After adding, moving or removing a call: bun test/main-thread/sync-calls.ts --write (from packages/core), then give each
# UNJUDGED line its reason.
`;

export function render(entries: readonly Entry[]): string {
  return HEADER + "\n" + entries.map((e) => `${e.file} | ${e.call} | ${e.n} | ${e.reason}`).join("\n") + "\n";
}

/** The engine's main thread: everything `daemon.ts` reaches by its imports (static, re-exports, `import()`, `require`). */
export const MAIN_ENTRY = "daemon.ts";
/** What runs off the engine's main thread, each started by its file or by an internal first argument of `moss-core`
 *  (test/compiled-entrypoints.test.ts lists how each is reached): a file only these reach never runs on the engine's
 *  main thread. The order is the one a reason names when several reach a file. */
export const OFF_MAIN_ENTRIES: readonly { file: string; what: string }[] = [
  { file: "runtime-sdk/embedded-worker-entry.ts", what: "the embedded session worker" },
  { file: "runtime-sdk/project-keys-worker.ts", what: "the project keys and member setup worker" },
  { file: "runtime-sdk/runtime-workflow-worker-entry.ts", what: "the runtime workflow worker process" },
  { file: "workflows/subprocess-entry.ts", what: "the workflow worker process" },
  { file: "plugin-host/process-main.ts", what: "the plugin host process" },
  { file: "plugin-host/worker-main.ts", what: "a plugin's worker" },
  { file: "registry/client-build-main.ts", what: "the plugin builder process" },
  { file: "computer-use/worker/entry.ts", what: "the automation worker process" },
  { file: "cowork/git/read-parser-entry.ts", what: "the git read parser process" },
  { file: "cowork/native/fd-receiver-worker.ts", what: "the fd receiver worker" },
  { file: "fence/win-profile-worker.ts", what: "the Windows profile worker" },
  { file: "fence/linux-supervisor-worker.ts", what: "the Linux sandbox's supervisor worker" },
  { file: "fence/linux-sandbox-shim.ts", what: "the Linux sandbox shim process" },
  { file: "fence/linux-bus-relay.ts", what: "the Linux bus relay process" },
  { file: "agents/claude-code/hook-shim.ts", what: "the hook shim process" },
  { file: "agents/bridge/main.ts", what: "the agent bridge process" },
  { file: "agents/code-agent/relay.ts", what: "the code-agent CLI" },
  { file: "index.ts", what: "the CLI and the app (the package's own exports), not the engine" },
];
export const OFF_MAIN = "off the main thread: ";

/** The files `file` imports, as paths under `dir` (type-only imports, which leave nothing at run time, are not edges). */
function importsOf(dir: string, file: string): string[] {
  const text = readFileSync(join(dir, file), "utf8");
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const specs: string[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      const c = n.importClause;
      const allTypes = c !== undefined && (c.isTypeOnly || (c.name === undefined && c.namedBindings !== undefined && ts.isNamedImports(c.namedBindings) && c.namedBindings.elements.length > 0 && c.namedBindings.elements.every((e) => e.isTypeOnly)));
      if (!allTypes) specs.push(n.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(n) && n.moduleSpecifier !== undefined && ts.isStringLiteral(n.moduleSpecifier) && !n.isTypeOnly) {
      specs.push(n.moduleSpecifier.text);
    } else if (ts.isCallExpression(n) && n.arguments.length >= 1 && ts.isStringLiteral(n.arguments[0]!) && (n.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(n.expression) && n.expression.text === "require"))) {
      specs.push((n.arguments[0] as ts.StringLiteral).text);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  const out: string[] = [];
  for (const spec of specs) {
    let base: string | undefined;
    if (spec.startsWith(".")) base = join(dirname(join(dir, file)), spec);
    else if (spec === "@waifucave/moss-core") base = join(dir, "index");
    else if (spec === "@waifucave/moss-core/embedded-worker") base = join(dir, "runtime-sdk", "embedded-worker-entry");
    if (base === undefined) continue;
    const stem = base.replace(/\.(js|ts)$/, "");
    for (const c of [`${stem}.ts`, `${stem}.tsx`, join(stem, "index.ts")]) {
      if (existsSync(c)) { out.push(relative(dir, c).split(sep).join("/")); break; }
    }
  }
  return out;
}

/** Every file `from` reaches by its imports. */
export function reachFrom(dir: string, from: string, cache = new Map<string, string[]>()): Set<string> {
  const seen = new Set<string>([from]);
  const todo = [from];
  while (todo.length > 0) {
    const f = todo.pop()!;
    let next = cache.get(f);
    if (next === undefined) { next = importsOf(dir, f); cache.set(f, next); }
    for (const g of next) if (!seen.has(g)) { seen.add(g); todo.push(g); }
  }
  return seen;
}

/** For each file the engine's main entry doesn't reach and an off-main entry does: the generated reason, naming the first such entry. */
export function offMainReasons(dir = SRC): Map<string, string> {
  const cache = new Map<string, string[]>();
  const main = reachFrom(dir, MAIN_ENTRY, cache);
  const out = new Map<string, string>();
  for (const e of OFF_MAIN_ENTRIES) {
    for (const f of reachFrom(dir, e.file, cache)) if (!main.has(f) && !out.has(f)) out.set(f, `${OFF_MAIN}${e.what} (${e.file})`);
  }
  return out;
}

/** A line's reason after a regenerate: an off-main file's unjudged line gets its generated reason; a generated reason that no
 *  longer holds goes back to UNJUDGED; every other reason (a person's judgment) stays. */
export function regeneratedReason(reason: string | undefined, off: string | undefined): string {
  if (reason === undefined || reason === "UNJUDGED" || reason === "NOT YET JUDGED (LS)") return off ?? (reason ?? "UNJUDGED");
  if (reason.startsWith(OFF_MAIN)) return off ?? "UNJUDGED";
  return reason;
}

if (import.meta.main && process.argv.includes("--write")) {
  let kept = new Map<string, string>();
  try { kept = new Map(parseList(readFileSync(LIST, "utf8")).map((e) => [`${e.file}\0${e.call}`, e.reason])); } catch { /* none yet */ }
  const off = offMainReasons();
  const now = scan().map((e) => ({ ...e, reason: regeneratedReason(kept.get(`${e.file}\0${e.call}`), off.get(e.file)) }));
  writeFileSync(LIST, render(now));
  console.log(`sync-calls.txt: ${now.length} entries, ${now.reduce((n, e) => n + e.n, 0)} references`);
}
