// A sentence of a table by its fixed parts. Pure: the windows look one up to say it in their language, the engine to send its key.
import type { LocaleValue } from "./strings";

/** A table of whole sentences by its keys under `prefix`: the key a text is, with the values of its `{names}`. A sentence starts with a small or a
 *  capital letter, and ends with or without its full stop, as the place that draws it had it. `sure`: the text splits into its names in one way. */
export function sentencesOf<K extends string>(english: Readonly<Record<K, LocaleValue>>, prefix: string): (text: string) => { key: K; names: Record<string, string>; sure: boolean } | undefined {
  let table: { whole: Map<string, K>; shaped: { key: K; shape: RegExp; other: RegExp; names: string[]; fixed: number }[] } | undefined;
  const plain = (text: string): string => (text.slice(0, 1).toLowerCase() + text.slice(1)).replace(/\.$/, "");
  const like = (parts: readonly string[], any: string): RegExp => new RegExp(`^${parts.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(any)}$`);
  // Read once a window in another language asks: an English one never does.
  const read = (): NonNullable<typeof table> => {
    const whole = new Map<string, K>(), shaped: NonNullable<typeof table>["shaped"] = [];
    for (const key of Object.keys(english) as K[]) {
      const value = english[key];
      if (!key.startsWith(prefix) || typeof value !== "string") continue;
      const text = plain(value), names = [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
      if (names.length === 0) { whole.set(text, key); continue; }
      const parts = text.split(/\{\w+\}/);
      shaped.push({ key, names, fixed: parts.join("").length, shape: like(parts, "([^]*?)"), other: like(parts, "([^]*)") });
    }
    // The one with more words of its own first.
    return { whole, shaped: shaped.sort((a, b) => b.fixed - a.fixed) };
  };
  return (text) => {
    table ??= read();
    const kept = text.trim().replace(/\.$/, ""), line = plain(text.trim()), key = table.whole.get(line);
    if (key !== undefined) return { key, names: {}, sure: true };
    for (const { key: k, shape, other, names } of table.shaped) {
      // A name at the start keeps its capital: both are tried.
      const of = shape.test(kept) ? kept : line, m = shape.exec(of);
      if (m !== null) return { key: k, names: Object.fromEntries(names.map((n, i) => [n, m[i + 1]!])), sure: other.exec(of)!.every((v, i) => v === m[i]) };
    }
    return undefined;
  };
}
