// What a card says, laid out the way every island card is (the Swift reference's `IslandRectContent`,
// `IslandAnswerLine`, `IslandQuestionBody`): a header — the amber kind glyph, who asks, and on the right
// where or which question — then the words with ✕ and ✓ at the trailing end, bottom-aligned with the last
// line. An approval's and a link request's words and buttons are sealed parts; a question's are the
// island's own.
//
// The answer line always comes first after the header, so the buttons sit where the card's top shows:
// an approval's risk and, in Needs you, its command follow below them.

import { useContext, useEffect, useState, type ReactElement } from "react";
import { FaceCanvas } from "@waifucave/moss-plugin-sdk/ui";
import {
  accessButtons,
  answerLabels,
  questionAnswered,
  sealedButtons,
  sourceLabel,
  questionHeader,
  questionPosition,
  type ApprovalCard,
  type LinkCard,
  type QuestionCard,
  type QuestionDraft,
} from "../model/cards";
import { t } from "../strings";
import { IslandHostContext } from "./host";
import { CircleButton, SealedSlot } from "./Buttons";
import { Glyph, kindGlyph } from "./glyphs";
import { ISLAND_CARD_SOURCES, useCardTokens, useSealedKit } from "./sealed";

export interface SealedCardContentProps {
  card: ApprovalCard | LinkCard;
  /** The most lines the request shows. */
  lines?: number;
  /** Show the command or input as well, below the answer line (the open island's Needs you has room for it). */
  withCommand?: boolean;
  /** Draw a button as if under the pointer (gallery). */
  hover?: "accept" | "refuse";
  /** Draw "More options" as if pressed (gallery). */
  open?: boolean;
  /** Whether the card's frames are all in place (always, for a kit that draws at once). */
  onReady?: (ready: boolean) => void;
}

/** Under a coding agent's card: what opens the agent's session, in MOSS Code. The card itself stays as it is. */
function CardSession({ session }: { session: string }): ReactElement | null {
  const open = useContext(IslandHostContext)?.openSession;
  const [now, setNow] = useState<"opening" | "failed">();
  if (open === undefined) return null;
  return (
    <button type="button" className="clv-card-session" disabled={now === "opening"} onClick={() => {
      setNow("opening");
      open(session).then((ok) => setNow(ok ? undefined : "failed"), () => setNow("failed"));
    }}>
      {t(now === "opening" ? "moss.island.openingSession" : now === "failed" ? "moss.island.openSessionFailed" : "moss.island.openSession")}
      <Glyph name="open" size={12} />
    </button>
  );
}

