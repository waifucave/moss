// A usage reader's program that macOS still has to ask the person about isn't started, and says so in its place; and one that runs out of time again
// and again is asked less often, until the person opens the page. The real sources over stand-in programs, with a stand-in for macOS's mark.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { USAGE_METHODS } from "@waifucave/moss-protocol";
import { outsideApi } from "../../src/plugin-host/api/outside";
import { UsageDb } from "../../src/usage/db";
import { UsagePricer } from "../../src/usage/pricing";
import { usagePlansMethods } from "../../src/usage/rpc";
import { UsageService, type LegacyServiceDeps } from "./sources-harness";
import { fakeAgy, fakeClaude, fakeCodex, fakeExecutable, fakeOpencode, tempDir } from "./fixtures";

const pricer = new UsagePricer();
const MIN = 60_000;
const NOW = Date.now();

function service(over: Partial<LegacyServiceDeps>, clock = { now: NOW }) {
  const db = new UsageDb(join(tempDir("home"), "usage", "usage.db"));
  const svc = new UsageService({
    db, pricer, tracking: () => ({}), codexExecutable: () => undefined, claudeExecutable: () => undefined, mossCodexWindows: () => [], ingestEveryMs: 0, planWaitMs: 20_000,
    now: () => clock.now, ...over,
  });
  const plans = async (p: Record<string, unknown> = {}) => USAGE_METHODS.usagePlans.result.parse(await usagePlansMethods({ readers: svc, computer: () => "Studio", now: () => clock.now })[USAGE_METHODS.usagePlans.name]!(p, { caller: { kind: "user", client: "app" } } as never));
  return { svc, plans, clock, db };
}
const runs = (marker: string): number => (existsSync(marker) ? readFileSync(marker, "utf8").trim().split("\n").filter(Boolean).length : 0);
/** What stands for macOS: whether it still asks. */
const mac = (asks = true) => { const s = { asks }; return { s, firstOpen: { asks: async () => s.asks, answered: async () => {} } }; };

describe("a program macOS still has to ask about", () => {
  test("Claude Code, Codex and Antigravity are not started while macOS still has to ask; each says so in its place, and is started once approved", async () => {
    const bin = tempDir("bin"), claude = fakeClaude(bin, "ok"), codex = fakeCodex(bin, "ok", { primary: 12, secondary: 40, resetsAtSec: Math.floor(NOW / 1000) + 3600 }), agy = fakeAgy(bin, "ok");
    const { s, firstOpen } = mac();
    const { plans, clock } = service({ claudeExecutable: () => claude.path, codexExecutable: () => codex.path, agyExecutable: () => agy.path, firstOpen, present: ["claude-code", "codex", "antigravity"] });
    const waits = ["claude-code", "codex", "antigravity"].map((source) => ({ source, computer: "Studio", why: "not-opened" as const }));
    const first = await plans({ opened: true });
    expect(first.readings).toEqual([]);
    expect(first.waits).toEqual(waits);
    clock.now += 30 * MIN;
    expect((await plans()).waits).toEqual(waits);
    expect([claude, codex, agy].map((x) => runs(x.markerPath))).toEqual([0, 0, 0]);
    // The person opened them: the next round reads, by itself.
    s.asks = false;
    clock.now += MIN;
    const then = await plans();
    expect(then.waits).toBeUndefined();
    expect(new Set([...then.readings, ...(then.last ?? [])].map((r) => r.source))).toEqual(new Set(["claude-code", "codex", "antigravity"]));
    // (Its plan's name wasn't taken for missing while it was left alone.)
    expect(then.readings.find((r) => r.source === "claude-code")!.plan).toBe("max");
  });

  test("OpenCode, which has no plan, says it too and is read once approved", async () => {
    const bin = tempDir("bin"), opencode = fakeOpencode(bin, { daily: {} });
    const { s, firstOpen } = mac();
    const { svc, plans, clock } = service({ opencodeExecutable: () => opencode.path, firstOpen, present: ["opencode"] });
    await svc.ingest();
    expect((await plans()).waits).toEqual([{ source: "opencode", computer: "Studio", why: "not-opened" }]);
    expect(runs(opencode.markerPath)).toBe(0);
    s.asks = false;
    clock.now += MIN;
    await plans();
    await svc.ingest(); // the pass the page began
    expect(runs(opencode.markerPath)).toBeGreaterThan(0);
    expect((await plans()).waits).toBeUndefined();
  });

  test("a start by the person, or by a session, goes ahead; one by the engine or the plugin itself doesn't, and is said once", async () => {
    const bin = tempDir("bin"), tool = fakeExecutable(bin, "tool", "process.stdout.write('ran');");
    const lines: string[] = [], answered: string[] = [];
    const run = outsideApi({
      mossHome: tempDir("moss"), userHome: tempDir("user"), path: () => bin, log: (l) => lines.push(l),
      firstOpen: { asks: async () => true, answered: async (p) => { answered.push(p); } },
    })["outside.run"]!;
    const as = (caller: unknown) => Promise.resolve().then(() => run({ pluginId: "meter", caller, record: { manifest: { host: { outside: { programs: ["tool"] } } } } } as never, ["tool"])).then((r) => (r as { stdout: string }).stdout, (e: Error) => e.message);
    const left = "macOS still asks about tool before its first start, so MOSS doesn't start it by itself";
    expect([await as({ kind: "core" }), await as({ kind: "plugin", pluginId: "meter" })]).toEqual([left, left]);
    expect(runs(tool.markerPath)).toBe(0);
    expect(lines).toEqual([`[plugins] meter: ${left}`]);
    expect([await as({ kind: "user", client: "app" }), await as({ kind: "session", sessionId: "s1", sessionKind: "bot" })]).toEqual(["ran", "ran"]);
    expect(answered).toHaveLength(2);
  });
});

