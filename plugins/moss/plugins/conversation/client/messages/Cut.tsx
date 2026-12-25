// A long body cut at a height: its first part, fading at the foot, and "Show more" for the rest.
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { S } from "../strings";

export function Cut({ height, whole: first = false, children, foot }: {
  /** How much shows before "Show more", in points. */
  height: number;
  /** All of it at first. */
  whole?: boolean;
  children: ReactNode;
  /** Beside "Show more": what else there is to do or to say. */
  foot?: ReactNode;
}) {
  const [whole, setWhole] = useState(first);
  const [long, setLong] = useState(false);
  const id = useId();
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    const measure = () => setLong(el.scrollHeight > height + 1);
    measure();
    if (typeof ResizeObserver !== "function") return;
    // The words' own box, whose height changes with its width; the box around it is cut and would never say so.
    const watch = new ResizeObserver(measure);
    for (const part of el.children) watch.observe(part);
    return () => watch.disconnect();
  }, [height]);
  const cut = long && !whole;
  return (
    <>
      <div className="cl-conv-cut" id={id} ref={body} style={cut ? { maxHeight: height } : undefined} data-cut={cut || undefined}>{children}</div>
      {cut && <div className="cl-conv-cut__fade" aria-hidden="true" />}
      {(long || foot != null) && (
        <div className="cl-conv-cut__foot">
          {long && <button type="button" className="cl-conv-link-button" aria-expanded={whole} aria-controls={id} onClick={() => setWhole((w) => !w)}>{whole ? S.showLess : S.showMore}</button>}
          {foot}
        </div>
      )}
    </>
  );
}
