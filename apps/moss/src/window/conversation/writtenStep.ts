// The words of a bot's step: the old ones blur away while the new ones come into focus, as Apple's Blur Replace does it on the phones, and
// the bubble goes to their width in the same movement. Then they stand, and a soft light runs through them while the bot is still at it.
// The phones hold the same times (`WrittenStep.swift`).

/** How long the change takes (ms), its curve, and how blurred and how small the words are where they come from and where they go. */
export const CHANGE = { ms: 400, curve: "cubic-bezier(0.4, 0, 0.2, 1)", blur: 7, small: 0.92 } as const;

/** The light: how long it takes through the words, how long it is away (ms), and how wide it is, as a part of the words. */
export const SHINE = { sweep: 1_700, rest: 900, band: 0.5 } as const;

/** Where the light is, `t` after the words stood: 0 before them, 1 past them; none: it is away, and how long until it comes. */
export function shine(t: number): { at?: number; rest: number } {
  const c = (t % (SHINE.sweep + SHINE.rest)) - SHINE.rest;
  return c < 0 ? { rest: -c } : { at: c / SHINE.sweep, rest: 0 };
}
