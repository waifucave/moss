// L4-MEASURE: a timing bench for one bot tool round, never merged. It drives the real BotSessionDriver on the embedded
// runtime (one Worker per session) with the scripted `winter-test/calls` model, at fully automatic, with the engine's
// own approval check (botApprovalCheck over the real broker), sandbox draw (botSandboxSettings), file fence and, on a
// Mac, a per-command sandbox callback and the process holder. Each round is split into phases from the messages that
// cross the Worker channel (stamped on the host's thread) and from timers around the bench's own closures.
//
// The numbers go to $L4_OUT/notices-*.txt as ready-made GitHub annotation lines; the workflow prints them.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnEmbeddedWorker } from "@waifucave/clover-agent-runtime/embedded-host";
import { buildHostSandboxRunInputs, runCommand } from "@waifucave/clover-agent-runtime/sandbox";
import { buildSeatbeltProfile } from "@waifucave/clover-agent-runtime/testing";
import type { Level, Os } from "@waifucave/moss-protocol";
import type { Card } from "@waifucave/moss-protocol";
import { MossApprovalBroker } from "../../src/approvals/broker";
import { botApprovalCheck, fileToolCheckOptions } from "../../src/approvals/bot-check";
import { heldFolderOfAny, pathsClassOnDisk } from "../../src/approvals/ordinary-paths";
import { hostShellHeldFolders } from "../../src/agents/bot-child";
import { storeHomeFor } from "../../src/agent/paths";
import type { BotSessionContext, EffectiveBot } from "../../src/bots/service";
import { botPaths } from "../../src/bots/paths";
import type { TurnControl, TurnInput } from "../../src/contracts/session-host";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { MossFence } from "../../src/fence/fence";
import { botSandboxSettings } from "../../src/fence/sandbox-settings";
import { BotSessionDriver, botFileFence, botSandbox, withBotKeyReads, withSecretReads, type BotDriverDeps } from "../../src/runtime-sdk/turn-loop/driver";
import { createEmbeddedSessionHost, embeddedVersionCheck, EMBEDDED_SHUTDOWN_BUDGET_MS } from "../../src/runtime-sdk/embedded";
import { buildCoreBrand } from "../../src/runtime-sdk/brand";

setDefaultTimeout(1_200_000);
const WARM = Number(process.env.L4_WARM ?? 5);
const ROUNDS = Number(process.env.L4_ROUNDS ?? 30);
const OS: Os = process.platform === "darwin" ? "macos" : "linux";
const OSNAME = OS === "macos" ? "macOS" : "Linux";
const OUT = process.env.L4_OUT ?? join(tmpdir(), "l4-out");
mkdirSync(OUT, { recursive: true });

// ---- statistics and annotation lines -------------------------------------------------------------------------------
const sorted = (xs: number[]) => [...xs].sort((a, b) => a - b);
const median = (xs: number[]) => { const s = sorted(xs); const n = s.length; return n === 0 ? NaN : n % 2 ? s[(n - 1) / 2]! : (s[n / 2 - 1]! + s[n / 2]!) / 2; };
const p90 = (xs: number[]) => { const s = sorted(xs); return s.length === 0 ? NaN : s[Math.min(s.length - 1, Math.ceil(0.9 * s.length) - 1)]!; };
const f1 = (x: number) => (Number.isNaN(x) ? "n/a" : x.toFixed(1));
const escData = (s: string) => s.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
const escProp = (s: string) => escData(s).replace(/:/g, "%3A").replace(/,/g, "%2C");
const notice = (title: string, lines: string[]) => `::notice title=${escProp(`${OSNAME} ${title}`)}::${escData(lines.join("\n"))}`;
const noticeFiles: Record<string, string[]> = { "1": [], "2": [], "3": [] };
const emit = (file: "1" | "2" | "3", title: string, lines: string[]) => {
  noticeFiles[file]!.push(notice(title, lines));
  writeFileSync(join(OUT, `notices-${file}.txt`), noticeFiles[file]!.join("\n") + "\n");
  console.log(`L4M ${OSNAME} ${title}\n  ${lines.join("\n  ")}`);
};
const stat = (name: string, xs: number[], unit = "ms") => `${name}: median ${f1(median(xs))} ${unit}, p90 ${f1(p90(xs))} ${unit} (n=${xs.length})`;

