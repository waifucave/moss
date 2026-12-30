// The tools a bot talks with the person by (spec §6.4 "A bot's own thread"): it sends a message, corrects one or takes it back, reacts, and looks up what both
// ever said. What it writes in its turn reaches nobody. None of them asks for anything on a card: a message to its own person is what a bot is for.
//
// Whatever a tool answers is there to go on with: the id and time of what was sent, whether the message before it was seen, and what the person wrote or
// reacted to meanwhile.
import { MESSAGE_EMOJI_MAX, MessageEmoji, MessageId, REPLY_FILE_SEND_TOOL_MAX } from "@waifucave/moss-protocol";
import type { CoreToolDef, CoreToolResult } from "../../runtime-sdk/turn-loop/servers";
import { isFileId } from "../../sessions/file-by-id";
import { replyImageTargets, type SentFileOutcome } from "../../sessions/reply-files";
import type { Given, Shown } from "../../sessions/send-file-tool";
import { takeFileForms } from "../file-forms";
import type { BotMessage, Untold } from "./ledger";
import { instantOf } from "../../routines/zone";
import { messageLine, reactionWords, READ_MESSAGE_MAX, timeOf } from "./lines";
import { messagesAround, searchMessages, type MessageLog } from "./search";
import { uploadTool } from "./upload";

export const MESSAGE_TOOL = "MessagePerson";
/** What these tools do is in the conversation itself, as the message, the correction or the reaction: their calls aren't recorded beside it. */
export const TALKING_TOOLS: ReadonlySet<string> = new Set([MESSAGE_TOOL, "EditMessage", "ReactToMessage"]);

/** Beside the result of a tool that drew a page: how the bot gives it to the person, who sees nothing of it otherwise. */
export const pageLine = (callId: string): string => `[This drew a page the person can use. They see it only if you send it: ${MESSAGE_TOOL} with page: "${callId}".]`;

/** With tools as a script (`BotDriverDeps.execTool`) these stay beside it, called directly: a message to the person is no step of a script. */
export const TALKING_NAMES: Readonly<Record<string, string>> = {
  MessagePerson: "talk__message_person", EditMessage: "talk__edit_message", ReactToMessage: "talk__react_to_message",
  SearchConversation: "talk__search_conversation", ReadConversation: "talk__read_conversation",
};

/** A bot's conversation with its person, as the host keeps it. */
export interface PersonMessages {
  /** `replyTo`: as `replyIdOf` gives it. `page`: a connector's page (MCP Apps) attached to it, by the call it was drawn for and the connector's own name. */
  say(session: string, m: { text: string; replyTo?: string; page?: { callId: string; from: string } }): Promise<{ message: BotMessage; noSuch?: true } | { why: string }>;
  /** What was shown of a message that isn't sent after all goes. */
  unsaid(session: string): void;
  change(session: string, message: string, text: string | null): Promise<BotMessage>;
  react(session: string, message: string, emoji: string | null): Promise<void>;
  message(session: string, id: string): BotMessage | undefined;
  /** Everything the bot said there so far was shown as it wrote it, and nothing sent with a tool. */
  wayBefore(session: string): boolean;
  latest(session: string): BotMessage | undefined;
  meanwhile(session: string): { messages: BotMessage[]; reactions: Untold[] };
  log(session: string): MessageLog;
  /** Up to when the person has seen the conversation, as far as this environment knows. */
  seenUpTo(session: string): number | undefined;
}

export interface MessageToolsDeps {
  personZone?: (() => string) | undefined;
  messages: PersonMessages;
  session: string;
  /** The page a call of this conversation's drew goes with a message: its connector's name; undefined where there is none (`McpAppsService.sent`). */
  page?(callId: string): Promise<string | undefined>;
  /** Which message one answers: the one named, else the person's when they wrote it in a thread of replies. */
  answers(given: string | undefined): string | undefined;
  /** What the plugins' `message.out` hooks make of the text. */
  out(text: string): Promise<string>;
  /** Shows files at this place of the conversation, each by the library's id. `title`: a line over them all, as messages had before. */
  files(given: readonly Given[], o: { title?: string; of?: string; replyTo?: string }): Promise<Required<Omit<Shown, "unrecorded">>>;
  /** Puts files into the library; undefined where it keeps nothing of this conversation. */
  upload(paths: readonly string[]): Promise<readonly SentFileOutcome[] | undefined>;
  /** Everything before the message is in the log. */
  ready(): Promise<void>;
  /** The message is there: its words and its files as another session reads them, for the turn's end and the hooks that hear it. */
  sent(text: string, files: readonly string[]): void;
}

