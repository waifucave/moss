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

/** What ended, the oldest first; with nothing known of it, the plain line. */
export function lateWords(ended: readonly KeptTask[]): string {
  if (ended.length === 0) return LATE_RESULT_NOTE.text;
  const one = (t: KeptTask) => `${nameOf(t.title)} (${t.failed === true ? "failed after " : ""}${tookWords((t.endedAt ?? t.startedAt) - t.startedAt)})`;
  const more = ended.length - NAMED_MAX;
  return `${LATE_RESULT_NOTE.text}: ${ended.slice(0, NAMED_MAX).map(one).join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}

/** Which of a session's tasks such a turn is about: those that ended since its last turn did. (One that ended in that turn's very last moment is
 *  told by the turn after it, so where none ended since, it is the last one nobody has been told of.) */
export class LateTasks {
  /** Ended by the end of the last turn; told of on a line. */
  #before = new Set<string>();
  readonly #told = new Set<string>();

  turnEnded(tasks: readonly KeptTask[]): void { this.#before = new Set(tasks.filter((t) => t.endedAt !== undefined).map((t) => t.id)); }

  /** What ended and is told of now. */
  take(tasks: readonly KeptTask[]): KeptTask[] {
    // (The agents of a task of many are told of with it; a connector's work comes with a line of its own.)
    const open = tasks.filter((t) => t.endedAt !== undefined && t.of === undefined && t.connector !== true && !this.#told.has(t.id));
    const since = open.filter((t) => !this.#before.has(t.id)), now = since.length > 0 ? since : open.slice(-1);
    for (const t of now) this.#told.add(t.id);
    return now;
  }
}
