// What a viewer is told before relying on a computer with no one at it (`src/screen/away.ts`): the words from the facts, the facts from the
// systems' own tools (their text given here), and a tool that doesn't answer.
import { describe, expect, test } from "bun:test";
import { AWAY_LID, AWAY_MONTHLY, AWAY_RESTART, AWAY_WINDOWS_LOCK, awayLines, awayReader, awaySleep, macSleepMinutes, readAwayFacts, windowsSleepMinutes, type RunTool } from "../../src/screen/away";

const PMSET = (sleep: string) => `System-wide power settings:\nCurrently in use:\n standby              1\n powernap             1\n disksleep            10\n sleep                ${sleep}\n displaysleep         2\n`;
const POWERCFG = `Subgroup GUID: 238c9fa8  (Sleep)\n    Power Setting GUID: 29f6c1db  (Sleep after)\n      Minimum Possible Setting: 0x00000000\n      Maximum Possible Setting: 0xffffffff\n      Possible Settings increment: 0x00000001\n    Current AC Power Setting Index: 0x00000708\n    Current DC Power Setting Index: 0x00000384\n`;

describe("what holds when no one is there", () => {
  test("a Mac that sleeps, has a lid and signs no one in says all four; a Mac mini kept awake that signs in by itself says only macOS's question", () => {
    expect(awayLines({ os: "macos", signsInByItself: false, sleepsAfterMin: 10, laptop: true })).toEqual([AWAY_RESTART, awaySleep(10), AWAY_LID, AWAY_MONTHLY]);
    expect(awayLines({ os: "macos", signsInByItself: true, sleepsAfterMin: 0, laptop: false })).toEqual([AWAY_MONTHLY]);
  });

  test("a Windows computer says its lock screen can't be used, a Linux one only the restart", () => {
    expect(awayLines({ os: "windows" })).toEqual([AWAY_RESTART, AWAY_WINDOWS_LOCK]);
    expect(awayLines({ os: "linux" })).toEqual([AWAY_RESTART]);
  });

  test("the sleep time is read from pmset and powercfg; a Mac something keeps awake doesn't sleep", () => {
    expect(macSleepMinutes(PMSET("15"))).toBe(15);
    expect(macSleepMinutes(PMSET("1 (sleep prevented by caffeinate, powerd)"))).toBe(0);
    expect(macSleepMinutes("")).toBeUndefined();
    expect(windowsSleepMinutes(POWERCFG)).toBe(30);
    expect(windowsSleepMinutes("no such setting")).toBeUndefined();
  });

  test("the facts come from the system's tools, and a tool that isn't there is said nothing of", async () => {
    const answers: Record<string, { code: number | null; text: string }> = { defaults: { code: 0, text: "someone\n" }, "pmset -g": { code: 0, text: PMSET("0") }, "pmset -g batt": { code: 0, text: "Now drawing from 'AC Power'\n" } };
    const tool: RunTool = async (argv) => answers[argv[0]!.endsWith("defaults") ? "defaults" : argv.slice(0).join(" ").replace("/usr/bin/", "")] ?? { code: null, text: "" };
    expect(await readAwayFacts("macos", tool)).toEqual({ os: "macos", signsInByItself: true, sleepsAfterMin: 0, laptop: false });
    expect(await readAwayFacts("macos", async () => ({ code: null, text: "" }))).toEqual({ os: "macos" });
  });

  test("the lines are read once a minute at most", async () => {
    let reads = 0, now = 0;
    const lines = awayReader("linux", async (os) => { reads++; return { os }; }, () => now);
    await lines(); await lines();
    expect(reads).toBe(1);
    now = 61_000;
    expect(await lines()).toEqual([AWAY_RESTART]);
    expect(reads).toBe(2);
  });
});