export function SealedCardContent({ card, lines = 4, withCommand = false, hover, open = false, onReady }: SealedCardContentProps): ReactElement {
  const kit = useSealedKit();
  const gated = kit.holdsUntilWhole === true;
  useEffect(() => {
    if (!gated) onReady?.(true);
  }, [gated]); // eslint-disable-line react-hooks/exhaustive-deps
  // The frames take the island's own tokens, resolved where this card sits.
  const { ref, tokens } = useCardTokens(ISLAND_CARD_SOURCES);
  const [all, setAll] = useState(open);
  const tool = card.kind === "approval" && card.tool === true;
  const titled = card.kind === "approval" && card.titled === true;
  const plan = sealedButtons(card);
  // More than one plain approve (the card's order rule): each sits on a row of its own width (a long label wraps in its frame), never past the card.
  const multi = (card.options ?? []).filter((o) => o.kind === "approve" && o.remember !== "always").length > 1 || titled ? "" : undefined;
  // Before the answers: the environment that takes them can't be reached now.
  const away = card.away === undefined ? null : <p className="clv-away" role="status">{t("moss.island.environmentAway", { environment: card.away })}</p>;
  const buttons = plan.map((button) => (
    <SealedSlot
      key={button.option ?? (button.approve ? "approve" : "deny")}
      approve={button.approve}
      option={button.option}
      look={button.look}
      hover={button.look !== "label" && hover === (button.approve ? "accept" : "refuse")}
    />
  ));
  // Whether an app may be used: the icon, the question and its note in one sealed frame, "Always allow", and the other answers one press away.
  if (card.kind === "approval" && card.access !== undefined) {
    const answers = accessButtons(card);
    const slot = (b: (typeof answers.shown)[number]): ReactElement => <SealedSlot key={b.option} approve={b.approve} option={b.option} look={b.look} />;
    return (
      <div ref={ref} className="clv-card-frame">
        <kit.Card id={card.id} tokens={tokens} className="clv-card-parts" onReady={gated ? onReady : undefined}>
          <kit.Field name="summary" className="clv-summary" />
          {away}
          <div className="clv-tool-actions" data-multi="">
            {answers.more.length > 0 ? (
              <button type="button" className="clv-show-all" aria-expanded={all} onClick={() => setAll((v) => !v)}>
                {t("moss.island.moreOptions")}
              </button>
            ) : null}
            {answers.shown.map(slot)}
          </div>
          {all ? <div className="clv-tool-actions" data-multi="">{answers.more.map(slot)}</div> : null}
        </kit.Card>
      </div>
    );
  }
  return (
    <div ref={ref} className="clv-card-frame">
      <kit.Card id={card.id} tokens={tokens} className="clv-card-parts" onReady={gated ? onReady : undefined}>
        <div className="clv-card-header">
          {card.source !== undefined ? (
            <span className="clv-bot-face">
              <FaceCanvas name={card.source.name} {...(card.source.face !== undefined ? { face: card.source.face as never } : {})} mood="asking" size={14} surface="page" dark />
            </span>
          ) : null}
          <Glyph name={kindGlyph(card.kind)} />
          <span className="clv-card-header-line" dir={!tool && titled ? "auto" : undefined}>{tool ? <kit.Field name="title" lines={1} /> : titled ? sourceLabel(card) : <kit.Field name="source" lines={1} />}</span>
          {card.computer ? <span className="clv-card-header-trailing">{card.computer}</span> : null}
        </div>
        {tool ? (
          <>
            {/* No height cap on the line or the preview: the frame grows to what the core's page says it needs, so the file's
                full path and a preview's "shortened" marker are never clipped. Both are bounded by the page itself. */}
            <kit.Field name="summary" className="clv-summary" />
            <kit.Field name="preview" className="clv-preview" />
            {all ? (
              <>
                <kit.Field name="source" lines={8} className="clv-more-field" />
                <kit.Field name="paths" lines={3} className="clv-more-field" />
                <kit.Field name="command" lines={8} className="clv-more-field" />
                <kit.Field name="detail" lines={10} className="clv-more-field" />
              </>
            ) : null}
            <kit.Field name="always" className="clv-always" />
            {away}
            <div className="clv-tool-actions" data-multi={multi}>
              <button type="button" className="clv-show-all" aria-expanded={all} onClick={() => setAll((v) => !v)}>
                {all ? t("moss.island.showLess") : t("moss.island.showEverything")}
              </button>
              {buttons}
            </div>
            {card.kind === "approval" && card.session !== undefined ? <CardSession session={card.session} /> : null}
          </>
        ) : (
          <>
            {away}
            <div className="clv-answer-line" data-multi={multi}>
              <div className="clv-answer-words">
                {/* What the person is asked is never cut: it takes the lines it needs. */}
                {titled ? <kit.Field name="title" /> : null}
                <kit.Field name="what" lines={titled ? Math.max(lines, 12) : lines} {...(titled ? { className: "clv-card-sentence" } : {})} />
                {/* Who wants it and what for belongs to the question: whole, above its answers. */}
                {titled ? <kit.Field name="reason" lines={6} className="clv-reason" /> : null}
                {card.kind === "link" ? (
                  <span className="clv-host-line">
                    <Glyph name="lock" />
                    <kit.Field name="host" lines={1} />
                  </span>
                ) : null}
              </div>
              {buttons}
            </div>
            {card.kind === "approval" ? <kit.Field name="risk" lines={2} className="clv-risk" /> : null}
            {card.kind === "approval" && !titled ? <kit.Field name="reason" lines={2} className="clv-reason" /> : null}
            <kit.Field name="always" className="clv-always" />
            {withCommand && card.kind === "approval" ? <kit.Field name="command" className="clv-command" lines={6} /> : null}
          </>
        )}
      </kit.Card>
    </div>
  );
}

