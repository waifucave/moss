// A bot's routine goes to the person's main environment (`hand-over.ts`): several engines, each with a home of its own on this disk, and the link's own door
// (`answerRoutines`) between them.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DEVICES_METHODS, type RoutineRunView } from "@waifucave/moss-protocol";
import type { SideThreadRun } from "../../bots/service";
import { ContractError } from "../../contracts/common";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { RoutineEngine, routineFilePath } from "../engine";
import { answerRoutines, ASIDE_AGAIN_MS, HAND_AGAIN_MS, RoutineHandOver } from "../hand-over";

const homes: string[] = [];
afterEach(() => { for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });
const MIN = 60_000, HOUR = 60 * MIN, START = Date.parse("2026-12-27T07:00:00Z"), ID = "r_onceonce";
const settle = async () => { for (let i = 0; i < 8; i++) { await flush(); await new Promise((r) => setImmediate(r)); } };
type Door = (raw: unknown, from: string) => Promise<unknown>;
type Env = { home: string; engine: RoutineEngine; hand: RoutineHandOver; runs: SideThreadRun[]; told: string[]; door: Door; stop(): void };

/** The person's environments. `registry`: the devices each knows, by id; `d_<name>` is an environment of the person's own. */
function group(names: string[]) {
  const clock = new FakeClock({ start: START });
  const g = {
    clock, main: names[0]!, off: new Set<string>(), older: new Set<string>(), out: new Set<string>(), bots: new Set(["alpha"]), envs: new Map<string, Env>(), sent: [] as string[],
    /** The link drops: before the question arrives, or before its answer is back. */ drops: undefined as "asked" | "answered" | undefined,
    zone: new Map<string, string>(), /** Which have no internet. */ offline: new Set<string>(),
    env: (name: string) => g.envs.get(name)!,
    async start(name: string, home = mkdtempSync(join(tmpdir(), "moss-hand-"))): Promise<Env> {
      if (!homes.includes(home)) homes.push(home);
      const runs: SideThreadRun[] = [], told: string[] = [];
      const engine = new RoutineEngine({
        home, computer: name, clock, computerLevel: () => "ask-risky", watchFiles: false, userTimeZone: () => g.zone.get(name) ?? "UTC", triggerOwners: () => [], cannot: async () => (g.offline.has(name) ? "internet" : undefined),
        bots: { has: (b: string) => g.bots.has(b), runSideThread: async (_b: string, run: SideThreadRun): Promise<RoutineRunView> => {
          runs.push(run); run.onSession?.("s_1");
          return { routine: run.routine, session: "s_1", startedAt: clock.now(), endedAt: clock.now(), outcome: "done", summary: "Told them." };
        }, wake: async (_b, w) => { told.push(w.text); return undefined; } },
      });
      await engine.start();
      let door: Door | undefined;
      const known = (id: string) => { const n = id.slice(2); return id.startsWith("d_") ? { id, runsCore: true, computer: n, ...(g.out.has(n) ? { revokedAt: 1 } : {}) } : { id, runsCore: false }; };
      const registry = { get: known, list: () => names.map((n) => known(`d_${n}`)) } as never;
      answerRoutines({ registry, engine, isMain: () => g.main === name, transport: { handle: (_m: string, fn: Door) => { door = fn; return () => {}; } } as never });
      const hand = new RoutineHandOver({
        engine, clock, self: () => name, main: () => g.main, knows: (c) => g.envs.has(c) && !g.off.has(c) && !g.older.has(c) && !g.out.has(c), out: (c) => g.out.has(c),
        ask: async (computer, ask) => {
          g.sent.push(`${name}>${computer} ${"take" in ask ? "take" : "has"}`);
          const drops = g.drops; g.drops = undefined;
          if (drops === "asked") throw new ContractError("offline", "the link dropped");
          const said = DEVICES_METHODS.linkRoutines.result.parse(await g.env(computer).door(structuredClone({ computer: name, ...ask }), `d_${name}`));
          if (drops === "answered") throw new ContractError("offline", "the link dropped");
          return said;
        },
      });
      const e: Env = { home, engine, hand, runs, told, door: door!, stop: () => { hand.close(); engine.stop(); } };
      g.envs.set(name, e);
      return e;
    },
    write(name: string, front = "triggers:\n  - schedule: every 1h", more = "") {
      const p = routineFilePath(g.env(name).home, "alpha", "news");
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, `---\nid: ${ID}\nname: News\n${more}${front}\n---\nLook at the news.\n`);
      return g.env(name).engine.rescan();
    },
    async passes(ms: number) { clock.advance(ms); await settle(); },
    /** Which environments have it, and how often each ran it. */
    at: () => names.filter((n) => g.envs.has(n) && g.env(n).engine.get(ID) !== undefined),
    ran: () => names.map((n) => g.envs.get(n)?.runs.length ?? 0),
    stop() { for (const e of g.envs.values()) e.stop(); },
  };
  return g;
}

