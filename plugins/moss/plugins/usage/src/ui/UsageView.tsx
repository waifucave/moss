// The Usage section of Settings (spec §12): a `settings.section` entry. Over a period: the total, a chart of each
// day, a table grouped by source, model, bot or computer, and every plan reading. One series in the chart, so one
// hue and no legend; the table is the chart's numbers as text; plan states come with words, never colour alone.

import { ownTimeZone } from "@waifucave/moss-plugin-sdk/own-day";
import { FadingText, MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { Fragment, useState, type ReactElement } from "react";
import {
  breakdown,
  compactCount,
  costBasis,
  costName,
  costWords,
  dayBars,
  formatCost,
  groupTitle,
  namedCost,
  planRows,
  quietRows,
  rangeOf,
  RANGES,
  speedWords,
  tokensOf,
  totals,
  type BreakdownRow,
  type GroupBy,
  type Metric,
  type PlanLevel,
  type UsageApi,
  type UsageGroup,
  type UsageRange,
} from "../model/usage";
import { isEnglish, language, t } from "../strings";
import { useUsageRead } from "./data";
import { useUsageStyles } from "./styles";

const GROUPINGS: readonly GroupBy[] = ["source", "model", "bot", "session", "computer"];
const METRICS: readonly Metric[] = ["cost", "tokens"];

export interface UsageViewProps {
  api: UsageApi;
  now?: () => number;
  range?: UsageRange;
  metric?: Metric;
  by?: GroupBy;
  /** Whose days the chart shows; without it, those of the computer the page is on. */
  timeZone?: string;
  /** The gallery's: a day shown as under the pointer, by its index from the oldest. */
  hoveredDay?: number;
}

function Segments<T extends string>({ label, values, value, title, onChange }: { label: string; values: readonly T[]; value: T; title: (v: T) => string; onChange: (v: T) => void }): ReactElement {
  return (
    <div className="cl-usage__filter">
      <span className="cl-usage__filter-label" aria-hidden="true">{label}</span>
      <div className="cl-usage__segments" role="group" aria-label={label}>
        {values.map((v) => (
          <button key={v} type="button" aria-pressed={v === value} onClick={() => onChange(v)}>
            {title(v)}
          </button>
        ))}
      </div>
    </div>
  );
}

/** A small mark beside a plan's words when it nears or reaches its limit: the words say it, the mark backs them. */
function LevelGlyph({ level }: { level: PlanLevel }): ReactElement | null {
  if (level === "ok") return null;
  return <MossIcon name={level === "out" ? "slash-circle" : "warning"} size={12} />;
}

/** A day (`DayBar.at`) as the user's language writes it short ("Oct 29", "29 oct.", "10月29日"); English as drawn. */
function shortDate(at: number): string {
  const d = new Date(at);
  if (isEnglish()) return `${d.toLocaleString("en-US", { month: "short", timeZone: "UTC" })} ${d.getUTCDate()}`;
  try {
    return d.toLocaleDateString(language(), { month: "short", day: "numeric", timeZone: "UTC" });
  } catch {
    return `${d.toLocaleString("en-US", { month: "short", timeZone: "UTC" })} ${d.getUTCDate()}`;
  }
}

const OWN = " own";
/** A bot's own work and service charges are part of the parent total. */
const partRow = (row: BreakdownRow, own: UsageGroup, metric: Metric): BreakdownRow => {
  const value = (g: { inputTokens: number; outputTokens: number; costUsd?: number }): number => (metric === "cost" ? g.costUsd ?? 0 : g.inputTokens + g.outputTokens);
  return { key: `${row.key} ${own.key}${OWN}`, title: own.key === "own" ? t("moss.usage.own") : groupTitle(own.key, "kind"), inputTokens: own.inputTokens, outputTokens: own.outputTokens, costUsd: own.costUsd, reportedUsd: own.reportedUsd, inPlan: own.inPlan, share: value(row) > 0 ? row.share * value(own) / value(row) : 0 };
};

/** A single service may have both a receipt and uses with no price. */
function parts(row: BreakdownRow, details: UsageGroup[], metric: Metric): BreakdownRow[] {
  const result = new Map<string, BreakdownRow>();
  for (const part of details) {
    const key = part.key.replace(/^unpriced:/, "service:");
    const before = result.get(key);
    if (!before) result.set(key, partRow(row, part, metric));
    else {
      const sum = totals([before, part]);
      result.set(key, { ...partRow(row, { key, ...sum }, metric), partlyPriced: sum.partlyPriced });
    }
  }
  return [...result.values()];
}

export function UsageView(props: UsageViewProps): ReactElement {
  useUsageStyles();
  const { api, now = Date.now } = props;
  const [range, setRange] = useState<UsageRange>(props.range ?? "week");
  const [metric, setMetric] = useState<Metric>(props.metric ?? "cost");
  const [by, setBy] = useState<GroupBy>(props.by ?? "source");
  const [hovered, setHovered] = useState<number | null>(props.hoveredDay ?? null);

  const state = useUsageRead(
    api,
    async (a, opened) => {
      const at = now();
      const timeZone = props.timeZone ?? ownTimeZone();
      const period = rangeOf(range, at);
      const [days, groups, models, plans] = await Promise.all([a.summary({ ...period, groupBy: "day", timeZone }), a.summary({ ...period, groupBy: by }), by === "model" ? undefined : a.summary({ ...period, groupBy: "model" }), a.plans(opened)]);
      const own = new Map<string, UsageGroup[]>();
      if (by === "bot" || by === "session") {
        // Either metric can be selected without a new read. Fetch details only for the rows that can appear.
        const shown = new Set(METRICS.flatMap((m) => breakdown(groups, by, m).map((g) => g.key)));
        await Promise.all(groups.filter((g) => g.key !== "-" && shown.has(g.key)).map(async (g) => {
          const kinds = await a.summary({ ...period, groupBy: "kind", [by]: g.key }).catch(() => []);
          own.set(g.key, kinds.filter((k) => (by === "bot" && k.key === "own") || /^(service|unpriced):/.test(k.key)));
        }));
      }
      return { days, groups, models: models ?? groups, plans, period, at, timeZone, own };
    },
    `${range}:${by}`,
  );

  const filters = (
    <div className="cl-usage__filters">
      <Segments label={t("moss.usage.rangeLabel")} values={RANGES} value={range} title={(r) => t(`moss.usage.range.${r}`)} onChange={setRange} />
      <Segments label={t("moss.usage.metricLabel")} values={METRICS} value={metric} title={(m) => t(`moss.usage.metric.${m}`)} onChange={setMetric} />
      <Segments label={t("moss.usage.byLabel")} values={GROUPINGS} value={by} title={(b) => t(`moss.usage.by.${b}`)} onChange={setBy} />
    </div>
  );

  if (!state.data) {
    return (
      <div className="cl-usage">
        {filters}
        <p className="cl-usage__empty">{t(state.error ? "moss.usage.failed" : "moss.usage.loading")}</p>
      </div>
    );
  }

  const { days, groups, models, plans, period, at, timeZone, own } = state.data;
  // By model, whatever the table is by: a model has a price or none, so only these say whether the sum is all of it.
  const sum = totals(models);
  // Where all of it was free, or came with a plan, the cost draws an empty chart and shares of 0: how much was used says something.
  const drawn: Metric = metric === "cost" && (sum.costUsd === 0 || sum.inPlan === true) ? "tokens" : metric;
  const bars = dayBars(days, period.from, period.to, drawn, timeZone);
  const max = Math.max(...bars.map((b) => b.value), 0);
  const rows = breakdown(groups, by, drawn);
  const plansShown = planRows(plans.readings, at);
  const quiet = quietRows(plans, at, timeZone);
  // One name stands over the chart and the column where all of it is of one kind; else each amount we reckoned says so beside it.
  const basis = costBasis(sum);
  const besides = (g: { costUsd?: number; reportedUsd?: number }): string | undefined => {
    const own = basis === "partly" ? costBasis(g) : undefined;
    return own === "estimated" ? t("moss.usage.estimated") : own === "partly" ? t("moss.usage.partlyEstimated") : undefined;
  };
  const perDay = t(drawn === "cost" && basis === "estimated" ? "moss.usage.perDay.estimatedCost" : `moss.usage.perDay.${drawn}`);
  const amount = (b: (typeof bars)[number]) => (drawn === "tokens" ? t("moss.usage.tokens", { count: compactCount(b.value) }) : days.some((d) => d.key === b.key) ? [costWords(b), besides(b)].filter(Boolean).join(" · ") : formatCost(0));
  const hero = metric === "cost" ? costWords(sum) : t("moss.usage.tokens", { count: compactCount(sum.inputTokens + sum.outputTokens) });

  return (
    <div className="cl-usage">
      {filters}
      {state.error && <p role="status" className="cl-usage__muted">{t("moss.usage.stale")}</p>}

      {groups.length === 0 ? null : <div className="cl-usage__totals">
        <span className="cl-usage__hero">{hero}</span>
        <span className="cl-usage__muted">
          {metric === "cost" && basis !== undefined ? `${costName(basis)} · ` : ""}{t("moss.usage.totalIn", { count: compactCount(sum.inputTokens) })} · {t("moss.usage.totalOut", { count: compactCount(sum.outputTokens) })}
          {metric === "tokens" && (sum.costUsd !== undefined || sum.inPlan === true) ? ` · ${namedCost(sum)}` : ""}
        </span>
        {metric === "cost" && sum.partlyPriced ? <span className="cl-usage__muted">{t("moss.usage.partlyPriced")}</span> : null}
      </div>}

      {groups.length === 0 ? (
        <p className="cl-usage__empty">{t("moss.usage.none")}</p>
      ) : (
        <>
          <section className="cl-usage__chart" aria-label={perDay}>
            <h4 className="cl-usage__subhead">{perDay}</h4>
            <div className="cl-usage__plot" role="list" onMouseLeave={() => setHovered(null)}>
              {bars.map((bar, i) => {
                const words = t("moss.usage.dayTip", { date: shortDate(bar.at), amount: amount(bar) });
                return (
                  <div key={bar.key} className="cl-usage__day" role="listitem" aria-label={words} data-hovered={hovered === i || undefined} onMouseEnter={() => setHovered(i)}>
                    <span style={{ height: max > 0 && bar.value > 0 ? `max(${(bar.value / max) * 100}%, 2px)` : 0 }} />
                  </div>
                );
              })}
              {hovered !== null && bars[hovered] ? (
                <div className="cl-usage__tip" style={{ left: `${((hovered + 0.5) / bars.length) * 100}%` }}>
                  {t("moss.usage.dayTip", { date: shortDate(bars[hovered]!.at), amount: amount(bars[hovered]!) })}
                </div>
              ) : null}
            </div>
            <div className="cl-usage__axis" aria-hidden="true">
              <span>{bars[0] ? shortDate(bars[0].at) : ""}</span>
              <span>{bars.length > 1 ? shortDate(bars[bars.length - 1]!.at) : ""}</span>
            </div>
          </section>

          <section aria-label={t(`moss.usage.by.${by}`)}>
            <table className="cl-usage__table">
              <thead>
                <tr>
                  <th scope="col">{t(`moss.usage.by.${by}`)}</th>
                  <th scope="col">{t("moss.usage.column.input")}</th>
                  <th scope="col">{t("moss.usage.column.output")}</th>
                  <th scope="col">{t(basis === "estimated" ? "moss.usage.estimatedCost" : "moss.usage.column.cost")}</th>
                  <th scope="col">{t("moss.usage.column.share")}</th>
                </tr>
              </thead>
              <tbody>
                {rows.flatMap((row) => [row, ...parts(row, own.get(row.key) ?? [], drawn)]).map((row) => (
                  <Fragment key={row.key}>
                  <tr data-own={row.key.endsWith(OWN) || undefined}>
                    <td title={row.title}><FadingText text={row.title} /></td>
                    <td>{tokensOf(row) === 0 ? "—" : compactCount(row.inputTokens)}</td>
                    <td>{tokensOf(row) === 0 ? "—" : compactCount(row.outputTokens)}</td>
                    <td>{costWords(row)}{row.partlyPriced ? " + ?" : ""}{besides(row) === undefined ? null : <span className="cl-usage__basis">{besides(row)}</span>}</td>
                    {(drawn === "cost" && row.costUsd === undefined || drawn === "tokens" && !tokensOf(row)) ? <td>—</td> : <td>
                      <span className="cl-usage__share" aria-hidden="true">
                        <span style={{ width: `${row.share * 100}%` }} />
                      </span>
                      {Math.round(row.share * 100)}%
                    </td>}
                  </tr>
                  {row.speed === undefined ? null : <tr data-speed><td colSpan={5} title={t("moss.usage.speedTip")}>{speedWords(row.speed)}</td></tr>}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </section>
        </>
      )}

      <section aria-label={t("moss.usage.plans")}>
        <h4 className="cl-usage__subhead">{t("moss.usage.plans")}</h4>
        {plansShown.length + quiet.length === 0 ? <p className="cl-usage__empty">{t("moss.usage.noPlans")}</p> : null}
        <div className="cl-usage__plans">
          {plansShown.map((row) => (
            <div key={row.id} className="cl-usage__plan" data-stale={row.stale || undefined}>
              <span>
                {row.title} <span className="cl-usage__muted">· {row.side}</span>
              </span>
              <span className="cl-usage__status">
                <LevelGlyph level={row.level} />
                {row.status}
              </span>
              <span className="cl-usage__meter" data-level={row.level} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(row.fraction * 100)} aria-label={`${row.title}, ${row.side}`}>
                <span style={{ width: `${row.fraction * 100}%` }} />
              </span>
              {row.detail ? <span className="cl-usage__muted">{row.detail}</span> : null}
              {row.note ? <span className="cl-usage__muted" data-plan-note>{row.note}</span> : null}
            </div>
          ))}
          {quiet.map((row) => (
            <div key={row.id} className="cl-usage__plan" data-stale="true" data-quiet="true">
              <span>
                {row.title}{row.side === undefined ? null : <> <span className="cl-usage__muted">· {row.side}</span></>}
              </span>
              {row.status === undefined ? null : <span className="cl-usage__status">{row.status}</span>}
              {row.waits === undefined ? null : <span className="cl-usage__muted" data-plan-note>{row.waits}</span>}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
