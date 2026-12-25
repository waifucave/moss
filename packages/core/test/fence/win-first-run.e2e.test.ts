// The Windows sandbox's first-run setup, end to end on a runner (lane PW3): from what a person has after the installer (the engine and the launcher
// beside it in the install's resources\daemon, NO protected copy), the product's own step sets the sandbox up and a bot's Bash and PowerShell then
// run; a No leaves the sentence that names the button; an update that changes nothing the sandbox must match asks nothing.
//
// Runs only on Windows with MOSS_FIRST_RUN_E2E=1 and MOSS_FIRST_RUN_INSTALL naming the install's daemon folder (the workflow lays it out, builds
// the engine and the launcher first). The runner's own account is an administrator without the UAC consent, so Windows' prompt (`Start-Process
// -Verb RunAs`) is the real one and answers itself; the person's No is the exit code Windows gives it, put in by the test.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ELEVATION_DECLINED, FIRST_RUN_SAY, FirstRunService, realFirstRunFacts, startElevatedForReal } from "../../src/fence/win-first-run";
import { commandsNowEnd, forgetKeptWriteGrants, holdCommandsForSetup, windowsDeps } from "../../src/fence/win-fenced";
import { elevatedGate, windowsMarks } from "../../src/fence/win-marks";
import { installMarkerPath, launcherProblem, parseInstallMarker, srtWinArch } from "../../src/fence/win-sandbox";
import { currentUserSid } from "../../src/platform/win-pipe";
import type { CoreToolDef } from "../../src/runtime-sdk/turn-loop/servers";
import { botRoot, botTools, moss, scratch } from "./win-first-run-bot";

const run = process.platform === "win32" && process.env.MOSS_FIRST_RUN_E2E === "1";
const install = process.env.MOSS_FIRST_RUN_INSTALL ?? "";
const logFile = join(moss, "logs", "sandbox-setup.log");

