// Which day a moment falls on, written once: a day begins at midnight where the person looks, never in UTC. The engine groups the usage by it, the Usage
// page draws a bar for each and names it, and every date a person or a bot reads is written with it. Pure and dependency-free (its own subpath,
// `@waifucave/moss-protocol/own-day`; plugins read it as `@waifucave/moss-plugin-sdk/own-day`).

const two = (n: number): string => String(n).padStart(2, "0");
const four = (n: number): string => String(n).padStart(4, "0");

/** The formatter of the zone asked for last (a view asks for one zone many times). */
let last: { zone: string; format: Intl.DateTimeFormat } | undefined;

/** The date (`2026-12-25`) the moment `at` (epoch ms) falls on in `timeZone` (an IANA name), or without one where this program runs. A name that is no time
 *  zone throws a RangeError. */
export function ownDay(at: number, timeZone?: string): string {
  if (timeZone === undefined) {
    const d = new Date(at);
    return `${four(d.getFullYear())}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  }
  if (last?.zone !== timeZone) last = { zone: timeZone, format: new Intl.DateTimeFormat("en-US", { timeZone, calendar: "gregory", numberingSystem: "latn", year: "numeric", month: "numeric", day: "numeric" }) };
  const part: Partial<Record<string, string>> = {};
  for (const p of last.format.formatToParts(at)) part[p.type] = p.value;
  return `${four(Number(part.year))}-${two(Number(part.month))}-${two(Number(part.day))}`;
}

/** Where this program runs: the zone a question to another environment carries, so its answer counts in the days of the one who looks. */
export function ownTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** Every date from the one `from` falls on to the one `to` falls on, oldest first, at most the `most` latest. Dates, not spans of 24 hours: a day the clocks
 *  change on has 23 or 25 of them and is one date like any other. */
export function ownDays(from: number, to: number, timeZone?: string, most = Number.POSITIVE_INFINITY): string[] {
  const first = ownDay(from, timeZone), days: string[] = [];
  for (let day = ownDay(to, timeZone); day >= first && days.length < most; day = dayBefore(day)) days.push(day);
  return days.reverse();
}

function dayBefore(day: string): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const at = new Date(Date.UTC(y, m - 1, d - 1));
  return `${four(at.getUTCFullYear())}-${two(at.getUTCMonth() + 1)}-${two(at.getUTCDate())}`;
}
