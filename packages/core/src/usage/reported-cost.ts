// What a provider itself said a turn cost, from the runtime's results (docs/claude/usage.md, "The numbers").
//
// `modelUsage` adds up over a runtime's whole life, so what a turn cost is the difference to the result before it. A row says by its `costBasis` whether
// its amount was reckoned from the price list or reported by the provider; where it is both, `reportedCostUSD` is the reported part. A runtime that
// tells of nothing reported gives nothing here, and the turn is counted by its end as before.
import { turnModelUsageOf, type LedgerSnapshot } from "../projector/terminal";
import type { TurnUsageEvent } from "./counter";

/** One runtime's results, every one of them in turn: a turn of its own that nobody counts moves the totals too. */
export class ReportedCost {
  #before: ReadonlyMap<string, LedgerSnapshot> = new Map();

  /** The turn's rows, one for each model, once this runtime has reported a cost; else none. */
  of(result: Record<string, unknown>): TurnUsageEvent[] {
    if (typeof result.modelUsage !== "object" || result.modelUsage === null) return [];
    const { rows, snapshot } = turnModelUsageOf(result as never, this.#before);
    this.#before = snapshot;
    if (![...snapshot.values()].some((r) => r.reportedUsd !== undefined)) return [];
    return rows.map((r) => ({
      type: "turn_usage", model: r.model, ...(r.provider === undefined ? {} : { provider: r.provider }), inputTokens: r.inputTokens, outputTokens: r.outputTokens,
      cacheReadTokens: r.cacheReadTokens, cacheWriteTokens: r.cacheWriteTokens,
      // (A model nobody reported for has no amount here, as in a turn without any.)
      ...(r.reportedUsd === undefined ? {} : { costUsd: r.costUsd ?? 0, reportedUsd: r.reportedUsd }),
    }));
  }
}