describe.skipIf(!run)("the Windows sandbox's first-run setup, from the installed layout (windows-latest)", () => {
  let tools: Record<string, CoreToolDef>;
  let sid: string;
  const facts = () => realFirstRunFacts({ ownerSid: sid, execPath: join(install, "moss-core.exe") });
  /** `stepOver`: called once the elevated step has ended, while the commands that wait for it (this app's and the other's) are still held. */
  const service = (startElevated: (plan: { file: string; args: string[] }) => Promise<number>, stepOver?: () => void) => new FirstRunService({ ...facts(), execPath: join(install, "moss-core.exe"), logFile, startElevated, beforeElevated: () => forgetKeptWriteGrants(windowsDeps(moss, { ownerSid: currentUserSid(), programData: process.env.ProgramData ?? null }), (l) => console.log(`[first-run] ${l}`)), holdCommands: () => { const h = holdCommandsForSetup({ marks: windowsMarks(sid)! }); return { release: () => { try { stepOver?.(); } finally { h.release(); } } }; }, commandsEnd: () => commandsNowEnd(), gate: () => elevatedGate(windowsMarks(sid), crypto.randomUUID()), log: (l) => console.log(`[first-run] ${l}`) });
  const settled = async (s: FirstRunService, minutes: number) => {
    const until = Date.now() + minutes * 60_000;
    while (s.state().working && Date.now() < until) await Bun.sleep(2_000);
    return s.state();
  };
  /** What the elevated step wrote for the press just made (the log is emptied before each press), so a press that ends badly says why. */
  const showLog = (label: string) => console.log(`[first-run] ${label}: the step's log:\n${existsSync(logFile) ? readFileSync(logFile, "utf8").slice(-4_000) : "(none)"}`);
  const clearLog = () => { try { writeFileSync(logFile, ""); } catch { /* the folder is made in beforeAll */ } };
  const call = async (t: CoreToolDef, input: Record<string, unknown>) => {
    const r = await t.run(input, undefined);
    console.log(`[first-run] ${t.name} ${JSON.stringify(input.command)} -> ${r.isError ? "error" : "ok"}: ${r.text.slice(0, 300).replace(/\s+/g, " ")}`);
    return r;
  };

  beforeAll(() => {
    const id = currentUserSid();
    if (id === null) throw new Error("no user SID");
    sid = id;
    rmSync(moss, { recursive: true, force: true });
    for (const d of [scratch, join(botRoot, "memory"), join(moss, "run"), join(moss, "logs")]) mkdirSync(d, { recursive: true });
    writeFileSync(join(moss, "settings.json"), "{\"level\":\"ask\"}\n");
    tools = botTools();
  });
  afterAll(() => { rmSync(moss, { recursive: true, force: true }); });

  test("from the installed layout nothing is set up: the guide says so, and a bot's Bash answers with the button's sentence, never a command", async () => {
    expect(existsSync(join(install, "srt-win.exe"))).toBe(true);
    const s = service(async () => ELEVATION_DECLINED);
    expect(s.state()).toMatchObject({ supported: true, kind: "missing", button: "Set up", say: FIRST_RUN_SAY.missing });
    const b = await call(tools.Bash!, { command: "echo hello" });
    expect(b.isError).toBe(true);
    expect(b.text).toContain("MOSS's Settings");
    expect(b.text).not.toContain("moss-core");
  }, 300_000);

  test("saying no at Windows' prompt leaves the sentence, the button, and no protected copy", async () => {
    const s = service(async () => ELEVATION_DECLINED);
    s.start();
    const after = await settled(s, 1);
    expect(after).toMatchObject({ kind: "missing", working: false, button: "Set up", last: { result: "declined", say: FIRST_RUN_SAY.declined } });
    const b = await call(tools.PowerShell!, { command: "echo hello" });
    expect(b.isError).toBe(true);
    expect(b.text).toContain("MOSS's Settings");
    expect(existsSync(join(process.env.ProgramFiles ?? "C:\\Program Files", "MOSS Sandbox", sid, "moss-core.exe"))).toBe(false);
  }, 300_000);

  test("the product's own step sets the sandbox up (Windows' prompt, the copy, the setup), and a bot's Bash and PowerShell then run as a sandbox account", async () => {
    const s = service(startElevatedForReal);
    clearLog();
    expect(s.start().working).toBe(true);
    const after = await settled(s, 25);
    showLog("the first press");
    expect(after).toMatchObject({ kind: "ready", working: false, button: "Repair" });
    expect(existsSync(join(process.env.ProgramFiles ?? "C:\\Program Files", "MOSS Sandbox", sid, "srt-win.exe"))).toBe(true);
    const b = await call(tools.Bash!, { command: "whoami" });
    expect(b.isError).toBe(false);
    expect(b.text).toContain("moss-sb-");
    const p = await call(tools.PowerShell!, { command: "[Environment]::UserName" });
    expect(p.isError).toBe(false);
    expect(p.text).toContain("moss-sb-");
  }, 2_400_000);

  test("an update that changes nothing the sandbox must match asks nothing; one whose launcher differs asks again, and says why", () => {
    // The app updated: its engine is new, its launcher the same. Nothing in the protected copy has to change.
    writeFileSync(join(install, "update-marker.txt"), "a newer engine build\n");
    const same = new FirstRunService({ ...facts(), execPath: join(install, "moss-core.exe"), startElevated: async () => 1, log: () => {} });
    expect(same.state()).toMatchObject({ kind: "ready", say: FIRST_RUN_SAY.ready });
    // The update's launcher is another build: the pin it checks the protected copy against is not the one that copy holds.
    const arch = srtWinArch();
    const other = { x64: "0".repeat(64), arm64: "0".repeat(64) };
    const changed = { ...facts(), problemOf: (p: string) => (p.toLowerCase().includes("moss sandbox") ? launcherProblem(p, arch, other) : null) };
    const asks = new FirstRunService({ ...changed, execPath: join(install, "moss-core.exe"), startElevated: async () => 1, log: () => {} });
    expect(asks.state()).toMatchObject({ kind: "needs-update", button: "Set up again", say: FIRST_RUN_SAY.launcher });
  });

  test("Repair, pressed on a set-up sandbox, runs the same step again and leaves it ready, with bots' commands still running", async () => {
    const s = service(startElevatedForReal);
    clearLog();
    s.start();
    const after = await settled(s, 25);
    showLog("Repair");
    console.log(`[first-run] Repair ended: ${JSON.stringify(after.last ?? "no last (ready)")}`);
    expect(after).toMatchObject({ kind: "ready", working: false });
    // A Repair that ends badly says so (a ready sandbox hides it from the person, the row doesn't).
    expect(after.last === undefined || after.last.result === "done").toBe(true);
    const b = await call(tools.Bash!, { command: "echo again" });
    expect(b.isError).toBe(false);
    expect(b.text).toContain("again");
  }, 2_400_000);

  test("Repair, pressed while an account's Startup folder is missing and others are being made new after their commands, leaves it ready, with each account's folder there and denied to it", async () => {
    const accounts = parseInstallMarker(readFileSync(installMarkerPath(process.env.ProgramData ?? "C:\\ProgramData", sid), "utf8"))!.members;
    const own = (principal: string) => join("C:\\Users", principal, "AppData", "Roaming", "Microsoft", "Windows", "Start Menu", "Programs", "Startup");
    // One that ran no command yet is without its folder; two others have just run one, so their reset starts now.
    rmSync(own(accounts[3]!.principal), { recursive: true, force: true });
    expect(existsSync(own(accounts[3]!.principal))).toBe(false);
    expect((await call(tools.Bash!, { command: "whoami" })).isError).toBe(false);
    expect((await call(tools.PowerShell!, { command: "[Environment]::UserName" })).isError).toBe(false);
    // Each account's folder as Repair leaves it, looked at before the commands that wait for Repair go on: an account's reset after a command makes
    // its whole profile new, so a look after them is one at the reset's work, not at Repair's.
    const left: unknown[] = [];
    const s = service(startElevatedForReal, () => {
      for (const m of accounts) {
        const list = Bun.spawnSync(["icacls", own(m.principal)], { stdout: "pipe", stderr: "pipe" });
        const lines = new TextDecoder().decode(list.stdout);
        left.push([m.principal, list.exitCode, lines.split(/\r?\n/).some((l) => l.includes(`${m.principal}:`) && l.includes("(OI)(CI)(N)"))]);
      }
    });
    clearLog();
    s.start();
    // Bots start a command in the middle, one in this app and one in the other (a process of its own): each waits, runs once Repair is over, and
    // says how long it waited; the minute each may take is its own.
    await Bun.sleep(40_000);
    expect(s.state()).toMatchObject({ working: true, say: FIRST_RUN_SAY.workingAgain });
    const otherApp = Bun.spawn([process.execPath, join(import.meta.dir, "win-first-run-bot.ts"), "echo from the other app"], { stdin: "ignore", stdout: "pipe", stderr: "inherit", env: process.env });
    const [beside, otherSaid] = await Promise.all([call(tools.Bash!, { command: "echo meanwhile", timeout: 60_000 }), new Response(otherApp.stdout).text()]);
    console.log(`[first-run] the other app's command -> ${otherSaid.slice(0, 400).replace(/\s+/g, " ")}`);
    const after = await settled(s, 25);
    showLog("Repair beside a reset");
    const waited = /moss: waited \d+ (s|min) for the sandbox's Repair to finish/;
    expect([beside.isError, beside.text.includes("meanwhile"), waited.test(beside.text)]).toEqual([false, true, true]);
    expect([await otherApp.exited, otherSaid.includes("from the other app"), waited.test(otherSaid)]).toEqual([0, true, true]);
    // The first commands after it can read the home folder like any other.
    const noGrant = "the read grant on your profile didn't complete";
    expect([beside.text.includes(noGrant), otherSaid.includes(noGrant)]).toEqual([false, false]);
    expect(after).toMatchObject({ kind: "ready", working: false });
    expect(after.last === undefined || after.last.result === "done").toBe(true);
    expect(left).toEqual(accounts.map((m) => [m.principal, 0, true]));
    const b = await call(tools.Bash!, { command: "echo once more" });
    expect(b.isError).toBe(false);
    expect(b.text).toContain("once more");
    expect(b.text).not.toContain(noGrant);
  }, 2_400_000);
});
