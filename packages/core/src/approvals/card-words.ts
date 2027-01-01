// How the engine describes a card in plain words (`Card.say`, protocol approvals.ts): the one sentence of what is asked, a heading
// for each field, one line for what "Always" keeps, and which fields those sentences already say in full. The broker calls this for
// every card it raises itself (`#showCard`), from the same request the card's fields come from; a requester only adds the few words
// the broker can't know (`CardWords`). Every screen draws from this, so a kind of card a phone has never heard of still reads in
// words. Nothing here decides anything: the fields, the options and the kept rule are what they were.
//
// A sentence holds MOSS's own words, the bot's name as the person sees it, an environment's name, and names a builder vouches for
// (`act`). A path, a command, a web address a model chose or a tool's name from a plugin never becomes a word of it: those are drawn
// as fields (one exception: the model a coding agent starts on, by its id where it has no plain name; title-name.ts `idInSentence`).
//
// The same card in two lines, for MOSS's own screens (`title`, `line`, `acts`, `words`): a short question, then who asks and what will
// happen. The sentence may name what somebody else named, and say what a bot says its own call is for, by the rules of title-name.ts;
// what will really run, be written or be sent stands open under it from its field (`acts`), whatever the sentence says.
import { CARD_FIELD_LABELS, humanLabel, type Card, type CardSay, type SealedValue } from "@waifucave/moss-protocol";
import { connectorName } from "@waifucave/moss-plugin-sdk/plain";
import type { ActionEffect } from "../contracts/approval-broker";
import { plainOf, shownCode } from "./strings";
import { describedAct, nameInLine } from "./title-name";
import { WANTED_BY } from "./wanted-by";

/** What a requester says of its own card, beyond its fields. */
export interface CardWords {
  /** What the asker wants to do, after "<who> wants to " and before "on <environment>": MOSS's own words ("start OpenCode"). */
  act?: string;
  /** The whole sentence, where "<who> wants to" doesn't fit. */
  ask?: string;
  /** Who asks, when it isn't the bot itself: its agent, or a page a plugin shows. */
  asker?: "agent" | "page";
  /** Headings for this card's own fields. */
  labels?: Readonly<Record<string, string>>;
  /** Fields the sentence says in full. */
  said?: readonly string[];
  /** The whole line for what the "always" answer keeps, on a card whose "always" is no saved rule (`Card.access`). */
  always?: string;
  /** What the "always" answer lets happen, after "<who> may " and before "on <environment>" ("start OpenCode"). */
  may?: string;
  /** The short question ("Delete a bot?"): the engine's own words, a name only as `titleWithName` lets one in. */
  title?: string;
  /** The one sentence, after "<who> wants to ", or after "This will " where the person began it themselves ("delete Fern for good. It
   *  can't be undone"). A name in it has passed `nameInLine`. */
  does?: string;
  /** The same where "wants to" doesn't fit, after who asks ("wants Morning to run fully automatic"). */
  says?: string;
  /** The whole sentence, where nobody asks ("There's no internet."). */
  line?: string;
  /** What the asker wrote of its own call: the sentence where it can be one (`describedAct`). `it`: what is asked of an agent it starts, and
   *  `runs`, the engine's own sentence after it, of what that agent runs with. */
  described?: { text: unknown; it?: true; runs?: string };
  /** The fields that stand open under the sentence, beside the command, the files and the address, which always do. */
  acts?: readonly string[];
  /** Fields that needn't stand open, though they are the command, the files or the address. */
  folded?: readonly string[];
  /** Who wanted it, by the name the person knows, when it is neither the bot nor the session that raised it. */
  by?: string;
}

/** The titles of a bot's tool card and of a coding agent's, by what the call does: the engine's fixed words, which the sentence says
 *  again with who and where. */
export const TOOL_TITLES: Record<ActionEffect, string> = {
  read: "Read files", search: "Search", think: "Plan", fetch: "Fetch a web page", edit: "Change files", move: "Move files",
  delete: "Delete files", execute: "Run a command", screen: "Use the screen", purchase: "Make a purchase", other: "Use a tool",
};
export const AGENT_TITLES: Record<ActionEffect, string> = {
  read: "An agent wants to read files", search: "An agent wants to search files", think: "An agent wants to think",
  fetch: "An agent wants to fetch from the web", edit: "An agent wants to edit files", move: "An agent wants to move files",
  delete: "An agent wants to delete files", execute: "An agent wants to run a command", screen: "An agent wants to control the screen",
  purchase: "An agent wants to buy something", other: "An agent wants to use a tool",
};
const FIXED_TITLES: ReadonlySet<string> = new Set([...Object.values(TOOL_TITLES), ...Object.values(AGENT_TITLES)]);

