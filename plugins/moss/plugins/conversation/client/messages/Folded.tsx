// A long message from another session, folded to one quiet row: who it is from, and a chevron. Open, it shows its first part, fading at
// the foot, and "Show more" for the rest. Its body is drawn only while it is open.
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { IconChevron } from "../icons";
import { S } from "../strings";

/** How much of an open message shows before "Show more", in points. */
export const OPEN_HEIGHT = 240;

export function Folded({ title, facts, label, children, foot, defaultOpen = false }: {
  /** The row's words. */
  title: ReactNode;
  /** Quiet facts in the row's tooltip and under the open message (when, where, what kind). */
  facts?: string;
  label?: string;
  children: ReactNode;
  /** Under the open message, beside "Show more": what can be done with it. */
  foot?: ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [whole, setWhole] = useState(false);
  const [long, setLong] = useState(false);
  const id = useId();
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = body.current;
    if (!open || !el) return;
    const measure = () => setLong(el.scrollHeight > OPEN_HEIGHT + 1);
    measure();
    if (typeof ResizeObserver !== "function") return;
    // The message's own column, whose height changes with its width; the box around it is cut and would never say so.
    const watch = new ResizeObserver(measure);
    for (const part of el.children) watch.observe(part);
    return () => watch.disconnect();
  }, [open]);
  const cut = long && !whole;
  return (
    <div className="cl-conv-folded" data-open={open || undefined}>
      <button type="button" className="cl-conv-folded__row" aria-expanded={open} aria-controls={open ? id : undefined} aria-label={label} title={facts} onClick={() => setOpen((o) => !o)}>
        <span className="cl-conv-folded__title">{title}</span>
        <span className="cl-conv-chevron" aria-hidden="true"><IconChevron /></span>
      </button>
      {open && (
        <>
          <div className="cl-conv-folded__body" id={id} ref={body} data-cut={cut || undefined}>{children}</div>
          {cut && <div className="cl-conv-folded__fade" aria-hidden="true" />}
          {(long || foot !== undefined || facts !== undefined) && (
            <div className="cl-conv-folded__foot">
              {long && <button type="button" className="cl-conv-link-button" aria-expanded={whole} aria-controls={id} onClick={() => setWhole((w) => !w)}>{whole ? S.showLess : S.showMore}</button>}
              {foot}
              {facts !== undefined && <span className="cl-conv-folded__facts">{facts}</span>}
            </div>
          )}
        </>
      )}
    </div>
  );
}
