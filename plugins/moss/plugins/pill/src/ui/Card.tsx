// The pill grown into an ask (the Swift reference's `DispatchPillCardView`): a header (the amber kind glyph, who asks, and
// on the right where and how many wait), the body, and the answer row (a status line, then ✕ and ✓). An
// approval's and a link request's words and buttons are sealed parts the pill places but cannot read; a
// question's are the pill's own, one question at a time, and choosing never sends by itself.

import { FadingText } from "@waifucave/moss-plugin-sdk/ui";
import { useState, type ReactElement } from "react";
import { accessButtons, cardTrailing, questionAdvance, sealedButtons, type ApprovalCard, type LinkCard, type PillCard, type QuestionCard, type QuestionDraft } from "../model/cards";
import { t } from "../strings";
import { Glyph } from "./glyphs";
import { PILL_CARD_SOURCES, useCardTokens, useSealedKit } from "./sealed";

export interface SealedCardBodyProps {
  card: ApprovalCard | LinkCard;
  /** Asks waiting behind this one. */
  waiting?: number;
  /** Draw a button as if under the pointer (gallery). */
  hover?: "accept" | "refuse";
  /** Draw "More options" as if pressed (gallery). */
  open?: boolean;
}

export function SealedCardBody({ card, waiting = 0, hover, open = false }: SealedCardBodyProps): ReactElement {
  const kit = useSealedKit();
  // The frames take the pill's own tokens, resolved where this card sits.
  const { ref, tokens } = useCardTokens(PILL_CARD_SOURCES);
  const trailing = [card.computer, cardTrailing(0, 1, waiting)].filter(Boolean).join(" · ");
  const [all, setAll] = useState(open);
  // Whether an app may be used: the icon, the question and its note in one sealed frame, "Always allow", and the other answers one press away.
  if (card.kind === "approval" && card.access !== undefined) {
    const answers = accessButtons(card);
    const slot = (b: (typeof answers.shown)[number]): ReactElement => {
      const Button = b.approve ? kit.Approve : kit.Deny;
      return (
        <span key={b.option} className="clp-slot" data-role={b.approve ? "accept" : "refuse"} data-look={b.look}>
          <Button option={b.option} look={b.look} size={30} />
        </span>
      );
    };
    return (
      <div ref={ref} className="clp-card-frame">
        <kit.Card id={card.id} tokens={tokens} className="clp-card">
          <kit.Field name="summary" className="clp-card-ask" />
          <div className="clp-card-actions" data-multi="">
            {answers.more.length > 0 ? (
              <button type="button" className="clp-more" aria-expanded={all} onClick={() => setAll((v) => !v)}>
                {t("moss.pill.moreOptions")}
              </button>
            ) : null}
            {answers.shown.map(slot)}
          </div>
          {all ? <div className="clp-card-actions" data-multi="">{answers.more.map(slot)}</div> : null}
        </kit.Card>
      </div>
    );
  }
  return (
    <div ref={ref} className="clp-card-frame">
      <kit.Card id={card.id} tokens={tokens} className="clp-card">
        <div className="clp-card-header">
          <Glyph name={card.kind === "link" ? "link" : "hand"} />
          <span className="clp-card-source">
            <kit.Field name="source" />
          </span>
          {trailing ? <span className="clp-card-trailing">{trailing}</span> : null}
        </div>
        <kit.Field name="what" lines={4} className="clp-card-ask" />
        {card.kind === "approval" ? <kit.Field name="command" lines={5} className="clp-card-command" /> : <kit.Field name="host" className="clp-card-command" />}
        {card.kind === "approval" ? <kit.Field name="risk" lines={2} className="clp-card-risk" /> : null}
        {/* More than one plain approve (the card's order rule): each sits on a row of its own width (a long label wraps in its frame), never past the card. */}
        <div className="clp-card-actions" data-multi={(card.options ?? []).filter((o) => o.kind === "approve" && o.remember !== "always").length > 1 ? "" : undefined}>
          <span className="clp-card-status" />
          {sealedButtons(card).map((button) => {
            const Button = button.approve ? kit.Approve : kit.Deny;
            const hovered = button.look !== "label" && hover === (button.approve ? "accept" : "refuse");
            return (
              <span key={button.option ?? (button.approve ? "approve" : "deny")} className="clp-slot" data-role={button.approve ? "accept" : "refuse"} data-look={button.look} data-hover={hovered || undefined}>
                <Button option={button.option} look={button.look} size={30} />
              </span>
            );
          })}
        </div>
      </kit.Card>
    </div>
  );
}

