import { serve, type Part } from "../mac-connect/src/serve";

const time = (d: string) => ({ type: "string", description: `${d} As 2026-12-24T18:00 in this Mac's time zone, or 2026-12-24 for a whole day.` });
const event = {
  title: { type: "string" }, start: time("When it begins."), end: time("End. New timed events default to one hour. Moving one keeps its duration."), allDay: { type: "boolean", description: "Only with start. Defaults to true for a date alone." },
  calendar: { type: "string", description: "The calendar's name or id. Defaults to the person's calendar on creation." }, where: { type: "string" }, notes: { type: "string" },
  remindMinutesBefore: { type: "number", description: "Replace alerts with one this many minutes before." },
};
const which = { id: { type: "string", description: "The event's id from find_events." }, starts: time("For repeats, copy the occurrence’s original start from find_events."),
  following: { type: "boolean", description: "For one that repeats: this one and every later one." } };

export const PART: Part = {
  name: "calendar",
  instructions: "The person's calendars on this Mac, of every account macOS has: iCloud, Google, Outlook, Exchange. `calendars` names the account of each. If the account they mean isn't there, tell them in one sentence to add it on this Mac in System Settings › Internet Accounts, with Calendars switched on.",
  tools: [
    { name: "calendars", call: "calendar.calendars", reads: true, description: "The person's calendars and the account each is of.", input: {} },
    { name: "find_events", call: "calendar.events", reads: true, others: true, description: "The appointments in a span of time: the next seven days when none is given.",
      input: { from: time("From when."), to: time("Until when."), words: { type: "string", description: "Only those with these words in the title, the place or the notes." }, calendar: { type: "string" }, most: { type: "number" } } },
    { name: "watch_calendar", call: "calendar.watch", reads: true, description: "Waits up to 40 seconds until something in the calendars is different, without saying what. MOSS uses it for routines that run before an appointment (the trigger `calendar`): make one of those instead of waiting yourself.",
      input: { since: { type: "string", description: "The `at` of the answer before." } } },
    { name: "add_event", call: "calendar.add", description: "Adds an appointment.", input: event, required: ["title", "start"] },
    { name: "change_event", call: "calendar.change", description: "Changes an appointment; what is left out stays. Ask the person first unless they asked for this change.", input: { ...which, ...event }, required: ["id"] },
    { name: "delete_event", call: "calendar.delete", description: "Deletes an appointment. Ask the person first unless they asked for exactly this.", input: which, required: ["id"] },
  ],
};
if (import.meta.main) serve(PART);