// ---- the Worker channel tap ----------------------------------------------------------------------------------------
interface Ev { t: number; dir: "w2h" | "h2w"; label: string; id?: string }
let sink: Ev[] | undefined;
const push = (dir: Ev["dir"], label: string, id?: string, t = performance.now()) => { sink?.push({ t, dir, label, ...(id === undefined ? {} : { id }) }); };

function lineLabel(line: string): { label: string; id?: string } {
  const head = line.slice(0, 240);
  const type = /"type":"([A-Za-z_]+)"/.exec(head)?.[1] ?? "?";
  const id = /"requestId":"([^"]+)"/.exec(line)?.[1];
  if (type === "control_request") {
    const sub = /"subtype":"([A-Za-z_.:-]+)"/.exec(line)?.[1] ?? "?";
    const events = [...line.matchAll(/"event":"([A-Za-z]+)"/g)].map((m) => m[1]).join("+");
    const tool = /"toolName":"([A-Za-z_]+)"/.exec(line)?.[1];
    return { label: `req:${sub}${events === "" ? "" : `:${events}`}${tool === undefined ? "" : `:${tool}`}`, ...(id === undefined ? {} : { id }) };
  }
  if (type === "control_response") return { label: "resp", ...(id === undefined ? {} : { id }) };
  const flags = [line.includes('"type":"tool_use"') ? "tool_use" : "", line.includes('"type":"tool_result"') ? "tool_result" : ""].filter((x) => x !== "").join("+");
  return { label: `msg:${type}${flags === "" ? "" : `:${flags}`}` };
}

function tapWorker(w: Worker): Worker {
  w.addEventListener("message", (e: MessageEvent) => {
    const t = performance.now();
    const m = e.data as { kind?: string; chunk?: string; op?: string };
    if (m.kind === "stdout" && typeof m.chunk === "string") {
      for (const line of m.chunk.split("\n")) if (line.trim() !== "") { const l = lineLabel(line); push("w2h", l.label, l.id, t); }
    } else if (m.kind === "sandbox-for-request") push("w2h", "sfor-req", undefined, t);
    else if (m.kind === "sandbox-for-taken") push("w2h", "sfor-taken", undefined, t);
    else if (m.kind === "sandbox-for-ended") push("w2h", "sfor-ended", undefined, t);
    else if (m.kind === "process-group") push("w2h", `pg-${m.op}`, undefined, t);
  });
  const post = w.postMessage.bind(w) as (m: unknown, ...rest: unknown[]) => void;
  (w as unknown as { postMessage: typeof post }).postMessage = (m: unknown, ...rest: unknown[]) => {
    const t = performance.now();
    const x = m as { kind?: string; chunk?: string };
    if (x.kind === "stdin" && typeof x.chunk === "string") {
      for (const line of x.chunk.split("\n")) if (line.trim() !== "") { const l = lineLabel(line); push("h2w", l.label, l.id, t); }
    } else if (x.kind === "sandbox-for-answer") push("h2w", "sfor-ans", undefined, t);
    post(m, ...rest);
  };
  return w;
}

// ---- the bench's own timers (reset each turn) ----------------------------------------------------------------------
const acc = new Map<string, { n: number; ms: number }>();
function timed<A extends unknown[], R>(name: string, fn: (...a: A) => R): (...a: A) => R {
  return (...a: A) => {
    const t = performance.now();
    try { return fn(...a); } finally { const e = acc.get(name) ?? { n: 0, ms: 0 }; e.n++; e.ms += performance.now() - t; acc.set(name, e); }
  };
}