describe("a program that runs out of time again and again", () => {
  test("a plan's reader waits longer after several time-outs and says so; opening the page tries at once", async () => {
    const claude = fakeClaude(tempDir("bin"), "hang");
    const { plans, svc, clock } = service({ claudeExecutable: () => claude.path, claudeCliTimeoutMs: 1_000, present: ["claude-code"] });
    const calls = () => svc.port.calls.filter((c) => c.method === "plan").length;
    const read = async (after: number, p?: Record<string, unknown>) => { clock.now += after; const a = await plans(p); return [calls(), a.waits?.[0]?.why, a.waits?.[0]?.nextAt === undefined ? undefined : (a.waits[0].nextAt - clock.now) / MIN]; };
    // At its usual pace twice, then twice as far apart, and again.
    expect(await read(0)).toEqual([1, undefined, undefined]);
    expect(await read(5 * MIN)).toEqual([2, undefined, undefined]);
    expect(await read(5 * MIN)).toEqual([3, "slow", 10]);
    expect(await read(9 * MIN)).toEqual([3, "slow", 1]);
    expect(await read(MIN)).toEqual([4, "slow", 20]);
    // What asks again by itself doesn't end the wait; the person's opening of the page does, once.
    expect(await read(MIN)).toEqual([4, "slow", 19]);
    expect(await read(MIN, { opened: true })).toEqual([5, "slow", 40]);
    expect(await read(MIN)).toEqual([5, "slow", 39]);
  }, 60_000);

  test("one that answers again is asked at its usual pace", async () => {
    const bin = tempDir("bin"), slow = fakeClaude(join(bin, "a"), "hang"), well = fakeClaude(join(bin, "b"), "ok");
    let path = slow.path;
    const { plans, svc, clock } = service({ claudeExecutable: () => path, claudeCliTimeoutMs: 1_000, present: ["claude-code"] });
    for (let i = 0; i < 3; i++) { await plans(); clock.now += 5 * MIN; }
    path = well.path;
    clock.now += 5 * MIN;
    expect((await plans()).waits).toBeUndefined();
    const before = svc.port.calls.length;
    clock.now += 5 * MIN;
    await plans();
    expect(svc.port.calls.length).toBe(before + 1);
  }, 60_000);

  test("Antigravity's own pause of an hour is said, and ends when the person opens the page", async () => {
    const agy = fakeAgy(tempDir("bin"), "hang");
    const { plans, svc, clock } = service({ agyExecutable: () => agy.path, agyCliTimeoutMs: 1_000, present: ["antigravity"] });
    expect((await plans()).waits).toEqual([{ source: "antigravity", computer: "Studio", why: "slow", nextAt: clock.now + 60 * MIN }]);
    clock.now += 10 * MIN;
    await plans();
    const before = runs(agy.markerPath);
    await plans({ opened: true });
    expect(runs(agy.markerPath)).toBe(before + 1);
    void svc;
  }, 30_000);

  test("a reader of records waits longer too", async () => {
    const opencode = fakeExecutable(tempDir("bin"), "opencode", "await new Promise(() => setInterval(() => {}, 1000));");
    const { svc, plans, clock } = service({ opencodeExecutable: () => opencode.path, opencodeTimeoutMs: 1_000, present: ["opencode"] });
    for (let i = 0; i < 4; i++) await svc.ingest();
    // (The fourth came within the pause.)
    expect(runs(opencode.markerPath)).toBe(3);
    expect((await plans()).waits).toEqual([{ source: "opencode", computer: "Studio", why: "slow", nextAt: clock.now + 10 * MIN }]);
    await plans({ opened: true });
    await svc.ingest();
    expect(runs(opencode.markerPath)).toBe(4);
  }, 30_000);
});
