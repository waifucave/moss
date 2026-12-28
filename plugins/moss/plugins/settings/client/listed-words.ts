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

function label(text: string): string {
  const key = labels.get(text);
  return key === undefined ? text : windowText(key);
}

export function listedWords(entry: ListedSetting, computer?: string): ListedSetting {
  const { id } = entry;
  const bedrock = id === "plugin:moss/model-bedrock.awsRegion" || id === "plugin:moss/model-bedrock.claudeLocation";
  if (!bedrock && !/^(?:ui|model|coding|devices|sandbox|push|computer|computers|screen|links|talks|bots)\./.test(id) && id !== "opensky:locked" && id !== "opensky:unlock" && id !== "plugin:office.commentAuthor") return entry;
  const fixedChoices = !["ui.language", "ui.theme", "model.default"].includes(id);
  const title = id === "computer.level" && computer && entry.title === `${computer}'s level` ? S.levelFor(computer) : label(entry.title);
  // The list also goes to non-window readers. Keep their wording intact.
  const help = entry.help;
  const notices = id === "coding.notices" && help?.replace("this computer,", "this environment,") === en.strings["moss.settings.list.noticesHelp"];
  const noticeWords = notices ? windowText("moss.settings.list.noticesHelp") : undefined;
  return {
    ...entry, title,
    ...(help ? { help: noticeWords && noticeWords !== en.strings["moss.settings.list.noticesHelp"] ? noticeWords : label(help) } : {}),
    ...(fixedChoices && entry.choices ? { choices: entry.choices.map(c => ({ ...c, title: label(c.title) })) } : {}),
  };
}

/** Only the two complete formats sent by the Bedrock model list. Keep the
 * model name, numeric precision, saved keys and other providers' text intact. */
export function modelWords(choice: ListedChoice): ListedChoice {
  if (!choice.value.startsWith("bedrock/")) return choice;
  const rate = choice.detail?.match(/^\$(\d+(?:\.\d+)?) in · \$(\d+(?:\.\d+)?) out \/ 1M tokens$/);
  if (rate) return { ...choice, detail: windowText("moss.settings.bedrock.rate", { input: rate[1]!, output: rate[2]! }) };
  const ending = " " + en.strings["moss.settings.bedrock.elsewhere"];
  if (!choice.off?.endsWith(ending)) return choice;
  const missing = choice.off.slice(0, -ending.length).match(/^(.+) isn't available with “(.+)”\.$/);
  if (!missing) return choice;
  const reason = windowText("moss.settings.bedrock.missing", { name: missing[1]!, place: label(missing[2]!) });
  return { ...choice, off: reason + " " + windowText("moss.settings.bedrock.elsewhere") };
}

export function listedEnvironment(env: ListedEnvironment): ListedEnvironment {
  return { ...env, entries: env.entries.map(entry => listedWords(entry, env.computer)) };
}
