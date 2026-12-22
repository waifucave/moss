// A log line that whatever repeats can't flood the log with: the same line at most once a minute, and the next time it is
// said it tells how many times it happened in between. For lines about devices that knock again and again (a phone this
// environment isn't paired with dials for as long as its app is open).
const EVERY_MS = 60_000;
/** Lines remembered at once; past it the oldest is forgotten (it may then be said again sooner). */
const REMEMBERED = 32;

export function saySeldom(log: (line: string) => void, now: () => number = () => performance.now(), everyMs = EVERY_MS): (line: string, times?: number) => void {
  const said = new Map<string, { at: number; more: number }>();
  return (line, times = 1) => {
    const t = now();
    const had = said.get(line);
    if (had && t - had.at < everyMs) {
      had.more += times;
      return;
    }
    const n = (had?.more ?? 0) + times;
    said.delete(line);
    said.set(line, { at: t, more: 0 });
    while (said.size > REMEMBERED) said.delete(said.keys().next().value as string);
    log(n > 1 ? `${line} (${n} times since last said)` : line);
  };
}
