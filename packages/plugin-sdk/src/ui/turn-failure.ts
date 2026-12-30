import { saidWords } from "./said-words";
import catalog from "./failure-codes.json" with { type: "json" };
import en from "./locales/en.json" with { type: "json" };
import { kitText } from "./kit-text";
import { noticeText } from "./notice-words";
import { windowLanguage } from "./strings";

const codes: Readonly<Record<string, readonly string[]>> = catalog.codes;
const key = (part: string) => `moss.kit.failure.${part}` as keyof typeof en.strings;
const english = (part: string) => en.strings[key(part)] as string;

/** A code can have several sentences (for example a local or remote server).
 * Match only the engine's fixed parts. Neither provider names nor their quoted
 * explanations are looked up, and the technical detail never enters this function. */
export function turnFailureText(code: string | undefined, text: string): string {
  if (text.startsWith("The local model cannot fit") || text.startsWith("This environment could not load the local model") ||
      text.includes(" is no longer available. Choose ") || text.includes(" is unavailable through this provider.")) return saidWords(text);
  if (!code || !Object.hasOwn(codes, code) || /^en(?:-|$)/i.test(windowLanguage())) return text;
  // Refused because it has ended: the engine's sentence names it, and where to pick another.
  const ended = code === "model_not_found" ? noticeText("model_ended", text) : text;
  if (ended !== text) return ended;
  const variants = codes[code]!;
  const again = english("again");
  const repeated = text.startsWith(again);
  const line = repeated ? text.slice(again.length) : text;
  const prefix = repeated ? kitText("moss.kit.failure.again") : "";
  const generic = kitText("moss.kit.failure.provider");
  for (const id of [...variants, ...catalog.common]) {
    const pattern = english(id);
    const [start, end] = pattern.split("{provider}") as [string, string?];
    if (end === undefined) {
      if (line === pattern) return prefix + kitText(key(id));
      continue;
    }
    const at = line.indexOf(end, start.length);
    if (!line.startsWith(start) || at <= start.length) continue;
    const name = line.slice(start.length, at);
    const provider = /^the provider$/i.test(name) ? generic : name === "This model" ? kitText("moss.kit.failure.model") : name;
    const words = prefix + kitText(key(id), { provider });
    const tail = line.slice(at + end.length);
    if (!tail) return words;
    const said = " " + (provider === generic ? "It" : name) + " said: ";
    if (tail.startsWith(said)) return words + " " + kitText("moss.kit.failure.said", { provider, message: tail.slice(said.length) });
    return words + tail;
  }
  // An older engine can send a short reason with the same code. Keep that
  // extra information along with the standard explanation for that code.
  const reason = kitText(key(variants[0]!), { provider: generic });
  return prefix + reason + (line ? " " + line : "");
}
