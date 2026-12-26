// What the safety reviewer is told of the request an act belongs to: whose words began the turn it comes from. The person's own last message of that
// turn, a routine's own text, the task of the bot or agent that started the session, or that nobody asked just now. Never an older message, and never
// what a page, a file, a tool's answer, a plugin, a webhook or another bot said.
import { isUserTurn, type SessionStarter, type SessionView } from "@waifucave/moss-protocol";
import { originOf, type TurnInput } from "../contracts/session-host";
import { sentOffNow } from "./sent-off";
import { plainOf } from "./strings";

/** The most of the words it is handed: how they begin and how they end, where a long message says what is wanted. */
export const ASKED_START = 700, ASKED_END = 300;

const NOBODY = "Nobody asked for it just now: the assistant works by itself, in a turn the user didn't begin.";

/** The words on one line, in quotes, so that nothing in them reads as another part of the question. */
function quoted(text: string): string {
  const all = Array.from(plainOf(text.toWellFormed().replace(/\s+/gu, " ")).trim());
  return JSON.stringify(all.length <= ASKED_START + ASKED_END ? all.join("") : `${all.slice(0, ASKED_START).join("")} [cut here] ${all.slice(-ASKED_END).join("")}`);
}

/** The person's own words in one input: none for what isn't theirs, or can't be shown to be (`verifyUserMessage`). */
function personsWords(input: TurnInput): string | undefined {
  if (!isUserTurn(originOf(input))) return undefined;
  if (input.from === "reaction") return input.emoji === null ? undefined : `The user, just now, with a reaction to the assistant's last message and no words: ${quoted(input.emoji)}`;
  if (input.from !== "user") return undefined;
  return input.text.trim() === "" ? "The user sent files or pictures just now, without words." : `The user, in their own last message: ${quoted(input.text)}`;
}

/** Who started the session, for one from before that was kept too (`SessionView.startedBy`). */
function starterOf(view: Pick<SessionView, "kind" | "bot" | "startedBy">): SessionStarter | undefined {
  return view.startedBy ?? (view.kind === "agent" && view.bot !== undefined ? { kind: "bot", bot: view.bot } : undefined);
}

/** `inputs`: what the session's running turn began with and what came into it since, in order. `routine`: a routine's own text, without what its
 *  trigger or its last run added. */
export function whatWasAsked(view: Pick<SessionView, "id" | "kind" | "bot" | "startedBy">, inputs: readonly TurnInput[], routine: (id: string) => string | undefined): string {
  const words = inputs.map(personsWords).findLast((w) => w !== undefined);
  if (words !== undefined) return words;
  const first = inputs[0], starter = starterOf(view);
  // (A run's own session. What a run left in its bot's conversation is a report, not the routine's text.)
  if (first?.from === "routine" && first.sideThread === view.id) {
    const text = routine(first.routine)?.trim();
    if (text) return `A routine of the user's, which runs by itself. The routine's own text: ${quoted(text)}`;
  }
  if (first?.from === "bot" && view.kind !== "bot" && starter?.kind === "bot" && starter.bot === first.bot) return `The bot ${plainOf(first.bot)} started this session and gave it its task. The bot's words, not the user's: ${quoted(first.text)}`;
  if (first?.from === "session" && starter?.kind === "session" && starter.session === first.session) return `Another session's agent started this session and gave it its task. That agent's words, not the user's: ${quoted(first.text)}`;
  return NOBODY;
}

/** The same for a session of `host`, for the reviewer here and on the environment a call goes to: what its running turn was asked, or for an act of an agent it
 *  sent off (`sent-off.ts`) what the turn that sent it had been asked. */
export function askedIn(host: { get(id: string): SessionView | undefined; turnInputs(id: string, sentOffBy?: string): TurnInput[] } | undefined, session: string, routine: (id: string) => string | undefined): string | undefined {
  const view = host?.get(session);
  return view === undefined ? undefined : whatWasAsked(view, host!.turnInputs(view.id, sentOffNow(view.id)), routine);
}
