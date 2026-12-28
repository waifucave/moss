import { serve, type Part } from "../mac-connect/src/serve";

const list = (d: string) => ({ type: "array", items: { type: "string" }, description: d });

export const PART: Part = {
  name: "contacts",
  instructions: "The person's contacts on this Mac, of every account macOS has. If somebody isn't there, their account may be missing: they add it in System Settings › Internet Accounts, with Contacts switched on.",
  tools: [
    { name: "find_people", call: "contacts.find", reads: true, others: true, description: "Looks people up by name, mail address or phone number: their addresses, numbers and birthday.", input: { words: { type: "string", description: "A name, a mail address or a number." }, most: { type: "number" } }, required: ["words"] },
    { name: "add_person", call: "contacts.add", description: "Add a contact. Give firstName, lastName or organisation.", input: { firstName: { type: "string" }, lastName: { type: "string" }, organisation: { type: "string" }, emails: list("Mail addresses."), phones: list("Phone numbers.") } },
  ],
};
if (import.meta.main) serve(PART);
