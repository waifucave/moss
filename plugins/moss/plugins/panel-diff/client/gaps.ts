// The unchanged lines a file's diff leaves out: before its first change, between two, and after its last.
import type { DiffFile, DiffHunk } from "./types";

export interface Gap {
  /** The first line it leaves out, and the last (none after the last change: how long the file is isn't in its diff), by
   *  their numbers on the new side. */
  from: number;
  to?: number;
  /** What added to a new line's number gives its old one. */
  shift: number;
}

function rangeOf(hunk: DiffHunk): { old: number; oldEnd: number; new: number; newEnd: number } | undefined {
  const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(hunk.header);
  if (!m) return undefined;
  // A side with no lines names the line before it.
  const at = (start: string, count: string | undefined) => { const n = count === undefined ? 1 : Number(count); const s = Number(start) + (n === 0 ? 1 : 0); return [s, s + n] as const; };
  const [old, oldEnd] = at(m[1]!, m[2]);
  const [now, newEnd] = at(m[3]!, m[4]);
  return { old, oldEnd, new: now, newEnd };
}

/** What unfolds before each hunk of the file, then after the last; none for a file that is all new or gone. */
export function gapsOf(file: DiffFile): (Gap | undefined)[] {
  const hunks = file.hunks ?? [];
  if (file.status === "added" || file.status === "deleted") return [];
  const out: (Gap | undefined)[] = [];
  let next = 1;
  let shift = 0;
  for (const h of hunks) {
    const r = rangeOf(h);
    if (r === undefined) return [];
    out.push(r.new > next ? { from: next, to: r.new - 1, shift } : undefined);
    next = r.newEnd;
    shift = r.oldEnd - r.newEnd;
  }
  // Fewer than three unchanged lines after the last change: the file ends there.
  const last = hunks.at(-1)?.lines ?? [];
  out.push(last.length >= 3 && last.slice(-3).every((l) => l.kind === "context") ? { from: next, shift } : undefined);
  return out;
}
