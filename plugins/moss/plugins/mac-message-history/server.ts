import { serve, type Part } from "../mac-connect/src/serve";

const at = (d: string) => ({ type: "string", description: `${d} As 2026-12-24T18:00 or 2026-12-24.` });

export const PART: Part = {
  name: "message-history",
  instructions: "The messages kept by Messages on this Mac: iMessages, and the texts of the person's phone if it passes them on. It only reads.",
  tools: [
    { name: "chats", call: "history.chats", reads: true, others: true, description: "The latest chats: who is in each and how many messages are unread.", input: { words: { type: "string", description: "Only chats with this name, number or address." }, most: { type: "number" } } },
    { name: "read_messages", call: "history.messages", reads: true, others: true, description: "Messages, the newest of them, oldest first. People are named by number or address: look them up in the contacts.",
      input: { with: { type: "string", description: "A phone number or address." }, chat: { type: "string", description: "Use the chat field from chats." }, words: { type: "string", description: "Search the newest 20,000 matching messages." }, since: at("From when."), until: at("Through this time. A date alone means midnight at its start."), unread: { type: "boolean" }, most: { type: "number" } } },
  ],
};
if (import.meta.main) serve(PART);
