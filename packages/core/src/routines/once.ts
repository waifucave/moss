// A routine that runs once (spec §7): `in 20m`, or `at 2026-12-27 09:00` in the routine's time zone. Its file always holds the moment itself
// (`at 2026-12-27T08:00:00Z`), worked out when it is made or changed, so a restart, a sleep, a move or another time zone never shifts it.
import { parseSpec, type RoutineSpec } from "./spec";
import { instantOf } from "./zone";

/** `at`: the moment; `wall`: a clock time a person wrote into the file by hand, read in the routine's zone. */
export type OnceSpec = { kind: "once"; at: number } | { kind: "once"; wall: number };
export type WhenSpec = RoutineSpec | OnceSpec;

const UNIT_MS = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 } as const;
/** The farthest ahead one may be. */
export const ONCE_MOST_MS = 5 * 366 * UNIT_MS.d;
const WALL = /^at\s+(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d)(?::(\d\d))?$/;
const INSTANT = /^at\s+(\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?)\s?(Z|[+-]\d\d:?\d\d)$/;

/** A routine's schedule as its file may have it: what recurs (`parseSpec`), or `at` a moment. */
export function parseWhen(text: string): WhenSpec {
  const t = text.trim();
  if (!/^(at|in)\b/i.test(t)) {
    const spec = parseSpec(t);
    // An impossible date would throw while arming the whole folder. A restricted
    // weekday can still match by itself, and February can have 29 days.
    if (spec.kind === "cron" && spec.dow.any && !spec.dom.any && !spec.mon.any) {
      const longest = Math.max(...[...spec.mon.values].map((month) => new Date(Date.UTC(2000, month, 0)).getUTCDate()));
      if (Math.min(...spec.dom.values) > longest) throw new TypeError("cron spec is unsatisfiable: that day never occurs in those months");
    }
    return spec;
  }
  if (/^in\b/i.test(t)) throw new TypeError(`"${t}" has no fixed moment; a file says it as \`at 2026-12-27T08:00:00Z\``);
  const instant = INSTANT.exec(t);
  // Check the written calendar day before applying the offset. Date.parse rolls February 29 into March in a non-leap year.
  const w = WALL.exec(instant === null ? t : `at ${instant[1]!.replace(/\.\d+$/, "")}`);
  if (w !== null) {
    const [y, mo, d, h, mi, s] = [w[1], w[2], w[3], w[4], w[5], w[6] ?? "0"].map(Number) as [number, number, number, number, number, number];
    const wall = Date.UTC(y, mo - 1, d, h, mi, s), back = new Date(wall);
    if (back.getUTCMonth() === mo - 1 && back.getUTCDate() === d && h < 24 && mi < 60 && s < 60) {
      if (instant === null) return { kind: "once", wall };
      const at = Date.parse(`${instant[1]!.replace(" ", "T")}${instant[2]}`);
      if (Number.isFinite(at)) return { kind: "once", at };
    }
  }
  throw new TypeError(`"${t.slice(0, 80)}" isn't a moment: write \`at 2026-12-27 09:00\``);
}

/** The moment of a one-time routine. A clock time the zone skips (the hour lost in spring) is the one an hour later. */
export function onceAt(spec: OnceSpec, timeZone: string): number {
  if ("at" in spec) return spec.at;
  return instantOf(spec.wall, timeZone) ?? instantOf(spec.wall + UNIT_MS.h, timeZone) ?? spec.wall;
}

/** A schedule as it is given, as the file keeps it: `in 20m` and a clock time become the moment they mean now. Throws what is wrong with it, in words. */
export function fixedSchedule(text: string, now: number, timeZone: string): string {
  const t = text.trim(), rel = /^in\s+(\d{1,9})\s*([smhd])$/i.exec(t);
  if (rel === null && !/^at\b/i.test(t)) {
    if (/^in\b/i.test(t)) throw new TypeError(`"${t.slice(0, 80)}" doesn't read: write \`in 20m\` (s, m, h or d)`);
    parseWhen(t);
    return t;
  }
  const at = rel !== null ? now + Number(rel[1]) * UNIT_MS[rel[2]!.toLowerCase() as keyof typeof UNIT_MS] : onceAt(parseWhen(t.replace(/^at/i, "at")) as OnceSpec, timeZone);
  if (at <= now) throw new TypeError("that moment has passed");
  if (at - now > ONCE_MOST_MS) throw new TypeError("that is more than five years ahead");
  return `at ${new Date(at).toISOString().replace(".000Z", "Z")}`;
}
