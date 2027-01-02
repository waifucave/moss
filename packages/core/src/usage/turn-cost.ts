// What a turn used and cost by model, from the runtime's results (docs/claude/usage.md, "The numbers").
//
// `modelUsage` adds up over a runtime's whole life, with its helpers and its compactions, so what a turn cost is the difference to the result before it.
// The runtime prices a model that is billed by use, at the catalog's price, and none that comes with a plan. A row says by its `costBasis` whether its
// amount is that price or the provider's own word; where it is both, `reportedCostUSD` is the provider's part.
import { turnModelUsageOf, type LedgerSnapshot } from "../projector/terminal";
import type { TurnUsageEvent } from "./counter";

/** One runtime's totals. What isn't asked for (a turn of the runtime's own) is part of the next answer, so none of it is lost. */
export class TurnCost {
  #before: ReadonlyMap<string, LedgerSnapshot> = new Map();

  /** What was used since the last answer, one row for each model. A runtime that keeps no totals gives none: then the turn is counted by its end. */
  of(told: { modelUsage?: unknown }): TurnUsageEvent[] {
    if (typeof told.modelUsage !== "object" || told.modelUsage === null) return [];
    const { rows, snapshot } = turnModelUsageOf(told as never, this.#before);
    this.#before = snapshot;
    return rows.map((r) => ({
      // (`provider` is the maker's family there. A model's key names its own.)
      type: "turn_usage", model: r.model, ...(r.provider === undefined || r.model.includes("/") ? {} : { provider: r.provider }), inputTokens: r.inputTokens, outputTokens: r.outputTokens,
      cacheReadTokens: r.cacheReadTokens, cacheWriteTokens: r.cacheWriteTokens,
      ...(r.costUsd === undefined ? {} : { costUsd: r.costUsd }), ...(r.reportedUsd === undefined ? {} : { reportedUsd: r.reportedUsd }),
    }));
  }
}