/** What each kind of act is called after "wants to". */
const ACTS: Record<ActionEffect, readonly [one: string, many: string]> = {
  read: ["read a file", "read files"], search: ["search", "search files"], think: ["plan", "plan"], fetch: ["read a web page", "read web pages"],
  edit: ["change a file", "change files"], move: ["move a file", "move files"], delete: ["delete a file", "delete files"],
  execute: ["run a command", "run a command"], screen: ["use the screen", "use the screen"], purchase: ["spend money", "spend money"], other: ["use a tool", "use a tool"],
};

/** A bot's tool card and an agent's as a short question, by what the call does: for one file, and for more. */
const ASKED: Record<ActionEffect, readonly [one: string, many: string]> = {
  read: ["Read a file?", "Read files?"], search: ["Search a folder?", "Search your files?"], think: ["Make a plan?", "Make a plan?"], fetch: ["Read a web page?", "Read web pages?"],
  edit: ["Change a file?", "Change files?"], move: ["Move a file?", "Move files?"], delete: ["Delete a file?", "Delete files?"],
  execute: ["Run a command?", "Run a command?"], screen: ["Use the screen?", "Use the screen?"], purchase: ["Buy something?", "Buy something?"], other: ["Use a tool?", "Use a tool?"],
};
/** What it wants to do, where the thing itself stands under the sentence. */
const DOES: Record<ActionEffect, readonly [one: string, many: string]> = {
  read: ["read this file", "read these files"], search: ["search this folder", "search these folders"], think: ["make a plan", "make a plan"], fetch: ["read this web page", "read these web pages"],
  edit: ["change this file", "change these files"], move: ["move this file", "move these files"], delete: ["delete this file", "delete these files"],
  execute: ["run this command", "run this command"], screen: ["use the screen", "use the screen"], purchase: ["buy this", "buy this"], other: ["use a tool", "use a tool"],
};

const textOf = (v: SealedValue | undefined): string | undefined => (v?.type === "text" ? v.text : v?.type === "code" ? v.code : undefined);
const cap = (s: string, max: number): string => { const t = s.toWellFormed(); return t.length <= max ? t : `${t.slice(0, max - 1).toWellFormed()}…`; };

/** The core's prefix on a Browser card's `what` ("Browser: click and type on example.com"): what follows is MOSS's own words. */
const BROWSER_WHAT = "Browser: ";

export interface CardWordsInput {
  card: Pick<Card, "kind" | "fields" | "options">;
  effect: ActionEffect;
  bot?: string;
  session?: string;
  /** The bot's name as the person sees it. */
  name?: string;
  /** The task a copy of the bot is at, by its title. */
  task?: string;
  computers: readonly string[];
  paths?: readonly string[];
  /** The stored rule's shape, where the card offers an "always" (`ruleShapeOf`, its target as it is displayed). */
  rule?: { kind: string; target: string };
  headline?: string;
  words?: CardWords;
}

/** Who asks, as the sentence begins. */
function whoOf(i: CardWordsInput): string {
  const name = i.name !== undefined && i.name.trim() !== "" ? plainOf(i.name) : undefined;
  if (i.words?.asker === "page") return "A page a plugin shows";
  if (i.card.kind === "agent-permission" || i.words?.asker === "agent") return name === undefined ? "A coding agent" : `${name}'s agent`;
  if (name !== undefined && i.task !== undefined) { const task = nameInLine(i.task); return task === undefined ? `A task of ${name}` : `${name}, at the task ${task},`; }
  return name ?? (i.session !== undefined ? "A session of yours" : "MOSS");
}

const onOf = (computers: readonly string[]): string => (computers.length === 0 ? "" : ` on ${computers.map(plainOf).join(" and ")}`);

/** What "Always" keeps, as one line, from the very rule the broker would store: the thing, the bot it holds for (or, for a rule that
 *  names none, the person's own sessions) and the environments it holds on. */
