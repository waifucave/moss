// `SendMessage`, once for everyone who has it (the owner, 2026-12-27: "make bots and sessions use a same style SendMessage"): its fields, its
// description, what a model may write for them, and the words it is answered with. The bots' tool (bots/tools.ts), the bridge of every
// coding and agent session (agents/bridge/) and the engine's messenger behind it all read them here. What stays apart is only who may reach whom
// (`reachRefusal`), said in the first lines, and how the sender is named to the receiver (`deliveredAs`).
import { CROSS_SESSION_TOOLS, SEND_SUMMARY_MAX, SESSION_MESSAGE_MAX_CHARS, SESSION_SEND_LIMIT, type SendMessageToolInput } from "@waifucave/moss-protocol";
import type { Disposition } from "../contracts/session-host";
import { EXCHANGE_DEPTH_LIMIT } from "./exchange-depth";
import type { IdleNotices } from "./session-watches";

const NAME = CROSS_SESSION_TOOLS.send;

/** The tool as a model is offered it. `reach`: whom this one may write to, and how they are named; `to`: the same for the field, which a bot's agent alone may leave out. */
export function sendMessageTool(o: { reach: string; to: string; needsTo?: true }): { name: string; description: string; inputSchema: Record<string, unknown> } {
  return {
    name: NAME,
    description: [
      o.reach,
      "The message joins their running turn after its next step, or starts a turn when they have nothing to do. It reaches them as a message from you, never as the user's words, and what they do about it is",
      "under their own approvals. An answer, if any, comes to you the same way: go on with your work, don't wait or ask again.",
      "A file goes as its library id (file_…) written in the message; they fetch it with get_file.",
      `At most ${SESSION_SEND_LIMIT} a minute.`,
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        to: { type: "string", description: o.to },
        message: { type: "string", description: "What to say. Write it to stand on its own: they see nothing else of this conversation. Leave it out only with notifyWhenIdle, to hear from them without sending anything." },
        summary: { type: "string", description: "What it is about in a few words, for the user, who sees it as the message's one line. The receiver doesn't read it." },
        notifyWhenIdle: { type: "boolean", description: "Get one notice when they have nothing left to do, end, or wait for the user. For those that don't report to you: another bot, or a session you didn't start. An agent or session you started reports to you by itself." },
      },
      required: o.needsTo === true ? ["to"] : [],
      additionalProperties: false,
    },
  };
}

/** Names a model writes out of another tool's habit, understood and never offered. */
const ALSO: Readonly<Record<string, string>> = { notify_when_idle: "notifyWhenIdle", text: "message" };
const FIELDS: ReadonlySet<string> = new Set(["to", "message", "summary", "notifyWhenIdle"]);

