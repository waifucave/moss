// A tool's answer that is too long to be handed over whole. The engine hands on an answer of up to 1 MiB, and the agent runtime keeps one that is
// long for a model in a file it names, whole: so an answer is only shortened past the first, always by whole items, saying how many
// there are and how to ask for the rest. A plain cut in the middle would leave text nobody can read.

/** The most an answer may be, as the engine counts it (its text as JSON), with room for the lines around it. */
export const HANDED_MAX = 1_000_000;
const size = (text: string): number => JSON.stringify(text).length;
const written = (v: unknown): string => JSON.stringify(v ?? null, null, 1) ?? "null";
const count = (n: number): string => n.toLocaleString("en-US");
type Holder = Record<string | number, unknown>;

/** `v` as JSON, whole while it can be handed over. Past that its longest list (or text) keeps its first items, and a line before the JSON says
 *  which, how many of how many, and `more`: how to ask for the rest. */
export function fitted(v: unknown, more = "", max = HANDED_MAX): string {
  const whole = written(v);
  if (size(whole) <= max) return whole;
  const root: Holder = { "": JSON.parse(whole) };
  const cuts = new Map<string, { shown: number; of: number; what: string }>();
  let text = whole;
  for (let i = 0; i < 64 && size(text) > max; i++) {
    const over = size(text) - max;
    let at: Holder = root, key: string | number = "", path = "";
    for (;;) {
      const node = at[key];
      if (node === null || typeof node !== "object") break;
      const kids: [string | number, number][] = Array.isArray(node) ? node.map((x, n) => [n, size(written(x))]) : Object.entries(node).map(([k, x]) => [k, size(written(x))]);
      const big = kids.reduce((a, b) => (b[1] > a[1] ? b : a), ["", 0] as [string | number, number]);
      // Many items of about one size are what is cut; one that is most of its list is looked into.
      if (Array.isArray(node) && (kids.length === 0 || big[1] * 2 <= kids.reduce((n, k) => n + k[1], 0))) break;
      if (big[1] === 0) break;
      at = node as Holder;
      key = big[0];
      path += typeof key === "number" ? `[${key}]` : `${path === "" ? "" : "."}${key}`;
    }
    const node = at[key];
    const name = path === "" ? "the list" : path;
    // What the node takes where it stands (its indentation too), and the share of it that may stay.
    const takes = Array.isArray(node) || typeof node === "string" ? size(text) - size(((at[key] = Array.isArray(node) ? [] : ""), written(root[""]))) : 0;
    const share = takes > over ? 1 - (over * 1.01 + 64) / takes : 0;
    if (Array.isArray(node)) {
      const n = Math.max(0, Math.min(Math.floor(node.length * share), node.length - 1));
      cuts.set(name, { shown: n, of: cuts.get(name)?.of ?? node.length, what: "items" });
      at[key] = node.slice(0, n);
    } else if (typeof node === "string" && node.length > 0) {
      const n = Math.max(0, Math.min(Math.floor(node.length * share), node.length - 1));
      cuts.set(name, { shown: n, of: cuts.get(name)?.of ?? node.length, what: "characters" });
      at[key] = node.slice(0, n);
    } else break;
    text = written(root[""]);
  }
  const said = [...cuts].map(([name, c]) => `${name}: the first ${count(c.shown)} of ${count(c.of)} ${c.what}`).join("; ");
  return `Too long to hand over whole. Here is ${said}.${more === "" ? "" : ` ${more}`}\n${text}`;
}

/** Plain text (a program's own words) the same way, by whole lines. */
export function fittedLines(t: string, more = "", max = HANDED_MAX): string {
  if (size(t) <= max) return t;
  const lines = t.split("\n");
  let n = 0;
  for (let left = max - 512; n < lines.length; n++) if ((left -= size(lines[n]!)) < 0) break;
  return `Too long to hand over whole. Here are the first ${count(n)} of ${count(lines.length)} lines.${more === "" ? "" : ` ${more}`}\n${lines.slice(0, n).join("\n")}`;
}

/** Text that is JSON more often than not. */
export function fittedText(t: string, more = "", max = HANDED_MAX): string {
  if (size(t) <= max) return t;
  try {
    return fitted(JSON.parse(t), more, max);
  } catch {
    return fittedLines(t, more, max);
  }
}

/** A range of a sheet as `sheet.read` answers it, a row on a line; with more rows than can be handed over, the range to read on with. */
export function fittedCells(v: unknown, max = HANDED_MAX): string {
  const r = v as { range?: unknown; sheet?: unknown; values?: unknown } | null;
  if (r === null || typeof r !== "object" || !Array.isArray(r.values)) return fitted(v, "", max);
  const rows = r.values.map((x) => JSON.stringify(x) ?? "null");
  let n = 0;
  for (let left = max - 512; n < rows.length; n++) if ((left -= size(rows[n]!) + 2) < 0) break;
  const a1 = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(String(r.range));
  const body = `{"sheet": ${JSON.stringify(r.sheet ?? null)}, "range": ${JSON.stringify(n < rows.length && a1 !== null ? `${a1[1]}${a1[2]}:${a1[3]}${Number(a1[2]) + n - 1}` : r.range ?? null)}, "values": [\n${rows.slice(0, n).join(",\n")}\n]}`;
  if (n === rows.length) return body;
  return `Too long to hand over whole. Here are the first ${count(n)} of ${count(rows.length)} rows.${a1 === null ? " Read a smaller range." : ` Read on with range "${a1[1]}${Number(a1[2]) + n}:${a1[3]}${a1[4]}".`}\n${body}`;
}
