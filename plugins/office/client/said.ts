// What the line under an editor's bar says, in the window's language (Office, Creative and Media). The controllers write it in English, as a bot reads the
// same reasons; here, where it is drawn, a sentence of the table (said/en.json) becomes that of the window's language, and so do the reasons inside it.
// A sentence that isn't in the table, such as an editor's own words for an error, stays as it is.
import { windowLanguage, windowWords } from "@waifucave/moss-plugin-sdk/ui";
import en from "./said/en.json" with { type: "json" };
import ja from "./said/ja.json" with { type: "json" };

type Key = keyof typeof en.strings;
const words = windowWords(en.strings, ja.strings);
const PART = "office.part.";
const plain = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The table's sentences: those with a reason in them first (the reason is looked up by itself), then those with the most words of their own. A full stop at the end is never what tells two apart. */
const SENTENCES = (Object.entries(en.strings) as [Key, string][]).filter(([k]) => !k.startsWith(PART)).map(([key, text]) => {
  const names: string[] = [];
  const parts = text.replace(/\.$/, "").split(/\{(\w+)\}/).map((p, i) => (i % 2 === 0 ? plain(p) : (names.push(p), "(.+?)")));
  return { key, names, own: text.replace(/\{\w+\}/g, "").length, is: new RegExp(`^${parts.join("")}\\.?$`, "s") };
}).sort((a, b) => Number(b.names.includes("why")) - Number(a.names.includes("why")) || b.own - a.own);

/** "charts, pivot tables (2)": what a save can't keep (shared/save-guard.ts). */
export const saidParts = (list: string): string => (english() ? list : list.split(", ").map((x) => {
  const [, what, n] = /^(.*?)( \(\d+\))?$/.exec(x)!, key = `${PART}${what!.replace(/ /g, "-")}`;
  return key in en.strings ? `${words(key as Key)}${n ?? ""}` : x;
}).join("、"));

const english = (): boolean => /^en(-|$)/i.test(windowLanguage());

/** The words for one sentence, and whether a name in it holds a sentence's end: then it may be two sentences in one. */
function sentence(text: string): { words: string; sure: boolean } | undefined {
  for (const { key, names, is } of SENTENCES) {
    const m = is.exec(text);
    if (m === null) continue;
    const at: Record<string, string> = {};
    names.forEach((name, i) => {
      const v = m[i + 1]!;
      at[name] = name === "why" ? ended(inTable(v) ?? v) : name === "parts" ? saidParts(v) : name === "kinds" || name === "ending" ? v.replace(/,? or |, /g, "、") : v;
    });
    return { words: words(key, at), sure: !m.slice(1).some((v) => v.includes(". ")) };
  }
  return undefined;
}
const ended = (s: string): string => (/[。.!?！？]$/.test(s) ? s : `${s}。`);

function inTable(text: string): string | undefined {
  const one = sentence(text);
  if (one?.sure === true) return one.words;
  for (let i = text.indexOf(". "); i !== -1; i = text.indexOf(". ", i + 1)) {
    const first = sentence(text.slice(0, i + 1)), rest = first === undefined ? undefined : inTable(text.slice(i + 2));
    if (first !== undefined && rest !== undefined) return first.words + rest;
  }
  return one?.words;
}

export const inWords = (text: string): string => (english() ? text : inTable(text) ?? text);