// ---- a world: a user's home with the MOSS home inside it -----------------------------------------------------------
const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

function makeWorld() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "l4m-")));
  temps.push(base);
  const user = join(base, "u");
  const moss = join(user, ".moss");
  const temp = join(base, "t");
  mkdirSync(temp, { recursive: true });
  // A home of the ordinary shape: visible folders, dot-folders and files, a Library, a few repositories.
  for (let i = 0; i < 30; i++) mkdirSync(join(user, i < 6 ? ["Documents", "Desktop", "Downloads", "Pictures", "Music", "Projects"][i]! : `Folder${i}`), { recursive: true });
  for (let i = 0; i < 12; i++) mkdirSync(join(user, `.dot${i}`), { recursive: true });
  for (let i = 0; i < 10; i++) writeFileSync(join(user, `.rc${i}`), "x\n");
  for (let i = 0; i < 10; i++) writeFileSync(join(user, `file${i}.txt`), "x\n");
  for (let i = 0; i < 10; i++) mkdirSync(join(user, "Library", `Sub${i}`), { recursive: true });
  for (let i = 0; i < 5; i++) { mkdirSync(join(user, "Projects", `app${i}`, ".git", "hooks"), { recursive: true }); writeFileSync(join(user, "Projects", `app${i}`, ".git", "config"), "[core]\n"); }
  mkdirSync(moss, { recursive: true });
  writeFileSync(join(moss, "settings.json"), "{}\n");
  const paths = botPaths(moss, "luna");
  mkdirSync(paths.scratch, { recursive: true });
  mkdirSync(paths.root, { recursive: true });
  const bot: EffectiveBot = { id: "luna", name: "Luna", instructions: "You are Luna.", model: "winter-test/calls", modelFrom: "user", userLayer: [] };
  const ctx = {
    bot, botId: "luna", sessionId: "b_luna", kind: "bot", computer: "Studio", paths, level: "automatic" as Level,
    caller: { kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" },
    current: () => bot, memoryBlock: () => "<memory>\nnothing yet\n</memory>",
    mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false,
  } as unknown as BotSessionContext & { bot: EffectiveBot };
  const fence = new MossFence({ os: OS, home: user, mossHome: moss, temp });
  const level: Level = "automatic";
  const draw = (c: BotSessionContext) => botSandboxSettings(fence.forCaller(c.caller).policy(), {
    mossHome: fence.mossHome, userHome: fence.home, level, grantedWrite: [], ownFolders: [c.paths.scratch, c.paths.root],
    pathFolders: hostShellHeldFolders(OS, fence.home),
  });
  const folderClass = (ps: readonly string[]) => pathsClassOnDisk(ps, { home: user, os: OS, mossHome: moss, pathFolders: hostShellHeldFolders(OS, user) });
  return { base, user, moss, temp, paths, ctx, fence, level, draw, folderClass };
}
type World = ReturnType<typeof makeWorld>;

function approval(w: World) {
  let reviews = 0;
  const cards: Card[] = [];
  const broker = new MossApprovalBroker({
    clock: new FakeClock(), levels: () => w.level, fence: (c) => (c === "Studio" ? w.fence : undefined), localComputer: "Studio",
    pathClass: w.folderClass,
    heldFolder: (paths) => heldFolderOfAny(paths, { os: OS, pathFolders: hostShellHeldFolders(OS, w.user), toolHomes: [] }),
    reviewer: async () => { reviews++; return "safe"; },
  });
  // A card is a finding (the round is flagged); it is answered "deny" at once so a round never waits on a person.
  broker.watch((e) => {
    if (e.type !== "requested") return;
    cards.push(e.card);
    void broker.answer(e.card.id, { optionId: "deny", hash: e.card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(e.card.id)!, input: "click", at: 1 } }, { role: "app" });
  });
  const sandboxOfCheck = timed("draw in the permission check", w.draw);
  const check = botApprovalCheck(broker, {
    ...fileToolCheckOptions({
      userHome: w.user, userHomeReal: w.user, mossHome: w.moss, localComputer: "Studio", fence: w.fence, os: OS,
      levelOf: () => w.level, sandboxOf: sandboxOfCheck as never, folderClass: timed("path class", w.folderClass),
    }),
    commandsSandboxed: true,
  });
  return { check, cards, reviews: () => reviews };
}

