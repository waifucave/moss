// The words for how an agent session ended, written once: the session column, the live tab, the sidebar, the canvas and
// the conversation all read them from here. Pure: no React, nothing imported but a type.
import type { SessionView } from "./views";

/** The role is an instruction for every backend. Only MOSS can trim the native coding tools. */
export function projectLeadHint(backend: string): string {
  return backend === "moss-code"
    ? "MOSS limits built-in tools to coordination and checks. Plugins stay available."
    : "This agent keeps its own tools and delegates by instruction.";
}

/** What a private chat says of itself (`SessionView.private`), where one begins and at its top; the second behind a question mark. */
export const PRIVATE_LINE = "Not saved. It's gone when you close it.";
export const PRIVATE_HELP = "The model's provider reads what you write, as in any chat. MOSS keeps only how much it used, for Usage: it's in no list or search, and your phones and other environments don't have it.";

/** How an agent ended: the protocol's `agent_finished.stopReason` kept apart so each reads as what happened. */
export type AgentEnd = "finished" | "stopped" | "declined" | "stalled" | "sign-in" | "crashed" | "failed" | "ended";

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

/** The end a failure names: sign-in, crashed and stalled as themselves, an error as failed; no failure, none. */
export function endOfFailure(failure: SessionView["failure"]): AgentEnd | undefined {
  switch (failure) {
    case "sign-in":
    case "crashed":
    case "stalled": return failure;
    case "error": return "failed";
    default: return undefined;
  }
}

/** A turn runs while the session is starting, prompting or cancelling; `ready` and `idle` run none. */
export function turnRunning(status: string): boolean {
  return status === "starting" || status === "prompting" || status === "cancelling";
}

/** The end a failure names when no turn runs. The engine keeps a session's `failure` while its next turn runs (it clears
 *  only when a turn ends well), so a failure names nothing while a turn runs. */
export function failureEndWhenIdle(s: { status: string; failure?: SessionView["failure"] | undefined }): AgentEnd | undefined {
  return turnRunning(s.status) ? undefined : endOfFailure(s.failure);
}

/** The end a session's state reads as, or undefined while a turn runs (or it is `ready`): a failure first, then the
 *  status; an idle session without a failure reads finished. */
export function endOfSession(s: Pick<SessionView, "status" | "failure">): AgentEnd | undefined {
  if (turnRunning(s.status)) return undefined;
  const named = endOfFailure(s.failure);
  if (named !== undefined) return named;
  switch (s.status) {
    case "failed": return "failed";
    case "stopped": return "stopped";
    case "idle": return "finished";
    default: return undefined;
  }
}

/** The day a model's provider ends it (`models.list`'s `endsOn`), as its row in a picker says it: "ends Feb 18". */
export function modelEnds(day: string): string {
  return `ends ${new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { day: "numeric", month: "short", timeZone: "UTC" })}`;
}
