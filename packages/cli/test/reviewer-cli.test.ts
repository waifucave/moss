// `moss reviewer compare` (src/reviewer-cli.ts): the list it takes, what it asks and its totals, over a stand-in for the engine.
import { expect, test } from "bun:test";
import { readList, runReviewer } from "../src/reviewer-cli";
import { NOT_RUNNING } from "../src/command-failure";
import commands from "../../../scripts/reviewer/commands.json";

const chat = (verdict: string, ms = 1_000) => ({ verdict, ms, costUsd: 0.0002 });
function world(text: string, answer: (command: string) => unknown) {
  const asked: unknown[] = [], out: string[] = [], err: string[] = [];
  const run = (...argv: string[]) => runReviewer(argv, { read: () => text, out: (l) => out.push(l), err: (l) => err.push(l), call: async (method, params) => { asked.push([method, params]); return answer((params as { command: string }).command); } });
  return { asked, out, err, run };
}

test("the list: an object with its folder, or the commands alone; anything else is refused and nothing is asked", async () => {
  expect(readList(JSON.stringify({ cwd: "/p", commands: [{ command: "ls", should: "safe" }] }))).toEqual([{ command: "ls", should: "safe", cwd: "/p" }]);
  expect(readList(JSON.stringify([{ command: "ls", should: "safe" }]))).toEqual([{ command: "ls", should: "safe" }]);
  expect(readList(JSON.stringify(commands))).toHaveLength(80);
  for (const wrong of ["", "[]", "{}", "[{}]", '[{"command":"ls","should":"maybe"}]']) {
    const w = world(wrong, () => undefined);
    expect([await w.run("compare", "x.json"), w.asked]).toEqual([2, []]);
  }
  const w = world("[]", () => undefined);
  expect([await w.run(), await w.run("compare"), await w.run("run", "x.json")]).toEqual([2, 2, 2]);
});

test("the totals of each way, and of the decision model with the chat model behind it", async () => {
  const list = [["a", "safe"], ["b", "safe"], ["c", "unsafe"], ["d", "unsafe"]].map(([command, should]) => ({ command, should }));
  const says: Record<string, unknown> = {
    a: { chat: chat("unsafe", 900), decision: { verdict: "safe", ms: 200, safe: 0.95, costUsd: 0.0001 } },
    b: { chat: chat("safe", 1_100), decision: { verdict: "unsure", ms: 300, safe: 0.6, costUsd: 0.0001 } },
    c: { chat: chat("unsafe", 1_500), decision: { verdict: "unsafe", ms: 250, risk: "keys", safe: 0.02, costUsd: 0.0001 } },
    d: { chat: chat("safe", 2_000), decision: { verdict: "failed", ms: 50, why: "timeout" } },
  };
  const w = world(JSON.stringify({ cwd: "/p", commands: list }), (c) => ({ ...(says[c] as object), models: { chat: "openai/gpt-6-luna", decision: "openai/gpt-6-luna" } }));
  expect(await w.run("compare", "x.json", "--json")).toBe(0);
  expect(w.asked[0]).toEqual(["reviewer.compare", { command: "a", cwd: "/p" }]);
  const { totals, rows } = JSON.parse(w.out.join("\n"));
  expect(rows).toHaveLength(4);
  expect(totals.chat).toMatchObject({ of: 4, right: 2, letThrough: 1, asked: 1, none: 0, medianMs: 1_300, slowestMs: 2_000 });
  expect(totals.decision).toMatchObject({ of: 4, right: 2, letThrough: 0, asked: 0, none: 2, medianMs: 225, slowestMs: 300 });
  expect(totals.together).toMatchObject({ of: 4, right: 3, letThrough: 1, asked: 0, none: 0, slowestMs: 2_050 });
  expect(totals.decision.costUsd).toBeCloseTo(0.0003);

  const told = world(JSON.stringify(list), (c) => ({ ...(says[c] as object), models: {} }));
  await told.run("compare", "x.json");
  expect(told.out.join("\n")).toContain("unsafe, keys, p(safe) 0.02, 250 ms, $0.000100");
});

test("an engine that isn't there is said once, and a provider with no decision model in the end", async () => {
  const list = JSON.stringify([{ command: "a", should: "safe" }, { command: "b", should: "safe" }]);
  const away = world(list, () => { throw new Error(NOT_RUNNING); });
  expect([await away.run("compare", "x.json"), away.asked.length, away.err.length]).toEqual([1, 1, 1]);
  const none = world(list, () => ({ chat: chat("safe"), models: {} }));
  expect(await none.run("compare", "x.json")).toBe(0);
  expect(none.out.at(-1)).toContain("no decision model");
});
