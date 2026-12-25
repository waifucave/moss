import { serve, type Part } from "../mac-connect/src/serve";

export const PART: Part = {
  name: "messages",
  instructions: "Sends through Messages on this Mac, as the person. It only sends: reading the messages is a part of its own, Message history, which the person connects apart.",
  tools: [
    { name: "send_message", call: "messages.send", description: "Sends an iMessage or a text in the person's name. It can't be taken back: unless they asked you to send this to this person, show them the words and ask first. Messages doesn't say whether it arrived.",
      input: { to: { type: "string", description: "The phone number with its country's code (+49…) or the address the person has in iMessage. Look it up in the contacts or ask; never guess." }, chat: { type: "string", description: "Instead of `to`: a chat's id from the message history, a group's too." },
        text: { type: "string" }, sms: { type: "boolean", description: "A text message through the person's phone, for somebody without iMessage." } }, required: ["text"] },
  ],
};
if (import.meta.main) serve(PART);
