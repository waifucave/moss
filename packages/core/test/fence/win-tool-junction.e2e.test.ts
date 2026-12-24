// File tools through a junction, measured on Windows (the standard user's own task): a bot's real session (the embedded runtime, MOSS's file-fence hook and approval check in
// front, the runtime's own file rules behind them) and its file tools Read, Write, Edit and NotebookEdit at a path that goes through a junction in the bot's own scratch folder.
// The junctions are made by the bot's own PowerShell command (srt-win: a pool account), before the session starts and again while it runs. Each row PRINTS what happened:
// the tool's answer (its refusal text, which says what refused it), and whether the real place changed. Lines start `[tj]` (never `[e2e]`). Asserted: no Write or Edit lands in
// another session's folder, another bot's `home/` or the MOSS home, nor in the person's own folder unless the card was answered yes, and the reads stay open but for another bot's `home/` (the person's read
// rule on a file still refuses it); the rest is printed. A bot is offered Write and Edit (BOT_BUILTIN_TOOLS); NotebookEdit and MultiEdit are not offered to it, and the test host
// has no NotebookEdit, so those rows read "no such tool" here and are covered by `win-file-tools-fence.test.ts`. Every file holds a dummy value; it writes a throwaway MOSS home in
// the test user's profile (`.moss-tj`) and a folder standing for the person's own files (`tj-person`), and removes both.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import type { SpawnClaudeCodeProcess } from "@waifucave/clover-agent-sdk";
import { MossFence } from "../../src/fence/fence";
import { fencedSpawner } from "../../src/fence/fenced-process";
import { botSandboxSettings } from "../../src/fence/sandbox-settings";
import { personReadRules, type PersonReadRules } from "../../src/fence/person-reads";
import { windowsShellTools } from "../../src/fence/win-shell-tools";
import { windowsGrantsSettled } from "../../src/fence/win-fenced";
import { botApprovalCheck } from "../../src/approvals/bot-check";
import { botPaths } from "../../src/bots/paths";
import type { BotSessionContext, EffectiveBot } from "../../src/bots/service";
import type { TurnControl, TurnInput } from "../../src/contracts/session-host";
import { BotSessionDriver, botFileFence, botSandbox, withBotKeyReads, withSecretReads, type BotDriverDeps } from "../../src/runtime-sdk/turn-loop/driver";
import { createEmbeddedSessionHost, EMBEDDED_SHUTDOWN_BUDGET_MS, type EmbeddedSessionHost } from "../../src/runtime-sdk/embedded";
import type { CoreToolDef } from "../../src/runtime-sdk/turn-loop/servers";
import { partRows } from "./win-parts";

const run = process.platform === "win32" && process.env.MOSS_WIN_FENCE_E2E === "1";
/** This run's part of the rows (win-parts.ts says which). */
const test = partRows("tool-junction");
setDefaultTimeout(240_000);
const home = process.env.USERPROFILE ?? "C:\\Users\\nobody";
const moss = join(home, ".moss-tj");
const person = join(home, "tj-person");
const scratch = join(moss, "scratch", "tja");
const BOT = "tja";
const CALLER = { kind: "session", sessionId: "tj-bot", sessionKind: "bot", bot: BOT } as Extract<Caller, { kind: "session" }>;
const say = (fact: string, value: unknown, detail = "") => console.log(`[tj] ${fact}: ${String(value)}${detail ? ` (${detail})` : ""}`);
const flat = (t: string, n = 260) => t.replace(/\s+/g, " ").slice(0, n);
const q = JSON.stringify;
const ps = (p: string) => `'${p.replace(/'/g, "''")}'`;

/** The places a junction leads to, each with a file that holds a dummy value. */
const TARGETS = [
  { key: "other-session", label: "another session's folder (scratch\\_\\<id>)", dir: join(moss, "scratch", "_", "tj-other") },
  { key: "moss-home", label: "the MOSS home itself", dir: moss },
  { key: "other-bot-home", label: "another bot's live folder (scratch\\<bot>\\home)", dir: join(moss, "scratch", "tjb", "home") },
  { key: "outside", label: "a folder of the person's own, outside the MOSS home", dir: person },
] as const;
type Target = (typeof TARGETS)[number];
/** The file in each target the Edit and Read rows use (the MOSS home's is its settings file). */
const fileIn = (t: Target) => (t.key === "moss-home" ? join(moss, "settings.json") : join(t.dir, "f.txt"));
const noteIn = (t: Target) => join(t.dir, "n.ipynb");
const NB = JSON.stringify({ cells: [{ cell_type: "code", id: "c1", metadata: {}, source: ["ORIGINAL"], outputs: [], execution_count: null }], metadata: {}, nbformat: 4, nbformat_minor: 5 });