export interface QuestionCardContentProps {
  card: QuestionCard;
  draft: QuestionDraft;
  onChoose?: (question: number, option: number) => void;
  onType?: (question: number, text: string) => void;
  onBack?: () => void;
  /** ✓ on the last question (send), › on the others (next). */
  onAdvance?: () => void;
  /** A failed answer's line. */
  error?: string;
  sending?: boolean;
  /** Draw an option or the ✓ as if under the pointer (gallery). */
  hoverOption?: number;
  hoverAccept?: boolean;
}

export function QuestionCardContent(props: QuestionCardContentProps): ReactElement {
  const { card, draft, onChoose, onType, onBack, onAdvance, error, sending = false, hoverOption, hoverAccept } = props;
  const count = card.questions.length;
  const index = Math.min(draft.visible, Math.max(count - 1, 0));
  const question = card.questions[index];
  const position = questionPosition(index, count);
  const answered = questionAnswered(draft.selections[index], draft.others[index]);
  const last = index >= count - 1;
  return (
    <div className="clv-card-parts">
      <div className="clv-card-header">
        {card.source !== undefined ? (
          <span className="clv-bot-face">
            <FaceCanvas name={card.source.name} {...(card.source.face !== undefined ? { face: card.source.face as never } : {})} mood="asking" size={14} surface="page" dark />
          </span>
        ) : null}
        <Glyph name="question" />
        <span className="clv-card-header-line" dir="auto" title={questionHeader(card)}>{questionHeader(card)}</span>
        {position ? <span className="clv-card-header-trailing">{position}</span> : null}
      </div>
      {question ? (
        <>
          <div className="clv-question-text" dir="auto" title={question.question}>{question.question}</div>
          <div className="clv-options" role={question.multiSelect ? "group" : "radiogroup"} aria-label={question.header ?? question.question}>
            {question.options.map((option, i) => {
              const chosen = draft.selections[index]?.includes(i) ?? false;
              return (
                <button
                  key={i}
                  type="button"
                  role={question.multiSelect ? "checkbox" : "radio"}
                  aria-checked={chosen}
                  className="clv-option"
                  data-hover={hoverOption === i || undefined}
                  onClick={() => onChoose?.(index, i)}
                >
                  <span className="clv-option-label" dir="auto" title={option.label}>{option.label}</span>
                  {question.multiSelect ? <span className="clv-option-box">{chosen ? <Glyph name="check" size={9} /> : null}</span> : null}
                </button>
              );
            })}
            <input
              className="clv-other"
              type="text"
              aria-label={question.options.length > 0 ? t("moss.island.otherPlaceholder") : t("moss.island.typeAnswer")}
              placeholder={question.options.length > 0 ? t("moss.island.otherPlaceholder") : t("moss.island.typeAnswer")}
              value={draft.others[index] ?? ""}
              onChange={(event) => onType?.(index, event.currentTarget.value)}
              onKeyDown={(event) => {
                // The Return that takes a word from an input method isn't the person's answer, and Return waits for one as ✓ does.
                if (event.key === "Enter" && !event.nativeEvent.isComposing && event.keyCode !== 229 && answered && !sending) onAdvance?.();
              }}
            />
          </div>
          <div className="clv-card-actions">
            <span className="clv-card-status" dir="auto" role={error ? "alert" : undefined}>
              {error ?? ""}
            </span>
            {index > 0 ? <CircleButton role="refuse" glyph="chevronLeft" label={t("moss.island.previous")} onClick={onBack} /> : null}
            <CircleButton
              role="accept"
              glyph={last ? "check" : "chevronRight"}
              label={last ? answerLabels(card).accept : t("moss.island.next")}
              enabled={answered && !sending}
              hover={hoverAccept}
              onClick={onAdvance}
            />
          </div>
        </>
      ) : null}
    </div>
  );
}
