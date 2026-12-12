// The browser row's resting-pointer check on the island's card: the app's "not visible" reports for the card's buttons while the
// pointer rested on it, split by what came with them, so a failure names its kind from the job's log alone. The app writes the same
// line when the island's frame was hidden and shown again (its own recovery for a frame that said nothing visible in time, or the
// island surface hidden) as when a button really went under the resting pointer. A report is counted with the frame when the
// stretch it falls in (from the last "visible" report before it to the next one) also holds a recovery or a hide of the island
// surface; the rest are counted with neither.
const NOT_VISIBLE = /sealed: .* button:(?:approve|deny) not visible/;
const VISIBLE = /sealed: .* button:\S+ visible in /;
const RECOVERY = /said nothing visible \d+ ms after it loaded: its frame was hidden and shown again/;
const HIDE = /surface: moss\/island#island hidden/;

export interface HoldSplit {
  /** Reports in a stretch that holds a frame recovery or a hide of the island surface. */
  withFrame: number;
  /** Reports in a stretch that holds neither. */
  withNeither: number;
  /** The recoveries and the hides in the window. */
  recoveries: number;
  hides: number;
}

export function holdSplit(lines: readonly string[]): HoldSplit {
  const out: HoldSplit = { withFrame: 0, withNeither: 0, recoveries: 0, hides: 0 };
  let stretch: string[] = [];
  const close = (): void => {
    const n = stretch.filter((l) => NOT_VISIBLE.test(l)).length;
    if (stretch.some((l) => RECOVERY.test(l) || HIDE.test(l))) out.withFrame += n;
    else out.withNeither += n;
    stretch = [];
  };
  for (const l of lines) {
    if (RECOVERY.test(l)) out.recoveries++;
    if (HIDE.test(l)) out.hides++;
    if (VISIBLE.test(l)) close();
    else stretch.push(l);
  }
  close();
  return out;
}

/** The split in words, with the STALLs said during the hold and the load when it ended. */
export function holdSplitNote(s: HoldSplit, stalls: number, load: string): string {
  return `${s.withFrame} with the island's frame hidden and shown again (${s.recoveries} recovery line(s), ${s.hides} hide(s) of the island), `
    + `${s.withNeither} with neither; ${stalls} STALL(s) in the hold; load ${load}`;
}