function control(): TurnControl {
  const ac = new AbortController();
  return { origin: "user", signal: ac.signal, onFold: () => () => {}, record: () => {} };
}
const userInput = (text: string): TurnInput => ({ from: "user", text, device: "d_1", sentAt: Date.now(), clientMessageId: crypto.randomUUID() });

// ---- phases from one round's events --------------------------------------------------------------------------------
function derive(ev: Ev[], t0: number, t1: number, bash: boolean): Record<string, number> {
  const out: Record<string, number> = {};
  const at = (e: Ev | undefined) => e?.t;
  const find = (pred: (e: Ev) => boolean, from = 0) => { for (let i = from; i < ev.length; i++) if (pred(ev[i]!)) return i; return -1; };
  const iEmit = find((e) => e.dir === "w2h" && e.label.includes("tool_use"));
  const iPre = find((e) => e.dir === "w2h" && e.label.startsWith("req:") && e.label.includes("PreToolUse"));
  const rPre = iPre < 0 ? -1 : find((e) => e.dir === "h2w" && e.label === "resp" && e.id === ev[iPre]!.id, iPre);
  const iPerm = find((e) => e.dir === "w2h" && e.label.startsWith("req:permission"));
  const rPerm = iPerm < 0 ? -1 : find((e) => e.dir === "h2w" && e.label === "resp" && e.id === ev[iPerm]!.id, iPerm);
  const iSf = find((e) => e.label === "sfor-req");
  const aSf = find((e) => e.label === "sfor-ans", Math.max(iSf, 0));
  const iAdd = find((e) => e.label === "pg-add");
  const iRem = find((e) => e.label === "pg-remove", Math.max(iAdd, 0));
  const iEnd = find((e) => e.label === "sfor-ended", Math.max(iAdd, 0));
  const iPost = find((e) => e.dir === "w2h" && e.label.startsWith("req:") && (e.label.includes("PostToolUse")));
  const rPost = iPost < 0 ? -1 : find((e) => e.dir === "h2w" && e.label === "resp" && e.id === ev[iPost]!.id, iPost);
  const iRes = find((e) => e.dir === "w2h" && e.label.includes("tool_result"));
  const iFinal = (() => { for (let i = ev.length - 1; i >= 0; i--) if (ev[i]!.dir === "w2h" && ev[i]!.label.startsWith("msg:result")) return i; return -1; })();
  const d = (name: string, a: number | undefined, b: number | undefined) => { if (a !== undefined && b !== undefined) out[name] = b - a; };
  const T = (i: number) => (i < 0 ? undefined : ev[i]!.t);
  d("01 turn start -> model call emitted", t0, T(iEmit));
  d("02 emitted -> runtime asks the PreToolUse hook (Worker hop out)", T(iEmit), T(iPre));
  d("03 PreToolUse hook, host side", T(iPre), T(rPre));
  d("04 hook answered -> runtime asks permission (Worker hop back + runtime)", T(rPre), T(iPerm));
  d("05 permission check, host side (canUseTool chain)", T(iPerm), T(rPerm));
  if (bash) {
    d("06 permission answered -> runtime asks the command sandbox", T(rPerm), T(iSf));
    d("07 command sandbox callback, host side", T(iSf), T(aSf));
    d("08 sandbox answer -> process started (runtime: merge, profile, monitor, launch)", T(aSf), T(iAdd));
    d("09 process started -> process ended (apply, holder, command)", T(iAdd), T(iRem));
    d("10 process ended -> PostToolUse hook asked (drain, result)", T(iRem), T(iPost));
  } else {
    d("06 permission answered -> PostToolUse hook asked (the tool itself)", T(rPerm), T(iPost));
  }
  d("11 PostToolUse hook, host side", T(iPost), T(rPost));
  d("12 hook answered -> tool result frame at the host", T(rPost), T(iRes));
  d("13 tool result -> final reply frame (next model request, fake provider)", T(iRes), T(iFinal));
  d("14 final frame -> turn() returns", T(iFinal), t1);
  d("ROUND emitted -> tool result frame", T(iEmit), T(iRes));
  d("TURN total", t0, t1);
  return out;
}

