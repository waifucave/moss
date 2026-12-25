// When a routine runs, as a person sets it. The engine keeps one line (`every 6h`, or the five fields of cron); the two plain forms are
// read from it and written back, and any other line stays as it is, to be edited as text. The phones' `RoutineSchedule` does the same.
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

export function wordsOf(spec: string): string {
  const w = whenOf(spec);
  if (w.form === "written") return w.line;
  if (w.form === "every") { const one = { m: "minute", h: "hour", d: "day" }[w.unit]; return w.count === 1 ? `Every ${one}` : `Every ${w.count} ${one}s`; }
  const days = w.days.join(",");
  const which = w.days.length === 7 ? "Every day" : days === "1,2,3,4,5" ? "Weekdays" : days === "0,6" ? "Weekends" : WEEK.filter((d) => w.days.includes(d)).map((d) => dayName(d, "short")).join(", ");
  return `${which} at ${w.hour}:${two(w.minute)}`;
}
