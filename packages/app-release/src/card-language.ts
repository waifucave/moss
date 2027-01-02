// Both apps draw these controls in the main process. Card options still
// travel with the engine's English text. Match whole labels and sentences only, after
// choosing their display form. No plugin tables, received translations or changes to the card being answered.
import { endedAs, sentencesOf } from "../../plugin-sdk/src/ui/said-words";
import { formatString } from "../../plugin-sdk/src/ui/strings";
import en from "./locales/en.json" with { type: "json" };
import ja from "./locales/ja.json" with { type: "json" };

const japanese = new Map<string, string>();
/** What a setting is or would be, where that can only be the engine's own word. Apart from the labels: "Ask" or "On" can be a name anywhere else. */
const values = new Map<string, string>();
/** What a plugin adds, as the engine lists it on the card that turns it on. */
const adds = new Map<string, string>();
/** What the engine writes where a thing has no name it can say ("this device"). */
const standIns = new Map<string, string>();
/** What an app adds after a tool call's question, in its own words. */
const notes = new Map<string, string>();
for (const key of Object.keys(en.strings) as (keyof typeof en.strings)[]) {
  if (key.startsWith("moss.card.s.") || key.startsWith("moss.card.a.")) continue;
  if (key.startsWith("moss.card.p.")) { adds.set(en.strings[key], ja.strings[key]); continue; }
  if (key.startsWith("moss.card.f.")) { standIns.set(en.strings[key], ja.strings[key]).set(en.strings[key].replace(/^./, (c) => c.toUpperCase()), ja.strings[key]); continue; }
  (key.startsWith("moss.card.v.") ? values : key.startsWith("moss.card.n.") ? notes : japanese).set(en.strings[key], ja.strings[key]);
}
const isJapanese = (language?: string): boolean => language !== undefined && /^ja(?:-|$)/i.test(language);

/** A fixed word of a card: a heading, a button, a question. Whole and as it is written, or it stays. */
export function cardWord(english: string, language?: string): string {
  return isJapanese(language) ? japanese.get(english) ?? english : english;
}

