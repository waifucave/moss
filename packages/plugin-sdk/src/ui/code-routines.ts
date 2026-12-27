import { kitText } from "./kit-text";
import { windowLanguage } from "./strings";
// A coding routine as MOSS Code's parts say it: when it runs and how it stands, in a few words, and the live list of them (`coderoutines.list`).
import type { CodeRoutineOpened, CodeRoutineView, RoutineRunView } from "@waifucave/moss-protocol";
import { useLiveList } from "./live-list";

export type { CodeRoutineOpened, CodeRoutineView, RoutineRunView };

/** The person's coding routines on every environment, live; undefined until the first answer. */
export function useCodeRoutines(): readonly CodeRoutineView[] | undefined {
  return useLiveList<CodeRoutineView>("coderoutines.list", "routines", "code_routines_changed");
}

export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
/** Sunday is day zero in a schedule, independent of the displayed calendar. */
export function weekday(day: number): string {
  return new Date(2023, 0, 1 + day).toLocaleDateString(windowLanguage(), { weekday: "long" });
}
export type RoutineEvery = "hour" | "day" | "weekdays" | "week" | "own";
export interface RoutineTime { every: RoutineEvery; /** `HH:MM`. */ time: string; /** 0 is Sunday. */ day: number; /** What the person wrote themselves. */ own: string }

const two = (n: number) => String(n).padStart(2, "0");

/** A schedule as the choices that make it; one they can't make is the person's own words. */
export function timeOf(spec: string): RoutineTime {
  const own: RoutineTime = { every: "own", time: "09:00", day: 1, own: spec.trim() };
  if (/^(0 \* \* \* \*|every 1h)$/.test(spec.trim())) return { ...own, every: "hour" };
  const m = /^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5|[0-7])$/.exec(spec.trim());
  if (m === null || Number(m[1]) > 59 || Number(m[2]) > 23) return own;
  const time = `${two(Number(m[2]))}:${two(Number(m[1]))}`;
  return m[3] === "*" ? { ...own, every: "day", time } : m[3] === "1-5" ? { ...own, every: "weekdays", time } : { ...own, every: "week", time, day: Number(m[3]) % 7 };
}

export function specOf(t: RoutineTime): string {
  if (t.every === "own") return t.own.trim();
  if (t.every === "hour") return "0 * * * *";
  const [h, m] = t.time.split(":").map(Number);
  return `${m ?? 0} ${h ?? 9} * * ${t.every === "day" ? "*" : t.every === "weekdays" ? "1-5" : t.day}`;
}

const clock = (time: string) => { const [h, m] = time.split(":").map(Number); return new Date(2026, 0, 1, h, m).toLocaleTimeString(windowLanguage(), { hour: "numeric", minute: "2-digit" }); };

/** When a routine runs, as a person says it. */
export function scheduleWords(spec: string): string {
  const t = timeOf(spec);
  if (t.every === "hour") return kitText("moss.kit.routine.hour", { count: 1 });
  if (t.every === "own") {
    const m = /^every (\d+)([mhd])$/.exec(t.own);
    if (m === null) return t.own;
    return kitText(m[2] === "m" ? "moss.kit.routine.minute" : m[2] === "h" ? "moss.kit.routine.hour" : "moss.kit.routine.day", { count: m[1]! });
  }
  const time = clock(t.time);
  if (t.every === "day") return kitText("moss.kit.routine.daily", { time });
  if (t.every === "weekdays") return kitText("moss.kit.routine.weekdays", { time });
  return kitText("moss.kit.routine.eachWeek", { day: weekday(t.day), time });
}

/** A moment near now: "today at 9:00 AM", "tomorrow at …", "Thu at …", or its date. */
export function momentWords(at: number, now: number): string {
  const d = new Date(at), midnight = new Date(now).setHours(0, 0, 0, 0), days = Math.round((new Date(at).setHours(0, 0, 0, 0) - midnight) / 86_400_000);
  const time = d.toLocaleTimeString(windowLanguage(), { hour: "numeric", minute: "2-digit" });
  const day = days === 0 ? kitText("moss.kit.routine.today") : days === 1 ? kitText("moss.kit.routine.tomorrow") : days === -1 ? kitText("moss.kit.routine.yesterday") : Math.abs(days) < 7 ? d.toLocaleDateString(windowLanguage(), { weekday: "short" }) : d.toLocaleDateString(windowLanguage(), { month: "short", day: "numeric" });
  return kitText("moss.kit.routine.at", { day, time });
}

/** Since when something waits for the person: "Needs you since 3:10 AM", with its day when that isn't today. */
export const needsYouWords = (since: number, now: number): string => kitText("moss.kit.routine.needsYou", { since: momentWords(since, now).replace(/^today at /, "").replace(/ at (?=\d)/, " ") });

const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** How a routine stands: what matters most first. */
export function routineStateWords(r: CodeRoutineView, now: number): string {
  if (r.offline) return kitText("moss.kit.project.off", { name: r.computer });
  if (r.needsYou) return r.needsYouSince === undefined ? kitText("moss.kit.project.needsYou") : needsYouWords(r.needsYouSince, now);
  if (r.running !== undefined) return kitText("moss.kit.routine.running");
  if (r.state === "paused") return kitText("moss.kit.routine.paused");
  return r.nextRunAt === undefined ? "" : kitText("moss.kit.routine.next", { time: momentWords(r.nextRunAt, now) });
}

/** How a run ended, in a word. */
export function runWord(r: Pick<RoutineRunView, "outcome">): string {
  return kitText(`moss.kit.routine.${r.outcome}`);
}
export const runTitle = (at: number, now: number): string => upper(momentWords(at, now));
