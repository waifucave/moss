// The words of a bot's step while it stands: they stand long enough to be read, are deleted letter by letter and written again,
// for as long as nothing new comes. Pure: the time since the step came (ms) and its number of letters go in; the letters to show,
// how strong the cursor is and when to look again come out. The phones hold the same rules (`WrittenStep.swift`, `WrittenStep.kt`).

/** The pace the owner liked, here only: letters a second, how long the words stand (one blink of the cursor), the least time between two changes (ms). */
export const WRITTEN = { write: 42, erase: 95, stand: 1_100, frame: 1000 / 60 } as const;

export interface Written { letters: number; cursor: number; next: number }

export function written(t: number, letters: number): Written {
  const W = WRITTEN, erase = (letters / W.erase) * 1000, write = (letters / W.write) * 1000;
  const at = Math.max(0, t) % (W.stand + erase + write);
  const due = (done: number, rate: number, spent: number): number => Math.max(W.frame, ((done + 1) / rate) * 1000 - spent);
  if (at < W.stand) {
    const [cursor, next] = blink(at / W.stand);
    return { letters, cursor, next: Math.min(next * W.stand, W.stand - at) + 0.01 };
  }
  const gone = at - W.stand;
  if (gone < erase) {
    const n = Math.floor((gone / 1000) * W.erase);
    return { letters: letters - n, cursor: 1, next: due(n, W.erase, gone) };
  }
  const spent = gone - erase, n = Math.min(letters, Math.floor((spent / 1000) * W.write));
  return { letters: n, cursor: 1, next: due(n, W.write, spent) };
}

/** The cursor in one blink (0 to 1), and how long until it changes, in blinks. */
function blink(p: number): [number, number] {
  const frame = WRITTEN.frame / WRITTEN.stand, low = 0.1;
  const soft = (x: number): number => x * x * (3 - 2 * x);
  if (p < 0.45) return [1, 0.45 - p];
  if (p < 0.65) return [1 - (1 - low) * soft((p - 0.45) / 0.2), frame];
  if (p < 0.85) return [low, 0.85 - p];
  return [low + (1 - low) * soft((p - 0.85) / 0.15), frame];
}
