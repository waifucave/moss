// MOSS protocol: the messages between the person and a bot (spec §6.4 "A bot's own thread"). What a bot writes in its turn is its own; a message is
// what it sends with a tool, and what the person writes. Each has an id, can be a reply to another one, can be reacted to, and a bot's own can be
// corrected or taken back.
//
// A sent message is the event it always was (`assistant_message`, and `reply_files` for its files), so a client that knows none of this shows it as
// before. What is new are optional fields on those events (`MessageStamp`) and two events of their own.
import { z } from "zod";
import { NOT_A_SETTING } from "./chat-reach";
import { SessionId, Timestamp } from "./common";
import { defineMethod } from "./rpc";
import { utf16 } from "./strings";

/** A message's id: its place in the conversation when it was first written, and a mark of when. The same on every environment and phone, also after the
 *  bots moved, and there for every message ever written. */
export const MessageId = z.string().regex(/^m\d{1,15}-[0-9a-z]{5}$/);
export type MessageId = z.infer<typeof MessageId>;

/** One emoji, as the person's keyboard gives it (some are several signs joined). */
export const MESSAGE_EMOJI_MAX = 32;
const EMOJI = /^(?:\p{RGI_Emoji}|\p{Extended_Pictographic}\uFE0F?)$/v;
export const MessageEmoji = z.string().min(1).max(MESSAGE_EMOJI_MAX).refine((e) => EMOJI.test(e), "one emoji");

/** One piece of a message as it is drawn, which the person can hold and react to by itself: the nth piece its words are cut into, from "0" (the window's
 *  `replyPieces`, the iPhone's `Markdown.pieces`, Android's `replyPieces`, which cut alike: plugins/moss/plugins/conversation/bubble-cases.json; every piece
 *  counts, a block of links, sessions, a map and photos too, though photos can't be held), or a file sent with it by its `n`, "f1". */
export const MessagePiece = z.string().regex(/^(?:0|[1-9]\d{0,2}|f[1-9]\d?)$/);
export type MessagePiece = z.infer<typeof MessagePiece>;

/** Who reacted with what. The bot: one for the message. The person: one for each piece of it (`pieces`), and `person` is the one on the first bubble again,
 *  for a client that knows no pieces; another one takes its place. A message's words carry those on its words, its files (`reply_files`) those on the files. */
export const MessageReactions = z.object({ person: MessageEmoji.optional(), bot: MessageEmoji.optional(), pieces: z.record(MessagePiece, MessageEmoji).optional() });
export type MessageReactions = z.infer<typeof MessageReactions>;

/** The bubble of a message that was held to answer it: which piece of it, and what that said then, in the words its line shows first (a table, a map or a
 *  choice says what it is before what is in it). Left out where the message is one bubble. */
export const MessageReplyOn = z.object({ piece: MessagePiece, words: utf16(300).optional() });
export type MessageReplyOn = z.infer<typeof MessageReplyOn>;

/** The message this one answers, and the first message of that thread of replies: a reply to a reply stays in it, so all with the same `thread` (and
 *  the message it names) are one thread. */
export const MessageReply = z.object({
  message: MessageId, thread: MessageId,
  /** Whose message it answers and how that one begins (its files' names when it has no words), as it stands now, so a client that hasn't loaded it can say
   *  which one it is. `takenBack`: nothing of it is left. */
  said: z.object({ by: z.enum(["person", "bot"]), text: utf16(300), files: z.array(utf16(260)).max(20).optional(), takenBack: z.literal(true).optional() }).optional(),
  /** Which bubble of it is answered; none: the message as a whole. Not there any more once that one was taken back, or corrected so that the bubble's words are gone. */
  on: MessageReplyOn.optional(),
});
export type MessageReply = z.infer<typeof MessageReply>;

/** What `user_message`, `assistant_message` and `reply_files` gain in a bot's conversation. A page of the conversation carries them as they stand now. */
export const MessageStamp = z.object({
  message: MessageId.optional(),
  replyTo: MessageReply.optional(),
  reactions: MessageReactions.optional(),
  /** When the bot corrected it last; the text is the corrected one. */
  edited: Timestamp.optional(),
  /** On `reply_files`: the message these files belong to, sent with them. `message` is that one's too. */
  of: MessageId.optional(),
  /** The bot was cut off while it wrote it: this is what the person had seen. */
  cutOff: z.literal(true).optional(),
});
export type MessageStamp = z.infer<typeof MessageStamp>;

const SEQ = z.number().int().nonnegative();
/** The shapes of the two events (sessions.ts gives them the envelope). `of`: the seq its message is shown under. */
export const MESSAGE_REACTION_SHAPE = { message: MessageId, of: SEQ, by: z.enum(["person", "bot"]), /** Which piece of it (the person's own); left out: the first bubble, or the message. */ piece: MessagePiece.optional(), /** `null`: taken back. */ emoji: MessageEmoji.nullable() };
export const MESSAGE_CHANGED_SHAPE = { message: MessageId, of: SEQ, /** The words of one, or the line over the files of one that is only files (`caption`). */ text: utf16(1_000_000, 1) };
/** What a page has in the place of a message a bot took back: that there was one, and nothing of it. */
export const MESSAGE_GONE_SHAPE = { message: MessageId, by: z.enum(["person", "bot"]) };

/** The most messages `session.thread` answers with: the first one of the thread and the newest. */
export const THREAD_MESSAGES_MAX = 200;

export const MESSAGES_METHODS = {
  sessionReact: defineMethod({
    name: "session.react", owner: "D", roles: ["app", "cli", "remote", "web"], userOnly: true, chat: NOT_A_SETTING.talk,
    params: z.object({
      id: SessionId, message: MessageId, /** `null` takes the reaction back. */ emoji: MessageEmoji.nullable(),
      /** Which piece of it; left out: the first bubble. */ piece: MessagePiece.optional(), /** What that piece says, as it is drawn, so the bot is told what they mean. */ words: utf16(300).optional(),
    }),
    result: z.object({ seq: SEQ }),
    doc: "The person reacts to a message of a bot's conversation, or to one piece of it, or takes the reaction back. A reaction to the bot's latest message reaches the bot by itself after a few seconds, unless it was changed or taken back by then; one to an older message goes with the person's next message. It is the person's word in the chat like a short message, never an answer to a card.",
  }),
  sessionThread: defineMethod({
    name: "session.thread", owner: "D", roles: ["app", "cli", "remote", "web", "layer"], capability: "conversation.read", chat: "reads",
    params: z.object({ id: SessionId, /** Any message of it. */ message: MessageId }),
    result: z.object({ thread: MessageId, events: z.array(z.record(z.string(), z.unknown())), /** Replies between the first message and the newest ones were left out. */ more: z.boolean() }),
    doc: "A thread of replies in a bot's conversation, found from any message in it: the first message and every reply, oldest first, as the events a page of the conversation has them.",
  }),
} as const;
