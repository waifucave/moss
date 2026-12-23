// One turn's changes out of its edits: each file once, with what every edit of it changed, in the order they were made. The engine keeps
// the lines (`session.turnChanges`); the conversation says which edits there were, so what isn't kept is seen to be missing. Pure.
import { S } from "./strings";
import type { DiffFile, DiffHunk } from "./types";

/** One edit of one file, as the conversation has it. */
export interface MadeEdit { call: string; path: string; added?: number; removed?: number; change?: "added" | "deleted" | "renamed" }
/** One the engine kept; without `hunks`, too large to keep. */
export interface KeptEdit { call: string; path: string; hunks?: DiffHunk[] }

const keyOf = (e: { call: string; path: string }): string => JSON.stringify([e.call, e.path]);

/** `missing`: edits of which nothing at all is kept. */
export function turnFiles(made: readonly MadeEdit[], kept: readonly KeptEdit[]): { files: DiffFile[]; missing: boolean } {
  const by = new Map(kept.map((k) => [keyOf(k), k]));
  const files = new Map<string, { file: DiffFile; hunks: DiffHunk[]; lost: number; large: number; first?: MadeEdit["change"]; last?: MadeEdit["change"] }>();
  let missing = false;
  for (const e of made) {
    const f = files.get(e.path) ?? { file: { path: e.path, status: "modified" as const, added: 0, removed: 0 }, hunks: [], lost: 0, large: 0, ...(e.change !== undefined ? { first: e.change } : {}) };
    files.set(e.path, f);
    f.last = e.change;
    f.file.added += e.added ?? 0;
    f.file.removed += e.removed ?? 0;
    const k = by.get(keyOf(e));
    // The headings with their numbers are the patch's, not the person's: a line parts the places.
    if (k?.hunks !== undefined) f.hunks.push(...k.hunks.map((h) => ({ header: "", lines: h.lines })));
    else if (k !== undefined) f.large++;
    else if (e.added !== 0 || e.removed !== 0) { f.lost++; missing = true; }
  }
  return {
    missing,
    files: [...files.values()].map(({ file, hunks, lost, large, first, last }) => ({
      ...file,
      status: last === "deleted" ? "deleted" as const : first === "added" ? "added" as const : first === "renamed" || last === "renamed" ? "renamed" as const : "modified" as const,
      ...(hunks.length > 0 ? { hunks } : {}),
      ...(lost + large === 0 ? {} : hunks.length > 0 ? { note: S.partKept } : large > 0 ? { tooLarge: true } : { note: S.notKept }),
    })),
  };
}
