// A system notification in the person's language, by the keys the engine sends with it. The program that shows one is no window, so it names the language.
import type { AlertTold, Told } from "@waifucave/moss-protocol";
import en from "./locales/en.json" with { type: "json" };
import ja from "./locales/ja.json" with { type: "json" };
import said from "./said/ja.json" with { type: "json" };
import { formatString } from "./strings";

/** Whole words that stand for a name in another line ("Needs your OK · 3 unseen"). */
const inside = new Map(Object.entries(en.strings).flatMap(([k, v]) => (k.startsWith("moss.kit.alert.") && typeof v === "string" && !v.includes("{") ? [[v, k] as const] : [])));

export function alertWords(language: string, alert: { title: string; body?: string; told?: AlertTold }): { title: string; body?: string } {
  const { title, body, told } = alert;
  const table: Readonly<Record<string, unknown>> = { ...ja.strings, ...said.strings };
  const words = (t: Told | undefined, english: string): string => {
    const says = t === undefined ? undefined : table[`moss.kit.${t.key}`];
    return typeof says !== "string" ? english : formatString(says, "ja", Object.fromEntries(Object.entries(t!.names ?? {}).map(([n, v]) => { const own = inside.get(v); return [n, own === undefined ? v : String(table[own])]; })));
  };
  if (!/^ja(?:-|$)/i.test(language) || told === undefined) return { title, ...(body === undefined ? {} : { body }) };
  const lines = body?.split("\n") ?? [];
  return { title: words(told.title, title), ...(body === undefined ? {} : { body: told.body?.length === lines.length ? lines.map((l, i) => words(told.body![i], l)).join("\n") : body }) };
}
