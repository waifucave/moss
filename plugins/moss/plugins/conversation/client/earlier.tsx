// Reading a conversation back to its first message: the pages before what is shown, and the reader's place while they come in above.
import { Component, type RefObject } from "react";
import type { CoreEvent } from "./project";

/** How many events a page further back holds: fewer than the first, so a page that comes while the reader scrolls is drawn within the scroll. */
export const EARLIER_PAGE = 200;
/** Read back to a message named (a search's hit), the pages come one after the other, so each is as large as the engine gives. */
const FAR_PAGE = 500;
/** Once the reader is back at the end, no more than this many events are kept: what they read back over is read again when they go there again. */
export const KEPT_AT_END = 2_000;

/** What an environment set aside until it is copied back is shown with numbers from here on, which are no place in the session's own log. */
const SET_ASIDE = 2 ** 50;

export type HistoryPage = { events: Record<string, unknown>[]; hasMore: boolean };

/** The number the page before starts from: the first event's, as the engine counts its pages. */
export function firstOf(events: readonly { seq?: unknown }[]): number | undefined {
  for (const { seq } of events) if (typeof seq === "number") return seq;
  return undefined;
}

/** Whether the message with this number is there already, or lies before what is. */
export function reaches(events: readonly { seq?: unknown }[], seq: number): boolean {
  const first = firstOf(events);
  return first !== undefined && first < SET_ASIDE && first <= seq;
}

/** What draws something of its own: a page of nothing else (a long run of results, say) would leave the reader where they were with no sign of it. */
const DRAWN: ReadonlySet<unknown> = new Set(["user_message", "assistant_message", "tool_call"]);

/** The events before `before`: one page with something to see, or as many as it takes to reach `until`. A page that says there is more but starts no earlier ends it. */
export async function readBack(read: (page: { before: number; limit: number }) => Promise<HistoryPage>, before: number, until?: number): Promise<{ events: CoreEvent[]; hasMore: boolean }> {
  const pages: Record<string, unknown>[][] = [];
  let hasMore = true;
  let from = before, seen = false;
  do {
    const page = await read({ before: from, limit: until === undefined ? EARLIER_PAGE : FAR_PAGE });
    pages.unshift(page.events);
    const first = firstOf(page.events);
    hasMore = page.hasMore && first !== undefined && first < from;
    if (first !== undefined) from = first;
    seen ||= page.events.some((e) => DRAWN.has(e.type));
  } while (hasMore && (until === undefined ? !seen : from > until));
  return { events: pages.flat() as CoreEvent[], hasMore };
}

/** The events kept once the reader is at the end again, from a message of the person's on, so no turn is cut; undefined when there is nothing to put away. */
export function keptAtEnd(events: readonly CoreEvent[]): CoreEvent[] | undefined {
  if (events.length <= KEPT_AT_END * 2) return undefined;
  for (let i = events.length - KEPT_AT_END; i > 0; i--) if (events[i]!.type === "user_message" && firstOf([events[i]!]) !== undefined) return events.slice(i);
  return undefined;
}

/** Near enough to the top for the page before to be read: within one view of it. Never in a view that has no size (a tab not shown). */
export const nearTop = (el: HTMLElement): boolean => el.clientHeight > 0 && el.scrollTop <= el.clientHeight;

type Rows = { row: HTMLElement; top: number }[];

/** Keeps what the reader looks at where it is when something comes or goes above it (`top` changes). Read off the rows themselves just before the change is drawn and
 *  put right just after, each against the view's own edge (the view may move with what is around it): never off the heights around them, which are only guessed for rows that were not on the screen yet. A row at the edge of a page may be drawn
 *  anew (its steps now stand with those before them), so the first of the rows in sight that is still there counts. */
export class KeepPlace extends Component<{ top: string; viewport: RefObject<HTMLElement | null>; stays: () => boolean }> {
  override getSnapshotBeforeUpdate(was: Readonly<{ top: string }>): Rows | null {
    const el = this.props.viewport.current;
    if (el === null || was.top === this.props.top || !this.props.stays()) return null;
    const { top, bottom } = el.getBoundingClientRect();
    const rows: Rows = [];
    for (const row of el.querySelectorAll<HTMLElement>(".cl-conv__column > .cl-conv__unit")) {
      const box = row.getBoundingClientRect();
      if (box.top >= bottom) break;
      if (box.bottom > top) rows.push({ row, top: box.top - top });
    }
    return rows;
  }
  override componentDidUpdate(_was: unknown, _state: unknown, rows: Rows | null): void {
    const el = this.props.viewport.current;
    const kept = rows?.find(({ row }) => row.isConnected);
    if (el === null || kept === undefined) return;
    const by = kept.row.getBoundingClientRect().top - el.getBoundingClientRect().top - kept.top;
    if (by !== 0) el.scrollTop += by;
  }
  override render(): null { return null; }
}
