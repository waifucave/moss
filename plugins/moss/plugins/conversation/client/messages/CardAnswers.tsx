// The answers of a permission card: "Add note", Deny, and "Allow once" as one split button, whose arrow opens the other ways to say yes. Every answer
// is a sealed button the app draws and takes (the menu's rows too); the arrow, the menu's ground and the note's line are this view's.
import { CardApprove, CardDeny, MossIcon, useApprovals, useCardAnswer } from "@waifucave/moss-plugin-sdk/ui";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { createPortal } from "react-dom";
import { S } from "../strings";
import type { ApprovalItem, ApprovalOption } from "../types";

/** Between the button and its menu, and the menu and the window's edge. */
const GAP = 6;
const EDGE = 6;

/** Whether this card is the one the key answers: the first that waits in its session. */
function useFirst(cardId: string, session: string): boolean {
  const first = useApprovals().cards.find((c) => (c.session ?? "") === session && (c.kind === "tool" || c.kind === "agent-permission") && c.access === undefined);
  return first?.id === cardId;
}

/** Whether what is typed belongs to another place: the message box with words in it, or any field but this card's own note. */
function typedElsewhere(at: Element | null, note: Element | null): boolean {
  if (!(at instanceof HTMLElement) || at === note) return false;
  if (at.isContentEditable || at instanceof HTMLInputElement || at instanceof HTMLSelectElement) return true;
  if (!(at instanceof HTMLTextAreaElement)) return at instanceof HTMLIFrameElement;
  return at.closest(".cl-composer") === null || at.value !== "";
}

/** Whether the conversation this card stands in is the one in front: the only one with a card the key answers, or the one the person is in. */
function inFront(el: HTMLElement): boolean {
  const all = [...document.querySelectorAll<HTMLElement>("[data-card-key]")].filter((x) => x.getClientRects().length > 0);
  if (all.length < 2) return true;
  const pane = el.closest(".cl-agent-tab, .cl-window__side");
  return pane !== null && pane.contains(document.activeElement);
}