// ---- cases ---------------------------------------------------------------------------------------------------------
interface Case { id: string; tool: "Bash" | "Write" | "Read"; command?: string; holder: boolean; sfor: boolean }

function holderPath(base: string): string | undefined {
  if (OS !== "macos") return undefined;
  try {
    const runtimeEntry = Bun.resolveSync("@waifucave/clover-agent-runtime/embedded-host", process.cwd());
    const src = join(dirname(dirname(runtimeEntry)), "native", "process-holder.c");
    if (!existsSync(src)) { console.log(`L4M no holder source at ${src}`); return undefined; }
    const out = join(base, "moss-process-holder");
    const cc = spawnSync("clang", ["-O2", "-o", out, src], { encoding: "utf8" });
    if (cc.status !== 0) { console.log(`L4M holder build failed: ${(cc.stderr ?? "").slice(0, 400)}`); return undefined; }
    spawnSync("codesign", ["--force", "--sign", "-", out], { encoding: "utf8" });
    return out;
  } catch (err) { console.log(`L4M holder not built: ${String(err).slice(0, 300)}`); return undefined; }
}

const sizesOf = (w: World) => {
  const s = botSandboxSettings(w.fence.forCaller(w.ctx.caller).policy(), { mossHome: w.moss, userHome: w.user, level: w.level, grantedWrite: [], ownFolders: [w.paths.scratch, w.paths.root], pathFolders: hostShellHeldFolders(OS, w.user) });
  const f = s.filesystem ?? {};
  const bytes = (xs: readonly string[] | undefined) => (xs ?? []).reduce((n, x) => n + x.length + 1, 0);
  return { s, f, bytes };
};

