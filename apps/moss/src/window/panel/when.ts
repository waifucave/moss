// When a routine runs, as a person sets it. The engine keeps one line (`every 6h`, or the five fields of cron); the two plain forms are
// read from it and written back, and any other line stays as it is, to be edited as text. The phones' `RoutineSchedule` does the same.
import { shortTime } from "../bridge";

export type When =
  | { form: "at"; hour: number; minute: number; /** 0 is Sunday. */ days: readonly number[] }
  | { form: "every"; count: number; unit: "m" | "h" | "d" }
  | { form: "written"; line: string };

const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
const number = (s: string | undefined, low: number, high: number): number | undefined => {
  if (s === undefined || !/^\d{1,5}$/.test(s)) return undefined;
  const n = Number(s);
  return n >= low && n <= high ? n : undefined;
};
function daysOf(field: string): number[] | undefined {
  if (field === "*") return EVERY_DAY;
  const out = new Set<number>();
  for (const part of field.split(",")) {
    const ends = part.split("-").map((e) => number(e, 0, 7)), low = ends[0], high = ends.at(-1);
    if (ends.length > 2 || low === undefined || high === undefined || low > high) return undefined;
    for (let d = low; d <= high; d++) out.add(d % 7);
  }
  return [...out].sort();
}

export function whenOf(spec: string): When {
  const line = spec.trim(), f = line.split(/\s+/);
  const every = /^every\s+(\d{1,5})([mhd])$/.exec(line), count = number(every?.[1], 1, 99_999);
  if (every !== null && count !== undefined) return { form: "every", count, unit: every[2] as "m" | "h" | "d" };
  const minute = number(f[0], 0, 59), hour = number(f[1], 0, 23), days = f.length === 5 && f[2] === "*" && f[3] === "*" ? daysOf(f[4]!) : undefined;
  return minute !== undefined && hour !== undefined && days !== undefined ? { form: "at", hour, minute, days } : { form: "written", line };
}

/** The line the engine keeps; empty while nothing whole is picked. */
export function specOf(w: When): string {
  if (w.form === "every") return `every ${w.count}${w.unit}`;
  if (w.form === "written") return w.line.trim();
  if (w.days.length === 0) return "";
  const days = [...w.days].sort().join(",");
  return `${w.minute} ${w.hour} * * ${days === "0,1,2,3,4,5,6" ? "*" : days === "1,2,3,4,5" ? "1-5" : days}`;
}

const two = (n: number): string => String(n).padStart(2, "0");
export const clockOf = (w: { hour: number; minute: number }): string => `${two(w.hour)}:${two(w.minute)}`;
/** A day's name as this computer writes it (0 is Sunday). */
export const dayName = (d: number, how: "narrow" | "short" | "long"): string => new Intl.DateTimeFormat(undefined, { weekday: how, timeZone: "UTC" }).format(Date.UTC(2023, 0, 1 + d));
/** The week, from Monday. */
export const WEEK = [1, 2, 3, 4, 5, 6, 0];

/** When a routine that runs once does: the day of the week for the days ahead, else the date. */
export const onceAt = (at: number): string => (at - Date.now() < 6 * 86_400_000 ? shortTime(at) : new Date(at).toLocaleString([], { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }));
/** Its moment as a person writes it, by this computer's clock, and back to the moment itself; any other schedule stays as it is. */
export const scheduleShown = (spec: string): string => {
  const at = /^at (\S+Z)$/.exec(spec), d = at === null ? undefined : new Date(at[1]!);
  return d === undefined || Number.isNaN(d.getTime()) ? spec : `at ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
};
export const scheduleSent = (shown: string): string => {
  const at = /^at (\d{4}-\d\d-\d\d) (\d\d:\d\d)$/.exec(shown.trim()), d = at === null ? undefined : new Date(`${at[1]}T${at[2]}`);
  return d === undefined || Number.isNaN(d.getTime()) ? shown.trim() : `at ${d.toISOString()}`;
};

const UNITS: Record<string, string> = { m: "minute", h: "hour", d: "day" };
/** A schedule in words ("Every 12 hours", "Weekdays at 7:00 AM"), as the phones say it; a line of any other form stays as it is written. */
export const scheduleWords = (spec: string): string => {
  const every = /^every\s+([1-9]\d{0,4})([mhd])$/.exec(spec.trim());
  if (every !== null) return `Every ${every[1] === "1" ? "" : `${every[1]} `}${UNITS[every[2]!]}${every[1] === "1" ? "" : "s"}`;
  const cron = /^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5|[0-7](?:,[0-7])*)$/.exec(spec.trim());
  if (cron === null || Number(cron[1]) > 59 || Number(cron[2]) > 23) return spec;
  const days = [...new Set(cron[3]!.split(",").map((d) => Number(d) % 7))].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
  const which = cron[3] === "*" ? "Every day" : cron[3] === "1-5" ? "Weekdays" : days.join() === "6,0" ? "Weekends"
    : days.map((d) => new Date(2001, 0, 7 + d).toLocaleDateString([], { weekday: "short" })).join(", ");
  return `${which} at ${new Date(2001, 0, 1, Number(cron[2]), Number(cron[1])).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
};
