// How a background agent's end is told: the protocol's `agent_finished.stopReason` (end_turn, refusal, cancelled,
// stopped, stalled, sign-in, crashed, error), kept apart so each reads as what happened. A value this build does not
// know reads "Ended", never "Finished". Pure.
import { type AgentEnd, END_LABEL, END_PHRASE } from "@waifucave/moss-plugin-sdk/session-words";
import type { TaskNotificationItem } from "./types";

// The kinds and words are the SDK's (`session-words`), written once; what imports them from here still can.
export { type AgentEnd, END_LABEL, END_PHRASE };

/** The end a stop reason names. */
export function endOfReason(reason: string | undefined): AgentEnd {
  switch (reason) {
    case "end_turn": return "finished";
    case "stopped":
    case "cancelled":
    case "aborted": return "stopped";
    case "refusal": return "declined";
    case "stalled": return "stalled";
    case "sign-in": return "sign-in";
    case "crashed": return "crashed";
    case "error": return "failed";
    default: return "ended";
  }
}

/** The item's coarse status (its colour and the styles keyed on it): sign-in, crashed, error and a refusal read as
 *  failed; a stop as stopped; an unknown end as stopped, never as completed. */
export function coarseStatus(end: AgentEnd): TaskNotificationItem["status"] {
  switch (end) {
    case "finished": return "completed";
    case "stalled": return "stalled";
    case "stopped":
    case "ended": return "stopped";
    default: return "failed";
  }
}

/** A task notification that carries its precise end beside the coarse status. */
export type EndedItem = TaskNotificationItem & { end?: AgentEnd };

/** The end of a notification: its own, or the one its coarse status says (older items have no `end`). */
export function endOfItem(item: TaskNotificationItem): AgentEnd {
  const own = (item as EndedItem).end;
  if (own !== undefined && own in END_LABEL) return own;
  return item.status === "completed" ? "finished" : item.status === "failed" ? "failed" : item.status === "stalled" ? "stalled" : "stopped";
}
