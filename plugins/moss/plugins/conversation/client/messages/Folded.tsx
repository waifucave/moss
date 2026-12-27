// A long message from another session, folded to one quiet row: who it is from (its name leads there), and a chevron. Open, it shows its first part (`Cut`).
// Its body is drawn only while it is open.
import { useId, useLayoutEffect, useState, type ReactNode } from "react";
import { IconChevron } from "../icons";
import { S } from "../strings";
import { Cut } from "./Cut";

/** How much of an open message shows before "Show more", in points. */
export const OPEN_HEIGHT = 240;

export function Folded({ title, shownTitle, name, after, facts, found, children, foot }: {
  /** The row's words, before the name if there is one. */
  title: string;
  /** The same words with styling. The button keeps the full plain title even if a long name is clipped. */
  shownTitle?: ReactNode;
  /** Whose row it is; `onOpen`: a press on the name goes there. */
  name?: { text: string; onOpen?: () => void };
  /** Words after the name. */
  after?: string;
  /** Quiet facts in the row's tooltip and under the open message (when, where, what kind). */
  facts?: string;
  /** The search found something in it: it opens, whole, once for each asking. */
  found?: number;
  children: ReactNode;
  /** Under the open message, beside "Show more": what can be done with it. */
  foot?: ReactNode;
}) {
  const [open, setOpen] = useState(found !== undefined);
  useLayoutEffect(() => { if (found !== undefined) setOpen(true); }, [found]);
  const id = useId();
  return (
    <div className="cl-conv-folded" data-open={open || undefined}>
      <div className="cl-conv-folded__row" title={facts}>
        {/* The whole row folds and unfolds; the name alone, above it, goes where it says. */}
        <button type="button" className="cl-conv-folded__toggle" aria-expanded={open} aria-controls={open ? id : undefined} aria-label={[title, name?.text, after].filter(Boolean).join(" ")} onClick={() => setOpen((o) => !o)} />
        <span className="cl-conv-folded__title" aria-hidden="true">{shownTitle ?? title}</span>
        {name !== undefined && (name.onOpen !== undefined
          ? <button type="button" className="cl-conv-folded__name" data-link="" aria-label={S.openNamed(name.text)} onClick={name.onOpen}><bdi>{name.text}</bdi></button>
          : <bdi className="cl-conv-folded__name" aria-hidden="true">{name.text}</bdi>)}
        {after !== undefined && <span className="cl-conv-folded__after" aria-hidden="true">{after}</span>}
        <span className="cl-conv-chevron" aria-hidden="true"><IconChevron /></span>
      </div>
      {open && (
        <div className="cl-conv-folded__body" id={id}>
          <Cut height={OPEN_HEIGHT} whole={found !== undefined} foot={<>{foot}{facts !== undefined && <span className="cl-conv-folded__facts">{facts}</span>}</>}>{children}</Cut>
        </div>
      )}
    </div>
  );
}
