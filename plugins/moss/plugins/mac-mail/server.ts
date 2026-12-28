import { serve, type Part } from "../mac-connect/src/serve";

const id = { type: "string", description: "The mail's id from find_mail." };
const list = (d: string) => ({ type: "array", items: { type: "string" }, description: d });
const mail = {
  to: list("The addresses it goes to. Not needed with answerTo."), cc: list("Copies."), bcc: list("Blind copies."), subject: { type: "string" }, text: { type: "string", description: "The mail's words, as plain text." },
  from: { type: "string", description: "One of the person's own addresses (`accounts`). Left out: their usual one." },
  answerTo: { type: "string", description: "The id of the mail this answers; the subject and the address come from it." }, everyone: { type: "boolean", description: "With answerTo: to everyone on it." },
};

export const PART: Part = {
  name: "mail",
  instructions: "The person's mail, through Apple's Mail on this Mac: every account they have in it, Gmail and Outlook too. `accounts` names them. If the account they mean isn't there, or there is none, tell them in one sentence to add it on this Mac in System Settings › Internet Accounts, with Mail switched on. No routine can wait for a mail in this app, since each look would open it: for Gmail the Google connector can.",
  tools: [
    { name: "accounts", call: "mail.accounts", reads: true, description: "The mail accounts, their addresses and mailboxes.", input: {} },
    { name: "find_mail", call: "mail.find", reads: true, others: true, description: "Finds mails, the inbox of every account from the last two weeks when nothing else is said. `words` are looked for in the subject and the sender.",
      input: { words: { type: "string" }, days: { type: "number", description: "How many days back. Many days in a large mailbox take long." }, unread: { type: "boolean" }, account: { type: "string" }, mailbox: { type: "string", description: "inbox, sent, drafts, or with `account` one of its mailboxes by name." }, most: { type: "number" } } },
    { name: "read_mail", call: "mail.read", reads: true, others: true, description: "One mail's text, who it went to and its attachments' names.", input: { id }, required: ["id"] },
    { name: "draft_mail", call: "mail.draft", description: "Writes a mail and leaves it in the drafts, for the person to look at and send. The way to go when they didn't ask you to send it.", input: mail, required: ["text"] },
    { name: "send_mail", call: "mail.send", description: "Sends a mail in the person's name. It can't be taken back: unless they asked you to send this to this address, show them the words and ask first.", input: mail, required: ["text"] },
    { name: "mark_mail", call: "mail.mark", description: "Marks a mail read or unread, flagged or not.", input: { id, read: { type: "boolean" }, flagged: { type: "boolean" } }, required: ["id"] },
    { name: "delete_mail", call: "mail.delete", description: "Moves a mail to the trash. Ask the person first unless they asked for exactly this.", input: { id }, required: ["id"] },
  ],
};
if (import.meta.main) serve(PART);
