// Whether a session's running turn is one the bot began by itself (`own-work.ts`): its first words, a run of a routine it made by itself, and what those set going
// (a command or an agent they started that ends later). Such a turn is judged as at "ask if risky" at most, whatever the environment's level, and nothing in it
// shows a card: what would need the person's yes is refused, and the bot asks for it in its message (the owner, 2026-12-24: anything that can be undone; money,
// sending in their name, deleting and accounts are asked first). The person's own word in the turn makes it theirs, at the level they set.
// Who began it goes with each message a session sends (`unasked` on the input, set by the engine as the message leaves: `DurableSessionHost.deliver`), so
// however many messages an unasked run goes through, the last is as unasked as the first, on every environment.
import { isUserTurn, type SessionView } from "@waifucave/moss-protocol";
import { originOf, type SessionRecord, type TurnInput } from "../contracts/session-host";
import { isOwnWork } from "./own-work";

/** What comes by itself after something was set going: whose turn that is, the one before says. */
const FOLLOWS: ReadonlySet<string> = new Set(["task", "task-notification", "agent", "note", "notice"]);
const LAST = 2_000;

export interface UnaskedHost {
  get(id: string): SessionView | undefined;
  length(id: string): number;
  history(id: string, o?: { afterSeq?: number }): SessionRecord[];
  turnInputs(id: string, sentOffBy?: string): TurnInput[];
}

function alone(input: TurnInput): boolean {
  if (input.from === "routine") return input.own !== undefined || input.unasked === true || isOwnWork(input.routine);
  return (input.from === "bot" || input.from === "session" || input.from === "agent" || input.from === "task-notification") && input.unasked === true;
}

/** Whether what the session did last, before what only follows, goes back to the bot alone. */
function begunAlone(host: UnaskedHost, id: string): boolean {
  for (const r of host.history(id, { afterSeq: Math.max(-1, host.length(id) - LAST) }).reverse()) {
    if (r.type !== "input") continue;
    if (alone(r.input)) return true;
    if (!FOLLOWS.has(r.input.from)) return false;
  }
  return false;
}

/** Whether the bot's turn is one nobody asked for, and so judged as such. */
export function unaskedTurn(host: UnaskedHost, id: string, sentOffBy?: string): boolean {
  return host.get(id)?.bot !== undefined && goesBackToABot(host, id, sentOffBy);
}

/** Whether the session's turn goes back to a bot alone: what its messages carry on. Any session's, also one that is no bot's and only passes the word on. */
export function goesBackToABot(host: UnaskedHost, id: string, sentOffBy?: string): boolean {
  if (host.get(id) === undefined) return false;
  const inputs = host.turnInputs(id, sentOffBy);
  if (inputs.some((i) => isUserTurn(originOf(i)))) return false;
  if (inputs.some(alone)) return true;
  return inputs.some((i) => !FOLLOWS.has(i.from)) ? false : begunAlone(host, id);
}
