// A divider between two of the window's areas (the sidebar and the conversation, the conversation and the side panel) is a drag
// handle: a vertical `separator` straddling the line (docs/brand.md, "the handle"). Hovering it shows a circle at the pointer's height
// that follows it up and down, holding two chevrons (one pointing each way), and highlights the whole line, from the window's top edge
// to its bottom; pressing and dragging resizes, as do the arrow keys (Shift for a bigger step) with the keyboard focus on it, and a
// double click puts the default back. The lines between tabs are separators only: they draw no handle.
//
// The handle only reports: the width it asks for (already held to `min`..`max`), and when a drag or key press ends. Whoever owns the
// width keeps it (`PanelResize`, `SidebarResize`).
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";

/** An arrow key moves the edge this far, and with Shift this far. */
export const DIVIDER_STEP = 16;
export const DIVIDER_STEP_BIG = 64;

export const clampWidth = (px: number, min: number, max: number): number => Math.round(Math.min(max, Math.max(min, px)));

export interface DividerProps {
  /** Which divider: `sidebar` or `panel` (the gallery and the rows find it by this). */
  which: "sidebar" | "panel";
  /** The handle's own class, beside `cl-divider` (`cl-panel-resizer`, `cl-sidebar-resizer`). */
  className: string;
  label: string;
  /** The width the area is drawn at now, and its limits. */
  now: number;
  min: number;
  max: number;
  /** 1: the pointer moving right makes the area wider (the sidebar, on the left); -1: moving left does (a panel on the right). */
  grows: 1 | -1;
  /** The area's drawn width when a press or key starts. */
  from: () => number;
  /** A drag or key press started. */
  onStart: () => void;
  /** The width asked for, held to the limits: drawn at once. */
  onMove: (px: number) => void;
  /** The drag or key press ended: `moved` says whether anything changed (a press with no move keeps nothing). */
  onEnd: (moved: boolean) => void;
  /** A double click: the default back. */
  onReset: () => void;
}

export function Divider({ which, className, label, now, min, max, grows, from, onStart, onMove, onEnd, onReset }: DividerProps) {
  const drag = useRef<{ x: number; from: number; moved: boolean } | null>(null);
  const pending = useRef(false);
  // The circle's height: where the pointer is on the line, in the handle's own coordinates (it spans the window's height).
  const [y, setY] = useState<number | undefined>(undefined);
  const [active, setActive] = useState(false);
  const follow = (e: ReactPointerEvent<HTMLDivElement>) => {
    const top = e.currentTarget.getBoundingClientRect().top;
    setY(Math.round(e.clientY - top));
  };
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    follow(e);
    drag.current = { x: e.clientX, from: from(), moved: false };
    setActive(true);
    onStart();
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // A pointer that is gone (the capture needs a live one): the drag still follows the events it gets.
    }
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    follow(e);
    const d = drag.current;
    if (!d) return;
    d.moved = true;
    onMove(clampWidth(d.from + grows * (e.clientX - d.x), min, max));
  };
  const end = () => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    setActive(false);
    onEnd(d.moved);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const step = e.shiftKey ? DIVIDER_STEP_BIG : DIVIDER_STEP;
    // The edge moves the way the arrow points.
    const right = e.key === "ArrowRight" ? 1 : -1;
    if (!pending.current) onStart();
    pending.current = true;
    onMove(clampWidth(from() + grows * right * step, min, max));
  };
  const release = () => {
    if (!pending.current) return;
    pending.current = false;
    onEnd(true);
  };
  return (
    <div
      className={`cl-divider ${className}`}
      data-divider={which}
      data-active={active || undefined}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={clampWidth(now, min, max)}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onPointerLeave={() => { if (!drag.current) setY(undefined); }}
      onKeyDown={onKeyDown}
      onKeyUp={(e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") release();
      }}
      onBlur={release}
      onDoubleClick={() => {
        drag.current = null;
        pending.current = false;
        setActive(false);
        onReset();
      }}
    >
      {y !== undefined && (
        <span className="cl-divider__knob" aria-hidden="true" style={{ top: `${y}px` }}>
          <ChevronLeft className="cl-divider__chevron" size={12} strokeWidth={2} aria-hidden="true" focusable="false" />
          <ChevronRight className="cl-divider__chevron" size={12} strokeWidth={2} aria-hidden="true" focusable="false" />
        </span>
      )}
    </div>
  );
}
