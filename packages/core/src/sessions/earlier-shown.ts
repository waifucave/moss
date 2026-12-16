// What a computer set aside for the computer running a session, as the person is shown it while it waits to be copied
// (`DurableSessionHost.shownEarlier`): the seqs it is shown under, and what isn't shown at all, a new bot's opening (by
// the records' kind).
import type { SessionRecord } from "../contracts/session-host";

/** A bot's greeting, by its kind (`BotService`'s `recordCore`: the core's own first `assistant_message`, marked). */
export function isGreetingRecord(r: SessionRecord): boolean {
  return r.type === "driver" && r.event.type === "assistant_message" && r.event["greeting"] === true;
}

/** A run of records a person had no part in: only a new bot's automatic greeting and status changes. It isn't a
 *  conversation, so it is never set before anyone as "Earlier on …". */
export function onlyOpening(records: readonly SessionRecord[]): boolean {
  return records.every((r) => r.type === "status" || isGreetingRecord(r));
}

/** The seqs a computer shows the records it set aside under while they wait to be copied (`shownEarlier`): far past any
 *  log's own, so they never take a place a record of the log will have, and whole numbers, as every client reads a
 *  seq. A run's note is at its run's base, its records after it in their order there. */
export const EARLIER_SHOWN_BASE = 2 ** 50;
export const EARLIER_SHOWN_SPAN = 2 ** 24;
/** Whether a seq is one `shownEarlier` gives, not a place in the log. */
export const isShownEarlierSeq = (seq: number): boolean => seq >= EARLIER_SHOWN_BASE;
