// A data page keeps its last complete table. Only an explicit refresh reads a source again.
export type Cell = string | number | boolean | null;
export interface Table { columns: string[]; rows: Cell[][] }
/** `behind`: this database's newest rows go to a file beside it, which isn't read. True: that file is there and holds something;
 *  "unknown": nobody could look (a file chosen with the picker).
 *  `encoding`: the text was read as this, not as UTF-8. */
export interface Source { name: string; path?: string; table?: string; tables?: string[]; behind?: true | "unknown"; encoding?: "shift_jis" }
export const charts = ["bar", "line", "none"] as const;
export const comparisons = ["contains", "equals", "above", "below"] as const;
export interface Options {
  question?: string;
  search?: string;
  filter?: { column: string; op: typeof comparisons[number]; value: string } | null;
  sort?: { column: string; descending?: boolean } | null;
  chart?: typeof charts[number];
  label?: string;
  measure?: string;
}
export interface DataPage extends Table, Options { version: 1; source?: Source }
export const emptyPage = (): DataPage => ({ version: 1, columns: [], rows: [] });
export const sources = ["csv", "json", "sqlite", "sqlite3", "db"];
export const numeric = (v: Cell | undefined) => {
  if (typeof v === "number") return v;
  if (typeof v !== "string" || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(v.trim())) return undefined;
  return Number.isFinite(Number(v)) ? Number(v) : undefined;
};
const cell = (v: unknown) => v === null || typeof v === "boolean" || typeof v === "string" || Number.isFinite(v);
export function dataPage(input: unknown): DataPage {
  const d = input as DataPage;
  if (d?.version !== 1 || !Array.isArray(d.columns) || !Array.isArray(d.rows)
    || !d.columns.every(s => typeof s === "string" && s.trim()) || d.columns.length !== new Set(d.columns).size
    || !d.rows.every(row => Array.isArray(row) && row.length === d.columns.length && row.every(cell))) throw new Error("Expected named columns and a value for each column in every row.");
  const source = d.source;
  if (source !== undefined && (!source || typeof source.name !== "string" || source.path !== undefined && typeof source.path !== "string"
    || source.encoding !== undefined && source.encoding !== "shift_jis" || source.table !== undefined && typeof source.table !== "string" || source.tables !== undefined && (!Array.isArray(source.tables) || source.tables.some(t => typeof t !== "string")))) throw new Error("Check the source name and table.");
  if ((d.filter && (!comparisons.includes(d.filter.op) || typeof d.filter.value !== "string" || !d.columns.includes(d.filter.column))) ||
    (d.sort && (!d.columns.includes(d.sort.column) || d.sort.descending !== undefined && typeof d.sort.descending !== "boolean")) ||
    (d.chart !== undefined && !charts.includes(d.chart)) || [d.search, d.question].some(v => v !== undefined && typeof v !== "string") ||
    [d.measure, d.label].some(s => s !== undefined && !d.columns.includes(s))) throw new Error("Check the column names and view settings.");
  return d;
}

/** Quoted fields can contain line breaks and commas. Keep leading zeros and empty trailing cells. */
export function csv(text: string): Table {
  const rows: string[][] = [];
  let row: string[] = [], field = "", quoted = false, closed = false;
  const end = () => { row.push(field); field = ""; closed = false; };
  const newline = () => { if (row.length || field || closed) { end(); rows.push(row); row = []; } };
  text = text.replace(/^\uFEFF/, "");
  for (let n = 0; n < text.length; n++) {
    const ch = text[n]!;
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (text[n + 1] === '"') { field += '"'; n++; }
      else { quoted = false; closed = true; }
    } else if (ch === ",") end();
    else if (ch === "\n" || ch === "\r") { newline(); if (ch === "\r" && text[n + 1] === "\n") n++; }
    else if (closed) throw new Error("Unexpected text after a quoted CSV field.");
    else if (ch === '"' && !field) quoted = true;
    else field += ch;
  }
  if (quoted) throw new Error("A quoted CSV field has no closing quote.");
  newline();
  const columns = rows.shift()?.map(s => s.trim());
  if (!columns?.length) throw new Error("The first row needs column names.");
  return { columns, rows };
}

export function records(input: unknown): Table {
  if (input && typeof input === "object" && "columns" in input && "rows" in input) {
    const { rows, columns } = dataPage({ ...(input as Table), version: 1 });
    return { rows, columns };
  }
  if (!Array.isArray(input) || !input.length || input.some(v => !v || typeof v !== "object" || Array.isArray(v))) throw new Error("Use a JSON array of records or a table with columns and rows.");
  const columns = [...new Set(input.flatMap(v => Object.keys(v)))];
  if (!columns.length) throw new Error("The records have no columns.");
  return { columns, rows: input.map(v => columns.map(k => !Object.hasOwn(v, k) ? null : cell(v[k]) ? v[k] : JSON.stringify(v[k]))) };
}

