import { expect, test } from "bun:test";
import { contextUpdates, reportingContext } from "../../agents/moss-code/backend";
import type { TurnUsageEvent } from "../counter";
import { TurnCost } from "../turn-cost";

const row = (tokens: number, costUSD: number, over: object = {}) => ({ inputTokens: tokens, outputTokens: tokens / 10, cacheReadInputTokens: 5, cacheCreationInputTokens: 0, costUSD, ...over });
const result = (modelUsage: object) => ({ type: "result", subtype: "success", modelUsage });

test("each answer is what was used since the last one, at the list's price or the provider's own word; a model without a price has none", () => {
  const cost = new TurnCost();
  expect(cost.of({})).toEqual([]);
  expect(cost.of(result({ "openai/a": row(100, 0.1, { costBasis: "list" }) }))).toMatchObject([{ model: "openai/a", inputTokens: 100, outputTokens: 10, cacheReadTokens: 5, costUsd: 0.1 }]);
  const next = cost.of(result({ "openai/a": row(150, 0.3, { costBasis: "list" }), "openrouter/b": row(40, 0.03, { costBasis: "reported", provider: "firstParty" }), "codex-oauth/c": row(10, 0) }));
  expect(next.map((r) => [r.model, r.inputTokens, r.costUsd === undefined ? undefined : Number(r.costUsd.toFixed(4)), r.reportedUsd])).toEqual([["openai/a", 50, 0.2, undefined], ["openrouter/b", 40, 0.03, 0.03], ["codex-oauth/c", 10, undefined, undefined]]);
  // A model's key names its provider; the runtime's word is the maker's family.
  expect(next[1]).not.toHaveProperty("provider");
  expect(cost.of(result({ "openai/a": row(150, 0.3, { costBasis: "list" }) }))).toEqual([]);
  // Nothing: the provider's own word too.
  expect(new TurnCost().of(result({ "openrouter/free": row(10, 0, { costBasis: "reported" }) }))).toMatchObject([{ costUsd: 0, reportedUsd: 0 }]);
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
