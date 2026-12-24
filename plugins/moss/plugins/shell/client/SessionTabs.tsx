// The strip of open sessions that fills the top bar's title area: a fixed first tab for the start page (the canvas), then one
// tab per open session. A tab shows its title and the same small status mark the sidebar's row has; its close mark shows on
// hover and always on the selected tab. Closing a tab only closes the tab: the session stays in the sidebar. The tabs narrow
// to a floor, then the strip scrolls sideways, with the selected tab kept in view. The panel toggles at the bar's right end
// are not part of this strip.
import { END_LABEL, endOfSession } from "@waifucave/moss-plugin-sdk/session-words";
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import { SessionShard, type ShardAttention, type ShardMood } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useRef, useState, type ReactNode, type WheelEvent } from "react";
import { IconArchive, IconLibrary, IconProject, IconRoutine, IconOwnPanel, IconPlugin, IconStart } from "./icons";
import { Name, TabPill } from "./TabPill";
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

/** Whether a drag ended outside the page's window, by the page's own view of its end: outside the viewport, or at no point at all
 *  (a system that tells a page nothing of a drop past its window says 0, 0 on both axes, or gives no numbers at all). */
export function dropEndedOutside(end: { x: number; y: number; screenX: number; screenY: number }, view: { width: number; height: number }): boolean {
  if (!Number.isFinite(end.x) || !Number.isFinite(end.y)) return true;
  if (end.x === 0 && end.y === 0 && end.screenX === 0 && end.screenY === 0) return true;
  return end.x < 0 || end.y < 0 || end.x >= view.width || end.y >= view.height;
}

export interface OpenTab {
  id: string;
  title: string;
  environment?: string;
  mark?: TabMark | undefined;
  mood?: ShardMood | undefined;
  /** Its own picture in the shard's place (a project's). */
  picture?: ReactNode;
}

export interface SessionTabsProps {
  tabs: readonly OpenTab[];
  /** A session window's bar: its one session's tab, no start tab and no close mark (the window's own close closes it). */
  single?: boolean;
  /** A session in a window of its own (session windows): a shift-click on a tab asks for it. */
  onOpenWindow?(id: string): void;
  /** A tab dragged and let go where nothing in this page took it: the app decides by where the pointer is (`outside`: the page saw
   *  the drag end outside its window). */
  onDropOut?(id: string, outside: boolean): void;
  /** A tab's menu (a secondary click), at a point in this page. */
  onMenu?(id: string, at: { x: number; y: number }): void;
  /** The selected session's tab. */
  selected?: string | undefined;
  /** The fixed first tab is the selected one (the start page shows). */
  startSelected: boolean;
  /** A page that is no session (Plugins, the archive, an app): its name, shown as one more selected tab. */
  page?: string | undefined;
  /** That page's route: it decides the picture its tab wears. */
  pageRoute?: string | undefined;
  /** Closes that page: the window goes back to the session it came from. */
  onClosePage?(): void;
  onStart(): void;
  onSelect(id: string): void;
  onClose(id: string): void;
}

/** The picture of a page's tab: a new session wears the shard its tab will wear once it runs. */
function pageMark(route: string | undefined) {
  if (route === "new") return <SessionShard size={16} className="cl-tab__shard" />;
  if (route === "plugins") return <IconPlugin />;
  if (route === "archive") return <IconArchive />;
  if (route === "projects") return <IconProject />;
  if (route === "routines") return <IconRoutine />;
  if (route === "library") return <IconLibrary />;
  return <IconOwnPanel />;
}

/** Whether `n` tabs that don't fit a row of `room` px at their usual least width (120, 2 between them) all fit at 88. A row that is full at one of
 *  the two is as wide at the other, so the answer holds once it is given. */
export const tightTabs = (room: number, n: number): boolean => n * 122 - 2 > room && n * 90 - 2 <= room;

