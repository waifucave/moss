// The usage views' model (spec §12 "Usage tracking"): plan readings and usage totals as the Usage section of
// Settings shows them. The data is `usage.read`'s, mirrored here from lane B's protocol
// (`packages/protocol/src/usage.ts` on `lane/b-m0`) until #157 merges and the parts import it. Pure: every function
// takes `now`, and nothing here reads a clock, a file or the network.

import { ownDays } from "@waifucave/moss-plugin-sdk/own-day";
import { english, isEnglish, language, t } from "../strings";

export const USAGE_SOURCES = ["moss", "moss-cloud", "codex", "claude-code", "opencode", "antigravity"] as const;
export type UsageSource = (typeof USAGE_SOURCES)[number];

export interface UsageRow {
  id: string;
  computer: string;
  source: UsageSource;
  at: number;
  provider?: string;
  model?: string;
  bot?: string;
  session?: string;
  /** What a bot did by itself. */
  kind?: "own";
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  /** Absent for a subscription or an unpriced model. */
  costUsd?: number;
  /** The part of it the provider or the program itself reported. */
  reportedUsd?: number;
  /** Without a cost because it comes with a plan the person has. */
  inPlan?: true;
}

/** A plan reading from one of the user's own apps, by its own install. */
export interface PlanReading {
  /** A `usage.sources` entry's id: the five named above, or any a plugin brings. */
  source: UsageSource | (string & {});
  computer: string;
  plan: string;
  /** The window's name as the engine gives it: `five_hour`, `weekly`, `weekly_scoped:opus`, `other@1440`… */
  window: string;
  /** 0 to 100, over 100 when the app lets the user run past it. */
  usedPercent: number;
  resetsAt?: number;
  readAt: number;
  /** The source's one sentence about it ("Today’s share is smaller…"). */
  note?: string;
}

/** An app with nothing new to show, and why: macOS still has to ask about it before its first start, or it ran out of time again and again and is
 *  asked again at `nextAt`. */
export interface PlanWait {
  source: string;
  computer: string;
  why: "not-opened" | "slow" | (string & {});
  nextAt?: number;
}

/** `usage.plans`' answer. An engine from before the last three gives none of them. */
export interface PlansRead {
  /** The windows running now. */
  readings: readonly PlanReading[];
  /** The last known windows that are over: how full each was when it was read. */
  last?: readonly PlanReading[];
  /** The apps that are here and whose plan was never read. */
  unread?: readonly string[];
  /** The apps that wait for something; one never read is in `unread` too. */
  waits?: readonly PlanWait[];
}

export type GroupBy = "source" | "model" | "bot" | "computer" | "day" | "session" | "kind";

export interface UsageGroup {
  /** The group's key; `day` is the date in the question's `timeZone` (`2026-11-05`); a row with no bot or session groups under `-`. */
  key: string;
  inputTokens: number;
  outputTokens: number;
  costUsd?: number;
  /** The part of it that was reported; the rest, all of it without this, was reckoned from a price list. */
  reportedUsd?: number;
  /** No price is missing: what has no cost here comes with a plan, and nothing was paid for. */
  inPlan?: true;
  /** By model: how fast it usually answers the bots. An engine from before it gives none. */
  speed?: UsualSpeed;
}

/** The medians of the last four weeks, whatever the period shown, and how many answers they rest on. */
export interface UsualSpeed {
  tokensPerSecond?: number;
  firstWordMs?: number;
  answers: number;
}

