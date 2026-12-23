// A coding agent's question in MOSS Code: one question at a time, its options as rows with a letter (or a box, when several may be chosen),
// and a last row for the person's own words. A press on an option answers that question: the card goes on to the next one still open, and
// the last answer sends them all. A question that takes several choices waits for its button instead. MOSS keeps its own card
// (QuestionMessage.tsx); what is sent is the same.
import { Answer, Answers } from "@waifucave/moss-plugin-sdk/answers";
import { useId, useRef, useState, type KeyboardEvent } from "react";
import type { MessageContext } from "../context";
import { minutesUntil } from "../format";
import { IconArrowUp, IconCheck, IconChevron, IconChevronLeft } from "../icons";
import { S } from "../strings";
import type { QuestionItem } from "../types";
import { answerOf, emptyDraft, keyedAnswers, QuestionOver, type QuestionDraft } from "./QuestionMessage";

/** An agent marks the option it would take by ending its name with "(Recommended)": shown as a tag, and still sent as written. */
const RECOMMENDED = /\s*\(recommended\)\s*$/i;
const letter = (i: number) => String.fromCharCode(65 + i);

export function CodeQuestion({ item, ctx, initialDraft, initialPage = 0 }: { item: QuestionItem; ctx: MessageContext; initialDraft?: QuestionDraft[]; initialPage?: number }) {
  const [drafts, setDrafts] = useState<QuestionDraft[]>(() => item.questions.map((_, i) => initialDraft?.[i] ?? emptyDraft()));
  const [page, setPage] = useState(initialPage);
  const [look, setLook] = useState<number | undefined>();
  const [sent, setSent] = useState(false);
  const [failed, setFailed] = useState(false);
  const card = useRef<HTMLElement>(null);
  const asked = useId();
  if (item.state !== "pending") return <QuestionOver item={item} ctx={ctx} />;

  const all = item.questions.length;
  const at = Math.min(page, all - 1);
  const question = item.questions[at]!;
  const draft = drafts[at] ?? emptyDraft();
  const many = question.multiSelect;
  const can = !sent && ctx.actions.onAnswerQuestion !== undefined;
  const after = (going: void | Promise<unknown> | undefined) => {
    setSent(true);
    setFailed(false);
    // A host that reports delivery gets the card back if the answer didn't go through.
    if (going && typeof (going as Promise<unknown>).then === "function") (going as Promise<unknown>).then(undefined, () => { setSent(false); setFailed(true); });
  };
  const turnTo = (n: number) => { setPage(n); setLook(undefined); };
  const keep = (next: QuestionDraft): QuestionDraft[] => {
    const list = item.questions.map((_, i) => (i === at ? next : drafts[i] ?? emptyDraft()));
    setDrafts(list);
    return list;
  };
  /** This question answered: on to the next one still open, or, with none left, all of them sent. */
  const goOn = (list: QuestionDraft[]) => {
    if (!can) return;
    const answers = item.questions.map((q, i) => answerOf(q, list[i]!));
    if (answers[at] === "") return;
    const open = [...answers.keys()].map((i) => (at + 1 + i) % all).find((i) => answers[i] === "");
    if (open !== undefined) return turnTo(open);
    after(ctx.actions.onAnswerQuestion?.(item.callId, { answers: keyedAnswers(item.questions, answers) }));
  };
  const choose = (label: string) => {
    if (!can) return;
    if (many) keep({ ...draft, selected: draft.selected.includes(label) ? draft.selected.filter((l) => l !== label) : [...draft.selected, label] });
    else goOn(keep({ selected: [label], other: "" }));
  };
  const own = draft.other.trim() !== "";
  const count = draft.selected.length + (own ? 1 : 0);
  const others = item.questions.every((q, i) => i === at || answerOf(q, drafts[i] ?? emptyDraft()) !== "");
  const preview = question.options[look ?? question.options.findIndex((o) => draft.selected.includes(o.label) && o.preview !== undefined)]?.preview ?? question.options.find((o) => o.preview !== undefined)?.preview;
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.target instanceof HTMLInputElement && e.target.type === "text") return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const rows = [...(card.current?.querySelectorAll<HTMLElement>("[data-question-row]") ?? [])];
      const i = rows.indexOf(document.activeElement as HTMLElement);
      e.preventDefault();
      rows[(i + (e.key === "ArrowDown" ? 1 : rows.length - 1) + rows.length) % rows.length]?.focus();
      return;
    }
    const n = e.key.length === 1 ? e.key.toUpperCase().charCodeAt(0) - 65 : -1;
    if (e.repeat || n < 0 || n > question.options.length) return;
    e.preventDefault();
    if (n === question.options.length) card.current?.querySelector<HTMLElement>("[data-question-own]")?.focus();
    else choose(question.options[n]!.label);
  };
  const minutes = item.expiresAt === undefined ? undefined : minutesUntil(item.expiresAt, ctx.now);
  return (
    <section ref={card} className="cl-conv-question cl-conv-ask" data-kind="question" data-state="pending" aria-label={S.questionAsks(ctx.botName)} onKeyDown={onKeyDown}>
      <p className="cl-conv-ask__question" id={asked} dir="auto"><bdi>{question.question}</bdi></p>
      <div className="cl-conv-ask__choices" role="group" aria-labelledby={asked}>
        {question.options.map((o, i) => {
          const chosen = draft.selected.includes(o.label);
          return (
            <button
              key={o.label} type="button" className="cl-conv-question__option cl-conv-ask__option" data-question-row="" data-selected={chosen || undefined} disabled={!can}
              {...(many ? { role: "checkbox", "aria-checked": chosen } : { "aria-pressed": chosen, "aria-keyshortcuts": letter(i) })}
              onClick={() => choose(o.label)} onMouseEnter={() => setLook(i)} onFocus={() => setLook(i)}
            >
              {many ? <span className="cl-conv-ask__box" data-on={chosen || undefined} aria-hidden="true">{chosen && <IconCheck />}</span> : <span className="cl-conv-ask__letter" aria-hidden="true">{letter(i)}</span>}
              <span className="cl-conv-ask__words">
                <span className="cl-conv-ask__label">
                  <bdi>{o.label.replace(RECOMMENDED, "")}</bdi>
                  {RECOMMENDED.test(o.label) && <span className="cl-conv-ask__tag">{S.questionRecommended}</span>}
                </span>
                {o.description && <span className="cl-conv-ask__detail"><bdi>{o.description}</bdi></span>}
              </span>
            </button>
          );
        })}
        <label className="cl-conv-ask__option cl-conv-ask__own" data-selected={own || undefined}>
          {many ? <span className="cl-conv-ask__box" data-on={own || undefined} aria-hidden="true">{own && <IconCheck />}</span> : <span className="cl-conv-ask__letter" aria-hidden="true">{letter(question.options.length)}</span>}
          <input
            type="text" className="cl-conv-ask__input" data-question-row="" data-question-own="" disabled={!can} value={draft.other} aria-label={S.questionOwnAnswer}
            placeholder={question.placeholder ?? (question.options.length > 0 ? S.questionOther : S.questionTypeAnswer)}
            onChange={(e) => keep({ selected: many ? draft.selected : [], other: e.target.value })}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.nativeEvent.isComposing || e.repeat) return;
              e.preventDefault();
              goOn(drafts);
            }}
          />
          {own && !many && <button type="button" className="cl-conv-ask__go" aria-label={others ? S.questionSubmit : S.questionGoOn} disabled={!can} onClick={() => goOn(drafts)}><IconArrowUp /></button>}
        </label>
      </div>
      {preview !== undefined && (
        <figure className="cl-conv-question__preview">
          <figcaption>{S.questionPreview}</figcaption>
          <pre dir="auto">{preview}</pre>
        </figure>
      )}
      {(all > 1 || many || minutes !== undefined || ctx.actions.onSkipQuestion !== undefined) && <div className="cl-conv-ask__foot">
        {all > 1 && (
          <span className="cl-conv-ask__pages">
            <button type="button" className="cl-conv-ask__page" aria-label={S.questionBefore} disabled={at === 0} onClick={() => turnTo(at - 1)}><IconChevronLeft /></button>
            <span aria-live="polite">{S.questionOf(at + 1, all)}</span>
            <button type="button" className="cl-conv-ask__page" aria-label={S.questionNext} disabled={at === all - 1} onClick={() => turnTo(at + 1)}><IconChevron /></button>
          </span>
        )}
        {many && <span className="cl-conv-ask__count">{S.questionSelected(count)}</span>}
        {minutes !== undefined && <span className="cl-conv-ask__count">{S.questionGoesOnIn(ctx.botName, minutes)}</span>}
        <Answers className="cl-conv-ask__answers">
          {ctx.actions.onSkipQuestion !== undefined && <Answer plain disabled={sent} onPress={() => after(ctx.actions.onSkipQuestion?.(item.callId))}>{S.questionSkip}</Answer>}
          {many && <Answer main keyed={ctx.keyCard === undefined} disabled={!can || count === 0} onPress={() => goOn(drafts)}>{!others ? S.questionGoOn : all > 1 ? S.questionSendAll : S.questionSend}</Answer>}
        </Answers>
      </div>}
      {failed && <div className="cl-conv-question__failed" role="alert">{S.questionSendFailed}</div>}
    </section>
  );
}
