import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { symlinkSync } from "node:fs";
import { OLD_INSTALL_HOME_DIR } from "../../packages/core/src/other-installs";
import { FULL_STEPS, UPGRADE_STEPS } from "./steps";
import { DISTRUST, OLD_HALF_PLAN, OLD_HALF_STATE_STEPS, UPGRADE_READS, oldHalfMissed, OLD_TEST_SERVICE_PREFIX, keepStateProblem, oldHalfRow, readState, settingsWithFake, socketPathProblem, statePaths, treeDigest, writeState, type KeptState } from "./state";

const dirs: string[] = [];
const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), "acc-state-"));
  dirs.push(d);
  return d;
};
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const good: KeptState = { v: 1, made: "abc123", target: "source", service: "com.waifucave.moss.core.test.acceptance-1234", key: "sk-ant-acceptance-dummy-00", session: "b_alpha", pluginId: "acceptance-echo", needsYou: false };
/** A state dir as a --keep-state run leaves it. */
function stateDir(s: unknown = good): string {
  const d = temp();
  const p = statePaths(d);
  mkdirSync(p.home, { recursive: true });
  mkdirSync(p.user, { recursive: true });
  mkdirSync(join(d, "kc"), { recursive: true });
  writeFileSync(p.keychain, "x");
  writeFileSync(join(d, "state.json"), JSON.stringify(s));
  return d;
}

describe("the kept state's layout", () => {
  test("the MOSS home is .moss in the user home, as on the owner's Mac; an older harness's sibling home is kept", () => {
    const fresh = temp();
    expect(statePaths(fresh).home).toBe(join(fresh, "user", ".moss"));
    const old = temp();
    mkdirSync(join(old, "home"));
    mkdirSync(join(old, "user"));
    expect(statePaths(old).home).toBe(join(old, "home"));
  });
});

describe("a state the old install's own run left (the one-time copy's upgrade)", () => {
  test("its home is the old install's folder in the user home; this build's home is a fresh .moss beside it", () => {
    const d = temp();
    mkdirSync(join(d, "user", OLD_INSTALL_HOME_DIR), { recursive: true });
    mkdirSync(join(d, "kc"), { recursive: true });
    writeFileSync(join(d, "kc", "acceptance.keychain-db"), "x");
    const p = statePaths(d);
    expect(p).toEqual({ home: join(d, "user", ".moss"), user: join(d, "user"), keychain: join(d, "kc", "acceptance.keychain-db"), oldHome: join(d, "user", OLD_INSTALL_HOME_DIR) });
    // Its service is the old install's test service; the fresh home needn't exist yet.
    const old = { ...good, service: `${OLD_TEST_SERVICE_PREFIX}acceptance-1234` };
    writeFileSync(join(d, "state.json"), JSON.stringify(old));
    expect(readState(d)).toEqual(old);
    // A same-folder state stays as it was.
    expect(statePaths(stateDir()).oldHome).toBeUndefined();
  });

  test("the old home's digest changes with any byte, mode or link, and not otherwise", () => {
    const d = temp();
    writeFileSync(join(d, "a.txt"), "one");
    mkdirSync(join(d, "sub"));
    symlinkSync("a.txt", join(d, "sub", "link"));
    const before = treeDigest(d);
    expect(treeDigest(d)).toEqual(before);
    expect(before.files).toBe(1);
    writeFileSync(join(d, "a.txt"), "two");
    expect(treeDigest(d).hash).not.toBe(before.hash);
  });
});