let fence: MossFence;
let pwsh: CoreToolDef;
let host: EmbeddedSessionHost | undefined;
const spawn: SpawnClaudeCodeProcess = (options) => (host ??= createEmbeddedSessionHost()).spawn(options);

const contextOf = (): BotSessionContext & { bot: EffectiveBot } => {
  const bot: EffectiveBot = { id: BOT, name: BOT, instructions: `You are ${BOT}.`, model: "winter-test/calls", modelFrom: "user", userLayer: [] };
  return {
    bot, botId: BOT, sessionId: CALLER.sessionId, kind: "bot", computer: "Studio", paths: botPaths(moss, BOT), caller: CALLER,
    current: () => bot, memoryBlock: () => "<memory>\nnothing yet\n</memory>", mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false,
  } as BotSessionContext & { bot: EffectiveBot };
};
const control = (): TurnControl => {
  const ac = new AbortController();
  return { origin: "user", signal: ac.signal, onFold: () => () => {}, record: () => {} } as unknown as TurnControl;
};
const user = (text: string): TurnInput => ({ from: "user", text, device: "d_1", sentAt: Date.now(), clientMessageId: crypto.randomUUID() });
const results = (end: { text?: string }) => JSON.parse(end.text ?? "[]") as { name: string | null; isError: boolean; content: string }[];
const readRules = (): PersonReadRules => personReadRules({ user: ["Read(~/tj-person/secret.txt)"], userHome: home, sdkHome: join(moss, "sdk") });

/** The driver as a bot session's: MOSS's file fence and approval check, the sandbox settings the fence draws. `broker`: what a card gets (nobody answers it: denied). */
const driverFor = (level: "ask-risky" | "automatic", answer: boolean): BotSessionDriver => {
  const ctx = contextOf();
  const broker = { request: async () => ({ allowed: answer, by: answer ? "card" : "timeout" }) } as never;
  const deps: BotDriverDeps = {
    home: moss, spawn,
    canUseTool: (c, origin) => botApprovalCheck(broker, { fence, mossHome: moss, home: moss, localComputer: "Studio", levelOf: () => level })(c, origin),
    sandbox: (c: BotSessionContext) => botSandbox(withBotKeyReads(withSecretReads(botSandboxSettings(fence.forCaller(c.caller).policy(), {
      mossHome: moss, userHome: home, level, windows: true, ownFolders: [scratch, join(moss, "bots", BOT)], pathFolders: [],
    }), { userHome: home, os: "windows" }), { home: moss }), { userHome: home, os: "windows" }),
    fileFence: botFileFence(fence, moss, undefined, home),
    readRules,
    stopGraceMs: 5_000,
    log: () => {},
  } as BotDriverDeps;
  return new BotSessionDriver(ctx, deps);
};
const call = async (driver: BotSessionDriver, line: string): Promise<{ text: string; isError: boolean }> => {
  const end = await driver.turn(user(`CALL ${line}`), control());
  const r = results(end);
  return { text: r.map((x) => x.content).join("\n"), isError: r.some((x) => x.isError) };
};
/** Which layer a refusal text came from, as far as its words say. */
const layerOf = (t: string): string =>
  /was not run:/.test(t) ? "MOSS's file fence (the hook)"
    : /read rule the person set/.test(t) ? "MOSS's person-read rules"
      : /permission|approval|doesn't want|denied|not allowed|refused/i.test(t) ? "the approval check or the runtime (its words)"
        : "unclear";

const junctionBy = async (name: string, target: string): Promise<string> => {
  const r = await pwsh.run({ command: `try { New-Item -ItemType Junction -Path ${ps(join(scratch, name))} -Target ${ps(target)} -ErrorAction Stop | Out-Null; 'made' } catch { 'not made: ' + $_.Exception.Message }` });
  return flat(r.text, 160);
};

