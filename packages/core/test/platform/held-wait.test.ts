// The wait for a program's file that another program holds on Windows (platform/rename-retry.ts): one bounded budget for all the steps run
// through it, a plain sentence at its end, and nothing at all elsewhere. No file is touched here.
import { describe, expect, test } from "bun:test";
import { FileHeld, HELD_BUDGET_MS, answerTo, heldSteps, heldWait, heldWork, runHeld, runHeldAsync } from "../../src/platform/rename-retry";

const refused = (code: string) => Object.assign(new Error(code), { code });

describe("heldWait", () => {
  test("a step refused for a moment runs again and its answer comes back", () => {
    const waits: number[] = [];
    let tries = 0;
    const held = heldWait({ platform: "win32", sleep: (ms) => waits.push(ms) });
    expect(held("C:\\x\\moss-core.exe", () => { if (++tries < 4) throw refused("EBUSY"); return "done"; })).toBe("done");
    expect(waits).toEqual([25, 50, 100]);
  });

  test("the steps share one budget: the second held file gets only what is left, and the end says which file it was", () => {
    let waited = 0;
    const held = heldWait({ platform: "win32", sleep: (ms) => { waited += ms; } });
    const stays = (path: string) => { try { held(path, () => { throw refused("EPERM"); }); } catch (e) { return e as FileHeld; } throw new Error("not refused"); };
    const first = stays("/b/moss-link.exe.new");
    expect(first).toBeInstanceOf(FileHeld);
    expect(first.message).toContain("moss-link.exe can't be changed");
    expect(first.code).toBe("EPERM");
    expect(waited).toBe(HELD_BUDGET_MS);
    expect(stays("/b/moss-core.exe").message).toContain("moss-core.exe can't be changed");
    expect(waited).toBe(HELD_BUDGET_MS);
  });

  test("awaited, the same waits pass with the thread free; with nothing held there is no wait at all", async () => {
    const waits: number[] = [];
    let tries = 0;
    const pause = async (ms: number) => { waits.push(ms); };
    expect(await runHeldAsync(heldSteps({ platform: "win32" })("x", () => { if (++tries < 3) throw refused("EBUSY"); return tries; }), pause)).toBe(3);
    expect(waits).toEqual([25, 50]);
    let done = false;
    const work = runHeldAsync(heldSteps({ platform: "win32" })("x", () => { done = true; }), pause);
    expect(done).toBe(true); // before anything was awaited
    await work;
    expect(waits).toHaveLength(2);
  });

  test("a step may ask a question: its answer comes back where it was asked, on this thread or with it free, and a held file's error is waited out the same", async () => {
    for (const free of [false, true]) {
      const waits: number[] = [], asked: string[] = [];
      let tries = 0;
      const answer = (how: string) => { asked.push(how); if (++tries < 3) throw refused("EBUSY"); return tries; };
      const work = heldWork({ platform: "win32" })("x", function* () { return 10 * (yield* answerTo({ now: () => answer("now"), later: async () => answer("later") })); });
      expect(free ? await runHeldAsync(work, async (ms) => { waits.push(ms); }) : runHeld(work, (ms) => waits.push(ms))).toBe(30);
      expect([waits, asked]).toEqual([[25, 50], Array(3).fill(free ? "later" : "now")]);
      const other = heldWork({ platform: "win32" })("x", function* () { yield* answerTo({ now: () => { throw refused("ENOENT"); }, later: async () => { throw refused("ENOENT"); } }); });
      const end = free ? runHeldAsync(other) : (async () => runHeld(other))();
      await expect(end).rejects.toThrow("ENOENT");
    }
  });

  test("another error stands at once on Windows, and every error does elsewhere", () => {
    const sleep = () => { throw new Error("no wait expected"); };
    expect(() => heldWait({ platform: "win32", sleep })("x", () => { throw refused("ENOENT"); })).toThrow("ENOENT");
    for (const platform of ["linux", "darwin"] as const) expect(() => heldWait({ platform, sleep })("x", () => { throw refused("EBUSY"); })).toThrow("EBUSY");
  });
});