export function CardAnswers({ item, session, folded, lead, more, onMore }: {
  item: ApprovalItem;
  session: string;
  /** Folded to its question, its subject and its plain answers. */
  folded: boolean;
  lead?: ReactElement | null;
  /** Everything the card holds can be opened from the menu (it isn't offered beside the buttons). */
  more: boolean;
  onMore(): void;
}) {
  const options = item.options ?? [];
  const once = options.find((o) => o.kind === "approve" && o.remember !== "always");
  const always = options.find((o) => o.kind === "approve" && o.remember === "always");
  const denies = options.filter((o) => o.kind === "deny");
  const answer = useCardAnswer(item.cardId);
  const first = useFirst(item.cardId, session);
  const [open, setOpen] = useState<"over" | "in" | undefined>(undefined);
  const [noting, setNoting] = useState(false);
  const [note, setNote] = useState("");
  const [at, setAt] = useState<{ top: number; right: number } | undefined>(undefined);
  const box = useRef<HTMLDivElement>(null);
  const split = useRef<HTMLSpanElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const noteField = useRef<HTMLTextAreaElement>(null);
  const menuId = useId();
  const keyed = first && answer.press !== undefined;

  // The key: this only tells the app that the person pressed it here. The app goes by the press it saw itself, and the sealed button by its own checks.
  useEffect(() => {
    if (!keyed) return;
    const mac = /mac/i.test(navigator.platform);
    const on = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || e.repeat || e.altKey || e.shiftKey || e.isComposing || e.defaultPrevented || (mac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey)) return;
      if (box.current === null || typedElsewhere(document.activeElement, noteField.current) || !inFront(box.current)) return;
      e.preventDefault();
      e.stopPropagation();
      void answer.press!().catch(() => false);
    };
    window.addEventListener("keydown", on, true);
    return () => window.removeEventListener("keydown", on, true);
  }, [keyed, answer]);

  const close = useCallback(() => setOpen(undefined), []);
  const toggle = () => {
    if (open !== undefined) return close();
    // Over what is under the card where that is only the window's own (the message box); where another card stands there, or the window ends, in the
    // card itself: nothing ever lies over a card's sealed words or buttons.
    const unit = box.current?.closest(".cl-conv__stack > *");
    const last = unit === null || unit === undefined || unit.nextElementSibling === null;
    const r = split.current?.getBoundingClientRect();
    setAt(r === undefined ? undefined : { top: r.bottom + GAP, right: Math.max(EDGE, document.documentElement.clientWidth - r.right) });
    setOpen(last && r !== undefined && r.bottom > 0 ? "over" : "in");
  };
  useLayoutEffect(() => {
    if (open !== "over") return;
    const fits = () => {
      const m = menu.current?.getBoundingClientRect(), r = split.current?.getBoundingClientRect();
      if (m === undefined || r === undefined) return;
      if (r.bottom + GAP + m.height > document.documentElement.clientHeight - EDGE) return setOpen("in");
      setAt((was) => (was !== undefined && Math.abs(was.top - r.bottom - GAP) < 0.5 ? was : { top: r.bottom + GAP, right: Math.max(EDGE, document.documentElement.clientWidth - r.right) }));
    };
    fits();
    const watch = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(fits);
    if (menu.current) watch?.observe(menu.current);
    if (box.current) watch?.observe(box.current);
    window.addEventListener("resize", fits);
    return () => { watch?.disconnect(); window.removeEventListener("resize", fits); };
  }, [open]);
  useEffect(() => {
    if (open === undefined) return;
    const away = (e: Event) => { const t = e.target as Node; if (menu.current?.contains(t) !== true && split.current?.contains(t) !== true) close(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("keydown", key, true);
    return () => { window.removeEventListener("pointerdown", away, true); window.removeEventListener("keydown", key, true); };
  }, [open, close]);
  useEffect(() => { if (noting) noteField.current?.focus(); }, [noting]);

  const write = (text: string) => { setNote(text); void answer.note?.(text).catch(() => undefined); };
  const rows = (
    <div ref={menu} id={menuId} className="cl-conv-approval__menu" data-place={open} role="group" aria-label={S.approvalOtherWays} style={open === "over" && at !== undefined ? { top: at.top, right: at.right } : undefined}>
      {always !== undefined && <span className="cl-conv-approval__choice"><CardApprove option={always.id} look="row" /></span>}
      {once !== undefined && <span className="cl-conv-approval__choice"><CardApprove option={once.id} look="next" /></span>}
      {more && <button type="button" className="cl-conv-approval__rest" onClick={() => { close(); onMore(); }}>{S.approvalShowAllShort}</button>}
    </div>
  );
  const plain = (o: ApprovalOption) => <span key={o.id} className="cl-conv-approval__button" data-kind={o.kind}>{o.kind === "approve" ? <CardApprove option={o.id} look="compact" /> : <CardDeny option={o.id} look="compact" />}</span>;
  // Answers of a kind this view has no place for (a second yes that isn't remembered) stand as buttons of their own.
  const others = options.filter((o) => o.kind === "approve" && o !== once && o !== always);
  return (
    <>
      {noting && !folded && (
        <textarea ref={noteField} className="cl-conv-approval__note" rows={1} maxLength={4_000} value={note} placeholder={S.approvalNoteHint} aria-label={S.approvalNote} onChange={(e) => write(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); write(""); setNoting(false); } }} />
      )}
      <div ref={box} className="cl-conv-approval__buttons" data-card-key={keyed || undefined}>
        {lead}
        <span className="cl-conv-approval__answers">
          {!folded && !noting && answer.note !== undefined && <button type="button" className="cl-conv-approval__add-note" onClick={() => setNoting(true)}>{S.approvalAddNote}</button>}
          {denies.length > 0 ? denies.map(plain) : options.length === 0 ? <span className="cl-conv-approval__button" data-kind="deny"><CardDeny look="compact" /></span> : null}
          {others.map(plain)}
          {once === undefined ? (options.length === 0 ? <span className="cl-conv-approval__button" data-kind="approve"><CardApprove look="compact" /></span> : always !== undefined ? plain(always) : null) : folded ? (
            <span className="cl-conv-approval__button" data-kind="approve"><CardApprove option={once.id} look="compact" /></span>
          ) : (
            <span ref={split} className="cl-conv-approval__split" data-open={open !== undefined || undefined}>
              <span className="cl-conv-approval__button" data-kind="approve"><CardApprove key={keyed ? "key" : "split"} option={once.id} look={keyed ? "key" : "split"} /></span>
              <button type="button" className="cl-conv-approval__arrow" aria-expanded={open !== undefined} aria-controls={open !== undefined ? menuId : undefined} aria-label={S.approvalOtherWays} title={S.approvalOtherWays} onClick={toggle}>
                <MossIcon name="chevron-down" size={14} />
              </button>
            </span>
          )}
        </span>
      </div>
      {open === "in" ? rows : open === "over" ? createPortal(rows, document.querySelector(".cl-window") ?? document.body) : null}
    </>
  );
}
