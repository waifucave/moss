// The line that says what a bot is doing: each step is written letter by letter, stands, is deleted letter by letter and
// gives way to the newest one. Pure: a state, the clock and the newest step go in; the letters to show and when to look
// again come out. Nothing is due while a line stands, so nothing runs then. The phones hold the same rules
// (`StepLine.swift`, `StepLine.kt`).

/** Speed (letters a second), the least a finished line stands, and the least time between two changes (30 a second). */
export const STEP_TIMING = { write: 42, erase: 95, hold: 550, frame: 1000 / 30 } as const;

export interface StepLine {
  /** The step being written, standing or being deleted. */
  target: string;
  phase: "write" | "rest" | "erase";
  /** When this phase began. */
  at: number;
}

const letters = (s: string): string[] => Array.from(s);

export const beginStep = (step: string, now: number): StepLine => ({ target: step, phase: "write", at: now });
/** A line that stands already: back in sight, it shows the step there is now, whole. */
export const standingStep = (step: string, now: number): StepLine => ({ target: step, phase: "rest", at: now });

/** The line at `now`, with `step` the newest there is. `next`: how long until it changes again by itself; none while it
 *  stands and there is nothing newer. `calm` (reduced motion): whole steps, no letters. */
export function advanceStep(line: StepLine, now: number, step: string, calm = false): { line: StepLine; shown: string; next?: number } {
  const T = STEP_TIMING;
  const all = letters(line.target);
  const spent = Math.max(0, now - line.at);
  const due = (done: number, rate: number): number => Math.max(T.frame, ((done + 1) / rate) * 1000 - spent);
  if (line.phase === "write") {
    const n = calm ? all.length : Math.floor((spent / 1000) * T.write);
    if (n < all.length) return { line, shown: all.slice(0, n).join(""), next: due(n, T.write) };
    return advanceStep({ target: line.target, phase: "rest", at: now }, now, step, calm);
  }
  if (line.phase === "rest") {
    if (step === line.target) return { line, shown: line.target };
    if (spent < T.hold) return { line, shown: line.target, next: T.hold - spent };
    return advanceStep(calm ? standingStep(step, now) : { target: line.target, phase: "erase", at: now }, now, step, calm);
  }
  const gone = calm ? all.length : Math.floor((spent / 1000) * T.erase);
  if (gone < all.length) return { line, shown: all.slice(0, all.length - gone).join(""), next: due(gone, T.erase) };
  // Deleted: the newest step is next, whatever passed meanwhile.
  return advanceStep(beginStep(step, now), now, step, calm);
}
