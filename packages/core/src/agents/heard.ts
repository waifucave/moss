// Whether an agent's saved session holds anything. One that does is always opened again, however often that fails: a new, empty
// session in its place would leave the person talking to an agent that remembers nothing. One whose agent never said a word has
// nothing to open (many agents save it only then), so it begins afresh.
import { isContractError } from "../contracts/common";
import type { SessionRecord } from "../contracts/session-host";
import { earlierMessages } from "../local-model/profile";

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

export { NOT_OPENED_AGAIN } from "../projector/errors";

const KEPT_CHARS = 60_000, MESSAGE_CHARS = 8_000;

/** The conversation as MOSS keeps it, for an agent whose own saved session is gone: its last messages, as many as fit. Undefined: none. */
export function keptConversation(records: readonly SessionRecord[]): string | undefined {
  const all = earlierMessages(records as never);
  const last: string[] = [];
  let room = KEPT_CHARS;
  for (const m of [...all].reverse()) {
    const text = m.text.trim();
    const line = `${m.from === "user" ? "User" : "You"}: ${text.length > MESSAGE_CHARS ? `${text.slice(0, MESSAGE_CHARS)} [cut]` : text}`;
    if ((room -= line.length) < 0) break;
    last.unshift(line);
  }
  if (last.length === 0) return undefined;
  return [`You are going on with an earlier conversation. Your own record of it is gone; this is what was said in it${last.length < all.length ? `, its last ${last.length} messages` : ""}, without the tools you used:`, ...last, "The user's new message:"].join("\n\n");
}

/** What the person reads when the agent goes on without its own record of the conversation. */
export const MEMORY_GONE = "The agent's own memory of this conversation is gone, so it goes on from what was said here.";
export const MEMORY_GONE_EMPTY = "The agent's own memory of this conversation is gone, so it begins without it.";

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
