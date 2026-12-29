import { windowText } from "./window-text";
import en from "../locales/en.json" with { type: "json" };

/** What a part beside a bot is, in the words of the row's chips (the labels `contributionLabels` gives: packages/plugin-sdk/src/manifest/labels.ts). */
const chipWords = new Map<string, keyof typeof en.strings>();
for (const key of Object.keys(en.strings) as (keyof typeof en.strings)[]) {
  const value = en.strings[key];
  if (key.startsWith("moss.plugin-index.chip.") && typeof value === "string") chipWords.set(value, key);
}
export function chip(word: string): string {
  const key = chipWords.get(word === "Computer" ? "Computer use" : word);
  return key ? windowText(key) : word;
}
