// One page of a session's conversation as a person reads it (`session.history`, `bot.conversation`, a plugin's
// `sessions.history`): the log's events, newest last, and after them what this computer set aside for the computer
// running the session and is still waiting to be copied back (`DurableSessionHost.shownEarlier`), so nothing leaves
// the person's view meanwhile. Those carry seqs of their own past every place in the log (`EARLIER_SHOWN_BASE`): a page
// read back from one of them goes on into the log's own.
import type { SessionRecord } from "../contracts/session-host";
import { isShownEarlierSeq } from "./earlier-shown";
import { projectRecords, type ProjectOptions, type WireEvent } from "./wire";

/** What no phone draws in a bot's conversation, and a long turn writes by the hundred. */
const WORK = new Set(["tool_call", "tool_result", "thinking_block"]);
/** The messages a page that reaches further back has when it stops, and the events it adds at most once it has one. */
const REACH_MESSAGES = 12;
const REACH_EVENTS = 200;

/** The person's words and files, and the bot's. */
function isSaid(e: WireEvent): boolean {
  if (e.type === "reply_files") return true;
  return (e.type === "user_message" || e.type === "assistant_message") && (typeof e["text"] === "string" && e["text"].trim() !== "" || Array.isArray(e["files"]) || Array.isArray(e["images"]));
}

export interface ConversationPageHost {
  history(id: string, opts: { afterSeq?: number; limit?: number }): readonly SessionRecord[];
  length(id: string): number;
  /** What this computer set aside and shows until it is copied back; none when absent. */
  shownEarlier?(id: string): SessionRecord[];
}

/** Back from `before` (a seq the page starts before; none: from the newest) until the page holds `limit` events;
 *  records with no event (status changes) don't count. `scanStep` records are read at a time. `reach` (a bot's conversation
 *  only): a page with few messages, because a turn worked long, goes on back to the messages before that work, without the
 *  work itself. What it leaves out lies inside the page, so the next one still starts before this one's first event or message. */
export function conversationPage(
  host: ConversationPageHost,
  id: string,
  page: { before?: number; limit: number; reach?: boolean },
  opts: ProjectOptions,
  scanStep: number,
): { events: WireEvent[]; hasMore: boolean } {
  const got = lastEvents(host, id, page, opts, scanStep);
  return page.reach === true && got.hasMore ? reachBack(host, id, got.events, opts, scanStep) : got;
}

/** `events` and what lies before them, back to `REACH_MESSAGES` messages, or fewer after `REACH_EVENTS` more events; never none while there is one. */
function reachBack(host: ConversationPageHost, id: string, events: WireEvent[], opts: ProjectOptions, scanStep: number): { events: WireEvent[]; hasMore: boolean } {
  let said = events.filter(isSaid).length, added = 0;
  // (A page of nothing but what was set aside goes on into more of that first.)
  const first = events[0];
  if (first === undefined || isShownEarlierSeq(first.seq)) return { events, hasMore: true };
  let end = first.seq;
  // The work's records are passed over before they are made into events: they are the many, and the large ones.
  const before = (start: number, to: number): WireEvent[] =>
    projectRecords(host.history(id, { afterSeq: start - 1, limit: to - start }).filter((r) => r.type !== "driver" || !WORK.has(r.event.type)), opts);
  const older: WireEvent[] = [];
  const enough = (): boolean => said >= REACH_MESSAGES || said > 0 && added >= REACH_EVENTS;
  while (end > 0 && !enough()) {
    const start = Math.max(0, end - scanStep), got = before(start, end);
    end = start;
    for (let i = got.length - 1; i >= 0; i--) {
      older.push(got[i]!);
      added++;
      if (isSaid(got[i]!)) said++;
      if (enough()) { end = got[i]!.seq; break; }
    }
  }
  let hasMore = false;
  while (end > 0 && !hasMore) {
    const start = Math.max(0, end - scanStep);
    hasMore = before(start, end).length > 0;
    end = start;
  }
  return { events: [...older.reverse(), ...events], hasMore };
}

function lastEvents(host: ConversationPageHost, id: string, page: { before?: number; limit: number }, opts: ProjectOptions, scanStep: number): { events: WireEvent[]; hasMore: boolean } {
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
