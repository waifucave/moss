// When a routine runs, as a person sets it. The engine keeps one line (`every 6h`, or the five fields of cron); the plain forms are
// read from it and written back, and any other line stays as it is, to be edited as text. The phones' `RoutineSchedule` does the same.
import { scheduleWords as intervalWords, windowLanguage, windowList } from "@waifucave/moss-plugin-sdk/ui";
import { windowText } from "../window-text";
import { shortTime } from "../bridge";
import { instantOf } from "../../../../../plugins/moss/plugins/trigger-schedule/src/zone";

export type When =
  | { form: "at"; hour: number; minute: number; /** 0 is Sunday. */ days: readonly number[] }
  | { form: "every"; count: number; unit: "m" | "h" | "d" }
  | { form: "once"; /** By this computer's clock: `2026-12-29`; empty while none is picked. */ day: string; hour: number; minute: number }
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
  const once = /^at (\d{4}-\d\d-\d\d) (\d\d):(\d\d)$/.exec(scheduleShown(line)), onceHour = number(once?.[2], 0, 23), onceMinute = number(once?.[3], 0, 59);
  if (once !== null && onceHour !== undefined && onceMinute !== undefined) return { form: "once", day: once[1]!, hour: onceHour, minute: onceMinute };
  const minute = number(f[0], 0, 59), hour = number(f[1], 0, 23), days = f.length === 5 && f[2] === "*" && f[3] === "*" ? daysOf(f[4]!) : undefined;
  return minute !== undefined && hour !== undefined && days !== undefined ? { form: "at", hour, minute, days } : { form: "written", line };
}

/** The line the engine keeps; empty while nothing whole is picked. */
export function specOf(w: When): string {
  if (w.form === "every") return `every ${w.count}${w.unit}`;
  if (w.form === "written") return w.line.trim();
  if (w.form === "once") return w.day === "" ? "" : `at ${w.day} ${clockOf(w)}`;
  if (w.days.length === 0) return "";
  const days = [...w.days].sort().join(",");
  return `${w.minute} ${w.hour} * * ${days === "0,1,2,3,4,5,6" ? "*" : days === "1,2,3,4,5" ? "1-5" : days}`;
}

const two = (n: number): string => String(n).padStart(2, "0");
export const clockOf = (w: { hour: number; minute: number }): string => `${two(w.hour)}:${two(w.minute)}`;
/** Tomorrow, by this computer's clock. */
export const tomorrow = (): string => { const d = new Date(); d.setDate(d.getDate() + 1); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };
/** A day's name as this computer writes it (0 is Sunday). */
export const dayName = (d: number, how: "narrow" | "short" | "long"): string => new Intl.DateTimeFormat(windowLanguage(), { weekday: how, timeZone: "UTC" }).format(Date.UTC(2023, 0, 1 + d));
/** The week, from Monday. */
export const WEEK = [1, 2, 3, 4, 5, 6, 0];

/** A time zone as a person says it: `America/New_York` is New York. */
export const zoneName = (zone: string): string => (zone.split("/").at(-1) ?? zone).replaceAll("_", " ");
/** When a routine that runs once does: the day of the week for the days ahead, else the date. */
export function onceAt(at: number, timeZone?: string): string {
  if (!timeZone && at - Date.now() < 6 * 86_400_000) return shortTime(at);
  return new Date(at).toLocaleString(windowLanguage(), { timeZone, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}

/** Read the stored instant in the schedule's zone. Send a newly entered wall time to the
 * engine unchanged so creation and editing use the same zone and daylight-saving rule. */
export const scheduleShown = (spec: string, timeZone?: string): string => {
  const at = /^at (\S+Z)$/.exec(spec), d = at === null ? undefined : new Date(at[1]!);
  if (!d || Number.isNaN(d.getTime())) return spec;
  const format = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const parts = Object.fromEntries(format.formatToParts(d).map(p => [p.type, p.value]));
  return `at ${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
};

/** A moved one-time reminder may still show the file's own clock. Editing
 *  drops the file override, so carry the instant the person saw across that edit. */
export function scheduleSent(line: string, zone?: string): string {
  const match = /^at (\d{4}-\d\d-\d\d) (\d\d:\d\d)$/.exec(line.trim());
  if (!match || !zone) return line.trim();
  const wall = Date.parse(match[1] + "T" + match[2] + ":00Z");
  if (!Number.isFinite(wall)) return line.trim();
  const at = instantOf(wall, zone) ?? instantOf(wall + 3_600_000, zone);
  return at === undefined ? line.trim() : "at " + new Date(at).toISOString();
}

/** A schedule in words ("Every 12 hours", "Weekdays at 7:00 AM"), as the phones say it; a line of any other form stays as it is written. */
export const scheduleWords = (spec: string): string => {
  const every = /^every\s+([1-9]\d{0,4})([mhd])$/.exec(spec.trim());
  if (every !== null) return intervalWords("every " + every[1] + every[2]);
  const cron = /^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5|[0-7](?:,[0-7])*)$/.exec(spec.trim());
  if (cron === null || Number(cron[1]) > 59 || Number(cron[2]) > 23) return spec;
  const days = [...daysOf(cron[3]!)!].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
  const names = days.map((d) => dayName(d, "short"));
  const which = cron[3] === "*" ? windowText("moss.bots.schedule.daily")
    : cron[3] === "1-5" ? windowText("moss.bots.schedule.weekdays")
    : days.join() === "6,0" ? windowText("moss.bots.schedule.weekends")
    : windowList(names, names.join(", "));
  const time = new Date(2001, 0, 1, Number(cron[2]), Number(cron[1])).toLocaleTimeString(windowLanguage(), { hour: "numeric", minute: "2-digit" });
  return windowText("moss.bots.schedule.at", { days: which, time });
};
