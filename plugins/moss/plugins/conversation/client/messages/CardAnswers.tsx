// The answers of a permission card: "Add note", Deny, and "Allow once" as one split button, whose arrow opens the other ways to say yes. Every answer
// is a sealed button the app draws and takes (the menu's rows too); the arrow, the menu's ground and the note's line are this view's.
import { Answer, AnswerChoice, AnswerSplit, useAnswerKey } from "@waifucave/moss-plugin-sdk/answers";
import { CardApprove, CardDeny, useCardAnswer } from "@waifucave/moss-plugin-sdk/ui";
import { useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { noteOn, writeNote } from "../card-notes";
import { S } from "../strings";
import type { ApprovalItem, ApprovalOption } from "../types";

/** How long after the note came a press beside it is taken as meant for it. */
export const NOTE_SETTLES_MS = 1_000;

export function CardAnswers({ item, session, first, folded, lead, more, onMore }: {
  item: ApprovalItem;
  session: string;
  /** The first of the conversation's waiting cards: the one the key answers. */
  first: boolean;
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
  // What they had written is there again when the card is drawn anew (they looked at another session meanwhile): it still goes with their answer.
  const [note, setNote] = useState(() => noteOn(session, item.cardId));
  const [noting, setNoting] = useState(note !== "");
  const [kept, setKept] = useState(true);
  const box = useRef<HTMLDivElement>(null);
  const noteField = useRef<HTMLTextAreaElement>(null);
  const keyed = first && answer.press !== undefined;
  // This only tells the app that the person pressed the key here. The app goes by the press it saw itself, and the sealed button by its own checks.
  useAnswerKey(box, keyed, () => void answer.press?.().catch(() => false), ".cl-conv-approval");
  // The cursor stands in the note as it is first drawn, and nothing is scrolled for it: it stands where it came, and the card brings itself into view.
  const opened = useRef(-Infinity);
  useLayoutEffect(() => { if (noting && opened.current > 0) noteField.current?.focus({ preventScroll: true }); }, [noting]);
  /** A press beside the note just after it came (it was aimed at the note, or at the button that opened it) doesn't take the cursor out of it. */
  const stay = (field: HTMLTextAreaElement, to: EventTarget | null) => {
    if (performance.now() - opened.current > NOTE_SETTLES_MS || (to !== null && !(to instanceof Node && to.contains(field)))) return;
    setTimeout(() => {
      const at = document.activeElement;
      if (field.isConnected && (at === null || at.contains(field) || at.matches('iframe[data-moss-sealed^="field:"]'))) field.focus({ preventScroll: true });
    });
  };

  const write = (text: string) => {
    setNote(text);
    writeNote(session, item, text);
    // Whether the app has these words, said under them when it hasn't: an answer would go without them.
    void answer.note?.(text).then((has) => has !== false, () => false).then((has) => setKept(has || text.trim() === ""));
  };
  // The menu lies over what is under the card where that is only the window's own (the message box); where another card stands there, it opens in the
  // card itself: nothing ever lies over a card's sealed words or buttons.
  const clear = () => (box.current?.closest(".cl-conv__stack > *")?.nextElementSibling ?? null) === null;
  const plain = (o: ApprovalOption) => <span key={o.id} className="cl-conv-approval__button" data-kind={o.kind}>{o.kind === "approve" ? <CardApprove option={o.id} look="compact" /> : <CardDeny option={o.id} look="compact" />}</span>;
  // Answers of a kind this view has no place for (a second yes that isn't remembered) stand as buttons of their own.
  const others = options.filter((o) => o.kind === "approve" && o !== once && o !== always);
  return (
    <>
      {noting && !folded && (
        <textarea ref={noteField} className="cl-conv-approval__note" rows={1} maxLength={4_000} value={note} placeholder={S.approvalNoteHint} aria-label={S.approvalNote} onChange={(e) => write(e.target.value)} onBlur={(e) => stay(e.currentTarget, e.relatedTarget)}
          onKeyDown={(e) => { if (e.key === "Escape" && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.stopPropagation(); write(""); setNoting(false); } }} />
      )}
      {noting && !folded && !kept && <p className="cl-conv-approval__note-lost" role="alert">{S.approvalNoteNotKept}</p>}
      <div ref={box} className="cl-conv-approval__buttons" data-answer-key={keyed || undefined}>
        {lead}
        <span className="cl-conv-approval__answers">
          {!folded && !noting && answer.note !== undefined && <Answer onPress={() => { opened.current = performance.now(); setNoting(true); }}>{S.approvalAddNote}</Answer>}
          {denies.length > 0 ? denies.map(plain) : options.length === 0 ? <span className="cl-conv-approval__button" data-kind="deny"><CardDeny look="compact" /></span> : null}
          {others.map(plain)}
          {once === undefined ? (options.length === 0 ? <span className="cl-conv-approval__button" data-kind="approve"><CardApprove look="compact" /></span> : always !== undefined ? plain(always) : null) : folded ? plain(once) : (
            <AnswerSplit label={S.approvalOtherWays} clear={clear} menu={(close) => (
              <>
                {always !== undefined && <span className="cl-conv-approval__choice"><CardApprove option={always.id} look="row" /></span>}
                <span className="cl-conv-approval__choice"><CardApprove option={once.id} look="next" /></span>
                {more && <AnswerChoice onPress={() => { close(); onMore(); }}>{S.approvalShowAllShort}</AnswerChoice>}
              </>
            )}>
              <span className="cl-conv-approval__button" data-kind="approve"><CardApprove key={keyed ? "key" : "split"} option={once.id} look={keyed ? "key" : "split"} /></span>
            </AnswerSplit>
          )}
        </span>
      </div>
    </>
  );
}
