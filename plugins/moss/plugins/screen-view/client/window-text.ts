import { windowWords } from "@waifucave/moss-plugin-sdk/ui";
import en from "../locales/en.json" with { type: "json" };

export const windowText = windowWords(en.strings);

type Key = keyof typeof en.strings;
/** Each sentence another environment or its picture says, as it comes (English), with the values in it. */
const SAID = (Object.entries(en.strings) as [Key, string][]).filter(([key]) => key.startsWith("moss.screen-view.said.")).map(([key, text]) => {
  const names: string[] = [];
  const parts = text.split(/\{(\w+)\}/).map((part, i) => (i % 2 === 0 ? part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : (names.push(part), "(\\S+)")));
  return { key, names, sentence: new RegExp(`^${parts.join("")}$`) };
});

/** What an environment with an older MOSS says of itself, and what it says now. */
const OLDER: Readonly<Record<string, string>> = {
  "this computer is locked or showing a Windows security prompt; the view comes back when it closes": "this environment is locked or showing a Windows security prompt; the view comes back when it closes",
  "waiting for someone at the computer to allow it": "waiting for someone at the environment to allow it",
};

/** Such a sentence in the window's language; one this window doesn't know (another version's) as it came. */
export function said(sentenceThere: string): string {
  const text = OLDER[sentenceThere] ?? sentenceThere;
  for (const { key, names, sentence } of SAID) {
    const m = sentence.exec(text);
    if (m !== null) return windowText(key, Object.fromEntries(names.map((name, i) => [name, m[i + 1]!])));
  }
  return text;
}
