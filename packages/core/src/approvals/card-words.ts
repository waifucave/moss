// How the engine describes a card in plain words (`Card.say`, protocol approvals.ts): the one sentence of what is asked, a heading
// for each field, one line for what "Always" keeps, and which fields those sentences already say in full. The broker calls this for
// every card it raises itself (`#showCard`), from the same request the card's fields come from; a requester only adds the few words
// the broker can't know (`CardWords`). Every screen draws from this, so a kind of card a phone has never heard of still reads in
// words. Nothing here decides anything: the fields, the options and the kept rule are what they were.
//
// A sentence holds MOSS's own words, the bot's name as the person sees it, an environment's name, and names a builder vouches for
// (`act`). A path, a command, a web address a model chose or a tool's name from a plugin never becomes a word of it: those are drawn
// as fields (one exception: the model a coding agent starts on, by its id where it has no plain name; title-name.ts `idInSentence`).
import { CARD_FIELD_LABELS, humanLabel, type Card, type CardSay, type SealedValue } from "@waifucave/moss-protocol";
import type { ActionEffect } from "../contracts/approval-broker";
import { plainOf, shownCode } from "./strings";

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
  execute: ["run a command", "run a command"], screen: ["use the screen", "use the screen"], purchase: ["buy something", "buy something"], other: ["use a tool", "use a tool"],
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
  return { ask: cap(shownCode(ask), 1000), labels, ...(always === undefined ? {} : { always: shownCode(always) }), said: [...said].filter((n) => (f as Record<string, unknown>)[n] !== undefined).sort() };
}
