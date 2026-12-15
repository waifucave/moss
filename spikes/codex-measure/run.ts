// CODEX-MEASURE: Codex started the way MOSS starts it (codex-acp, which drives `codex app-server`, with CODEX_CONFIG,
// NO_BROWSER, a throwaway CODEX_HOME and a stdio MCP server handed in at session/new), against a scripted Responses
// stand-in on loopback. (A) where a fed tool group sits; (B) which of Codex's own tools follow CODEX_EXEC_SERVER_URL.
// Writes results/summary.json and a markdown summary. Measurement only: no product behaviour. Run on CI.
//   bun spikes/codex-measure/run.ts            env: CODEX_PATH, ACP_ENTRY (the adapter's dist/index.js), OUT (results folder)
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, existsSync, writeFileSync, realpathSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { AcpClient } from "./acp-client";
import { startExecStandIn, type ExecStandIn } from "./exec-stand-in";
import { startFakeResponses, type CapturedRequest, type Script } from "./fake-responses";
import { ENV_TOOLS, attribute, placementOf, rerouteScript, verdictOf, type Served } from "./measure";

const SERVER = "moss_m1";
const codex = process.env.CODEX_PATH ?? "codex";
const adapter = process.env.ACP_ENTRY ?? "";
const out = process.env.OUT ?? join(process.cwd(), "spikes/codex-measure/results");
mkdirSync(out, { recursive: true });
const trace: string[] = [];
const note = (s: string): void => { console.log(s); trace.push(s); };

function run(cmd: string, args: string[], env: Record<string, string> = {}, timeoutMs = 30_000): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const c = spawn(cmd, args, { env: { ...process.env, ...env } as Record<string, string>, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, shell: process.platform === "win32" });
    let o = "";
    c.stdout.on("data", (d) => (o += d));
    c.stderr.on("data", (d) => (o += d));
    const t = setTimeout(() => c.kill(), timeoutMs);
    c.on("error", (e) => { clearTimeout(t); resolve({ code: null, out: String(e) }); });
    c.on("exit", (code) => { clearTimeout(t); resolve({ code, out: o }); });
  });
}

interface ModelInfo { slug: string; tool_mode?: string | null }
async function models(): Promise<ModelInfo[]> {
  const r = await run(codex, ["debug", "models"], { CODEX_HOME: mkdtempSync(join(tmpdir(), "cm-home-")) });
  try {
    const at = Math.min(...["{", "["].map((c) => r.out.indexOf(c)).filter((i) => i >= 0));
    const j = JSON.parse(r.out.slice(at)) as { models?: ModelInfo[] } | ModelInfo[];
    return Array.isArray(j) ? j : (j.models ?? []);
  } catch {
    note(`could not read \`codex debug models\` (exit ${r.code}): ${r.out.slice(0, 200)}`);
    return [];
  }
}

interface Scenario {
  name: string;
  model: string;
  /** Merged into CODEX_CONFIG. */
  config?: Record<string, unknown>;
  execUrl?: string;
  script: Script;
  /** For (B): the served steps are filled in by the script. */
  timeoutMs?: number;
}

interface Outcome { name: string; model: string; stopReason?: string; error?: string; requests: CapturedRequest[]; otherPaths: string[]; mcpCalls: string[]; stderrTail: string }

async function scenario(s: Scenario, ws: string): Promise<Outcome> {
  const fake = startFakeResponses(s.script);
  const home = mkdtempSync(join(tmpdir(), "cm-codex-"));
  const mcpLog = join(home, "mcp.log");
  writeFileSync(mcpLog, "");
  const config = {
    model: s.model,
    model_provider: "fake",
    model_providers: { fake: { name: "fake", base_url: fake.url, wire_api: "responses", env_key: "FAKE_KEY", requires_openai_auth: false } },
    approval_policy: "never",
    sandbox_mode: "danger-full-access",
    ...(s.config ?? {}),
  };
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    CODEX_HOME: home,
    CODEX_PATH: codex,
    CODEX_CONFIG: JSON.stringify(config),
    NO_BROWSER: "1",
    FAKE_KEY: "dummy-not-a-key",
    OPENAI_API_KEY: "dummy-not-a-key",
    CODEX_API_KEY: "dummy-not-a-key",
    ...(s.execUrl !== undefined ? { CODEX_EXEC_SERVER_URL: s.execUrl } : {}),
  };
  const err: string[] = [];
  const bun = process.execPath;
  const client = new AcpClient({ command: bun, args: [adapter], env, cwd: ws, onLine: (d, t) => { if (d === "err") err.push(t); } });
  const o: Outcome = { name: s.name, model: s.model, requests: fake.requests, otherPaths: fake.other, mcpCalls: [], stderrTail: "" };
  try {
    const init = (await client.request("initialize", { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "moss", title: "MOSS", version: "0.0.0" } })) as { authMethods?: { id: string }[] };
    const mcpServers = [{ name: SERVER, command: bun, args: [join(import.meta.dir, "mcp-stand-in.ts")], env: [{ name: "MCP_STAND_IN_LOG", value: mcpLog }] }];
    let session: { sessionId: string };
    try {
      session = (await client.request("session/new", { cwd: ws, mcpServers })) as { sessionId: string };
    } catch (e) {
      const methods = init.authMethods ?? [];
      note(`${s.name}: session/new failed (${(e as Error).message}); authMethods ${methods.map((m) => m.id).join(",") || "none"}`);
      let ok: { sessionId: string } | undefined;
      for (const m of methods) {
        try { await client.request("authenticate", { methodId: m.id }); ok = (await client.request("session/new", { cwd: ws, mcpServers })) as { sessionId: string }; break; } catch (e2) { note(`${s.name}: authenticate ${m.id}: ${(e2 as Error).message}`); }
      }
      if (!ok) throw e;
      session = ok;
    }
    const r = (await client.request("session/prompt", { sessionId: session.sessionId, prompt: [{ type: "text", text: "go" }] }, s.timeoutMs ?? 90_000)) as { stopReason?: string };
    o.stopReason = r.stopReason;
  } catch (e) {
    o.error = (e as Error).message;
  } finally {
    o.mcpCalls = existsSync(mcpLog) ? readFileSync(mcpLog, "utf8").split("\n").filter(Boolean) : [];
    client.close();
    fake.stop();
    o.stderrTail = err.join("").slice(-600);
  }
  return o;
}

