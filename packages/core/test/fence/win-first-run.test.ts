// The Windows sandbox's first-run setup: where the person stands (`firstRunKind`), the sentence and button the apps draw, the one prompt's
// command, the elevated step's copying (`runFirstRun`), and the service behind `sandbox.state` / `sandbox.setup`. Plain rows, on any system.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ELEVATION_DECLINED, FIRST_RUN_SAY, FirstRunService, copyIfDifferent, elevatedStartArgs, firstRunKind, firstRunKindLater, firstRunPlan, runFirstRun,
  type FirstRunFactsDeps, type FirstRunServiceDeps,
} from "../../src/fence/win-first-run";
import { formatInstallMarker, installMarkerPath, setupBashRefusal } from "../../src/fence/win-sandbox";

const SID = "S-1-5-21-1000-2000-3000-1001";
const PF = join("pf");
const PD = join("pd");
const marker = (ports: boolean) => formatInstallMarker({ version: 2, ownerSid: SID, members: [{ principal: "moss-sb-aaaaaa-0", principalSid: "S-1-5-21-9", sublayer: "x" }], ...(ports ? { ports: true as const } : {}) });

/** A machine as a map of what exists: the install's launcher, the protected copy, the marker. */
function machine(o: { installLauncher?: boolean; copy?: boolean; markerText?: string | null; copyLauncherOk?: boolean; platform?: NodeJS.Platform }): FirstRunFactsDeps {
  const files = new Map<string, string>();
  const installDir = join("app", "resources", "daemon");
  if (o.installLauncher !== false) files.set(join(installDir, "srt-win.exe"), "pinned");
  if (o.copy === true) { files.set(join(PF, "MOSS Sandbox", SID, "srt-win.exe"), o.copyLauncherOk === false ? "old" : "pinned"); files.set(join(PF, "MOSS Sandbox", SID, "moss-core.exe"), "core"); }
  if (o.markerText !== undefined && o.markerText !== null) files.set(installMarkerPath(PD, SID), o.markerText);
  return {
    platform: o.platform ?? "win32", ownerSid: SID, programFiles: PF, programData: PD, installDir,
    problemOf: (p) => (files.get(p) === "pinned" ? null : "not the pinned launcher"),
    exists: (p) => files.has(p),
    readText: (p) => files.get(p) ?? null,
  };
}

describe("where the person stands", () => {
  test("status reads both launcher pins and the marker off the loop, with the same verdict as setup", async () => {
    for (const facts of [machine({}), machine({ installLauncher: false }), machine({ copy: true, markerText: marker(true) }),
      machine({ copy: true, markerText: marker(false) }), machine({ copy: true, copyLauncherOk: false, markerText: marker(true) })]) {
      const sync = (): never => { throw new Error("synchronous status read"); };
      const actual = await firstRunKindLater({ ...facts, problemOf: sync, readText: sync, exists: sync, later: {
        problemOf: async p => facts.problemOf(p), exists: async p => facts.exists(p), readText: async p => facts.readText(p),
      } });
      expect(actual).toEqual(firstRunKind(facts));
    }
  });
  test("nothing set up: missing", () => expect(firstRunKind(machine({}))).toEqual({ kind: "missing" }));
  test("set up, with the pinned launcher and the ports: ready, nothing to ask", () => expect(firstRunKind(machine({ copy: true, markerText: marker(true) }))).toEqual({ kind: "ready" }));
  test("an app update that changes only the engine asks nothing (the copy's launcher is still the pinned one)", () => {
    const m = machine({ copy: true, markerText: marker(true) });
    expect(firstRunKind(m).kind).toBe("ready");
    // The engine file in the protected copy is older than the app's: still ready.
    expect(firstRunKind({ ...m, readText: (p) => (p.endsWith("moss-core.exe") ? "older bytes" : m.readText(p)) }).kind).toBe("ready");
  });
  test("an update whose launcher is not the one in the protected copy asks again, for the launcher", () => {
    expect(firstRunKind(machine({ copy: true, copyLauncherOk: false, markerText: marker(true) }))).toEqual({ kind: "needs-update", why: "launcher" });
  });
  test("a setup from before local ports asks again, for the ports", () => {
    expect(firstRunKind(machine({ copy: true, markerText: marker(false) }))).toEqual({ kind: "needs-update", why: "ports" });
  });
  test("a marker whose copy is gone asks again", () => expect(firstRunKind(machine({ markerText: marker(true) })).kind).toBe("needs-update"));
  test("a copy with no marker is a setup that never finished: missing", () => expect(firstRunKind(machine({ copy: true })).kind).toBe("missing"));
  test("an install with no launcher of its own can't set anything up", () => expect(firstRunKind(machine({ installLauncher: false })).kind).toBe("unavailable"));
  test("another system shows nothing", () => expect(firstRunKind(machine({ platform: "darwin" })).kind).toBe("unsupported"));
});

