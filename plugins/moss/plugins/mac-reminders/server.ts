import { serve, type Part } from "../mac-connect/src/serve";

const due = { type: "string", description: "When it is due: 2026-12-24T18:00 in this Mac's time zone, with an alert then, or 2026-12-24 for a day." };
const id = { type: "string", description: "The reminder's id from find_reminders." };
const reminder = { title: { type: "string" }, due, list: { type: "string", description: "The list's name or id. Defaults to the person's list on creation." }, notes: { type: "string" } };

export const PART: Part = {
  name: "reminders",
  instructions: "The person's reminders on this Mac, of every account macOS has. If an account they mean isn't there, they add it in System Settings › Internet Accounts, with Reminders switched on.",
  tools: [
    { name: "lists", call: "reminders.lists", reads: true, description: "The person's lists of reminders.", input: {} },
    { name: "find_reminders", call: "reminders.find", reads: true, others: true, description: "The open reminders, the ones due first at the top.",
      input: { list: { type: "string" }, words: { type: "string" }, done: { type: "boolean", description: "True: the finished ones instead." }, all: { type: "boolean", description: "Open and finished. Omit done when using all." }, most: { type: "number" } } },
    { name: "add_reminder", call: "reminders.add", description: "Adds a reminder.", input: reminder, required: ["title"] },
    { name: "change_reminder", call: "reminders.change", description: "Changes a reminder or marks it done; what is left out stays.", input: { id, ...reminder, done: { type: "boolean" } }, required: ["id"] },
    { name: "delete_reminder", call: "reminders.delete", description: "Deletes a reminder. Ask the person first unless they asked for exactly this.", input: { id }, required: ["id"] },
  ],
};
if (import.meta.main) serve(PART);
