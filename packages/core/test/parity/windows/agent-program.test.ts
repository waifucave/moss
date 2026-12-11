// Parity rows, Windows: an agent CLI the person installed with npm (`claude`, `codex`: a `.cmd` shim on PATH) is handed
// to MOSS's adapter as something the adapter can start. The adapter runs on MOSS's Bun, which refuses to spawn a `.cmd`
// (EINVAL), so the path that reaches it in CLAUDE_CODE_EXECUTABLE / CODEX_PATH must be a `.js` entry or a native `.exe`.
// The fixture is laid out the way npm lays a global install out: `<prefix>\<name>.cmd`, `<prefix>\node.exe` (npm's shim
// prefers one beside it), and `<prefix>\node_modules\<pkg>\...`. The stand-in for a native binary is System32's own exe.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AgentQuirks } from "../../../src/contracts/agent-backend";
import { FakeClock } from "../../../src/contracts/fakes/clock";
import { FakeFence } from "../../../src/contracts/fakes/fence";
import { WELL_BEHAVED_QUIRKS } from "../../../src/contracts/fakes/agent-backend";
import { AcpAgentBackend, type AcpStartSpec } from "../../../src/agents/backend";
import { AdapterStore } from "../../../src/agents/adapter/store";
import { FakeRegistry, publishAdapter } from "../../../src/agents/testing/fake-npm";

const temps: string[] = [];
afterAll(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});
const folder = (what: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `moss-par-${what}-`)));
  temps.push(d);
  return d;
};
const put = (path: string, body: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
};

/** npm's own `.cmd` shim for a global bin (cmd-shim 7): node.exe beside it when there is one, the package's entry. */
const npmShim = (entry: string) =>
  [
    "@ECHO off", "GOTO start", ":find_dp0", "SET dp0=%~dp0", "EXIT /b", ":start", "SETLOCAL", "CALL :find_dp0", "",
    'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ") ELSE (", '  SET "_prog=node"', "  SET PATHEXT=%PATHEXT:;.JS;=;%", ")", "",
    `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${entry}" %*`, "",
  ].join("\r\n");

const QUIRKS: AgentQuirks = {
  ...WELL_BEHAVED_QUIRKS,
  launch: { ...WELL_BEHAVED_QUIRKS.launch, identity: { versionArgs: ["--version"], versionPattern: "^(\\d+\\.\\d+\\.\\d+)\\s*$" }, envAllow: ["CLAUDE_CODE_EXECUTABLE_PASSED"], versions: ">=0.100.0 <0.200.0" },
};

const system32 = () => join(process.env["SystemRoot"] ?? "C:\\Windows", "System32");

/** Starts a backend whose adapter MOSS provides (a stand-in entry that writes down what it was handed and exits). */
async function handed(uses: { program: string; env: string; identity: { versionArgs: string[]; versionPattern: string } }, prefix: string): Promise<string | null> {
  const home = folder("home");
  const dump = join(folder("dump"), "dump.json");
  const entry = `require("node:fs").writeFileSync(${JSON.stringify(dump)}, JSON.stringify({ v: process.env[${JSON.stringify(uses.env)}] ?? null })); process.exit(0);`;
  const reg = new FakeRegistry();
  const decl = publishAdapter(reg, { name: "@fake/agent-adapter", version: "0.100.0", files: { "dist/index.js": entry }, uses: [uses], deps: [{ name: "zod", version: "4.6.7" }] });
  const store = new AdapterStore({ home, download: reg.fetch });
  const backend = new AcpAgentBackend({
    id: "par-agent", pluginId: "x/par-agent", bundled: true, name: "Par", quirks: QUIRKS, clock: new FakeClock(), os: "linux",
    command: { program: "agent-acp", acpArgs: [] },
    baseEnv: { ...process.env, PATH: `${prefix};${system32()}`, HOME: home } as Record<string, string>,
    adapter: decl, adapters: store, runtime: () => process.execPath,
  });
  await backend.provideAdapter();
  const root = folder("project");
  const detected = await backend.detect();
  const spec: AcpStartSpec = {
    sessionId: "s_par", root, fence: new FakeFence({ home: "C:\\Users\\me", mossHome: "C:\\Users\\me\\.moss" }).policy(),
    bridge: { name: "moss-bridge", command: "moss-core.exe", args: ["bridge"], env: { MOSS_BRIDGE_TOKEN: "placeholder" }, tools: [] },
    admitted: { path: detected.path!, version: detected.version!, ...(detected.sha256 === undefined ? {} : { sha256: detected.sha256 }) },
  };
  await backend.start(spec).then((s) => s.stop(), () => undefined); // the stand-in is no ACP agent: only what it was handed matters
  if (!existsSync(dump)) return null;
  return (JSON.parse(readFileSync(dump, "utf8")) as { v: string | null }).v;
}

