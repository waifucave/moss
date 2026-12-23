// The two answers of a card about something the person began themselves (Settings' own changes): the verb of the button they pressed, and what
// leaves everything as it is. The ids are the ones every card has; only the words differ from "Approve" and "Deny", which are for a request
// somebody else makes.
import type { CardOption } from "@waifucave/moss-protocol";

export const verbs = (yes: string, no = "Cancel"): CardOption[] => [
  { id: "approve", kind: "approve", label: yes },
  { id: "deny", kind: "deny", label: no },
];