export function alwaysLine(i: Pick<CardWordsInput, "rule" | "bot" | "name" | "computers" | "words">): string | undefined {
  const r = i.rule;
  if (r === undefined) return undefined;
  const who = i.bot === undefined ? "your own sessions" : i.name !== undefined && i.name.trim() !== "" ? plainOf(i.name) : i.bot;
  const site = r.kind === "plugin-tool" ? /^mcp__browser__Browser(?:@[^(]+)?\((.+)\)$/.exec(r.target)?.[1] : undefined;
  // A server's tool by its two names, without the wire's spelling (`mcp__notes__add`).
  const wire = r.kind === "plugin-tool" ? /^mcp__(.+?)__(.+)$/.exec(r.target) : null;
  const tool = wire === null ? r.target : `${wire[2]!} from ${wire[1]!}`;
  const on = onOf(i.computers);
  const act = i.words?.may !== undefined ? `${i.words.may}${on}`
    : site !== undefined ? `click and type on ${site}${on}`
    : r.kind === "command" ? `run exactly this command${on}, in any folder`
    : r.kind === "file" ? `change ${r.target}${on}`
    : r.kind === "tool" || r.kind === "plugin-tool" ? `use ${tool}${on}, whatever it is given`
    : `do exactly this${on}`;
  return cap(`Always: ${who} may ${act}`, 1000);
}

/** A field's heading on this card. */
function labelOf(name: string, v: SealedValue, i: CardWordsInput): string {
  const own = i.words?.labels?.[name];
  if (own !== undefined) return own;
  const tool = i.card.kind === "tool" || i.card.kind === "agent-permission";
  if (name === "what") return tool ? "Tool" : "What it asks";
  if (name === "title") return "Request";
  if (name === "detail" && v.type === "code") return tool ? "What it is given" : "Details";
  if (name === "rule") return "What Always keeps";
  return CARD_FIELD_LABELS[name] ?? humanLabel(name);
}

/** The fields that say who wanted the card (`wantedBy`). */
const saysWho = (f: CardWordsInput["card"]["fields"]): string[] =>
  Object.entries(f).filter(([, v]) => v?.type === "rows" && v.rows.some((r) => r.label === WANTED_BY)).map(([n]) => n);

/** A plugin's or a server's tool by its two names, in words ("add note from notes"); undefined where either isn't plain. */
function wireTool(what: string | undefined): string | undefined {
  const m = /^mcp__(.+?)__(.+)$/.exec(what ?? "");
  const server = nameInLine(m?.[1]?.startsWith("mcp-") ? connectorName(m[1]) : m?.[1]?.replace(/[_-]+/g, " "));
  // The actual served name, never a plugin's claim about it. ReviewHarvestNotes reads as Review harvest notes.
  const tool = nameInLine(m?.[2]?.replace(/[_-]+/g, " ").replace(/([a-z0-9])([A-Z])(?=[a-z])/g, (_, a, b) => `${a} ${b.toLowerCase()}`));
  return server === undefined || tool === undefined ? undefined : `${tool} from ${server}`;
}

/** The card in two lines, and what stands open under them. */
function twoLines(i: CardWordsInput): Pick<CardSay, "title" | "line" | "acts" | "words"> {
  const f = i.card.fields, w = i.words ?? {};
  const has = (n: string): boolean => (f as Record<string, unknown>)[n] !== undefined;
  const tool = i.card.kind === "tool" || i.card.kind === "agent-permission";
  const open = new Set<string>(w.acts ?? []);
  for (const n of ["command", "paths", "host"]) if (has(n) && w.folded?.includes(n) !== true) open.add(n);
  const by = w.by === undefined ? undefined : nameInLine(plainOf(w.by));
  // Who wanted it stands open where the sentence can't say it.
  if (by === undefined) for (const n of saysWho(f)) open.add(n);
  const asks = by ?? (i.bot === undefined && i.session === undefined && !tool ? undefined : whoOf(i));
  const wants = (does: string): string => (asks === undefined ? `This will ${does}.` : `${asks} wants to ${does}.`);
  const on = onOf(i.computers);
  const many = i.paths !== undefined && i.paths.length > 1 ? 1 : 0;
  const what = textOf(f.what);
  const browser = what?.startsWith(BROWSER_WHAT) === true ? what.slice(BROWSER_WHAT.length) : undefined;
  const title = w.title ?? (browser !== undefined ? "Use a website?" : tool ? ASKED[i.effect][many] : shortQuestion(textOf(f.title)));
  const described = describedAct(w.described?.text);
  let line: string;
  if (described !== undefined) line = `${asks ?? "MOSS"} wants ${w.described!.it === true ? "it " : ""}to ${described}.${w.described!.runs === undefined ? "" : ` ${w.described!.runs}`}`;
  else if (w.line !== undefined) line = w.line;
  else if (w.says !== undefined) line = `${asks ?? "MOSS"} ${w.says}.`;
  else if (w.does !== undefined) line = wants(w.does);
  else if (browser !== undefined) line = wants(browser);
  else if (tool) {
    const wire = wireTool(what);
    const thing = has("command") || has("paths");
    if (i.effect === "other" && !thing && wire === undefined && f.what?.type === "code") open.add("what");
    line = wants(`${wire !== undefined && !thing ? `${i.effect === "purchase" ? "spend money with" : "use"} ${wire}` : thing || i.effect === "fetch" || i.effect === "think" ? DOES[i.effect][many] : ACTS[i.effect][1]}${on}`);
  } else {
    // A card this file has no words for: its own sentence, and everything it carries in view.
    line = what ?? textOf(f.title) ?? "MOSS needs your answer.";
    for (const n of Object.keys(f)) if (n !== "title" && n !== "what" && n !== "rule") open.add(n);
  }
  // What a tool is given is what it does, where no command, file or address says it. (A start's sentence is of the task itself, which its
  // maker opens where nothing was said of it.)
  if (tool && w.described?.it !== true && !["command", "paths", "host"].some((n) => open.has(n))) if (has("detail")) open.add("detail");
  return {
    title: cap(shownCode(title), 200), line: cap(shownCode(line), 1000), acts: [...open].filter(has).sort(),
    ...(described === undefined ? {} : { words: cap(wroteIt(i, asks), 300) }),
  };
}
/** Whose words the sentence is, for whoever opens the details. */
const wroteIt = (i: CardWordsInput, asks: string | undefined): string => (asks === undefined ? "Whoever asks wrote the reason above." : `${asks === whoOf(i) ? asks.replace(/^A coding/, "The coding").replace(/^A session of yours$/, "The session") : asks} wrote the reason above.`);
/** A title as a question of a few words, or the plainest there is. */
const shortQuestion = (title: string | undefined): string => (title !== undefined && /\?$/.test(title) && title.split(/\s+/).length <= 6 ? title : "Allow this?");

/** The card in words. */
export function cardSay(i: CardWordsInput): CardSay {
  const f = i.card.fields;
  const title = textOf(f.title), what = textOf(f.what);
  const tool = i.card.kind === "tool" || i.card.kind === "agent-permission";
  const said = new Set<string>(i.words?.said ?? []);
  const on = onOf(i.computers);
  let ask: string;
  if (i.words?.ask !== undefined) ask = i.words.ask;
  else if (i.headline !== undefined) { ask = i.headline; said.add("what"); said.add("title"); }
  else if (tool) {
    const browser = what?.startsWith(BROWSER_WHAT) === true ? what.slice(BROWSER_WHAT.length) : undefined;
    const act = i.words?.act ?? browser ?? ACTS[i.effect][i.paths !== undefined && i.paths.length === 1 ? 0 : 1];
    ask = `${whoOf(i)} wants to ${act}${on}`;
    if (title !== undefined && FIXED_TITLES.has(title)) said.add("title");
    if (i.computers.length === 1 && textOf(f.computer) === plainOf(i.computers[0]!)) said.add("computer");
    // A built-in's own name (text, one word: MOSS's) says no more than the sentence; a tool of a plugin's or a server's (code) and a
    // sentence are drawn.
    if (browser !== undefined || (f.what?.type === "text" && /^\S+$/.test(f.what.text) && i.effect !== "other")) said.add("what");
  } else {
    ask = title ?? "MOSS needs your answer";
    if (title !== undefined) said.add("title");
  }
  const labels: Record<string, string> = {};
  for (const [name, v] of Object.entries(f)) if (v !== undefined) labels[name] = cap(labelOf(name, v, i), 80);
  const rule = i.card.options.some((o) => o.remember === "always") ? alwaysLine(i) : undefined;
  if (rule !== undefined) said.add("rule");
  const always = i.words?.always !== undefined ? cap(i.words.always, 1000) : rule;
  return {
    ask: cap(shownCode(ask), 1000), labels, ...(always === undefined ? {} : { always: shownCode(always) }), said: [...said].filter((n) => (f as Record<string, unknown>)[n] !== undefined).sort(),
    ...twoLines(i),
  };
}
