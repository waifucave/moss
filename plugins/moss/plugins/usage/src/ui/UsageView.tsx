// The Usage section of Settings (spec §12): a `settings.section` entry. Over a period: the total, a chart of each
// day, a table grouped by source, model, bot or computer, and every plan reading. One series in the chart, so one
// hue and no legend; the table is the chart's numbers as text; plan states come with words, never colour alone.

import { ownTimeZone } from "@waifucave/moss-plugin-sdk/own-day";
import { FadingText, MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { useState, type ReactElement } from "react";
import {
  breakdown,
  compactCount,
  costWords,
  dayBars,
  formatCost,
  planRows,
  quietRows,
  rangeOf,
  RANGES,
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

const GROUPINGS: readonly GroupBy[] = ["source", "model", "bot", "computer"];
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
/** The part of a bot's row it did by itself, right under it. */
const ownRow = (row: BreakdownRow, own: UsageGroup, metric: Metric): BreakdownRow => {
  const value = (g: { inputTokens: number; outputTokens: number; costUsd?: number }): number => (metric === "cost" ? g.costUsd ?? 0 : g.inputTokens + g.outputTokens);
  return { key: `${row.key}${OWN}`, title: t("moss.usage.own"), inputTokens: own.inputTokens, outputTokens: own.outputTokens, costUsd: own.costUsd, share: value(row) > 0 ? row.share * value(own) / value(row) : 0 };
};

export function UsageView(props: UsageViewProps): ReactElement {
  useUsageStyles();
  const { api, now = Date.now } = props;
  const [range, setRange] = useState<UsageRange>(props.range ?? "week");
  const [metric, setMetric] = useState<Metric>(props.metric ?? "cost");
  const [by, setBy] = useState<GroupBy>(props.by ?? "source");
  const [hovered, setHovered] = useState<number | null>(props.hoveredDay ?? null);

  const state = useUsageRead(
    api,
    async (a) => {
      const at = now();
      const timeZone = props.timeZone ?? ownTimeZone();
      const period = rangeOf(range, at);
      const [days, groups, models, plans] = await Promise.all([a.summary({ ...period, groupBy: "day", timeZone }), a.summary({ ...period, groupBy: by }), by === "model" ? undefined : a.summary({ ...period, groupBy: "model" }), a.plans()]);
      // How much of each bot's was its own doing (its looks and what came of them), for the bots shown.
      const own = new Map<string, UsageGroup>();
      if (by === "bot") await Promise.all(groups.filter((g) => g.key !== "-").slice(0, 20).map(async (g) => {
        const mine = (await a.summary({ ...period, groupBy: "kind", bot: g.key }).catch(() => [])).find((k) => k.key === "own");
        if (mine !== undefined) own.set(g.key, mine);
      }));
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
  // Where all of it was free the cost draws an empty chart and shares of 0: how much was used says something.
  const drawn: Metric = metric === "cost" && sum.costUsd === 0 ? "tokens" : metric;
  const bars = dayBars(days, period.from, period.to, drawn, timeZone);
  const max = Math.max(...bars.map((b) => b.value), 0);
  const rows = breakdown(groups, by, drawn);
  const plansShown = planRows(plans.readings, at);
  const quiet = quietRows(plans, at, timeZone);
  const amount = (b: (typeof bars)[number]) => (drawn === "tokens" ? t("moss.usage.tokens", { count: compactCount(b.value) }) : tokensOf(b) === 0 ? formatCost(0) : costWords(b));
  const hero = metric === "cost" ? costWords(sum) : t("moss.usage.tokens", { count: compactCount(sum.inputTokens + sum.outputTokens) });

  return (
    <div className="cl-usage">
      {filters}

      {groups.length === 0 ? null : <div className="cl-usage__totals">
        <span className="cl-usage__hero">{hero}</span>
        <span className="cl-usage__muted">
          {t("moss.usage.totalIn", { count: compactCount(sum.inputTokens) })} · {t("moss.usage.totalOut", { count: compactCount(sum.outputTokens) })}
          {metric === "tokens" && sum.costUsd !== undefined ? ` · ${costWords(sum)}` : ""}
        </span>
        {metric === "cost" && sum.partlyPriced ? <span className="cl-usage__muted">{t("moss.usage.partlyPriced")}</span> : null}
      </div>}

      {groups.length === 0 ? (
        <p className="cl-usage__empty">{t("moss.usage.none")}</p>
      ) : (
        <>
          <section className="cl-usage__chart" aria-label={t(`moss.usage.perDay.${drawn}`)}>
            <h4 className="cl-usage__subhead">{t(`moss.usage.perDay.${drawn}`)}</h4>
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
                  <th scope="col">{t("moss.usage.column.cost")}</th>
                  <th scope="col">{t("moss.usage.column.share")}</th>
                </tr>
              </thead>
              <tbody>
                {rows.flatMap((row) => { const mine = own.get(row.key); return mine === undefined ? [row] : [row, ownRow(row, mine, drawn)]; }).map((row) => (
                  <tr key={row.key} data-own={row.key.endsWith(OWN) || undefined}>
                    <td title={row.title}><FadingText text={row.title} /></td>
                    <td>{compactCount(row.inputTokens)}</td>
                    <td>{compactCount(row.outputTokens)}</td>
                    <td>{costWords(row)}</td>
                    <td>
                      <span className="cl-usage__share" aria-hidden="true">
                        <span style={{ width: `${row.share * 100}%` }} />
                      </span>
                      {Math.round(row.share * 100)}%
                    </td>
                  </tr>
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
              <span className="cl-usage__status">{row.status}</span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
