// What a routine that waits for a Slack message watches: ONE channel, or one person's direct messages, read by Slack's own `slack_read_channel` from the last
// message on. Slack's search could look everywhere, but Slack has it for a person's own questions, not for looking again and again: it isn't used for that.
//
// Slack allows 50 reads a minute of a channel through its MCP server, and says for apps that search too: 5 a minute, and fewer when nobody asked for them
// (docs/connectors.md). So all the routines together read twice a minute at most: the more of them, the less often each looks.
import { asksForRest, cutMessage, holdsWords, often, readEvery, readWords, shapeOf, when, type LookFailure, type LookFound, type MessageSource, type ReadTool } from "@waifucave/moss-plugin-sdk/message-watch";
import { channelPage, isAfter, laterTs, oneWriter, type SlackMessage } from "./answer";

export const EVERY_MS = 5 * 60_000;
export const EVERY_LEAST_MS = 2 * 60_000;
const PAGE = 100, PAGES = 2, AHEAD_S = 600;
/** Between two looks, whichever routines they are for. */
export const BETWEEN_MS = 30_000;
const ONE_PLACE = "Slack only lets MOSS watch one channel, or one person's direct messages to the signed-in person, not a person or words everywhere";
const HOW = "`in` is its link or its id: C… or G… for a channel, U… for a person. Your Slack tools find it by name";

export interface SlackFields { in: string; from?: string; words?: string; everyMs: number }
/** The last message seen, and who is signed in. */
export interface SlackMark { ts: string; me?: string }

const isPerson = (id: string): boolean => /^[UW]/.test(id);