describe("what is said", () => {
  test("the sentence a bot's command gets names the button, not a command", () => {
    const said = setupBashRefusal(null);
    expect(said).toContain("MOSS's Settings");
    expect(said).not.toContain("moss-core");
    expect(said).not.toContain("administrator");
  });
  test("the guide and the settings say the same plain things", () => {
    for (const t of Object.values(FIRST_RUN_SAY)) { expect(t).not.toContain("moss-core"); expect(t).not.toMatch(/\bSID\b|\bUAC\b/); }
  });
  test("the prompt's command asks Windows for elevation, hidden, waited for, and answers a No as its own code", () => {
    const argv = elevatedStartArgs(firstRunPlan({ execPath: "C:\\Users\\a b\\AppData\\Local\\Programs\\MOSS\\resources\\daemon\\moss-core.exe", ownerSid: SID, logFile: "C:\\Users\\a b\\.moss\\logs\\s.log", force: true }));
    expect(argv.slice(0, 5)).toEqual(["powershell", "-NoProfile", "-NoLogo", "-NonInteractive", "-EncodedCommand"]);
    const script = Buffer.from(argv[5]!, "base64").toString("utf16le");
    expect(script).toContain("-Verb RunAs");
    expect(script).toContain("-Wait -PassThru");
    expect(script).toContain(`exit ${ELEVATION_DECLINED}`);
    expect(script).toContain("'C:\\Users\\a b\\AppData\\Local\\Programs\\MOSS\\resources\\daemon\\moss-core.exe'");
    expect(script).toContain(`sandbox first-run --owner ${SID} --log "C:\\Users\\a b\\.moss\\logs\\s.log" --force`);
  });
});