const find = sentencesOf(en.strings, "moss.card.s.");
const findAsker = sentencesOf(en.strings, "moss.card.a.");
const findQuote = sentencesOf(en.strings, "moss.card.q.");
/** What a call of MOSS Pictures would do ("Lite from Google · 1 picture · about $0.03"), piece by piece; with one that isn't known, as it came. */
const quoted = (line: string): string => {
  const said = line.split(" · ").map((t) => { const f = findQuote(t); return f === undefined ? /^[\w×x:.-]+$/.test(t) ? t : undefined : formatString(ja.strings[f.key], "ja", f.names); });
  return said.includes(undefined) ? line : said.join(" · ");
};
const COUNTED = ["One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];
/** The line that says which of the person's pictures leave, and to whom. Anything else in that place is an address, and stays. */
export function cardLeaves(text: string, language?: string): string {
  const m = isJapanese(language) ? /^(\S+) of your pictures (?:goes|go) to .+\.$/.exec(text) : null;
  if (m === null) return text;
  const n = COUNTED.indexOf(m[1]!) + 1;
  return cardSentence(n < 2 ? text : text.replace(m[1]!, String(n)), language);
}
/** Who asks, where the engine has words for it ("A session of yours", "The routine Morning"). Anything else is a name and stays, whatever it is. */
const asker = (who: string): string => {
  const found = findAsker(who);
  // The table takes a small first letter for a capital one; a name is written its own way.
  return found === undefined || !found.sure ? who : formatString(ja.strings[found.key], "ja", found.names);
};
/** "tools, skills and looks": each is one of the engine's own words, or the list stays as it is. */
const added = (list: string): string => { const all = list.split(/, | and /); return all.every((t) => adds.has(t)) ? all.map((t) => adds.get(t)).join("、") : list; };
/** The parts of a sentence that are the engine's own sentences again: what is wanted, and why. Every part but these and who asks is a name or a
 *  value: it is drawn as it came, since a card shows what will be saved; only the engine's own words for a thing without a name are said. */
const AGAIN: ReadonlySet<string> = new Set(["does", "why"]);
const said = (text: string, theirs: boolean, inside: boolean): string => {
  const fixed = japanese.get(text);
  if (fixed !== undefined) return fixed;
  const found = find(text);
  // What a change's own question asks stands small and without its mark after "wants to" ("turn this plugin on").
  const question = inside && (found === undefined || Object.keys(found.names).length > 0) ? japanese.get(`${text.slice(0, 1).toUpperCase()}${text.slice(1).replace(/\.$/, "")}?`) : undefined;
  if (question !== undefined) return question;
  // A name with the sentence's own words in it can't be told from them: such a sentence stays as the engine wrote it. So does a line that is only
  // what somebody wants to do: that is known where a sentence says who wants it. (A whole sentence can begin with "macOS".)
  if (found === undefined || !found.sure || (!inside && /^(?!macOS\b)[a-z]/.test(en.strings[found.key]))) return text;
  return endedAs(text, formatString(ja.strings[found.key], "ja", Object.fromEntries(Object.entries(found.names).map(([n, v]) => [n, n === "who" ? asker(v) : n === "adds" ? added(v) : AGAIN.has(n) && !(theirs && n === "does") ? said(v, theirs, true) : n === "setting" || n === "value" || theirs ? v : standIns.get(v) ?? v]))));
};

/** A sentence the engine wrote for a card, with the names in it as they are ("Fern wants to delete Morning for good."). `theirs`: what it wants to
 *  do is in the asker's own words (`CardSay.words`), which stay. */
export function cardSentence(english: string, language?: string, theirs = false): string {
  return isJapanese(language) ? said(english, theirs, false) : english;
}

/** The question of a tool call's card, as HTML: who, what, on which file, where, and the app's own note. The two apps word it apart in English
 *  (`askHtml` in each `sealed-pages.ts`); in any other language it is this one. `undefined` in an English window. */
export function cardAsk(s: { who: string; verb: string; ask?: string; on?: string; target?: string; count?: number; asked?: string; askedOmitted?: number; note?: string; also?: string }, language: string | undefined, e: (text: string) => string): string | undefined {
  if (!isJapanese(language)) return undefined;
  const line = (t: string): string => cardSentence(t, language), after = (t: string | undefined, look: string): string => (t === undefined ? "" : ` <span class="${look}">${e(notes.get(t) ?? t)}</span>`);
  const title = s.also === undefined ? "" : ` <span class="note also">${e(line(s.also))}</span>`;
  if (s.ask !== undefined) return `${e(line(s.ask))}${after(s.note, "note also")}${title}`;
  // The file stands in the sentence as one mark no name holds, and is set apart when the rest is HTML.
  const MARK = "\u0001", bare = s.verb.replace(/\.$/, ""), file = /^(?:edit|write|read)$/.test(bare), at = s.on === undefined ? "" : ` on ${s.on}`;
  const asked = line(`${s.who.replaceAll(MARK, "")} wants to ${!file ? bare : s.target === undefined ? `${bare} a file` : `${bare} ${MARK}`}${at}`);
  const omitted = s.askedOmitted ? e(cardWord(s.askedOmitted === 1 ? "(1 more character)" : "({count} more characters)", language).replace("{count}", String(s.askedOmitted))) : "";
  const target = s.target === undefined ? "" : `${s.count !== undefined && s.count > 1 ? e(line(`{n} files, the first:`)).replace("{n}", String(s.count)) : ""}<b class="target">${e(s.target)}</b>${s.asked === undefined ? "" : ` <span class="note">${e(line(`(asked as ${s.asked})`))}${omitted}</span>`}`;
  const [head = "", ...tail] = asked.split(MARK);
  return `${tail.length > 0 ? `${e(head)}${target}${e(tail.join(""))}` : `${e(head)}${target === "" ? "" : ` ${target}`}`}${after(s.note, "note")}${title}`;
}

/** The kinds of card whose question (`what`) is the engine's own sentence. A plugin's, a server's and a tool's hold somebody else's words or a tool's name. */
const ENGINE_ASKS: ReadonlySet<string> = new Set(["change", "plugin-ok", "person-browser"]);
/** A card's title or its `what`, in the window's language where the engine wrote it. */
export function cardField(field: string, text: string, kind: string | undefined, language?: string): string {
  if (field === "title") return kind === "confirm" || kind === "elicitation" ? cardWord(text, language) : cardSentence(text, language);
  // Why the command reviewer has it asked: a risk in the engine's words, or a model's own sentence inside them, which stays as it is.
  if (field === "risk") return cardSentence(text, language);
  return field === "what" && kind !== undefined && ENGINE_ASKS.has(kind) ? cardSentence(text, language) : text;
}

/** The settings that are on or off, by the engine's own titles (settings-list/entries.ts; the scan in apps/desktop/test holds the two together). */
export const SWITCHES: ReadonlySet<string> = new Set([
  "Local model", "Memory", "Session status labels", "Talk with your agents", "Small window while an agent uses your screen", "Show a pointer in attached apps", "See apps while this Mac is locked",
]);
/** The same for a bot's own ("Fern: local network"). */
export const BOT_SWITCHES = /: (?:visual answers|sets routines by itself|local network)$/;
const ON_OFF: ReadonlySet<string> = new Set(["On", "Off", "None"]), LEVEL = "computer.level", LEVELS: ReadonlySet<string> = new Set(["read-only", "ask", "ask-risky", "accept-edits", "automatic"]);

/** One row of a card among its rows. The heading is the engine's word. The value is what will be saved, and is drawn as it came: only On, Off and
 *  None of a switch, the approval level, and when a tool can be used are the engine's own words, and only those are said in Japanese. */
export function cardRow(row: { label: string; value: string }, rows: readonly { label: string; value: string }[], language?: string): { label: string; value: string } {
  if (!isJapanese(language)) return { label: row.label, value: row.value };
  // What it costs is the engine's sentence; what the plugin says of it is said where the words are MOSS Pictures' own.
  if (row.label === "Price") return { label: cardWord(row.label, language), value: cardSentence(cardWord(row.value, language), language) };
  if (row.label.endsWith(" says")) return { label: cardSentence(row.label, language), value: row.label === "MOSS Pictures says" ? quoted(row.value) : row.value };
  // Who wanted it is said by the engine ("The routine Morning"), with the name as it is.
  if (row.label === "Wanted by") return { label: cardWord(row.label, language), value: asker(row.value) };
  const of = (label: string): string | undefined => rows.find((r) => r.label === label)?.value;
  // A plugin's own setting names its plugin: what it can be is that plugin's.
  const changed = row.label === "Now" || row.label === "To", setting = of("Plugin") === undefined ? of("Setting") : undefined, times = row.label === "When" && of("Tools of") !== undefined;
  const known = times ? true
    : !changed ? false
    : of("ID") === LEVEL ? LEVELS.has(row.value)
    : setting !== undefined && (SWITCHES.has(setting) || BOT_SWITCHES.test(setting)) && ON_OFF.has(row.value);
  // "To" beside a setting is what it becomes; on any other card it is who something goes to.
  const label = times || (row.label === "To" && ["Now", "Setting", "Tools"].some((l) => of(l) !== undefined)) ? values.get(row.label) : undefined;
  return { label: label ?? cardWord(row.label, language), value: known ? values.get(row.value) ?? row.value : row.value };
}
