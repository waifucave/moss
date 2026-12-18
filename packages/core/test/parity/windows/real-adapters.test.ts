// Parity rows, Windows, REAL adapters (CI job "parity · windows (real agent adapters)", MOSS_REAL_ADAPTERS=1; skipped otherwise,
// and a person's machine never downloads). The real pinned Claude Code and Codex ACP adapters are fetched from the public npm
// registry through the engine's own hash-checked code and started on this Bun, as the engine starts them. The person's `claude`
// and `codex` are stand-ins laid out the way npm installs them on Windows (a `.cmd` shim beside a `node.exe`, over the package's
// entry; for codex also the native `codex.exe` the package vendors, here a Bun-compiled stand-in), and record that they were reached.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SystemClock } from "../../../src/clock/system-clock";
import { FakeFence } from "../../../src/contracts/fakes/fence";
import { AdapterStore } from "../../../src/agents/adapter/store";
import { AcpAgentBackend, type AcpStartSpec } from "../../../src/agents/backend";
import { readAdapter } from "../../../src/agents/plugin-backends";
import { bundledBackends } from "../../../src/agents/testing/bundled-backends";

const on = process.platform === "win32" && process.env["MOSS_REAL_ADAPTERS"] === "1";
setDefaultTimeout(600_000);
const temps: string[] = [];
// Windows holds the folder of a binary that has just exited for a moment (EBUSY on the stand-in codex.exe's folder, as the CLI's
// compile-core cleanup met): the removal is tried again, bounded; any other error, or the last try's, is thrown.
function removeFolder(path: string): void {
  for (let attempt = 1; ; attempt++) {
    try {
      rmSync(path, { recursive: true, force: true });
      return;
    } catch (e) {
      if (attempt >= 10 || !["EBUSY", "EPERM", "EACCES", "ENOTEMPTY"].includes((e as NodeJS.ErrnoException).code ?? "")) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
    }
  }
}
afterAll(() => {
  for (const d of temps.splice(0)) removeFolder(d);
});
const put = (path: string, body: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
};

/** npm's own `.cmd` shim for a global bin: a `node.exe` beside it is preferred, then the package's entry. */
const npmShim = (entry: string) =>
  [
    "@ECHO off", "GOTO start", ":find_dp0", "SET dp0=%~dp0", "EXIT /b", ":start", "SETLOCAL", "CALL :find_dp0", "",
    'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ") ELSE (", '  SET "_prog=node"', "  SET PATHEXT=%PATHEXT:;.JS;=;%", ")", "",
    `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${entry}" %*`, "",
  ].join("\r\n");

/** The stand-in program: `--version` prints the line; anything else is recorded (a count of arguments, never the arguments),
 *  and every JSON-RPC request on stdin gets an empty result, so an adapter that drives it over JSON-RPC gets as far as it can. */
const standIn = (record: string, version: string) =>
  [
    `const fs = require("node:fs");`,
    `const args = process.argv.slice(2);`,
    `if (args[0] === "--version") { console.log(${JSON.stringify(version)}); process.exit(0); }`,
    `fs.appendFileSync(${JSON.stringify(record)}, "run " + args.length + "\\n");`,
    `let buf = "";`,
    `process.stdin.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\\n")) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (!l.trim()) continue; let m; try { m = JSON.parse(l); } catch { continue; }`,
    `  if (typeof m.method === "string") fs.appendFileSync(${JSON.stringify(record)}, "method " + m.method.slice(0, 64) + "\\n");`,
    `  if (m.id !== undefined && typeof m.method === "string") process.stdout.write(JSON.stringify({ id: m.id, result: m.method === "initialize" ? { userAgent: "stand-in" } : {} }) + "\\n"); } });`,
    `process.stdin.on("end", () => process.exit(0));`,
    "",
  ].join("\n");

/** The lines of the fetched adapter that say what it does with the program's path (printed, for reading the start code). */
function startCodeLines(root: string): string[] {
  const out: string[] = [];
  const re = /CODEX_PATH|CLAUDE_CODE_EXECUTABLE|pathToClaudeCodeExecutable|isNative/;
  const walk = (dir: string, depth: number) => {
    if (depth > 6 || out.length >= 14) return;
    for (const n of readdirSync(dir)) {
      const p = join(dir, n);
      const st = statSync(p, { throwIfNoEntry: false });
      if (!st) continue;
      if (st.isDirectory()) walk(p, depth + 1);
      else if (/\.(m?js|cjs)$/.test(n) && st.size < 8_000_000) {
        for (const line of readFileSync(p, "utf8").split("\n")) {
          if (out.length < 14 && re.test(line)) out.push(`${p.slice(root.length)}: ${line.trim().slice(0, 240)}`);
        }
      }
    }
  };
  walk(root, 0);
  return out;
}

