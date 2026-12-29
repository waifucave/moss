// What the engine's own code says to a person through this command (moss-core's `erase`, `quarantine`, `doctor`, and a card's question), in
// the person's language. The engine says it in English and other programs may read that, so it stays as it is; here a WHOLE line is matched
// against the sentences in the word files under `cli.core.`, and one that isn't there is shown as the engine said it. The apps do the same
// with the engine's labels (plugins/moss/plugins/settings/client/listed-words.ts, packages/app-release/src/card-language.ts).
//
// A name in a sentence (`{path}`) stands for what the engine put there and is shown as it is, except one that starts with `why`: that is
// another of the engine's own sentences.
import type { SettingsEntry } from "@waifucave/moss-protocol";
import en from "./locales/en.json" with { type: "json" };
import settingsEn from "../../../plugins/moss/plugins/settings/locales/en.json" with { type: "json" };
import settingsJa from "../../../plugins/moss/plugins/settings/locales/ja.json" with { type: "json" };
import { cardWord } from "../../app-release/src/card-language";
import { lang, t, type WordKey } from "./words";

interface Said { key: WordKey; line: RegExp; names: string[] }
let sentences: Said[] | undefined;

/** The sentences, those with the most words of their own first: a line two of them fit is the longer one's. */
function said(): Said[] {
  return sentences ??= (Object.entries(en.strings) as [WordKey, string][]).filter(([k]) => k.startsWith("cli.core."))
    .sort((a, b) => b[1].replace(/\{\w+\}/g, "").length - a[1].replace(/\{\w+\}/g, "").length)
    .map(([key, text]) => {
      const names: string[] = [];
      const line = text.split(/(\{\w+\})/).map((part) => {
        const name = /^\{(\w+)\}$/.exec(part)?.[1];
        if (name === undefined) return part.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
        const before = names.indexOf(name);
        if (before >= 0) return `\\${before + 1}`;
        names.push(name);
        return "([\\s\\S]*?)";
      }).join("");
      return { key, line: new RegExp(`^${line}$`), names };
    });
}

/** A line of the engine's in the person's language; the line itself in English, and where the word files don't have it. */
export function engineWords(line: string): string {
  if (lang() === "en") return line;
  for (const s of said()) {
    const found = s.line.exec(line);
    if (found !== null) return t(s.key, Object.fromEntries(s.names.map((n, i) => [n, n.startsWith("why") ? engineWords(found[i + 1]!) : found[i + 1]!])));
  }
  return line;
}

/** A card's short question ("Run a command?"), as the apps ask it. */
export function cardQuestion(title: string): string {
  const word = cardWord(title, lang());
  return word === title ? engineWords(title) : word;
}

const labels = new Map<string, string>();
for (const [key, value] of Object.entries(settingsEn.strings)) {
  const theirs = (settingsJa.strings as Record<string, unknown>)[key];
  if (typeof value === "string" && typeof theirs === "string" && !value.includes("{")) labels.set(value, theirs);
}
const label = (text: string): string => (lang() === "en" ? text : labels.get(text) ?? text);

/** Whether the entry's words are MOSS's own: a plugin's and a person's names are shown as they are (the Settings pages' rule). */
const ownWords = (id: string): boolean => /^(?:ui|model|coding|devices|sandbox|push|computer|computers|screen|links|talks|bots|browser)\./.test(id);

/** A settings entry as it is shown. What `settings set` compares is the engine's, never this. */
export function shownEntry(e: SettingsEntry, computer: string): SettingsEntry {
  if (lang() === "en" || !ownWords(e.id)) return e;
  const choices = ["ui.language", "ui.theme", "model.default"].includes(e.id) ? undefined : e.choices?.map((c) => ({ ...c, title: label(c.title) }));
  return {
    ...e, title: e.id === "computer.level" && e.title === `${computer}'s level` ? t("cli.settings.levelOf", { name: computer }) : label(e.title),
    ...(e.help === undefined ? {} : { help: label(e.help) }), ...(choices === undefined ? {} : { choices }),
  };
}

/** A section's heading, by its id. */
export function sectionWord(section: string): string {
  return lang() === "en" ? section : (settingsJa.strings as Record<string, unknown>)[`moss.settings.section.${section}`] as string | undefined ?? section;
}
