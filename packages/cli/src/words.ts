// The words the `moss` command says to a person, in their language. The two word files lie in `locales/`, shaped as the apps' are
// (apps/moss/src/window/locales); a word the apps already have keeps the Japanese it has there.
//
// * `t(key, values)` gives the sentence, with `{name}` filled in. A key Japanese lacks is said in English.
// * What another program reads stays English, whatever the language: a run `readByPrograms` names speaks English throughout, and
//   elsewhere such a line never goes through `t` (`moss status`'s first line, `--version`, the texts a model reads).
// * The words a person types to confirm (DELETE, yes) are the same in every language.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import stringWidth from "string-width";
import { resolveMossHome } from "../../core/src/moss-dir";
import en from "./locales/en.json" with { type: "json" };
import ja from "./locales/ja.json" with { type: "json" };

export type Lang = "en" | "ja";
export type WordKey = keyof typeof en.strings;
export type WordValues = Readonly<Record<string, string | number>>;

/** The language a tag names: `ja`, `ja-JP` and `ja_JP.UTF-8` are Japanese, every other tag is English; none for no tag. */
function langOf(tag: string | undefined): Lang | undefined {
  if (tag === undefined || tag.trim() === "") return undefined;
  return /^ja(?:[-_.@]|$)/i.test(tag.trim()) ? "ja" : "en";
}

/** The language chosen in the apps (`<home>/settings/ui.json`, the engine's `ui.set`); none when nobody chose one. */
function savedLanguage(home: string | undefined): string | undefined {
  if (home === undefined) return undefined;
  try {
    const saved = JSON.parse(readFileSync(join(home, "settings", "ui.json"), "utf8")) as { language?: unknown } | null;
    return typeof saved?.language === "string" ? saved.language : undefined;
  } catch {
    return undefined;
  }
}

/** Whether the system's locale asks for English whatever the apps say: `LC_ALL=C` (or `POSIX`), which scripts set for steady English, and
 *  a terminal whose letters aren't UTF-8 (`ja_JP.eucJP`, `ja_JP.SJIS`), which would show our Japanese as garbage. */
function englishOnly(env: Readonly<Record<string, string | undefined>>): boolean {
  if (/^(?:C|POSIX)(?:\.|$)/.test(env.LC_ALL ?? "")) return true;
  const letters = /\.([^@]+)/.exec(env.LC_ALL || env.LC_CTYPE || env.LANG || "")?.[1];
  return letters !== undefined && !/^utf-?8$/i.test(letters);
}

/** `MOSS_LANG`, else English where the locale asks for it (`englishOnly`), else the language chosen in the apps, else the system's
 *  (`LC_ALL`, `LC_MESSAGES`, `LANG`), else English. */
export function pickLang(env: Readonly<Record<string, string | undefined>>, home: string | undefined): Lang {
  return langOf(env.MOSS_LANG) ?? (englishOnly(env) ? "en" : undefined) ?? langOf(savedLanguage(home)) ?? langOf(env.LC_ALL) ?? langOf(env.LC_MESSAGES) ?? langOf(env.LANG) ?? "en";
}

/** A lookup over two word files: the second one's sentence where it has the key, else the first one's. */
export function wordsOf<K extends string>(english: Readonly<Record<K, string>>, other?: Readonly<Partial<Record<K, string>>>) {
  return (key: K, values: WordValues = {}): string =>
    (other?.[key] ?? english[key]).replace(/\{(\w+)\}/g, (whole, name: string) => (Object.hasOwn(values, name) ? String(values[name]) : whole));
}

/** Whether other programs read this run: `--json`, MOSS as an MCP server, a turn whose output is no terminal, and the commands the apps, the installers and the OS start
 *  (packages/app-release/src/engine-launch.ts reads the words of `autostart start` and `autostart status`). A person asking one of
 *  them for its help is a person. */
export function readByPrograms(argv: readonly string[], terminal: boolean): boolean {
  const [command, sub] = argv;
  // The engine's own children, started from this binary under a name with two underscores.
  if (command?.startsWith("__") === true) return true;
  if (command === "mcp" && sub === "serve") return true;
  if (argv.includes("--json")) return true;
  if (!terminal && ["-p", "init", "resume"].includes(command ?? "")) return true;
  return ["autostart", "bridge", "code-agent", "daemon", "engine", "hook-shim", "sandbox", "supervise"].includes(command ?? "") && !argv.includes("--help") && !argv.includes("-h");
}

let chosen: Lang | undefined;

/** This run's language, looked up once. */
export function lang(): Lang {
  if (chosen === undefined && readByPrograms(process.argv.slice(2), process.stdout.isTTY === true)) chosen = "en";
  if (chosen === undefined) {
    let home: string | undefined;
    // A home that is refused is said by the command itself, not by its words.
    try { home = resolveMossHome(); } catch { /* none */ }
    chosen = pickLang(process.env, home);
  }
  return chosen;
}

const words = { en: wordsOf<WordKey>(en.strings), ja: wordsOf<WordKey>(en.strings, ja.strings) };

export function t(key: WordKey, values?: WordValues): string {
  return words[lang()](key, values);
}

/** `usage: moss …`: the command's syntax is the same in every language. */
export function usage(syntax: string): string {
  return t("cli.usage", { syntax });
}

/** The engine's own usage lines (moss-core's `*_USAGE`), with the word before them in the person's language. */
export function usageOfCore(text: string): string {
  return text.replace(/^usage: (.*)$/gm, (_, syntax: string) => usage(syntax));
}

/** `padEnd` by the columns a terminal draws: a full-width character takes two. */
export function padColumns(text: string, columns: number): string {
  return text + " ".repeat(Math.max(0, columns - stringWidth(text)));
}

/** Exactly `columns` wide: padded or cut at a grapheme boundary. The view dims the end. */
export function fitColumns(text: string, columns: number): string {
  if (stringWidth(text) <= columns) return padColumns(text, columns);
  let cut = "";
  for (const { segment } of new Intl.Segmenter().segment(text)) {
    if (stringWidth(cut + segment) > columns) break;
    cut += segment;
  }
  return padColumns(cut, columns);
}