/** One line of a summary, cut; undefined where there is nothing in it. */
export function summaryLine(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const line = v.replace(/[\s\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ").trim().slice(0, SEND_SUMMARY_MAX).toWellFormed().trim();
  return line === "" ? undefined : line;
}

export const tooLong = (length: number): string => `The message is ${length} characters; ${NAME} takes at most ${SESSION_MESSAGE_MAX_CHARS}.`;

// The refusals both tools say, in one wording.
export const TOO_MANY = `Too many messages: you sent ${SESSION_SEND_LIMIT} in the last minute, the most there may be. If you and another session are answering each other, stop.`;
export function archivedMessage(locale = Intl.DateTimeFormat().resolvedOptions().locale): string {
  return locale.startsWith("ja")
    ? "このセッションはアーカイブ済みです。本人が「アーカイブ済み」で「元に戻す」を選ぶと、またメッセージを送れます。"
    : "This session is archived. The person can restore it by choosing Put back in Archived.";
}

export const hasEnded = (who: string, why?: string): string => `${who} has ended${why === undefined ? "" : ` (${why})`}; it takes no messages.`;
export const drivenElsewhere = (client: string): string => `This session is driven from ${client}: message it there.`;
/** `off`: that computer's own words ("Laptop is off"). */
export const notDelivered = (off: string): string => `Not delivered: ${off}.`;
export const programMissingRefusal = (agent: string, program: string): string => `Not delivered: ${agent} can't run here: its program ${program} isn't installed on this environment`;
/** A delivery that threw. `off`: the environment it was for is off, and its message says so whole. */
export const notSent = (words: string, off: boolean): string => (off ? `${words}.` : `The message wasn't sent: ${words}`);

/** What a model wrote, as the tool takes it, or why it doesn't: nothing is sent then. */
export function readSendMessage(raw: unknown): SendMessageToolInput | { refused: string } {
  const given = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const i: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(given)) {
    if (v === undefined || v === null) continue;
    const name = ALSO[k] ?? k;
    if (!FIELDS.has(name)) return { refused: `Not sent: ${NAME} takes to, message, summary and notifyWhenIdle, and no ${JSON.stringify(k.slice(0, 60))}. A file goes as its library id (file_…) in the message.` };
    if (i[name] === undefined || k === name) i[name] = v;
  }
  const to = typeof i["to"] === "string" ? i["to"].trim() : undefined;
  if (i["to"] !== undefined && to === undefined) return { refused: `Not sent: ${NAME}'s to is one id or name.` };
  if (to !== undefined && to.length > 200) return { refused: `Not sent: no session is called that; ${NAME}'s to is an id or a name.` };
  if (i["message"] !== undefined && typeof i["message"] !== "string") return { refused: `Not sent: ${NAME}'s message is text.` };
  const message = (i["message"] as string | undefined)?.trim() === "" ? undefined : (i["message"] as string | undefined);
  if (message !== undefined && message.length > SESSION_MESSAGE_MAX_CHARS) return { refused: tooLong(message.length) };
  const asked = i["notifyWhenIdle"], notify = asked === true || (typeof asked === "string" && asked.trim().toLowerCase() === "true");
  if (message === undefined && !notify) return { refused: `${NAME} needs a message.` };
  const summary = message === undefined ? undefined : summaryLine(i["summary"]);
  return { ...(to ? { to } : {}), ...(message === undefined ? {} : { message: message.toWellFormed() }), ...(summary === undefined ? {} : { summary }), ...(notify ? { notifyWhenIdle: true } : {}) };
}

/** An agent's `SendMessage` as the bridge hands it on (`readSendMessage` read it). No `text`: only the notice is asked for. */
export interface BridgeMessage { text?: string; to?: string; summary?: string; notifyWhenIdle?: boolean }

/** What an agent wrote, as the bridge hands it on, or why it isn't sent. */
export function bridgeMessage(args: unknown): BridgeMessage | { refused: string } {
  const read = readSendMessage(args);
  if ("refused" in read) return read;
  const { message, ...rest } = read;
  return { ...(message === undefined ? {} : { text: message }), ...rest };
}

/** What every sender is told of a message to a dormant agent whose backend plugin isn't here: it waits, with no time limit,
 *  until the program is (the same words ListAgents shows). */
export const AGENT_PROGRAM_MISSING = "waits: its agent program isn't available on this environment now";

/** What became of a sent message. `waitingFor`: the target's computer answers but hasn't taken it yet (a message to a computer that is off is
 *  refused instead). */
export function deliveryOutcome(disposition: Disposition | undefined, waitingFor?: string, waitingForBackend?: string): string {
  if (waitingForBackend !== undefined) return AGENT_PROGRAM_MISSING;
  if (waitingFor !== undefined) return `${waitingFor} hasn't taken it yet; it is sent again, and you are told if it can't be delivered`;
  switch (disposition) {
    case "folded":
      return "it joins their running turn after its next tool call";
    case "turn":
      return "it starts their next turn now";
    case "queued":
      return "it waits for their next turn";
    case "interrupted":
      return "it interrupted their turn";
    case "note":
      return "it was added as a note";
    default:
      return "delivered";
  }
}

/** What came of asking for a notice. `set`: it comes. `reports`: what comes of it is told to the sender anyway. `idle`: there is nothing to wait for. */
export type NoticeAsked = "set" | "reports" | "idle";

/** The tool's answer: where it went, what became of it, and whether the sender hears when they are done. `outcome`: none where nothing was sent. */
export function sentWords(who: string, outcome: string | undefined, notice?: NoticeAsked): string {
  if (outcome !== undefined) {
    const more = notice === "set" ? " You get one notice when they have nothing left to do; go on meanwhile."
      : notice === "reports" ? " Their report comes to you by itself when they are done, so there is no notice beside it." : "";
    return `Sent to ${who}: ${outcome}.${more}`;
  }
  if (notice === "set") return `You get one notice when ${who} has nothing left to do; nothing was sent. Go on meanwhile.`;
  if (notice === "reports") return `Nothing was sent, and no notice is needed: ${who} reports to you by itself when it is done.`;
  return `${who} has nothing to do right now, so there is no notice to wait for; nothing was sent.`;
}

export const NO_NOTICES = "Not sent: notifyWhenIdle doesn't work here. Send it without.";
export const NOTICES_FULL = "Not sent: you wait for as many sessions as one can already. Send it without notifyWhenIdle.";

/** Why a notice can't be asked for, before anything is sent; undefined where it can. `alone`: without a message, whose own delivery says when that
 *  environment is off. */
export function noticeRefusal(notices: IdleNotices | undefined, asking: string, session: string, alone: boolean): string | undefined {
  if (notices === undefined) return NO_NOTICES;
  const off = alone ? notices.offAt(session) : undefined;
  if (off !== undefined) return `No notice: ${off} is off.`;
  return notices.room(asking, session) ? undefined : NOTICES_FULL;
}

/** Whether what comes of a session's work is told to `by` anyway (`DurableSessionHost.reportsTo`). */
export type ReportsTo = (session: string, by: string, disposition?: Disposition) => boolean;

/** Sends with a notice asked for (`noticeRefusal` said it can be). The notice is kept before the message goes, so an engine that stops in between
 *  loses neither, and counts from the turn that takes the message; a message that wasn't sent leaves none. `depth`: the message's own. */
export async function sendWithNotice<T>(o: { notices: IdleNotices; reportsTo?: ReportsTo; asking: string; session: string; depth: number }, send: () => Promise<T>): Promise<{ sent: T; notice: NoticeAsked }> {
  // One more than the message's: the notice counts as an answer to it, so two sessions waking each other stop where two answering each other do.
  const held = o.notices.expect(o.asking, o.session, { depth: Math.min(o.depth + 1, EXCHANGE_DEPTH_LIMIT) });
  let sent: T;
  try {
    sent = await send();
  } catch (err) {
    held.drop();
    throw err;
  }
  const reports = o.reportsTo?.(o.session, o.asking, (sent as { disposition?: Disposition } | undefined)?.disposition) === true;
  held.sent(reports);
  return { sent, notice: reports ? "reports" : "set" };
}

/** Asks for the notice alone (`noticeRefusal` said it can be): nothing goes to that session. `depth`: what a message sent now would have. */
export function noticeAlone(o: { notices: IdleNotices; reportsTo?: ReportsTo; asking: string; session: string; depth: number }): NoticeAsked {
  if (o.notices.atRest(o.session)) return "idle";
  const reports = o.reportsTo?.(o.session, o.asking) === true;
  if (!o.notices.ask(o.asking, o.session, { depth: o.depth, reports })) return "idle";
  return reports ? "reports" : "set";
}