async function reach(id: "claude-code" | "codex"): Promise<void> {
  const b = bundledBackends()[id]!;
  const dir = mkdtempSync(join(tmpdir(), `moss-real-win-${id}-`));
  temps.push(dir);
  const bin = join(dir, "npm");
  const home = join(dir, "home");
  const root = join(dir, "project");
  const record = join(dir, "program.record");
  for (const d of [bin, home, root, join(dir, "setup")]) mkdirSync(d, { recursive: true });
  writeFileSync(record, "");
  copyFileSync(process.execPath, join(bin, "node.exe"));
  if (id === "claude-code") {
    const entry = join(bin, "node_modules", "@anthropic-ai", "claude-code", "cli.js");
    put(entry, standIn(record, "2.1.316 (Claude Code)"));
    put(join(bin, "claude.cmd"), npmShim("node_modules\\@anthropic-ai\\claude-code\\cli.js"));
  } else {
    const pkg = join(bin, "node_modules", "@openai", "codex");
    put(join(pkg, "package.json"), "{}");
    put(join(pkg, "bin", "codex.js"), standIn(record, "codex-cli 0.100.0"));
    // The native binary the package vendors, as npm nests it: a Bun-compiled stand-in (no download: the host's own Bun).
    const script = join(dir, "codex.standin.js");
    put(script, standIn(record, "codex-cli 0.100.0"));
    const exe = join(pkg, "node_modules", "@openai", "codex-win32-x64", "vendor", "x86_64-pc-windows-msvc", "codex", "codex.exe");
    mkdirSync(dirname(exe), { recursive: true });
    const built = spawnSync(process.execPath, ["build", "--no-macros", "--compile", script, "--outfile", exe], { encoding: "utf8" });
    if (built.status !== 0 || !existsSync(exe)) throw new Error(`the stand-in codex.exe wasn't built: ${built.stderr.slice(0, 400)}`);
    put(join(bin, "codex.cmd"), npmShim("node_modules\\@openai\\codex\\bin\\codex.js"));
  }

  const frames: string[] = [];
  const stderr: Buffer[] = [];
  const pids: number[] = [];
  const store = new AdapterStore({ home: join(dir, "moss") });
  const adapter = readAdapter(b.folder, b.file.adapter!);
  const backend = new AcpAgentBackend({
    id, pluginId: b.pluginId, bundled: true, name: b.name, quirks: b.quirks, clock: new SystemClock(),
    baseEnv: { ...process.env, PATH: `${bin};${process.env["PATH"] ?? ""}`, HOME: home, USERPROFILE: home } as Record<string, string>,
    adapter, adapters: store, runtime: () => process.execPath, startTimeoutMs: 90_000,
    wire: () => ({
      tap: (dirn: "in" | "out", m: unknown) => { const x = m as { method?: string; id?: unknown; result?: unknown }; if (frames.length < 40) frames.push(`${dirn} ${x.method ?? (x.result !== undefined ? "result" : "?")}`); },
      stderr: (c: Uint8Array) => { stderr.push(Buffer.from(c)); }, launched: (pid: number) => { pids.push(pid); }, setupDir: join(dir, "setup"),
    }),
  });
  await backend.adapterOffer();
  await backend.provideAdapter();
  const d = await backend.detect();
  const placedAt = store.entryOf(adapter);
  console.log(`[parity] windows ${id}: detect installed=${d.installed} identityOk=${d.identityOk} reason=${d.reason ?? "-"}`);
  for (const l of startCodeLines(dirname(dirname(placedAt)))) console.log(`[parity] windows ${id} adapter code: ${l}`);
  const spec: AcpStartSpec = {
    sessionId: "s_par", root, fence: new FakeFence({ home, mossHome: join(dir, "moss") }).policy(),
    bridge: { name: "moss-bridge", command: "C:\\nonexistent\\moss-core.exe", args: ["bridge"], env: { MOSS_BRIDGE_TOKEN: "placeholder" }, tools: ["SendMessage"] },
    admitted: { path: d.path!, version: d.version!, ...(d.sha256 === undefined ? {} : { sha256: d.sha256 }) },
  };
  let startError: string | undefined;
  let session: Awaited<ReturnType<AcpAgentBackend["start"]>> | undefined;
  try {
    session = await backend.start(spec);
  } catch (e) {
    startError = e instanceof Error ? e.message : String(e);
  } finally {
    await session?.stop().catch(() => undefined);
    for (const pid of pids) {
      try {
        process.kill(pid);
      } catch { /* gone */ }
    }
  }
  const lines = readFileSync(record, "utf8").split("\n").filter(Boolean);
  const reached = lines.some((l) => l.startsWith("run "));
  console.log(`[parity] windows ${id}: adapter fetched and started; wire=${frames.slice(0, 8).join(",")}; session ${startError === undefined ? "opened" : `failed: ${startError.slice(0, 300)}`}; the person's program reached=${reached} records=${JSON.stringify(lines.slice(0, 6))}`);
  if (!reached) console.log(`[parity] windows ${id}: adapter stderr tail:\n${Buffer.concat(stderr).toString("utf8").slice(-2500)}`);
  expect(d.installed && d.identityOk).toBe(true);
  expect(frames.some((f) => f === "in result")).toBe(true); // initialize answered: the real adapter runs on Windows
  expect(reached).toBe(true);
}

describe.skipIf(!on)("parity · windows · the real adapters reach an npm-installed agent CLI", () => {
  test("Claude Code's adapter reaches claude (.cmd shim over its package entry)", () => reach("claude-code"));
  test("Codex's adapter reaches codex (.cmd shim; the vendored native exe)", () => reach("codex"));
});
