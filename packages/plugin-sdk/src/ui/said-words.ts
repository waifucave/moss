// What the engine says is English, whole: the phones, the command, a log and a model read the same sentence. A window that draws one says it in
// the person's language here, and only here: the sentence is matched by its fixed parts, a name in it kept as it is, and one that isn't known (from a
// newer environment, or another plugin) stays as it came. `apps/desktop/test/said-words.test.ts` holds the table to the engine's own sources.
import en from "./said/en.json" with { type: "json" };
import ja from "./said/ja.json" with { type: "json" };
import { sentencesOf } from "./sentences";
import { windowLanguage, windowWords, type LocaleValue } from "./strings";

export { sentencesOf };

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

/** One of the table's sentences, by its key. */
export const saidText = windowWords(en.strings, ja.strings);

/** A sentence the engine or MOSS sent, in the window's language. */
export const saidWords = saidBy(en.strings, saidText, "moss.kit.said.");

/** An error's own words for the person, in the window's language: the engine's sentence, without the names of the call and of the error it came as. */
export function errorWords(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return saidWords(raw.replace(/^Error invoking remote method '[^']*':\s*/, "").replace(/^(?:[A-Za-z]*Error:\s*)+/, "").replace(/^the engine said:\s*/, "").replace(/^[a-z][A-Za-z]*(?:\.[A-Za-z]+)+: /, ""));
}
