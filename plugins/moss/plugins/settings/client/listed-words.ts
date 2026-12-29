// The engine's settings list is also read by tools and the phones. Keep the
// wire values intact. Match complete, known labels on the desktop only.
// Model names, language names and fields supplied by users never go through
// the label map, even if a name happens to be an English button label.
import type { ListedChoice, ListedEnvironment, ListedSetting } from "./door";
import en from "../locales/en.json" with { type: "json" };
import { windowText } from "./window-text";
import { S } from "./strings";

const labels = new Map<string, keyof typeof en.strings>();
for (const key of Object.keys(en.strings) as (keyof typeof en.strings)[]) {
  const value = en.strings[key];
  if (typeof value === "string" && !value.includes("{")) labels.set(value, key);
}

/** A whole label the engine or a bundled plugin says in English, in the window's language. */
export function label(text: string): string {
  const key = labels.get(text);
  return key === undefined ? text : windowText(key);
}

/** The local model's download says how far it is, so its lines hold numbers: each is known by its fixed parts. */
const DOWNLOAD = (["downloadHere", "downloadComing", "downloadGoesOn", "downloadPaused", "downloadOff", "downloadGet", "downloadNoRoom", "downloadCantSave"] as const).map((part) => {
  const key = `moss.settings.list.${part}` as const, names: string[] = [];
  const parts = en.strings[key].split(/\{(\w+)\}/).map((text, i) => (i % 2 === 1 ? (names.push(text), "(.+)") : text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  return { key, names, says: new RegExp(`^${parts.join("")}$`) };
});
function downloadLabel(text: string): string {
  for (const { key, names, says } of DOWNLOAD) {
    const m = says.exec(text);
    if (m !== null) return windowText(key, Object.fromEntries(names.map((n, i) => [n, m[i + 1]!])));
  }
  return label(text);
}

/** The engine's own sentences on a value it didn't take, said where the value was typed. Any other failure keeps the row's own words. */
const REFUSALS = ["moss.settings.list.proxySignIn", "moss.settings.list.proxyAddressWrong", "moss.settings.list.downloadNoRoomForBoth"] as const;
export function refusal(err: unknown): string | undefined {
  const said = err instanceof Error ? err.message : "";
  const key = REFUSALS.find((k) => said.includes(en.strings[k]));
  if (key !== undefined) return windowText(key);
  return DOWNLOAD.some(({ says }) => says.test(said)) ? downloadLabel(said) : undefined;
}

export function listedWords(entry: ListedSetting, computer?: string): ListedSetting {
  const { id } = entry;
  const cloud = id.startsWith("plugin:moss/model-bedrock.") || id.startsWith("plugin:moss/model-vertex-anthropic.");
  if (!cloud && !/^(?:ui|model|coding|devices|sandbox|push|computer|computers|screen|links|talks|bots|browser)\./.test(id) && id !== "opensky:locked" && id !== "opensky:unlock" && id !== "plugin:office.commentAuthor") return entry;
  const fixedChoices = !["ui.language", "ui.theme", "model.default"].includes(id);
  const title = id === "computer.level" && computer && entry.title === `${computer}'s level` ? S.levelFor(computer) : label(entry.title);
  // The list also goes to non-window readers. Keep their wording intact.
  const help = entry.help;
  const notices = id === "coding.notices" && help?.replace("this computer,", "this environment,") === en.strings["moss.settings.list.noticesHelp"];
  const noticeWords = notices ? windowText("moss.settings.list.noticesHelp") : undefined;
  return {
    ...entry, title,
    ...(help ? { help: noticeWords && noticeWords !== en.strings["moss.settings.list.noticesHelp"] ? noticeWords : label(help) } : {}),
    ...(fixedChoices && entry.choices ? { choices: entry.choices.map(c => ({ ...c, title: id === "model.localFiles" ? downloadLabel(c.title) : label(c.title) })) } : {}),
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
