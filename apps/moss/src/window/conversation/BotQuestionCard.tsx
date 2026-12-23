// A bot's open question, drawn as a choice is (BasicReply.tsx): a bubble with a tile for each option, the question over them and a last tile for
// the person's own words. One question shows at a time, with arrows to the others. A press on an option marks it; the button goes on to the
// next question without an answer ("Next"), and at the last one sends them all ("Done"). Return does the same, in the own words, on a marked option and in an
// empty message box.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { MAC } from "../keys";
import { KeyCap } from "../ReturnSign";
import { answerOf, type QuestionDraft } from "../../../../../plugins/moss/plugins/conversation/client/messages/QuestionMessage";
import type { Question } from "../../../../../plugins/moss/plugins/conversation/client/types";

const EMPTY: QuestionDraft = { selected: [], other: "" };
/** A press leaves the keyboard where it was, in the message box. */
const stay = (e: React.MouseEvent) => e.preventDefault();

/** The open cards, the one that has the keys last: a bot may have several questions open (the engine allows four), and Return may press
 *  one button only. A card that comes takes the keys; so does one the person presses or writes in. */
let cards: readonly object[] = [];
const watchers = new Set<() => void>();
const arrange = (next: readonly object[]): void => { cards = next; watchers.forEach((w) => w()); };
const watch = (w: () => void) => { watchers.add(w); return () => void watchers.delete(w); };
function useKeys(): [mine: boolean, take: () => void] {
  const [me] = useState(() => ({}));
  const take = useCallback(() => { if (cards.at(-1) !== me) arrange([...cards.filter((c) => c !== me), me]); }, [me]);
  useEffect(() => { take(); return () => arrange(cards.filter((c) => c !== me)); }, [me, take]);
  return [useSyncExternalStore(watch, () => cards.at(-1) === me), take];
}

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
  const [keys, takeKeys] = useKeys();
  const last = questions.length - 1;

  // Whoever answers with the keys goes on in the next question.
  useEffect(() => {
    if (card.current?.contains(document.activeElement)) card.current.querySelector<HTMLElement>("[data-shown] .ask__option")?.focus();
  }, [at]);

  useEffect(() => {
    if (!keys) return;
    const onKey = (e: KeyboardEvent): void => {
      const el = card.current, to = e.target;
      // Option (Alt) with a number picks that option; the number after the last one is for the own words. Not Command: that goes to a bot.
      const nth = e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey ? /^Digit([1-9])$/.exec(e.code)?.[1] : undefined;
      if (nth !== undefined && el !== null && el.closest("[hidden]") === null && document.querySelector("[role=dialog], dialog[open]") === null) {
        const row = el.querySelectorAll<HTMLElement>("[data-shown] > .ask__option")[Number(nth) - 1];
        if (row === undefined) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.repeat) return;
        const own = row.querySelector("input");
        if (own !== null) own.focus(); else row.click();
        return;
      }
      if (e.key !== "Enter" || e.repeat || e.isComposing || e.keyCode === 229 || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey || el === null || !(to instanceof HTMLElement) || el.closest("[hidden]") !== null) return;
      const box = to.closest(".composer");
      const mine = to === document.body || (el.contains(to) ? to.matches('.ask__option:is([aria-pressed="true"], [aria-checked="true"])')
        : to instanceof HTMLTextAreaElement && box !== null && to.value === "" && box.querySelector(".attachment") === null && box.closest(".conversation") === el.closest(".conversation"));
      const go = el.querySelector<HTMLButtonElement>("[data-shown] .ask__send:enabled");
      if (!mine || go === null || document.querySelector("[role=dialog], dialog[open]") !== null) return;
      e.preventDefault();
      e.stopPropagation();
      go.click();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [keys]);

  const send = (going: Promise<unknown>) => {
    // Whoever wrote in the card writes on in the message box.
    if (card.current?.contains(document.activeElement)) card.current.closest(".conversation")?.querySelector<HTMLElement>(".composer textarea")?.focus();
    setSent(true); going.then(undefined, () => setSent(false)); };
  const keep = (i: number, draft: QuestionDraft) => { const all = drafts.map((d, j) => (j === i ? draft : d)); setDrafts(all); };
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

  const hint = (n: number) => (keys && n < 9 ? <KeyCap>{`${MAC ? "⌥" : "Alt "}${n + 1}`}</KeyCap> : null);

  const page = (q: Question, i: number) => {
    const draft = drafts[i]!, own = draft.other.trim() !== "";
    const others = questions.every((o, j) => j === i || answerOf(o, drafts[j]!) !== "");
    const go = others ? "Done" : "Next";
    return (
      <div className="ask__page" key={i} data-shown={i === at || undefined} inert={i !== at} role="group" aria-label={q.question}>
        <p className="ask__question" dir="auto"><bdi>{q.question}</bdi></p>
        {q.options.map((o, n) => {
          const on = draft.selected.includes(o.label);
          return (
            <button
              type="button" key={o.label} className="ask__option" disabled={sent} onMouseDown={stay} {...(q.multiSelect ? { role: "checkbox", "aria-checked": on } : { "aria-pressed": on })}
              onClick={() => keep(i, !q.multiSelect ? { selected: [o.label], other: "" }
                : { ...draft, selected: on ? draft.selected.filter((l) => l !== o.label) : [...draft.selected, o.label] })}
            >
              <span>
                <bdi>{o.label}</bdi>
                {o.description !== undefined && <small><bdi>{o.description}</bdi></small>}
                {o.preview !== undefined && <code dir="auto">{o.preview}</code>}
              </span>
              {on && <MossIcon name="check" size={16} />}
              {hint(n)}
            </button>
          );
        })}
        <label className="ask__option ask__own" data-on={own || undefined}>
          <input
            type="text" value={draft.other} disabled={sent} aria-label="Answer with your own words" placeholder={q.placeholder ?? (q.options.length > 0 ? "Something else" : "Type your answer")}
            onChange={(e) => keep(i, { selected: q.multiSelect ? draft.selected : [], other: e.target.value })}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing && !e.repeat) { e.preventDefault(); goOn(i, drafts); } }}
          />
          {hint(q.options.length)}
        </label>
        <div className="ask__foot">
          <button type="button" className="ask__skip" data-question-skip disabled={sent} onMouseDown={stay} onClick={() => send(skip())}>Skip</button>
          <button type="button" className="ask__send" disabled={sent || answerOf(q, draft) === ""} onMouseDown={stay} onClick={() => goOn(i, drafts)}>{go}{keys ? <KeyCap /> : null}</button>
        </div>
      </div>
    );
  };

  return (
    <section ref={card} className="ask" onPointerDownCapture={takeKeys} onFocusCapture={takeKeys} data-several={last > 0 || undefined} aria-label={`${name} asks`}>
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
