// The engine's notices (§3.1 "the engine has things to tell the person that are neither a card nor a message"): one quiet row
// at the bottom of the list, with a count while some are unseen. It opens a short list over the list column: each notice's
// sentence, where it is about and when, a way to dismiss it, and one to dismiss all. Opening the list marks them seen. Plain
// and neutral like the rest of the window: no colour of its own, never raw data; every word is drawn as text.
import { useEffect, useState } from "react";
import { bridge, shortTime } from "../bridge";
import type { MossView } from "../../shared/view";

/** The row's words: one place for them. */
export const NOTICE_WORDS = {
  row: "Notices",
  title: "From MOSS",
  dismiss: "Dismiss",
  dismissAll: "Dismiss all",
  close: "Close",
  repeats: "said {} times",
} as const;

export function Notices(props: { notices: NonNullable<MossView["notices"]> }) {
  const [open, setOpen] = useState(false);
  const { unseen, items } = props.notices;
  // Opening the list is looking at it: what is in it counts as seen (also what arrives while it is open).
  useEffect(() => {
    if (open && unseen > 0) void bridge().noticesSeen();
  }, [open, unseen]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  // Nothing left to show: the list closes by itself.
  useEffect(() => { if (open && items.length === 0) setOpen(false); }, [open, items.length]);
  return (
    <div className="notices" data-notices>
      {open ? (
        <section className="notices__list" aria-label={NOTICE_WORDS.title} data-notices-list>
          <header className="notices__head">
            <h2>{NOTICE_WORDS.title}</h2>
            <button type="button" className="text-button" data-notices-dismiss-all onClick={() => void bridge().noticesDismiss()}>{NOTICE_WORDS.dismissAll}</button>
          </header>
          <ul>
            {items.map((n) => (
              <li key={n.id} className="notices__item" data-notice-id={n.id}>
                <p className="notices__text">{n.text}</p>
                <p className="notices__meta">
                  {[n.where, n.count > 1 ? NOTICE_WORDS.repeats.replace("{}", String(n.count)) : undefined, shortTime(n.at)].filter((x) => x !== undefined && x !== "").join(" · ")}
                </p>
                <button type="button" className="notices__x" aria-label={NOTICE_WORDS.dismiss} title={NOTICE_WORDS.dismiss} data-notice-dismiss onClick={() => void bridge().noticesDismiss(n.id)}>
                  <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <button type="button" className={`nav-item${open ? " is-on" : ""}`} aria-expanded={open} onClick={() => setOpen((o) => !o)} data-notices-row>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 11.5V7a5 5 0 0 1 10 0v4.5l1 1H2z" /><path d="M6.5 14h3" /></svg>
        {NOTICE_WORDS.row}
        {unseen > 0 ? <span className="notices__count" aria-label={`${unseen} unseen`} data-notices-count>{unseen}</span> : null}
      </button>
    </div>
  );
}