/** The id in what was given: an id, a mention, or a link to a channel, a person or a message. */
function placeOf(v: string): string | undefined {
  const link = /^<?https:\/\/[a-z0-9.-]+\.slack\.com\/(.+)$/i.exec(v)?.[1];
  if (link !== undefined) return /(?:^|\/)(?:archives|team|client\/[A-Z0-9]+|user_profile)\/([CGDUW][A-Z0-9]{6,})\b/.exec(link)?.[1];
  return /^(?:<[@#])?([CGDUW][A-Z0-9]{6,})(?:\|[^>]*)?>?$/.exec(v)?.[1];
}

function fields(raw: Record<string, unknown>): SlackFields {
  const place = readWords(raw, "in"), from = readWords(raw, "from"), words = readWords(raw, "words");
  if (place === undefined) throw new Error(`${ONE_PLACE}. Name the one place. ${HOW}`);
  const id = placeOf(place);
  if (id === undefined) throw new Error(`"${place.slice(0, 100)}" isn't one place in Slack. ${ONE_PLACE}. ${HOW}`);
  return { in: id, everyMs: readEvery(raw["every"], { usual: EVERY_MS, least: EVERY_LEAST_MS }), ...(from === undefined ? {} : { from: placeOf(from) ?? from }), ...(words === undefined ? {} : { words }) };
}

/** What Slack's codes for a channel it doesn't open mean. Only its codes are looked at. */
function refusal(said: string): LookFailure {
  if (asksForRest(said)) return { why: "it asks MOSS to look less often for a while", rate: true };
  if (/channel_not_found|not_in_channel|no_permission|access_denied|user_not_found|is_archived/i.test(said)) return { why: "it doesn't open that channel or conversation for the signed-in person", now: true };
  if (/missing_scope|not_allowed_token_type/i.test(said)) return { why: "the person's sign-in doesn't cover reading that conversation", now: true };
  return { why: `it refused the look (its answer was ${shapeOf(said)})` };
}

const place = (f: SlackFields, label: string | undefined): string => (isPerson(f.in) ? label ?? "somebody" : label === undefined || /^dm\b/i.test(label) ? "a conversation" : label.startsWith("#") ? label : `#${label}`);
const words = (m: SlackMessage): string => `${m.name ?? "Somebody"}${m.user === undefined ? "" : ` (${m.user})`}, ${when(Math.floor(Number(m.ts) * 1000))}:\n${cutMessage(m.text === "" ? "(no text: a file or a picture)" : m.text)}`;

export function slackSource(): MessageSource<SlackFields, SlackMark> {
  /** Who is signed in, once Slack said it; asked anew after a sign-in ended, since another person may sign in. */
  let me: string | undefined, again = false, asked = -Infinity;
  const ask = async (read: ReadTool, tool: string, input: Record<string, unknown>) => { const a = await read(tool, input); if (!a.ok && a.why === "sign-in") { me = undefined; again = true; } return a; };
  const whoIsMe = async (read: ReadTool, mark: SlackMark | undefined, now: number): Promise<string | undefined> => {
    const known = mark?.me;
    if (me === undefined && !again && known !== undefined) me = known;
    // (A search is for the making of a routine; while one waits it is tried again once a day at most.)
    if (me !== undefined || (mark !== undefined && !again && now - asked < 24 * 3_600_000)) return me ?? known;
    asked = now;
    // Slack names nobody as signed in, but the writer of "from:me" is. Public channels first; the rest only where nothing of theirs stands there.
    for (const tool of ["slack_search_public", "slack_search_public_and_private"]) {
      const a = await ask(read, tool, { query: "from:me", sort: "timestamp", limit: 5 });
      me = a.ok && a.failed !== true ? oneWriter(a.text, a.structured) : undefined;
      if (me !== undefined) { again = false; return me; }
    }
    return known;
  };

  return {
    type: "slack", service: "Slack", fields, betweenMs: BETWEEN_MS,
    key: (f) => JSON.stringify([f.in, f.from, f.words]),
    everyMs: (f, watches) => Math.max(f.everyMs, Math.ceil((watches * BETWEEN_MS) / 60_000) * 60_000),
    summary: (f, label, every) => `When ${isPerson(f.in) ? `${place(f, label)} writes to you in Slack` : `${f.from === undefined ? "a message comes" : `${/^[UW][A-Z0-9]{6,}$/.test(f.from) ? "one person" : f.from} writes`} in ${place(f, label)} in Slack`}${f.words === undefined ? "" : ` (“${f.words}”)`}, looked at ${often(every)}`,
    says: (f, label, every) => `MOSS reads ${isPerson(f.in) ? `the direct messages of ${place(f, label)}` : place(f, label)} ${often(every)}, from now on; with more routines that wait for Slack each looks less often. What the signed-in person writes themself never starts it, nor what you send for them. It doesn't see: other channels or conversations, and replies inside a thread. ${ONE_PLACE}; for another place make another routine.`,

    async look(f, mark, read, now): Promise<LookFound<SlackMark> | LookFailure> {
      const messages: SlackMessage[] = [];
      let cursor: string | undefined, label: string | undefined, pages = 0;
      do {
        const a = await ask(read, "slack_read_channel", { channel_id: f.in, limit: mark === undefined ? 20 : PAGE, response_format: "detailed", ...(mark === undefined ? {} : { oldest: mark.ts }), ...(cursor === undefined ? {} : { cursor }) });
        if (!a.ok) return { why: a.says, ...(a.why === "later" ? asksForRest(a.says) ? { rate: true as const } : { connection: true as const } : { now: true as const }) };
        if (a.failed === true) return refusal(a.text);
        const page = channelPage(a.text, a.structured);
        if (page === undefined) return { why: `its answer has a form MOSS doesn't know (${shapeOf(a.text, a.structured)}). That is for MOSS's makers to put right` };
        messages.push(...page.messages);
        label ??= page.channel;
        cursor = page.cursor;
        pages++;
      } while (cursor !== undefined && mark !== undefined && pages < PAGES);

      const mine = await whoIsMe(read, mark, now);
      if (mine !== undefined && (f.in === mine || f.from === mine)) return { why: "that is the signed-in person themself, and what they write never starts a routine", now: true };
      if (mine === undefined && !isPerson(f.in) && f.from === undefined) return { why: "it doesn't say who the signed-in person is, so what they write themself can't be told apart in a channel. Name the one person to wait for in `from`", now: true };
      if (isPerson(f.in)) label = messages.find((m) => m.user === f.in)?.name;
      const to = messages.reduce((t, m) => laterTs(m.ts, t), mark?.ts ?? "0.0"), known = mine === undefined ? {} : { me: mine }, called = label === undefined ? {} : { label };
      // (Where nothing was said lately, from now on, with room for a clock that is ahead of Slack's.)
      if (mark === undefined) return { mark: { ts: laterTs(to, `${Math.floor(now / 1000) - AHEAD_S}.000000`), ...known }, messages: [], ...called };
      const from = isPerson(f.in) ? f.in : f.from;
      const fresh = [...new Map(messages.filter((m) => isAfter(m.ts, mark.ts)).map((m) => [m.ts, m])).values()].sort((a, b) => (isAfter(a.ts, b.ts) ? 1 : -1))
        // Their own never counts. Where Slack doesn't say who they are, what an app sent for somebody may be theirs.
        .filter((m) => (mine === undefined ? m.sentUsing !== true : m.user !== mine))
        .filter((m) => from === undefined || m.user === from || (!/^[UW][A-Z0-9]{6,}$/.test(from) && m.name !== undefined && holdsWords(m.name, from)))
        .filter((m) => f.words === undefined || holdsWords(m.text, f.words));
      return { mark: { ts: to, ...known }, messages: fresh.map(words), ...(cursor === undefined ? {} : { more: true as const }), ...called };
    },
  };
}
