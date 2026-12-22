// MOSS's Quiet parts in an editor's checkout (vendor/craft/README.md, "Quiet"): the two shared Rust files
// every editor gets as they are, and the few measures an editor spells out in hundreds of places. Those are
// changed here by name, so the editor's patch holds what was designed and not the same number a hundred times.
import { copyFileSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import quiet from "../../vendor/craft/quiet/editors.json";

export interface Measure { from: string; to: string; }

/** Corners of 8 on everything a pointer presses, and rows with room for a 30 point field. */
const MEASURES: Record<string, Measure[]> = {
  figcraft: [
    { from: "CornerRadius::same(5)", to: "CornerRadius::same(8)" },
    { from: "CornerRadius::same(6)", to: "CornerRadius::same(8)" },
    { from: "row(ui, 32.0, ", to: "row(ui, 36.0, " },
  ],
};

/** The editors in the Quiet style; the panels, the pictures and craft-build read the same list. */
export const quietEditors: readonly string[] = quiet;

/** `source` with every measure changed, and how many of each were found. */
export function measured(source: string, measures: readonly Measure[]): { text: string; found: number[] } {
  let text = source;
  const found = measures.map(({ from, to }) => {
    const parts = text.split(from);
    text = parts.join(to);
    return parts.length - 1;
  });
  return { text, found };
}

/** Puts the parts in `dir` (an editor's checkout with its patches applied). A measure that is nowhere is an
 *  error: the editor changed under it. The editors' own tests keep the numbers they were written with. */
export function putQuiet(id: string, dir: string, from: string): void {
  if (!quietEditors.includes(id)) return;
  const measures = MEASURES[id] ?? [];
  const src = join(dir, "crates/ui-egui/src");
  copyFileSync(join(from, "moss_quiet.rs"), join(src, "moss_quiet.rs"));
  copyFileSync(join(from, "moss_quiet_web.rs"), join(dir, `apps/${id}-web/src/moss_quiet_web.rs`));
  const total = measures.map(() => 0);
  for (const file of readdirSync(src, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".rs") && !/tests?(\.rs$|\/)/.test(f))) {
    const path = join(src, file);
    const text = readFileSync(path, "utf8");
    const out = measured(text, measures);
    out.found.forEach((n, i) => (total[i]! += n));
    if (out.text !== text) writeFileSync(path, out.text);
  }
  measures.forEach((m, i) => {
    if (total[i] === 0) throw new Error(`${id}: ${m.from} is nowhere in the editor`);
  });
  console.log(`[craft] ${id}: Quiet parts in place, ${measures.map((m, i) => `${total[i]} × ${m.from.trim()} → ${m.to.trim()}`).join(", ")}`);
}
