// A long message from another session, folded to one quiet row: who it is from, and a chevron. Open, it shows its first part (`Cut`).
// Its body is drawn only while it is open.
import { useId, useState, type ReactNode } from "react";
import { IconChevron } from "../icons";
import { Cut } from "./Cut";

/** How much of an open message shows before "Show more", in points. */
export const OPEN_HEIGHT = 240;

export function Folded({ title, facts, children, foot }: {
  /** The row's words. */
  title: ReactNode;
  /** Quiet facts in the row's tooltip and under the open message (when, where, what kind). */
  facts?: string;
  children: ReactNode;
  /** Under the open message, beside "Show more": what can be done with it. */
  foot?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="cl-conv-folded" data-open={open || undefined}>
      <button type="button" className="cl-conv-folded__row" aria-expanded={open} aria-controls={open ? id : undefined} title={facts} onClick={() => setOpen((o) => !o)}>
        <span className="cl-conv-folded__title">{title}</span>
        <span className="cl-conv-chevron" aria-hidden="true"><IconChevron /></span>
      </button>
      {open && (
        <div className="cl-conv-folded__body" id={id}>
          <Cut height={OPEN_HEIGHT} foot={<>{foot}{facts !== undefined && <span className="cl-conv-folded__facts">{facts}</span>}</>}>{children}</Cut>
        </div>
      )}
    </div>
  );
}
