// CODEX-MEASURE: Codex started the way MOSS starts it (codex-acp, which drives `codex app-server`, with CODEX_CONFIG
// carrying a permissions profile like MOSS's, NO_BROWSER, a throwaway CODEX_HOME and a stdio MCP server handed in at
// session/new), against a scripted Responses stand-in on loopback. Four questions, each answered from captured traffic:
//   Q1 placement of a fed tool group      Q2 moving one session between two exec-servers mid-session
//   Q3 a dropped exec-server connection   Q4 what Codex sends on a rerouted call (sandbox, approvals, cwd, env names)
// Writes results/summary-<os>.json and .md, raw request bodies (raw/) and exec-server traffic (exec-*.jsonl, env values
// redacted). Measurement only: no product behaviour. A sandbox's refusal is a finding, never turned off. Run on CI.
//   bun spikes/codex-measure/run.ts   env: CODEX_PATH, ACP_ENTRY (the adapter's dist/index.js), OUT (results folder)
import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { AcpClient } from "./acp-client";
import { startExecStandIn, type ExecStandIn } from "./exec-stand-in";
import { startFakeResponses, type CapturedRequest, type Reply, type Script, type ScriptedCall } from "./fake-responses";
import { ENV_TOOLS, attribute, placementOf, rerouteScript, verdictOf, type Served } from "./measure";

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

// ---- one Codex session ----
interface Turn { script: Script; before?: () => void | Promise<void> }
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
}
interface Outcome {
  name: string; model: string; requests: CapturedRequest[]; guardian: CapturedRequest[]; otherPaths: string[]; mcpCalls: string[]; mcpNotes: string[];
  turns: { startedAt: number; endedAt?: number; stopReason?: string; error?: string }[];
  answers: { n: number; at: number; text: string }[];
  permissions: { at: number; params: unknown }[];
  lastTools: string[]; stderrTail: string; error?: string;
}

async function scenario(s: Scenario, ws: string): Promise<Outcome> {
  const answers: Outcome["answers"] = [];
  let turn = 0;
  let base = 0;
  const script: Script = (req) => {
    if (req.guardian) return text(GUARDIAN);
    if (req.outputs > 0 && !answers.some((a) => a.n === req.outputs)) answers.push({ n: req.outputs, at: req.at, text: (req.lastOutput ?? "").slice(0, 500) });
    return s.turns[Math.min(turn, s.turns.length - 1)]!.script({ ...req, outputs: req.outputs - base });
  };
  const fake = startFakeResponses(script, undefined, SERVER);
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
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    CODEX_HOME: home, CODEX_PATH: codex, CODEX_CONFIG: JSON.stringify(config), NO_BROWSER: "1",
    FAKE_KEY: "dummy-not-a-key", OPENAI_API_KEY: "dummy-not-a-key", CODEX_API_KEY: "dummy-not-a-key",
    ...(s.execUrl !== undefined ? { CODEX_EXEC_SERVER_URL: s.execUrl } : {}),
  };
  const err: string[] = [];
  const client = new AcpClient({ command: bun, args: [adapter], env, cwd: ws, onLine: (d, t) => { if (d === "err") err.push(t); } });
  const o: Outcome = { name: s.name, model: s.model, requests: [], guardian: [], otherPaths: [], mcpCalls: [], mcpNotes: [], turns: [], answers, permissions: [], lastTools: [], stderrTail: "" };
  try {
    const init = (await client.request("initialize", { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "moss", title: "MOSS", version: "0.0.0" } })) as { authMethods?: { id: string }[] };
    const mcpServers = s.viaAcp === false ? [] : [{ name: SERVER, command: mcp.command, args: mcp.args, env: [{ name: "MCP_STAND_IN_LOG", value: mcpLog }] }];
    // The adapter starts MCP servers without waiting unless asked: wait up to 30 s so the first request carries their tools.
    const params = { cwd: ws, mcpServers, _meta: { mcpStartupAwaitTimeoutMs: 30_000 } };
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
    for (let i = 0; i < s.turns.length; i++) {
      turn = i;
      base = Math.max(0, ...fake.requests.filter((r) => !r.guardian).map((r) => r.outputs));
      await s.turns[i]!.before?.();
      const t: Outcome["turns"][number] = { startedAt: Date.now() };
      o.turns.push(t);
      try {
        const r = (await client.request("session/prompt", { sessionId: session.sessionId, prompt: [{ type: "text", text: "go" }] }, s.timeoutMs ?? 90_000)) as { stopReason?: string };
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
    client.close();
    fake.stop();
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
    const row = { case: c.name, model: c.model, verdict, firstRequestKeys: first?.keys, has: first?.has, placement: p, requests: o.requests.length, mcpNotes: o.mcpNotes, turns: o.turns, error: o.error, stderrTail: o.error || !p ? o.stderrTail : undefined };
    placements.push(row);
    note(`Q1 | ${c.name} | ${verdict}${o.error ? ` | ERROR ${o.error}` : ""}`);
    addMd(`| ${c.name} | \`${c.model}\` | ${verdict} | ${p?.topLevel.slice(0, 4).join(", ") || "-"} | ${first?.has.instructions ?? "-"} | ${first?.has.tools ?? "-"} | ${o.mcpCalls.length} | ${o.mcpNotes[0]?.slice(0, 120).replace(/\|/g, "/") ?? ""} |`);
  }
  // Is it behind tool_search? Ask for it by name and see what comes back and what is declared afterwards.
  {
    const o = await scenario({ name: "tool_search probe", model: direct, turns: [{ script: seq([], ["tool_search", () => fn("tool_search", "tool_search", { query: `${SERVER} Bash stand-in command`, limit: 10 })]) }] }, ws);
    const after = o.requests.at(-1);
    const probe = { answers: o.answers, declaredAfter: o.lastTools, mentionedAfter: after?.has, mcpNotes: o.mcpNotes, error: o.error };
    placements.push({ case: "tool_search probe", ...probe });
    note(`Q1 | tool_search probe | answer ${o.answers[0]?.text.slice(0, 160)}`);
    addMd("", `tool_search probe: answer \`${(o.answers[0]?.text ?? "none").slice(0, 200).replace(/\n/g, " ")}\`; the server named in the next request's tools: ${String(after?.has.tools)}`);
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
