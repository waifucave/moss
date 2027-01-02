// The engine's settings list is also read by tools and the phones. Keep the
// wire values intact. Match complete, known labels on the desktop only.
// Model names, language names and fields supplied by users never go through
// the label map, even if a name happens to be an English button label.
import type { ListedChoice, ListedEnvironment, ListedSetting } from "./door";
import en from "../locales/en.json" with { type: "json" };
import { errorWords, saidWords } from "@waifucave/moss-plugin-sdk/ui";
import { windowText } from "./window-text";
import { S } from "./strings";

type Key = keyof typeof en.strings;
const labels = new Map<string, Key>();
for (const key of Object.keys(en.strings) as Key[]) {
  const value = en.strings[key];
  if (typeof value === "string" && !value.includes("{")) labels.set(value, key);
}

/** An older engine still enforces the saved level. Never infer an upgrade from a display label. */
export function botLevelView(saved: string, entry?: Pick<ListedSetting, "value" | "choices" | "help">) {
  const value = typeof entry?.value === "string" ? entry.value : saved;
  const previous = value === "read-only" || value === "ask" || value === "accept-edits";
  if (previous) {
    const title = value === "read-only" ? windowText("moss.settings.ui.readOnly")
      : value === "ask" ? windowText("moss.settings.ui.askBeforeEveryAction") : windowText("moss.settings.ui.askBeforeRiskyActionsEditsAllowed");
    return { level: value, oldTitle: title, fixed: true as const };
  }
  return { level: value, legacy: entry?.help === S.previousLevel || entry?.help === en.strings["moss.settings.previousLevel"]
    || (entry?.choices?.length === 2 && saved !== "automatic" && saved !== "ask-risky") };
}

/** A whole label the engine or a bundled plugin says in English, in the window's language. */
export function label(text: string): string {
  const key = labels.get(text);
  return key === undefined ? text : windowText(key);
}

/** A whole sentence of the engine's: a label, or one of the sentences the kit knows, a name or a number in it left as it is. */
export function sentence(text: string): string {
  return labels.has(text) ? label(text) : saidWords(text);
}

/** Whose words an entry has: the engine's or a bundled plugin's. Another plugin's are its own. */
const OURS = /^(?:ui|model|coding|devices|sandbox|push|computer|computers|screen|links|talks|bots|browser|telemetry|key|tools|opensky|bot)[.:]|^plugin:(?:moss\/|alpha\.|office\.)/;
/** Titles that are a name: an app's, a provider's, a plugin's. OpenSky's own rows and the two that stand for the person's things are said. */
const NAMED = /^(?:key|tools):|^opensky:(?!(?:connect|connect\.state|locked|unlock|unlock\.who|question\.who|foreground|browser-extension)$)/;
/** Choices that are names. */
const NAMED_CHOICES = new Set(["ui.language", "model.default"]);

/** The engine's own sentences on a value it didn't take, said where the value was typed. */
const REFUSALS = ["moss.settings.list.proxySignIn", "moss.settings.list.proxyAddressWrong", "moss.settings.relayInvalid", "moss.settings.list.downloadNoRoomForBoth"] as const;
/** The person's own no to the app's question: nothing was to change, so nothing failed. */
export const leftAsItWas = (err: unknown): boolean => /wasn't confirmed: nothing changed/.test(String(err));

export function refusal(err: unknown): string | undefined {
  const said = err instanceof Error ? err.message : "";
  const tooMany = "This list has more than 10,000 choices. Disable some plugins to shorten it.";
  if (said.endsWith(tooMany)) return saidWords(tooMany);
  const key = REFUSALS.find((k) => said.includes(en.strings[k]));
  if (key !== undefined) return windowText(key);
  // Any other whole sentence of the engine's says why better than the row could; what isn't one (a code, a fragment) stays out.
  const words = errorWords(err);
  return /^[\p{Lu}“"][^\n]{3,300}\.$/u.test(said.replace(/^(?:the engine said:\s*)?[a-z][A-Za-z]*(?:\.[A-Za-z]+)+: /, "")) ? words : undefined;
}

/** One choice of a bundled plugin's own list: what it says of itself and why it can't be picked are its sentences, and so is the title of the empty
 *  choice. Any other title is a name. */
export function choiceWords(id: string, c: ListedChoice): ListedChoice {
  if (!id.startsWith("plugin:moss/")) return c;
  return { ...c, ...(c.value === "" ? { title: sentence(c.title) } : {}), ...(c.detail === undefined ? {} : { detail: sentence(c.detail) }), ...(c.off === undefined ? {} : { off: sentence(c.off) }) };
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
    ...(entry.kind === "state" && typeof entry.value === "string" && id !== "devices.main" ? { value: id === "ui.deviceTimeZone" ? windowText("moss.settings.jobChoice.deviceClock", { zone: entry.value }) : sentence(entry.value) } : {}),
    ...(!NAMED_CHOICES.has(id) && entry.choices ? { choices: entry.choices.map(c => ({ ...c, title: id === "opensky:unlock.who" || id === "opensky:question.who" ? (c.value === "who" ? c.title : windowText("moss.settings.remove", { name: c.title.replace(/^Remove /, "") })) : id === "ui.theme" && !String(c.value).startsWith("moss/base-theme#") ? c.title : sentence(c.title) })) } : {}),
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
