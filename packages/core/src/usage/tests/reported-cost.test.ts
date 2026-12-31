import { expect, test } from "bun:test";
import { contextUpdates, reportingContext } from "../../agents/moss-code/backend";
import type { TurnUsageEvent } from "../counter";
import { ReportedCost } from "../reported-cost";

const row = (tokens: number, costUSD: number, over: object = {}) => ({ inputTokens: tokens, outputTokens: tokens / 10, cacheReadInputTokens: 5, cacheCreationInputTokens: 0, costUSD, ...over });
const result = (modelUsage: object) => ({ type: "result", subtype: "success", modelUsage });

test("without a word of the provider's there is nothing; from the first one on each turn has its own part", () => {
  const cost = new ReportedCost();
  expect(cost.of(result({ "openai/a": row(100, 0.1, { costBasis: "list" }) }))).toEqual([]);
  expect(cost.of({ type: "result" })).toEqual([]);
  const next = cost.of(result({ "openai/a": row(150, 0.2, { costBasis: "list" }), "openrouter/b": row(40, 0.03, { costBasis: "reported" }) }));
  expect(next).toMatchObject([
    { model: "openai/a", inputTokens: 50 },
    { model: "openrouter/b", inputTokens: 40, outputTokens: 4, cacheReadTokens: 5, costUsd: 0.03, reportedUsd: 0.03 },
  ]);
  expect(next[0]).not.toHaveProperty("costUsd");
  // Nothing: the provider's own word too.
  expect(new ReportedCost().of(result({ "openrouter/free": row(10, 0, { costBasis: "reported" }) }))).toMatchObject([{ costUsd: 0, reportedUsd: 0 }]);
});

test("a coding agent's turn tells it to MOSS beside its context", async () => {
  const lines: string[] = [], u = contextUpdates();
  u.writer((l) => lines.push(l))(`${JSON.stringify({ params: { sessionId: "s" } })}\n`);
  lines.length = 0;
  async function* all() {
    yield { ...result({ "openrouter/b": row(40, 0.03, { costBasis: "reported" }) }), parent_tool_use_id: "child" };
    yield result({ "openrouter/b": row(80, 0.05, { costBasis: "reported" }) });
    yield result({ "openrouter/b": row(80, 0.05, { costBasis: "reported" }) });
  }
  const seen: TurnUsageEvent[][] = [];
  for await (const _ of reportingContext(all() as never, () => {}, undefined, undefined, undefined, undefined, (rows) => { seen.push(rows); u.cost(rows); }) as AsyncIterable<unknown>);
  expect(seen).toMatchObject([[{ model: "openrouter/b", inputTokens: 80, costUsd: 0.05, reportedUsd: 0.05 }]]);
  expect(lines.map((l) => JSON.parse(l).params.update._meta.moss.cost)).toEqual(JSON.parse(JSON.stringify(seen)));
});