describe("a bot's routine lives on the main environment", () => {
  test("one made on another goes there with its runs, runs there alone, and leaves a copy of its file behind", async () => {
    const g = group(["Studio", "Laptop"]);
    await g.start("Laptop"); g.off.add("Studio"); g.envs.delete("Studio");
    await g.write("Laptop");
    // While the main one is off it runs where it is.
    await g.passes(HOUR + MIN);
    expect([g.at(), g.ran()]).toEqual([["Laptop"], [0, 1]]);
    await g.start("Studio"); g.off.clear();
    g.env("Laptop").hand.soon();
    await g.passes(3_000);
    expect(g.at()).toEqual(["Studio"]);
    expect(g.env("Studio").engine.runs(ID).runs).toMatchObject([{ outcome: "done", summary: "Told them." }]);
    expect(readFileSync(routineFilePath(g.env("Studio").home, "alpha", "news"), "utf8")).toContain("Look at the news.");
    const copies = [...new Bun.Glob("**/moved/*.md").scanSync({ cwd: g.env("Laptop").home, dot: true })];
    expect(copies.map((c) => c.split("/").at(-1))).toEqual([`${ID}.md`]);
    await g.passes(HOUR); await g.passes(HOUR);
    expect(g.ran()).toEqual([2, 1]);
    g.stop();
  });

  test("a disk that fills while its history arrives keeps no part of it, and the next try brings it whole", async () => {
    const g = group(["Studio", "Laptop"]);
    await g.start("Laptop"); g.off.add("Studio"); g.envs.delete("Studio");
    await g.write("Laptop");
    await g.passes(HOUR + MIN);
    await g.start("Studio"); g.off.clear();
    const history = () => [...new Bun.Glob("**/runs/*.ndjson").scanSync({ cwd: g.env("Studio").home, dot: true })];
    // Room for half of the history, once.
    const [write, file] = [fs.writeSync, fs.writeFileSync];
    const noRoom = () => Object.assign(new Error("no room"), { code: "ENOSPC" });
    let left = 2;
    const isHistory = (data: unknown): boolean => left > 0 && String(data).includes(`"routine":"${ID}"`);
    const spies = [
      spyOn(fs, "writeSync").mockImplementation(((fd: number, data: Uint8Array, at: number, length: number) => {
        if (!isHistory(data)) return write(fd, data, at, length);
        if (left-- === 2) return write(fd, data, at, Math.floor(length / 2));
        throw noRoom();
      }) as typeof fs.writeSync),
      spyOn(fs, "writeFileSync").mockImplementation(((path: string, data: string) => {
        if (!isHistory(data)) return file(path, data);
        left = 0;
        file(path, data.slice(0, data.length / 2));
        throw noRoom();
      }) as typeof fs.writeFileSync),
    ];
    try {
      g.env("Laptop").hand.soon();
      await g.passes(3_000);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect([left, history()]).toEqual([0, []]);
    await g.passes(HAND_AGAIN_MS);
    expect(g.at()).toEqual(["Studio"]);
    expect(g.env("Studio").engine.runs(ID).runs).toMatchObject([{ outcome: "done", summary: "Told them." }]);
    g.stop();
  });

  test("when the person picks another main environment, its routines follow, and back again", async () => {
    const g = group(["Studio", "Laptop"]);
    await g.start("Studio"); await g.start("Laptop");
    await g.write("Studio");
    for (const main of ["Laptop", "Studio", "Laptop"]) {
      g.main = main;
      for (const e of g.envs.values()) e.hand.soon();
      await g.passes(3_000);
      expect([main, g.at()]).toEqual([main, [main]]);
    }
    await g.passes(HOUR + MIN);
    expect(g.ran()).toEqual([0, 1]);
    g.stop();
  });

  test("a link that drops on the way leaves it in one place: it is asked for first, and taken once", async () => {
    for (const drops of ["asked", "answered"] as const) {
      const g = group(["Studio", "Laptop"]);
      await g.start("Studio"); await g.start("Laptop");
      g.drops = drops;
      await g.write("Laptop");
      await g.passes(3_000);
      expect([drops, g.at(), g.sent]).toEqual([drops, drops === "asked" ? [] : ["Studio"], ["Laptop>Studio take"]]);
      await g.passes(ASIDE_AGAIN_MS + 3_000);
      expect([drops, g.at(), g.sent.slice(1)]).toEqual([drops, ["Studio"], drops === "asked" ? ["Laptop>Studio has", "Laptop>Studio take"] : ["Laptop>Studio has"]]);
      expect(g.env("Laptop").engine.aside()).toEqual([]);
      await g.passes(HOUR);
      expect([drops, g.ran()]).toEqual([drops, [1, 0]]);
      g.stop();
    }
  });

  test("one on its way while the main one goes off waits for it, and what was missed is told there", async () => {
    const g = group(["Studio", "Laptop"]);
    await g.start("Studio"); await g.start("Laptop");
    g.drops = "asked";
    await g.write("Laptop");
    await g.passes(3_000);
    g.off.add("Studio");
    await g.passes(HOUR); await g.passes(HOUR); await g.passes(HOUR);
    expect([g.at(), g.ran()]).toEqual([[], [0, 0]]);
    g.off.clear();
    await g.passes(ASIDE_AGAIN_MS + 3_000);
    await g.passes(MIN);
    expect([g.at(), g.ran(), g.env("Studio").told.length]).toEqual([["Studio"], [0, 0], 1]);
    expect(g.env("Studio").told[0]).toContain("3 runs");
    g.stop();
  });

  test("a restart on the way changes nothing, also where the person deleted it on the main one meanwhile", async () => {
    const g = group(["Studio", "Laptop"]);
    await g.start("Studio"); await g.start("Laptop");
    g.drops = "answered";
    await g.write("Laptop");
    await g.passes(3_000);
    const { home } = g.env("Laptop");
    g.env("Laptop").stop();
    await g.env("Studio").engine.remove(ID);
    await g.start("Laptop", home);
    await g.passes(ASIDE_AGAIN_MS);
    expect([g.at(), g.env("Laptop").engine.aside()]).toEqual([[], []]);
    g.stop();
  });

  test("it runs on where it is when the main one's MOSS is older or can't take it", async () => {
    for (const how of ["older", "no such bot", "a trigger it doesn't know"] as const) {
      const g = group(["Studio", "Laptop"]);
      await g.start("Studio"); await g.start("Laptop");
      if (how === "older") g.older.add("Studio");
      if (how === "no such bot") (g.env("Studio").engine as unknown as { take(): Promise<boolean> }).take = async () => false;
      await g.write("Laptop", how === "a trigger it doesn't know" ? "triggers:\n  - schedule: every 1h\n  - type: page\n    url: https://example.com" : undefined);
      await g.passes(3_000);
      expect([how, g.at(), g.sent.length]).toEqual([how, ["Laptop"], how === "older" ? 0 : 1]);
      await g.passes(MIN);
      expect([how, g.sent.length]).toEqual([how, how === "older" ? 0 : 1]);
      // Another routine here that comes and goes doesn't have it offered again at once.
      const other = routineFilePath(g.env("Laptop").home, "alpha", "other");
      writeFileSync(other, "---\nid: r_otherone1\nname: Other\ntriggers:\n  - webhook: true\n---\nLook.\n");
      await g.env("Laptop").engine.rescan();
      await g.passes(3_000);
      expect([how, g.sent.length]).toEqual([how, how === "older" ? 0 : 1]);
      await g.passes(HOUR);
      expect([how, g.ran()[1]! >= 1, g.ran()[0]]).toEqual([how, true, 0]);
      expect(HAND_AGAIN_MS).toBeGreaterThan(MIN);
      g.stop();
    }
  });

  test("one with a webhook stays, since the service that calls it has its address and key; so does a coding routine", async () => {
    for (const [front, more] of [["triggers:\n  - webhook: true", ""], [undefined, "agent: moss-code\nfolder: home/Laptop/shop\n"]] as const) {
      const g = group(["Studio", "Laptop"]);
      await g.start("Studio"); await g.start("Laptop");
      await g.write("Laptop", front, more);
      await g.passes(3_000);
      expect([g.at(), g.sent]).toEqual([["Laptop"], []]);
      g.stop();
    }
  });

  test("its times stay what they were where the main one's clock is in another zone, and what its bot is still to be told goes with it", async () => {
    const g = group(["Studio", "Laptop"]);
    g.zone.set("Studio", "America/New_York").set("Laptop", "Europe/Berlin");
    await g.start("Studio"); await g.start("Laptop");
    g.off.add("Studio");
    await g.write("Laptop", "triggers:\n  - schedule: 0 9 * * *");
    g.offline.add("Laptop");
    await g.passes(HOUR); await g.passes(HOUR);
    const at = g.env("Laptop").engine.get(ID)!.nextRunAt;
    expect(at).toBe(Date.parse("2026-12-28T08:00:00Z"));
    g.off.clear();
    g.env("Laptop").hand.soon();
    await g.passes(3_000);
    expect([g.at(), g.env("Studio").engine.get(ID)!.nextRunAt]).toEqual([["Studio"], at]);
    await g.passes(MIN); g.offline.clear(); await g.passes(MIN);
    expect([g.env("Studio").told.length, g.env("Laptop").told]).toEqual([1, []]);
    for (const words of ['"News"', "there was no internet", "Look at the news."]) expect(g.env("Studio").told[0]).toContain(words);
    g.stop();
  });

  test("only an environment of the person's own group is answered", async () => {
    const g = group(["Studio", "Laptop"]);
    await g.start("Studio"); await g.start("Laptop");
    const { door } = g.env("Studio"), take = { id: ID, bot: "alpha", at: START, name: "news", text: `---\nid: ${ID}\nname: News\ntriggers:\n  - schedule: every 1h\n---\nLook.\n`, runs: [], fires: {}, zone: "UTC" };
    await expect(door({ computer: "Laptop", take }, "phone")).rejects.toThrow("only a paired environment");
    await expect(door({ computer: "Studio", take }, "d_Laptop")).rejects.toThrow("another environment than the one sending it");
    g.out.add("Laptop");
    await expect(door({ computer: "Laptop", take }, "d_Laptop")).rejects.toThrow("only a paired environment");
    expect(g.at()).toEqual([]);
    g.stop();
  });

  test("the main one goes away for good with one on its way: once another is picked it runs there; should the first come back with it, there is one again", async () => {
    for (const next of ["Laptop", "Desktop"]) for (const drops of ["asked", "answered"] as const) {
      const g = group(["Studio", "Laptop", "Desktop"]);
      for (const n of ["Studio", "Laptop", "Desktop"]) await g.start(n);
      g.drops = drops;
      await g.write("Laptop");
      await g.passes(3_000);
      g.off.add("Studio"); g.env("Studio").stop();
      await g.passes(HAND_AGAIN_MS);
      const on = () => g.at().filter((n) => n !== "Studio");
      expect([next, drops, on()]).toEqual([next, drops, []]);
      g.main = next;
      for (const n of ["Laptop", "Desktop"]) g.env(n).hand.soon();
      await g.passes(3_000);
      expect([next, drops, on(), g.env("Laptop").engine.aside()]).toEqual([next, drops, [next], []]);
      await g.passes(HOUR);
      expect(g.env(next).runs.length).toBe(1);
      g.off.clear();
      await g.start("Studio", g.env("Studio").home);
      await g.passes(3_000);
      expect([next, drops, g.at()]).toEqual([next, drops, [next]]);
      g.stop();
    }
  });

  test("one that was sent to an environment that has since left the group runs here again", async () => {
    const g = group(["Studio", "Laptop"]);
    await g.start("Studio"); await g.start("Laptop");
    g.drops = "asked";
    await g.write("Laptop");
    await g.passes(3_000);
    g.out.add("Studio"); g.main = "Laptop";
    await g.passes(ASIDE_AGAIN_MS + 3_000);
    expect([g.at(), existsSync(routineFilePath(g.env("Laptop").home, "alpha", "news"))]).toEqual([["Laptop"], true]);
    g.stop();
  });
});
