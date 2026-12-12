// The browser row's resting-pointer check on the island's card: the app's "not visible" reports for the card's buttons while the
// pointer rested on it, split by what came with them, so a failure names its kind from the job's log alone. The app writes the same
// line when the island's frame was hidden and shown again (its own recovery for a frame that said nothing visible in time, or the
// island surface hidden) as when a button really went under the resting pointer. A report is counted with the frame when the
// stretch it falls in (from the last "visible" report before it to the next one) also holds a recovery or a hide of the island
// surface; the rest are counted with neither. The step's log is two sources joined (the app's output, each line marked `[moss-app] `,
// then the home's app.log, which a test build writes the same raw lines to), so each source is read on its own: a stretch never runs
// from the end of one into the other. Every count is the two sources' sum, as the check's own count is.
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
  const output = lines.filter((l) => l.startsWith("[moss-app] "));
  const file = lines.filter((l) => !l.startsWith("[moss-app] "));
  for (const source of [output, file]) splitSource(source, out);
  return out;
}

function splitSource(lines: readonly string[], out: HoldSplit): void {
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
}

/** The split in words, with the STALLs said during the hold (undefined: the stall watcher is off, as it is off a CI runner) and the
 *  load when it ended. */
export function holdSplitNote(s: HoldSplit, stalls: number | undefined, load: string): string {
  return `${s.withFrame} with the island's frame hidden and shown again (${s.recoveries} recovery line(s), ${s.hides} hide(s) of the island), `
    + `${s.withNeither} with neither; ${stalls === undefined ? "STALLs not watched (not a CI runner)" : `${stalls} STALL(s) in the hold`}; load ${load}`;
}
