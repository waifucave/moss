// The strip of open sessions that fills the top bar's title area: a fixed first tab for the start page (the canvas), then one
// tab per open session. A tab shows its title and the same small status mark the sidebar's row has; its close mark shows on
// hover and always on the selected tab. Closing a tab only closes the tab: the session stays in the sidebar. The tabs narrow
// to a floor, then the strip scrolls sideways, with the selected tab kept in view. The panel toggles at the bar's right end
// are not part of this strip.
import { END_LABEL, endOfSession } from "@waifucave/moss-plugin-sdk/session-words";
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import { SessionShard, type ShardAttention, type ShardMood } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useRef, useState, type WheelEvent } from "react";
import { IconStart } from "./icons";
import { TabPill } from "./TabPill";
import { S } from "./strings";

/** A tab's status mark: what the sidebar's row says, one dot for each (nothing for a session that is idle or has ended well). */
export type TabMark = "running" | "needs-you" | "stalled" | "failed" | "crashed" | "sign-in";

/** The mark a session's tab wears: what waits for the person first, then how it ended (`endOfSession`), else running. A session that
 *  waits for its next message, finished or stopped, has none (the sidebar's row draws none either). */
export function markOf(s: Pick<SessionView, "status" | "failure" | "needsYou">): TabMark | undefined {
  if (s.needsYou !== undefined && s.needsYou.cards + s.needsYou.questions > 0) return "needs-you";
  if (s.status === "idle" && s.failure === undefined) return undefined;
  switch (endOfSession(s)) {
    case undefined: return "running";
    case "finished":
    case "stopped": return undefined;
    case "stalled": return "stalled";
    case "sign-in": return "sign-in";
    case "crashed": return "crashed";
    default: return "failed";
  }
}

const markLabel = (m: TabMark): string => (m === "running" ? S.agentStatus["prompting"]! : m === "needs-you" ? S.tabNeedsYou : END_LABEL[m]);

export interface OpenTab {
  id: string;
  title: string;
  mark?: TabMark | undefined;
  mood?: ShardMood | undefined;
}

export interface SessionTabsProps {
  tabs: readonly OpenTab[];
  /** The selected session's tab. */
  selected?: string | undefined;
  /** The fixed first tab is the selected one (the start page shows). */
  startSelected: boolean;
  /** A page that is no session (Plugins, the archive, an app): its name, shown as one more selected tab with no close. */
  page?: string | undefined;
  onStart(): void;
  onSelect(id: string): void;
  onClose(id: string): void;
}

export function SessionTabs({ tabs, selected, startSelected, page, onStart, onSelect, onClose }: SessionTabsProps) {
  const scroller = useRef<HTMLDivElement>(null);
  // Which edge has tabs cut off past it: the strip fades there, so a cut tab reads as "more this way".
  const [more, setMore] = useState<{ left: boolean; right: boolean }>({ left: false, right: false });
  const measure = () => {
    const box = scroller.current;
    if (box === null) return;
    const left = box.scrollLeft > 1;
    const right = box.scrollLeft + box.clientWidth < box.scrollWidth - 1;
    setMore((m) => (m.left === left && m.right === right ? m : { left, right }));
  };
  // The selected tab is brought into view: only this strip scrolls (never a scrolling ancestor, which scrollIntoView would also move).
  useEffect(() => {
    const box = scroller.current;
    if (box === null) return;
    const reveal = () => {
      const tab = box.querySelector<HTMLElement>(".cl-tab[data-selected]");
      if (tab === null) return;
      const left = tab.offsetLeft;
      const right = left + tab.offsetWidth;
      if (left < box.scrollLeft) box.scrollLeft = left;
      else if (right > box.scrollLeft + box.clientWidth) box.scrollLeft = right - box.clientWidth;
    };
    reveal();
    measure();
    // The strip's room settles after the first frame (the bar's buttons are measured, a window is resized): the tab is brought into view again then.
    if (typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(() => { reveal(); measure(); });
    ro.observe(box);
    return () => ro.disconnect();
  }, [selected, page, tabs.length]);
  // A wheel that only turns up and down scrolls the strip sideways (a trackpad's own sideways swipe is left alone).
  const onWheel = (e: WheelEvent<HTMLDivElement>) => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY;
  };
  const titles = tabs.map((t) => t.title);
  return (
    <div className="cl-tabs" role="tablist" aria-label={S.openSessions}>
      <button type="button" role="tab" className="cl-tab cl-tab--start" aria-selected={startSelected} data-selected={startSelected || undefined} aria-label={S.startTab} title={S.startTab} onClick={onStart}>
        <IconStart />
      </button>
      <div className="cl-tabs__scroll" ref={scroller} role="presentation" data-more-left={more.left || undefined} data-more-right={more.right || undefined} onWheel={onWheel} onScroll={measure}>
        {tabs.map((t) => {
          const on = t.id === selected;
          const attention: ShardAttention | undefined = t.mark !== undefined && t.mark !== "running" ? t.mark : undefined;
          const mood: ShardMood = t.mood ?? (t.mark === "running" ? "thinking" : "idle");
          const label = t.mark !== undefined ? markLabel(t.mark) : undefined;
          return (
            <TabPill
              key={t.id}
              row="session"
              title={t.title}
              others={titles}
              selected={on}
              lead={<SessionShard id={t.id} mood={mood} attention={attention} size={16} label={label} title={label} className="cl-tab__shard" />}
              closeLabel={S.close(t.title)}
              onSelect={() => onSelect(t.id)}
              onClose={() => onClose(t.id)}
              outer={{
                "data-tab": t.id,
                // A middle press closes the tab (its press-and-drag scroll mode is not wanted on a tab).
                onMouseDown: (e) => { if (e.button === 1) e.preventDefault(); },
                onAuxClick: (e) => { if (e.button === 1) { e.preventDefault(); onClose(t.id); } },
              }}
            />
          );
        })}
        {page !== undefined && <TabPill row="session" title={page} others={titles} selected closeLabel="" onSelect={() => undefined} outer={{ "data-page": "" }} />}
      </div>
    </div>
  );
}
