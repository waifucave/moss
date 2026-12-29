// A small reader this part keeps for itself (no part imports another's folder).
import { windowLanguage } from "@waifucave/moss-plugin-sdk/ui";
import { displayText } from "@waifucave/moss-plugin-sdk/plain";

/** A spot entry's text field (a string, or words by language), one clean line, or undefined. */
export function fieldText(v: unknown, lang = windowLanguage()): string | undefined {
  if (typeof v === "string") return displayText(v, 80);
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const t = v as Record<string, unknown>;
  if (typeof t.en !== "string") return undefined;
  return displayText([t[lang], t[lang.split("-")[0]!], t.en].find((x): x is string => typeof x === "string"), 80);
}
