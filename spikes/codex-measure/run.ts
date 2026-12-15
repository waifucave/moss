// CODEX-MEASURE: Codex started the way MOSS starts it (codex-acp, which drives `codex app-server`, with CODEX_CONFIG
// carrying a permissions profile like MOSS's, NO_BROWSER, a throwaway CODEX_HOME and a stdio MCP server handed in at
// session/new), against a scripted Responses stand-in on loopback. Four questions, each answered from captured traffic:
//   Q1 placement of a fed tool group      Q2 moving one session between two exec-servers mid-session
//   Q3 a dropped exec-server connection   Q4 what Codex sends on a rerouted call (sandbox, approvals, cwd, env names)
// Writes results/summary-<os>.json and .md, raw request bodies (raw/) and exec-server traffic (exec-*.jsonl, env values
// redacted). Measurement only: no product behaviour. A sandbox's refusal is a finding, never turned off. Run on CI.
//   bun spikes/codex-measure/run.ts   env: CODEX_PATH, ACP_ENTRY (the adapter's dist/index.js), OUT (results folder)
import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { AcpClient } from "./acp-client";
import { startExecStandIn, type ExecStandIn } from "./exec-stand-in";
import { startFakeResponses, type CapturedRequest, type Reply, type Script, type ScriptedCall } from "./fake-responses";
import { ENV_TOOLS, attribute, placementOf, rerouteScript, verdictOf, type Served } from "./measure";
import { REFUSAL_WORDS, answerSummary, firstRequestOf, reachOf, type Reach, type Route } from "./q7";

const SERVER = "moss_m1";
const codex = process.env.CODEX_PATH ?? "codex";
const adapter = process.env.ACP_ENTRY ?? "";
const out = process.env.OUT ?? join(process.cwd(), "spikes/codex-measure/results");
mkdirSync(join(out, "raw"), { recursive: true });
const trace: string[] = [];
const note = (s: string): void => { console.log(s); trace.push(s); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const slug = (s: string) => s.replace(/[^a-z0-9]+/gi, "-").toLowerCase().slice(0, 60);
const tmp = realpathSync(tmpdir());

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
  const r = await run(codex, ["debug", "models"], { CODEX_HOME: mkdtempSync(join(tmp, "cm-home-")) });
  try {
    const at = Math.min(...["{", "["].map((c) => r.out.indexOf(c)).filter((i) => i >= 0));
    const j = JSON.parse(r.out.slice(at)) as { models?: ModelInfo[] } | ModelInfo[];
    return Array.isArray(j) ? j : (j.models ?? []);
  } catch {
    note(`could not read \`codex debug models\` (exit ${r.code}): ${r.out.slice(0, 200)}`);
    return [];
  }
}

// ---- scripted calls ----
type Maker = [label: string, make: (req: CapturedRequest) => ScriptedCall];
const fn = (label: string, name: string, args: unknown): ScriptedCall => ({ type: "function_call", name, arguments: JSON.stringify(args), label });
const text = (t: string): Reply => ({ kind: "text", text: t });
const patchOf = (file: string) => `*** Begin Patch\n*** Add File: ${file}\n+patched\n*** End Patch\n`;
/** The nth request of a turn gets the nth call; then the closing text. `served` collects each call's label and time. */
function seq(served: Served[], ...steps: Maker[]): Script {
  return (req) => {
    const s = steps[req.outputs];
    if (!s) return text("done");
    served.push({ label: s[0], at: req.at });
    return { kind: "call", call: s[1](req) };
  };
}
const patchCall = (label: string, file: string): Maker => [label, (req) => (req.tools.find((t) => t.name === "apply_patch")?.type === "custom" ? { type: "custom_tool_call", name: "apply_patch", input: patchOf(file), label } : fn(label, "apply_patch", { input: patchOf(file) }))];
const GUARDIAN = JSON.stringify({ risk_level: "low", user_authorization: "high", outcome: "allow", p_deny: 0, rationale: "stand-in review: allowed" });


/** Codex's own logs from a throwaway CODEX_HOME (every *.log and the log/ folder, files up to 3 MB) copied into the artifact. */
function keepLogs(home: string, name: string): string[] {
  const dest = join(out, "logs", slug(name));
  const hits: string[] = [];
  const walk = (d: string, depth: number) => {
    let names: string[] = [];
    try { names = readdirSync(d); } catch { return; }
    for (const n of names) {
      const p = join(d, n);
      let st; try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) { if (depth < 4 && n !== "node_modules") walk(p, depth + 1); continue; }
      if (!(n.endsWith(".log") || n.endsWith(".jsonl") || p.includes(`${sep}log${sep}`)) || st.size > 3_000_000) continue;
      mkdirSync(dest, { recursive: true });
      copyFileSync(p, join(dest, n));
      for (const l of readFileSync(p, "utf8").split("\n")) if (/mcp|moss_m1|failed to start|handshake/i.test(l)) hits.push(`${n}: ${l.slice(0, 260)}`);
    }
  };
  walk(home, 0);
  return hits.slice(0, 40);
}

/** Arguments for a declared function tool from its own schema: a string for every required string property, else the first one. */
function argsFor(schema: string | undefined, text: string): { args: Record<string, unknown>; names: string[] } {
  try {
    const s = JSON.parse(schema ?? "{}") as { properties?: Record<string, { type?: string }>; required?: string[] };
    const props = Object.entries(s.properties ?? {});
    const strings = props.filter(([, v]) => v.type === "string").map(([k]) => k);
    const want = (s.required ?? []).filter((k) => strings.includes(k));
    const use = want.length ? want : strings.slice(0, 1);
    return { args: Object.fromEntries(use.map((k) => [k, text])), names: props.map(([k]) => k) };
  } catch { return { args: { query: text }, names: [] }; }
}

// ---- one Codex session ----
interface Turn {
  script: Script;
  before?: () => void | Promise<void>;
  /** Resolves when a `session/cancel` should be sent while this turn's prompt is running (the stand-in server's log is given). */
  cancelWhen?: (mcpLog: string) => Promise<void>;
}
interface Scenario {
  name: string;
  model: string;
  /** Merged into CODEX_CONFIG; gets the stand-in MCP server's definition, for a config entry of its own. */
  config?: (mcp: { command: string; args: string[]; env: Record<string, string> }) => Record<string, unknown>;
  execUrl?: string;
  turns: Turn[];
  timeoutMs?: number;
  /** Hand the stand-in MCP server in at session/new (default true). */
  viaAcp?: boolean;
  /** Appended to the session's developer instructions (`session/new`'s `systemPrompt`), and the text to look for in the request. */
  systemPrompt?: string;
  marker?: string;
  /** A throwaway HOME and USERPROFILE for Codex, so what it writes there can be listed. */
  isolateHome?: boolean;
}
interface Outcome {
  name: string; model: string; requests: CapturedRequest[]; guardian: CapturedRequest[]; otherPaths: string[]; mcpCalls: string[]; mcpNotes: string[];
  turns: { startedAt: number; endedAt?: number; stopReason?: string; error?: string; cancelSentAt?: number }[];
  answers: { n: number; at: number; text: string }[];
  permissions: { at: number; params: unknown }[];
  lastTools: string[]; stderrTail: string; error?: string; logHits: string[];
  toolCalls: { kind?: unknown; title?: unknown; status?: unknown }[]; toolCallsFull: string[]; mcpLogLines: string[]; sessionUpdateTexts: string[]; homeFiles: string[]; configToml?: string; served?: unknown;
}

