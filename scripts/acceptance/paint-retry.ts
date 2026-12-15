// Two small pieces of the card rows: a picture taken again until it is painted, and a check that fails inside a pending card's inspection.

/** Takes the picture again every `everyMs` until it holds `min` colours or `withinMs` is over, whichever comes first. `waitedMs` is the time
 *  from the start to the first full picture (or to the end when none came); the last picture taken is returned either way. */
export async function retakeUntilPainted<T extends { colours: number }>(
  take: () => Promise<T>,
  o: { min: number; withinMs: number; everyMs: number; now?: () => number; sleep?: (ms: number) => Promise<void> },
): Promise<{ shot: T; painted: boolean; waitedMs: number; takes: number }> {
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const began = now();
  let takes = 1;
  let shot = await take();
  while (shot.colours < o.min && now() - began < o.withinMs) {
    await sleep(o.everyMs);
    shot = await take();
    takes++;
  }
  return { shot, painted: shot.colours >= o.min, waitedMs: now() - began, takes };
}

/** Runs a card's inspection. A check that fails in it ends the step at once, with its message: it is a failure of the row, not a card the run could not
 *  answer. `keep` says which errors already are the step's own (they pass as they are); `make` builds the step failure. */
export async function runInspection<C>(inspect: (card: C) => Promise<void>, card: C, keep: (err: unknown) => boolean, make: (message: string) => Error): Promise<void> {
  try {
    await inspect(card);
  } catch (err) {
    if (keep(err)) throw err;
    throw make(err instanceof Error ? err.message : String(err));
  }
}
