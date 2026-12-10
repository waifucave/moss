// How a background agent's end is told: the protocol's `agent_finished.stopReason` (end_turn, refusal, cancelled,
// stopped, stalled, sign-in, crashed, error), kept apart so each reads as what happened. A value this build does not
// know reads "Ended", never "Finished". Pure.
import type { TaskNotificationItem } from "./types";

export type AgentEnd = "finished" | "stopped" | "declined" | "stalled" | "sign-in" | "crashed" | "failed" | "ended";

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

/** One word or phrase per end: the agent list, the sidebar and the canvas say the same. */
export const END_LABEL: Record<AgentEnd, string> = {
  finished: "Finished",
  stopped: "Stopped",
  declined: "Declined (the model refused)",
  stalled: "Stalled",
  "sign-in": "Needs sign-in",
  crashed: "Crashed",
  failed: "Failed",
  ended: "Ended",
};

/** The report's title after the agent's name: `Codex finished`, `Codex needs sign-in`. */
export const END_PHRASE: Record<AgentEnd, string> = {
  finished: "finished",
  stopped: "was stopped",
  declined: "declined (the model refused)",
  stalled: "stopped making progress",
  "sign-in": "needs sign-in",
  crashed: "crashed",
  failed: "failed",
  ended: "ended",
};

/** A task notification that carries its precise end beside the coarse status. */
export type EndedItem = TaskNotificationItem & { end?: AgentEnd };

/** The end of a notification: its own, or the one its coarse status says (older items have no `end`). */
export function endOfItem(item: TaskNotificationItem): AgentEnd {
  const own = (item as EndedItem).end;
  if (own !== undefined && own in END_LABEL) return own;
  return item.status === "completed" ? "finished" : item.status === "failed" ? "failed" : item.status === "stalled" ? "stalled" : "stopped";
}
