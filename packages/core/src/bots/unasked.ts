// Whether a session's running turn is one the bot began by itself (`own-work.ts`): its first words, a run of a routine it made by itself, and what those set going
// (a command or an agent they started that ends later). Such a turn is judged as at "ask if risky" at most, whatever the environment's level, and nothing in it
// shows a card: what would need the person's yes is refused, and the bot asks for it in its message (the owner, 2026-12-24: anything that can be undone; money,
// sending in their name, deleting and accounts are asked first). The person's own word in the turn makes it theirs, at the level they set.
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

const viewOf = (host: UnaskedHost, id: string): SessionView | undefined => { try { return host.get(id); } catch { return undefined; } };

/** Whether what the session did last before `at` (now, left out) goes back to the bot alone. */
function begunAlone(host: UnaskedHost, id: string, at: number | undefined, deep: number): boolean {
  let before = at;
  // (Its sender may be kept on another environment: nothing is known of its turn here.)
  if (viewOf(host, id) === undefined) return false;
  for (const r of host.history(id, { afterSeq: Math.max(-1, host.length(id) - LAST) }).reverse()) {
    if (r.type !== "input" || before !== undefined && r.ts > before) continue;
    before = undefined;
    if (!FOLLOWS.has(r.input.from)) return alone(host, r.input, r.ts, deep);
  }
  return false;
}
function alone(host: UnaskedHost, input: TurnInput, at: number | undefined, deep: number): boolean {
  if (input.from === "routine") return input.own !== undefined || input.unasked === true || isOwnWork(input.routine);
  // An agent's task, or a word to it later: as the turn of its bot that sent it.
  if (input.from === "bot" && deep > 0) return begunAlone(host, input.session, at, deep - 1);
  return false;
}

export function unaskedTurn(host: UnaskedHost, id: string, sentOffBy?: string): boolean {
  const view = viewOf(host, id);
  if (view === undefined || view.bot === undefined) return false;
  const inputs = host.turnInputs(id, sentOffBy);
  if (inputs.some((i) => isUserTurn(originOf(i)))) return false;
  const first = inputs.find((i) => !FOLLOWS.has(i.from));
  if (first !== undefined && first.from !== "bot") return inputs.some((i) => alone(host, i, undefined, 0));
  return begunAlone(host, id, undefined, 3);
}
