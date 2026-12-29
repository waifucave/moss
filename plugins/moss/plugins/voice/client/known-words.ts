// What a provider of MOSS Voice says of itself in its manifest (what it costs, where the words go), and why it can't be used now, is English,
// whole: the phones and the command read it too. The list matches a complete, known sentence by its fixed parts, a name or a price in it kept as
// it is; one it doesn't know, from another plugin, stays as it came.
import en from "../locales/en.json" with { type: "json" };
import { windowWords } from "@waifucave/moss-plugin-sdk/ui";

const windowText = windowWords(en.strings);
type Key = keyof typeof en.strings;
const whole = new Map<string, Key>();
const shaped: { key: Key; shape: RegExp; names: string[] }[] = [];
for (const key of (Object.keys(en.strings) as Key[]).filter((k) => k.startsWith("moss.voice.known."))) {
  const text = en.strings[key] as string, names = [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
  if (names.length === 0) whole.set(text, key);
  else shaped.push({ key, names, shape: new RegExp(`^${text.split(/\{\w+\}/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("(.+?)")}$`) });
}
// The one with more words of its own first.
shaped.sort((a, b) => (en.strings[b.key] as string).length - (en.strings[a.key] as string).length);

/** A sentence about a provider, in the window's language. */
export function knownWords(text: string): string {
  const key = whole.get(text);
  if (key !== undefined) return windowText(key);
  for (const { key, shape, names } of shaped) {
    const m = shape.exec(text);
    if (m !== null) return windowText(key, Object.fromEntries(names.map((n, i) => [n, n === "why" ? knownWords(m[i + 1]!) : m[i + 1]!])));
  }
  return text;
}
