// What other sessions wait for, under the box of the page that starts one (the look reference of 2026-12-22): a line each, saying which
// session, and a button that opens its request there. The request is the one the session's own conversation shows: the same sealed frames
// and the same choices, answered once and gone in both. The shell draws it because the shell may place cards; the page only gives the
// place (`belowRef`), which this is drawn into. A question is answered in its session: its button goes there.
import type { CardMeta } from "@waifucave/moss-plugin-sdk";
import { Card, CardApprove, CardDeny, CardField, FadingText, MossIcon, useTokens } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { S, titleOfSession } from "./strings";

/** One session that waits: its requests in the order they came, and its open questions. */
export interface WaitingSession {
  id: string;
  title: string;
  cards: readonly CardMeta[];
  questions: number;
}

/** At most this many lines; the sidebar marks every session that waits. */
export const WAITING_LINES = 3;

/** A request this line can show whole: a tool's call. Any other (a plugin's OK with its boxes, a change) is read in its session. */
export const opensHere = (c: CardMeta | undefined): boolean => c !== undefined && (c.kind === "tool" || c.kind === "agent-permission");

/** The sessions that wait, without the ones on show; the oldest request first. */
export function waitingSessions(sessions: readonly { id: string; title?: string; chat?: unknown; kind?: string; archived?: boolean; needsYou?: { cards: number; questions: number } }[], cards: readonly CardMeta[], showing: ReadonlySet<string>): WaitingSession[] {
  const out = sessions.filter((s) => s.kind === "coding" && s.archived !== true && !showing.has(s.id)).map((s) => ({
    id: s.id, title: titleOfSession(s), cards: cards.filter((c) => c.session === s.id), questions: s.needsYou?.questions ?? 0,
  })).filter((s) => s.cards.length > 0 || s.questions > 0);
  const since = (s: WaitingSession) => s.cards[0]?.issuedAt ?? Number.MAX_SAFE_INTEGER;
  return out.sort((a, b) => since(a) - since(b));
}

/** What the cross puts away: these requests, never the ones that come after them. */
const keyOf = (s: WaitingSession): string => s.cards.length > 0 ? s.cards.map((c) => c.id).join(" ") : `${s.id} ${s.questions}`;

const Field = ({ name }: { name: Parameters<typeof CardField>[0]["name"] }) => <div className="cl-waiting__field" data-slot={name}><CardField name={name} /></div>;

/** The card is lifted off the page, as in the look reference: its command stands on the page's own ground, and in the dark its quiet button is a step
 *  lighter than on the page (a share of the words' own colour, which only a light one of six digits says plainly). */
