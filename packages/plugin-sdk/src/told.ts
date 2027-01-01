// What the engine tells a person by itself goes to the apps as a key and the names in it, beside its English sentence: the app that shows it says it in the
// person's language, from the lists it already has. An older app, the log and a model read the English. Pure: the engine reads this file, no window.
import type { AlertTold, Told } from "@waifucave/moss-protocol";
import kit from "./ui/locales/en.json" with { type: "json" };
import codes from "./ui/notice-codes.json" with { type: "json" };
import said from "./ui/said/en.json" with { type: "json" };
import keys from "./ui/said/told.json" with { type: "json" };
import { sentencesOf } from "./ui/sentences";

/** The keys' lists: `notice` is what a bot can't say itself (`notice-codes.json`), `said` the engine's other sentences (`said/told.json`), `alert` a notification's words and `step`
 *  what a bot is doing (`status-line.ts` in the protocol). */
type Find = (text: string) => { key: string; names: Record<string, string> } | undefined;
const partsOf = (list: string): string[] => Object.keys(kit.strings).flatMap((k) => (k.startsWith(`moss.kit.${list}.`) ? [k.slice(`moss.kit.${list}.`.length)] : []));
const finds = new Map<string, Find>();
function find(code: string): Find {
  let f = finds.get(code);
  if (f === undefined) {
    const [prefix, parts, table] = code === "" ? ["said", keys, said.strings] as const : code === "alert" || code === "step" ? [code, partsOf(code), kit.strings] as const : ["notice", (codes as Record<string, string[]>)[code] ?? [], kit.strings] as const;
    const of = Object.fromEntries(parts.map((part) => [`${prefix}.${part}`, (table as Readonly<Record<string, unknown>>)[`moss.kit.${prefix}.${part}`] as string]));
    finds.set(code, f = sentencesOf(of, ""));
  }
  return f;
}

/** The key of one of the engine's sentences and the names in it, or nothing for words that aren't in the lists. `code`: the notice's `warning`. */
export function toldOf(text: string, code?: string): Told | undefined {
  const found = find(code ?? "")(text);
  return found === undefined ? undefined : { key: found.key, ...(Object.keys(found.names).length === 0 ? {} : { names: found.names }) };
}

/** A notification's words by their keys, for the program that shows it: a bot's or a session's own title and words have none. */
export function alertOf(title: string, body?: string): AlertTold | undefined {
  const whole = toldOf(title, "alert"), lines = body?.split("\n").map((line) => toldOf(line, "alert") ?? toldOf(line)) ?? [];
  const said = lines.length > 0 && lines.length <= 16 && lines.every((l) => l !== undefined) ? lines as Told[] : undefined;
  // A title that only holds one of the words ("Garden: is done") is a name.
  const named = whole !== undefined && (whole.names === undefined || (whole.key === "alert.sessions" && /^\d+$/.test(whole.names["count"] ?? ""))) ? whole : undefined;
  return named === undefined && said === undefined ? undefined : { ...(named === undefined ? {} : { title: named }), ...(said === undefined ? {} : { body: said }) };
}
