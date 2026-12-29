// The engine's list of connectors says each one's sentence and its limit in English, whole (`plugin.connector.list`): the phones and the
// command read it too. The page matches a complete, known sentence; one it doesn't know, from a newer environment, stays as it came.
import en from "../locales/en.json" with { type: "json" };
import { windowText } from "./window-text";

type Key = keyof typeof en.strings;
const known = new Map<string, Key>((Object.keys(en.strings) as Key[]).filter((k) => k.startsWith("moss.plugin-index.known.")).map((k) => [en.strings[k] as string, k]));

/** What the engine says of a connector, in the window's language. */
export function knownWords(text: string): string {
  const key = known.get(text);
  return key === undefined ? text : windowText(key);
}