export interface QuestionCardBodyProps {
  card: QuestionCard;
  draft: QuestionDraft;
  waiting?: number;
  inFlight?: boolean;
  error?: string | null;
  onChoose?: (question: number, option: number) => void;
  onType?: (question: number, text: string) => void;
  onBack?: () => void;
  onAdvance?: () => void;
  /** Draw an option or ✓ as if under the pointer (gallery). */
  hoverOption?: number;
  hoverAccept?: boolean;
}

export function QuestionCardBody(props: QuestionCardBodyProps): ReactElement {
  const { card, draft, waiting = 0, inFlight = false, error, hoverOption, hoverAccept } = props;
  const count = card.questions.length;
  const index = Math.min(Math.max(draft.visible, 0), Math.max(count - 1, 0));
  const question = card.questions[index]!;
  const chosen = new Set(draft.selections[index] ?? []);
  const other = draft.others[index] ?? "";
  const advance = questionAdvance(card.questions, draft, inFlight);
  const trailing = [card.computer, cardTrailing(index, count, waiting)].filter(Boolean).join(" · ");
  const from = card.source ? t("moss.pill.asks", { name: card.source.name }) : t("moss.pill.aQuestion");
  return (
    <div className="clp-card" role="form" aria-label={from}>
      <div className="clp-card-header">
        <Glyph name="question" style={{ ["--glyph-cut" as string]: "#000000" }} />
        <FadingText className="clp-card-source" text={question.header ? `${from} · ${question.header}` : from} />
        {trailing ? <span className="clp-card-trailing">{trailing}</span> : null}
      </div>
      <div>
        <span className="clp-question">{question.question}</span>
        {question.multiSelect ? <span className="clp-question-hint">{t("moss.pill.chooseAny")}</span> : null}
      </div>
      {question.options.length > 0 ? (
        <div className="clp-options" role={question.multiSelect ? "group" : "radiogroup"} aria-label={question.question}>
          {question.options.map((option, o) => (
            <button
              key={o}
              type="button"
              role={question.multiSelect ? "checkbox" : "radio"}
              aria-checked={chosen.has(o)}
              className="clp-option"
              data-hovered={hoverOption === o || undefined}
              disabled={inFlight}
              onClick={() => props.onChoose?.(index, o)}
            >
              <span className="clp-option-words">
                <span>{option.label}</span>
                {option.description ? <span className="clp-option-detail">{option.description}</span> : null}
              </span>
              {question.multiSelect ? (
                <span className="clp-option-box" data-checked={chosen.has(o) || undefined}>
                  {chosen.has(o) ? <Glyph name="check" /> : null}
                </span>
              ) : chosen.has(o) ? (
                <span className="clp-option-mark">
                  <Glyph name="check" />
                </span>
              ) : null}
            </button>
          ))}
        </div>
      ) : null}
      <input
        className="clp-other"
        type="text"
        value={other}
        data-filled={other.trim().length > 0 || undefined}
        placeholder={question.options.length > 0 ? t("moss.pill.somethingElse") : t("moss.pill.typeAnswer")}
        aria-label={question.options.length > 0 ? t("moss.pill.somethingElse") : t("moss.pill.typeAnswer")}
        disabled={inFlight}
        onChange={(event) => props.onType?.(index, event.target.value)}
        onKeyDown={(event) => {
          // The Return that takes a word from an input method isn't the person's answer.
          if (event.key === "Enter" && advance.enabled && !event.nativeEvent.isComposing && event.keyCode !== 229) {
            event.preventDefault();
            props.onAdvance?.();
          }
        }}
      />
      <div className="clp-card-actions">
        <span className="clp-card-status" data-tone={error ? "error" : undefined} role={error ? "alert" : undefined}>
          {inFlight ? t("moss.pill.sending") : (error ?? "")}
        </span>
        {index > 0 ? (
          <button type="button" className="clp-answer" data-role="refuse" aria-label={t("moss.pill.back")} disabled={inFlight} onClick={props.onBack}>
            <Glyph name="chevronLeft" />
          </button>
        ) : null}
        <button
          type="button"
          className="clp-answer"
          data-role="accept"
          aria-label={advance.action === "send" ? t("moss.pill.send") : t("moss.pill.next")}
          title={advance.action === "send" ? t("moss.pill.send") : t("moss.pill.next")}
          disabled={!advance.enabled}
          data-hover={hoverAccept || undefined}
          onClick={props.onAdvance}
        >
          <Glyph name="check" />
        </button>
      </div>
    </div>
  );
}

export interface CardBodyProps extends Omit<QuestionCardBodyProps, "card"> {
  card: PillCard;
  hover?: "accept" | "refuse";
  open?: boolean;
}

export function CardBody(props: CardBodyProps): ReactElement {
  const { card } = props;
  return card.kind === "question" ? <QuestionCardBody {...props} card={card} /> : <SealedCardBody card={card} waiting={props.waiting} hover={props.hover} open={props.open} />;
}