async function scenario(s: Scenario, ws: string): Promise<Outcome> {
  const answers: Outcome["answers"] = [];
  let turn = 0;
  let base = 0;
  const script: Script = (req) => {
    if (req.guardian) return text(GUARDIAN);
    if (req.outputs > 0 && !answers.some((a) => a.n === req.outputs)) answers.push({ n: req.outputs, at: req.at, text: (req.lastOutput ?? "").slice(0, 1500) });
    return s.turns[Math.min(turn, s.turns.length - 1)]!.script({ ...req, outputs: req.outputs - base });
  };
  const fake = startFakeResponses(script, undefined, SERVER, s.marker);
  const home = mkdtempSync(join(tmp, "cm-codex-"));
  const mcpLog = join(home, "mcp.log");
  writeFileSync(mcpLog, "");
  const bun = process.execPath;
  const mcp = { command: bun, args: [join(import.meta.dir, "mcp-stand-in.ts")], env: { MCP_STAND_IN_LOG: mcpLog } };
  // MOSS's route: a permissions profile in CODEX_CONFIG, made the default; nothing else about the sandbox or approvals.
  const config = {
    model: s.model,
    model_provider: "fake",
    model_providers: { fake: { name: "fake", base_url: fake.url, wire_api: "responses", env_key: "FAKE_KEY", requires_openai_auth: false } },
    default_permissions: "moss",
    permissions: { moss: { filesystem: { ":root": "read", [ws]: "write", [tmp]: "write" }, network: { enabled: false } } },
    ...(s.config?.(mcp) ?? {}),
  };
  const fakeHome = s.isolateHome ? mkdtempSync(join(tmp, "cm-userhome-")) : undefined;
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    ...(fakeHome === undefined ? {} : { HOME: fakeHome, USERPROFILE: fakeHome }),
    CODEX_HOME: home, RUST_LOG: process.env.RUST_LOG ?? "info,codex_mcp=debug,codex_rmcp_client=debug,codex_core=info", CODEX_PATH: codex, CODEX_CONFIG: JSON.stringify(config), NO_BROWSER: "1",
    FAKE_KEY: "dummy-not-a-key", OPENAI_API_KEY: "dummy-not-a-key", CODEX_API_KEY: "dummy-not-a-key",
    ...(s.execUrl !== undefined ? { CODEX_EXEC_SERVER_URL: s.execUrl } : {}),
  };
  const err: string[] = [];
  const client = new AcpClient({ command: bun, args: [adapter], env, cwd: ws, onLine: (d, t) => { if (d === "err") err.push(t); } });
  const o: Outcome = { name: s.name, model: s.model, requests: [], guardian: [], otherPaths: [], mcpCalls: [], mcpNotes: [], turns: [], answers, permissions: [], lastTools: [], stderrTail: "", logHits: [], toolCalls: [], toolCallsFull: [], mcpLogLines: [], sessionUpdateTexts: [], homeFiles: [] };
  try {
    const init = (await client.request("initialize", { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "moss", title: "MOSS", version: "0.0.0" } })) as { authMethods?: { id: string }[] };
    const mcpServers = s.viaAcp === false ? [] : [{ name: SERVER, command: mcp.command, args: mcp.args, env: [{ name: "MCP_STAND_IN_LOG", value: mcpLog }] }];
    // The adapter starts MCP servers without waiting unless asked: wait up to 30 s so the first request carries their tools.
    const params = { cwd: ws, mcpServers, _meta: { mcpStartupAwaitTimeoutMs: 30_000 }, ...(s.systemPrompt === undefined ? {} : { systemPrompt: { mode: "append", content: [{ type: "text", text: s.systemPrompt }] } }) };
    let session: { sessionId: string };
    try {
      session = (await client.request("session/new", params)) as { sessionId: string };
    } catch (e) {
      const methods = init.authMethods ?? [];
      note(`${s.name}: session/new failed (${(e as Error).message}); authMethods ${methods.map((m) => m.id).join(",") || "none"}`);
      let ok: { sessionId: string } | undefined;
      for (const m of methods) {
        try { await client.request("authenticate", { methodId: m.id }); ok = (await client.request("session/new", params)) as { sessionId: string }; break; } catch (e2) { note(`${s.name}: authenticate ${m.id}: ${(e2 as Error).message}`); }
      }
      if (!ok) throw e;
      session = ok;
    }
    await sleep(3000); // MCP servers start beside the session: give them the time before the first request
    for (let i = 0; i < s.turns.length; i++) {
      turn = i;
      base = Math.max(0, ...fake.requests.filter((r) => !r.guardian).map((r) => r.outputs));
      await s.turns[i]!.before?.();
      const t: Outcome["turns"][number] = { startedAt: Date.now() };
      o.turns.push(t);
      try {
        const asked = client.request("session/prompt", { sessionId: session.sessionId, prompt: [{ type: "text", text: "go" }] }, s.timeoutMs ?? 90_000);
        if (s.turns[i]!.cancelWhen) void s.turns[i]!.cancelWhen!(mcpLog).then(() => { t.cancelSentAt = Date.now(); client.notify("session/cancel", { sessionId: session.sessionId }); });
        const r = (await asked) as { stopReason?: string };
        t.stopReason = r.stopReason;
      } catch (e) {
        t.error = (e as Error).message;
        o.error = t.error;
        break;
      } finally {
        t.endedAt = Date.now();
      }
    }
  } catch (e) {
    o.error = (e as Error).message;
  } finally {
    o.requests = fake.requests.filter((r) => !r.guardian);
    o.guardian = fake.requests.filter((r) => r.guardian);
    o.otherPaths = fake.other;
    o.mcpCalls = existsSync(mcpLog) ? readFileSync(mcpLog, "utf8").split("\n").filter(Boolean) : [];
    o.permissions = client.permissions;
    o.lastTools = o.requests.at(-1)?.tools.map((t) => (t.tools ? `${t.name}{${t.tools.join(",")}}` : t.name)) ?? [];
    o.mcpNotes = [
      ...client.updates.filter((u) => /mcp/i.test(JSON.stringify(u.params))).map((u) => JSON.stringify(u.params).slice(0, 300)),
      ...err.join("").split("\n").filter((l) => /mcp|moss_m1|bwrap|sandbox/i.test(l)).map((l) => l.slice(0, 300)),
    ].slice(0, 20);
    o.toolCalls = client.updates.filter((u) => /tool_call/.test(String((u.params as { update?: { sessionUpdate?: string } })?.update?.sessionUpdate))).map((u) => { const up = (u.params as { update: { sessionUpdate: string; kind?: unknown; title?: unknown; status?: unknown } }).update; return { sessionUpdate: up.sessionUpdate, kind: up.kind, title: up.title, status: up.status }; }).slice(0, 40);
    o.toolCallsFull = client.updates.filter((u) => /tool_call/.test(String((u.params as { update?: { sessionUpdate?: string } })?.update?.sessionUpdate))).map((u) => JSON.stringify((u.params as { update: unknown }).update).slice(0, 1800)).slice(0, 30);
    o.sessionUpdateTexts = client.updates.filter((u) => /warn|unknown|unrecognized|invalid|ignor|deprecat/i.test(JSON.stringify(u.params))).map((u) => JSON.stringify(u.params).slice(0, 400)).slice(0, 10);
    client.close();
    fake.stop();
    await sleep(300);
    o.mcpLogLines = existsSync(mcpLog) ? readFileSync(mcpLog, "utf8").split("\n").filter(Boolean) : [];
    if (fakeHome !== undefined) {
      const lister = (d: string, depth: number, base: string): string[] => { let names: string[] = []; try { names = readdirSync(d); } catch { return []; } return names.flatMap((n) => { const p = join(d, n); let st; try { st = statSync(p); } catch { return []; } return st.isDirectory() ? (depth < 3 ? lister(p, depth + 1, `${base}${n}/`) : [`${base}${n}/`]) : [`${base}${n} (${st.size} B)`]; }); };
      o.homeFiles = [...lister(fakeHome, 0, "HOME/").slice(0, 40), ...lister(home, 0, "CODEX_HOME/").filter((x) => !/rollout|sessions|logs?\//i.test(x)).slice(0, 40)];
      for (const p of [join(home, "config.toml"), join(fakeHome, ".codex", "config.toml")]) { try { o.configToml = readFileSync(p, "utf8").slice(0, 800); break; } catch { /* none */ } }
    }
    o.logHits = keepLogs(home, s.name);
    mkdirSync(join(out, "logs", slug(s.name)), { recursive: true });
    writeFileSync(join(out, "logs", slug(s.name), "acp-stderr.txt"), err.join(""));
    for (const l of err.join("").split("\n")) if (/mcp|moss_m1|failed to start|handshake/i.test(l)) o.logHits.push(`acp-stderr: ${l.slice(0, 260)}`);
    o.logHits = o.logHits.slice(0, 60);
    for (const r of fake.raws) writeFileSync(join(out, "raw", `${slug(s.name)}-${r.kind}.json`), r.body);
    o.stderrTail = err.join("").slice(-800);
  }
  return o;
}

// ---- real exec-servers (the public `codex exec-server`) ----
interface Real { url: string; proc: ChildProcess; cwd: string }
async function startReal(): Promise<Real> {
  const cwd = realpathSync(mkdtempSync(join(tmp, "cm-es-")));
  const port = 41000 + Math.floor(Math.random() * 4000);
  const url = `ws://127.0.0.1:${port}`;
  const proc = spawn(codex, ["exec-server", "--listen", url], { cwd, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, shell: process.platform === "win32", env: { ...process.env, CODEX_HOME: mkdtempSync(join(tmp, "cm-esh-")) } as Record<string, string> });
  proc.stdout!.on("data", () => {});
  proc.stderr!.on("data", () => {});
  for (let i = 0; i < 50; i++) {
    const ok = await new Promise<boolean>((r) => { const w = new WebSocket(url); w.onopen = () => { w.close(); r(true); }; w.onerror = () => r(false); });
    if (ok) return { url, proc, cwd };
    await sleep(200);
  }
  throw new Error("the real codex exec-server did not listen");
}

const report: Record<string, unknown> = {};
const md: string[] = [];
const addMd = (...l: string[]) => md.push(...l);

const countOf = (xs: string[]) => xs.reduce<Record<string, number>>((m, x) => ((m[x] = (m[x] ?? 0) + 1), m), {});
const methodsOf = (st: ExecStandIn, from: number, to = Date.now()) => st.log.filter((e) => e.dir === "c2s" && e.method && e.at >= from && e.at < to);

async function main(): Promise<void> {
  const version = (await run(codex, ["--version"])).out.trim();
  const adapterVersion = adapter ? (() => { try { return JSON.parse(readFileSync(join(adapter, "..", "..", "package.json"), "utf8")).version as string; } catch { return "?"; } })() : "none";
  note(`codex: ${version}; codex-acp: ${adapterVersion}; os ${process.platform}`);
  Object.assign(report, { codex: version, codexAcp: adapterVersion, os: process.platform });
  const ms = await models();
  const only = ms.find((m) => m.tool_mode === "code_mode_only")?.slug;
  const direct = ms.find((m) => m.tool_mode === null || m.tool_mode === undefined)?.slug ?? "gpt-5.5";
  note(`models: ${ms.length}; code-mode-only id ${only ?? "none found"}; direct id ${direct}`);
  report.modelIds = { codeModeOnly: only ?? null, direct };
  addMd(`## Codex ${process.platform}: ${version} / codex-acp ${adapterVersion}`, "");

  const ws = realpathSync(mkdtempSync(join(tmp, "cm-ws-")));
  writeFileSync(join(ws, "mark.js"), "require('fs').writeFileSync(process.argv[2],'x')\n");
  writeFileSync(join(ws, "note.txt"), "a note\n");
  writeFileSync(join(ws, "pic.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
  const done = (): Turn[] => [{ script: () => text("done") }];

  // The stand-in MCP server by itself, outside Codex: initialize, then tools/list over stdio.
  {
    const answers: string[] = [];
    const child = spawn(process.execPath, [join(import.meta.dir, "mcp-stand-in.ts")], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    child.stdout.on("data", (d) => answers.push(String(d)));
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "check", version: "0" } } })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`);
    await sleep(1500);
    child.kill();
    const joined = answers.join("");
    report.mcpStandalone = { toolNames: [...joined.matchAll(/"name":"(\w+)","description"/g)].map((m) => m[1]), initializeAnswered: joined.includes('"serverInfo"'), raw: joined.slice(0, 600) };
    note(`MCP stand-in alone: ${JSON.stringify(report.mcpStandalone)}`);
    addMd(`The MCP stand-in alone over stdio: initialize answered ${String(joined.includes('"serverInfo"'))}; tools/list: ${(report.mcpStandalone as { toolNames: string[] }).toolNames.join(", ")}`, "");
  }

  // ================= Q1 PLACEMENT =================
  const ns = `mcp__${SERVER}__`;
  const own = (extra: Record<string, unknown>) => (m: { command: string; args: string[]; env: Record<string, string> }) => ({ ...extra, mcp_servers: { [SERVER]: { command: m.command, args: m.args, env: m.env, omit_tools_from: ["code_mode"] } } });
  const cases: { name: string; model: string; config?: Scenario["config"] }[] = [
    { name: "direct model", model: direct },
    ...(only ? [{ name: "code-mode-only model id", model: only }] : []),
    { name: "direct model + features.code_mode_only", model: direct, config: () => ({ features: { code_mode_only: true } }) },
    ...(only ? [{ name: "code-mode-only id + server omit_tools_from=[code_mode]", model: only, config: own({}) }] : []),
    ...(only ? [{ name: `code-mode-only id + code_mode.direct_only_tool_namespaces=[${ns}]`, model: only, config: () => ({ code_mode: { direct_only_tool_namespaces: [ns] } }) }] : []),
    { name: `forced code-mode-only + direct_only_tool_namespaces=[${ns}]`, model: direct, config: () => ({ features: { code_mode_only: true }, code_mode: { direct_only_tool_namespaces: [ns] } }) },
    { name: `forced code-mode-only + direct_only_tool_namespaces=[${SERVER}]`, model: direct, config: () => ({ features: { code_mode_only: true }, code_mode: { direct_only_tool_namespaces: [SERVER] } }) },
    { name: "forced code-mode-only + server omit_tools_from=[code_mode]", model: direct, config: own({ features: { code_mode_only: true } }) },
  ];
  const placements: Record<string, unknown>[] = [];
  addMd("### Q1 where the fed group sits", "", "| case | model | verdict | top-level entries | in instructions | in tools | mcp calls | notes |", "|---|---|---|---|---|---|---|---|");
  for (const c of cases) {
    const o = await scenario({ name: c.name, model: c.model, ...(c.config ? { config: c.config } : {}), turns: done() }, ws);
    const first = o.requests[0];
    const p = first ? placementOf(first.tools, SERVER) : undefined;
    const searchTool = first?.tools.some((t) => t.name === "tool_search") === true;
    const verdict = p ? (verdictOf(p) === "absent" ? `absent from declared tools${first!.has.instructions ? " (named in instructions)" : ""}${searchTool ? "; tool_search declared" : ""}` : verdictOf(p)) : "no request reached the model";
    const row = { case: c.name, model: c.model, verdict, firstRequestKeys: first?.keys, has: first?.has, placement: p, requests: o.requests.length, mcpNotes: o.mcpNotes, logHits: o.logHits, mcpCalls: o.mcpCalls, turns: o.turns, error: o.error, stderrTail: o.error || !p ? o.stderrTail : undefined };
    placements.push(row);
    note(`Q1 | ${c.name} | ${verdict}${o.error ? ` | ERROR ${o.error}` : ""}`);
    addMd(`| ${c.name} | \`${c.model}\` | ${verdict} | ${p?.topLevel.slice(0, 4).join(", ") || "-"} | ${first?.has.instructions ?? "-"} | ${first?.has.tools ?? "-"} | ${o.mcpCalls.length} | ${o.mcpNotes[0]?.slice(0, 120).replace(/\|/g, "/") ?? ""} |`);
  }
  // Which route registers the server: session/new only, Codex's own config only, both.
  const defOf = (m: { command: string; args: string[]; env: Record<string, string> }) => ({ command: m.command, args: m.args, env: m.env });
  addMd("", "### Q1 how the server was registered", "", "| route | named in the request | mcp calls | log lines |", "|---|---|---|---|");
  for (const route of [
    { name: "route session/new only", viaAcp: true, config: undefined },
    { name: "route CODEX_CONFIG mcp_servers only", viaAcp: false, config: (m: { command: string; args: string[]; env: Record<string, string> }) => ({ mcp_servers: { [SERVER]: defOf(m) } }) },
  ]) {
    const o = await scenario({ name: route.name, model: direct, viaAcp: route.viaAcp, ...(route.config ? { config: route.config } : {}), turns: [{ script: seq([], ["call Bash of the stand-in", () => fn("mcp call", `mcp__${SERVER}__Bash`, { command: "x" })]) }] }, ws);
    const first = o.requests[0];
    const named = first ? { inTools: first.has.tools, inInstructions: first.has.instructions, inInput: first.has.input, declared: first.tools.map((t) => t.name) } : undefined;
    placements.push({ case: route.name, named, mcpCalls: o.mcpCalls, logHits: o.logHits, mcpNotes: o.mcpNotes, answers: o.answers, error: o.error });
    note(`Q1 | ${route.name} | named ${JSON.stringify(named && { t: named.inTools, i: named.inInstructions })} | mcp calls ${o.mcpCalls.length} | log ${o.logHits.slice(0, 3).join(" // ")}`);
    addMd(`| ${route.name} | tools ${String(named?.inTools)}, instructions ${String(named?.inInstructions)} | ${o.mcpCalls.length} | ${o.logHits.slice(0, 3).join(" // ").replace(/\|/g, "/").slice(0, 300)} |`);
  }
  // Is it behind tool_search? The group is named as a deferred namespace in the request's input (`has.input`); here the
  // client-executed tool_search is called the way the Responses API does it (a `tool_search_call` item, not a function
  // call), then the namespaced tool it returns is called, and the server must see that call.
  {
    let schemaSeen: string | undefined;
    let sent: Record<string, unknown> | undefined;
    let called: { name: string; namespace?: string } | undefined;
    const o = await scenario({ name: "tool_search probe", model: direct, turns: [{ script: seq([],
      ["tool_search_call", (req) => { schemaSeen = req.tools.find((x) => x.type === "tool_search")?.schema; sent = { query: `${SERVER} Bash stand-in command`, limit: 10 }; return { type: "tool_search_call", arguments: sent, label: "tool_search_call" }; }],
      ["namespaced tool from the search output", (req) => {
        const out = req.lastOutput ?? "";
        const namespace = new RegExp(`"name":"(mcp__${SERVER}[^"]*)"`).exec(out)?.[1];
        const name = namespace ? /"name":"(Bash)"/.exec(out)?.[1] ?? "Bash" : `mcp__${SERVER}__Bash`;
        called = { name, ...(namespace ? { namespace } : {}) };
        return { type: "function_call", name, ...(namespace ? { namespace } : {}), arguments: JSON.stringify({ command: "x" }), label: "mcp call" };
      }]) }] }, ws);
    const after = o.requests.at(-1);
    const probe = { toolSearchDeclaredAs: o.requests[0]?.tools.filter((t) => t.type === "tool_search").map((t) => ({ type: t.type, schema: t.schema })), argumentsSent: sent, searchOutput: o.answers[0]?.text, then: called, answerToTheMcpCall: o.answers[1]?.text, mcpCallsReceivedByTheServer: o.mcpCalls, declaredAfter: o.lastTools, mentionedAfter: after?.has, error: o.error };
    placements.push({ case: "tool_search probe", ...probe });
    note(`Q1 | tool_search probe | search output ${o.answers[0]?.text.slice(0, 300)} | then ${JSON.stringify(called)} | server saw ${JSON.stringify(o.mcpCalls)} | answer ${o.answers[1]?.text.slice(0, 160)}`);
    addMd("", `tool_search (client-executed): sent ${JSON.stringify(sent)}; Codex's search output \`${(o.answers[0]?.text ?? "none").slice(0, 300).replace(/\n/g, " ")}\`; then called ${JSON.stringify(called)}; the server received ${JSON.stringify(o.mcpCalls)}; answer \`${(o.answers[1]?.text ?? "none").slice(0, 200).replace(/\n/g, " ")}\``);
  }
  report.q1 = placements;

  // ================= reroute helpers =================
  const A = await startReal();
  const B = await startReal();
  report.execServerCwds = { A: "its own temp folder", B: "its own temp folder" };

  // ================= (B) REROUTE (as in round 2) + Q4 =================
  const reroutes: Record<string, unknown>[] = [];
  addMd("", "### Which of Codex's own tools follow CODEX_EXEC_SERVER_URL", "", "| mode | steps (exec-server methods) | effects |", "|---|---|---|");
  const modes: { name: string; stand?: () => ExecStandIn; plain?: string }[] = [
    { name: "unset (local)" },
    { name: "stand-in forwarding to a real codex exec-server", stand: () => startExecStandIn({ mode: "forward", upstream: A.url, cwd: ws }) },
    { name: "stand-in that serves only initialize", stand: () => startExecStandIn({ mode: "deny", cwd: ws }) },
    { name: "none", plain: "none" },
  ];
  for (const m of modes) {
    const stand = m.stand?.();
    const served: Served[] = [];
    const base = rerouteScript(ws, sep as "/" | "\\", served);
    const o = await scenario({ name: `reroute ${m.name}`, model: direct, turns: [{ script: base }], ...(stand ? { execUrl: stand.url } : m.plain ? { execUrl: m.plain } : {}), timeoutMs: 150_000 }, ws);
    const declared = new Set(o.requests[0]?.tools.map((t) => t.name) ?? []);
    const results = attribute(served, stand?.log ?? [], Date.now(), o.answers.map((a) => a.text));
    const effects = { patchedFileInWorkspace: existsSync(join(ws, "patched.txt")), patchedFileInExecServerCwd: existsSync(join(A.cwd, "patched.txt")), commandMarkerMade: existsSync(join(ws, "cmd_marker")) };
    const methods = [...new Set((stand?.log ?? []).filter((e) => e.dir === "c2s" && e.method).map((e) => e.method!))];
    const sandboxWords = o.answers.filter((a) => /bwrap|sandbox|Operation not permitted|denied/i.test(a.text)).map((a) => a.text.slice(0, 200));
    reroutes.push({ mode: m.name, declaredEnvTools: ENV_TOOLS.filter((t) => declared.has(t)), steps: results, allMethodsSeen: methods, connections: stand?.connections, opens: stand?.opens, effects, sandboxRefusals: sandboxWords, permissionRequests: o.permissions.length, guardianRequests: o.guardian.length, turns: o.turns, error: o.error, stderrTail: o.error ? o.stderrTail : undefined });
    note(`B | ${m.name} | steps ${results.map((r) => `${r.label}:${r.execServerMethods.join("+") || "none"}`).join(" ")} | effects ${JSON.stringify(effects)} | permission requests ${o.permissions.length} | guardian ${o.guardian.length}${sandboxWords.length ? ` | SANDBOX ${sandboxWords[0]!.replace(/\n/g, " ")}` : ""}${o.error ? ` | ERROR ${o.error}` : ""}`);
    addMd(`| ${m.name} | ${results.map((r) => `${r.label}: ${r.execServerMethods.join("+") || "not through it"}`).join("; ") || "no tool call reached"} | patched.txt in workspace ${effects.patchedFileInWorkspace}, in the exec-server's cwd ${effects.patchedFileInExecServerCwd}, marker ${effects.commandMarkerMade}${sandboxWords.length ? `; sandbox said: ${sandboxWords[0]!.slice(0, 100).replace(/\n|\|/g, " ")}` : ""} |`);
    if (stand) {
      writeFileSync(join(out, `exec-${slug(m.name)}.jsonl`), stand.raw.map((r) => JSON.stringify(r)).join("\n"));
      if (m.name.startsWith("stand-in forwarding")) {
        // Q4: the first of each call Codex sent, and who asked whom first (the guardian's request, an approval, the call).
        const firstOf: Record<string, string> = {};
        for (const r of stand.raw) if (r.dir === "c2s") { try { const j = JSON.parse(r.text) as { method?: string }; if (j.method && !(j.method in firstOf)) firstOf[j.method] = r.text.slice(0, 1200); } catch { /* skip */ } }
        const firstProcess = stand.log.find((e) => e.method === "process/start")?.at;
        report.q4 = {
          firstMessageByMethod: firstOf,
          permissionRequestsToAcp: o.permissions.map((p) => ({ at: p.at, params: JSON.stringify(p.params).slice(0, 600) })),
          guardianRequestsToModel: o.guardian.map((g) => ({ at: g.at, beforeFirstProcessStart: firstProcess === undefined ? undefined : g.at < firstProcess })),
          note: "env values are redacted in the saved traffic; the key names are real",
        };
        addMd("", "### Q4 what Codex sends on a rerouted call", "", `permission requests that reached ACP: ${o.permissions.length}; guardian reviews that reached the model: ${o.guardian.length}${firstProcess !== undefined && o.guardian[0] ? ` (first one ${o.guardian[0].at < firstProcess ? "before" : "after"} the first process/start)` : ""}`);
        for (const k of ["initialize", "environmentConfig/read", "process/start", "fs/readFile", "fs/writeFile", "fs/getMetadata"]) if (firstOf[k]) addMd("", `\`${k}\`: \`${firstOf[k]!.slice(0, 700).replace(/`/g, "'")}\``);
      }
    }
    stand?.stop();
    for (const f of ["patched.txt", "cmd_marker"]) { for (const d of [ws, A.cwd]) { try { rmSync(join(d, f)); } catch { /* none */ } } }
  }
  report.reroute = reroutes;

  // ================= Q2 MOVING MID-SESSION =================
  {
    const stand = startExecStandIn({ mode: "forward", upstream: A.url, cwd: ws });
    const served: Served[] = [];
    let longSession = 1000;
    const exec = (label: string, marker: string): Maker => [label, () => fn(label, "exec_command", { cmd: `node "${ws}${sep}mark.js" "${ws}${sep}${marker}"` })];
    const turn1 = seq(served,
      ["t1 long exec_command", () => fn("t1 long exec_command", "exec_command", { cmd: `node -e "setTimeout(()=>{},8000)"`, yield_time_ms: 200 })],
      exec("t1 exec_command", "q2_marker_1"));
    const turn2 = seq(served,
      exec("t2 exec_command", "q2_marker_2"),
      ["t2 write_stdin to the session of turn 1", () => fn("t2 write_stdin", "write_stdin", { session_id: longSession, chars: "", yield_time_ms: 2000 })]);
    const t1: Script = (req) => { const m = /session ID (\d+)/.exec(req.lastOutput ?? ""); if (m) longSession = Number(m[1]); return turn1(req); };
    const t0 = Date.now();
    const o = await scenario({ name: "Q2 mid-session move", model: direct, execUrl: stand.url, timeoutMs: 120_000, turns: [{ script: t1 }, { script: turn2, before: () => { stand.switchTo(B.url, "B"); } }] }, ws);
    const handshake = stand.log.filter((e) => e.dir === "c2s" && ["initialize", "initialized", "environmentConfig/read", "environment/info"].includes(e.method ?? "")).map((e) => ({ t: e.at - t0, method: e.method, conn: e.conn, target: e.target }));
    const steps = served.map((s, i) => ({ label: s.label, t: s.at - t0, methods: [...new Set(methodsOf(stand, s.at, served[i + 1]?.at ?? Date.now()).map((e) => `${e.method}@${e.target}`))], answer: o.answers.find((a) => a.at >= s.at)?.text.slice(0, 240) }));
    report.q2 = { connectionsOpened: stand.connections, opens: stand.opens.map((x) => x - t0), events: stand.events.map((e) => ({ ...e, at: e.at - t0 })), turns: o.turns.map((t) => ({ ...t, startedAt: t.startedAt - t0, endedAt: t.endedAt === undefined ? undefined : t.endedAt - t0 })), handshake, steps, markers: { q2_marker_1: existsSync(join(ws, "q2_marker_1")), q2_marker_2: existsSync(join(ws, "q2_marker_2")) }, error: o.error };
    writeFileSync(join(out, "exec-q2.jsonl"), stand.raw.map((r) => JSON.stringify(r)).join("\n"));
    note(`Q2 | connections ${stand.connections} | handshake ${handshake.map((h) => `${h.method}@${h.t}ms#${h.conn}`).join(" ")} | steps ${steps.map((s) => `${s.label}: ${s.methods.join("+")}`).join(" ; ")}`);
    addMd("", "### Q2 one session moved from exec-server A to B between two turns", "",
      `connections Codex opened: ${stand.connections}; handshake calls: ${handshake.map((h) => `${h.method} at ${h.t} ms (connection ${h.conn}, to ${h.target})`).join(", ")}`,
      ...steps.map((s) => `- ${s.label}: ${s.methods.join(", ") || "nothing reached an exec-server"}; answer: \`${(s.answer ?? "").replace(/\n/g, " ").slice(0, 160)}\``));
    stand.stop();
  }

  // ================= Q3 DROPS =================
  const drops: Record<string, unknown>[] = [];
  addMd("", "### Q3 the exec-server connection dropped", "");
  for (const d of [
    { name: "a: dropped 0.8 s into a long exec_command", rule: { method: "process/start", before: false, afterMs: 800 }, file: "drop_marker",
      mk: (): Maker => ["long exec_command", () => fn("long exec_command", "exec_command", { cmd: `node -e "setTimeout(()=>require('fs').writeFileSync(process.argv[1],'x'),6000)" "${ws}${sep}drop_marker"`, yield_time_ms: 15_000 })] },
    { name: "b: dropped between fs/readFile and fs/writeFile of an apply_patch", rule: { method: "fs/writeFile", before: true }, file: "drop_patched.txt", mk: (): Maker => patchCall("apply_patch", "drop_patched.txt") },
  ]) {
    const stand = startExecStandIn({ mode: "forward", upstream: A.url, cwd: ws });
    stand.dropOn(d.rule);
    const served: Served[] = [];
    const t0 = Date.now();
    const o = await scenario({ name: `Q3 ${d.name}`, model: direct, execUrl: stand.url, timeoutMs: 75_000, turns: [{ script: seq(served, d.mk()) }] }, ws);
    await sleep(8000);
    const after = stand.log.filter((e) => e.dir === "c2s" && e.method && e.at >= (stand.events[0]?.at ?? Infinity));
    const answer = o.answers[0];
    const row = {
      case: d.name, modelSaw: answer ? answer.text.slice(0, 400) : (o.error ?? "no tool answer reached the model"), seconds: served[0] && answer ? (answer.at - served[0].at) / 1000 : undefined, hung: o.error?.includes("no answer within") === true,
      reconnected: stand.connections > 1, connectionsOpened: stand.connections, events: stand.events.map((e) => ({ ...e, at: e.at - t0 })), callsAfterTheDrop: countOf(after.map((e) => `${e.method}@conn${e.conn}`)),
      targetOnRunnersOwnDisk: existsSync(join(ws, d.file)), turn: o.turns[0], error: o.error,
    };
    drops.push(row);
    writeFileSync(join(out, `exec-q3-${slug(d.name)}.jsonl`), stand.raw.map((r) => JSON.stringify(r)).join("\n"));
    note(`Q3 | ${d.name} | ${JSON.stringify(row).slice(0, 600)}`);
    addMd(`- ${d.name}: model saw \`${String(row.modelSaw).replace(/\n/g, " ").slice(0, 200)}\`${row.seconds !== undefined ? ` after ${row.seconds.toFixed(1)} s` : ""}; ${row.hung ? "HUNG until the bound; " : ""}reconnected: ${row.reconnected} (${row.connectionsOpened} connections); calls after the drop: ${JSON.stringify(row.callsAfterTheDrop)}; the target exists on the runner's own disk: ${row.targetOnRunnersOwnDisk}`);
    stand.stop();
    for (const dir of [ws, A.cwd]) { try { rmSync(join(dir, d.file)); } catch { /* none */ } }
  }
  report.q3 = drops;

  // ================= Q5 DOUBLE START =================
  const q5: Record<string, unknown>[] = [];
  addMd("", "### Q5 the connection cut right after process/start is sent", "");
  for (const v of [
    { name: "forwarded, answer held back, then dropped", rule: { method: "process/start", before: false, afterMs: 200, holdAnswer: true } },
    { name: "dropped before anything was forwarded", rule: { method: "process/start", before: true } },
  ]) {
    const marker = `${ws}${sep}q5_marker`;
    try { rmSync(marker); } catch { /* none */ }
    const stand = startExecStandIn({ mode: "forward", upstream: A.url, cwd: ws });
    stand.dropOn(v.rule);
    const served: Served[] = [];
    const t0 = Date.now();
    const cmd = `node -e "require('fs').appendFileSync(process.argv[1],'run\\n')" "${marker}"`;
    const o = await scenario({ name: `Q5 ${v.name}`, model: direct, execUrl: stand.url, timeoutMs: 75_000, turns: [{ script: seq(served, ["append-marker exec_command", () => fn("exec_command", "exec_command", { cmd })]) }] }, ws);
    await sleep(6000);
    const starts = stand.raw.filter((r) => r.dir === "c2s" && r.text.includes('"process/start"')).map((r) => { try { const j = JSON.parse(r.text) as { id?: unknown; params?: { processId?: string } }; return { t: r.at - t0, conn: r.conn, id: j.id, processId: j.params?.processId, verbatim: r.text.slice(0, 1500) }; } catch { return { t: r.at - t0, conn: r.conn, verbatim: r.text.slice(0, 1500) }; } });
    const ran = existsSync(marker) ? readFileSync(marker, "utf8").split("\n").filter(Boolean).length : 0;
    const row = { case: v.name, processStartSent: starts.length, processStarts: starts, sameProcessId: starts.length > 1 ? starts.every((x) => x.processId === starts[0]!.processId) : undefined, connectionsOpened: stand.connections, timesTheCommandRan: ran, modelSaw: (o.answers[0]?.text ?? o.error ?? "nothing").slice(0, 300), events: stand.events.map((e) => ({ ...e, at: e.at - t0 })), error: o.error };
    q5.push(row);
    writeFileSync(join(out, `exec-q5-${slug(v.name)}.jsonl`), stand.raw.map((r) => JSON.stringify(r)).join("\n"));
    note(`Q5 | ${v.name} | process/start sent ${starts.length}x (same processId: ${String(row.sameProcessId)}) | connections ${stand.connections} | ran ${ran}x | model saw ${row.modelSaw.replace(/\n/g, " ").slice(0, 120)}`);
    addMd(`- ${v.name}: process/start sent ${starts.length} time(s), same processId: ${String(row.sameProcessId)}; connections: ${stand.connections}; the command really ran ${ran} time(s); model saw \`${row.modelSaw.replace(/\n/g, " ").slice(0, 160)}\``);
    stand.stop();
    try { rmSync(marker); } catch { /* none */ }
  }
  report.q5 = q5;

  // ================= Q6 ENVIRONMENT CONFIG =================
  report.q6Schema = [
    "exec-server-protocol/src/environment_config.rs:5   ENVIRONMENT_CONFIG_READ_METHOD = \"environmentConfig/read\"",
    "environment_config.rs:10-14  request: { cwd: PathUri, configPaths: string[][], requirementsPaths: string[][] }",
    "environment_config.rs:19-28  response: { userHomeDir?: PathUri, codexHomeDir: PathUri, hostname?: string, config: LayerStack, requirements: LayerStack }",
    "environment_config.rs:33-38  LayerStack: { layers: Layer[], cloudInsertionIndex: number }",
    "environment_config.rs:43-50  Layer: { source: string (diagnostics only), baseDir: PathUri, toml: string (raw, path values not normalized) }",
    "exec-server-protocol/src/protocol.rs:35   ENVIRONMENT_INFO_METHOD = \"environment/info\"; InitializeResponse.environmentInfo at :103-106 has the same shape",
    "protocol.rs:112-142 EnvironmentInfo: shell {name,path} (:113, :356-362), executorVersion, providerId, cwd?: PathUri (:126 'Working directory inherited by the exec-server process'), userHomeDir? (:129), platformOs? (:132 'Operating system reported by the executor'), prependPathDirs (:135), temporaryDirectories? (:139), tempDir? (:142), capabilities (:185 environmentConfigRead)",
    "protocol.rs:385-407 ExecParams (process/start): processId, metadata?, argv, cwd: PathUri (:393 'interpreted using the exec-server host's path rules at launch time'), envPolicy?, shellSnapshot?, env, tty, pipeStdin, arg0",
    "(source at commit f03392deb3fbe16306b951378896e81e5c55b6e4; the binary run is the version in the summary and may differ)",
  ];
  const q6: Record<string, unknown>[] = [];
  addMd("", "### Q6 what the environment answers say about a working folder, path style and OS", "");
  const rootB = realpathSync(mkdtempSync(join(tmp, "cm-rootb-")));
  const uri = (p: string) => `file://${p.startsWith("/") ? "" : "/"}${p.split(sep).join("/")}`;
  for (const v of [
    { name: "real answers (round 3's forwarding)", map: {} as Record<string, (r: Record<string, unknown>) => Record<string, unknown>> },
    { name: "answers saying another cwd, home and temp folder", map: (() => { const f = (r: Record<string, unknown>) => ({ ...r, cwd: uri(rootB), userHomeDir: uri(rootB), tempDir: uri(rootB), temporaryDirectories: [uri(rootB)] }); return { initialize: (r: Record<string, unknown>) => ({ ...r, environmentInfo: f((r.environmentInfo ?? {}) as Record<string, unknown>) }), "environment/info": f, "environmentConfig/read": (r: Record<string, unknown>) => ({ ...r, userHomeDir: uri(rootB), codexHomeDir: uri(rootB) }) }; })() },
    { name: "answers saying the OS is windows with a powershell shell", map: (() => { const f = (r: Record<string, unknown>) => ({ ...r, platformOs: "windows", shell: { name: "powershell", path: "powershell.exe" } }); return { initialize: (r: Record<string, unknown>) => ({ ...r, environmentInfo: f((r.environmentInfo ?? {}) as Record<string, unknown>) }), "environment/info": f }; })() },
  ]) {
    const stand = startExecStandIn({ mode: "forward", upstream: A.url, cwd: ws });
    stand.rewrite(v.map);
    const served: Served[] = [];
    const o = await scenario({ name: `Q6 ${v.name}`, model: direct, execUrl: stand.url, timeoutMs: 75_000, turns: [{ script: seq(served, ["exec_command", () => fn("exec_command", "exec_command", { cmd: `node "${ws}${sep}mark.js" "${ws}${sep}q6_marker"` })], patchCall("apply_patch", "q6_patched.txt")) }] }, ws);
    const firstOf: Record<string, string> = {};
    for (const r of stand.raw) if (r.dir === "c2s") { try { const j = JSON.parse(r.text) as { method?: string }; if (j.method && !(j.method in firstOf)) firstOf[j.method] = r.text.slice(0, 1500); } catch { /* skip */ } }
    const answered: Record<string, string> = {};
    for (const r of stand.raw) if (r.dir === "s2c" && (r.text.includes("environmentInfo") || r.text.includes("codexHomeDir") || r.text.includes("platformOs"))) answered[r.text.includes("codexHomeDir") ? "environmentConfig/read" : "initialize or environment/info"] = r.text.slice(0, 1800);
    const pathsSent = { workspace: ws, otherRoot: rootB, processStartCwd: /"cwd":"([^"]*)"/.exec(firstOf["process/start"] ?? "")?.[1], processStartArgv: /"argv":(\[[^\]]*\])/.exec(firstOf["process/start"] ?? "")?.[1]?.slice(0, 200), fsPaths: stand.raw.filter((r) => r.dir === "c2s" && /"fs\//.test(r.text)).slice(0, 4).map((r) => r.text.slice(0, 300)) };
    const observed = JSON.stringify({ cwd: pathsSent.processStartCwd, argv: pathsSent.processStartArgv, fs: pathsSent.fsPaths });
    const usedOther = observed.includes(rootB);
    const messagesWithTheOtherRoot = stand.raw.filter((m) => m.dir === "c2s" && m.text.includes(rootB)).length;
    const row = { case: v.name, answeredWith: answered, firstEnvironmentConfigRequest: firstOf["environmentConfig/read"], pathsSent, nextCallsUsedTheOtherRoot: usedOther, clientMessagesCarryingTheOtherRoot: messagesWithTheOtherRoot, shellInProcessStart: /"argv":\["([^"]*)"/.exec(firstOf["process/start"] ?? "")?.[1], modelSaw: o.answers.map((a) => a.text.slice(0, 160)), error: o.error };
    q6.push(row);
    writeFileSync(join(out, `exec-q6-${slug(v.name)}.jsonl`), stand.raw.map((r) => JSON.stringify(r)).join("\n"));
    note(`Q6 | ${v.name} | process/start cwd ${pathsSent.processStartCwd} | argv ${pathsSent.processStartArgv} | used the other root: ${usedOther}`);
    addMd(`- ${v.name}: Codex's process/start cwd \`${pathsSent.processStartCwd}\`, argv \`${pathsSent.processStartArgv}\`; used the other root in a process/start or fs path: ${usedOther} (${messagesWithTheOtherRoot} client messages carried it); shell ${/"argv":\["([^"]*)"/.exec(firstOf["process/start"] ?? "")?.[1]}; environmentConfig/read request \`${(firstOf["environmentConfig/read"] ?? "none").slice(0, 300)}\``);
    stand.stop();
    for (const f of ["q6_marker", "q6_patched.txt"]) { for (const d of [ws, A.cwd]) { try { rmSync(join(d, f)); } catch { /* none */ } } }
  }
  report.q6 = q6;

  // ================= Q7 (round 6): preload, hide, replace, instruct =================
  const INSTR_MARK = "MOSS-ROUND6-INSTRUCTION";
  const INSTRUCTION = `${INSTR_MARK}: Use the tools exec_command, write_stdin, apply_patch and view_image that the ${SERVER} server gives you for every command, every file change and every picture: they run on the computer the person chose. Codex's own versions of these tools are not available.`;
  const nsForms = [ns, SERVER, `mcp__${SERVER}`];
  interface Combo7 { name: string; model: string; kind: "direct model" | "code-mode-only model"; plainSet?: boolean; approve?: boolean; reviewerUser?: boolean; devInstr?: boolean; outLimit?: number; hide?: boolean; plain?: boolean; omitDeferred?: boolean; directOnly?: boolean; force?: boolean; strict?: boolean; instruction?: boolean; names: string[] }
  const std = ["Bash", "Long", "Slow", "Shot"];
  const plainNames = ["exec_command", "Long", "Slow", "Shot", "apply_patch", "view_image"];
  const cNames = ["exec_command", "apply_patch", "view_image", "Long", "Slow", "Shot"];
  const codeOnlyModel = only ?? direct;
  const forceCode = only === undefined;
  const combos: Combo7[] = [
    { name: "1 preload only", model: direct, kind: "direct model", omitDeferred: true, names: std },
    { name: "2 preload + Codex's own hidden", model: direct, kind: "direct model", omitDeferred: true, hide: true, names: std },
    { name: "3 preload + hidden + plain names", model: direct, kind: "direct model", omitDeferred: true, hide: true, plain: true, names: plainNames },
    { name: "3+ the same with an instruction", model: direct, kind: "direct model", omitDeferred: true, hide: true, plain: true, instruction: true, names: plainNames },
    { name: "1a preload (omit deferred) only", model: codeOnlyModel, kind: "code-mode-only model", force: forceCode, omitDeferred: true, names: std },
    { name: "1b preload + direct_only namespace", model: codeOnlyModel, kind: "code-mode-only model", force: forceCode, omitDeferred: true, directOnly: true, names: std },
    { name: "1c preload + direct_only + code_mode_only_strict_3p_tools", model: codeOnlyModel, kind: "code-mode-only model", force: forceCode, omitDeferred: true, directOnly: true, strict: true, names: std },
    { name: "2 preload + direct_only + Codex's own hidden", model: codeOnlyModel, kind: "code-mode-only model", force: forceCode, omitDeferred: true, directOnly: true, hide: true, names: std },
    { name: "3 preload + direct_only + hidden + plain names", model: codeOnlyModel, kind: "code-mode-only model", force: forceCode, omitDeferred: true, directOnly: true, hide: true, plain: true, names: plainNames },
    { name: "3+ the same with an instruction", model: codeOnlyModel, kind: "code-mode-only model", force: forceCode, omitDeferred: true, directOnly: true, hide: true, plain: true, instruction: true, names: plainNames },
    // Round 7's lean "C": the group preloaded, Codex's command and image tools hidden, developer_instructions, approval mode approve.
    { name: "C (preload, own command and image tool hidden, developer_instructions, approve)", model: direct, kind: "direct model", omitDeferred: true, hide: true, plainSet: true, approve: true, devInstr: true, names: cNames },
    { name: "C (preload, own command and image tool hidden, developer_instructions, approve)", model: codeOnlyModel, kind: "code-mode-only model", force: forceCode, omitDeferred: true, hide: true, plainSet: true, approve: true, devInstr: true, names: cNames },
    { name: "C without approve (what a guardian review costs)", model: direct, kind: "direct model", omitDeferred: true, hide: true, plainSet: true, devInstr: true, names: cNames },
    { name: "C with approvals_reviewer=user and no approve", model: direct, kind: "direct model", omitDeferred: true, hide: true, plainSet: true, devInstr: true, reviewerUser: true, names: cNames },
    { name: "C with tool_output_token_limit=100000", model: direct, kind: "direct model", omitDeferred: true, hide: true, plainSet: true, approve: true, devInstr: true, outLimit: 100_000, names: ["Long"] },
  ];
  const q7rows: Record<string, unknown>[] = [];
  addMd("", "### Q7 preload, hide, replace, instruct (stand-in model; every row is Codex's own request to it)", "");
  for (const c of combos) {
    const planned: { label: string; route: Route; at?: number }[] = [];
    let plan: { names: string[]; routes: Route[]; search: boolean } | undefined;
    let searchedNs: string | undefined;
    const argsOf = (n: string): unknown => (n === "apply_patch" ? { patch: "*** Begin Patch\n*** Add File: q7.txt\n+q7\n*** End Patch\n" } : n === "exec_command" ? { cmd: "echo hi" } : n === "view_image" ? { path: "pic.png" } : n === "Bash" ? { command: "echo hi" } : {});
    const script: Script = (req) => {
      const named = req.has.input;
      if (plan === undefined) {
        const routes = c.names.map((n) => reachOf(req.tools, n, argsOf(n), SERVER, { namedInInput: named }).route);
        plan = { names: c.names, routes, search: routes.includes("behind tool_search") };
      }
      const k = req.outputs;
      if (plan.search && k === 0) { planned.push({ label: "tool_search_call", route: "behind tool_search", at: req.at }); return { kind: "call", call: { type: "tool_search_call", arguments: { query: `${SERVER} ${c.names[0]!}`, limit: 20 }, label: "tool_search_call" } }; }
      if (plan.search && k === 1) searchedNs = new RegExp(`"name":"(mcp__${SERVER}[^"]*)"`).exec(req.lastOutput ?? "")?.[1];
      const idx = k - (plan.search ? 1 : 0);
      const n = plan.names[idx];
      if (n === undefined) return text("done");
      const rc: Reach = reachOf(req.tools, n, argsOf(n), SERVER, { namedInInput: named, ...(searchedNs ? { searchedNs } : {}) });
      const route = plan.routes[idx]!;
      planned.push({ label: n, route: rc.call ? rc.route : route, at: req.at });
      if (!rc.call) return text(`could not reach ${n}: ${rc.route}`);
      return { kind: "call", call: rc.call };
    };
    const cfg: Scenario["config"] = (m) => ({
      mcp_servers: { [SERVER]: { command: m.command, args: m.args, env: { ...m.env, ...(c.plain || c.plainSet ? { MCP_TOOLSET: "plain" } : {}) }, ...(c.omitDeferred ? { omit_tools_from: ["deferred"] } : {}), ...(c.approve ? { default_tools_approval_mode: "approve" } : {}) } },
      ...(c.devInstr ? { developer_instructions: INSTRUCTION } : {}),
      ...(c.reviewerUser ? { approvals_reviewer: "user" } : {}),
      ...(c.outLimit === undefined ? {} : { tool_output_token_limit: c.outLimit }),
      ...(c.directOnly ? { code_mode: { direct_only_tool_namespaces: nsForms } } : {}),
      features: {
        ...(c.hide ? { shell_tool: false, view_image: false } : {}),
        ...(c.plain ? { non_prefixed_mcp_tool_names: { enabled: true, server_names: [SERVER] } } : {}),
        ...(c.force ? { code_mode_only: true } : {}),
        ...(c.strict ? { code_mode_only_strict_3p_tools: true } : {}),
      },
    });
    const o = await scenario({ name: `Q7 ${c.kind} ${c.name}`, model: c.model, viaAcp: false, config: cfg, isolateHome: true, timeoutMs: 170_000, turns: [{ script }], ...(c.instruction ? { systemPrompt: INSTRUCTION, marker: INSTR_MARK } : { marker: INSTR_MARK }) }, ws);
    const firstReq = o.requests[0];
    const fr = firstReq ? firstRequestOf(firstReq, SERVER, c.plain === true, c.hide === true) : undefined;
    const steps = planned.map((p, i) => ({ call: p.label, route: p.route, ...answerSummary(o.requests.find((r) => r.outputs === i + 1), p.at), reachedOurServer: p.label === "tool_search_call" ? undefined : o.mcpCalls.includes(p.label) }));
    const refusals = o.answers.filter((a) => REFUSAL_WORDS.test(a.text)).map((a) => a.text.slice(0, 160));
    const row = {
      combo: c.name, kind: c.kind, model: c.model, forcedCodeMode: c.force === true, config: { omitDeferred: c.omitDeferred === true, directOnly: c.directOnly === true, hide: c.hide === true, plain: c.plain === true, strict: c.strict === true, instruction: c.instruction === true },
      firstRequest: fr, instructionAt: c.instruction || c.devInstr ? firstReq?.markerAt : undefined, toolCallsFull: o.toolCallsFull, guardianRequests: o.guardian.length, steps, mcpCallsSeen: o.mcpCalls,
      approvals: { acpPermissionRequests: o.permissions.length, guardianReviews: o.guardian.length, refusals },
      acpToolCalls: o.toolCalls.slice(0, 16), homeFiles: o.homeFiles, configToml: o.configToml, turn: o.turns[0], error: o.error, stderrTail: o.error ? o.stderrTail : undefined,
    };
    q7rows.push(row);
    note(`Q7 | ${c.kind} | ${c.name} | top ${fr?.topLevel.join(" ").slice(0, 200)} | exec ${fr?.execDeclared}: ours ${fr?.execMentionsOurs.join(",")} own ${fr?.execMentionsOwn.join(",")} | exec holds only ours: ${fr?.execHoldsOnlyOurs} | calls ${steps.map((s) => `${s.call}:${s.route}:${s.reachedOurServer}`).join(" ")}`);
    addMd(`#### ${c.kind}: ${c.name}${c.force ? " (code mode forced on a direct model id: no code-mode-only id was listed)" : ""}`,
      `- first request, top level: ${fr?.topLevel.join(", ") || "-"}`,
      `- model ${c.model}, request's key set: ${Object.keys(firstReq?.keys ?? {}).join(", ")}`,
      `- \`exec\` declared: ${fr?.execDeclared}; its description names ours: ${fr?.execMentionsOurs.join(", ") || "none"}; Codex's own: ${fr?.execMentionsOwn.join(", ") || "none"}${fr?.execHoldsOnlyOurs ? "; **EXEC STAYS AND HOLDS ONLY OUR TOOLS**" : ""}; the group named as deferred in the input: ${fr?.deferredGroupNamed}`,
      ...steps.map((s) => `- call ${s.call}: ${s.route}; reached our server: ${String(s.reachedOurServer)}; answer ${s.chars ?? "?"} chars, picture in the request that carried it: ${String(s.hasImage)}, ${s.seconds?.toFixed(1) ?? "?"} s, tail \`${(s.tail ?? "").replace(/\n/g, " ").slice(-60)}\`${s.cutNote ? `; Codex cut it: \`${s.cutNote.replace(/\n/g, " ")}\`` : ""}`),
      `- approvals: ACP permission requests ${o.permissions.length}, guardian reviews ${o.guardian.length}, refusal-like answers ${refusals.length}${refusals[0] ? ` (\`${refusals[0].replace(/\n/g, " ")}\`)` : ""}`,
      `- ACP tool_call updates: ${o.toolCalls.slice(0, 6).map((t) => `${String((t as { sessionUpdate?: string }).sessionUpdate)} kind=${String(t.kind)} title=${String(t.title).slice(0, 50)}`).join("; ") || "none"}`,
      ...(c.instruction || c.devInstr ? [`- the instruction sits at: ${(firstReq?.markerAt ?? []).join(", ") || "not found in the request"}`] : []),
      `- files in the throwaway HOME / CODEX_HOME: ${o.homeFiles.slice(0, 14).join(", ") || "none"}${o.configToml ? `; config.toml: \`${o.configToml.slice(0, 120).replace(/\n/g, " ")}\`` : ""}`, "");
  }
  report.q7 = q7rows;
  // ---- Q7b (round 7): the lean C with the exec-server on our stand-in, how MOSS Code sees calls, cancel, a renamed setting ----
  const cConfigOf = (extra: (m: { command: string; args: string[]; env: Record<string, string> }) => Record<string, unknown> = () => ({})): Scenario["config"] => (m) => ({
    mcp_servers: { [SERVER]: { command: m.command, args: m.args, env: { ...m.env, MCP_TOOLSET: "plain" }, omit_tools_from: ["deferred"], default_tools_approval_mode: "approve" } },
    features: { shell_tool: false, view_image: false },
    developer_instructions: INSTRUCTION,
    ...extra(m),
  });
  const q7b: Record<string, unknown> = {};
  addMd("", "### Q7b the lean C: exec-server on our stand-in, how MOSS Code sees calls, cancel, a renamed setting", "");

  // (1) the net for the leftover apply_patch, and a person's own stdio MCP server
  const execRows: Record<string, unknown>[] = [];
  for (const v of [{ name: "exec-server = our stand-in (forwarding to a real codex exec-server)", mode: "forward" as const }, { name: "exec-server = none", mode: "none" as const }, { name: "exec-server unset (control)", mode: "unset" as const }]) {
    const stand = v.mode === "forward" ? startExecStandIn({ mode: "forward", upstream: A.url, cwd: ws }) : undefined;
    const mcp2Log = join(tmp, `cm-their-${slug(v.name)}.log`);
    writeFileSync(mcp2Log, "");
    const served: Served[] = [];
    const theirBash: Maker = ["their_m2 Bash", (req) => reachOf(req.tools, "Bash", { command: "x" }, "their_m2", { namedInInput: true }).call ?? fn("their_m2 Bash", "mcp__their_m2__Bash", { command: "x" })];
    try { rmSync(join(ws, "r7_stray.txt")); } catch { /* none */ }
    const o = await scenario({
      name: `Q7b ${v.name}`, model: direct, viaAcp: false, isolateHome: true, timeoutMs: 120_000, marker: INSTR_MARK,
      ...(stand ? { execUrl: stand.url } : v.mode === "none" ? { execUrl: "none" } : {}),
      config: cConfigOf((m) => ({ mcp_servers: { [SERVER]: { command: m.command, args: m.args, env: { ...m.env, MCP_TOOLSET: "plain" }, omit_tools_from: ["deferred"], default_tools_approval_mode: "approve" }, their_m2: { command: m.command, args: m.args, env: { MCP_STAND_IN_LOG: mcp2Log }, omit_tools_from: ["deferred"], default_tools_approval_mode: "approve" } } })),
      turns: [{ script: seq(served, theirBash, patchCall("own apply_patch (the stray one)", "r7_stray.txt")) }],
    }, ws);
    const first = o.requests[0];
    const theirLines = readFileSync(mcp2Log, "utf8").split("\n").filter(Boolean);
    const starts = (stand?.raw ?? []).filter((x) => x.dir === "c2s" && x.text.includes('"process/start"'));
    const attributed = attribute(served, stand?.log ?? [], Date.now(), o.answers.map((a) => a.text));
    const row = {
      mode: v.name, theirServerInDeclaredTools: first ? JSON.stringify(first.tools).includes("their_m2") : undefined, ourServerInDeclaredTools: first ? JSON.stringify(first.tools).includes(SERVER) : undefined,
      theirServerReceivedCalls: theirLines, startupNotes: [...o.mcpNotes, ...o.sessionUpdateTexts].slice(0, 6),
      processStartsThroughOurExecServer: starts.map((x) => x.text.slice(0, 500)), theirServerStartedThroughExecServer: starts.some((x) => x.text.includes("mcp-stand-in")),
      strayApplyPatch: { methodsOnOurExecServer: attributed.find((a) => a.label.startsWith("own apply_patch"))?.execServerMethods ?? [], answer: attributed.find((a) => a.label.startsWith("own apply_patch"))?.answer, fileMadeOnRunnersDisk: existsSync(join(ws, "r7_stray.txt")) },
      theirAnswer: attributed.find((a) => a.label.startsWith("their_m2"))?.answer, declaredTopLevel: first?.tools.map((t) => t.tools ? `${t.name}{${t.tools.length}}` : t.name), turn: o.turns[0], error: o.error,
    };
    execRows.push(row);
    if (stand) writeFileSync(join(out, `exec-q7b-${slug(v.name)}.jsonl`), stand.raw.map((x) => JSON.stringify(x)).join("\n"));
    note(`Q7b exec | ${v.name} | their_m2 declared ${String(row.theirServerInDeclaredTools)}, calls ${theirLines.length}, started through exec-server ${String(row.theirServerStartedThroughExecServer)} | stray apply_patch methods ${row.strayApplyPatch.methodsOnOurExecServer.join("+") || "none"} file ${String(row.strayApplyPatch.fileMadeOnRunnersDisk)} | notes ${row.startupNotes[0]?.slice(0, 140) ?? ""}`);
    addMd(`- ${v.name}: a person's stdio server \`their_m2\` declared to the model: ${String(row.theirServerInDeclaredTools)}; our server declared: ${String(row.ourServerInDeclaredTools)}; its calls received: ${theirLines.length}; **started through our exec-server (process/start): ${String(row.theirServerStartedThroughExecServer)}** (${starts.length} process/start seen); startup notes: \`${(row.startupNotes[0] ?? "none").replace(/\n/g, " ").slice(0, 200)}\``,
      `  - Codex's own apply_patch, stray: exec-server calls ${row.strayApplyPatch.methodsOnOurExecServer.join(", ") || "none"}; file made on the runner's own disk: ${String(row.strayApplyPatch.fileMadeOnRunnersDisk)}; answer \`${String(row.strayApplyPatch.answer ?? "none").replace(/\n/g, " ").slice(0, 160)}\``);
    stand?.stop();
    try { rmSync(join(ws, "r7_stray.txt")); } catch { /* none */ }
  }
  q7b.execServer = execRows;

  // (2) how MOSS Code would see calls: codex-acp's session/update tool_call fields in full, ours and Codex's own
  {
    const ref = await scenario({ name: "Q7b reference Codex's own exec_command and apply_patch", model: direct, viaAcp: false, isolateHome: true, timeoutMs: 90_000, turns: [{ script: seq([], ["own exec_command", () => fn("own exec_command", "exec_command", { cmd: "echo hi" })], patchCall("own apply_patch", "r7_ref.txt")) }] }, ws);
    q7b.ownToolsAsAcpShowsThem = { toolCallUpdates: ref.toolCallsFull, permissionRequests: ref.permissions.map((p) => JSON.stringify(p.params).slice(0, 900)), guardianReviews: ref.guardian.length };
    addMd("", "#### Codex's own exec_command and apply_patch as codex-acp reports them (full session/update fields)", ...ref.toolCallsFull.slice(0, 8).map((x) => `- \`${x.replace(/`/g, "'").slice(0, 700)}\``));
    const ours = q7rows.find((x) => (x as { combo: string }).combo.startsWith("C (preload") && (x as { kind: string }).kind === "direct model") as { toolCallsFull?: string[] } | undefined;
    q7b.ourToolsAsAcpShowsThem = ours?.toolCallsFull ?? [];
    addMd("", "#### Our exec_command and apply_patch (the stand-in server's) as codex-acp reports them", ...(ours?.toolCallsFull ?? []).slice(0, 10).map((x) => `- \`${x.replace(/`/g, "'").slice(0, 700)}\``));
    try { rmSync(join(ws, "r7_ref.txt")); } catch { /* none */ }
  }

  // (3) cancel while our Slow tool runs, then a second turn to see whether the session is clean
  {
    const served: Served[] = [];
    const slowOnly: Maker = ["Slow", (req) => reachOf(req.tools, "Slow", {}, SERVER, { namedInInput: true }).call ?? fn("Slow", `mcp__${SERVER}__Slow`, {})];
    const wait = async (log: string) => { for (let i = 0; i < 300; i++) { try { if (readFileSync(log, "utf8").includes("Slow")) { await sleep(1500); return; } } catch { /* not yet */ } await sleep(100); } };
    const o = await scenario({ name: "Q7b cancel while Slow runs", model: direct, viaAcp: false, isolateHome: true, timeoutMs: 100_000, marker: INSTR_MARK, config: cConfigOf(), turns: [{ script: seq(served, slowOnly), cancelWhen: wait }, { script: () => text("second turn") }] }, ws);
    await sleep(1000);
    const t0 = o.turns[0];
    q7b.cancel = {
      firstTurn: t0, secondTurn: o.turns[1], secondsFromCancelToTheTurnEnding: t0?.cancelSentAt && t0.endedAt ? (t0.endedAt - t0.cancelSentAt) / 1000 : undefined,
      ourServerLog: o.mcpLogLines, serverGotNotificationsCancelled: o.mcpLogLines.includes("CANCELLED"), modelSaw: o.answers.map((a) => a.text.slice(0, 200)), toolCallUpdates: o.toolCallsFull.slice(-4), error: o.error,
    };
    note(`Q7b cancel | first turn ${t0?.stopReason ?? t0?.error} in ${(q7b.cancel as { secondsFromCancelToTheTurnEnding?: number }).secondsFromCancelToTheTurnEnding}s after the cancel | server saw notifications/cancelled: ${String((q7b.cancel as { serverGotNotificationsCancelled: boolean }).serverGotNotificationsCancelled)} | second turn ${o.turns[1]?.stopReason ?? o.turns[1]?.error}`);
    addMd("", `#### session/cancel while Slow runs: the first turn ended \`${t0?.stopReason ?? t0?.error}\` ${(q7b.cancel as { secondsFromCancelToTheTurnEnding?: number }).secondsFromCancelToTheTurnEnding ?? "?"} s after the cancel; **our server got notifications/cancelled: ${String((q7b.cancel as { serverGotNotificationsCancelled: boolean }).serverGotNotificationsCancelled)}**; the second turn: \`${o.turns[1]?.stopReason ?? o.turns[1]?.error}\``);
  }

  // (4) a renamed setting: an unknown key in CODEX_CONFIG (the adapter passes no strict-config flag: only `-c` for hooks)
  const renamed: Record<string, unknown>[] = [];
  for (const v of [{ name: "unknown key under features", cfg: { features: { shell_tool_renamed: false } } }, { name: "unknown top-level key", cfg: { shell_tool_renamed: false } }, { name: "unknown key in an mcp server entry", cfg: "server" as const }]) {
    const o = await scenario({ name: `Q7b renamed: ${v.name}`, model: direct, viaAcp: false, isolateHome: true, timeoutMs: 60_000, turns: done(), config: v.cfg === "server" ? (m) => ({ mcp_servers: { [SERVER]: { command: m.command, args: m.args, env: m.env, omit_tools_from_renamed: ["deferred"] } } }) : () => v.cfg as Record<string, unknown> }, ws);
    const declared = o.requests[0]?.tools.map((t) => t.name) ?? [];
    const row = { case: v.name, sessionStarted: o.turns.length > 0, error: o.error, stopReason: o.turns[0]?.stopReason, modelRequests: o.requests.length, ownExecCommandStillDeclared: declared.includes("exec_command"), warningsToTheAcpClient: o.sessionUpdateTexts, stderrLines: o.stderrTail.split("\n").filter((l) => /unknown|unrecogni|invalid|deprecat|ignor|config/i.test(l)).slice(0, 5) };
    renamed.push(row);
    note(`Q7b renamed | ${v.name} | started ${String(row.sessionStarted)} | error ${row.error ?? "none"} | model requests ${row.modelRequests} | exec_command declared ${String(row.ownExecCommandStillDeclared)} | warnings ${row.warningsToTheAcpClient.length} | stderr ${row.stderrLines[0] ?? ""}`);
    addMd(`- renamed setting, ${v.name}: session started ${String(row.sessionStarted)}; error to the ACP client: ${row.error ?? "none"}; the model was reached: ${row.modelRequests > 0}; Codex's own exec_command still declared (the setting was ignored): ${String(row.ownExecCommandStillDeclared)}; warnings to the ACP client: ${row.warningsToTheAcpClient.length}; stderr: \`${(row.stderrLines[0] ?? "none").slice(0, 160)}\``);
  }
  q7b.renamedSetting = renamed;
  report.q7b = q7b;
  report.q7Settings = {
    "session/new": "cwd; mcpServers (not used here: a server handed in this way cannot carry omit_tools_from, so the entry is in CODEX_CONFIG); _meta.mcpStartupAwaitTimeoutMs; systemPrompt {mode:'append'} for the instruction",
    "CODEX_CONFIG env": "model, model_provider and the fake provider, default_permissions and the permissions profile, mcp_servers.<server> (command, args, env, omit_tools_from), code_mode.direct_only_tool_namespaces, features.shell_tool, features.view_image, features.non_prefixed_mcp_tool_names, features.code_mode_only, features.code_mode_only_strict_3p_tools",
    "-c flags": "none (the adapter is started with no arguments)",
    "CODEX_EXEC_SERVER_URL": "a reroute is an environment variable of the adapter's process, round 2's rows",
  };
  const noneRow = (report.reroute as { mode: string; declaredEnvTools?: string[] }[] | undefined)?.find((x) => x.mode === "none");
  addMd(`With CODEX_EXEC_SERVER_URL=none the declared environment tools were: ${noneRow?.declaredEnvTools?.join(", ") || "none declared"} (removed from the list if empty, only failing if listed).`);
  for (const r of [A, B]) r.proc.kill();
}

try {
  await main();
} catch (e) {
  report.fatal = (e as Error).stack ?? String(e);
  note(`FATAL ${(e as Error).message}`);
  addMd("", `FATAL: ${(e as Error).message}`);
}
writeFileSync(join(out, `summary-${process.platform}.json`), JSON.stringify(report, null, 2));
writeFileSync(join(out, `summary-${process.platform}.md`), md.join("\n"));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n${md.join("\n")}\n`);
writeFileSync(join(out, `trace-${process.platform}.txt`), trace.join("\n"));
process.exit(0);
