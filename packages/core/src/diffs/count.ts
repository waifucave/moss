// How many lines a change added and removed: the numbers alone, with no patch and nothing kept (`myers.ts` makes a patch and
// keeps its trace). The fewest lines that turn one text into the other, as git counts them.

/** The most of one side that is counted (UTF-16 units). */
export const COUNT_TEXT_MAX = 2 * 1024 * 1024;
/** The most changed lines a mixed change is followed for: past it there are no numbers, rather than numbers that are too large. */
export const COUNT_CHANGED_MAX = 4_000;

/** A text's lines. Whether its last line ends in a line break is not a line of its own: an agent hands a stretch of a file with none. */
function linesOf(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** The lines added and removed between `before` and `after`; undefined for a change too large to count. */
export function countLines(before: string, after: string): { added: number; removed: number } | undefined {
  if (before === after) return { added: 0, removed: 0 };
  if (before.length > COUNT_TEXT_MAX || after.length > COUNT_TEXT_MAX) return undefined;
  const a = linesOf(before);
  const b = linesOf(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const n = endA - start;
  const m = endB - start;
  if (n === 0 || m === 0) return { added: m, removed: n };
  // Lines as numbers, so each comparison below is one of two whole numbers.
  const ids = new Map<string, number>();
  const idOf = (line: string): number => {
    const known = ids.get(line);
    if (known !== undefined) return known;
    ids.set(line, ids.size);
    return ids.size - 1;
  };
  const x0 = Int32Array.from({ length: n }, (_, i) => idOf(a[start + i]!));
  const y0 = Int32Array.from({ length: m }, (_, i) => idOf(b[start + i]!));
  // Myers' greedy walk: the least number of single added and removed lines that reaches the end of both.
  const most = Math.min(n + m, COUNT_CHANGED_MAX);
  const at = most + 1;
  const v = new Int32Array(2 * most + 3);
  for (let d = 0; d <= most; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[at + k - 1]! < v[at + k + 1]!) ? v[at + k + 1]! : v[at + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && x0[x] === y0[y]) { x++; y++; }
      v[at + k] = x;
      if (x >= n && y >= m) return { added: (d + m - n) / 2, removed: (d - m + n) / 2 };
    }
  }
  return undefined;
}