/** `usage.read`, as lane B's plugin API gives it (`UsageApi`). */
export interface UsageApi {
  rows(query: { since: number; until?: number; computer?: string; source?: UsageSource; bot?: string; session?: string; cursor?: string; limit?: number }): Promise<{ rows: UsageRow[]; next?: string }>;
  /** `opened`: the person opened the page just now, so an app left alone for its time-outs is asked at once. */
  plans(opened?: boolean): Promise<PlansRead>;
  summary(query: { from: number; to: number; groupBy: GroupBy; bot?: string; session?: string; timeZone?: string }): Promise<UsageGroup[]>;
  /** New rows arrived; views re-read from `since`. */
  watch(listener: (since: number) => void): () => void;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export function sourceTitle(source: string): string {
  if (source === "private-chats") return t("moss.usage.source.private-chats");
  return USAGE_SOURCES.includes(source as UsageSource) ? t(`moss.usage.source.${source}`) : source;
}

/** 950, 1.2k, 34k, 1.2M, 3.4B: tokens as the eye reads them. */
export function compactCount(n: number): string {
  const v = Math.max(0, Math.round(n));
  // Another language takes its own compact forms (German "1234" as "1234", Japanese "1.2万"), cut down, never up.
  if (!isEnglish()) return numberFormat(language(), { notation: "compact", maximumFractionDigits: 1, roundingMode: "trunc" }).format(v);
  if (v < 1000) return String(v);
  const units: [number, string][] = [
    [1e9, "B"],
    [1e6, "M"],
    [1e3, "k"],
  ];
  for (const [size, unit] of units) {
    if (v >= size) {
      const x = v / size;
      const text = x < 10 ? (Math.floor(x * 10) / 10).toFixed(1).replace(/\.0$/, "") : String(Math.floor(x));
      // 999.95k reads as 999k, never 1000k.
      return `${text}${unit}`;
    }
  }
  return String(v);
}

/** $0.42, <$0.01, $12.30, $1,234: never more digits than the figure is worth; in the user's language's own
 *  currency format (US dollars, which is what the providers price in). */
export function formatCost(usd: number | undefined): string {
  if (usd === undefined) return t("moss.usage.unpriced");
  const money = (value: number, digits: number) => numberFormat(isEnglish() ? "en-US" : language(), { style: "currency", currency: "USD", minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
  if (usd === 0) return money(0, 0);
  if (usd < 0.01) return `<${money(0.01, 2)}`;
  if (usd < 1000) return money(usd, 2);
  return money(Math.round(usd), 0);
}

/** What some use cost: a sum, "Free" where there was use and it cost nothing, "In your plan" where nobody bills it, "not priced" where nobody knows. */
export function costWords(g: { inputTokens: number; outputTokens: number; costUsd?: number; inPlan?: true }): string {
  if (g.costUsd === undefined && g.inPlan === true) return t("moss.usage.inPlan");
  return g.costUsd === 0 && tokensOf(g) > 0 ? t("moss.usage.free") : formatCost(g.costUsd);
}

/** Whose figure a cost is: ours alone, the provider's own, or some of each. None where nothing was paid, or nobody knows. */
export type CostBasis = "estimated" | "partly" | "reported";
export function costBasis(g: { costUsd?: number; reportedUsd?: number }): CostBasis | undefined {
  if (!g.costUsd) return undefined;
  const reported = g.reportedUsd ?? 0;
  return reported >= g.costUsd - 1e-9 ? "reported" : reported > 0 ? "partly" : "estimated";
}

/** What a cost is called: "Estimated cost", "Partly estimated", or "Cost" for one the provider reported. */
export const costName = (basis: CostBasis | undefined): string =>
  t(basis === "estimated" ? "moss.usage.estimatedCost" : basis === "partly" ? "moss.usage.partlyEstimated" : "moss.usage.metric.cost");

/** A sum that stands alone with its name: "Estimated cost $3.40", "$3.40, partly estimated"; a reported one is the sum. */
export function namedCost(g: { inputTokens: number; outputTokens: number; costUsd?: number; reportedUsd?: number; inPlan?: true }): string {
  const cost = costWords(g), basis = costBasis(g);
  return basis === "estimated" ? t("moss.usage.costEstimated", { cost }) : basis === "partly" ? t("moss.usage.costPartly", { cost }) : cost;
}

/** "62 tokens a second · first word after 1.4 s · 120 answers"; without a speed, or a wait, what there is. */
export function speedWords(s: UsualSpeed): string {
  // One digit after the point where the figure is small, none where it is worth nothing.
  const amount = (n: number) => numberFormat(isEnglish() ? "en-US" : language(), { maximumFractionDigits: n < 10 ? 1 : 0 }).format(n);
  const speed = s.tokensPerSecond, wait = s.firstWordMs;
  return [
    ...(speed === undefined ? [] : [t("moss.usage.speed", { count: speed, amount: amount(speed) })]),
    ...(wait === undefined ? [] : [t("moss.usage.firstWord", { seconds: amount(Math.max(100, wait) / 1000) })]),
    t("moss.usage.answers", { count: s.answers, amount: amount(s.answers) }),
  ].join(" · ");
}

const formats = new Map<string, Intl.NumberFormat>();

/** One formatter per language and options, made once; an unknown language falls back to English. */
function numberFormat(lang: string, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = `${lang} ${JSON.stringify(options)}`;
  let f = formats.get(key);
  if (!f) {
    try {
      f = new Intl.NumberFormat(lang, options);
    } catch {
      f = new Intl.NumberFormat("en-US", options);
    }
    formats.set(key, f);
  }
  return f;
}

/** How full a plan is, as a state with words (never colour alone): within it, nearing the limit, at it. */
export type PlanLevel = "ok" | "near" | "high" | "out";

export function planLevel(usedPercent: number): PlanLevel {
  if (usedPercent >= 100) return "out";
  if (usedPercent >= 90) return "high";
  if (usedPercent >= 75) return "near";
  return "ok";
}

/** A reading older than this is shown quieter, with its age. */
export const STALE_AFTER = 6 * HOUR;
/** Plans are read every half hour and whenever somebody looks: an older reading is the last known one, and says its age. */
export const AGED_AFTER = HOUR;

export function windowTitle(window: string): string {
  const w = window.toLowerCase();
  // A window of another length, or of a group the source names ("other@1440", "other:everyone, this month").
  const other = /^other(?:@(\d+))?(?::(.+))?$/.exec(w);
  if (other?.[2] !== undefined) return other[2].replace(/^./, (c) => c.toUpperCase());
  if (other?.[1] === "1440") return t("moss.usage.window.daily");
  // A model family's or a group's own window names it: "weekly_scoped:opus", "five_hour:gemini".
  const scoped = /^([a-z_]+):(.+)$/.exec(w);
  if (scoped !== null) return `${windowTitle(scoped[1]!)} · ${scoped[2]!.replace(/^./, (c) => c.toUpperCase())}`;
  if (w === "five_hour") return t("moss.usage.window.hours", { count: 5 });
  if (w === "weekly_scoped") return t("moss.usage.window.weekly");
  if (/^\d+h$/.test(w)) return t("moss.usage.window.hours", { count: Number(w.slice(0, -1)) });
  if (w === "weekly" || w === "7d" || w === "week") return t("moss.usage.window.weekly");
  if (w === "daily" || w === "1d" || w === "day") return t("moss.usage.window.daily");
  if (w === "monthly" || w === "30d" || w === "month") return t("moss.usage.window.monthly");
  return window;
}

/** "in 2 h 14 min", "in 3 days", "tomorrow at 09:00" would need a locale clock; this keeps to the relative. */
export function inWords(at: number, now: number): string {
  const ms = Math.max(0, at - now);
  const minutes = Math.ceil(ms / MINUTE);
  if (minutes < 60) return t("moss.usage.inMinutes", { count: Math.max(1, minutes) });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const rest = minutes - hours * 60;
    return rest === 0 ? t("moss.usage.inHours", { count: hours }) : t("moss.usage.inHoursMinutes", { hours, minutes: rest });
  }
  return t("moss.usage.inDays", { count: Math.round(hours / 24) });
}

export function agoWords(at: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - at) / MINUTE);
  if (minutes < 1) return t("moss.usage.justNow");
  if (minutes < 60) return t("moss.usage.minutesAgo", { count: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t("moss.usage.hoursAgo", { count: hours });
  return t("moss.usage.daysAgo", { count: Math.floor(hours / 24) });
}

/** "Codex · Pro"; the app's name alone where it names no plan (the engine then gives the app's own id). */
const planTitle = (r: PlanReading): string =>
  r.plan === "" || r.plan.toLowerCase() === r.source.toLowerCase() ? sourceTitle(r.source) : `${sourceTitle(r.source)} · ${r.plan.replace(/^./, (c) => c.toUpperCase())}`;

export interface PlanRow {
  id: string;
  /** "Codex · Pro". */
  title: string;
  /** "5-hour", and the computer when the readings come from more than one. */
  side: string;
  /** 0 to 1 for the bar; a plan past its limit fills it. */
  fraction: number;
  level: PlanLevel;
  /** "62% used". */
  status: string;
  /** "Resets in 2 h 14 min", with "Read 3 h ago" after it for the last known one, or that alone for a stale one. */
  detail: string | null;
  /** The source's own sentence, where it has one. */
  note?: string;
  stale: boolean;
  /** The last known one, older than a plan is usually read: `detail` holds its age. */
  aged: boolean;
  /** What everybody together uses (`other:everyone, …`, for whoever runs the service), not what the person has. */
  everyone: boolean;
}

/** The plans, the fullest first; everybody's after the person's own, a stale reading after the fresh ones. */
export function planRows(readings: readonly PlanReading[], now: number): PlanRow[] {
  const computers = new Set(readings.map((r) => r.computer));
  const rows = readings.map((r): PlanRow => {
    const stale = now - r.readAt > STALE_AFTER;
    const level = planLevel(r.usedPercent);
    const used = Math.round(r.usedPercent);
    const status = level === "out" ? t("moss.usage.limitReached") : t("moss.usage.used", { percent: used });
    const read = now - r.readAt > AGED_AFTER ? t("moss.usage.read", { ago: agoWords(r.readAt, now) }) : null;
    const resets = !stale && r.resetsAt !== undefined && r.resetsAt > now ? t("moss.usage.resets", { when: inWords(r.resetsAt, now) }) : null;
    const detail = [resets, read].filter((w) => w !== null).join(" · ") || null;
    return {
      id: `${r.computer}:${r.source}:${r.plan}:${r.window}`,
      title: planTitle(r),
      side: computers.size > 1 ? `${windowTitle(r.window)} · ${r.computer}` : windowTitle(r.window),
      fraction: Math.min(1, Math.max(0, r.usedPercent / 100)),
      level,
      status,
      detail,
      // (A source says its sentence in English; the one the bundled sources have is told in the window's language.)
      ...(r.note !== undefined && !stale ? { note: r.note === english("moss.usage.smallerShare") ? t("moss.usage.smallerShare") : r.note } : {}),
      stale,
      aged: read !== null,
      everyone: /^other:everyone\b/i.test(r.window),
    };
  });
  return rows.sort((a, b) => Number(a.stale) - Number(b.stale) || Number(a.everyone) - Number(b.everyone) || b.fraction - a.fraction || a.title.localeCompare(b.title));
}

/** A line without a bar, under the plans: a window that is over, as it was last read, or an app never read. */
export interface QuietRow {
  id: string;
  title: string;
  side?: string;
  /** "80% at 23:10", "Not read yet"; none for an app that waits, whose sentence says it all. */
  status?: string;
  /** What an app waits for, as a sentence under its name. */
  waits?: string;
}

/** What an app waits for, in words; none for a reason this page doesn't know. */
function waitWords(w: PlanWait, now: number): string | undefined {
  const name = sourceTitle(w.source);
  if (w.why === "not-opened") return t("moss.usage.notOpened", { name, computer: w.computer });
  return w.why === "slow" && w.nextAt !== undefined ? t("moss.usage.slow", { name, when: inWords(w.nextAt, now) }) : undefined;
}

/** When something was read, as the user's language writes it: the time, and the day before it when it was not today. The
 *  two are put together here: systems join a date and a time each in its own way ("Nov 4, 23:20", "Nov 4 at 23:20"). */
function clockWords(at: number, now: number, timeZone?: string): { today: boolean; time: string } {
  const zone = timeZone === undefined ? {} : { timeZone };
  const day = (ms: number) => new Date(ms).toLocaleDateString("en-CA", zone);
  const today = day(at) === day(now);
  const words = (lang: string) => {
    const time = new Date(at).toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit", hourCycle: "h23", ...zone });
    return today ? time : `${new Date(at).toLocaleDateString(lang, { month: "short", day: "numeric", ...zone })}${lang === "en-US" ? "," : ""} ${time}`;
  };
  try {
    return { today, time: words(isEnglish() ? "en-US" : language()) };
  } catch {
    return { today, time: words("en-US") };
  }
}

/** What there is to say beside the running windows, the latest read first, then the apps that wait for something and those never read, one line each. */
export function quietRows(plans: PlansRead, now: number, timeZone?: string): QuietRow[] {
  const last = [...(plans.last ?? [])].sort((a, b) => b.readAt - a.readAt);
  const computers = new Set([...plans.readings, ...last].map((r) => r.computer));
  const rows = last.map((r): QuietRow => {
    const { today, time } = clockWords(r.readAt, now, timeZone);
    const percent = Math.round(r.usedPercent);
    return {
      id: `last:${r.computer}:${r.source}:${r.plan}:${r.window}`,
      title: planTitle(r),
      side: computers.size > 1 ? `${windowTitle(r.window)} · ${r.computer}` : windowTitle(r.window),
      status: today ? t("moss.usage.lastAt", { percent, time }) : t("moss.usage.lastOn", { percent, time }),
    };
  });
  const waiting = (plans.waits ?? []).flatMap((w): (QuietRow & { source: string })[] => {
    const waits = waitWords(w, now);
    return waits === undefined ? [] : [{ source: w.source, id: `waits:${w.source}`, title: sourceTitle(w.source), waits }];
  });
  // Nothing read at all is one line for all of them, the page's own.
  if (plans.readings.length === 0 && last.length === 0 && waiting.length === 0) return [];
  return [...rows, ...waiting.map(({ source: _, ...row }) => row), ...(plans.unread ?? []).filter((source) => !waiting.some((w) => w.source === source)).map((source): QuietRow => ({ id: `unread:${source}`, title: sourceTitle(source), status: t("moss.usage.unread") }))];
}

export type UsageRange = "day" | "week" | "month" | "all";
export const RANGES: readonly UsageRange[] = ["day", "week", "month", "all"];

/** The period a range covers, ending now. "All" starts at the first row the core keeps (from 0). */
export function rangeOf(range: UsageRange, now: number): { from: number; to: number } {
  const span = range === "day" ? DAY : range === "week" ? 7 * DAY : range === "month" ? 30 * DAY : now;
  return { from: Math.max(0, now - span), to: now };
}

export type Metric = "cost" | "tokens";

export function tokensOf(g: { inputTokens: number; outputTokens: number }): number {
  return g.inputTokens + g.outputTokens;
}

export interface UsageTotals {
  inputTokens: number;
  outputTokens: number;
  /** Absent when no group was priced, or only free ones beside others without a price. */
  costUsd?: number;
  /** The reported part of it. */
  reportedUsd?: number;
  /** Nothing was paid for, and what has no cost comes with a plan. */
  inPlan?: true;
  /** Some groups cost something and some have no price: the cost is a floor. */
  partlyPriced: boolean;
}

export function totals(groups: readonly UsageGroup[]): UsageTotals {
  let inputTokens = 0;
  let outputTokens = 0;
  let cost: number | undefined;
  let reported: number | undefined;
  let unpriced = 0;
  let planned = 0;
  for (const g of groups) {
    inputTokens += g.inputTokens;
    outputTokens += g.outputTokens;
    if (g.costUsd === undefined) g.inPlan === true ? planned++ : unpriced++;
    else cost = (cost ?? 0) + g.costUsd;
    if (g.reportedUsd !== undefined) reported = (reported ?? 0) + g.reportedUsd;
  }
  if (cost === 0 && unpriced + planned > 0) cost = undefined;
  return { inputTokens, outputTokens, costUsd: cost, ...(cost === undefined || reported === undefined ? {} : { reportedUsd: reported }), ...(cost === undefined && planned > 0 && unpriced === 0 ? { inPlan: true as const } : {}), partlyPriced: cost !== undefined && unpriced > 0 };
}

export interface DayBar {
  /** The person's own date (`2026-12-25`), as the engine grouped it. */
  key: string;
  /** That date at midnight UTC: to be written with UTC, whatever the zone. */
  at: number;
  value: number;
  inputTokens: number;
  outputTokens: number;
  costUsd?: number;
  reportedUsd?: number;
  inPlan?: true;
}

/** Every day of the person's own (`timeZone`, the one the groups were asked for) from `from` to `to`, a day with no rows at 0: the chart's bars, oldest
 *  first. At most `maxDays`, the latest ones (an "all" range of years still draws a readable chart). */
export function dayBars(groups: readonly UsageGroup[], from: number, to: number, metric: Metric, timeZone: string, maxDays = 60): DayBar[] {
  const byKey = new Map(groups.map((g) => [g.key, g]));
  return ownDays(from, to, timeZone, maxDays).map((key) => {
    const g = byKey.get(key);
    const value = !g ? 0 : metric === "cost" ? (g.costUsd ?? 0) : tokensOf(g);
    return { key, at: Date.parse(key), value, inputTokens: g?.inputTokens ?? 0, outputTokens: g?.outputTokens ?? 0, costUsd: g?.costUsd, reportedUsd: g?.reportedUsd, inPlan: g?.inPlan };
  });
}

export interface BreakdownRow {
  key: string;
  title: string;
  inputTokens: number;
  outputTokens: number;
  costUsd?: number;
  reportedUsd?: number;
  inPlan?: true;
  partlyPriced?: boolean;
  speed?: UsualSpeed;
  /** Its share of the metric over the period, 0 to 1. */
  share: number;
}

/** A group's key as words: a source by its name, `-` as "no bot" or "no session", a model as it is. */
export function groupTitle(key: string, by: GroupBy): string {
  if (by === "source") return sourceTitle(key);
  if ((by === "model" || by === "kind") && /^(service|unpriced):/.test(key)) {
    const label = key.slice(key.indexOf(":") + 1);
    return label === "Voice" ? t("moss.usage.voice") : label;
  }
  if (key === "-") return t(by === "bot" ? "moss.usage.noBot" : by === "session" ? "moss.usage.noSession" : "moss.usage.unknown");
  return key;
}

/** The largest groups by the metric, the rest folded into "Other" past `limit`. */
export function breakdown(groups: readonly UsageGroup[], by: GroupBy, metric: Metric, limit = 8): BreakdownRow[] {
  const value = (g: UsageGroup) => (metric === "cost" ? (g.costUsd ?? 0) : tokensOf(g));
  const sorted = [...groups].sort((a, b) => value(b) - value(a) || tokensOf(b) - tokensOf(a) || a.key.localeCompare(b.key));
  const sum = sorted.reduce((s, g) => s + value(g), 0);
  const head = sorted.length > limit ? sorted.slice(0, limit - 1) : sorted;
  const tail = sorted.length > limit ? sorted.slice(limit - 1) : [];
  const rows = head.map((g): BreakdownRow => ({ key: g.key, title: groupTitle(g.key, by), inputTokens: g.inputTokens, outputTokens: g.outputTokens, costUsd: g.costUsd, reportedUsd: g.reportedUsd, inPlan: g.inPlan, ...(by === "model" && g.speed !== undefined ? { speed: g.speed } : {}), share: sum > 0 ? value(g) / sum : 0 }));
  if (tail.length > 0) {
    const rest = totals(tail);
    const v = tail.reduce((s, g) => s + value(g), 0);
    rows.push({ key: "\u0000other", title: t("moss.usage.other", { count: tail.length }), inputTokens: rest.inputTokens, outputTokens: rest.outputTokens, costUsd: rest.costUsd, reportedUsd: rest.reportedUsd, inPlan: rest.inPlan, share: sum > 0 ? v / sum : 0 });
  }
  return rows;
}
