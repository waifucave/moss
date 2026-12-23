// What a bot's thinking bubble says, and when. A step stands at least `reads` once it is written; of the ones that come faster only
// the newest is shown. A message takes the bubble at once, whatever it says, and the next bubble comes only when nothing has come for `soon`: a
// bot that just writes on has none. Pure: the clock (ms) goes in, when to look again comes out; nothing is due while it stands.
// The phones hold the same rules (`ThinkingBubble.swift`, `ThinkingLine.kt`).
import { writing } from "./writtenStep";

export const THINKING = { reads: 700, soon: 650 } as const;

export class ThinkingLine {
  /** The words that stand in the bubble; none: there is no bubble. */
  shown: string | undefined;
  #newest: string | undefined;
  #since = 0;
  #quietUntil = 0;

  /** The newest step there is; none once the bot answered. */
  step(words: string | undefined, now: number): number | undefined { this.#newest = words; return this.look(now); }
  /** A message came: it was the bubble. */
  said(now: number): number | undefined { this.shown = undefined; this.#quietUntil = now + THINKING.soon; return this.look(now); }

  /** What stands at `now` is in `shown`; returned: how long until it changes by itself. */
  look(now: number): number | undefined {
    if (this.#newest === undefined) { this.shown = undefined; return undefined; }
    if (this.shown === this.#newest) return undefined;
    const due = this.shown === undefined ? this.#quietUntil : this.#since + THINKING.reads;
    if (now < due) return due - now;
    this.#since = now + writing(this.shown?.length ?? 0, this.#newest.length);
    this.shown = this.#newest;
    return undefined;
  }
}
