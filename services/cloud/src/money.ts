// The amounts, in billionths of a dollar and whole numbers only: a cached token costs 2 of them, twenty dollars are 2 x 10^10. Dollars are the owner's
// settings and the owner's status; a person is only ever told a part of their day.

export interface Prices {
  /** Billionths of a dollar for one token. */
  input: number;
  cached: number;
  output: number;
}

/** What an answer used, as the upstream says it: `cached` is the part of `input` it had read already, absent where it says nothing of it. */
export interface Usage {
  input: number;
  cached?: number;
  output: number;
}

/** Dollars per million tokens as billionths per token (the same number a thousand times): "0.07" is 70. Undefined for anything that isn't a plain amount. */
export function nanos(value: string | undefined): number | undefined {
  if (value === undefined || !/^\d{1,6}(\.\d{1,6})?$/.test(value)) return undefined;
  return Math.round(Number(value) * 1000 * 1000) / 1000;
}

/** An input whose cached part the upstream doesn't name is counted as read anew. */
export function costOf(u: Usage, p: Prices): number {
  const cached = Math.min(u.cached ?? 0, u.input);
  return Math.ceil((u.input - cached) * p.input + cached * p.cached + u.output * p.output);
}

const DAY = 86_400_000;
export const dayOf = (now: number): string => new Date(now).toISOString().slice(0, 10);
export const monthOf = (now: number): string => dayOf(now).slice(0, 7);
export const nextDay = (now: number): number => (Math.floor(now / DAY) + 1) * DAY;
export const nextMonth = (now: number): number => { const d = new Date(now); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1); };
/** The days of the month that are left, today among them. */
export const daysLeft = (now: number): number => Math.round((nextMonth(now) - Math.floor(now / DAY) * DAY) / DAY);

/** What one day may use for everybody together: an even part of what is left of the month, `spread` times. With a spread below two the month lasts to its
 *  last day even when every day is used up. */
export const dayCeiling = (left: number, days: number, spread: number): number => Math.max(0, Math.min(left, Math.floor((left / days) * spread)));

/** What one person may use today: the whole allowance while few are here, an even part of the day's ceiling (`spread` times, since few use all of theirs)
 *  when they are many, never less than `least`. */
export const shareOf = (o: { ceiling: number; people: number; spread: number; most: number; least: number }): number =>
  Math.max(Math.min(o.least, o.most), Math.min(o.most, Math.floor((o.ceiling / Math.max(1, o.people)) * o.spread)));
