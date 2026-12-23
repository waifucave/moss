// The written line of a bot's steps (stepLine.ts) on a clock of its own.
import { describe, expect, test } from "bun:test";
import { advanceStep, beginStep, standingStep, STEP_TIMING, type StepLine } from "../src/window/conversation/stepLine";

/** Plays steps that come at their times and looks when the line asks to be looked at; every line shown, with its time. */
function play(steps: readonly [number, string][], until: number, calm = false): { at: number; shown: string }[] {
  const out: { at: number; shown: string }[] = [];
  let line: StepLine = beginStep(steps[0]![1], 0), now = 0;
  while (now <= until) {
    const step = steps.filter(([at]) => at <= now).at(-1)![1];
    const r = advanceStep(line, now, step, calm);
    line = r.line;
    if (out.at(-1)?.shown !== r.shown) out.push({ at: now, shown: r.shown });
    const arrives = steps.find(([at]) => at > now)?.[0] ?? Infinity;
    now = Math.min(now + (r.next ?? Infinity), arrives);
  }
  return out;
}
const words = (r: { shown: string }[], all: readonly string[]) => r.map((x) => x.shown).filter((s) => all.includes(s));

describe("the written line", () => {
  test("a chat with Cook: each step is written, stands, is deleted, and the next is written", () => {
    const steps: [number, string][] = [[0, "Thinking"], [1700, "Listing OpenCode's models"], [5000, "Starting OpenCode"]];
    const r = play(steps, 9000);
    expect(words(r, steps.map((s) => s[1]))).toEqual(["Thinking", "Listing OpenCode's models", "Starting OpenCode"]);
    // Between two lines only their beginnings are ever shown, and the end of one is the empty line.
    for (const x of r) expect(steps.some(([, s]) => s.startsWith(x.shown))).toBe(true);
    expect(r.filter((x) => x.shown === "")).toHaveLength(3);
  });

  test("never more than thirty changes a second, and nothing is due while a line stands", () => {
    const r = play([[0, "Thinking"], [3000, "Checking the environments"]], 6000);
    for (let i = 1; i < r.length; i++) expect(r[i]!.at - r[i - 1]!.at).toBeGreaterThanOrEqual(STEP_TIMING.frame - 0.001);
    expect(advanceStep(standingStep("Thinking", 0), 60_000, "Thinking")).toEqual({ line: standingStep("Thinking", 0), shown: "Thinking" });
  });

  test("a finished line stands at least its hold before it is deleted", () => {
    const r = play([[0, "Thinking"], [50, "Searching the web"]], 3000);
    const whole = r.findIndex((x) => x.shown === "Thinking");
    expect(r[whole + 1]!.at - r[whole]!.at).toBeGreaterThanOrEqual(STEP_TIMING.hold);
  });

  test("five steps within a second: the ones that passed are never shown, the last one is", () => {
    const steps: [number, string][] = [[0, "Thinking"], [200, "Reading a page"], [400, "Looking for files"], [600, "Running commands"], [700, "Starting OpenCode"]];
    expect(words(play(steps, 4000), steps.map((s) => s[1]))).toEqual(["Thinking", "Starting OpenCode"]);
  });

  test("a step that comes while another is being deleted is the next one written", () => {
    const steps: [number, string][] = [[0, "Checking the environments"], [2000, "Reading a page"], [2100, "Starting OpenCode"]];
    expect(words(play(steps, 5000), steps.map((s) => s[1]))).toEqual(["Checking the environments", "Starting OpenCode"]);
  });

  test("with reduced motion the words change whole", () => {
    expect(play([[0, "Thinking"], [2000, "Starting OpenCode"]], 4000, true).map((x) => x.shown)).toEqual(["Thinking", "Starting OpenCode"]);
  });

  test("letters are never cut in two", () => {
    for (const x of play([[0, "Reading 🍋🍋.txt"]], 2000)) expect(x.shown).not.toMatch(/[\ud800-\udbff]$/);
  });
});
