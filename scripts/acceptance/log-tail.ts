// What a computers unit that fails before its first row prints of its engines' own logs: the last lines of each
// `daemon-*.log` in the run's logs folder, bounded, so the job's log says what the engine said (the logs are otherwise
// only in the run's artifact). Read-only and never throws: a missing log prints that it is missing.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const TAIL_LINES = 60;
export const TAIL_LINE_MAX = 400;
export const TAIL_TOTAL_MAX = 24 * 1024;

/** The last `lines` lines of `text`, each cut to `lineMax` characters. */
export function lastLines(text: string, lines = TAIL_LINES, lineMax = TAIL_LINE_MAX): string[] {
  return text.split("\n").filter((l) => l.trim() !== "").slice(-lines).map((l) => (l.length > lineMax ? `${l.slice(0, lineMax)}…` : l));
}

/** One printout per log, newest lines first kept: at most `totalMax` characters across all of them. `texts` is each file's name and
 *  its text (undefined when it couldn't be read). */
export function engineLogTails(texts: readonly (readonly [string, string | undefined])[], opts: { lines?: number; lineMax?: number; totalMax?: number } = {}): string[] {
  const out: string[] = [];
  if (texts.length === 0) return ["[acceptance] engine log tail: no engine log"];
  let left = opts.totalMax ?? TAIL_TOTAL_MAX;
  for (const [name, text] of texts) {
    const head = `[acceptance] engine log tail (${name}):`;
    if (text === undefined) {
      out.push(`${head} no engine log`);
      continue;
    }
    let lines = lastLines(text, opts.lines ?? TAIL_LINES, opts.lineMax ?? TAIL_LINE_MAX);
    const size = (ls: string[]): number => head.length + ls.reduce((n, l) => n + l.length + 1, 0);
    if (left <= head.length) {
      out.push(`${head} not shown: the size cap`);
      continue;
    }
    // Over what is left: the oldest lines go first.
    while (lines.length > 0 && size(lines) > left) lines = lines.slice(1);
    if (lines.length === 0) {
      out.push(`${head} (empty)`);
      continue;
    }
    left -= size(lines);
    out.push(`${head}\n${lines.join("\n")}`);
  }
  return out;
}

/** What an engine's log said while a turn went on that never ended, for the job's own log: its lines from `from` on without the loop's
 *  measures, the first and the last ones, bounded. The start is kept too: what a turn waits for is said as it begins. */
export function engineLinesSince(text: string, from: number, lines = 40, lineMax = TAIL_LINE_MAX): string[] {
  const all = lastLines(text.slice(from), Number.MAX_SAFE_INTEGER, lineMax).filter((l) => !/^(\S+ )?\[loop\]/.test(l));
  return all.length <= lines ? all : [...all.slice(0, lines / 2), `(${all.length - lines} more)`, ...all.slice(-lines / 2)];
}

/** The tails of every `daemon-*.log` in `logs`, ready for `console.error`. Never throws. */
export function engineLogTailsIn(logs: string, opts: { lines?: number; lineMax?: number; totalMax?: number } = {}): string[] {
  try {
    const names = readdirSync(logs).filter((f) => /^daemon(-.*)?\.log$/.test(f)).sort();
    return engineLogTails(names.map((n) => {
      try {
        return [n, readFileSync(join(logs, n), "utf8")] as const;
      } catch {
        return [n, undefined] as const;
      }
    }), opts);
  } catch {
    return ["[acceptance] engine log tail: no engine log"];
  }
}
