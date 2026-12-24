// Whether an agent's saved session holds anything. One that does is always opened again, however often that fails: a new, empty
// session in its place would leave the person talking to an agent that remembers nothing. One whose agent never said a word has
// nothing to open (many agents save it only then), so it begins afresh.
import { isContractError } from "../contracts/common";
import type { SessionRecord } from "../contracts/session-host";

const SAID: ReadonlySet<string> = new Set(["agent_text", "agent_text_end", "agent_thought", "agent_tool_call"]);

/** From the session's own record, for one whose agent record doesn't say (`DaemonAgentRecord.heard`, kept since 2026-12-24): the agent said
 *  something on the saved session `id`. A record that names no such session (it was copied or moved here) and holds an agent's words counts. */
export function heardInLog(records: readonly SessionRecord[], id: string): boolean {
  let running: string | undefined, named = false, said = false;
  for (const r of records) {
    if (r.type !== "driver") continue;
    const e = r.event as { type: string; agentSessionId?: unknown };
    if (e.type === "agent_started") {
      running = typeof e.agentSessionId === "string" ? e.agentSessionId : undefined;
      if (running === id) named = true;
    } else if (SAID.has(e.type)) {
      if (running === id) return true;
      said = true;
    }
  }
  return !named && said;
}

/** What the person reads when their agent's conversation couldn't be opened again. */
export const NOT_OPENED_AGAIN = "The agent couldn't open this conversation again. It isn't lost: your next message tries once more.";

/** A start that failed at opening the saved session. What says itself what to do (signed out, a folder that isn't there, a model the agent
 *  doesn't take) keeps its own words. */
export function failedToOpen(err: unknown): boolean {
  if (isContractError(err, "closed")) return true;
  if (!isContractError(err, "failed")) return false;
  if (err.detail?.method === undefined) return false;
  // Invalid params are a model or an option it doesn't take, or a session it doesn't have: MOSS's own runtime up to 0.0.138 calls a session it
  // couldn't open opened, and says so only at the next step.
  return err.detail.code !== -32602 || err.message.includes(": no session ");
}
