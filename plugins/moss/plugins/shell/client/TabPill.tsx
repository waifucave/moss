// One tab pill, drawn the same in the bar's strip of sessions and in the side panel's row (the owner's item 6): one height, radius,
// padding, close mark, selected and hover state (`control.tab.*`, `state.*`), so the two rows are one component, not two look-alikes.
//
// Names (docs/brand.md, "the fade"):
//   - a name that does not fit fades out over its last `--cl-fade` (24 px); never an "…";
//   - where tabs in a row share the start of their names ("Terminal 1", "Terminal 2"), the shared start fades and the part that tells
//     them apart stays (`splitName`);
//   - hovering a pill whose name is cut (or an icon-only one) shows a copy of it, as wide as its whole name up to `--cl-tab-hover-max`
//     (320 px; past that the name fades there), floating over its neighbours: the row's own layout never changes, so no tab moves.
import { useEffect, useLayoutEffect, useRef, useState, type HTMLAttributes, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { IconTabClose } from "./icons";
import { nameEnding } from "./name-cut";

/** A hovered pill's copy shows after the pointer rests this long (a press that only passes over a tab never meets it). */
export const TAB_FLOAT_DELAY_MS = 350;

/** Where this name parts from the others in its row: the start it shares with another (cut back to the end of a word) and the rest, which
 *  tells it apart and is kept in view. Undefined when it shares no start of three letters or more, or is the same name as another. */
export function splitName(title: string, others: readonly string[]): { stem: string; tail: string } | undefined {
  let best = 0;
  for (const o of others) {
    if (o === title) continue;
    let i = 0;
    while (i < title.length && i < o.length && title[i] === o[i]) i++;
    best = Math.max(best, i);
  }
  if (best < 3) return undefined;
  let cut = best;
  while (cut > 0 && !/[\s/.:_\-–—#]/.test(title[cut - 1]!)) cut--;
  if (cut === 0 || cut >= title.length) return undefined;
  return { stem: title.slice(0, cut), tail: title.slice(cut) };
}

/** Marks an element `data-cut` while its text does not fit (measured, so a name that fits never fades), and says so. */
function useCut(el: { current: HTMLElement | null }, deps: readonly unknown[]): boolean {
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const e = el.current;
    if (e === null) { setCut(false); return; }
    const measure = () => {
      const over = e.scrollWidth > e.clientWidth + 0.5;
      if (over) e.setAttribute("data-cut", "");
      else e.removeAttribute("data-cut");
      setCut(over);
    };
    measure();
    if (typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(measure);
    ro.observe(e);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return cut;
}

/** A name as a tab draws it: whole, or its shared start (which fades) and the part that tells it apart (kept); a long name with a file's
 *  ending is cut in the middle the same way, its start fading and its extension (".xlsx") kept whole, never cut (`nameEnding`). */
export function Name({ title, others, className, onCut }: { title: string; others: readonly string[]; className: string; onCut?: (cut: boolean) => void }) {
  const shared = splitName(title, others);
  const split = shared ?? nameEnding(title);
  const whole = useRef<HTMLSpanElement>(null);
  const stem = useRef<HTMLSpanElement>(null);
  const tail = useRef<HTMLSpanElement>(null);
  const a = useCut(split ? stem : whole, [title, split?.stem]);
  const b = useCut(tail, [title, split?.tail]);
  const cut = a || b;
  // Before the picture is drawn: what follows from a cut name (the arrow of the row's list) comes with it, not a moment after.
  useLayoutEffect(() => { onCut?.(cut); }, [cut, onCut]);
  if (split === undefined) return <span className={className} ref={whole}>{title}</span>;
  return (
    <span className={`${className} cl-tab__title--split`}>
      <span className="cl-tab__stem" ref={stem}>{split.stem}</span>
      <span className={shared ? "cl-tab__tail" : "cl-tab__tail cl-tab__tail--ext"} ref={tail}>{split.tail}</span>
    </span>
  );
}

export interface TabPillProps {
  /** Which row it stands in: the bar's strip of sessions, or the side panel's row. Only its class names and its data attributes differ. */
  row: "session" | "panel";
  title: string;
  /** The other names in its row (for `splitName`). */
  others: readonly string[];
  selected: boolean;
  /** Drawn before the name (a panel's picture), and after it (a loading mark); the dot of a session's status comes first. */
  icon?: ReactNode;
  lead?: ReactNode;
  mark?: ReactNode;
  /** Too narrow for a readable name: the icon alone, the name on hover and for a screen reader. */
  compact?: boolean;
  closeLabel: string;
  /** Told whether the name is cut, whenever that changes. */
  onCut?: (cut: boolean) => void;
  onSelect: () => void;
  onClose?: () => void;
  tabIndex?: number;
  onKeyDown?: (e: KeyboardEvent<HTMLButtonElement>) => void;
  /** The pill's own attributes: its key in the row (`data-tab`, `data-panel-tab`) and its drag handlers. */
  outer?: HTMLAttributes<HTMLDivElement> & Record<`data-${string}`, string | undefined>;
}

export function TabPill({ row, title, others, selected, icon, lead, mark, compact = false, closeLabel, onCut, onSelect, onClose, tabIndex, onKeyDown, outer }: TabPillProps) {
  const panel = row === "panel";
  const pill = useRef<HTMLDivElement>(null);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => { onCut?.(cut); }, [cut]);
  // The copy over the neighbours: where the pill is, in the window's coordinates, and the window it is drawn into.
  const [float, setFloat] = useState<{ host: HTMLElement; left: number; top: number; width: number; height: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const floatEl = useRef<HTMLDivElement>(null);
  const stop = () => { if (timer.current !== undefined) clearTimeout(timer.current); timer.current = undefined; };
  useEffect(() => stop, []);
  // After a press the pill does not float until the pointer has left it (the person has seen the name and may go on to its close
  // mark), and a pointer on the close mark itself never starts one: the copy would cover the mark under the pointer.
  const pressed = useRef(false);
  const onClosePart = (t: EventTarget | null) => t instanceof Element && t.closest(".cl-tab__close") !== null;
  // Where the pointer was last. A mark that was not drawn yet when the pointer came is not what that pointer's events name, so a copy about
  // to show asks the place itself.
  const at = useRef({ x: 0, y: 0 });
  const onClosePlace = () => {
    const r = pill.current?.querySelector(".cl-tab__close")?.getBoundingClientRect();
    return r !== undefined && r.width > 0 && at.current.x >= r.left && at.current.x <= r.right && at.current.y >= r.top && at.current.y <= r.bottom;
  };
  const show = (e?: { target: EventTarget | null }) => {
    stop();
    if (!(cut || compact) || pressed.current || onClosePart(e?.target ?? null)) return;
    timer.current = setTimeout(() => {
      const el = pill.current;
      const host = (el?.closest(".cl-window") as HTMLElement | null) ?? null;
      if (el === null || host === null || onClosePlace()) return;
      const r = el.getBoundingClientRect();
      const h = host.getBoundingClientRect();
      setFloat({ host, left: r.left - h.left, top: r.top - h.top, width: r.width, height: r.height });
    }, TAB_FLOAT_DELAY_MS);
  };
  const hide = (to: EventTarget | null) => {
    stop();
    if (!(to instanceof Node && (floatEl.current?.contains(to) || pill.current?.contains(to)))) pressed.current = false;
    if (to instanceof Node && (floatEl.current?.contains(to) || pill.current?.contains(to))) return;
    setFloat(null);
  };
  // A copy that would run past the window's right edge moves left by as much (it still covers its own pill's start).
  const [shift, setShift] = useState(0);
  useLayoutEffect(() => {
    if (float === null || floatEl.current === null) { setShift(0); return; }
    const room = float.host.getBoundingClientRect().width - 8;
    const w = floatEl.current.getBoundingClientRect().width;
    setShift(Math.min(0, room - (float.left + w)));
  }, [float]);
  // A neighbour the copy covers only in part draws nothing while it floats (its box stays, so the row never moves): no half a name or a
  // close mark peeks out past the copy's edge.
  useLayoutEffect(() => {
    const el = pill.current;
    if (float === null || floatEl.current === null || el === null || el.parentElement === null) return;
    const f = floatEl.current.getBoundingClientRect();
    const covered = [...el.parentElement.children].filter((n): n is HTMLElement => n !== el && n instanceof HTMLElement && n.hasAttribute("data-pill")).filter((n) => {
      const r = n.getBoundingClientRect();
      return r.width > 0 && r.left < f.right - 0.5 && r.right > f.left + 0.5;
    });
    for (const n of covered) n.setAttribute("data-covered", "");
    return () => { for (const n of covered) n.removeAttribute("data-covered"); };
  }, [float, shift]);
  const cls = (session: string, own: string) => (panel ? `${session} ${own}` : session);
  const titled = !compact;
  return (
    <div
      {...outer}
      ref={pill}
      className={cls("cl-tab", "cl-panel-tabs__tab")}
      role="presentation"
      data-pill=""
      {...(panel ? { "data-active": selected || undefined } : { "data-selected": selected || undefined })}
      data-compact={compact || undefined}
      data-floating={float !== null || undefined}
      onPointerEnter={(e) => { at.current = { x: e.clientX, y: e.clientY }; show(e); }}
      onPointerMove={(e) => { at.current = { x: e.clientX, y: e.clientY }; if (onClosePart(e.target)) stop(); }}
      onPointerDown={() => { pressed.current = true; stop(); }}
      onPointerLeave={(e) => hide(e.relatedTarget)}
      // A middle press closes the tab, in either row (its press-and-drag scroll mode is not wanted on a tab).
      onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }}
      onAuxClick={(e) => { if (e.button === 1 && onClose !== undefined) { e.preventDefault(); setFloat(null); onClose(); } }}
    >
      <button type="button" role="tab" className={cls("cl-tab__main", "cl-panel-tabs__select")} aria-selected={selected} aria-label={compact || lead === undefined ? title : undefined} tabIndex={tabIndex} title={title} onClick={onSelect} onKeyDown={onKeyDown}>
        {lead}
        {icon}
        {titled && <Name title={title} others={others} className={cls("cl-tab__title", "cl-panel-tabs__title")} onCut={setCut} />}
        {mark}
      </button>
      {onClose !== undefined && (
        <button type="button" className={cls("cl-tab__close", "cl-panel-tabs__close")} aria-label={closeLabel} title={closeLabel} onClick={onClose}>
          <IconTabClose />
        </button>
      )}
      {float !== null &&
        createPortal(
          <div
            ref={floatEl}
            className="cl-tab cl-tab-float"
            data-pill-float={row}
            data-on={selected || undefined}
            aria-hidden="true"
            style={{ left: `${float.left + shift}px`, top: `${float.top}px`, minWidth: `${float.width}px`, height: `${float.height}px` }}
            onPointerLeave={(e) => hide(e.relatedTarget)}
          >
            <button type="button" className="cl-tab__main" tabIndex={-1} onClick={() => { pressed.current = true; setFloat(null); onSelect(); }}>
              {lead}
              {icon}
              <Name title={title} others={[]} className="cl-tab__title" />
              {mark}
            </button>
            {onClose !== undefined && (
              <button type="button" className="cl-tab__close" tabIndex={-1} onClick={() => { setFloat(null); onClose(); }}>
                <IconTabClose />
              </button>
            )}
          </div>,
          float.host,
        )}
    </div>
  );
}