/** A page read from a database that writes ahead, with what is known of the file beside it: none or an empty one, nothing is missing. */
export async function whetherBehind(page: DataPage, stat: ((path: string) => Promise<{ size: number } | null>) | undefined): Promise<DataPage> {
  const { behind, ...source } = page.source ?? { name: "" };
  if (behind === undefined) return page;
  const log = source.path === undefined ? undefined : await stat?.(source.path + "-wal").catch(() => undefined);
  return log === null || log?.size === 0 ? { ...page, source } : { ...page, source: { ...source, behind: log === undefined ? "unknown" : true } };
}

const isCsv = (source: Source) => source.name.toLowerCase().endsWith(".csv");
const decoded = (encoding: "utf-8" | "shift_jis", bytes: Uint8Array): string | undefined => {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
};

/** A text source as a page. UTF-8 first; a CSV that isn't, and is Shift_JIS throughout as Excel saves it in Japan, is read as that
 *  and says so. Anything else is refused: guessed at, its letters could be read as others. */
export function fromBytes(source: Source, bytes: Uint8Array): DataPage {
  const text = decoded("utf-8", bytes);
  if (text !== undefined) return fromText(source, text);
  const japanese = isCsv(source) ? decoded("shift_jis", bytes) : undefined;
  // A pair that is no character decodes to a private one: another encoding's text, not Japanese.
  if (japanese !== undefined && !/[\uE000-\uF8FF]/.test(japanese)) return fromText({ ...source, encoding: "shift_jis" }, japanese);
  throw new Error("This file isn't saved as UTF-8 text. Save it as UTF-8 and choose it again.");
}
const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error("This isn't valid JSON.");
  }
};

export function fromText(source: Source, text: string): DataPage {
  return fromTable(isCsv(source) ? csv(text) : records(parsed(text)), source);
}

export function fromTable(table: Table, source?: Source): DataPage {
  const { columns, rows } = dataPage({ version: 1, ...table });
  const n = columns.findIndex((_, i) => rows.some(r => numeric(r[i]) !== undefined) && rows.every(r => r[i] === null || r[i] === "" || numeric(r[i]) !== undefined));
  const measure = columns[n], label = columns.find((_, i) => i !== n) ?? columns[0];
  return { version: 1, columns, rows, measure, label, chart: "bar", source };
}

/** A refresh reuses settings only where the source still has the columns they name. */
export function refreshed(old: DataPage, next: DataPage): DataPage {
  const has = (v?: string) => v !== undefined && next.columns.includes(v);
  return { ...next, question: old.question, search: old.search, chart: old.chart ?? next.chart,
    filter: has(old.filter?.column) ? old.filter : null, sort: has(old.sort?.column) ? old.sort : null,
    label: has(old.label) ? old.label : next.label, measure: has(old.measure) ? old.measure : next.measure };
}

const value = (v: Cell | undefined) => String(v ?? "").toLowerCase();
const collate = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
export function query(d: DataPage) {
  const { columns, filter, sort } = d;
  const term = d.search?.trim().toLowerCase(), fi = columns.indexOf(filter?.column ?? ""), si = columns.indexOf(sort?.column ?? "");
  const rows = d.rows.filter(row => {
    if (term && !row.some(v => value(v).includes(term))) return false;
    if (!filter || !filter.value) return true;
    const v = row[fi], test = value(filter.value);
    if (filter.op === "equals") return value(v) === test;
    if (filter.op === "contains") return value(v).includes(test);
    const n = numeric(v), limit = numeric(filter.value);
    return n !== undefined && limit !== undefined && (filter.op === "above" ? n > limit : n < limit);
  });
  if (sort) rows.sort((a, b) => {
    const x = numeric(a[si]), y = numeric(b[si]);
    const cmp = x === undefined || y === undefined ? collate.compare(value(a[si]), value(b[si])) : x - y;
    return sort.descending ? -cmp : cmp;
  });
  const label = columns.indexOf(d.label ?? ""), measure = columns.indexOf(d.measure ?? "");
  let sum = 0, count = 0;
  const groups = new Map<string, number>();
  for (const row of rows) {
    const n = measure === -1 ? 1 : numeric(row[measure]);
    if (n === undefined) continue;
    sum += n; count++;
    const key = String(row[label] ?? "");
    groups.set(key, (groups.get(key) ?? 0) + n);
  }
  return { rows, count: rows.length, sum: count ? sum : null, average: count ? sum / count : null, groups: [...groups].map(([label, amount]) => ({ label, amount })) };
}
