import codes from "./notice-codes.json" with { type: "json" };
import en from "./locales/en.json" with { type: "json" };
import { kitText } from "./kit-text";
import { windowLanguage } from "./strings";

type Key = keyof typeof en.strings;
const key = (part: string) => `moss.kit.notice.${part}` as Key;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** Each of the engine's sentences by its fixed parts; what stands between them (a provider's or a model's name, a time) is taken over. */
const patterns: Readonly<Record<string, { key: Key; names: string[]; says: RegExp }[]>> = Object.fromEntries(Object.entries(codes).map(([code, ids]) => [code, ids.map((id) => {
  const names: string[] = [];
  const parts = (en.strings[key(id)] as string).split(/\{(\w+)\}/).map((text, i) => (i % 2 === 1 ? (names.push(text), "(.+?)") : text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  return { key: key(id), names, says: new RegExp(`^${parts.join("")}$`) };
})]));

/** The engine's own words for a time (`whenWords` in the engine's `allowance-wait.ts`, and `timeOf`, "Thu, 1 Jan 2026, 18:00", in its `bots/messages/lines.ts`),
 *  in the window's language; anything else as it is. */
function timeWords(said: string): string {
  const tomorrow = /^tomorrow at (\d\d:\d\d)$/.exec(said)?.[1];
  if (tomorrow !== undefined) return kitText("moss.kit.notice.tomorrow", { time: tomorrow });
  const [, day, name, time] = /^(\d{1,2}) ([A-Z][a-z]+)$/.exec(said) ?? /^[A-Z][a-z]+, (\d{1,2}) ([A-Z][a-z]{2})[a-z]? \d{4}, (\d\d:\d\d)$/.exec(said) ?? [];
  const month = name === undefined ? -1 : MONTHS.findIndex((m) => (time === undefined ? m === name : m.startsWith(name)));
  if (month < 0) return said;
  const date = new Intl.DateTimeFormat(windowLanguage(), { month: "long", day: "numeric" }).format(new Date(2024, month, Number(day)));
  return time === undefined ? date : `${date} ${time}`;
}

/** What a bot can't say itself (no internet, an allowance used up, a model that has ended), in the window's language. `code`: the notice's `warning`. A
 *  sentence this build doesn't know stays as the engine wrote it. */
export function noticeText(code: string | undefined, text: string): string {
  if (code === undefined || !Object.hasOwn(patterns, code) || /^en(?:-|$)/i.test(windowLanguage())) return text;
  for (const { key, names, says } of patterns[code]!) {
    const m = says.exec(text);
    if (m !== null) return kitText(key, Object.fromEntries(names.map((n, i) => [n, timeWords(m[i + 1]!)])));
  }
  return text;
}
