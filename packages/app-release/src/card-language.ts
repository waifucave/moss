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
/** The rows such a value stands in, by the engine's own headings, and the headings that say a card is about a setting: "To" on any other card is
 *  who something goes to. */
const CHANGES: ReadonlySet<string> = new Set(["Now", "To", "New value"]), SETTINGS: ReadonlySet<string> = new Set(["Now", "Setting", "Tools"]);

export function cardWord(english: string, language?: string): string {
  return language && /^ja(?:-|$)/i.test(language) ? japanese.get(english) ?? english : english;
}

/** One row of a card among its rows: its heading, and its value where that is what a setting is or would be. Any other value is a name or somebody's
 *  own words and stays. */
export function cardRow(row: { label: string; value: string }, rows: readonly { label: string }[], language?: string): { label: string; value: string } {
  const change = CHANGES.has(row.label) && language !== undefined && /^ja(?:-|$)/i.test(language) && rows.some((r) => SETTINGS.has(r.label));
  return { label: change ? values.get(row.label) ?? cardWord(row.label, language) : cardWord(row.label, language), value: change ? values.get(row.value) ?? row.value : row.value };
}
