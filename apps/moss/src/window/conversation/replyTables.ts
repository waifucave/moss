// A table in a bot's answer: Markdown, drawn in a bubble of its own below the words that lead to it. The columns are as wide as
// what is in them; numbers stand at the end of theirs, so they can be compared; when it is wider than the conversation its first
// column, which says what a row is about, stays while the others move under it, and a long one's heads stay while its rows pass (parts.css).
// The phones hold the same rules (`BotTable`), and bubble-cases.json is the table all three are read against.

interface Node {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: Node[];
}

const BAR = /^ {0,3}\|/;
const RULE_CELL = /^:?-+:?$/;

/** A row's cells as written; a bar after a backslash belongs to its cell. */
function cells(line: string): string[] {
  const inner = line.trim().replace(/^\|/, "").replace(/(^|[^\\])\|$/, "$1");
  return inner.split(/(?<!\\)\|/).map((c) => c.trim());
}

/** The answer with the table it ends in made whole while it is still being written: the heads stand as soon as they come, and
 *  the bars and dashes under them are never seen as words. Any other text as it is. */
export function wholeTable(text: string): string {
  const lines = text.trimEnd().split("\n");
  if (!BAR.test(lines.at(-1)!) || /\n[ \t]*\n[ \t]*$/.test(text)) return text;
  let top = lines.length - 1;
  while (top > 0 && BAR.test(lines[top - 1]!)) top--;
  if (lines.slice(0, top).filter((l) => /^ {0,3}(?:`{3}|~{3})/.test(l)).length % 2 === 1) return text;
  const own = lines.slice(top), head = own[0]!, before = lines.slice(0, top);
  if (own.length === 1) {
    if (head.trim() === "|") return before.join("\n");
    // The size of a number, not a head: |x| = 3.
    if (/^\s*\|[^|\s]+\|\s*[^|\s\w]/.test(head)) return text;
  }
  const heads = cells(head), rule = own[1] === undefined ? [] : cells(own[1]);
  if (own.length > 2 || rule.length === heads.length && rule.every((c) => RULE_CELL.test(c))) {
    return own.length > 2 && own.at(-1)!.trim() === "|" ? [...before, ...own.slice(0, -1)].join("\n") : text;
  }
  if (own[1] !== undefined && !/^[\s|:-]*$/.test(own[1])) return text;
  return [...before, head, `|${heads.map((_, i) => RULE_CELL.test(rule[i] ?? "") ? rule[i] : "---").join("|")}|`].join("\n");
}

const NUMBER = /^[~≈<>≤≥±+−-]*\s?[$€£¥₹]?\s?[+−-]?\d[\d.,:/'’\s]*(?:[%$€£¥₹×°]|\p{L}{1,4})?$/u;
const NOTHING = /^(?:[-–—?]|n\/?a)?$/iu;

const words = (n: Node): string => n.type === "text" ? n.value ?? "" : (n.children ?? []).map(words).join("");
const elements = (n: Node | undefined, ...tags: string[]): Node[] => (n?.children ?? []).filter((c) => c.type === "element" && tags.includes(c.tagName ?? ""));

/** How wide a column of words may be squeezed, in letters: its longest word, and never so far that a cell becomes a tower of lines. */
function least(column: string[]): number {
  const all = Math.max(...column.map((w) => w.length)), word = Math.max(...column.flatMap((w) => w.split(/\s+/)).map((w) => w.length));
  return Math.min(all, Math.max(Math.min(word, 24), 12, Math.min(all / 5, 30)));
}

/** Sets a table's columns: a number's stands at the end (`data-number`), a cell of words has the room its words need. */
export function setColumns(table: Node): Node {
  const rows = elements(table, "thead", "tbody").flatMap((part) => elements(part, "tr")).map((row) => elements(row, "th", "td"));
  const [head, ...body] = rows;
  head?.forEach((cell, at) => {
    const column = body.map((row) => row[at] === undefined ? "" : words(row[at]).trim());
    const own = cell.properties?.align;
    const number = at > 0 && own !== "center" && column.some((w) => NUMBER.test(w)) && column.every((w) => NUMBER.test(w) || NOTHING.test(w));
    const room = `calc(${least([words(cell).trim(), ...column]).toFixed(1)} * var(--letter))`;
    for (const c of rows.map((row) => row[at])) {
      if (c === undefined) continue;
      const { align: _, ...rest } = c.properties ?? {};
      c.properties = { ...rest, ...(c === cell ? { scope: "col" } : {}), ...(number ? { dataNumber: "" } : { style: `min-width:${room}`, ...(own === "center" || own === "right" ? { align: own } : {}) }) };
    }
  });
  for (const row of body) if (row[0]?.tagName === "td") row[0].properties = { ...row[0].properties, role: "rowheader" };
  return table;
}

/** From this many rows on a table keeps its heads in sight (the iPhone's `BotTable.long`). */
const LONG = 9;
export const isLong = (table: Node): boolean => elements(table, "tbody").reduce((n, body) => n + elements(body, "tr").length, 0) >= LONG;

/** A long table that is scrolled past keeps its heads in sight: the style moves them by the table's own height, which only the page
 *  knows. Returns what stops it. */
export function followTables(): () => void {
  const measure = (e: Event): void => {
    if (!(e.target instanceof HTMLElement) || !e.target.classList.contains("messages")) return;
    for (const table of e.target.querySelectorAll<HTMLElement>(".bubble--long")) {
      const height = `${table.offsetHeight}px`, head = `${table.querySelector("thead")?.offsetHeight ?? 0}px`;
      if (table.style.getPropertyValue("--table") !== height) table.style.setProperty("--table", height);
      if (table.style.getPropertyValue("--heads") !== head) table.style.setProperty("--heads", head);
    }
  };
  document.addEventListener("scroll", measure, { capture: true, passive: true });
  return () => document.removeEventListener("scroll", measure, { capture: true });
}