describe("letting go of the kept write grants before setting up again", () => {
  test("srt-win's `acl forget --all` and `profile forget` run once and answers done; a refusal answers refused and says so", async () => {
    const { forgetKeptWriteGrants } = await import("../../src/fence/win-fenced");
    const calls: string[][] = [];
    const said: string[] = [];
    const exec = (code: number) => async (argv: readonly string[]) => { calls.push([...argv]); return { code, stdout: "", stderr: "" }; };
    expect(await forgetKeptWriteGrants({ launcher: "L.exe", exec: exec(0) } as never, (l) => said.push(l))).toBe("done");
    const me = String(process.pid);
    expect(calls).toEqual([["L.exe", "acl", "forget", "--all", "--unless-held-by-others", me], ["L.exe", "profile", "forget", "--unless-held-by-others", me]]);
    expect(await forgetKeptWriteGrants({ launcher: "L.exe", exec: exec(1) } as never, (l) => said.push(l))).toBe("refused");
    expect(said.join("\n")).toContain("couldn't be let go");
  });
  test("a forget that answers 22 (a holder of the grant is still ending) twice and then 0 is waited for, said once, and ends done; one that answers 22 until the wait ends is \"running\"", async () => {
    const { forgetKeptWriteGrants } = await import("../../src/fence/win-fenced");
    const said: string[] = [];
    let aclAnswers = [22, 22, 0];
    const calls: string[] = [];
    const exec = async (argv: readonly string[]) => { calls.push(`${argv[1]} ${argv[2]}`); return { code: argv[1] === "acl" ? (aclAnswers.shift() ?? 0) : 0, stdout: "", stderr: "" }; };
    expect(await forgetKeptWriteGrants({ launcher: "L.exe", exec } as never, (l) => said.push(l), { pollMs: 1, sleep: async () => undefined })).toBe("done");
    expect(calls).toEqual(["acl forget", "acl forget", "acl forget", "profile forget"]);
    expect(said.filter((l) => l.includes("to let go of its stamps")).length).toBe(1);
    // The profile grant's holder is the one that lasts.
    let profileAnswers = [22, 0];
    const exec2 = async (argv: readonly string[]) => ({ code: argv[1] === "profile" ? (profileAnswers.shift() ?? 0) : 0, stdout: "", stderr: "" });
    expect(await forgetKeptWriteGrants({ launcher: "L.exe", exec: exec2 } as never, undefined, { pollMs: 1, sleep: async () => undefined })).toBe("done");
    // Held past the whole wait: the person is told, nothing elevated runs.
    const held = async () => ({ code: 22, stdout: "", stderr: "" });
    expect(await forgetKeptWriteGrants({ launcher: "L.exe", exec: held } as never, undefined, { budgetMs: 20, pollMs: 1 })).toBe("running");
    aclAnswers = [];
  });
  test("a forget that fails for another reason is \"refused\"", async () => {
    const { forgetKeptWriteGrants } = await import("../../src/fence/win-fenced");
    const refused = async () => ({ code: 1, stdout: "", stderr: "" });
    expect(await forgetKeptWriteGrants({ launcher: "L.exe", exec: refused } as never)).toBe("refused");
  });
});

