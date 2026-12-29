// Whether an agent's saved session holds anything. One that does is always opened again, however often that fails: a new, empty
// session in its place would leave the person talking to an agent that remembers nothing. One whose agent never said a word has
// nothing to open (many agents save it only then), so it begins afresh.
import { isContractError } from "../contracts/common";
import type { SessionRecord, TurnInput } from "../contracts/session-host";
import { earlierMessages } from "../local-model/profile";
import { NOT_OPENED_AGAIN, NOT_STARTED } from "../projector/errors";
import { LATE_RESULT_TASK } from "./driver";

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

export { NOT_OPENED_AGAIN, NOT_STARTED } from "../projector/errors";

const KEPT_CHARS = 60_000, MESSAGE_CHARS = 8_000;

const startOf = (r: SessionRecord): string | undefined => {
  const e = r.type === "driver" ? r.event as { type: string; agentSessionId?: unknown } : undefined;
  return e?.type === "agent_started" && typeof e.agentSessionId === "string" ? e.agentSessionId : undefined;
};

/** The saved session the conversation was on before `current` took its place, empty and unsaid: until 2026-12-24 an engine that couldn't open one
 *  again began another. Undefined: none did. Only the session's own record counts (a copy's names the first one's), and one that took its place
 *  with the person told, and the conversation handed over (`MEMORY_GONE`), is where it goes on. */
export function placeTaken(records: readonly SessionRecord[], current: string): string | undefined {
  let before: string | undefined, running: string | undefined, named = false;
  for (const r of records) {
    if (r.type !== "driver") continue;
    const e = r.event as { type: string; text?: unknown };
    const id = startOf(r);
    if (id !== undefined) {
      running = typeof (r as { copiedFrom?: unknown }).copiedFrom === "string" ? undefined : id;
      if (running === current) named = true;
    } else if (e.type === "agent_notice" && (e.text === MEMORY_GONE || e.text === MEMORY_GONE_EMPTY)) before = undefined;
    else if (SAID.has(e.type) && running !== undefined && running !== current) before ??= running;
    else if (SAID.has(e.type) && running === current && before === undefined) return undefined; // it was there first
  }
  return named ? before : undefined;
}

/** The records from the first message that the saved session `id` didn't get, after the last thing said on it. */
function since(records: readonly SessionRecord[], id: string): readonly SessionRecord[] {
  let running: string | undefined, last = -1;
  for (const [i, r] of records.entries()) {
    running = startOf(r) ?? running;
    if (running === id && r.type === "driver" && SAID.has(r.event.type)) last = i;
  }
  const end = records.findIndex((r, i) => i > last && r.type === "turn_ended");
  return end < 0 ? [] : records.slice(end + 1);
}

/** The conversation as MOSS keeps it, for an agent whose own saved session is gone: its last messages, as many as fit. With `after`, only what
 *  was said since that saved session of its own ends. Undefined: none. */
export function keptConversation(records: readonly SessionRecord[], after?: string): string | undefined {
  const all = earlierMessages((after === undefined ? records : since(records, after)) as never);
  const last: string[] = [];
  let room = KEPT_CHARS;
  for (const m of [...all].reverse()) {
    const text = m.text.trim();
    const line = `${m.from === "user" ? "User" : "You"}: ${text.length > MESSAGE_CHARS ? `${text.slice(0, MESSAGE_CHARS)} [cut]` : text}`;
    if ((room -= line.length) < 0) break;
    last.unshift(line);
  }
  if (last.length === 0) return undefined;
  return [`${after === undefined ? "You are going on with an earlier conversation. Your own record of it is gone; this is what was said in it" : "Your record of this conversation ends before the conversation does; this is what was said since"}${last.length < all.length ? `, its last ${last.length} messages` : ""}, without the tools you used:`, ...last, "The user's new message:"].join("\n\n");
}

/** A turn whose words are its own: nothing goes with them (an agent's command, an answer it began by itself). */
export const goesAlone = (input: TurnInput): boolean => input.from === "user" ? input.text.trimStart().startsWith("/") : input.from === "task" && input.task === LATE_RESULT_TASK;
/** Sent again by "Try again" (`resendFailedTurn`): the same message as the one before it. */
const sentAgain = (input: TurnInput): boolean => input.from === "user" && input.clientMessageId.startsWith("resend:");

/** What was sent while the agent couldn't be started, or its saved session not opened: those turns ended with that said, and no agent has read
 *  them since. `next` is the message about to go. */
export function unreadInputs(records: readonly SessionRecord[], next?: TurnInput): TurnInput[] {
  const waiting = new Map<number, TurnInput>();
  let out: TurnInput[] = [];
  let turn: TurnInput | undefined, missed = false, answered = false;
  for (const r of records) {
    if (r.type === "input") {
      if (r.requeues !== undefined) waiting.delete(r.requeues);
      if (r.disposition === "turn" || r.disposition === "queued" || r.disposition === "interrupted") waiting.set(r.seq, r.input);
    } else if (r.type === "turn_started") {
      const seq = (r as { inputSeq?: number }).inputSeq ?? waiting.keys().next().value;
      turn = seq === undefined ? undefined : waiting.get(seq);
      if (seq !== undefined) waiting.delete(seq);
      missed = answered = false;
    } else if (r.type === "driver") {
      // (As an engine before `TurnEnd.unread` says it.)
      const e = r.event as { type: string; text?: unknown };
      if (e.type === "agent_notice" && (e.text === NOT_STARTED || e.text === NOT_OPENED_AGAIN)) missed = true;
      if (SAID.has(e.type)) answered = true;
    } else if (r.type === "turn_ended") {
      missed ||= r.end.unread === true;
      if (missed && turn !== undefined) {
        if (sentAgain(turn)) out.pop();
        out.push(turn);
      } else if ((answered || r.end.reason === "end_turn") && (turn === undefined || !goesAlone(turn))) out = []; // it read them with this one
      turn = undefined;
    }
  }
  if (next !== undefined && sentAgain(next)) out.pop();
  return out;
}

/** What the person reads when the agent goes on without its own record of the conversation. */
export const MEMORY_GONE = "The agent's own memory of this conversation is gone, so it goes on from what was said here.";
export const MEMORY_BACK = "The agent has its own memory of this conversation back, and was told what was said since.";
export const MEMORY_GONE_EMPTY = "The agent's own memory of this conversation is gone, so it begins without it.";

/** A start that failed at opening the saved session. What says itself what to do (signed out, a folder that isn't there, a model the agent
 *  doesn't take) keeps its own words. */
export function failedToOpen(err: unknown, own = true): boolean {
  if (isContractError(err, "closed")) return true;
  if (!isContractError(err, "failed")) return false;
  const { method, code, waited } = err.detail ?? {};
  if (method === undefined) return false;
  // Whatever it is refused with: many agents have no such session by an "invalid params".
  if (method === "session/load" || method === "session/resume") return true;
  // Another maker's agent that got as far as its options, or its model, has its session open.
  if (!own && (method === "session/set_config_option" || method === "session/set_model") && waited !== true) return false;
  // Invalid params are a model or an option it doesn't take, or a session it doesn't have: MOSS's own runtime up to 0.0.138 calls a session it
  // couldn't open opened, and says so only at the next step.
  return code !== -32602 || err.message.includes(": no session ");
}