export function liftedTokens(tokens: ReturnType<typeof useTokens>): ReturnType<typeof useTokens> {
  const words = tokens["card.text"], ground = tokens["color.surface"];
  return {
    ...Object.fromEntries(Object.entries(tokens).filter(([name]) => name.startsWith("card."))),
    ...(ground === undefined ? {} : { "card.code.background": ground }),
    ...(typeof words === "string" && /^#[c-f][0-9a-f]{5}$/i.test(words) ? { "card.deny.background": `${words}29` } : {}),
  };
}

/** The request's own choices: a no and the one-time yes; what else can be allowed is on its card in the session. One about an app has them in the
 *  engine's order, the rest behind "More options". */
function Choices({ card, lead }: { card: CardMeta; lead: ReactElement }) {
  const [more, setMore] = useState(false);
  const rank = (o: CardMeta["options"][number]) => (card.access !== undefined ? 0 : o.kind === "deny" ? 0 : o.remember === "always" ? 1 : 2);
  const row = (options: CardMeta["options"]) => [...options].sort((a, b) => rank(a) - rank(b)).map((o) => (
    <span key={o.id} className="cl-waiting__choice">{o.kind === "approve" ? <CardApprove option={o.id} look="compact" /> : <CardDeny option={o.id} look="compact" />}</span>
  ));
  const held = card.options.filter((o) => o.more);
  const once = card.access === undefined && card.options.some((o) => o.kind === "approve" && o.remember !== "always");
  const shown = card.options.filter((o) => !o.more && !(once && o.remember === "always"));
  return (
    <>
      <div className="cl-waiting__choices">
        {lead}
        {held.length > 0 && <button type="button" className="cl-waiting__plain" aria-expanded={more} onClick={() => setMore((v) => !v)}>{S.moreOptions}</button>}
        <span className="cl-waiting__push" />
        {row(shown)}
      </div>
      {more && <div className="cl-waiting__choices"><span className="cl-waiting__push" />{row(held)}</div>}
    </>
  );
}

export function Waiting({ sessions, open, onOpen, onSession }: {
  sessions: readonly WaitingSession[];
  /** The session whose request stands open. */
  open: string | undefined;
  onOpen: (id: string | undefined) => void;
  onSession: (id: string) => void;
}) {
  const [away, setAway] = useState<ReadonlySet<string>>(new Set());
  const root = useRef<HTMLDivElement>(null);
  const tokens = useTokens();
  const lifted = useMemo(() => liftedTokens(tokens), [tokens]);
  const lines = sessions.filter((s) => !away.has(keyOf(s))).slice(0, WAITING_LINES);
  const shown = lines.find((s) => s.id === open && opensHere(s.cards[0]));
  // Answered, put away or taken back: nothing stands open any more.
  useEffect(() => { if (open !== undefined && shown === undefined) onOpen(undefined); }, [open, shown, onOpen]);
  // A press or the focus anywhere else folds it, so a menu of the page never lies over a request.
  useEffect(() => {
    if (shown === undefined) return;
    const elsewhere = (e: Event) => { if (e.target instanceof Node && !root.current?.contains(e.target)) onOpen(undefined); };
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); onOpen(undefined); root.current?.querySelector<HTMLElement>("[aria-expanded=true]")?.focus(); } };
    document.addEventListener("pointerdown", elsewhere, true);
    document.addEventListener("focusin", elsewhere, true);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", elsewhere, true);
      document.removeEventListener("focusin", elsewhere, true);
      document.removeEventListener("keydown", escape);
    };
  }, [shown === undefined, onOpen]);
  if (lines.length === 0) return null;
  return (
    <div className="cl-waiting" ref={root} role="group" aria-label={S.waitingSessions}>
      {lines.map((s) => {
        const card = s.cards[0];
        const here = opensHere(card);
        const isOpen = shown?.id === s.id;
        const goes = <button type="button" className="cl-waiting__plain" onClick={() => onSession(s.id)}>{S.openSession}</button>;
        return (
          <div key={s.id} className="cl-waiting__one">
            <div className="cl-waiting__line">
              <MossIcon name="message" size={16} />
              <span className="cl-waiting__what"><span className="cl-waiting__word">{S.waiting}</span> <FadingText className="cl-waiting__title" text={s.title} /></span>
              <button type="button" className="cl-waiting__open" aria-label={`${card !== undefined ? S.needsPermission : S.asksQuestion}: ${s.title}`} {...(here ? { "aria-expanded": isOpen } : {})}
                onClick={() => (here ? onOpen(isOpen ? undefined : s.id) : onSession(s.id))}>
                {card !== undefined ? S.needsPermission : S.asksQuestion}
                <MossIcon name={here ? "chevron-down" : "chevron-right"} size={12} />
              </button>
              <button type="button" className="cl-waiting__away" aria-label={S.putAway(s.title)} title={S.putAwayHint} onClick={() => setAway((was) => new Set([...was, keyOf(s)]))}><MossIcon name="close" size={14} /></button>
            </div>
            {isOpen && card !== undefined && (
              <Card key={card.id} id={card.id} tokens={lifted} className="cl-waiting__card">
                {card.access !== undefined ? <Field name="summary" /> : (
                  <>
                    {card.kind === "tool" || card.kind === "agent-permission" ? <Field name="summary" /> : <><Field name="title" /><Field name="computer" /></>}
                    <Field name="step" />
                    <Field name="reason" />
                    <Field name="risk" />
                    <Field name="preview" />
                    {card.expiresAt !== null ? <Field name="expires" /> : null}
                  </>
                )}
                <Choices card={card} lead={goes} />
              </Card>
            )}
          </div>
        );
      })}
    </div>
  );
}
