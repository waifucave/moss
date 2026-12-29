// The words for how an agent session ended, written once: the session column, the live tab, the sidebar, the canvas and
// the conversation all read them from here, each time they draw, so the words follow the window's language. No React.
import { kitText } from "./ui/kit-text";
import { windowLanguage } from "./ui/strings";
import type { SessionView } from "./views";

/** The role is an instruction for every backend. Only MOSS can trim the native coding tools. */
export function projectLeadHint(backend: string): string {
  return backend === "moss-code" ? kitText("moss.kit.session.leadOwn") : kitText("moss.kit.session.leadOther");
}

/** What a private chat says of itself (`SessionView.private`), where one begins and at its top; the second behind a question mark. */
export const privateLine = (): string => kitText("moss.kit.session.private");
export const privateHelp = (): string => kitText("moss.kit.session.privateHelp");

/** How an agent ended: the protocol's `agent_finished.stopReason` kept apart so each reads as what happened. */
export type AgentEnd = "finished" | "stopped" | "declined" | "stalled" | "sign-in" | "crashed" | "failed" | "ended";

/** One word or phrase per end: the agent list, the sidebar and the canvas say the same. */
export const END_LABEL: Readonly<Record<AgentEnd, string>> = {
  get finished() { return kitText("moss.kit.session.end.finished"); },
  get stopped() { return kitText("moss.kit.session.end.stopped"); },
  get declined() { return kitText("moss.kit.session.end.declined"); },
  get stalled() { return kitText("moss.kit.session.end.stalled"); },
  get "sign-in"() { return kitText("moss.kit.session.end.signIn"); },
  get crashed() { return kitText("moss.kit.session.end.crashed"); },
  get failed() { return kitText("moss.kit.session.end.failed"); },
  get ended() { return kitText("moss.kit.session.end.ended"); },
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
  const lang = windowLanguage();
  const date = new Date(`${day}T00:00:00Z`).toLocaleDateString(/^en(?:-|$)/i.test(lang) ? undefined : lang, { day: "numeric", month: "short", timeZone: "UTC" });
  return kitText("moss.kit.session.modelEnds", { day: date });
}
