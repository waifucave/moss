// A bot's open question, drawn as a choice is (BasicReply.tsx): a bubble with a tile for each option, the question over them and a last tile for
// the person's own words. One question shows at a time, with arrows to the others. A press on an option answers that question: the card goes on
// to the next one without an answer, and the last answer sends them all. A question that takes several waits for its button.
import { useEffect, useRef, useState } from "react";
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { answerOf, type QuestionDraft } from "../../../../../plugins/moss/plugins/conversation/client/messages/QuestionMessage";
import type { Question } from "../../../../../plugins/moss/plugins/conversation/client/types";

const EMPTY: QuestionDraft = { selected: [], other: "" };
/** A press leaves the keyboard where it was, in the message box. */
const stay = (e: React.MouseEvent) => e.preventDefault();

export function BotQuestionCard({ questions, name, answer, skip }: {
  questions: readonly Question[];
  name: string;
  /** The answers by each question's text; rejects when they did not go in. */
  answer: (answers: Record<string, string>) => Promise<unknown>;
  skip: () => Promise<unknown>;
}) {
  const [drafts, setDrafts] = useState<QuestionDraft[]>(() => questions.map(() => EMPTY));
  const [at, setAt] = useState(0);
  const [sent, setSent] = useState(false);
  const card = useRef<HTMLElement>(null);
  const last = questions.length - 1;

  // Whoever answers with the keys goes on in the next question.
  useEffect(() => {
    if (card.current?.contains(document.activeElement)) card.current.querySelector<HTMLElement>("[data-shown] .ask__option")?.focus();
  }, [at]);

  const send = (going: Promise<unknown>) => { setSent(true); going.then(undefined, () => setSent(false)); };
  const keep = (i: number, draft: QuestionDraft) => { const all = drafts.map((d, j) => (j === i ? draft : d)); setDrafts(all); return all; };
  const goOn = (i: number, all: QuestionDraft[]) => {
    const answers = questions.map((q, j) => answerOf(q, all[j]!));
    if (sent || answers[i] === "") return;
    const open = questions.map((_, j) => (i + 1 + j) % questions.length).find((j) => answers[j] === "");
    if (open !== undefined) return setAt(open);
    const keyed: Record<string, string> = {};
    // Two questions in the same words share one place, where both answers stand.
    questions.forEach((q, j) => { keyed[q.question] = keyed[q.question] === undefined ? answers[j]! : `${keyed[q.question]}; ${answers[j]}`; });
    send(answer(keyed));
  };

  const page = (q: Question, i: number) => {
    const draft = drafts[i]!, own = draft.other.trim() !== "";
    const others = questions.every((o, j) => j === i || answerOf(o, drafts[j]!) !== "");
    const go = !others ? "Next" : "Submit";
    return (
      <div className="ask__page" key={i} data-shown={i === at || undefined} inert={i !== at} role="group" aria-label={q.question}>
        <p className="ask__question" dir="auto"><bdi>{q.question}</bdi></p>
        {q.options.map((o) => {
          const on = draft.selected.includes(o.label);
          return (
            <button
              type="button" key={o.label} className="ask__option" disabled={sent} onMouseDown={stay} {...(q.multiSelect ? { role: "checkbox", "aria-checked": on } : { "aria-pressed": on })}
              onClick={() => q.multiSelect
                ? keep(i, { ...draft, selected: on ? draft.selected.filter((l) => l !== o.label) : [...draft.selected, o.label] })
                : goOn(i, keep(i, { selected: [o.label], other: "" }))}
            >
              <span>
                <bdi>{o.label}</bdi>
                {o.description !== undefined && <small><bdi>{o.description}</bdi></small>}
                {o.preview !== undefined && <code dir="auto">{o.preview}</code>}
              </span>
              {on && <MossIcon name="check" size={16} />}
            </button>
          );
        })}
        <label className="ask__option ask__own" data-on={own || undefined}>
          <input
            type="text" value={draft.other} disabled={sent} aria-label="Answer with your own words" placeholder={q.placeholder ?? (q.options.length > 0 ? "Something else" : "Type your answer")}
            onChange={(e) => keep(i, { selected: q.multiSelect ? draft.selected : [], other: e.target.value })}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing && !e.repeat) { e.preventDefault(); goOn(i, drafts); } }}
          />
          {own && !q.multiSelect && <button type="button" className="ask__go" aria-label={go} title={go} disabled={sent} onClick={() => goOn(i, drafts)}><MossIcon name="arrow-up" size={16} /></button>}
        </label>
        <div className="ask__foot">
          <button type="button" className="ask__skip" data-question-skip disabled={sent} onMouseDown={stay} onClick={() => send(skip())}>Skip</button>
          {q.multiSelect && <button type="button" className="ask__send" disabled={sent || answerOf(q, draft) === ""} onMouseDown={stay} onClick={() => goOn(i, drafts)}>{go}</button>}
        </div>
      </div>
    );
  };

  return (
    <section ref={card} className="ask" data-several={last > 0 || undefined} aria-label={`${name} asks`}>
      {questions.map(page)}
      {last > 0 && (
        <div className="ask__turn" role="group" aria-label={`Question ${at + 1} of ${last + 1}`}>
          <button type="button" aria-label="Previous question" title="Previous question" disabled={at === 0} onMouseDown={stay} onClick={() => setAt(at - 1)}><MossIcon name="chevron-left" size={18} /></button>
          <span aria-hidden="true">{`${at + 1}/${last + 1}`}</span>
          <button type="button" aria-label="Next question" title="Next question" disabled={at === last} onMouseDown={stay} onClick={() => setAt(at + 1)}><MossIcon name="chevron-right" size={18} /></button>
        </div>
      )}
    </section>
  );
}