describe("the service behind the button", () => {
  function service(code: number | "throws", o: Partial<Parameters<typeof machine>[0]> = {}, after?: () => void, before?: () => Promise<"done" | "running" | "refused">) {
    const log: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const plans: string[][] = [];
    let facts = machine(o);
    const deps: FirstRunServiceDeps = {
      get platform() { return facts.platform; }, get ownerSid() { return facts.ownerSid; }, get programFiles() { return facts.programFiles; }, get programData() { return facts.programData; },
      get installDir() { return facts.installDir; }, problemOf: (p) => facts.problemOf(p), exists: (p) => facts.exists(p), readText: (p) => facts.readText(p),
      execPath: "moss-core.exe", log: (l) => log.push(l),
      ...(before !== undefined ? { beforeElevated: before } : {}),
      startElevated: async (plan) => { plans.push(plan.args); await gate; after?.(); if (code === "throws") throw new Error("x"); return code; },
    };
    return { svc: new FirstRunService(deps), deps, release, plans, log, setFacts: (n: FirstRunFactsDeps) => { facts = n; } };
  }

  test("Saying no leaves the sentence and the button, and everything else is untouched", async () => {
    const s = service(ELEVATION_DECLINED);
    expect(s.svc.state()).toMatchObject({ supported: true, kind: "missing", button: "Set up", working: false });
    const started = s.svc.start();
    expect(started.working).toBe(true);
    expect(started.button).toBeUndefined();
    s.release();
    await Bun.sleep(5);
    const after = s.svc.state();
    expect(after).toMatchObject({ kind: "missing", working: false, button: "Set up", last: { result: "declined", say: FIRST_RUN_SAY.declined } });
    expect(s.plans[0]).toEqual(["sandbox", "first-run", "--owner", SID]);
  });
  test("a run that ends with the sandbox in place reads ready", async () => {
    const s = service(0);
    s.svc.start();
    s.setFacts(machine({ copy: true, markerText: marker(true) }));
    s.release();
    await Bun.sleep(5);
    expect(s.svc.state()).toMatchObject({ kind: "ready", working: false, button: "Repair" });
    expect(s.svc.state().last).toBeUndefined();
  });
  test("a run that ends with something else says it didn't finish, and the button stays", async () => {
    const s = service(1);
    s.svc.start(); s.release(); await Bun.sleep(5);
    expect(s.svc.state()).toMatchObject({ kind: "missing", button: "Set up", last: { result: "failed" } });
  });
  test("a Repair that ends badly on a sandbox that is still ready says bots can still run commands, not that they can't", async () => {
    const s = service(1, { copy: true, markerText: marker(true) });
    expect(s.svc.state()).toMatchObject({ kind: "ready" });
    s.svc.start(); s.release(); await Bun.sleep(5);
    const after = s.svc.state();
    expect(after).toMatchObject({ kind: "ready", button: "Repair", last: { result: "failed", say: FIRST_RUN_SAY.repairFailed } });
    expect(FIRST_RUN_SAY.repairFailed).not.toContain("can't run");
  });
  test("a start that throws is a failure, not a hang", async () => {
    const s = service("throws");
    s.svc.start(); s.release(); await Bun.sleep(5);
    expect(s.svc.state()).toMatchObject({ working: false, last: { result: "failed" } });
  });
  test("a second press while it runs starts nothing; an update asks again with --force", async () => {
    const s = service(0, { copy: true, copyLauncherOk: false, markerText: marker(true) });
    expect(s.svc.state()).toMatchObject({ kind: "needs-update", button: "Set up again", say: FIRST_RUN_SAY.launcher });
    s.svc.start(); s.svc.start();
    s.release(); await Bun.sleep(5);
    expect(s.plans).toHaveLength(1);
    expect(s.plans[0]).toContain("--force");
  });
  test("setting up AGAIN lets go of the engine's kept write grants first (srt-win's install refuses while any are kept); the first setup has none to let go of", async () => {
    const events: string[] = [];
    const again = service(0, { copy: true, copyLauncherOk: false, markerText: marker(true) }, () => events.push("elevated done"), async () => { events.push("grants let go"); return "done" as const; });
    again.svc.start(); again.release(); await Bun.sleep(5);
    expect(events).toEqual(["grants let go", "elevated done"]);
    const first: string[] = [];
    const fresh = service(0, {}, () => first.push("elevated done"), async () => { first.push("grants let go"); return "done" as const; });
    fresh.svc.start(); fresh.release(); await Bun.sleep(5);
    expect(first).toEqual(["elevated done"]);
    // A let-go that fails never lets the press go on to the elevated step: it would end "didn't finish".
    const bad = service(0, { copy: true, copyLauncherOk: false, markerText: marker(true) }, undefined, async () => { throw new Error("x"); });
    bad.svc.start(); bad.release(); await Bun.sleep(5);
    expect(bad.plans).toHaveLength(0);
    expect(bad.svc.state().last?.say).toBe(FIRST_RUN_SAY.failed);
  });
  test("Repair while a bot's command of this engine is running starts nothing and says so in one sentence, the button staying", async () => {
    const s = service(0, { copy: true, markerText: marker(true) }, undefined, async () => "running");
    s.svc.start(); s.release(); await Bun.sleep(5);
    expect(s.plans).toHaveLength(0);
    expect(s.svc.state()).toMatchObject({ kind: "ready", working: false, button: "Repair", last: { result: "failed", say: FIRST_RUN_SAY.busy } });
    expect(FIRST_RUN_SAY.busy).toBe("A bot's command is running. Try again when it has finished.");
  });
  test("neither \"refused\" nor \"running\" from the let-go is followed by the elevated step, and each says its own sentence", async () => {
    for (const answer of ["refused", "running"] as const) {
      const s = service(0, { copy: true, markerText: marker(true) }, undefined, async () => answer);
      s.svc.start(); s.release(); await Bun.sleep(5);
      expect(s.plans, answer).toHaveLength(0);
      expect(s.svc.state().working).toBe(false);
      expect(s.svc.state().last?.say).toBe(answer === "running" ? FIRST_RUN_SAY.busy : FIRST_RUN_SAY.failed);
    }
  });
  test("without a gate, bots' commands are held from the press of a Repair to its end, however it ends; the first setup holds none", async () => {
    const ready = { copy: true, markerText: marker(true) };
    const run = async (code: number | "throws", o: Parameters<typeof service>[1], before?: () => Promise<"done" | "running" | "refused">) => {
      const s = service(code, o, undefined, before);
      const holds: string[] = [];
      s.deps.holdCommands = () => { holds.push("held"); return { release: () => { holds.push("let go"); } }; };
      const started = s.svc.start();
      const during = [...holds];
      s.release(); await Bun.sleep(5);
      return { during, holds, say: started.say };
    };
    const bothWays = { during: ["held"], holds: ["held", "let go"], say: FIRST_RUN_SAY.workingAgain };
    expect(await run(0, ready)).toEqual(bothWays);
    expect(await run(1, ready)).toEqual(bothWays);
    expect(await run(ELEVATION_DECLINED, ready)).toEqual(bothWays);
    expect(await run("throws", ready)).toEqual(bothWays);
    expect(await run(0, ready, async () => "running")).toEqual(bothWays);
    expect(await run(0, ready, async () => "refused")).toEqual(bothWays);
    expect(await run(0, ready, async () => { throw new Error("x"); })).toEqual(bothWays);
    expect(await run(0, {})).toEqual({ during: [], holds: [], say: FIRST_RUN_SAY.working });
  });
  test("while Windows' prompt stands unanswered no command is held; a yes holds them, the grants are let go, then the step hears go", async () => {
    const s = service(0, { copy: true, markerText: marker(true) }, undefined, async () => { events.push("grants let go"); return "done"; });
    const events: string[] = [];
    let here = false;
    s.deps.gate = () => ({ token: "abc", here: () => here, answer: (go) => { events.push(go ? "go" : "no"); }, end: () => { events.push("gate gone"); } });
    s.deps.holdCommands = () => { events.push("held"); return { release: () => { events.push("let go"); } }; };
    s.svc.start();
    await Bun.sleep(150);
    expect(events).toEqual([]);
    expect(s.svc.state()).toMatchObject({ working: true, say: FIRST_RUN_SAY.workingAgain });
    expect(s.plans[0]!.slice(-2)).toEqual(["--wait", "abc"]);
    here = true;
    await Bun.sleep(250);
    expect(events).toEqual(["held", "grants let go", "go"]);
    s.release(); await Bun.sleep(20);
    expect(events).toEqual(["held", "grants let go", "go", "let go", "gate gone"]);
    expect(s.svc.state()).toMatchObject({ kind: "ready", working: false });
  });
  test("a No at the prompt never held a command; a command that goes on running after the yes ends the step, and the person is told which", async () => {
    const ready = { copy: true, markerText: marker(true) };
    const no = service(ELEVATION_DECLINED, ready);
    const events: string[] = [];
    no.deps.gate = () => ({ token: "a", here: () => false, answer: () => { events.push("answered"); }, end: () => { events.push("gate gone"); } });
    no.deps.holdCommands = () => { events.push("held"); return { release: () => undefined }; };
    no.svc.start(); no.release(); await Bun.sleep(250);
    expect(events).toEqual(["gate gone"]);
    expect(no.svc.state().working).toBe(false);
    const busy = service(1, ready, undefined, async () => "running");
    const said: string[] = [];
    busy.deps.gate = () => ({ token: "b", here: () => true, answer: (go) => { said.push(go ? "go" : "no"); busy.release(); }, end: () => undefined });
    busy.deps.holdCommands = () => ({ release: () => { said.push("let go"); } });
    busy.svc.start(); await Bun.sleep(50);
    expect(said).toEqual(["no", "let go"]);
    expect(busy.svc.state()).toMatchObject({ working: false, last: { result: "failed", say: FIRST_RUN_SAY.busy } });
  });
  test("a bot's command that runs on at the press: Windows asks nothing, and the person is told in one sentence", async () => {
    const s = service(0, { copy: true, markerText: marker(true) });
    s.deps.commandsEnd = async () => false;
    s.svc.start(); await Bun.sleep(5);
    expect(s.plans).toHaveLength(0);
    expect(s.svc.state().last?.say).toBe(FIRST_RUN_SAY.busy);
  });
  test("another system: nothing to show, nothing to start", () => {
    const s = service(0, { platform: "linux" });
    expect(s.svc.state()).toMatchObject({ supported: false, kind: "unsupported" });
    s.svc.start();
    expect(s.plans).toHaveLength(0);
  });
});