async function runCase(w: World, c: Case, holder: string | undefined): Promise<Record<string, number[]> | undefined> {
  const host = createEmbeddedSessionHost({ spawnWorker: (o) => spawnEmbeddedWorker({ ...o, createWorker: (entry: string, env: Record<string, string>) => tapWorker(new Worker(entry, { env })) } as never) });
  const ap = approval(w);
  const drawTurn = timed("draw at turn start", w.draw);
  const sforOn = c.sfor && OS === "macos";
  const deps: BotDriverDeps = {
    home: w.moss, spawn: (o, pc) => host.spawn(o as never, pc as never) as never,
    canUseTool: (ctx, origin) => ap.check(ctx, origin as never) as never,
    sandbox: (ctx) => drawTurn(ctx),
    fileFence: botFileFence(w.fence, w.moss, OS, w.user),
    ...(c.holder && holder !== undefined ? { processHolder: holder } : { processHolder: join(w.base, "no-holder-here") }),
    ...(sforOn ? {
      // As the socket disk's answer is shaped: the session's settings less the two keys, no disk (no attach here).
      commandSandbox: ((_s: unknown, base: () => Record<string, unknown>) => ({
        sandboxFor: timed("sandboxFor callback body", async () => { const { allowUnsandboxedCommands: _a, excludedCommands: _e, ...settings } = base() as Record<string, unknown>; return settings; }),
        ended: () => {}, end: () => {},
      })) as never,
    } : {}),
    stopGraceMs: 5_000,
    log: () => {},
  };
  const driver = new BotSessionDriver(w.ctx, deps);
  const rounds: Record<string, number[]> = {};
  let sample = "";
  let bad = 0;
  let failure = "";
  const readFile = join(w.paths.scratch, "r.txt");
  writeFileSync(readFile, "hello\n");
  try {
    for (let i = 0; i < WARM + ROUNDS; i++) {
      const text = c.tool === "Bash"
        ? `CALL Bash ${JSON.stringify({ command: c.command, description: "time one command" })}`
        : c.tool === "Write"
          ? `CALL Write ${JSON.stringify({ file_path: join(w.paths.scratch, `w-${c.id}-${i}.txt`), content: "hello\n" })}`
          : `CALL Read ${JSON.stringify({ file_path: readFile })}`;
      acc.clear(); sink = []; const cards0 = ap.cards.length; const reviews0 = ap.reviews();
      const t0 = performance.now();
      const end = await Promise.race([driver.turn(userInput(text), control()), new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`round ${i} of ${c.id} took over 90 s`)), 90_000))]);
      const t1 = performance.now();
      const ev = sink; sink = undefined;
      const answered = JSON.parse(end.text ?? "[]") as { name: string | null; isError: boolean; content: string }[];
      const r = answered.find((x) => x.name === c.tool);
      const expectErr = c.command === "false";
      if (end.reason !== "end_turn" || r === undefined || r.isError !== (expectErr ? true : false) || ap.cards.length !== cards0 || ap.reviews() !== reviews0) {
        bad++;
        if (bad <= 3) console.log(`L4M ${c.id} round ${i}: reason=${end.reason} result=${JSON.stringify(r)?.slice(0, 300)} cards+${ap.cards.length - cards0} reviews+${ap.reviews() - reviews0} text=${(end.text ?? "").slice(0, 300)}`);
      }
      if (i === WARM + 2) sample = ev.map((e) => `${(e.t - t0).toFixed(1)} ${e.dir} ${e.label}`).join("\n");
      if (i < WARM) continue;
      const ph = derive(ev, t0, t1, c.tool === "Bash");
      for (const [k, v] of Object.entries(ph)) (rounds[k] ??= []).push(v);
      for (const [k, v] of acc) { (rounds[`own: ${k} (ms)`] ??= []).push(v.ms); (rounds[`own: ${k} (calls)`] ??= []).push(v.n); }
    }
  } catch (err) {
    failure = String(err).slice(0, 300);
  } finally {
    await driver.stop().catch(() => {});
    await host.shutdown(EMBEDDED_SHUTDOWN_BUDGET_MS).catch(() => {});
  }
  const lines = Object.keys(rounds).sort().map((k) => stat(k, rounds[k]!, k.endsWith("(calls)") ? "calls" : "ms"));
  if (failure !== "") lines.unshift(`FAILED: ${failure}`);
  if (bad > 0) lines.unshift(`WARNING: ${bad} of ${WARM + ROUNDS} rounds did not end as expected (a card, a reviewer call or an error); see the log`);
  emit("1", c.id, lines);
  emit("3", `${c.id} raw timeline (one round, ms from turn start)`, sample.split("\n").slice(0, 60));
  return rounds;
}

