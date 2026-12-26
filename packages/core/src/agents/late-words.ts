// The line over a turn a session of the person's own begins by itself, once what its agent ran in the background has ended: what it was and how long
// it took. Every client shows the line as it comes, so its words are made here, once.
import type { KeptTask } from "../sessions/work/tasks";
import { LATE_RESULT_NOTE } from "./driver";

/** As much of a name as stands on the line, and as many names. */
const NAME_MAX = 100, NAMED_MAX = 3;

/** "9s", "2m 05s", "5h 15m". */
export function tookWords(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000)), m = Math.floor(s / 60), h = Math.floor(m / 60);
  const two = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}h ${two(m % 60)}m` : m > 0 ? `${m}m ${two(s % 60)}s` : `${s}s`;
}

/** A name on one line; a long one ends at a word. */
function nameOf(title: string): string {
  const line = title.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim();
  if (line.length <= NAME_MAX) return line;
  const cut = line.slice(0, NAME_MAX + 1);
  return cut.slice(0, Math.max(cut.lastIndexOf(" "), NAME_MAX / 2)).trim();
}

/** The line for the tasks of these ids; with none of them known it is the plain one. */
export function lateWords(tasks: readonly KeptTask[], ids: readonly string[]): string {
  const ended = tasks.filter((t) => ids.includes(t.id));
  if (ended.length === 0) return LATE_RESULT_NOTE.text;
  const one = (t: KeptTask) => `${nameOf(t.title)} (${t.failed === true ? "failed after " : ""}${tookWords((t.endedAt ?? t.startedAt) - t.startedAt)})`;
  const more = ended.length - NAMED_MAX;
  return `${LATE_RESULT_NOTE.text}: ${ended.slice(0, NAMED_MAX).map(one).join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}
