// One page of a session's conversation as a person reads it (`session.history`, `bot.conversation`, a plugin's
// `sessions.history`): the log's events, newest last, and after them what this computer set aside for the computer
// running the session and is still waiting to be copied back (`DurableSessionHost.shownEarlier`), so nothing leaves
// the person's view meanwhile. Those carry seqs of their own past every place in the log (`EARLIER_SHOWN_BASE`): a page
// read back from one of them goes on into the log's own.
import type { SessionRecord } from "../contracts/session-host";
import { isShownEarlierSeq } from "./earlier-shown";
import { projectRecords, type ProjectOptions, type WireEvent } from "./wire";

export interface ConversationPageHost {
  history(id: string, opts: { afterSeq?: number; limit?: number }): readonly SessionRecord[];
  length(id: string): number;
  /** What this computer set aside and shows until it is copied back; none when absent. */
  shownEarlier?(id: string): SessionRecord[];
}

/** Back from `before` (a seq the page starts before; none: from the newest) until the page holds `limit` events;
 *  records with no event (status changes) don't count. `scanStep` records are read at a time. */
export function conversationPage(
  host: ConversationPageHost,
  id: string,
  page: { before?: number; limit: number },
  opts: ProjectOptions,
  scanStep: number,
): { events: WireEvent[]; hasMore: boolean } {
  const { before, limit } = page;
  const length = host.length(id);
  const eventsIn = (start: number, end: number) => projectRecords(host.history(id, { afterSeq: start - 1, limit: end - start }), opts);
  const events: WireEvent[] = [];
  // What waits to be copied back is the newest part: read first, unless the page starts inside the log.
  if (before === undefined || isShownEarlierSeq(before)) {
    const shown = projectRecords(host.shownEarlier?.(id) ?? [], opts).filter((e) => before === undefined || e.seq < before);
    if (shown.length > limit) return { events: shown.slice(shown.length - limit), hasMore: true };
    events.push(...shown);
  }
  let end = before === undefined || isShownEarlierSeq(before) ? length : Math.min(before, length);
  let hasMore = false;
  if (events.length === limit) {
    for (let e = end; e > 0 && !hasMore; e = Math.max(0, e - scanStep)) hasMore = eventsIn(Math.max(0, e - scanStep), e).length > 0;
    return { events, hasMore };
  }
  while (end > 0) {
    const start = Math.max(0, end - scanStep);
    const got = eventsIn(start, end);
    const need = limit - events.length;
    if (got.length > need) {
      events.unshift(...got.slice(got.length - need));
      hasMore = true;
      break;
    }
    events.unshift(...got);
    end = start;
    if (events.length === limit) {
      for (let e = end; e > 0 && !hasMore; e = Math.max(0, e - scanStep)) hasMore = eventsIn(Math.max(0, e - scanStep), e).length > 0;
      break;
    }
  }
  return { events, hasMore };
}
