// What a routine that waits for a Slack message watches: ONE channel, or one person's direct messages, read by Slack's own `slack_read_channel` from the last
// message on. Slack's search could look everywhere, but Slack has it for a person's own questions: MOSS searches once, for who is signed in, while the person or
// their bot makes or changes such a routine, and never while one waits.
//
// Slack may slow down the person's sign-in, or their whole workspace, if it is read too often, above all where nobody asked just then (docs/connectors.md). So
// all the routines together look four times a minute at most: the more of them, the less often each looks. An app of the person's own workspace may read a
// channel 50 times a minute, but another of Slack's pages names five for an app that searches too, so MOSS stays under that.
import { asksForRest, restAsked, cutMessage, holdsWords, often, readEvery, readWords, shapeOf, when, type LookFailure, type LookFound, type MessageSource, type ReadTool } from "@waifucave/moss-plugin-sdk/message-watch";
import { channelPage, isAfter, laterTs, namedIn, oneWriter, type Named, type SlackMessage } from "./answer";

export const EVERY_MS = 2 * 60_000;
export const EVERY_LEAST_MS = 60_000;
const PAGE = 100, PAGES = 2, AHEAD_S = 600;
/** Between two looks, whichever routines they are for. */
export const BETWEEN_MS = 15_000;
/** How long Slack is left alone the first time it asks for it, unless it asks for longer. */
const REST_MS = 5 * 60_000;
const ONE_PLACE = "Slack only lets MOSS watch one channel, or one person's direct messages to the signed-in person, not a person or words everywhere";
const SLOWS = "Slack may slow down the person's sign-in, or their workspace, if it reads too often";
const HOW = "`in` is its name as Slack shows it (#channel, or a person's name), its link or its id";

export interface SlackFields { in: string; from?: string; words?: string; everyMs: number; /** What the ids are called. */ names: Record<string, string> }
/** The last message seen, and who is signed in. `again`: the sign-in ended since Slack said who, so it may be somebody else's now. */
export interface SlackMark { ts: string; me?: string; again?: true }

const isPerson = (id: string): boolean => /^[UW]/.test(id);

