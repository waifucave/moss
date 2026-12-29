// Both apps draw these controls in the main process. Card options still
// travel with the engine's English text. Match whole labels only, after
// choosing their display form. No plugin tables, received translations,
// replacements inside a sentence, or changes to the card being answered.
import en from "./locales/en.json" with { type: "json" };
import ja from "./locales/ja.json" with { type: "json" };

const japanese = new Map<string, string>();
/** What a setting is or would be, where that is one of the engine's own few words: apart from the labels, since "Ask" or "On" can be a name elsewhere. */
const values = new Map<string, string>();
for (const key of Object.keys(en.strings) as (keyof typeof en.strings)[]) {
  (key.startsWith("moss.card.v.") ? values : japanese).set(en.strings[key], ja.strings[key]);
}
/** The rows such a value stands in, by the engine's own headings. */
const CHANGES: ReadonlySet<string> = new Set(["Now", "To", "New value"]);

export function cardWord(english: string, language?: string): string {
  return language && /^ja(?:-|$)/i.test(language) ? japanese.get(english) ?? english : english;
}

/** A row's value: said in the person's language only beside "Now", "To" or "New value"; anywhere else it is a name or their own words. */
export function cardValue(label: string, english: string, language?: string): string {
  return language && /^ja(?:-|$)/i.test(language) && CHANGES.has(label) ? values.get(english) ?? english : english;
}
