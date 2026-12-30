import type { SessionRecord } from "../contracts/session-host";
import { NOT_OPENED_AGAIN, NOT_STARTED, START_EXITED, START_TIMEOUT } from "../projector/errors";

const beforeStart = new Set<unknown>([NOT_STARTED, NOT_OPENED_AGAIN, START_EXITED, START_TIMEOUT]);

type Event = { type: string; [key: string]: unknown };

/** Reading back only, so a replay cannot advance a counter or affect a different chat. */
export function afterFailedTurn(event: Event, previous: readonly SessionRecord[]): Event {
  let ended = false;
  for (let i = previous.length - 1; i >= 0; i--) {
    const r = previous[i]!;
    if (r.type === "turn_started") break;
    if (r.type === "turn_ended") {
      if (ended || r.end.reason !== "failed") break;
      ended = true;
    }
    if (!ended || r.type !== "driver" || r.event.type !== "agent_error") continue;
    if (r.event.code !== event.code || typeof event.message !== "string") break;
    if (event.code === "malformed_request" || event.code === "context_overflow") {
      return { ...event, code: "history_still_invalid", message: event.code === "context_overflow"
        ? "This chat is still too long. Send just the details you need in a new chat."
        : "MOSS still can't send this chat in a format the provider accepts. Nothing was lost. Share the details you need in a new chat." };
    }
    if (event.code === "network" || event.code === "server" || event.code === "request_conflict") {
      return { ...event, code: "retry_still_failed", message: event.code === "network"
        ? "MOSS still can't reach the provider. Check the connection before sending another message."
        : "The provider still isn't ready. Wait a few minutes before sending another message." };
    }
    // A failed start and a crash share a retry button, but only two crashes warrant checking what finished.
    if (event.code === "process_death" && (beforeStart.has(event.message) || beforeStart.has(r.event.message))) break;
    if (event.code === "process_death" || event.code === "protocol_decode" || event.code === "connection_closed") {
      return { ...event, code: "retry_still_failed", message: "The agent stopped again. Reopen this chat and check what finished before continuing." };
    }
    if (r.event.message === event.message) return { ...event, message: "This happened again. " + event.message };
    break;
  }
  return event;
}
