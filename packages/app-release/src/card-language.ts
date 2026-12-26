// Both apps draw these controls in the main process. Card options still
// travel with the engine's English text. Match whole labels only, after
// choosing their display form. No plugin tables, received translations,
// replacements inside a sentence, or changes to the card being answered.
import en from "./locales/en.json" with { type: "json" };
import ja from "./locales/ja.json" with { type: "json" };

const japanese = new Map<string, string>();
for (const key of Object.keys(en.strings) as (keyof typeof en.strings)[]) {
  japanese.set(en.strings[key], ja.strings[key]);
}

export function cardWord(english: string, language?: string): string {
  return language && /^ja(?:-|$)/i.test(language) ? japanese.get(english) ?? english : english;
}
