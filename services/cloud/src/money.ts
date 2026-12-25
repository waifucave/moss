// The amounts, in billionths of a dollar and whole numbers only: a cached token costs 10 of them, a hundred dollars are 10^11. Dollars are the owner's
// settings and the owner's status; a person is only ever told a part of their day.

/** Billionths of a dollar for one token. */
export interface Prices {
  /** Input read anew and not kept. */
  input: number;
  /** Input read anew and kept for the next request: for five minutes, or for an hour. */
  write: number;
  writeHour: number;
  /** Input it had read already. */
  cached: number;
  output: number;
  /** A request whose whole input is longer than `from` tokens costs `times` as much, all of it. */
  long: { from: number; times: number };
}

/** What an answer used, as the upstream says it. The parts of the input don't overlap: together they are its length. */
export interface Usage {
  input: number;
  write: number;
  writeHour: number;
  cached: number;
  output: number;
}

export const lengthOf = (u: Usage): number => u.input + u.write + u.writeHour + u.cached;

/** Dollars per million tokens as billionths per token (the same number a thousand times): "0.10" is 100. Undefined for anything that isn't a plain amount. */
export function nanos(value: string | undefined): number | undefined {
  if (value === undefined || !/^\d{1,6}(\.\d{1,6})?$/.test(value)) return undefined;
  return Math.round(Number(value) * 1000 * 1000) / 1000;
}

const at = (u: Usage, p: Prices, amount: number): number => Math.ceil(amount * (lengthOf(u) > p.long.from ? p.long.times : 1));
export const inputCostOf = (u: Usage, p: Prices): number => at(u, p, u.input * p.input + u.write * p.write + u.writeHour * p.writeHour + u.cached * p.cached);
export const outputCostOf = (u: Usage, p: Prices): number => at(u, p, u.output * p.output);

const DAY = 86_400_000;
export const dayOf = (now: number): string => new Date(now).toISOString().slice(0, 10);
export const nextDay = (now: number): number => (Math.floor(now / DAY) + 1) * DAY;
/** A month begins on day `from` (1 to 28) of the calendar's, at 00:00 UTC: the day the upstream's own amount is new. */
const monthAt = (now: number, from: number, further: 0 | 1): number => {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + (d.getUTCDate() < from ? -1 : 0) + further, from);
};
/** The month's first day, as the days are named. */
export const monthOf = (now: number, from: number): string => dayOf(monthAt(now, from, 0));
export const nextMonth = (now: number, from: number): number => monthAt(now, from, 1);
/** The days of the month that are left, today among them. */
export const daysLeft = (now: number, from: number): number => Math.round((nextMonth(now, from) - Math.floor(now / DAY) * DAY) / DAY);

/** What one day may use for everybody together: an even part of what is left of the month, `spread` times. With a spread below two the month lasts to its
 *  last day even when every day is used up. */
export const dayCeiling = (left: number, days: number, spread: number): number => Math.max(0, Math.min(left, Math.floor((left / days) * spread)));

/** What one person may use today: the whole allowance while few are here, an even part of the day's ceiling (`spread` times, since few use all of theirs)
 *  when they are many, never less than `least`. */
export const shareOf = (o: { ceiling: number; people: number; spread: number; most: number; least: number }): number =>
  Math.max(Math.min(o.least, o.most), Math.min(o.most, Math.floor((o.ceiling / Math.max(1, o.people)) * o.spread)));
