// What the engine says is English, whole: the phones, the command, a log and a model read the same sentence. A window that draws one says it in
// the person's language here, and only here: the sentence is matched by its fixed parts, a name in it kept as it is, and one that isn't known (from a
// newer environment, or another plugin) stays as it came. `apps/desktop/test/said-words.test.ts` holds the table to the engine's own sources.
import en from "./said/en.json" with { type: "json" };
import ja from "./said/ja.json" with { type: "json" };
import { windowLanguage, windowWords, type LocaleValue } from "./strings";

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

/** `said` as `text` ended: with a full stop where that had one. */
export function endedAs(text: string, said: string): string {
  return /\.$/.test(text.trim()) ? (/[。！？.!?）]$/.test(said) ? said : `${said}。`) : said.replace(/。$/, "");
}

/** A table's sentences in the window's language. What stands for a name can be a sentence of the table's too (the reason in "Not delivered: …"). */
export function saidBy<K extends string>(english: Readonly<Record<K, LocaleValue>>, say: (key: K, params?: Readonly<Record<string, string>>) => string, prefix: string): (text: string) => string {
  const find = sentencesOf(english, prefix);
  const words = (text: string): string => {
    if (text === "" || /^en(?:-|$)/i.test(windowLanguage())) return text;
    const found = find(text);
    return found === undefined ? text : endedAs(text, say(found.key, Object.fromEntries(Object.entries(found.names).map(([n, v]) => [n, v.includes(" ") ? words(v) : v]))));
  };
  return words;
}

/** A sentence the engine or MOSS sent, in the window's language. */
export const saidWords = saidBy(en.strings, windowWords(en.strings, ja.strings), "moss.kit.said.");

/** An error's own words for the person, in the window's language: the engine's sentence, without the names of the call and of the error it came as. */
export function errorWords(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return saidWords(raw.replace(/^Error invoking remote method '[^']*':\s*/, "").replace(/^(?:[A-Za-z]*Error:\s*)+/, "").replace(/^the engine said:\s*/, "").replace(/^[a-z][A-Za-z]*(?:\.[A-Za-z]+)+: /, ""));
}
