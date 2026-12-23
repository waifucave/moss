// The words of a bot's step: a new step deletes the old words letter by letter and is written in their place, once, and the bubble goes
// with them in one soft movement. Then it stands, and a soft light runs through the words while the bot is still at it. Pure: the time
// since the step came (ms), the letters of the old words that were there and the letters of the new ones go in. The phones hold the
// same rules (`WrittenStep.swift`, `WrittenStep.kt`).

/** The pace the owner liked, here only: letters a second, and the time on either side of a moment over which the bubble's width is
 *  evened out (ms); `trail`: how far it is behind the letters (ms), so that it never touches the last one. */
export const WRITTEN = { write: 42, erase: 95, soft: 60, trail: 15 } as const;

/** The light: how long it takes through the words, how long it is away (ms), and how wide it is, as a part of the words. */
export const SHINE = { sweep: 1_700, rest: 900, band: 0.5 } as const;

/** Nothing changes before the bubble's edge can go with it (ms). */
const LEAD = WRITTEN.soft - WRITTEN.trail;
const erased = (from: number): number => LEAD + (from / WRITTEN.erase) * 1000;

/** How long the change takes, until words and bubble stand. */
export const writing = (from: number, to: number): number => erased(from) + (to / WRITTEN.write) * 1000 + WRITTEN.soft + WRITTEN.trail;

/** Which words are there at `t`, and how many letters of them. */
export function written(t: number, from: number, to: number): { old: boolean; letters: number } {
  const gone = erased(from);
  if (t < gone) return { old: true, letters: Math.min(from, Math.ceil(from - (Math.max(0, t - LEAD) / 1000) * WRITTEN.erase)) };
  return { old: false, letters: Math.min(to, Math.floor(((t - gone) / 1000) * WRITTEN.write + 1e-9)) };
}

/** The width at `t`: evened out over the letters just before and after. `from`, `to`: how wide the first n letters of the old words that
 *  were there, and of the new ones, are; `start`: how wide the bubble was drawn. */
export function writtenWidth(t: number, from: readonly number[], to: readonly number[], start: number): number {
  const had = from.length - 1, gone = erased(had), parts = 8;
  const part = (widths: readonly number[], n: number): number => { const low = Math.floor(n), w = widths[low]!; return w + ((widths[low + 1] ?? w) - w) * (n - low); };
  const at = (time: number): number => time < gone
    ? part(from, Math.max(0, Math.min(had, had - ((time - LEAD) / 1000) * WRITTEN.erase)))
    : part(to, Math.min(to.length - 1, ((time - gone) / 1000) * WRITTEN.write));
  let sum = 0;
  for (let i = 0; i <= parts; i++) sum += at(t - WRITTEN.trail + (i / parts * 2 - 1) * WRITTEN.soft);
  // Where the bubble was on its way itself, it goes on from there.
  return sum / (parts + 1) + (start - from[had]!) * Math.max(0, 1 - t / (2 * WRITTEN.soft));
}

/** Where the light is, `t` after the words stood: 0 before them, 1 past them; none: it is away, and how long until it comes. */
export function shine(t: number): { at?: number; rest: number } {
  const c = (t % (SHINE.sweep + SHINE.rest)) - SHINE.rest;
  return c < 0 ? { rest: -c } : { at: c / SHINE.sweep, rest: 0 };
}
