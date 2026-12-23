// The words of a bot's step while it stands: they stand long enough to be read, are deleted letter by letter and written again,
// for as long as nothing new comes, and the bubble goes with them in one soft movement. Pure: the time since the step came (ms) and
// its number of letters go in; the letters to show, how wide the bubble is and when to look again come out. The phones hold the same
// rules (`WrittenStep.swift`, `WrittenStep.kt`).

/** The pace the owner liked, here only: letters a second, how long the words stand (ms), and the time on either side of a moment over which the bubble's width is evened out (ms); `trail`: how far it is behind the letters (ms), so that it never touches the last one. */
export const WRITTEN = { write: 42, erase: 95, stand: 1_100, soft: 60, trail: 15 } as const;

/** The least time between two pictures of it (ms), a little under a thirtieth of a second so that the display's own frames fit: what it
 *  costs is each picture of the window, and a line that is written while a bot works all day must not cost more than the faces do. */
export const PICTURE = 28;

/** How many letters there are, in parts of one. */
function amount(t: number, letters: number): number {
  const W = WRITTEN, erase = (letters / W.erase) * 1000, write = (letters / W.write) * 1000;
  const at = Math.max(0, t) % (W.stand + erase + write);
  if (at < W.stand) return letters;
  const gone = at - W.stand;
  return gone < erase ? letters - (gone / 1000) * W.erase : Math.min(letters, ((gone - erase) / 1000) * W.write);
}

/** `rest`: how long nothing changes, words and width; 0 while they move: look again at the next frame. */
export function written(t: number, letters: number): { letters: number; rest: number } {
  const W = WRITTEN, cycle = W.stand + (letters / W.erase) * 1000 + (letters / W.write) * 1000, at = Math.max(0, t) % cycle;
  const still = at < W.stand - W.soft && (at >= W.soft + W.trail || t < cycle);
  const n = amount(t, letters);
  return { letters: at < W.stand + (letters / W.erase) * 1000 ? Math.ceil(n) : Math.floor(n), rest: still ? W.stand - W.soft - at : 0 };
}

/** The width at `t`: evened out over the letters just before and after. `widths[n]`: how wide the first n letters are. */
export function writtenWidth(t: number, widths: readonly number[]): number {
  const all = widths.length - 1, parts = 8;
  const at = (time: number): number => {
    const n = amount(time, all), low = Math.floor(n), from = widths[low]!;
    return from + ((widths[low + 1] ?? from) - from) * (n - low);
  };
  let sum = 0;
  for (let i = 0; i <= parts; i++) sum += at(t - WRITTEN.trail + (i / parts * 2 - 1) * WRITTEN.soft);
  return sum / (parts + 1);
}
