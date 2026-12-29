// A sentence MOSS's main process says to its window (why a press didn't count, how a pairing ended, why nobody can be talked to) is kept and
// logged in English. Where it goes to the window it is matched whole, by its fixed parts, and said in the person's language, a name in it kept
// as it is; one it doesn't know (the engine's own) stays as it came.
import en from "../window/locales/en.json" with { type: "json" };
import { windowText } from "./window-words";

type Key = keyof typeof en.strings;
const whole = new Map<string, Key>();
const shaped: { key: Key; shape: RegExp; names: string[]; length: number }[] = [];
for (const key of (Object.keys(en.strings) as Key[]).filter((k) => k.startsWith("moss.bots.said."))) {
  const text = en.strings[key] as string, names = [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
  if (names.length === 0) whole.set(text, key);
  else shaped.push({ key, names, length: text.length, shape: new RegExp(`^${text.split(/\{\w+\}/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("(.+?)")}$`, "s") });
}
shaped.sort((a, b) => b.length - a.length);

export function saidWords(text: string): string {
  const key = whole.get(text);
  if (key !== undefined) return windowText(key);
  for (const { key, shape, names } of shaped) {
    const m = shape.exec(text);
    if (m !== null) return windowText(key, Object.fromEntries(names.map((n, i) => [n, n === "why" ? saidWords(m[i + 1]!) : m[i + 1]!])));
  }
  return text;
}
