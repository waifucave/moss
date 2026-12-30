// Pure formatting. Absolute times only, so nothing on screen ticks by itself: the host re-renders
// with a new `now` when a relative phrase ("in 9 min") must move.
import { S } from "./strings";
import type { ConversationFormat, SharedTime } from "./types";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** One formatter per locale, time zone and options, kept: making one costs far more than using it, and the timeline
 *  reads every message's day on each draw (4 ms a draw at 135 messages when each made its own). */
const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(locale: string | undefined, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale ?? ""}\u0000${JSON.stringify(options)}`;
  let f = formatters.get(key);
  if (f === undefined) {
    if (formatters.size > 64) formatters.clear();
    f = new Intl.DateTimeFormat(locale, options);
    formatters.set(key, f);
  }
  return f;
}

function dateParts(at: SharedTime, format: ConversationFormat): { y: number; m: number; d: number } {
  const parts = formatter("en-CA", {
    timeZone: format.timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(at));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return { y: get("year"), m: get("month"), d: get("day") };
}

/** A calendar day in the formatting time zone, as `YYYY-MM-DD`. */
export function dayKey(at: SharedTime, format: ConversationFormat = {}): string {
  // Each message's day is read on every draw of the timeline: kept by time and zone (a time's day in a zone never
  // changes), a bounded few thousand.
  const memo = `${format.timeZone ?? ""}\u0000${at}`;
  const was = dayKeys.get(memo);
  if (was !== undefined) return was;
  const { y, m, d } = dateParts(at, format);
  const key = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  if (dayKeys.size >= 4096) dayKeys.clear();
  dayKeys.set(memo, key);
  return key;
}
const dayKeys = new Map<string, string>();

/** "10:42" (or "10:42 AM", by locale). Newer ICU puts a narrow no-break space before "AM"; it is
 *  read as a plain space, so every platform writes the same text. */
export function formatTime(at: SharedTime, format: ConversationFormat = {}): string {
  return formatter(format.locale, {
    timeZone: format.timeZone,
    hour: "numeric",
    minute: "2-digit",
  })
    .format(new Date(at))
    .replace(/[\u202f\u00a0]/g, " ");
}

/** "Today", "Yesterday", "Monday, November 3", or with the year when it is not this year's. */
export function dayLabel(at: SharedTime, now: SharedTime, format: ConversationFormat = {}): string {
  const day = dayKey(at, format);
  if (day === dayKey(now, format)) return S.today;
  if (day === dayKey(now - 24 * HOUR, format)) return S.yesterday;
  const sameYear = dateParts(at, format).y === dateParts(now, format).y;
  return formatter(format.locale, {
    timeZone: format.timeZone,
    weekday: "long",
    month: "long",
    day: "numeric",
    year: sameYear ? undefined : "numeric",
  }).format(new Date(at));
}

/** "4s", "12 min", "1 h 5 min". */
export function formatDuration(ms: number): string {
  if (ms < MINUTE) return S.seconds(Math.max(1, Math.round(ms / 1000)));
  if (ms < HOUR) return S.minutes(Math.round(ms / MINUTE));
  const h = Math.floor(ms / HOUR);
  const m = Math.round((ms - h * HOUR) / MINUTE);
  return m === 0 ? S.hours(h) : `${S.hours(h)} ${S.minutes(m)}`;
}

/** How long ago, in the few words under a reply: "Just now", "5 min", "3 h", "2 days". */
export function formatAgo(ms: number): string {
  if (ms < MINUTE) return S.justNow;
  if (ms < HOUR) return S.minutes(Math.floor(ms / MINUTE));
  if (ms < 24 * HOUR) return S.hours(Math.floor(ms / HOUR));
  return S.days(Math.floor(ms / (24 * HOUR)));
}

/** A running count: "4s", "1m 12s", "1h 5m". */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** A count of tokens: "840 tokens", "5.2k tokens". */
export function formatTokens(n: number): string {
  return S.tokens(n < 1000 ? String(n) : `${(n / 1000).toFixed(n < 100_000 ? 1 : 0).replace(/\.0$/, "")}k`);
}

/** Whole minutes from `now` until `at`, never below zero. */
export function minutesUntil(at: SharedTime, now: SharedTime): number {
  return Math.max(0, Math.ceil((at - now) / MINUTE));
}

/** The last segment of a path, `/` or `\` separated. */
export function basename(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const i = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return i < 0 ? trimmed : trimmed.slice(i + 1);
}

/** A URL's host, or the input when it is not a URL. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** A bounded preview. Keep the final code point intact and leave the fade to the view. */
export function clip(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, Math.max(0, max)).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
}

/** The first line that holds something. */
export function firstLine(text: string): string {
  return text.split(/\r?\n/).find((line) => line.trim().length > 0)?.trim() ?? "";
}