describe("the elevated step", () => {
  const dir = mkdtempSync(join(tmpdir(), "moss-first-run-"));
  const mk = (name: string) => { const d = join(dir, name); mkdirSync(d, { recursive: true }); return d; };
  const fixture = (name: string, extra: Record<string, string> = {}) => {
    const install = mk(`${name}-install`); const pf = mk(`${name}-pf`);
    writeFileSync(join(install, "moss-core.exe"), "core-bytes");
    writeFileSync(join(install, "srt-win.exe"), "launcher-bytes");
    for (const [k, v] of Object.entries(extra)) writeFileSync(join(install, k), v);
    return { install, pf, self: join(install, "moss-core.exe"), dest: join(pf, "MOSS Sandbox", SID) };
  };
  const base = (f: ReturnType<typeof fixture>, over: Partial<Parameters<typeof runFirstRun>[1]> = {}) => {
    const said: string[] = []; const ran: Array<{ engine: string; flags: readonly string[] }> = [];
    return { said, ran, deps: { elevated: async () => true, selfPath: f.self, programFiles: f.pf, problemOf: (p: string) => (readFileSync(p, "utf8") === "launcher-bytes" ? null : "not the pinned launcher"), runSetup: async (engine: string, flags: readonly string[]) => { ran.push({ engine, flags }); return 0; }, say: (l: string) => said.push(l), ...over } };
  };

  test("copies the engine and the launcher to the person's folder and runs that copy's setup", async () => {
    const f = fixture("a"); const b = base(f);
    expect(await runFirstRun(["--owner", SID], b.deps)).toBe(0);
    expect(readdirSync(f.dest).sort()).toEqual(["moss-core.exe", "srt-win.exe"]);
    expect(readFileSync(join(f.dest, "srt-win.exe"), "utf8")).toBe("launcher-bytes");
    expect(b.ran).toEqual([{ engine: join(f.dest, "moss-core.exe"), flags: [] }]);
  });
  test("the mount's WinFsp installer goes too when it is beside the engine, and its absence is no failure", async () => {
    const f = fixture("b", { "winfsp-2.2.26323.msi": "msi", "notes.txt": "x" }); const b = base(f);
    expect(await runFirstRun(["--owner", SID, "--force"], b.deps)).toBe(0);
    expect(readdirSync(f.dest).sort()).toEqual(["moss-core.exe", "srt-win.exe", "winfsp-2.2.26323.msi"]);
    expect(b.ran[0]!.flags).toEqual(["--force"]);
  });
  test("an older winfsp msi beside the engine is not copied", async () => {
    const f = fixture("b2", { "winfsp-2.2.26323.msi": "msi", "winfsp-2.1.1.msi": "old" }); const b = base(f);
    expect(await runFirstRun(["--owner", SID, "--force"], b.deps)).toBe(0);
    expect(readdirSync(f.dest).sort()).toEqual(["moss-core.exe", "srt-win.exe", "winfsp-2.2.26323.msi"]);
  });
  test("the launcher's notes are looked for before the launcher is copied in; setup is told only when there were none", async () => {
    const f = fixture("notes"); const there: boolean[] = [];
    const look = (has: boolean) => async (): Promise<boolean> => { there.push(existsSync(join(f.dest, "srt-win.exe"))); return has; };
    const had = base(f, { hasLauncherNotes: look(true) });
    await runFirstRun(["--owner", SID], had.deps);
    expect(had.ran[0]!.flags).toEqual([]);
    rmSync(f.pf, { recursive: true, force: true });
    const none = base(f, { hasLauncherNotes: look(false) });
    await runFirstRun(["--owner", SID], none.deps);
    expect(none.ran[0]!.flags).toEqual(["--no-notes-yet"]);
    expect(there).toEqual([false, false]);
    // A launcher that is there already may have made them: nothing is said.
    const again = base(f, { hasLauncherNotes: look(false) });
    await runFirstRun(["--owner", SID], again.deps);
    expect(again.ran[0]!.flags).toEqual([]);
  });
  test("not elevated: exit 2, nothing written", async () => {
    const f = fixture("c"); const b = base(f, { elevated: async () => false });
    expect(await runFirstRun(["--owner", SID], b.deps)).toBe(2);
    expect(existsSync(f.dest)).toBe(false);
  });
  test("a step told to wait changes nothing until the app says go; without a go it ends", async () => {
    const f = fixture("wait"); const asked: string[] = [];
    const none = base(f, { waitForGo: async (owner, token) => { asked.push(`${owner} ${token}`); return false; } });
    expect(await runFirstRun(["--owner", SID, "--force", "--wait", "abc"], none.deps)).toBe(1);
    expect(asked).toEqual([`${SID} abc`]);
    expect(none.ran).toHaveLength(0);
    expect(existsSync(join(f.pf, "MOSS Sandbox"))).toBe(false);
    const go = base(f, { waitForGo: async () => true });
    expect(await runFirstRun(["--owner", SID, "--force", "--wait", "abc"], go.deps)).toBe(0);
    expect(go.ran).toHaveLength(1);
  });
  test("a launcher that isn't the pinned one: exit 3, nothing written", async () => {
    const f = fixture("d"); writeFileSync(join(f.install, "srt-win.exe"), "other"); const b = base(f);
    expect(await runFirstRun(["--owner", SID], b.deps)).toBe(3);
    expect(existsSync(f.dest)).toBe(false);
    expect(b.ran).toHaveLength(0);
  });
  test("no SID, or one that isn't a SID: refused", async () => {
    const f = fixture("e"); const b = base(f);
    expect(await runFirstRun([], b.deps)).toBe(1);
    expect(await runFirstRun(["--owner", "not-a-sid"], b.deps)).toBe(1);
  });
  test("setup's exit code is the answer, and the log gets the lines", async () => {
    const f = fixture("f"); const log = join(dir, "f.log"); const b = base(f, { runSetup: async () => 14 });
    expect(await runFirstRun(["--owner", SID, "--log", log], b.deps)).toBe(14);
    expect(readFileSync(log, "utf8")).toContain("setup exited 14");
  });
  test("a second run copies nothing that is the same, and replaces what an update changed", async () => {
    const f = fixture("g"); const b = base(f);
    await runFirstRun(["--owner", SID], b.deps);
    expect(b.said.join("\n")).toContain("moss-core.exe copied");
    b.said.length = 0;
    await runFirstRun(["--owner", SID], b.deps);
    expect(b.said.join("\n")).toContain("moss-core.exe is already there");
    writeFileSync(f.self, "newer-core-bytes");
    expect(copyIfDifferent(f.self, join(f.dest, "moss-core.exe"))).toBe("copied");
    expect(readFileSync(join(f.dest, "moss-core.exe"), "utf8")).toBe("newer-core-bytes");
    expect(readdirSync(f.dest).sort()).toEqual(["moss-core.exe", "srt-win.exe"]);
  });

  test("cleanup", () => { rmSync(dir, { recursive: true, force: true }); expect(existsSync(dir)).toBe(false); });
});
