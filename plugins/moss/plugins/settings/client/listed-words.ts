// The engine's settings list is also read by tools and the phones. Keep the
// wire values intact. Match complete, known labels on the desktop only.
// Model names, language names and fields supplied by users never go through
// the label map, even if a name happens to be an English button label.
import type { ListedChoice, ListedEnvironment, ListedSetting } from "./door";
import en from "../locales/en.json" with { type: "json" };
import { windowText } from "./window-text";
import { S } from "./strings";

type Key = keyof typeof en.strings;
const labels = new Map<string, Key>();
/** The sentences with a name or a number in them, by their fixed parts: longer ones first, so "Downloading, {part}% of {size}" is tried before "Downloading, {size}". */
const sentences: { key: Key; shape: RegExp; names: string[]; length: number }[] = [];
for (const key of Object.keys(en.strings) as Key[]) {
  const value = en.strings[key];
  if (typeof value !== "string") continue;
  if (!value.includes("{")) labels.set(value, key);
  else if (key.startsWith("moss.settings.said.")) {
    const names = [...value.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
    sentences.push({ key, names, length: value.length, shape: new RegExp(`^${value.split(/\{\w+\}/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("(.+?)")}$`, "s") });
  }
}
sentences.sort((a, b) => b.length - a.length);

/** A whole label the engine or a bundled plugin says in English, in the window's language. */
export function label(text: string): string {
  const key = labels.get(text);
  return key === undefined ? text : windowText(key);
}

/** A whole sentence of the engine's: a label, or one of the known sentences with a name or a number in it, which stays as it is. */
export function sentence(text: string): string {
  if (labels.has(text)) return label(text);
  for (const { key, shape, names } of sentences) {
    const m = shape.exec(text);
    if (m !== null) return windowText(key, Object.fromEntries(names.map((n, i) => [n, m[i + 1]!])));
  }
  return text;
}

/** Whose words an entry has: the engine's or a bundled plugin's. Another plugin's are its own. */
const OURS = /^(?:ui|model|coding|devices|sandbox|push|computer|computers|screen|links|talks|bots|browser|telemetry|key|tools|opensky|bot)[.:]|^plugin:(?:moss\/|alpha\.|office\.)/;
/** Titles that are a name: an app's, a provider's, a plugin's. OpenSky's own rows and the two that stand for the person's things are said. */
const NAMED = /^(?:key|tools):|^opensky:(?!(?:connect|connect\.state|locked|unlock|foreground|browser-extension)$)/;
/** Choices that are names. */
const NAMED_CHOICES = new Set(["ui.language", "model.default"]);

/** The engine's own sentences on a value it didn't take, said where the value was typed. Any other failure keeps the row's own words. */
const REFUSALS = ["moss.settings.list.proxySignIn", "moss.settings.list.proxyAddressWrong"] as const;
export function refusal(err: unknown): string | undefined {
  const said = err instanceof Error ? err.message : "";
  const key = REFUSALS.find((k) => said.includes(en.strings[k]));
  return key === undefined ? undefined : windowText(key);
}

export function listedWords(entry: ListedSetting, computer?: string): ListedSetting {
  const { id } = entry;
  if (!OURS.test(id)) return entry;
  const ofBot = id.startsWith("bot:") ? entry.title.lastIndexOf(": ") : -1;
  const title = id === "computer.level" && computer && entry.title === `${computer}'s level` ? S.levelFor(computer)
    : ofBot > 0 ? windowText("moss.settings.ofBot", { name: entry.title.slice(0, ofBot), what: label(entry.title.slice(ofBot + 2)) })
    : NAMED.test(id) ? entry.title : sentence(entry.title);
  // The list also goes to non-window readers. Keep their wording intact.
  const help = entry.help;
  const notices = id === "coding.notices" && help?.replace("this computer,", "this environment,") === en.strings["moss.settings.list.noticesHelp"];
  const noticeWords = notices ? windowText("moss.settings.list.noticesHelp") : undefined;
  return {
    ...entry, title,
    ...(help ? { help: noticeWords && noticeWords !== en.strings["moss.settings.list.noticesHelp"] ? noticeWords : sentence(help) } : {}),
    ...(entry.hereLine ? { hereLine: sentence(entry.hereLine) } : {}),
    // How something stands is said too; the main environment's is its name.
    ...(entry.kind === "state" && typeof entry.value === "string" && id !== "devices.main" ? { value: sentence(entry.value) } : {}),
    ...(!NAMED_CHOICES.has(id) && entry.choices ? { choices: entry.choices.map(c => ({ ...c, title: id === "ui.theme" && !String(c.value).startsWith("moss/base-theme#") ? c.title : sentence(c.title) })) } : {}),
  };
}
/** Only the two complete formats sent by the model lists of the two clouds. Keep the
 * model name, numeric precision, saved keys and other providers' text intact. */
export function modelWords(choice: ListedChoice): ListedChoice {
  const google = choice.value.startsWith("vertex-anthropic/");
  if (!google && !choice.value.startsWith("bedrock/")) return choice;
  const rate = choice.detail?.match(/^\$(\d+(?:\.\d+)?) in · \$(\d+(?:\.\d+)?) out \/ 1M tokens$/);
  if (rate) return { ...choice, detail: windowText("moss.settings.bedrock.rate", { input: rate[1]!, output: rate[2]! }) };
  const elsewhere = google ? "moss.settings.googleClaude.elsewhere" : "moss.settings.bedrock.elsewhere";
  const ending = " " + en.strings[elsewhere];
  if (!choice.off?.endsWith(ending)) return choice;
  const missing = choice.off.slice(0, -ending.length).match(/^(.+) isn't available with “(.+)”\.$/);
  if (!missing) return choice;
  const reason = windowText("moss.settings.bedrock.missing", { name: missing[1]!, place: label(missing[2]!) });
  return { ...choice, off: reason + " " + windowText(elsewhere) };
}

export function listedEnvironment(env: ListedEnvironment): ListedEnvironment {
  return { ...env, entries: env.entries.map(entry => listedWords(entry, env.computer)) };
}
