// The engine's notices (§3.1 "the engine has things to tell the person that are neither a card nor a message"): one quiet row
// at the bottom of the list, with a dot on its bell while some are unseen (how many is in its tooltip and read aloud). It opens a short list over the list column: each notice's
// sentence, where it is about and when, a way to dismiss it, and one to dismiss all. Opening the list marks them seen. Plain
// and neutral like the rest of the window: no colour of its own, never raw data; every word is drawn as text.
import { MossIcon, toldWords } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useState } from "react";
import { bridge, shortTime } from "../bridge";
import { NOTICE_WORDS, type MossView } from "../../shared/view";

export function ReviewFolder({ id, className }: { id: string; className: string }) {
  const [state, setState] = useState<"ready" | "waiting" | "failed">("ready");
  const ask = async () => {
    setState("waiting");
    const ok = await bridge().reviewFolder(id).catch(() => false);
    setState(ok ? "ready" : "failed");
  };
  return <>
    <button type="button" className={className} data-review-folder disabled={state === "waiting"} onClick={() => void ask()}>
      {state === "waiting" ? NOTICE_WORDS.reviewing : NOTICE_WORDS.reviewFolder}
    </button>
    {state === "failed" && <p role="status" className="notices__meta">{NOTICE_WORDS.reviewFailed}</p>}
  </>;
}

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
  const said = unseen > 0 ? `${NOTICE_WORDS.row}, ${NOTICE_WORDS.unseen.replace("{}", String(unseen))}` : NOTICE_WORDS.row;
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
                <p className="notices__text">{toldWords(n.told?.text, n.text, n.warning)}</p>
                <p className="notices__meta">
                  {[n.where, n.count > 1 ? NOTICE_WORDS.repeats.replace("{}", String(n.count)) : undefined, n.more !== undefined ? NOTICE_WORDS.more.replace("{}", String(n.more)) : undefined, shortTime(n.at)].filter((x) => x !== undefined && x !== "").join(" · ")}
                </p>
                {n.reviewFolder && <ReviewFolder id={n.id} className="text-button" />}
                <button type="button" className="notices__x" aria-label={NOTICE_WORDS.dismiss} title={NOTICE_WORDS.dismiss} data-notice-dismiss onClick={() => void bridge().noticesDismiss(n.id)}>
                  <MossIcon name="close" size={12} />
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <button type="button" className={`nav-item${open ? " is-on" : ""}`} aria-label={said} title={unseen > 0 ? said : undefined} aria-expanded={open} onClick={() => setOpen((o) => !o)} data-notices-row>
        <span className="notices__bell" data-new={unseen > 0 || undefined}><MossIcon name="bell" size={17} /></span>
        {NOTICE_WORDS.row}
      </button>
    </div>
  );
}
