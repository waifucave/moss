// The plugin's words. The English table is `locales/en.json` (locale format 1, spec §5.5 "Translations"), which the manifest declares;
// `t` asks the translator the app installs and falls back to English. Keys start with `moss.`; strings use `{name}` placeholders.
import en from "../locales/en.json" with { type: "json" };

export type Translator = (key: string, params?: Record<string, string | number>) => string;

/** The English table, as `locales/en.json` holds it. */
export const EN: Readonly<Record<string, string>> = en.strings;

let installed: Translator | null = null;

/** Installs the app's translator (null: English only). */
export function setTranslator(translator: Translator | null): void {
  installed = translator;
}

export function english(key: string, vars: Record<string, string | number> = {}): string {
  const text = EN[key];
  if (text === undefined) return key;
  return text.replace(/\{(\w+)\}/g, (_, name: string) => String(vars[name] ?? `{${name}}`));
}

export function t(key: string, vars: Record<string, string | number> = {}): string {
  if (installed) {
    const text = installed(key, vars);
    if (text !== key) return text;
  }
  return english(key, vars);
}