describe.skipIf(process.platform !== "win32")("parity · windows · an npm-installed agent CLI", () => {
  test("claude (.cmd shim over cli.js) is handed to its adapter as something it can start", async () => {
    const prefix = folder("npm");
    copyFileSync(process.execPath, join(prefix, "node.exe"));
    put(join(prefix, "node_modules", "@anthropic-ai", "claude-code", "cli.js"), `console.log("2.1.316 (Claude Code)");\n`);
    put(join(prefix, "claude.cmd"), npmShim("node_modules\\@anthropic-ai\\claude-code\\cli.js"));
    const v = await handed({ program: "claude", env: "CLAUDE_CODE_EXECUTABLE", identity: { versionArgs: ["--version"], versionPattern: "^\\d+\\.\\d+\\.\\d+ \\(Claude Code\\)" } }, prefix);
    // The adapter (a vendor SDK on MOSS's Bun) runs a `.js` with a JS runtime and anything else itself: never a `.cmd`.
    const startable = v !== null && /\.(js|mjs|cjs|exe)$/i.test(v) && existsSync(v);
    let started = false;
    if (v !== null && startable) {
      const out = /\.exe$/i.test(v) ? spawnSync(v, ["--version"], { encoding: "utf8" }) : spawnSync(process.execPath, [v, "--version"], { encoding: "utf8" });
      started = out.status === 0 && /Claude Code/.test(out.stdout);
    }
    console.log(`[parity] windows claude: CLAUDE_CODE_EXECUTABLE=${v === null ? "(none)" : v.slice(-60)} startable=${startable} adapter-start=${started}`);
    expect(v).not.toBeNull();
    expect(v).not.toMatch(/\.(cmd|bat)$/i);
    expect(startable).toBe(true);
    expect(started).toBe(true);
  }, 60_000);

  test("codex (.cmd shim over a launcher .js, native exe vendored beside it) is handed as the native exe", async () => {
    const prefix = folder("npm");
    copyFileSync(process.execPath, join(prefix, "node.exe"));
    const pkg = join(prefix, "node_modules", "@openai", "codex");
    put(join(pkg, "bin", "codex.js"), `console.log("codex-cli 0.166.0");\n`);
    // npm nests the platform package under the main one, with the native exe in its vendor folder.
    const native = join(pkg, "node_modules", "@openai", "codex-win32-x64", "vendor", "x86_64-pc-windows-msvc", "codex", "codex.exe");
    mkdirSync(dirname(native), { recursive: true });
    copyFileSync(join(system32(), "hostname.exe"), native);
    put(join(prefix, "codex.cmd"), npmShim("node_modules\\@openai\\codex\\bin\\codex.js"));
    const v = await handed({ program: "codex", env: "CODEX_PATH", identity: { versionArgs: ["--version"], versionPattern: "^codex-cli\\s+v?(\\d+\\.\\d+\\.\\d+)" } }, prefix);
    // The adapter spawns CODEX_PATH itself (`app-server`), so only a native exe starts there.
    const isNative = v !== null && /codex\.exe$/i.test(v) && existsSync(v);
    const started = isNative && spawnSync(v!, [], { encoding: "utf8" }).status === 0; // the stand-in exe (hostname) just answers
    console.log(`[parity] windows codex: CODEX_PATH=${v === null ? "(none)" : v.slice(-60)} native=${isNative} adapter-start=${started}`);
    expect(v).not.toBeNull();
    expect(v).not.toMatch(/\.(cmd|bat|js)$/i);
    expect(isNative).toBe(true);
    expect(started).toBe(true);
  }, 60_000);
});
