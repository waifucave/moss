// What the engine's own code says to a person through this command (moss-core's `erase`, `quarantine`, `doctor`, and a card), in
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
import ja from "./locales/ja.json" with { type: "json" };
import { lang, t, wordsOf, type WordKey } from "./words";

const keysOf = (start: string): WordKey[] => (Object.keys(en.strings) as WordKey[]).filter((k) => k.startsWith(start));

/** A sentence in pieces: what stands before the first name, between two, and after the last. */
interface Said { key: WordKey; own: string[]; names: string[] }
let sentences: Said[] | undefined;

/** The sentences, those with the most words of their own first: a line two of them fit is the longer one's. */
function said(): Said[] {
  return sentences ??= keysOf("cli.core.").map((key): Said => {
    const parts = en.strings[key].split(/\{(\w+)\}/);
    return { key, own: parts.filter((_, i) => i % 2 === 0), names: parts.filter((_, i) => i % 2 === 1) };
  }).sort((a, b) => b.own.join("").length - a.own.join("").length);
}

/** What the engine put in for each name, where the line is this sentence. Each piece is looked for once, after the one before it, so a
 *  long line costs no more than its length. */
function valuesIn(line: string, s: Said): Record<string, string> | undefined {
  if (!line.startsWith(s.own[0]!)) return undefined;
  const values: Record<string, string> = {};
  let at = s.own[0]!.length;
  for (const [i, name] of s.names.entries()) {
    const piece = s.own[i + 1]!, last = i === s.names.length - 1;
    const next = last ? line.length - piece.length : line.indexOf(piece, at);
    if (next < at || (last && !line.endsWith(piece))) return undefined;
    const value = line.slice(at, next);
    if (Object.hasOwn(values, name) && values[name] !== value) return undefined;
    values[name] = value;
    at = next + piece.length;
  }
  return at === line.length ? values : undefined;
}

/** A line of the engine's in the person's language; the line itself in English, and where the word files don't have it. Not for a card:
 *  its words can be a bot's (`cardLine`, `cardQuestion`). */
export function engineWords(line: string): string {
  if (lang() === "en") return line;
  for (const s of said()) {
    const values = valuesIn(line, s);
    if (values !== undefined) return t(s.key, Object.fromEntries(Object.entries(values).map(([n, v]) => [n, n.startsWith("why") ? engineWords(v) : v])));
  }
  return line;
}

const english = wordsOf<WordKey>(en.strings), japanese = wordsOf<WordKey>(en.strings, ja.strings);

/** A name or a place that could be read as part of the sentence itself is none we put into one. */
const plainName = (name: string | undefined): name is string => name !== undefined && name.trim() !== "" && !/ wants to |\. |,/.test(name);

/** A card's sentence ("Luna wants to run this command on Beta."). A bot's words or a name can hold such a sentence too, so nothing is read
 *  out of the line: it is compared, whole, with what the engine says of this bot and this environment, and any other line stays. */
export function cardLine(line: string, of: { name?: string; places: readonly string[] }): string {
  if (lang() === "en") return line;
  if (line === english("cli.engineCard.needs")) return japanese("cli.engineCard.needs");
  const who: [string, string][] = [];
  if (plainName(of.name)) who.push([of.name, of.name], [english("cli.engineCard.who.agent", { name: of.name }), japanese("cli.engineCard.who.agent", { name: of.name })]);
  for (const k of ["cli.engineCard.who.anAgent", "cli.engineCard.who.session", "cli.engineCard.who.page"] as const) who.push([english(k), japanese(k)]);
  for (const key of keysOf("cli.engineCard.wants.")) {
    for (const [name, shown] of who) for (const place of key.endsWith("On") ? of.places.filter(plainName) : [""]) {
      if (line === english(key, { who: name, place })) return japanese(key, { who: shown, place });
    }
  }
  return line;
}

/** The agents MOSS brings itself, and its two apps: the names its own questions say. */
const OWN_NAMES = ["Antigravity CLI", "Claude Code", "Codex", "Copilot", "Cursor", "DeepSeek Harness", "Devin", "Gemini CLI", "Grok", "Kimi", "OpenCode", "Qwen"];
const OWN_APPS = ["MOSS", "MOSS Code"];

/** A card's short question ("Run a command?"), as the apps ask it: the engine's own, whole. A name in it is one of MOSS's own or one the
 *  card's fields hold (`names`); any other question, a plugin's too, stays. */
export function cardQuestion(title: string, names: readonly string[] = []): string {
  if (lang() === "en") return title;
  const word = cardWord(title, lang());
  if (word !== title) return word;
  const known = [...OWN_NAMES, ...names.filter(plainName)];
  for (const key of keysOf("cli.engineCard.").filter((k) => !k.startsWith("cli.engineCard.wants.") && !k.startsWith("cli.engineCard.who."))) {
    const values = en.strings[key].includes("{app}") ? OWN_APPS.map((app) => ({ app })) : en.strings[key].includes("{name}") ? known.map((name) => ({ name })) : [{}];
    for (const v of values) if (title === english(key, v)) return japanese(key, v);
  }
  return title;
}

const labels = new Map<string, string>();
for (const [key, value] of Object.entries(settingsEn.strings)) {
  const theirs = (settingsJa.strings as Record<string, unknown>)[key];
  if (typeof value === "string" && typeof theirs === "string" && !value.includes("{")) labels.set(value, theirs);
}
const label = (text: string): string => (lang() === "en" ? text : labels.get(text) ?? text);

/** Whether the entry's words are MOSS's own: a plugin's, a bot's and a person's names are shown as they are (the Settings pages' rule). Of
 *  the entries about bots, only the two about all of them. */
const ownWords = (id: string): boolean => /^(?:ui|model|coding|devices|sandbox|push|computer|computers|screen|links|talks|browser)\.|^bots\.(?:agentsPerBot|helperLimit)$/.test(id);

/** A settings entry as it is shown. What `settings set` compares is the engine's, never this. */
export function shownEntry(e: SettingsEntry, computer: string): SettingsEntry {
  if (lang() === "en" || !ownWords(e.id)) return e;
  const choices = ["ui.language", "ui.theme", "model.default"].includes(e.id) ? undefined : e.choices?.map((c) => ({ ...c, title: label(c.title) }));
  return {
    ...e, title: e.id !== "computer.level" ? label(e.title) : e.title === `${computer}'s level` ? t("cli.settings.levelOf", { name: computer }) : e.title,
    ...(e.help === undefined ? {} : { help: label(e.help) }), ...(choices === undefined ? {} : { choices }),
  };
}

/** A section's heading, by its id. */
export function sectionWord(section: string): string {
  return lang() === "en" ? section : (settingsJa.strings as Record<string, unknown>)[`moss.settings.section.${section}`] as string | undefined ?? section;
}
