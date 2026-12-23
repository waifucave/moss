// `AskUserQuestion`: the bot's question with its options. Unlike an approval it is readable data, so
// the view draws it whole (spec §5.5). A menu of two to four options always has a free-text box under
// it; a question with no options is answered by typing alone.
import { useId, useState } from "react";
import type { MessageContext } from "../context";
import { minutesUntil } from "../format";
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { IconQuestion } from "../icons";
import { S } from "../strings";
import type { Question, QuestionItem } from "../types";

/** What the user has picked or typed for one question, before sending. */
export interface QuestionDraft {
  selected: string[];
  other: string;
}

const emptyDraft = (): QuestionDraft => ({ selected: [], other: "" });

/** The answer a draft gives: typed text wins over a single choice; several choices and typed text
 *  join with ", ". Empty means unanswered. */
export function answerOf(question: Question, draft: QuestionDraft): string {
  const typed = draft.other.trim();
  if (!question.multiSelect) return typed || draft.selected[0] || "";
  return [...draft.selected, typed].filter((s) => s.length > 0).join(", ");
}

function Answered({ item }: { item: QuestionItem }) {
  const on = item.answeredOn ? ` ${S.answeredOn(item.answeredOn)}` : "";
  return (
    <section className="cl-conv-question" data-kind="question" data-state="answered">
      <div className="cl-conv-question__head">
        <IconQuestion />
        <span>{`${S.questionAnswered}${on}`}</span>
      </div>
      <dl className="cl-conv-question__answers">
        {item.questions.map((q, i) => (
          <div key={i} className="cl-conv-question__answer">
            <dt dir="auto"><bdi>{q.question}</bdi></dt>
            <dd dir="auto"><bdi>{item.answers?.[q.question] ?? ""}</bdi></dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** A question the person skipped: the question, small, and one quiet line. */
function Skipped({ item }: { item: QuestionItem }) {
  return (
    <section className="cl-conv-question" data-kind="question" data-state="skipped">
      <div className="cl-conv-question__head">
        <IconQuestion />
        <span dir="auto"><bdi>{item.questions[0]?.question}</bdi></span>
      </div>
      <div className="cl-conv-question__closed">{S.questionSkipped}</div>
    </section>
  );
}

function Closed({ item, ctx }: { item: QuestionItem; ctx: MessageContext }) {
  const text =
    item.state === "expired"
      ? S.questionExpired(ctx.botName)
      : item.withdrawnBy === "interrupt"
        ? S.questionWithdrawnInterrupt
        : S.questionWithdrawn;
  return (
    <section className="cl-conv-question" data-kind="question" data-state={item.state}>
      <div className="cl-conv-question__head">
        <IconQuestion />
        <span dir="auto"><bdi>{item.questions[0]?.question}</bdi></span>
      </div>
      <div className="cl-conv-question__closed">{text}</div>
    </section>
  );
}

function QuestionFields({
  question,
  draft,
  onDraft,
  disabled,
  showHeader,
  otherWords,
  onEnter,
}: {
  question: Question;
  draft: QuestionDraft;
  onDraft: (draft: QuestionDraft) => void;
  disabled: boolean;
  showHeader: boolean;
  /** What the free box says while it is empty, where its label isn't drawn. */
  otherWords?: string;
  onEnter: () => void;
}) {
  const name = useId();
  const otherId = useId();
  const menu = question.options.length > 0;
  const choose = (label: string) => {
    if (question.multiSelect) {
      const selected = draft.selected.includes(label) ? draft.selected.filter((l) => l !== label) : [...draft.selected, label];
      onDraft({ ...draft, selected });
    } else {
      onDraft({ selected: [label], other: "" });
    }
  };
  const preview = question.options.find((o) => draft.selected.includes(o.label) && o.preview)?.preview;
  return (
    <fieldset className="cl-conv-question__field" disabled={disabled}>
      <legend className="cl-conv-question__legend">
        {showHeader && question.header && <span className="cl-conv-question__chip"><bdi>{question.header}</bdi></span>}
        <span className="cl-conv-question__text" dir="auto">{question.question}</span>
      </legend>
      <div className="cl-conv-question__body" data-preview={preview !== undefined || undefined}>
        <div className="cl-conv-question__choices">
          {question.options.map((option) => (
            <label key={option.label} className="cl-conv-question__option" data-selected={draft.selected.includes(option.label) || undefined}>
              <input
                type={question.multiSelect ? "checkbox" : "radio"}
                name={name}
                checked={draft.selected.includes(option.label)}
                onChange={() => choose(option.label)}
              />
              <span className="cl-conv-question__option-text">
                <span className="cl-conv-question__option-label"><bdi>{option.label}</bdi></span>
                {option.description && <span className="cl-conv-question__option-description"><bdi>{option.description}</bdi></span>}
              </span>
            </label>
          ))}
          <label className="cl-conv-question__other" htmlFor={otherId}>
            <span className="cl-conv-question__other-label">{menu ? S.questionOther : S.questionTypeAnswer}</span>
            <input
              id={otherId}
              type="text"
              className="cl-conv-question__input"
              value={draft.other}
              placeholder={question.placeholder ?? otherWords ?? ""}
              onChange={(e) => onDraft({ selected: question.multiSelect ? draft.selected : [], other: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  onEnter();
                }
              }}
            />
          </label>
        </div>
        {preview !== undefined && (
          <figure className="cl-conv-question__preview">
            <figcaption>{S.questionPreview}</figcaption>
            <pre dir="auto">{preview}</pre>
          </figure>
        )}
      </div>
    </fieldset>
  );
}

export function QuestionMessage({
  item,
  ctx,
  initialDraft,
  paged = false,
}: {
  item: QuestionItem;
  ctx: MessageContext;
  /** A draft to start from, for a card remounted with the user's half-made answer. */
  initialDraft?: QuestionDraft[];
  /** One question at a time, with arrows over it to the others, and no line of who asks (MOSS, where the card stands among the bot's own words). */
  paged?: boolean;
}) {
  const [drafts, setDrafts] = useState<QuestionDraft[]>(() => item.questions.map((_, i) => initialDraft?.[i] ?? emptyDraft()));
  const [sent, setSent] = useState(false);
  const [failed, setFailed] = useState(false);
  const [at, setAt] = useState(0);
  if (item.state === "answered") return <Answered item={item} />;
  if (item.state === "skipped") return <Skipped item={item} />;
  if (item.state !== "pending") return <Closed item={item} ctx={ctx} />;

  const answers = item.questions.map((q, i) => answerOf(q, drafts[i] ?? emptyDraft()));
  const ready = answers.every((a) => a.length > 0);
  const canSend = ready && !sent && ctx.actions.onAnswerQuestion !== undefined;
  const send = () => {
    if (!canSend) return;
    const keyed: Record<string, string> = {};
    item.questions.forEach((q, i) => {
      // The wire keys answers by the question's TEXT (the SDK's contract), so two questions with the same words share one slot:
      // their answers join in order there, and neither is lost to the other.
      const a = answers[i] ?? "";
      keyed[q.question] = keyed[q.question] === undefined ? a : `${keyed[q.question]}; ${a}`;
    });
    setSent(true);
    setFailed(false);
    const result = ctx.actions.onAnswerQuestion?.(item.callId, { answers: keyed });
    // A host that reports delivery gets the card back if the answer didn't go through.
    if (result && typeof (result as Promise<unknown>).then === "function") {
      (result as Promise<unknown>).then(undefined, () => {
        setSent(false);
        setFailed(true);
      });
    }
  };
  const skip = () => {
    if (sent || ctx.actions.onSkipQuestion === undefined) return;
    setSent(true);
    setFailed(false);
    const result = ctx.actions.onSkipQuestion(item.callId);
    if (result && typeof (result as Promise<unknown>).then === "function") {
      (result as Promise<unknown>).then(undefined, () => {
        setSent(false);
        setFailed(true);
      });
    }
  };
  const last = item.questions.length - 1;
  const turn = (to: number) => setAt(Math.max(0, Math.min(last, to)));
  // The next question without an answer after the one that shows, round to the first; none when only this one is left.
  const open = answers.map((a, i) => (a.length === 0 ? i : -1)).filter((i) => i >= 0 && i !== at);
  const next = paged && !ready ? (open.find((i) => i > at) ?? open[0]) : undefined;
  const minutes = item.expiresAt === undefined ? undefined : minutesUntil(item.expiresAt, ctx.now);
  const fields = (question: Question, i: number) => (
    <QuestionFields
      key={i}
      question={question}
      draft={drafts[i] ?? emptyDraft()}
      onDraft={(draft) => setDrafts((all) => all.map((d, j) => (j === i ? draft : d)))}
      disabled={sent}
      showHeader
      {...(paged ? { otherWords: question.options.length > 0 ? S.questionOther : S.questionTypeAnswer } : {})}
      onEnter={() => (next !== undefined && answers[at] !== "" ? turn(next) : send())}
    />
  );
  return (
    <section className="cl-conv-question" data-kind="question" data-state="pending" data-paged={paged || undefined} aria-label={S.questionAsks(ctx.botName)}>
      {!paged ? (
        <div className="cl-conv-question__head">
          <IconQuestion />
          <span>{S.questionAsks(ctx.botName)}</span>
        </div>
      ) : last > 0 ? (
        <div className="cl-conv-question__turn" role="group" aria-label={S.questionAt(at + 1, last + 1)}>
          <button type="button" aria-label={S.questionBefore} title={S.questionBefore} disabled={at === 0} onClick={() => turn(at - 1)}><MossIcon name="chevron-left" size={18} /></button>
          <span aria-hidden="true">{`${at + 1}/${last + 1}`}</span>
          <button type="button" aria-label={S.questionAfter} title={S.questionAfter} disabled={at === last} onClick={() => turn(at + 1)}><MossIcon name="chevron-right" size={18} /></button>
        </div>
      ) : null}
      {!paged ? item.questions.map((question, i) => fields(question, i)) : (
        // All lie on one another, so the card is as tall as its tallest question and the arrows stay under the pointer.
        <div className="cl-conv-question__pages">
          {item.questions.map((question, i) => <div key={i} data-shown={i === at || undefined} inert={i !== at}>{fields(question, i)}</div>)}
        </div>
      )}
      <div className="cl-conv-question__footer">
        {minutes !== undefined && <span className="cl-conv-question__deadline">{S.questionGoesOnIn(ctx.botName, minutes)}</span>}
        {ctx.actions.onSkipQuestion !== undefined && (
          <button type="button" className="cl-conv-question__skip" data-question-skip disabled={sent} onClick={skip}>
            {S.questionSkip}
          </button>
        )}
        {next !== undefined ? (
          <button type="button" className="cl-conv-question__send" disabled={sent || answers[at] === ""} onClick={() => turn(next)}>{S.questionNext}</button>
        ) : (
          <button type="button" className="cl-conv-question__send" disabled={!canSend} onClick={send}>{paged ? S.questionDone : S.questionSubmit}</button>
        )}
      </div>
      {failed && (
        <div className="cl-conv-question__failed" role="alert">
          {S.questionSendFailed}
        </div>
      )}
    </section>
  );
}
