// What the engine says to a bot beside what reaches it (spec §6.4 "A bot's own thread"): which message this is and when it came, which one it answers, what the
// person reacted to, and that anything else came into the bot's own thread. In the model's input only, never recorded, never shown.
import { toolPreview } from "../../tool-preview";
import type { TurnInput, UserInput } from "../../contracts/session-host";
import type { BotMessage } from "./ledger";

/** The live zone comes from the same reader as the bot's schedules. */
export function timeOf(at: number, timeZone?: string): string {
  try {
    // Put together here: how the parts are joined ("2026, 08:30" or "2026 at 08:30") goes by the version of the system's date words.
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at).map((x) => [x.type, x.value]));
    return `${p.weekday}, ${p.day} ${p.month} ${p.year}, ${p.hour}:${p.minute}`;
  } catch { return new Date(0).toISOString(); }
}

const oneLine = (text: string, most: number): string => { const line = text.replace(/\s+/g, " ").trim(); return JSON.stringify(toolPreview(line, most)); };
const wordsIn = (m: { text: string; files?: readonly string[] }, most: number): string => (m.text.trim() !== "" ? oneLine(m.text, most) : m.files !== undefined && m.files.length > 0 ? `the files ${m.files.join(", ")}` : "a message with no words");

/** Said with each message of the person's, where the model reads it last: only what is sent reaches them. */
export const ONLY_SENT = "They read only what you send with MessagePerson; the rest of your turn stays with you.";

/** The person's message: its id and time, and the one it answers in its own words. */
export function personLine(input: Omit<UserInput, "id"> & { id?: string | undefined }, timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone): string {
  const r = input.replyTo, part = r?.on?.words;
  return [
    ...(input.id === undefined ? [] : [`[Message ${input.id}, ${timeOf(input.sentAt, timeZone)}, ${timeZone}.]`]),
    ...(r === undefined ? [] : [`[It answers ${part === undefined ? "" : "this part of "}${r.by === "bot" ? "your" : "their own"} message ${r.message}, ${timeOf(r.at, timeZone)}: ${part === undefined ? wordsIn(r, 1_000) : oneLine(part, 300)} ${input.id === undefined ? "" : " They wrote it in a thread of replies: what you send now goes there by itself."}]`]),
    ...(input.reactions ?? []).map((x) => `[${reactionWords(x)}]`),
  ].join("\n");
}

export function reactionWords(x: { message: string; emoji: string | null; quoted: string }): string {
  return x.emoji === null ? `They took back their reaction to your message ${x.message}: ${oneLine(x.quoted, 200)}` : `They reacted ${x.emoji} to message ${x.message}: ${oneLine(x.quoted, 200)}`;
}

/** The bot was stopped while it wrote a message: what the person saw of it stands in the conversation. */
export const cutOffLine = (m: BotMessage): string => `[You were stopped while you wrote message ${m.id}. This much of it reached them: ${oneLine(m.text, 1_000)}]`;

/** A reaction to the bot's latest message, as it reaches the bot by itself. */
export function reactionInput(input: Extract<TurnInput, { from: "reaction" }>): string {
  return `[${reactionWords(input)}]\n[That is all they did: it is their word in the chat, like a very short message. Do what follows from it, write to them, react back, or do nothing. ${ONLY_SENT}]`;
}

/** Beside what isn't the person's: a report, a routine's result, another bot's message, a note. */
export const INTO_YOUR_THREAD = "[This came into your own thread, and the person didn't write it. They hear from you only if you message them with MessagePerson: do so when it is worth a message to them, and otherwise not.]";

/** Said once in a conversation from before: until then what the bot wrote was what the person read. */
export const NEW_WAY = "[Something changed in how you talk with the person. Until now everything you wrote in your turn was shown to them. From now on what you write stays in your own thread, and they read only what you send with MessagePerson. Your earlier messages above did reach them.]";

/** The most of the selected message ReadConversation returns. */
export const READ_MESSAGE_MAX = 20_000;

/** One message as a search or a look around shows it. */
export function messageLine(m: BotMessage, o: { most: number; timeZone?: string | undefined; seen?: boolean }): string {
  const more = [
    ...(m.replyTo === undefined ? [] : [`answers ${m.replyTo.on?.words === undefined ? "" : `${oneLine(m.replyTo.on.words, 80)} in `}${m.replyTo.message}`]), ...(m.edited === undefined ? [] : ["corrected"]),
    ...(m.reactions.person === undefined ? [] : [`they reacted ${m.reactions.person}`]), ...(m.reactions.bot === undefined ? [] : [`you reacted ${m.reactions.bot}`]),
    ...(m.by === "bot" && o.seen === false ? ["not seen yet"] : []),
  ];
  const moreText = o.most < READ_MESSAGE_MAX ? ` ReadConversation shows up to ${READ_MESSAGE_MAX} characters.` : "";
  const text = m.text.length <= o.most ? m.text
    : `${m.text.slice(0, o.most).replace(/[\uD800-\uDBFF]$/, "")} [Shortened to fit ${o.most} characters. Original length ${m.text.length}.${moreText}]`;
  return `${m.id} · ${timeOf(m.at, o.timeZone)} · ${m.by === "bot" ? "you" : "the person"}${more.length === 0 ? "" : ` · ${more.join(" · ")}`}\n${text}${m.files.length === 0 ? "" : `${text === "" ? "" : "\n"}[Files: ${(m.named ?? m.files).join(", ")}]`}`;
}
