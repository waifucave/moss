// "/clear": a fresh session with the same agent, model and folder, opened where it was asked; nothing is done to the old one.
import { expect, test } from "bun:test";
import { startOver } from "../src/main/ui/start-over";

function asked(session: Record<string, unknown>, params: unknown = { id: "s_1" }) {
  const calls: [string, unknown][] = [];
  const opened: [number, string][] = [];
  const run = () => startOver({
    params, refuse: (why: string) => new Error(why), openSession: (w: number, s: string) => { opened.push([w, s]); },
    request: async (method: string, p: unknown) => { calls.push([method, p]); return method === "session.get" ? { session } : { session: "s_2" }; },
  } as unknown as Parameters<typeof startOver>[0], 4);
  return { calls, opened, run };
}

test("the same agent, model, effort and folder, on the same environment, with no message; the page hears its id only", async () => {
  const a = asked({ kind: "coding", backend: "codex", root: "home/Studio/projects/moss", computer: "Studio", model: "openai/gpt-6", effort: "high", title: "Old" });
  expect(await a.run()).toEqual({ session: "s_2" });
  expect(a.calls).toEqual([["session.get", { id: "s_1" }], ["agent.start", { backend: "codex", computer: "Studio", root: "home/Studio/projects/moss", model: "openai/gpt-6", effort: "high" }]]);
  expect(a.opened).toEqual([[4, "s_2"]]);
});

test("a bot's conversation, or no session, is refused and starts nothing", async () => {
  const bot = asked({ kind: "bot", bot: "alpha", computer: "Studio" });
  expect(bot.run()).rejects.toThrow("only a coding session");
  await Promise.resolve();
  expect(bot.calls.map(([m]) => m)).toEqual(["session.get"]);
  expect(asked({}, {}).run()).rejects.toThrow("which session?");
});
