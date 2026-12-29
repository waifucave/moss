import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import en from "../src/locales/en.json" with { type: "json" };
import ja from "../src/locales/ja.json" with { type: "json" };
import { fitColumns, padColumns, pickLang, readByPrograms, wordsOf } from "../src/words";

const homeWith = (text: string): string => {
  const home = mkdtempSync(join(tmpdir(), "moss-words-home-"));
  mkdirSync(join(home, "settings"));
  writeFileSync(join(home, "settings", "ui.json"), text);
  return home;
};

test("the language: MOSS_LANG, then the apps' own setting, then the system's locale, else English", () => {
  const japanese = homeWith('{"picks":[],"lists":[],"language":"ja"}'), english = homeWith('{"picks":[],"lists":[],"language":"en-US"}');
  const unset = homeWith('{"picks":[],"lists":[]}'), broken = homeWith("{");
  expect(pickLang({ MOSS_LANG: "en", LANG: "ja_JP.UTF-8" }, japanese)).toBe("en");
  expect(pickLang({ MOSS_LANG: "ja" }, english)).toBe("ja");
  expect(pickLang({ LANG: "en_US.UTF-8" }, japanese)).toBe("ja");
  expect(pickLang({ LANG: "ja_JP.UTF-8" }, english)).toBe("en");
  for (const home of [unset, broken, join(tmpdir(), "moss-words-none"), undefined]) {
    expect(pickLang({ LANG: "ja_JP.UTF-8" }, home)).toBe("ja");
    expect(pickLang({ LC_ALL: "C", LANG: "ja_JP.UTF-8" }, home)).toBe("en");
    expect(pickLang({ LC_MESSAGES: "ja_JP", LANG: "en_US.UTF-8" }, home)).toBe("ja");
    expect(pickLang({ MOSS_LANG: "", LC_ALL: "", LANG: "fr_FR.UTF-8" }, home)).toBe("en");
    expect(pickLang({}, home)).toBe("en");
    // Letters such a terminal can't show.
    for (const letters of ["eucJP", "SJIS"]) expect(pickLang({ LANG: `ja_JP.${letters}` }, home)).toBe("en");
  }
  // A script's steady English, and a terminal that isn't UTF-8, come before what the apps say; `MOSS_LANG` before both.
  for (const env of [{ LC_ALL: "C" }, { LC_ALL: "POSIX" }, { LC_ALL: "C.UTF-8" }, { LANG: "ja_JP.eucJP" }, { LC_CTYPE: "ja_JP.SJIS", LANG: "ja_JP.UTF-8" }]) {
    expect(pickLang(env, japanese)).toBe("en");
    expect(pickLang({ ...env, MOSS_LANG: "ja" }, english)).toBe("ja");
  }
  for (const env of [{ LANG: "C" }, { LC_ALL: "", LANG: "ja_JP.utf8" }, { LC_CTYPE: "UTF-8" }]) expect(pickLang(env, japanese)).toBe("ja");
});

test("a run other programs read is English; one a person reads is not", () => {
  for (const c of ["task status agent:s1 --json", "autostart status", "autostart start", "daemon start", "engine prepare --app x", "sandbox status", "supervise", "mcp serve", "bridge", "hook-shim --timeout 1 -- x", "code-agent", "__fetch-probe"]) expect(readByPrograms(c.split(" "), true)).toBe(true);
  for (const c of ["status", "task status agent:s1", "autostart --help", "daemon -h", "mcp list", "sessions", ""]) expect(readByPrograms(c.split(" "), false)).toBe(false);
  // A headless turn: read by whoever started it, unless a person watches it in a terminal.
  expect(readByPrograms(["-p", "hello"], false)).toBe(true);
  expect(readByPrograms(["-p", "hello"], true)).toBe(false);
});

test("a key Japanese lacks is said in English, with its values", () => {
  const say = wordsOf({ a: "Hello {name}", b: "Bye {name}" }, { a: "こんにちは、{name}" });
  expect(say("a", { name: "Moon" })).toBe("こんにちは、Moon");
  expect(say("b", { name: "Moon" })).toBe("Bye Moon");
  // A value is put in as it is, whatever it holds.
  expect(say("b", { name: "{name} $&" })).toBe("Bye {name} $&");
});

test("both word files hold the same keys and each sentence the same values", () => {
  expect([en.lang, ja.lang]).toEqual(["en", "ja"]);
  expect(Object.keys(ja.strings)).toEqual(Object.keys(en.strings));
  const names = (s: string) => [...new Set([...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!))].sort();
  const other = ja.strings as Record<string, string>;
  expect(Object.entries(en.strings).filter(([k, v]) => names(v).join() !== names(other[k]!).join()).map(([k]) => k)).toEqual([]);
});

test("a word the apps' shared parts have too keeps the Japanese it has there", () => {
  const root = join(import.meta.dir, "..", "..", "..");
  const said = new Map<string, Set<string>>();
  for (const dir of ["packages/plugin-sdk/src/ui"]) {
    const read = (l: string) => (JSON.parse(readFileSync(join(root, dir, "locales", `${l}.json`), "utf8")) as { strings: Record<string, unknown> }).strings;
    const theirs = read("ja");
    for (const [k, v] of Object.entries(read("en"))) {
      if (typeof v === "string" && typeof theirs[k] === "string") said.set(v, (said.get(v) ?? new Set()).add(theirs[k]));
    }
  }
  const other = ja.strings as Record<string, string>;
  expect(Object.entries(en.strings).filter(([k, v]) => said.has(v) && !said.get(v)!.has(other[k]!)).map(([k, v]) => `${k}: ${other[k]} (the apps: ${[...said.get(v)!].join(", ")})`)).toEqual([]);
});

test("a column is padded by what a terminal draws", () => {
  expect(padColumns("ab", 6)).toBe("ab    ");
  expect(padColumns("設定", 6)).toBe("設定  ");
  expect(padColumns("設定です", 6)).toBe("設定です");
  expect(fitColumns("ab", 6)).toBe("ab    ");
  expect(fitColumns("abcdefgh", 6)).toBe("abcde…");
  expect(fitColumns("設定の一覧", 6)).toBe("設定… ");
});