export function SessionTabs({ tabs, single = false, selected, startSelected, page, pageRoute, onClosePage, onStart, onSelect, onClose, onOpenWindow, onDropOut, onMenu }: SessionTabsProps) {
  const scroller = useRef<HTMLDivElement>(null);
  // Which edge has tabs cut off past it: the strip fades there, so a cut tab reads as "more this way".
  const [more, setMore] = useState<{ left: boolean; right: boolean }>({ left: false, right: false });
  const [tight, setTight] = useState(false);
  const measure = () => {
    const box = scroller.current;
    if (box === null) return;
    setTight(tightTabs(box.clientWidth, tabs.length + (page === undefined ? 0 : 1)));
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
      {!single && (
        <button type="button" role="tab" className="cl-tab cl-tab--start" aria-selected={startSelected} data-selected={startSelected || undefined} aria-label={S.startTab} title={S.startTab} onClick={onStart}>
          <IconStart />
        </button>
      )}
      <div className="cl-tabs__scroll" ref={scroller} role="presentation" data-tight={tight || undefined} data-more-left={more.left || undefined} data-more-right={more.right || undefined} onWheel={onWheel} onScroll={measure}>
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
              lead={<>{t.picture !== undefined ? <>{t.picture}{t.mark !== undefined && <span className="cl-tab__dot" data-status={t.mark} role="img" aria-label={label} title={label} />}</> : <SessionShard mood={mood} attention={attention} size={16} label={label} title={label} className="cl-tab__shard" />}{t.environment && <small className="cl-tab__environment" title={t.environment}><Name title={t.environment} others={[]} className="cl-tab__title" /></small>}</>}
              closeLabel={S.close(t.title)}
              onSelect={() => onSelect(t.id)}
              {...(single ? {} : { onClose: () => onClose(t.id) })}
              outer={{
                "data-tab": t.id,
                // A middle press closes the tab (its press-and-drag scroll mode is not wanted on a tab).
                onMouseDown: (e) => { if (e.button === 1) e.preventDefault(); },
                onAuxClick: (e) => { if (e.button === 1 && !single) { e.preventDefault(); onClose(t.id); } },
                // A shift-click opens the session in a window of its own (ahead of the tab's own click, which would select it).
                onClickCapture: (e) => {
                  if (!e.shiftKey || onOpenWindow === undefined || single) return;
                  e.preventDefault();
                  e.stopPropagation();
                  onOpenWindow(t.id);
                },
                onContextMenu: (e) => {
                  if (onMenu === undefined) return;
                  e.preventDefault();
                  onMenu(t.id, { x: e.clientX, y: e.clientY });
                },
                // A tab dragged out: let go where nothing in this page took it, the app decides by where the pointer is (outside the
                // main window: a window of its own; a session window's tab over the main window's bar: back there).
                ...(onDropOut !== undefined ? {
                  draggable: true,
                  onDragStart: (e) => { e.dataTransfer?.setData("text/plain", t.title); if (e.dataTransfer) e.dataTransfer.effectAllowed = "move"; },
                  onDragEnd: (e) => {
                    // A drop something took (a move or copy) is that target's; no transfer at all (some test DOMs) is a drop nothing took.
                    const effect = e.dataTransfer?.dropEffect;
                    if (effect !== undefined && effect !== "none") return;
                    onDropOut(t.id, dropEndedOutside({ x: e.clientX, y: e.clientY, screenX: e.screenX, screenY: e.screenY }, { width: window.innerWidth, height: window.innerHeight }));
                  },
                } : {}),
              }}
            />
          );
        })}
        {page !== undefined && <TabPill row="session" title={page} others={titles} selected lead={pageMark(pageRoute)} closeLabel={S.close(page)} onSelect={() => undefined}
          {...(onClosePage !== undefined && !single ? { onClose: onClosePage } : {})}
          outer={{
            "data-page": "",
            onMouseDown: (e) => { if (e.button === 1) e.preventDefault(); },
            onAuxClick: (e) => { if (e.button === 1 && !single && onClosePage !== undefined) { e.preventDefault(); onClosePage(); } },
          }} />}
      </div>
    </div>
  );
}