describe("the kept state", () => {
  test("round-trips, the file the run's own (0600)", () => {
    const d = stateDir();
    writeState(d, good);
    expect(readState(d)).toEqual(good);
    expect(statSync(join(d, "state.json")).mode & 0o777).toBe(0o600);
  });

  test("keeps the old build's Always rule, or why there is none, and refuses one of the wrong shape", () => {
    const d = stateDir();
    writeState(d, { ...good, always: { tool: "mcp__acceptance-echo-echo__Echo" } });
    expect(readState(d).always).toEqual({ tool: "mcp__acceptance-echo-echo__Echo" });
    writeState(d, { ...good, alwaysMissing: "the Echo call raised no card on the old build" });
    expect(readState(d).alwaysMissing).toContain("no card");
    expect(() => readState(stateDir({ ...good, always: "yes" } as never))).toThrow(/always/);
  });

  test("refuses a service that isn't a test one, a key that isn't the dummy, a missing keychain file", () => {
    expect(() => readState(stateDir({ ...good, service: "com.waifucave.moss.core" }))).toThrow(/test service/);
    expect(() => readState(stateDir({ ...good, key: "sk-ant-real" }))).toThrow(/dummy/);
    const d = stateDir();
    rmSync(statePaths(d).keychain);
    expect(() => readState(d)).toThrow(/lacks/);
    expect(() => readState(temp())).toThrow(/isn't there/);
  });

  test("--keep-state takes a new or empty dir only", () => {
    const d = temp();
    expect(keepStateProblem(join(d, "new"))).toBeUndefined();
    expect(keepStateProblem(d)).toBeUndefined();
    writeFileSync(join(d, "f"), "");
    expect(keepStateProblem(d)).toMatch(/isn't empty/);
  });

  test("a home whose socket path is too long is named", () => {
    expect(socketPathProblem("/tmp/h")).toBeUndefined();
    expect(socketPathProblem(`/tmp/${"x".repeat(120)}`)).toMatch(/Unix socket path/);
  });
});

describe("the settings an upgrade starts from", () => {
  test("a fresh home gets only the fake's endpoint", () => {
    expect(JSON.parse(settingsWithFake(undefined, "http://127.0.0.1:1"))).toEqual({ schemaVersion: 1, providers: { anthropic: { baseUrl: "http://127.0.0.1:1" } } });
  });
  test("an earlier build's settings are kept; only the endpoint moves", () => {
    const old = JSON.stringify({ schemaVersion: 1, theme: "dark", providers: { anthropic: { baseUrl: "http://127.0.0.1:1", extra: 1 }, openai: { x: 2 } } });
    expect(JSON.parse(settingsWithFake(old, "http://127.0.0.1:2"))).toEqual({ schemaVersion: 1, theme: "dark", providers: { anthropic: { baseUrl: "http://127.0.0.1:2", extra: 1 }, openai: { x: 2 } } });
  });
  test("a settings file that isn't an object throws", () => {
    expect(() => settingsWithFake("[]", "u")).toThrow(/object/);
    // The other providers' endpoints, beside what each had.
    expect(JSON.parse(settingsWithFake('{"providers":{"groq":{"x":1}}}', "http://a", { google: "http://g", groq: "http://q/openai/v1" })).providers).toEqual({ groq: { x: 1, baseUrl: "http://q/openai/v1" }, anthropic: { baseUrl: "http://a" }, google: { baseUrl: "http://g" } });
  });
});

test("the distrust lines the upgrade fails on", () => {
  expect(DISTRUST.test("[plugins] plugins: registry.json was changed outside MOSS, so it isn't trusted; plugins ask for their OK again")).toBe(true);
  expect(DISTRUST.test("the device registry belongs to another device key")).toBe(true);
  expect(DISTRUST.test("[plugins] bundled: alpha, moss")).toBe(false);
});

describe("the upgrade's old half", () => {
  test("a FAIL in a step the old build can't have reads not asserted on the old build; the try table's label follows", () => {
    const row = oldHalfRow({ n: 26, name: "window: a third-party character renderer (the SDK's picture-swap example) installed", status: "FAIL", detail: "its stage: not within 60 s" });
    expect(row.status).toBe("BLOCKED");
    expect(row.detail).toBe("not asserted on the old build (a feature of a newer build): its stage: not within 60 s");
    expect(row.n).toBe(26);
  });

  test("a FAIL in a step whose state the upgrade reads stays a FAIL; PASS and BLOCKED rows are unchanged", () => {
    for (const name of OLD_HALF_STATE_STEPS) expect(oldHalfRow({ name: `${name} (and more)`, status: "FAIL", detail: "x" }).status).toBe("FAIL");
    const pass = { name: "window: the model picker lists models and a pick takes", status: "PASS", detail: "ok" };
    expect(oldHalfRow(pass)).toBe(pass);
    const blocked = { name: "window: the model picker lists models and a pick takes", status: "BLOCKED", detail: "not reached" };
    expect(oldHalfRow(blocked)).toBe(blocked);
  });

  test("every state step names a step of the full run (a renamed step can't silently drop out)", () => {
    // The step table lives in steps.ts; run.ts and the step modules hold the rest of the names.
    const run = ["run.ts", "steps.ts", "ui-steps.ts", "upgrade-kept-step.ts"].map((f) => readFileSync(join(import.meta.dir, f), "utf8")).join("\n");
    for (const name of OLD_HALF_STATE_STEPS) expect([name, run.includes(`"${name.replace(/^window: /, "")}`)]).toEqual([name, true]);
    for (const name of OLD_HALF_STATE_STEPS) expect(FULL_STEPS as readonly string[]).toContain(name);
  });

  test("every row of the upgrade's new half reads only state a step of the old half makes", () => {
    expect(Object.keys(UPGRADE_READS).sort()).toEqual([...UPGRADE_STEPS].sort());
    const made = new Set(OLD_HALF_PLAN.flatMap((p) => p.makes));
    for (const [row, reads] of Object.entries(UPGRADE_READS)) {
      expect(reads.length).toBeGreaterThan(0);
      for (const thing of reads) expect([row.slice(0, 60), thing, made.has(thing)]).toEqual([row.slice(0, 60), thing, true]);
    }
    // and nothing the old half makes goes unread (a step there costs the pair its time)
    const read = new Set(Object.values(UPGRADE_READS).flat());
    for (const p of OLD_HALF_PLAN) for (const thing of p.makes) expect([p.step.slice(0, 60), thing, read.has(thing)]).toEqual([p.step.slice(0, 60), thing, true]);
    for (const p of OLD_HALF_PLAN) expect(p.why.length).toBeGreaterThan(10);
    // the steps in the full run's order, each its own row
    const at = OLD_HALF_PLAN.map((p) => FULL_STEPS.findIndex((s) => s.startsWith(p.step)));
    expect(at.every((n, i) => n >= 0 && (i === 0 || n > at[i - 1]!))).toBe(true);
  });

  test("the old half's product is the old checkout's, driven from this one: --tree names it, and nothing is put into it", () => {
    const run = readFileSync(join(import.meta.dir, "run.ts"), "utf8");
    // Only the machine's hold and the default are this checkout's own; every program, app and bundled plugin is REPO's.
    expect(run.match(/\bHARNESS_REPO\b/g)!.length).toBe(3);
    expect(run).toContain("await holdMachine(HARNESS_REPO, import.meta.path, argv);");
    expect(run).toContain('join(REPO, "scripts", "acceptance", supervised ? "supervise.ts" : "daemon.ts")');
    const pair = readFileSync(join(import.meta.dir, "upgrade.ts"), "utf8");
    expect(pair).toContain('oldArgs.push("--tree", tree);');
    expect(pair).not.toMatch(/\b(cpSync|copyFileSync|writeFileSync)\b/);
    const at = (args: string[]) => {
      const r = spawnSync(process.execPath, [join(import.meta.dir, "run.ts"), ...args], { encoding: "utf8", env: { ...process.env, MOSS_HEAVY_EXCLUSIVE: "test" } });
      return [r.status, (r.stderr ?? "").trim().split("\n").at(-1)];
    };
    expect(at(["--tree", import.meta.dir])).toEqual([2, "acceptance: --tree goes with --keep-state, from source (the upgrade pair's old half)"]);
    expect(at(["--keep-state", join(import.meta.dir, "none"), "--tree", import.meta.dir])).toEqual([2, `acceptance: --tree: ${import.meta.dir} has no scripts/acceptance/daemon.ts`]);
  });

  test("a state row of the old half that didn't make its state fails the pair by its name; a part the old build lacks doesn't", () => {
    const pass = OLD_HALF_STATE_STEPS.map((name) => ({ name, status: "PASS", detail: "ok" }));
    expect(oldHalfMissed(pass)).toEqual([]);
    const memory = OLD_HALF_PLAN.find((p) => p.makes.includes("memory"))!.step;
    const failed = pass.map((r) => (r.name === memory ? { ...r, status: "FAIL", detail: "ENOENT" } : r));
    expect(oldHalfMissed(failed)).toEqual([{ step: memory, status: "FAIL", detail: "ENOENT" }]);
    const lacking = pass.map((r) => (r.name === memory ? { ...r, status: "BLOCKED", detail: "not run: the old build has no home/memory" } : r));
    expect(oldHalfMissed(lacking)).toEqual([]);
    const unreached = pass.map((r) => (r.name === memory ? { ...r, status: "BLOCKED", detail: "not reached" } : r));
    expect(oldHalfMissed(unreached).map((m) => m.step)).toEqual([memory]);
    expect(oldHalfMissed(pass.filter((r) => r.name !== memory)).map((m) => m.status)).toEqual(["MISSING"]);
    expect(oldHalfMissed([]).length).toBe(OLD_HALF_STATE_STEPS.length);
  });

  test("the old half runs only its plan's rows, and the pair reads their verdicts", () => {
    const run = readFileSync(join(import.meta.dir, "run.ts"), "utf8");
    expect(run).toMatch(/finishTable\(rows, STEPS, [^\n]*oldHalf \? oldHalfRowNumbers\(\) :/);
    expect(run).toContain("await uiPhase(app, restarted, session, pressing && pluginOk && turnsWork, new Set(OLD_HALF_UI_STEPS.map((x) => (UI_STEPS as readonly string[]).indexOf(x))), botSession);");
    // the window rows of the plan are window rows the app knows
    const ui = readFileSync(join(import.meta.dir, "ui-steps.ts"), "utf8");
    for (const p of OLD_HALF_PLAN.filter((x) => x.step.startsWith("window: "))) expect(ui).toContain(`"${p.step.slice("window: ".length)}"`);
    const pair = readFileSync(join(import.meta.dir, "upgrade.ts"), "utf8");
    expect(pair).toContain('oldArgs.push("--rows-out", oldRows)');
    expect(pair).toContain("oldHalfMissed(rows)");
  });
});