const available = embeddedVersionCheck() === undefined;
describe.if(available)("L4-MEASURE one bot tool round", () => {
  const w = makeWorld();
  let holder: string | undefined;

  test("sizes of the drawn settings and the profile; draw and spawn costs outside the engine", async () => {
    const { s, f, bytes } = sizesOf(w);
    const globs = (f.denyWrite ?? []).filter((d) => d.includes("*")).length;
    emit("2", "sizes of the drawn sandbox settings (fully automatic, home of about 100 entries)", [
      `allowWrite: ${(f.allowWrite ?? []).length} entries, ${bytes(f.allowWrite)} bytes`,
      `denyWrite: ${(f.denyWrite ?? []).length} entries (${globs} globs), ${bytes(f.denyWrite)} bytes`,
      `denyRead: ${(f.denyRead ?? []).length} entries, ${bytes(f.denyRead)} bytes`,
      `settings as JSON: ${JSON.stringify(s).length} bytes`,
      `home entries: ${(readdirCount(w.user))}`,
    ]);
    const ff = { userHome: w.user, os: OS, home: w.moss } as never;
    const full = botSandbox(withBotKeyReads(withSecretReads(s, ff), ff), { userHome: w.user, os: OS });
    const lines: string[] = [];
    const time = (name: string, n: number, fn: () => unknown) => { const xs: number[] = []; for (let i = 0; i < n + 3; i++) { const t = performance.now(); fn(); if (i >= 3) xs.push(performance.now() - t); } lines.push(stat(name, xs)); };
    time("botSandboxSettings draw (fence policy + draw)", ROUNDS, () => w.draw(w.ctx));
    time("hostShellHeldFolders", ROUNDS, () => hostShellHeldFolders(OS, w.user));
    time("fence policy only", ROUNDS, () => w.fence.forCaller(w.ctx.caller).policy());
    time("botSandbox forms (secret reads, key reads, deny forms)", ROUNDS, () => botSandbox(withBotKeyReads(withSecretReads(s, ff), ff), { userHome: w.user, os: OS }));
    const sf = full.filesystem ?? {};
    const inputs = buildHostSandboxRunInputs({ cwd: w.paths.scratch, env: {}, settings: full as never, writableRoots: sf.allowWrite ?? [], home: w.user });
    time("runtime buildHostSandboxRunInputs", ROUNDS, () => buildHostSandboxRunInputs({ cwd: w.paths.scratch, env: {}, settings: full as never, writableRoots: sf.allowWrite ?? [], home: w.user }));
    lines.push(`after the driver's forms: allowWrite ${(sf.allowWrite ?? []).length}, denyWrite ${(sf.denyWrite ?? []).length}, denyRead ${(sf.denyRead ?? []).length}; run inputs: ${(inputs.denyWritePaths ?? []).length} plain write denies, ${(inputs.denyWriteRegexes ?? []).length} write-deny regexes, ${(inputs.denyReadPaths ?? []).length} plain read denies, ${(inputs.denyReadRegexes ?? []).length} read-deny regexes`);
    if (OS === "macos") {
      const draw = () => buildSeatbeltProfile({
        cwd: inputs.cwd, writableRoots: inputs.writableRoots,
        ...(inputs.denyWritePaths ? { denyWritePaths: inputs.denyWritePaths } : {}), ...(inputs.denyReadPaths ? { denyReadPaths: inputs.denyReadPaths } : {}),
        ...(inputs.denyWriteRegexes ? { denyWriteRegexes: inputs.denyWriteRegexes } : {}), ...(inputs.denyReadRegexes ? { denyReadRegexes: inputs.denyReadRegexes } : {}),
        ...(inputs.denyWriteGlobFixedPrefixes ? { denyWriteGlobFixedPrefixes: inputs.denyWriteGlobFixedPrefixes } : {}),
        ...(inputs.denyReadGlobFixedPrefixes ? { denyReadGlobFixedPrefixes: inputs.denyReadGlobFixedPrefixes } : {}),
        ...(inputs.denyReadGlobEntries ? { denyReadGlobEntries: inputs.denyReadGlobEntries } : {}),
        allowNetwork: false, home: w.user,
      } as never);
      const profile = draw();
      lines.push(`seatbelt profile: ${profile.length} chars, ${profile.split("\n").length} lines`);
      time("runtime buildSeatbeltProfile", ROUNDS, draw);
      const file = join(w.base, "bot.sb");
      writeFileSync(file, profile);
      const spawnMs = (argv: string[]) => { const xs: number[] = []; for (let i = 0; i < ROUNDS + 3; i++) { const t = performance.now(); spawnSync(argv[0]!, argv.slice(1), { stdio: "ignore" }); if (i >= 3) xs.push(performance.now() - t); } return xs; };
      lines.push(stat("spawn /usr/bin/true (no sandbox)", spawnMs(["/usr/bin/true"])));
      lines.push(stat("spawn sandbox-exec -f <that profile> /usr/bin/true", spawnMs(["/usr/bin/sandbox-exec", "-f", file, "/usr/bin/true"])));
    }
    emit("2", "draw and spawn costs outside the engine", lines);
  });

  test("the runtime's own sandboxed command with MOSS's settings (runCommand, no Worker, no host callbacks)", async () => {
    const { s } = sizesOf(w);
    const ff = { userHome: w.user, os: OS, home: w.moss } as never;
    const full = botSandbox(withBotKeyReads(withSecretReads(s, ff), ff), { userHome: w.user, os: OS });
    holder ??= holderPath(w.base);
    const lines: string[] = [];
    const brand = buildCoreBrand(undefined, w.moss);
    const variants: { name: string; command: string; rv: boolean; holder: boolean }[] = [];
    for (const h of OS === "macos" && holder !== undefined ? [false, true] : [false]) {
      variants.push({ name: `true, no violation monitor${h ? ", holder" : ""}`, command: "true", rv: false, holder: h });
      variants.push({ name: `true, violation monitor${h ? ", holder" : ""}`, command: "true", rv: true, holder: h });
      variants.push({ name: `false, violation monitor${h ? ", holder" : ""}`, command: "false", rv: true, holder: h });
    }
    for (const v of variants) {
      const xs: number[] = [];
      try {
        for (let i = 0; i < WARM + ROUNDS; i++) {
          const inputs = buildHostSandboxRunInputs({
            cwd: w.paths.scratch, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: w.user, TMPDIR: tmpdir() }, settings: full as never,
            writableRoots: full.filesystem?.allowWrite ?? [], home: w.user, brand: brand as never, storeHome: storeHomeFor(w.moss),
          });
          const t = performance.now();
          await runCommand({ ...inputs, command: v.command, timeoutMs: 30_000, settings: full as never, reportViolations: v.rv, ...(v.holder && holder !== undefined ? { processHolder: holder } : {}) } as never);
          if (i >= WARM) xs.push(performance.now() - t);
        }
        lines.push(stat(`runCommand ${v.name}`, xs));
      } catch (err) {
        lines.push(`runCommand ${v.name}: failed: ${String(err).slice(0, 200)}`);
        console.log(`::warning title=L4 runCommand ${v.name}::${escData(String(err).slice(0, 500))}`);
      }
    }
    emit("2", "the runtime's sandboxed command, in this process (runCommand with MOSS's drawn settings)", lines);
  });

  const cases: Case[] = [
    { id: "Bash true", tool: "Bash", command: "true", holder: true, sfor: true },
    { id: "Bash false", tool: "Bash", command: "false", holder: true, sfor: true },
    { id: "Write small file", tool: "Write", holder: true, sfor: true },
    { id: "Read small file", tool: "Read", holder: true, sfor: true },
    ...(OS === "macos" ? [
      { id: "Bash true, holder off", tool: "Bash", command: "true", holder: false, sfor: true } as Case,
      { id: "Bash true, no per-command callback", tool: "Bash", command: "true", holder: true, sfor: false } as Case,
    ] : []),
  ];
  for (const c of cases) {
    test(`round: ${c.id}`, async () => {
      holder ??= holderPath(w.base);
      const rounds = await runCase(w, c, holder);
      expect(rounds).toBeDefined();
    });
  }

  afterAll(() => {
    emit("2", "setup", [`holder: ${OS !== "macos" ? "not applicable (Linux)" : holder === undefined ? "not built, so the holder-on cases ran with no holder" : "built from the runtime's native/process-holder.c (clang -O2, ad hoc signed)"}`, `warm-up ${WARM}, measured ${ROUNDS}`,
      "not wired in this bench: plugin hooks, the mount manager and live folders, a real socket disk, the event log, the page and MCP servers, a real model"]);
  });
});

function readdirCount(dir: string): number {
  try { return readdirSync(dir).length; } catch { return -1; }
}
