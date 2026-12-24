import { useEffect, useRef, useState } from "react";
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { bridge, shortTime } from "./bridge";
import { NOTICE_WORDS, type MossView } from "../shared/view";

/** The bell at a conversation's top right: how much waits, and what the engine has to say. */
export function Bell({ notices, waiting }: { notices?: MossView["notices"]; waiting: number }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const count = waiting + (notices?.unseen ?? 0);
  useEffect(() => { if (open && (notices?.unseen ?? 0) > 0) void bridge().noticesSeen(); }, [open, notices?.unseen]);
  useEffect(() => {
    if (!open) return;
    // Escape closes this alone: it doesn't also stop the bot's turn.
    const away = (e: Event): void => {
      if (e instanceof KeyboardEvent ? e.key !== "Escape" : box.current?.contains(e.target as Node)) return;
      if (e instanceof KeyboardEvent) { e.preventDefault(); e.stopPropagation(); }
      setOpen(false);
    };
    window.addEventListener("pointerdown", away);
    window.addEventListener("keydown", away, true);
    return () => { window.removeEventListener("pointerdown", away); window.removeEventListener("keydown", away, true); };
  }, [open]);
  return (
    <div className="bell" ref={box}>
      <button type="button" className="round-button" aria-label={count > 0 ? `${count} need you` : "Notices"} title="Notices" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <MossIcon name="bell" size={22} />
        {count > 0 ? <span className="bell__count" aria-hidden="true">{count > 50 ? "+" : count}</span> : null}
      </button>
      {open ? (
        <section className="bell__list" aria-label={NOTICE_WORDS.title}>
          <h2>{NOTICE_WORDS.title}</h2>
          {notices === undefined || notices.items.length === 0 ? <p>Nothing new.</p>
            : <ul>{notices.items.map((n) => <li key={n.id}><p>{n.text}</p><small>{[n.where, shortTime(n.at)].filter(Boolean).join(" · ")}</small></li>)}</ul>}
        </section>
      ) : null}
    </div>
  );
}
