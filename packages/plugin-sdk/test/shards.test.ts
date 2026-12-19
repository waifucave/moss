// Shard bots: byte-identical SVG output to the frozen artifact copy for five fixed seeds at 64, 40, 24 and 16 px,
// size cut rules, reduced-motion CSS, and real session state -> shard mood + attention badge mapping.
import { describe, expect, test } from "bun:test";
import golden from "./fixtures/shard-bots-golden.json" with { type: "json" };
import { MOODS, VERSION, botLiveSVG, botSVG, cutFor, makeBot, readShard, sessionShardState } from "../src/ui/shards";

test("the personal shard defaults to the starter tile and only accepts the kit’s drawing options", () => {
  for (const raw of [undefined, null, "", "{", '{"seed":1}']) {
    const design = readShard(raw);
    expect(design).toEqual({ seed: "session-5" });
    expect(makeBot(design.seed, design).shape).toBe("tile");
  }
  expect(readShard("Garden")).toEqual({ seed: "Garden" });
  expect(readShard('{"seed":"Garden","pieces":2,"seam":"url(body)","shape":"square","cut":"tiny"}')).toEqual({ seed: "Garden" });
  const chosen = { seed: "Garden", shape: "disc", pieces: 5, seam: "#E76F81" } as const;
  expect(readShard(JSON.stringify(chosen))).toEqual(chosen);
});

describe("shard-bots library fidelity", () => {
  test("VERSION is 1 and size cuts match full >= 56, mid 32-55, small 20-31, tiny < 20", () => {
    expect(VERSION).toBe(1);
    expect([cutFor(64), cutFor(56), cutFor(55), cutFor(40), cutFor(32), cutFor(31), cutFor(24), cutFor(20), cutFor(19), cutFor(16)]).toEqual([
      "full", "full", "mid", "mid", "mid", "small", "small", "small", "tiny", "tiny",
    ]);
  });

  test("the same id gives byte-identical SVG to the frozen artifact output for five fixed seeds at 64, 40, 24 and 16 px", () => {
    expect(golden.version).toBe(1);
    expect(golden.seeds).toHaveLength(5);
    expect(golden.sizes).toEqual([64, 40, 24, 16]);
    for (const seed of golden.seeds) {
      const bot = makeBot(seed);
      expect(bot.version).toBe(1);
      expect(bot.tiny.pieces).toHaveLength(3);
      for (const size of golden.sizes) {
        const expected = (golden.svgs as Record<string, Record<string, string>>)[seed]![String(size)]!;
        expect(botSVG(bot, { size })).toBe(expected);
      }
      for (const mood of MOODS) {
        const expectedLive = (golden.live as Record<string, Record<string, string>>)[seed]![mood]!;
        const actualLive = botLiveSVG(bot, { size: 64, mood });
        expect(actualLive).toBe(expectedLive);
        expect(actualLive).toContain("@media (prefers-reduced-motion:reduce)");
        expect(actualLive).toContain("animation:none!important");
      }
    }
  });
});

describe("sessionShardState maps real session state to the five moods and attention badges", () => {
  test("each of the five moods is reached from real session state", () => {
    // working: a turn runs tools
    expect(sessionShardState({ status: "prompting", activity: "working" })).toEqual({ mood: "working" });
    // thinking: a turn waits on the model
    expect(sessionShardState({ status: "prompting", activity: "thinking" })).toEqual({ mood: "thinking" });
    expect(sessionShardState({ status: "prompting" })).toEqual({ mood: "thinking" });
    // done: for a moment when a turn ends
    expect(sessionShardState({ status: "idle", activity: "done" })).toEqual({ mood: "done" });
    // idle: waiting for the person
    expect(sessionShardState({ status: "idle", activity: "idle" })).toEqual({ mood: "idle" });
    // asleep: the session is stopped or its environment is off
    expect(sessionShardState({ status: "stopped" })).toEqual({ mood: "asleep" });
    expect(sessionShardState({ status: "idle", environmentOff: true })).toEqual({ mood: "asleep" });
    expect(sessionShardState({ status: "idle", activity: "asleep" })).toEqual({ mood: "asleep" });
  });

  test("attention states keep their lower-right badge without adding new moods", () => {
    expect(sessionShardState({ status: "prompting", needsYou: { cards: 1, questions: 0 }, activity: "asking" })).toEqual({ mood: "idle", attention: "needs-you" });
    expect(sessionShardState({ status: "prompting", hasCard: true })).toEqual({ mood: "idle", attention: "needs-you" });
    expect(sessionShardState({ status: "idle", failure: "stalled" })).toEqual({ mood: "idle", attention: "stalled" });
    expect(sessionShardState({ status: "idle", failure: "crashed" })).toEqual({ mood: "idle", attention: "crashed" });
    expect(sessionShardState({ status: "idle", failure: "sign-in" })).toEqual({ mood: "idle", attention: "sign-in" });
    expect(sessionShardState({ status: "failed", failure: "error" })).toEqual({ mood: "asleep", attention: "failed" });
  });
});