const report: Record<string, unknown> = {};
const md: string[] = [];

async function main(): Promise<void> {
  const version = (await run(codex, ["--version"])).out.trim();
  const adapterVersion = adapter ? (() => { try { return JSON.parse(readFileSync(join(adapter, "..", "..", "package.json"), "utf8")).version as string; } catch { return "?"; } })() : "none";
  note(`codex: ${version}; codex-acp: ${adapterVersion}; os ${process.platform}`);
  report.codex = version;
  report.codexAcp = adapterVersion;
  report.os = process.platform;
  const ms = await models();
  const only = ms.find((m) => m.tool_mode === "code_mode_only")?.slug;
  const direct = ms.find((m) => m.tool_mode === null || m.tool_mode === undefined)?.slug ?? "gpt-5.5";
  note(`models: ${ms.length}; code-mode-only id ${only ?? "none found"}; direct id ${direct}`);
  report.modelIds = { codeModeOnly: only ?? null, direct };

  const ws = realpathSync(mkdtempSync(join(tmpdir(), "cm-ws-")));
  const text: Script = () => ({ kind: "text", text: "done" });

  // (A) PLACEMENT
  const ns = `mcp__${SERVER}__`;
  const placements: Record<string, unknown>[] = [];
  const cases: { name: string; model: string; config?: Record<string, unknown> }[] = [
    { name: "direct model", model: direct },
    ...(only ? [{ name: "code-mode-only model id", model: only }] : []),
    { name: "direct model + features.code_mode_only", model: direct, config: { features: { code_mode_only: true } } },
    ...(only ? [{ name: "code-mode-only id + server omit_tools_from=[code_mode]", model: only, config: { mcp_servers: { [SERVER]: { omit_tools_from: ["code_mode"] } } } }] : []),
    ...(only ? [{ name: `code-mode-only id + code_mode.direct_only_tool_namespaces=[${ns}]`, model: only, config: { code_mode: { direct_only_tool_namespaces: [ns] } } }] : []),
    { name: `forced code-mode-only + direct_only_tool_namespaces=[${ns}]`, model: direct, config: { features: { code_mode_only: true }, code_mode: { direct_only_tool_namespaces: [ns] } } },
    { name: `forced code-mode-only + direct_only_tool_namespaces=[${SERVER}]`, model: direct, config: { features: { code_mode_only: true }, code_mode: { direct_only_tool_namespaces: [SERVER] } } },
    { name: "forced code-mode-only + server omit_tools_from=[code_mode]", model: direct, config: { features: { code_mode_only: true }, mcp_servers: { [SERVER]: { omit_tools_from: ["code_mode"] } } } },
  ];
  for (const c of cases) {
    const o = await scenario({ ...c, script: text }, ws);
    const first = o.requests.find((r) => r.tools.length > 0);
    const p = first ? placementOf(first.tools, SERVER) : undefined;
    const row = { case: c.name, model: c.model, verdict: p ? verdictOf(p) : "no request carried tools", ...(p ? { placement: p } : {}), requests: o.requests.length, stopReason: o.stopReason, error: o.error, otherPaths: o.otherPaths.slice(0, 8), stderrTail: o.error ? o.stderrTail : undefined };
    placements.push(row);
    note(`A | ${c.name} | ${row.verdict}${o.error ? ` | ERROR ${o.error}` : ""}`);
    md.push(`| A | ${c.name} | \`${c.model}\` | ${row.verdict} | ${p ? p.topLevel.slice(0, 4).join(", ") || "-" : "-"} |`);
  }
  report.placement = placements;

  // (B) REROUTE (the direct model: its native tools are top level)
  writeFileSync(join(ws, "mark.js"), "require('fs').writeFileSync(process.argv[2],'x')\n");
  writeFileSync(join(ws, "note.txt"), "a note\n");
  writeFileSync(join(ws, "pic.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
  const reroutes: Record<string, unknown>[] = [];
  const upstreamPort = 41000 + Math.floor(Math.random() * 2000);
  const real = spawn(codex, ["exec-server", "--listen", `ws://127.0.0.1:${upstreamPort}`], { cwd: ws, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, shell: process.platform === "win32", env: { ...process.env, CODEX_HOME: mkdtempSync(join(tmpdir(), "cm-es-")) } as Record<string, string> });
  let realOut = "";
  real.stdout.on("data", (d) => (realOut += d));
  real.stderr.on("data", (d) => (realOut += d));
  await new Promise((r) => setTimeout(r, 2500));
  const modes: { name: string; env?: () => ExecStandIn; plain?: string }[] = [
    { name: "unset (local)" },
    { name: "stand-in forwarding to a real codex exec-server", env: () => startExecStandIn({ mode: "forward", upstream: `ws://127.0.0.1:${upstreamPort}`, cwd: ws }) },
    { name: "stand-in that serves only initialize", env: () => startExecStandIn({ mode: "deny", cwd: ws }) },
    { name: "none", plain: "none" },
  ];
  for (const m of modes) {
    const stand = m.env?.();
    const served: Served[] = [];
    const answers: string[] = [];
    const base = rerouteScript(ws, sep as "/" | "\\", served);
    const script: Script = (req) => { if (req.lastOutput !== undefined && req.outputs > 0) answers[req.outputs - 1] = req.lastOutput.slice(0, 240); return base(req); };
    const before = ["patched.txt", "cmd_marker"].map((f) => existsSync(join(ws, f)));
    const o = await scenario({ name: m.name, model: direct, script, ...(stand ? { execUrl: stand.url } : m.plain ? { execUrl: m.plain } : {}), timeoutMs: 150_000 }, ws);
    const declared = new Set(o.requests[0]?.tools.map((t) => t.name) ?? []);
    const results = attribute(served, stand?.log ?? [], Date.now(), answers);
    const effects = { patchedFileMade: existsSync(join(ws, "patched.txt")), commandMarkerMade: existsSync(join(ws, "cmd_marker")), before };
    const methods = [...new Set((stand?.log ?? []).filter((e) => e.dir === "c2s" && e.method).map((e) => e.method!))];
    reroutes.push({ mode: m.name, declaredEnvTools: ENV_TOOLS.filter((t) => declared.has(t)), steps: results, allMethodsSeen: methods, connections: stand?.connections, effects, stopReason: o.stopReason, error: o.error, stderrTail: o.error ? o.stderrTail : undefined });
    note(`B | ${m.name} | steps ${results.map((r) => `${r.label}:${r.execServerMethods.length ? r.execServerMethods.join("+") : "none"}`).join(" ")} | effects ${JSON.stringify(effects)}${o.error ? ` | ERROR ${o.error}` : ""}`);
    md.push(`| B | ${m.name} | \`${direct}\` | ${results.map((r) => `${r.label}: ${r.execServerMethods.length ? "exec-server" : "not through it"}`).join("; ") || "no tool call reached"} | patched.txt ${effects.patchedFileMade ? "made here" : "not made"}, marker ${effects.commandMarkerMade ? "made" : "not made"} |`);
    stand?.stop();
    for (const f of ["patched.txt", "cmd_marker"]) { try { (await import("node:fs")).rmSync(join(ws, f)); } catch { /* none */ } }
  }
  real.kill();
  report.reroute = reroutes;
  report.realExecServerOutputTail = realOut.slice(-400);
}

try {
  await main();
} catch (e) {
  report.fatal = (e as Error).stack ?? String(e);
  note(`FATAL ${(e as Error).message}`);
}
writeFileSync(join(out, `summary-${process.platform}.json`), JSON.stringify(report, null, 2));
const table = ["| | case | model | result | detail |", "|---|---|---|---|---|", ...md].join("\n");
writeFileSync(join(out, `summary-${process.platform}.md`), `## Codex ${process.platform}: ${String(report.codex)} / codex-acp ${String(report.codexAcp)}\n\n${table}\n`);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n### ${process.platform}\n\n${String(report.codex)} / codex-acp ${String(report.codexAcp)}\n\n${table}\n`);
writeFileSync(join(out, `trace-${process.platform}.txt`), trace.join("\n"));
process.exit(0);