/** The id in what was given: an id, a mention, or a link to a channel, a person or a message. */
function placeOf(v: string): string | undefined {
  const link = /^<?https:\/\/[a-z0-9.-]+\.slack\.com\/(.+)$/i.exec(v)?.[1];
  if (link !== undefined) return /(?:^|\/)(?:archives|team|client\/[A-Z0-9]+|user_profile)\/([CGDUW][A-Z0-9]{6,})\b/.exec(link)?.[1];
  // (A routine is read back as "Anna Example (U0…)": the id is what counts.)
  return (/^(?:<[@#])?([CGDUW][A-Z0-9]{6,})(?:\|[^>]*)?>?$/.exec(v) ?? /\(([CGDUW](?=[A-Z0-9]*\d)[A-Z0-9]{6,})\)$/.exec(v))?.[1];
}
/** An app's own id is one too, for whose messages count. */
const writerOf = (v: string): string | undefined => placeOf(v) ?? /(?:^|\()(B(?=[A-Z0-9]*\d)[A-Z0-9]{6,})\)?$/.exec(v)?.[1];

/** What values of the fields are called, as the routine's file has it beside them. */
const namesIn = (raw: Record<string, unknown>): Record<string, string> => {
  const n = raw["names"];
  return n === null || typeof n !== "object" || Array.isArray(n) ? {} : Object.fromEntries(Object.entries(n).filter((e): e is [string, string] => typeof e[1] === "string" && e[1].trim() !== "" && e[1].length <= 200));
};

const bare = (s: string): string => s.normalize("NFC").toLocaleLowerCase().replace(/^[@#]/, "").replace(/\s+/g, " ").trim();
const shownAs = (n: Named): string => (isPerson(n.id) ? n.names[0]! : `#${n.names[0]!}`);
/** The one that is meant: called exactly so, else the only one whose name has the words. */
function meant(typed: string, all: Named[], kinds: string[]): Named {
  const said = bare(typed), exact = all.filter((n) => n.names.some((x) => bare(x) === said)), found = exact.length > 0 ? exact : all.filter((n) => n.names.some((x) => holdsWords(x, said)));
  if (found.length === 1) return found[0]!;
  const what = kinds.length > 1 ? "neither a person nor a channel" : kinds[0] === "channel" ? "no channel" : "nobody";
  if (found.length === 0) throw new Error(`Slack finds ${what} called “${typed}” for the signed-in person. Write the name as Slack shows it, or its link or id`);
  throw new Error(`Slack finds several for “${typed}”: ${found.slice(0, 6).map((n) => `${shownAs(n)} (${n.id})`).join(", ")}${found.length > 6 ? ` and ${found.length - 6} more` : ""}. Write the whole name, or the id`);
}

function fields(raw: Record<string, unknown>): SlackFields {
  const place = readWords(raw, "in"), from = readWords(raw, "from"), words = readWords(raw, "words");
  if (place === undefined) throw new Error(`${ONE_PLACE}. Name the one place. ${HOW}`);
  const id = placeOf(place);
  if (id === undefined) throw new Error(`"${place.slice(0, 100)}" isn't one place in Slack. ${ONE_PLACE}. ${HOW}`);
  const at = from === undefined ? undefined : writerOf(from), known = namesIn(raw), names = Object.fromEntries([id, at].flatMap((x) => (x !== undefined && known[x] !== undefined ? [[x, known[x]!]] : [])));
  return { in: id, names, everyMs: readEvery(raw["every"], { usual: EVERY_MS, least: EVERY_LEAST_MS }), ...(from === undefined ? {} : { from: at ?? from }), ...(words === undefined ? {} : { words }) };
}

/** What Slack's codes for a channel it doesn't open mean. Only its codes are looked at. */
function refusal(said: string): LookFailure {
  if (asksForRest(said)) return { why: "it asks MOSS to look less often for a while", rate: true, ...restAsked(said) };
  if (/channel_not_found|not_in_channel|no_permission|access_denied|user_not_found|is_archived/i.test(said)) return { why: "it doesn't open that channel or conversation for the signed-in person", now: true };
  if (/missing_scope|not_allowed_token_type/i.test(said)) return { why: "the person's sign-in doesn't cover reading that conversation", now: true };
  return { why: `it refused the look (its answer was ${shapeOf(said)})` };
}

const channel = (label: string | undefined): string | undefined => (label === undefined || /^dm\b/i.test(label) ? undefined : label.startsWith("#") ? label : `#${label}`);
const place = (f: SlackFields, label: string | undefined): string => (isPerson(f.in) ? f.names[f.in] ?? label ?? "somebody" : channel(label) ?? f.names[f.in] ?? "a conversation");
const writer = (f: SlackFields): string => f.names[f.from!] ?? (/^[UWB][A-Z0-9]{6,}$/.test(f.from!) ? "one person" : f.from!);
const words = (m: SlackMessage): string => `${m.name ?? "Somebody"}${m.user === undefined ? "" : ` (${m.user})`}, ${when(Math.floor(Number(m.ts) * 1000))}:\n${cutMessage(m.text === "" ? "(no text: a file or a picture)" : m.text)}`;

export function slackSource(): MessageSource<SlackFields, SlackMark> {
  /** Who is signed in, once Slack said it. After a sign-in ended it isn't sure any more, until a routine is made or changed the next time. */
  let me: string | undefined, ended = false;
  const ask = async (read: ReadTool, tool: string, input: Record<string, unknown>) => { const a = await read(tool, input); if (!a.ok && a.why === "sign-in") { me = undefined; ended = true; } return a; };
  /** Slack names nobody as signed in, but the writer of "from:me" is. Public channels first; the rest only where nothing of theirs stands there. */
  const search = async (read: ReadTool): Promise<void> => {
    for (const tool of ["slack_search_public", "slack_search_public_and_private"]) {
      const a = await ask(read, tool, { query: "from:me", sort: "timestamp", limit: 5 });
      const one = a.ok && a.failed !== true ? oneWriter(a.text, a.structured) : undefined;
      if (one !== undefined) { me = one; ended = false; return; }
    }
  };
  /** What Slack finds for a name or an id. */
  const find = async (read: ReadTool, kind: "person" | "channel", query: string): Promise<Named[]> => {
    // (Its search of channels looks at the public ones alone unless it is told.)
    const asks = kind === "person" ? [{ tool: "slack_search_users", input: {} }] : [{ tool: "slack_search_channels", input: {} }, { tool: "slack_search_channels", input: { channel_types: "public_channel,private_channel" } }];
    for (const [i, { tool, input }] of asks.entries()) {
      const a = await ask(read, tool, { query, limit: 20, ...input });
      if (!a.ok || a.failed === true) { if (i > 0) return []; throw new Error(`Slack can't look for “${query}”: ${a.ok ? refusal(a.text).why : a.says}. Its link or id works without that`); }
      const got = namedIn(kind, a.text, a.structured);
      if (got === undefined) { if (i > 0) return []; throw new Error(`Slack can't look for “${query}”: its answer has a form MOSS doesn't know (${shapeOf(a.text, a.structured)}). Its link or id works without that`); }
      if (got.length > 0) return got;
    }
    return [];
  };
  /** The id of what was written, and what it is called. */
  const known = async (read: ReadTool, typed: string, kinds: ("person" | "channel")[], names: Record<string, string>): Promise<{ id: string; name?: string }> => {
    const id = kinds.includes("channel") ? placeOf(typed) : writerOf(typed);
    if (id === undefined) { const all: Named[] = []; for (const k of kinds) all.push(...await find(read, k, typed.replace(/^[@#]/, "").trim())); const one = meant(typed, all, kinds); return { id: one.id, name: shownAs(one) }; }
    if (names[id] !== undefined || !isPerson(id)) return { id, ...(names[id] === undefined ? {} : { name: names[id]! }) };
    // A person given by the id alone: whoever it is, the id is enough to go on.
    const one = (await find(read, "person", id).catch(() => [])).find((n) => n.id === id);
    return { id, ...(one === undefined ? {} : { name: shownAs(one) }) };
  };
  const whoIsMe = (mark: SlackMark | undefined): { id?: string; sure: boolean } => {
    if (me === undefined && !ended && mark?.again !== true) me = mark?.me;
    const id = me ?? mark?.me;
    return { sure: me !== undefined, ...(id === undefined ? {} : { id }) };
  };
  const NOBODY = "it didn't say who the signed-in person is, so what they write themself can't be told apart in a channel. Name the one person to wait for in `from`";

  return {
    type: "slack", service: "Slack", fields, betweenMs: BETWEEN_MS, restMs: REST_MS,
    /** The person writes names, the calls take ids: looked up while the routine is made or changed, and kept beside each other in its file. */
    async resolve(raw, read) {
      const place = readWords(raw, "in"), from = readWords(raw, "from"), names = namesIn(raw), out: Record<string, unknown> = { ...raw }, kept: Record<string, string> = {};
      readEvery(raw["every"], { usual: EVERY_MS, least: EVERY_LEAST_MS });
      if (place === undefined || (/^<?https?:/i.test(place) && placeOf(place) === undefined)) return raw;
      const at = await known(read, place, place.startsWith("#") ? ["channel"] : place.startsWith("@") ? ["person"] : ["person", "channel"], names);
      out["in"] = at.id;
      if (at.name !== undefined) kept[at.id] = at.name;
      if (from !== undefined) { const who = await known(read, from, ["person"], names); out["from"] = who.id; if (who.name !== undefined) kept[who.id] = who.name; }
      out["names"] = kept;
      return out;
    },
    named: (f, label) => { const c = isPerson(f.in) ? f.names[f.in] ?? label : channel(label) ?? f.names[f.in]; return { ...f.names, ...(c === undefined ? {} : { [f.in]: c }) }; },
    key: (f) => JSON.stringify([f.in, f.from, f.words]),
    everyMs: (f, watches) => Math.max(f.everyMs, Math.ceil((watches * BETWEEN_MS) / 60_000) * 60_000),
    summary: (f, label, every) => `When ${isPerson(f.in) ? `${place(f, label)} writes to you in Slack` : `${f.from === undefined ? "a message comes" : `${writer(f)} writes`} in ${place(f, label)} in Slack`}${f.words === undefined ? "" : ` (“${f.words}”)`}, looked at ${often(every)}`,
    says: (f, label, every) => `MOSS reads ${isPerson(f.in) ? `the direct messages of ${place(f, label)}` : place(f, label)} ${often(every)}, from now on, and no oftener, since ${SLOWS}; with many routines that wait for Slack each looks less often. What the signed-in person writes themself never starts it, nor what you send for them. It doesn't see: other channels or conversations, and replies inside a thread. ${ONE_PLACE}; for another place make another routine.`,

    async look(f, mark, read, now, making): Promise<LookFound<SlackMark> | LookFailure> {
      const open = !isPerson(f.in) && f.from === undefined;
      if (!making && open && whoIsMe(mark).id === undefined) return { why: `${NOBODY}, or give the routine its trigger again: only then does MOSS ask Slack who it is`, now: true };
      const messages: SlackMessage[] = [];
      let cursor: string | undefined, label: string | undefined, pages = 0;
      do {
        const a = await ask(read, "slack_read_channel", { channel_id: f.in, limit: mark === undefined ? 20 : PAGE, response_format: "detailed", ...(mark === undefined ? {} : { oldest: mark.ts }), ...(cursor === undefined ? {} : { cursor }) });
        if (!a.ok) return { why: a.says, ...(a.why === "later" ? asksForRest(a.says) ? { rate: true as const, ...restAsked(a.says) } : { connection: true as const } : { now: true as const }) };
        if (a.failed === true) return refusal(a.text);
        const page = channelPage(a.text, a.structured);
        if (page === undefined) return { why: `its answer has a form MOSS doesn't know (${shapeOf(a.text, a.structured)}). That is for MOSS's makers to put right` };
        messages.push(...page.messages);
        label ??= page.channel;
        cursor = page.cursor;
        pages++;
      } while (cursor !== undefined && mark !== undefined && pages < PAGES);

      if (making) await search(read);
      const { id: mine, sure } = whoIsMe(mark);
      if (mine !== undefined && (f.in === mine || f.from === mine)) return { why: "that is the signed-in person themself, and what they write never starts a routine", now: true };
      if (mine === undefined && open) return { why: NOBODY, now: true };
      if (isPerson(f.in)) label = messages.find((m) => m.user === f.in)?.name;
      const to = messages.reduce((t, m) => laterTs(m.ts, t), mark?.ts ?? "0.0"), known = mine === undefined ? {} : { me: mine, ...(sure ? {} : { again: true as const }) }, called = label === undefined ? {} : { label };
      // (Where nothing was said lately, from now on, with room for a clock that is ahead of Slack's.)
      if (mark === undefined) return { mark: { ts: laterTs(to, `${Math.floor(now / 1000) - AHEAD_S}.000000`), ...known }, messages: [], ...called };
      const from = isPerson(f.in) ? f.in : f.from;
      const fresh = [...new Map(messages.filter((m) => isAfter(m.ts, mark.ts)).map((m) => [m.ts, m])).values()].sort((a, b) => (isAfter(a.ts, b.ts) ? 1 : -1))
        // Their own never counts. Where it isn't sure who they are, what an app sent for somebody may be theirs.
        .filter((m) => m.user !== mine && (sure || m.sentUsing !== true))
        .filter((m) => from === undefined || m.user === from || (!/^[UWB][A-Z0-9]{6,}$/.test(from) && m.name !== undefined && holdsWords(m.name, from)))
        .filter((m) => f.words === undefined || holdsWords(m.text, f.words));
      return { mark: { ts: to, ...known }, messages: fresh.map(words), ...(cursor === undefined ? {} : { more: true as const }), ...called };
    },
  };
}
