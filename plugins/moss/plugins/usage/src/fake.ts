// An in-memory `usage.read`, for the gallery and the tests: the rows and readings lane D's core will serve, summed the
// way `usage.summary` sums them (`day` is the date in the question's `timeZone`; no bot or session groups under `-`). Replaced by the plugin
// API's `usage` once lane E's runtime hands it to components.

import { ownDay } from "@waifucave/moss-plugin-sdk/own-day";
import type { GroupBy, PlanReading, PlansRead, UsageApi, UsageGroup, UsageRow, UsualSpeed } from "./model/usage";

export interface MemoryUsage extends UsageApi {
  /** Adds rows and tells the watchers, as `usage_changed` does. */
  add(rows: readonly UsageRow[]): void;
  setPlans(readings: readonly PlanReading[]): void;
}

function keyOf(row: UsageRow, by: GroupBy, timeZone?: string): string {
  if ((by === "model" || by === "kind") && row.provider?.startsWith("plugin:")) return (row.costUsd === undefined ? "unpriced:" : "service:") + row.model;
  switch (by) {
    case "source": return row.source;
    case "model": return row.model ?? "-";
    case "bot": return row.bot ?? "-";
    case "computer": return row.computer;
    case "session": return row.session ?? "-";
    case "kind": return row.kind ?? "-";
    case "day": return ownDay(row.at, timeZone);
  }
}

export function memoryUsage(rows: readonly UsageRow[] = [], plans: readonly PlanReading[] = [], beside: Partial<PlansRead> = {}, speeds: Readonly<Record<string, UsualSpeed>> = {}): MemoryUsage {
  let all = [...rows];
  let readings = [...plans];
  const listeners = new Set<(since: number) => void>();
  return {
    async rows(q) {
      const list = all
        .filter((r) => r.at >= q.since && (q.until === undefined || r.at < q.until) && (!q.computer || r.computer === q.computer) && (!q.source || r.source === q.source) && (!q.bot || r.bot === q.bot) && (!q.session || r.session === q.session))
        .sort((a, b) => a.at - b.at);
      return { rows: list.slice(0, q.limit ?? 1000) };
    },
    async plans() {
      return { ...beside, readings: [...readings] };
    },
    async summary(q) {
      const groups = new Map<string, UsageGroup>();
      const unpriced = new Set<string>();
      const planned = new Set<string>();
      for (const r of all) {
        if (r.at < q.from || r.at >= q.to || (q.bot && r.bot !== q.bot) || (q.session && r.session !== q.session)) continue;
        const key = keyOf(r, q.groupBy, q.timeZone);
        const g = groups.get(key) ?? { key, inputTokens: 0, outputTokens: 0 };
        g.inputTokens += r.inputTokens;
        g.outputTokens += r.outputTokens;
        if (r.costUsd !== undefined) g.costUsd = (g.costUsd ?? 0) + r.costUsd;
        else (r.inPlan === true ? planned : unpriced).add(key);
        if (r.reportedUsd !== undefined) g.reportedUsd = (g.reportedUsd ?? 0) + r.reportedUsd;
        groups.set(key, g);
      }
      // As the ledger says it: free use beside use nobody has a price for is no cost of 0.
      for (const g of groups.values()) {
        if (g.costUsd === 0 && (unpriced.has(g.key) || planned.has(g.key))) delete g.costUsd;
        if (g.costUsd === undefined && planned.has(g.key) && !unpriced.has(g.key)) g.inPlan = true;
      }
      if (q.groupBy === "model") for (const g of groups.values()) if (speeds[g.key] !== undefined) g.speed = speeds[g.key]!;
      return [...groups.values()];
    },
    watch(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    add(more) {
      all = [...all, ...more];
      const since = Math.min(...more.map((r) => r.at));
      for (const l of listeners) l(since);
    },
    setPlans(next) {
      readings = [...next];
      for (const l of listeners) l(Date.now());
    },
  };
}