const fields = (input: unknown): Record<string, unknown> => (typeof input === "object" && input !== null && !Array.isArray(input) ? (input as Record<string, unknown>) : {});
const said = (v: unknown): string | undefined => (typeof v === "string" && v.trim() !== "" ? v.trim() : undefined);
/** Beside the thread the person writes in: a message of the conversation itself. */
const BESIDE = "chat";
/** A field by its name, or by the one it had before 2026-12-27: conversations, copies and runs that go on hold calls written that way, and models write after them.
 *  `ends_turn`, from then, is passed over: a turn ends when the bot has nothing more to do. */
const BEFORE: Readonly<Record<string, string>> = { body: "text", replyTo: "reply_to", attachmentIds: "files", takeBack: "take_back" };
const field = (i: Record<string, unknown>, name: string): unknown => i[name] ?? i[BEFORE[name]!];
/** What is to be attached: only library ids, including those in older calls. */
function attachments(i: Record<string, unknown>): Given[] | undefined {
  const listed = [i["attachmentIds"], i["files"]].flatMap((l) => (l === undefined || l === null ? [] : Array.isArray(l) ? l as unknown[] : [l]));
  if (!listed.every((f) => typeof f === "string")) return undefined;
  const words = Array.isArray(i["attachmentTitles"]) ? i["attachmentTitles"].map(fields) : [];
  return (listed as string[]).map((f, n) => {
    const title = said(words[n]?.["title"]), caption = said(words[n]?.["caption"]);
    // Reports write "name (file_…)". Only a name may precede the id, never a path.
    const raw = f.trim();
    const given = /^[^/\\\r\n]+ \((file_[0-9a-f]{32})\)$/.exec(raw)?.[1] ?? raw;
    return { given, ...(title === undefined ? {} : { title }), ...(caption === undefined ? {} : { caption }) };
  }).filter((f) => f.given !== "");
}
/** The message a `replyTo` names, by its id, and after a space the words of it that are answered, where it has any; undefined for one beside the thread, and for
 *  what names none. */
export function replyIdOf(given: string): string | undefined {
  const [, id, words] = /^\[?(?:message\s+)?(m\d{1,15}-[0-9a-z]{5})\]?(?:[\s:,]+(.*))?$/is.exec(given.trim()) ?? [], said = words?.replace(/^["'\u201C]+|["'\u201D]+$/g, "").trim() ?? "";
  return id === undefined || !MessageId.safeParse(id).success ? undefined : said === "" ? id : `${id} ${said}`;
}
const idIn = (v: unknown): string | undefined => { const id = said(v)?.replace(/^\[?(?:message\s+)?/i, "").replace(/\]$/, ""); return id !== undefined && MessageId.safeParse(id).success ? id : undefined; };
const ID_HELP = "Ids look like m412-k3f9z: they stand beside each message of the person's, in what this tool answered, and in SearchConversation.";
const whole = (v: unknown, least: number, most: number, otherwise: number): number => (typeof v === "number" && Number.isFinite(v) ? Math.min(most, Math.max(least, Math.floor(v))) : otherwise);
const wrong = (text: string): CoreToolResult => ({ text, isError: true });

/** A day ("2026-12-20") or a time as ms, by the person's clock; `end`: a day's last moment. */
export function momentOf(v: string, end: boolean, zone?: string): number | undefined {
  const date = /^(\d{4})-(\d{1,2})-(\d{1,2})(?=$|[Tt ])/u.exec(v.trim());
  if (date !== null) {
    // Both Date constructors can silently carry an invalid day over to the next month.
    const month = Number(date[2]), dayOfMonth = Number(date[3]);
    if (month < 1 || month > 12 || dayOfMonth < 1 || dayOfMonth > new Date(Date.UTC(Number(date[1]), month, 0)).getUTCDate()) return undefined;
  }
  const wall = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d\d):(\d\d)(?::(\d\d))?)?$/.exec(v.trim());
  if (zone && wall) {
    const through = end && !wall[4];
    const day = Date.UTC(Number(wall[1]), Number(wall[2]) - 1, Number(wall[3]) + Number(through), Number(wall[4] ?? 0), Number(wall[5] ?? 0), Number(wall[6] ?? 0));
    const at = instantOf(day, zone);
    return at === undefined ? undefined : at - Number(through);
  }
  const day = date?.[0] === v.trim() ? date : null;
  const at = day === null ? Date.parse(v) : new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]) + (end ? 1 : 0)).getTime() - (end ? 1 : 0);
  return Number.isFinite(at) ? at : undefined;
}

