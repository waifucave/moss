// How far a chain of sessions that start sessions may go without the person (the owner, 2026-12-29: messages are counted no more, starts are). A session starts one
// with a call of its own; that one can start the next, and so on. The chain is read from who started each and whether the person has written into it, both of
// which stand in the sessions' own records: so it holds after a restart too, and nothing a model wrote moves it.
import type { SessionHost } from "../contracts/session-host";

/** How many sessions may have started one another since the person last had a word in the chain. */
export const STARTS_IN_A_ROW = 8;

/** How many starts led to `session` since one the person wrote into, or one nobody's session started. */
export function startsBehind(host: Pick<SessionHost, "get" | "personWrote">, session: string): number {
  let n = 0;
  for (let at = session; n < STARTS_IN_A_ROW && !host.personWrote(at); n++) {
    const by = host.get(at)?.startedBy;
    if (by === undefined || !("session" in by) || by.session === undefined) return n;
    at = by.session;
  }
  return n;
}

export const startRefusal = `${STARTS_IN_A_ROW} sessions have started one another without the person. Stop here and wait for them to write to you.`;
