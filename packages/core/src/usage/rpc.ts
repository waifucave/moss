// Lane D's methods of the protocol's usage area (packages/protocol/src/usage.ts): MOSS's own rows, per bot and per
// session (`usageMethods`), and the user's own apps' plan readings (`usagePlansMethods`, over the inherited usage
// service's readers). Owner: lane D.
import { USAGE_METHODS } from "@waifucave/moss-protocol";
import { handler, type MethodHandler } from "../bots/rpc";
import { namedHere } from "../links/away";
import type { UsageLedger } from "./ledger";
import type { SourceWait } from "./service";
import { planWindowKey, staleness, type PlanReading as ServicePlanReading } from "./plan";
import type { PlanReading as WirePlanReading, PlanWait as WirePlanWait } from "@waifucave/moss-protocol";

export function usageMethods(deps: { ledger: UsageLedger; /** This environment's name. */ computer?(): string }): Record<string, MethodHandler> {
  const M = USAGE_METHODS;
  return {
    [M.usageRows.name]: handler(M.usageRows, async (q) => (namedHere(q.computer, deps.computer), deps.ledger.rows({
      since: q.since,
      ...(q.until === undefined ? {} : { until: q.until }),
      ...(q.computer === undefined ? {} : { computer: q.computer }),
      ...(q.source === undefined ? {} : { source: q.source }),
      ...(q.bot === undefined ? {} : { bot: q.bot }),
      ...(q.session === undefined ? {} : { session: q.session }),
      ...(q.cursor === undefined ? {} : { cursor: q.cursor }),
      ...(q.limit === undefined ? {} : { limit: q.limit }),
    }))),
    [M.usageSummary.name]: handler(M.usageSummary, async (q) => (namedHere(q.computer, deps.computer), {
      groups: deps.ledger.summary({
        from: q.from, to: q.to, groupBy: q.groupBy,
        ...(q.bot === undefined ? {} : { bot: q.bot }),
        ...(q.session === undefined ? {} : { session: q.session }),
        ...(q.timeZone === undefined ? {} : { timeZone: q.timeZone }),
      }),
    })),
  };
}

/** The plan readers `usage.plans` reads (the usage service's: each a `usage.sources` entry, the user's own app by its own
 *  install). Whichever sources give a plan; none is named here. */
export interface PlanReaders {
  planSources(): string[];
  sourcePlan(id: string): Promise<ServicePlanReading>;
  /** The sources with nothing new to show, and why. */
  waits?(): SourceWait[];
  readWaiting?(looked?: boolean): void;
  /** The person opened the page. */
  opened?(): void;
}

/** The sources with no place on the page (the app isn't here, or the user turned it off). */
const NOT_HERE = new Set(["disabled", "not-installed"]);

/** `usage.plans` (§12 "Usage"): the latest reading of each of the user's apps' plan windows on this computer, as the
 *  Usage tab shows them. A source that can't answer is left out, never an error.
 *
 *  It covers THIS environment only: the readers read the apps installed here. Another's are its own `usage.plans`, asked for by its
 *  name (`computer`) through the one door; nothing here merges readings. */
export function usagePlansMethods(deps: { readers: PlanReaders; computer(): string; now?(): number }): Record<string, MethodHandler> {
  const M = USAGE_METHODS;
  return {
    [M.usagePlans.name]: handler(M.usagePlans, async ({ computer, opened }) => {
      namedHere(computer, deps.computer);
      if (opened === true) deps.readers.opened?.();
      deps.readers.readWaiting?.(opened === true);
      return planAnswer(deps);
    }),
  };
}

/** The windows running now: what anything that decides by a plan reads. A window that is over is not among them. */
export async function planReadings(deps: { readers: PlanReaders; computer(): string; now?(): number }): Promise<WirePlanReading[]> {
  return (await planAnswer(deps)).readings;
}

/** `usage.plans`' answer: the windows running now and, apart from them for the pages that show plans, the last known ones
 *  that are over, the sources never read and those that wait for something. Each of the three is absent when there are none. */
async function planAnswer(deps: { readers: PlanReaders; computer(): string; now?(): number }): Promise<{ readings: WirePlanReading[]; last?: WirePlanReading[]; unread?: string[]; waits?: WirePlanWait[] }> {
  const now = deps.now ?? (() => Date.now());
  const computer = deps.computer();
  // Each at the service's own pace (its throttle and its kept readings): asking never runs an app every time.
  const read = await Promise.all(deps.readers.planSources().map((id) => deps.readers.sourcePlan(id).catch(() => undefined)));
  const readings: WirePlanReading[] = [];
  const last: WirePlanReading[] = [];
  const unread: string[] = [];
  for (const r of read) {
    if (r === undefined || NOT_HERE.has(r.source)) continue;
    if (r.source === "none" || r.windows.length === 0) { unread.push(r.provider); continue; }
    const readAt = r.at ?? now();
    for (const w of r.windows) {
      // Only a window still current: one whose reset has passed, or that was read longer ago than it lasts, describes
      // a window that is over, so it is told apart rather than as now (the reader's verdict, and again at this
      // moment, since a kept reading ages).
      const over = w.stale || staleness(readAt, w.windowMinutes, w.resetsAt, now()).stale;
      // Without a time of its own nobody can say when it was so: that one is left out.
      if (over && r.at === undefined) continue;
      (over ? last : readings).push({
        source: r.provider,
        computer,
        plan: (r.planType ?? r.provider).slice(0, 128),
        window: (w.windowKey ?? planWindowKey(w)).slice(0, 32),
        usedPercent: Math.min(1000, Math.max(0, w.usedPercent)),
        ...(w.resetsAt === undefined ? {} : { resetsAt: Math.max(0, Math.round(w.resetsAt)) }),
        readAt: Math.max(0, Math.round(readAt)),
        ...(r.note === undefined ? {} : { note: r.note.slice(0, 200) }),
      });
    }
  }
  const waits = (deps.readers.waits?.() ?? []).map((w): WirePlanWait => ({ source: w.source, computer, why: w.why, ...(w.nextAt === undefined ? {} : { nextAt: Math.max(0, Math.round(w.nextAt)) }) }));
  return { readings, ...(last.length === 0 ? {} : { last }), ...(unread.length === 0 ? {} : { unread }), ...(waits.length === 0 ? {} : { waits }) };
}