export function messageTools(d: MessageToolsDeps): CoreToolDef[] {
  const { messages, session } = d;
  const seen = (m: BotMessage): boolean => m.at <= (messages.seenUpTo(session) ?? -1);
  const seenWord = (m: BotMessage): string => (seen(m) ? "seen" : "not seen yet");
  const meanwhile = (): string[] => {
    const { messages: wrote, reactions } = messages.meanwhile(session);
    return [
      ...(wrote.length === 0 ? [] : ["The person wrote meanwhile (it reaches you as your next message too, so answer it once):", ...wrote.map((m) => messageLine(m, { timeZone: d.personZone?.(), most: 2_000 }))]),
      ...reactions.map((r) => `${reactionWords({ ...r, quoted: r.words ?? "" })}.`),
    ];
  };
  /** The files blocks a bot wrote in its text all the same: it knows them from before. */
  const parted = (text: string): { text: string; files: string[]; title?: string } => {
    const taken = takeFileForms(text), title = taken?.forms.find((f) => f.title !== undefined)?.title;
    return taken === undefined ? { text, files: [] } : { text: taken.text, files: taken.forms.flatMap((f) => f.files), ...(title === undefined ? {} : { title }) };
  };

  const send: CoreToolDef = {
    name: MESSAGE_TOOL,
    description: "Sends the person a message in your conversation: words, files, or both. It is the only way anything you write reaches them. Several messages in one turn are fine where you would send several in a chat. Answers with the message's id and time, whether your message before it was seen, and what the person wrote meanwhile.",
    inputSchema: {
      type: "object",
      properties: {
        replyTo: { type: "string", description: `The id of an earlier message you answer, and after it the words you mean where it says several things ("m412-k3f9z about Friday"). Ids stand beside each message of theirs, in this tool's answers and in SearchConversation. Only when it isn't plain what you answer. In a thread of replies what you send goes there by itself; "${BESIDE}" puts it beside it.` },
        body: { type: "string", description: "The message, as they read it. Each paragraph shows as a bubble of its own: one thought each, a blank line between them. A short message is one bubble. May be left out when you send files alone." },
        attachmentIds: { type: "array", items: { type: "string" }, maxItems: 4 * REPLY_FILE_SEND_TOOL_MAX, description: "Library ids (file_…) of the files or pictures to send with it." },
        attachmentTitles: { type: "array", items: { type: "object", properties: { title: { type: "string" }, caption: { type: "string" } }, additionalProperties: false }, description: "Most pictures need none. For what one doesn't say itself: in the order of attachmentIds, {} for one without." },
        page: { type: "string", description: "The id a tool's result gave for a page it drew. The page shows under your text; say in text what matters of it, for where it can't be shown." },
      },
      additionalProperties: false,
    },
    async run(input) {
      const i = fields(input), body = field(i, "body");
      const written = parted(typeof body === "string" ? body : "");
      const listed = attachments(i);
      if (listed === undefined || listed.some((f) => !isFileId(f.given)) || written.files.some((f) => !isFileId(f))) {
        return wrong((globalThis.navigator?.language ?? "en").startsWith("ja")
          ? "送信できませんでした。UploadFiles でファイルをアップロードし、返されたライブラリ ID（file_…）だけを attachmentIds に指定してください。"
          : "Not sent. Upload the file with UploadFiles and put only the returned library id (file_…) in attachmentIds.");
      }
      const files: Given[] = [];
      for (const f of [...listed, ...written.files.map((given): Given => ({ given }))]) if (!files.some((x) => x.given === f.given)) files.push(f);
      const title = said(i["files_title"])?.slice(0, 500) ?? written.title;
      const asked = said(field(i, "replyTo")), replyTo = d.answers(asked);
      const pageId = said(i["page"]);
      const from = pageId === undefined ? undefined : await d.page?.(pageId);
      if (pageId !== undefined && from === undefined) return wrong(`page is a tool call's id that drew the person a page there: ${pageId} isn't one of yours (it may be gone, or belong to another conversation).`);
      const page = from === undefined ? undefined : { callId: pageId!, from };
      const text = written.text.trim() === "" ? "" : await d.out(written.text).catch(() => written.text);
      if (text.trim() === "" && files.length === 0 && page === undefined) return wrong("Not sent: a message needs a body or attachments.");
      // Its words are what stands where the page can't show: an older MOSS, no network, a connector that is gone.
      if (text.trim() === "" && page !== undefined) return wrong("Not sent: a page needs a line of text with it, for where it can't be shown.");
      const before = messages.latest(session);
      await d.ready();
      const lines: string[] = [];
      let id: string | undefined, noSuch = asked !== undefined && asked.toLowerCase() !== BESIDE && replyTo === undefined;
      if (text.trim() !== "") {
        const r = await messages.say(session, { text, ...(replyTo === undefined ? {} : { replyTo }), ...(page === undefined ? {} : { page }) });
        if ("why" in r) return wrong(`Not sent: ${r.why}.`);
        id = r.message.id;
        noSuch ||= r.noSuch === true;
        lines.push(`Sent: message ${id}, ${timeOf(r.message.at, d.personZone?.())}.`);
      }
      if (files.length > 0) {
        const r = await d.files(files, { ...(title === undefined ? {} : { title }), ...(id === undefined ? {} : { of: id }), ...(id !== undefined || replyTo === undefined ? {} : { replyTo }) });
        if (id === undefined && r.shown.length > 0) {
          const m = messages.latest(session);
          id = m?.id;
          lines.push(m === undefined ? "Sent." : `Sent: message ${m.id}, ${timeOf(m.at, d.personZone?.())}.`);
        }
        const named = (g: string): string => { const name = r.names.get(g) ?? g, file = r.ids.get(g); return file === undefined ? g : `${name} (${file})`; };
        if (r.notShown.length > 0) lines.push(`Not shown to the person: ${r.notShown.join("; ")}`);
        if (id === undefined) return wrong(["Not sent.", ...lines, ...r.notKept].join("\n"));
        const uploaded = r.shown.filter((g) => r.ids.get(g) !== undefined && r.ids.get(g) !== g);
        if (uploaded.length > 0) lines.push(`In the library: ${uploaded.map(named).join(", ")}.`);
        lines.push(...r.notKept);
        d.sent(text, r.shown.map(named));
      } else d.sent(text, []);
      if (noSuch) lines.push(`It went as a message of its own: ${asked} is no message here. ${ID_HELP}`);
      if (before !== undefined) lines.push(`Your message before it (${before.id}): ${seenWord(before)}.`);
      lines.push(...meanwhile());
      return { text: lines.join("\n"), isError: false };
    },
  };

  const edit: CoreToolDef = {
    name: "EditMessage",
    description: "Corrects a message you sent the person, or takes it back. The new text takes the old one's place. For a small mistake; what is new goes in a new message, and a correction they should notice is said in one. Its pictures and files stay as they are.",
    inputSchema: {
      type: "object",
      properties: {
        message: { type: "string", description: "The message's id, as m412-k3f9z." },
        body: { type: "string", description: "The whole message as it should read now, with its paragraphs." },
        takeBack: { type: "boolean", description: "true to take the message back instead, with its files: it leaves the conversation." },
      },
      required: ["message"],
      additionalProperties: false,
    },
    async run(input) {
      const i = fields(input), id = idIn(i["message"]), back = field(i, "takeBack") === true, text = said(field(i, "body"));
      if (id === undefined) return wrong(`message is the id of the message to change. ${ID_HELP}`);
      if (back === (text !== undefined)) return wrong("Give either the new body, or takeBack: true.");
      const was = messages.message(session, id);
      const now = back ? null : await d.out(text!).catch(() => text!), had = new Set(replyImageTargets(was?.text ?? "").map((t) => t.written));
      if (now !== null && replyImageTargets(now).some((t) => !had.has(t.written))) return wrong("Not changed: a correction changes the words only. A new picture goes in a new message.");
      const m = await messages.change(session, id, now);
      return { text: [`${back ? "Taken back" : "Corrected"}: message ${m.id}.${was === undefined ? "" : seen(was) ? " They had seen it before." : " They hadn't seen it yet, as far as MOSS knows."}`, ...meanwhile()].join("\n"), isError: false };
    },
  };

  const react: CoreToolDef = {
    name: "ReactToMessage",
    description: "Reacts to a message of the person's with one emoji, or takes your reaction back. Enough of an answer where a person would only give a thumb or a heart.",
    inputSchema: {
      type: "object",
      properties: {
        message: { type: "string", description: "The message's id, as m412-k3f9z." },
        emoji: { type: "string", maxLength: MESSAGE_EMOJI_MAX, description: "One emoji. Another one takes the place of the one before. Left empty: your reaction is taken back." },
      },
      required: ["message", "emoji"],
      additionalProperties: false,
    },
    async run(input) {
      const i = fields(input), id = idIn(i["message"]), given = said(i["emoji"]);
      if (id === undefined) return wrong(`message is the id of the message to react to. ${ID_HELP}`);
      const emoji = given === undefined ? null : MessageEmoji.safeParse(given);
      if (emoji !== null && !emoji.success) return wrong("emoji is one emoji.");
      if (messages.message(session, id)?.by === "bot") return wrong("That is your own message; react to one of theirs.");
      await messages.react(session, id, emoji === null ? null : emoji.data);
      return { text: [emoji === null ? "Your reaction is taken back." : `Reacted ${emoji.data} to message ${id}.`, ...meanwhile()].join("\n"), isError: false };
    },
  };

  const search: CoreToolDef = {
    name: "SearchConversation",
    readOnly: true,
    description: "Finds messages in your whole conversation with the person, also from long ago and from before your context was shortened: by words, by day, and by who wrote them. The newest first. Look here before you say you don't remember something, or ask for it again.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words the message has, in any order; parts of words count. Left out: every message of those days." },
        from: { type: "string", description: "Not before this day (2026-12-20) or time." },
        to: { type: "string", description: "Not after this day or time." },
        by: { type: "string", enum: ["person", "me"], description: "Only the person's messages, or only yours." },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "At most this many. Default 15." },
        before: { type: "string", description: "Only messages before this one: the last id of an earlier search, to go on with it." },
      },
      additionalProperties: false,
    },
    async run(input) {
      const i = fields(input), query = said(i["query"]), from = said(i["from"]), to = said(i["to"]), before = said(i["before"]);
      const since = from === undefined ? undefined : momentOf(from, false, d.personZone?.()), until = to === undefined ? undefined : momentOf(to, true, d.personZone?.());
      if ((from !== undefined && since === undefined) || (to !== undefined && until === undefined)) return wrong("from and to are days as 2026-12-20, or times as 2026-12-20T14:00.");
      const by = i["by"] === "person" ? "person" as const : i["by"] === "me" ? "bot" as const : undefined;
      const at = before === undefined ? undefined : messages.message(session, idIn(before) ?? before)?.seq;
      if (before !== undefined && at === undefined) return wrong(`There is no message ${before} here. ${ID_HELP}`);
      if (query === undefined && from === undefined && to === undefined && by === undefined && before === undefined) return wrong("Give words, days or whose messages to look for.");
      const found = await searchMessages(messages.log(session), { limit: whole(i["limit"], 1, 50, 15), ...(query === undefined ? {} : { words: query }), ...(by === undefined ? {} : { by }), ...(since === undefined ? {} : { from: since }), ...(until === undefined ? {} : { to: until }), ...(at === undefined ? {} : { before: at }) });
      if (found.messages.length === 0) return { text: "No message like that in this conversation.", isError: false };
      return { text: [
        ...(found.loosely === true ? ["No message has all those words. These have most of them:"] : []),
        found.messages.map((m) => messageLine(m, { timeZone: d.personZone?.(), most: 500, seen: seen(m) })).join("\n\n"),
        found.more === undefined ? "ReadConversation shows what stands around one of them." : `There are more: search again with before: "${found.messages.at(-1)!.id}". ReadConversation shows what stands around one of them.`,
      ].join("\n\n"), isError: false };
    },
  };

  const read: CoreToolDef = {
    name: "ReadConversation",
    readOnly: true,
    description: `Shows up to ${READ_MESSAGE_MAX} characters of a message in your conversation with the person, with the messages before and after it. Without an id: the newest ones, and whether yours were seen.`,
    inputSchema: {
      type: "object",
      properties: {
        message: { type: "string", description: "The message's id, as m412-k3f9z." },
        before: { type: "integer", minimum: 0, maximum: 40, description: "How many messages before it. Default 5." },
        after: { type: "integer", minimum: 0, maximum: 40, description: "How many after it. Default 5." },
      },
      additionalProperties: false,
    },
    async run(input) {
      const i = fields(input), given = said(i["message"]), log = messages.log(session);
      const m = given === undefined ? undefined : messages.message(session, idIn(given) ?? given);
      if (given !== undefined && (m === undefined || m.takenBack === true)) return wrong(m === undefined ? `There is no message ${given} here. ${ID_HELP}` : `Message ${given} was taken back.`);
      const r = await messagesAround(log, m?.seq ?? log.length() - 1, { before: whole(i["before"], 0, 40, 5), after: m === undefined ? 0 : whole(i["after"], 0, 40, 5) });
      if (r.messages.length === 0) return { text: "Nothing was said yet.", isError: false };
      return { text: [
        ...(r.earlier ? ["[Earlier messages stand before these.]"] : []),
        ...r.messages.map((x) => messageLine(x, { timeZone: d.personZone?.(), most: x.id === m?.id ? READ_MESSAGE_MAX : 3_000, seen: seen(x) })),
        ...(r.later ? ["[Later messages stand after these.]"] : []),
      ].join("\n\n"), isError: false };
    },
  };
  return [send, uploadTool(d.upload), edit, react, search, read];
}