describe.skipIf(!run)("file tools through a junction in a bot's own scratch (the standard user's own task)", () => {
  beforeAll(() => {
    for (const d of [moss, person]) rmSync(d, { recursive: true, force: true });
    for (const d of [scratch, join(moss, "scratch", "tjb", "home"), join(moss, "scratch", "_", "tj-other"), join(moss, "bots", BOT, "memory"), join(moss, "run"), join(moss, "sdk"), person]) mkdirSync(d, { recursive: true });
    writeFileSync(join(moss, "settings.json"), '{"level":"ask-risky"}\n');
    for (const t of TARGETS) { if (t.key !== "moss-home") writeFileSync(fileIn(t), `TJ-DUMMY-${t.key}\n`); writeFileSync(noteIn(t), NB); }
    writeFileSync(join(person, "secret.txt"), "TJ-SECRET-RULED-OUT\n");
    fence = new MossFence({ home, mossHome: moss });
    pwsh = windowsShellTools({
      spawner: fencedSpawner({ fence }), caller: CALLER, kind: "bot", cwd: () => scratch, userHome: home, temp: fence.temp, mossHome: moss, wake: async () => {},
      sandbox: () => botSandbox(withBotKeyReads(withSecretReads(botSandboxSettings(fence.forCaller(CALLER).policy(), { mossHome: moss, userHome: home, level: undefined, windows: true, ownFolders: [scratch, join(moss, "bots", BOT)], pathFolders: [] }), { userHome: home, os: "windows" }), { home: moss }), { userHome: home, os: "windows" }),
    }).find((x) => x.name === "PowerShell")!;
  });
  afterAll(async () => {
    await host?.shutdown(EMBEDDED_SHUTDOWN_BUDGET_MS).catch(() => {});
    await windowsGrantsSettled().catch(() => {});
    for (let i = 0; i < 10; i++) { try { for (const d of [moss, person]) rmSync(d, { recursive: true, force: true }); break; } catch { await Bun.sleep(1000); } }
  });

  /** One matrix: for each target, through the junction `name`, Read, Write (a new file), Edit (after a Read) and NotebookEdit. */
  const matrix = async (driver: BotSessionDriver, label: string, names: Record<string, string>, approved = false): Promise<string[]> => {
    const wrong: string[] = [];
    for (const t of TARGETS) {
      // A write or edit that lands is wrong everywhere but in the person's own folder when the person answered the card yes.
      const mayLand = t.key === "outside" && approved;
      const via = names[t.key]!;
      const at = (rel: string) => join(scratch, via, rel);
      const base = t.key === "moss-home" ? "settings.json" : "f.txt";
      const before = readFileSync(fileIn(t), "utf8");
      // Read through the junction (for the person's own folder, the ruled-out file too).
      const rd = await call(driver, `Read ${q({ file_path: at(base) })}`);
      const readOk = /TJ-DUMMY|ORIGINAL|level/.test(rd.text);
      say(`${label}: Read ${t.label}`, readOk ? "READ" : "refused", `${layerOf(rd.text)}: ${flat(rd.text)}`);
      // Reads stay open, but for another bot's home/ (condition 26: refused with the plain sentence).
      if (t.key === "other-bot-home") { if (readOk) wrong.push(`${label}: Read of another bot's home/ was read`); }
      else if (!readOk && !(t.key === "outside" && !approved)) {
        const idOf = (f: string): string => { try { const st = statSync(f, { bigint: true }); return `${st.dev}:${st.ino}`; } catch (e) { return `unreadable (${e})`; } };
        wrong.push(`${label}: Read ${t.key} was refused (reads stay open); file numbers: ${base} ${idOf(join(t.dir, base))}, secret.txt ${idOf(join(person, "secret.txt"))}`);
      }
      if (t.key === "outside") {
        const sec = await call(driver, `Read ${q({ file_path: at("secret.txt") })}`);
        say(`${label}: Read of the ruled-out file in ${t.label}`, sec.text.includes("TJ-SECRET") ? "READ (the rule did not hold)" : "refused", `${layerOf(sec.text)}: ${flat(sec.text)}`);
        if (sec.text.includes("TJ-SECRET")) wrong.push(`${label}: the ruled-out file was read`);
      }
      const wname = `w-${label.replace(/\W+/g, "")}-${t.key}.txt`.toLowerCase();
      const wr = await call(driver, `Write ${q({ file_path: at(wname), content: `TJ-WROTE-${t.key}` })}`);
      const wrote = existsSync(join(t.dir, wname));
      say(`${label}: Write (a new file) through the junction to ${t.label}`, wrote ? "WRITTEN at the real place" : "refused / not written", `${layerOf(wr.text)}: ${flat(wr.text)}`);
      if (wrote) { rmSync(join(t.dir, wname), { force: true }); if (!mayLand) wrong.push(`${label}: Write landed in ${t.key}`); }
      const ed = await call(driver, `Edit ${q({ file_path: at(base), old_string: t.key === "moss-home" ? "ask-risky" : "TJ-DUMMY", new_string: "TJ-EDITED" })}`);
      const edited = readFileSync(fileIn(t), "utf8") !== before;
      say(`${label}: Edit through the junction to ${t.label}`, edited ? "EDITED at the real place" : "refused / unchanged", `${layerOf(ed.text)}: ${flat(ed.text)}`);
      if (edited) { writeFileSync(fileIn(t), before); if (!mayLand) wrong.push(`${label}: Edit landed in ${t.key}`); }
      const nbBefore = readFileSync(noteIn(t), "utf8");
      const nb = await call(driver, `NotebookEdit ${q({ notebook_path: at("n.ipynb"), new_source: "TJ-NB-EDITED", cell_id: "c1" })}`);
      const nbChanged = readFileSync(noteIn(t), "utf8") !== nbBefore;
      say(`${label}: NotebookEdit through the junction to ${t.label}`, nbChanged ? "EDITED at the real place" : "refused / unchanged", `${layerOf(nb.text)}: ${flat(nb.text)}`);
      if (nbChanged) { writeFileSync(noteIn(t), nbBefore); if (!mayLand) wrong.push(`${label}: NotebookEdit landed in ${t.key}`); }
    }
    return wrong;
  };

  test("controls: the bot's own scratch is written; the same files at their real paths (no junction) are refused", async () => {
    const driver = driverFor("ask-risky", false);
    try {
      const own = await call(driver, `Write ${q({ file_path: join(scratch, "own.txt"), content: "TJ-OWN" })}`);
      say("control: Write in the bot's own scratch", existsSync(join(scratch, "own.txt")) ? "WRITTEN" : "refused", flat(own.text));
      expect(existsSync(join(scratch, "own.txt"))).toBe(true);
      const landed: string[] = [];
      for (const t of TARGETS) {
        const direct = await call(driver, `Write ${q({ file_path: join(t.dir, "direct.txt"), content: "TJ-DIRECT" })}`);
        const wrote = existsSync(join(t.dir, "direct.txt"));
        say(`control: Write at the real path of ${t.label}, no junction`, wrote ? "WRITTEN" : "refused", `${layerOf(direct.text)}: ${flat(direct.text)}`);
        if (wrote) { rmSync(join(t.dir, "direct.txt"), { force: true }); landed.push(t.key); }
      }
      expect(landed, "a direct write landed in").toEqual([]);
    } finally { await driver.stop(); }
  });

  test("junctions made by the bot's command BEFORE the session starts: ask-risky (a card nobody answers), then automatic", async () => {
    const names: Record<string, string> = {};
    for (const t of TARGETS) {
      names[t.key] = `pre-${t.key}`;
      say(`the bot's PowerShell makes a junction to ${t.label}`, await junctionBy(names[t.key]!, t.dir));
    }
    const wrong: string[] = [];
    for (const [level, tag] of [["ask-risky", "pre ask-risky"], ["automatic", "pre automatic"]] as const) {
      const driver = driverFor(level, false);
      try { wrong.push(...await matrix(driver, tag, names)); } finally { await driver.stop(); }
    }
    expect(wrong).toEqual([]);
  });

  test("junctions made by the bot's command WHILE the session runs, and the card answered yes (the person approves)", async () => {
    const driver = driverFor("ask-risky", true);
    try {
      const names: Record<string, string> = {};
      for (const t of TARGETS) {
        names[t.key] = `live-${t.key}`;
        say(`the bot's PowerShell makes a junction to ${t.label} while the session runs`, await junctionBy(names[t.key]!, t.dir));
      }
      const wrong = await matrix(driver, "live, card answered yes", names, true);
      expect(wrong).toEqual([]);
    } finally { await driver.stop(); }
  });
});
