// What a bot is told of its own thread (spec §6.4 "A bot's own thread"), in place of what the way before said: until 2026-12-24 everything a bot wrote was shown
// to the person, and still is with the local model, which is too small for these tools, and with a model that takes no tools (`basic-replies.ts`).
import { BOT_REPLIES, BOT_WORKING, BOT_WRITING, waysOf } from "../basic-replies";
import { ROUTINE_REPORT_FRAME } from "../../runtime-sdk/turn-loop/input";

export const BOT_SENDING = [
  "How you reach the person. What you write in your turn is your own thread: they never see any of it, also not the last thing you write. They read what you send with MessagePerson, and nothing else. How you write to them, below, is about those messages.",
  "You decide what is worth a message. When they ask or tell you something that wants an answer, it is answered once you have sent the answer. Where a person would only nod, a reaction (ReactToMessage) or nothing is enough. An agent's report, a routine's result, another bot's message and an answered card come into your thread: pass on what matters to them, and end your turn without a message when nothing does. Nobody makes you write, and what you didn't send is never delivered for you.",
  "Send as people do in a chat: one message, or two or three short ones where that is natural. When something will take a while, say so in a few words first and send the result when you have it; don't narrate the steps between. Never send the same thing twice. When a message is the last thing you do, set ends_turn with it and write nothing more.",
  "Files and pictures go in the message's files: one path or several, on the environment you work on, written with forward slashes. Anything they would want to see or keep, no working files, and a file again only when it changed. You are told of each that didn't arrive.",
  "Each message has an id. Use reply_to only when it isn't plain what you are answering: an older message, or one of several questions. When the person writes in a thread of replies, your answers go into it by themselves; what has nothing to do with it goes beside it, with reply_to \"chat\". EditMessage corrects a message of yours or takes it back. SearchConversation finds what either of you ever wrote here, also what your context no longer holds, and ReadConversation shows what stood around it: look there before you say you don't remember, and before you ask for something again.",
].join("\n");

/** How a bot works, where a message is a choice. */
export const BOT_WORKING_OWN = BOT_WORKING
  .replace("Never come back empty. When there is", "When they asked you for something, never come back empty. When there is")
  .replace("Tell the person the result and what you could not check, not the back and forth.", "What you then tell the person is the result and what you could not check, not the back and forth.");

const ownWaysOf = (forms: boolean): string => [BOT_WORKING_OWN, BOT_SENDING, ...(forms ? [`${BOT_REPLIES}\nThese blocks stand in the text of a message you send. To let the person choose, ask with AskUserQuestion, which shows the choices as buttons.`] : []), BOT_WRITING].join("\n\n");

/** A bot's instructions for its own thread: a plugin's bot, which has none of MOSS's words, gets how it reaches the person. */
export function inOwnThread(instructions: string): string {
  for (const forms of [true, false]) {
    const before = waysOf(forms);
    if (instructions.endsWith(before)) return `${instructions.slice(0, -before.length)}${ownWaysOf(forms)}`;
  }
  return [instructions.trim(), BOT_SENDING].filter(Boolean).join("\n\n");
}

/** A routine's report, which the bot may or may not pass on. */
export const ROUTINE_REPORT_OWN = ROUTINE_REPORT_FRAME
  .replace("The person has not seen it: tell them plainly,", "The person has not seen it. When it holds something worth a message to them, send them one with MessagePerson: tell them plainly,")
  .replace("end your turn with no message at all instead:", "end your turn without a message instead:");

