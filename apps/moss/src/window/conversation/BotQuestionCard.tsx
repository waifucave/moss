import { windowText } from "../window-text";
// A bot's question: a bubble with its words and a row for each option, a bubble for each question when it asks several. A press answers; the
// answers go once every question has its own. What was picked wears the bot's colour and a check, the rest goes grey. Whoever would rather
// say something else writes it in the message box: that is the answer then, and the rows go grey. Where several may be picked a button
// ends it.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { MAC } from "../keys";
import { KeyCap } from "../ReturnSign";
import type { QuestionState, QuestionView } from "../../shared/view";

/** A press leaves the keyboard where it was, in the message box. */
const stay = (e: React.MouseEvent) => e.preventDefault();

/** The open cards, the one that has the keys last: a bot may have several questions open (the engine allows four), and a key may press
 *  one of them only. A card that comes takes the keys; so does one the person presses or writes in. */
let cards: readonly object[] = [];
const watchers = new Set<() => void>();
const arrange = (next: readonly object[]): void => { cards = next; watchers.forEach((w) => w()); };
const watch = (w: () => void) => { watchers.add(w); return () => void watchers.delete(w); };
function useKeys(open: boolean): [mine: boolean, take: () => void] {
  const [me] = useState(() => ({}));
  const take = useCallback(() => { if (open && cards.at(-1) !== me) arrange([...cards.filter((c) => c !== me), me]); }, [me, open]);
  useEffect(() => { take(); return () => arrange(cards.filter((c) => c !== me)); }, [me, take]);
  return [useSyncExternalStore(watch, () => cards.at(-1) === me), take];
}

/** What is picked in the questions that still wait, by call: the card has it again when the person comes back from another bot or page. In this
 *  window's memory only; it goes once the question is answered or withdrawn. `said`: the questions that have their answer while others wait; the
 *  person's own words answer only the rest (`answersWith`). */
interface Picks { marks: readonly string[][]; ended: readonly boolean[]; said: Record<string, string> }
const picked = new Map<string, Picks>();
// Call numbers belong to a conversation. Two bots can even have the same display name.
const pickKey = (bot: string, callId: string): string => JSON.stringify([bot, callId]);
/** More questions than ever wait at once; one that ended while its bot wasn't open makes room in the end. */
const MOST = 64;
function hold(key: string, picks: Picks): void {
  picked.delete(key);
  picked.set(key, picks);
  if (picked.size > MOST) picked.delete(picked.keys().next().value!);
}
/** The options an answer names; none when it is the person's own words. */
export function optionsIn(q: QuestionView, answer: string | undefined): string[] {
  if (answer === undefined) return [];
  const labels = q.options.map((o) => o.label);
  if (labels.includes(answer)) return [answer];
  const parts = answer.split(", ");
  return q.multiSelect && parts.every((p) => labels.includes(p)) ? parts : [];
}
/** The answers to a question when the person wrote `words` instead of picking on. */
export const answersWith = (q: QuestionState, words: string, bot: string): Record<string, string> => ({ ...Object.fromEntries(q.questions.map((x) => [x.question, words])), ...picked.get(pickKey(bot, q.callId))?.said });

export function BotQuestionCard({ question, bot, name, answer, skip }: {
  question: QuestionState;
  bot: string;
  name: string;
  /** The answers by each question's text; rejects when they did not go in. */
  skip: () => Promise<unknown>;
  answer: (answers: Record<string, string>) => Promise<unknown>;
}) {
  const { callId, questions } = question, over = question.state !== "pending";
  const key = pickKey(bot, callId);
  const [marks, setMarks] = useState<readonly string[][]>(() => picked.get(key)?.marks ?? questions.map(() => []));
  const [ended, setEnded] = useState<readonly boolean[]>(() => picked.get(key)?.ended ?? questions.map(() => false));
  const [sent, setSent] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  const [keys, takeKeys] = useKeys(!over);
  useEffect(() => { if (over) picked.delete(key); }, [key, over]);

  /** A question has its answer: all of them go once no other waits. */
  const end = (i: number, mine: string[]): void => {
    const now = marks.map((m, j) => (j === i ? mine : m)), done = ended.map((d, j) => d || j === i);
    setMarks(now);
    setEnded(done);
    const said = Object.fromEntries(questions.flatMap((q, j) => (done[j] ? [[q.question, now[j]!.join(", ")]] : [])));
    if (!done.every(Boolean)) return hold(key, { marks: now, ended: done, said });
    // Whoever pressed with the keyboard writes on in the message box.
    if (card.current?.contains(document.activeElement)) card.current.closest(".conversation")?.querySelector<HTMLElement>(".composer textarea")?.focus();
    setSent(true);
    answer(said).then(() => void picked.delete(key), () => setSent(false));
  };
  const press = (i: number, label: string): void => {
    if (!questions[i]!.multiSelect) return end(i, [label]);
    const done = ended.map((d, j) => d && j !== i);
    const now = marks.map((m, j) => (j !== i ? m : m.includes(label) ? m.filter((l) => l !== label) : questions[i]!.options.map((o) => o.label).filter((l) => l === label || m.includes(l))));
    setEnded(done);
    setMarks(now);
    hold(key, { marks: now, ended: done, said: Object.fromEntries(questions.flatMap((q, j) => (done[j] ? [[q.question, now[j]!.join(", ")]] : []))) });
  };

  // Option (Alt) with a number picks that option of the first question without an answer; not Command: that goes to a bot. Return in the
  // empty message box ends one that takes several.
  const turn = ended.indexOf(false);
  useEffect(() => {
    if (!keys) return;
    const onKey = (e: KeyboardEvent): void => {
      const el = card.current, to = e.target;
      if (el === null || el.closest("[hidden]") !== null || e.repeat || document.querySelector("[role=dialog], dialog[open]") !== null) return;
      const nth = e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey ? /^Digit([1-9])$/.exec(e.code)?.[1] : undefined;
      const box = to instanceof HTMLTextAreaElement && to.value === "" ? to.closest(".composer") : null;
      const ends = e.key === "Enter" && !e.isComposing && e.keyCode !== 229 && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && (to === document.body || box !== null && box.querySelector(".staged") === null && box.closest(".conversation") === el.closest(".conversation"));
      const go = nth !== undefined ? el.querySelectorAll<HTMLElement>("[data-turn] > .ask__option")[Number(nth) - 1] : ends ? el.querySelector<HTMLElement>("[data-turn] .ask__send:enabled") : undefined;
      if (go === undefined || go === null) return;
      e.preventDefault();
      e.stopPropagation();
      go.click();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [keys]);

  return (
    <div ref={card} className="asks" onPointerDownCapture={takeKeys} onFocusCapture={takeKeys}>
      {questions.map((q, i) => {
        const mine = over ? optionsIn(q, question.answers?.[q.question]) : marks[i]!, mineTurn = !over && !sent && i === turn;
        return (
          <section key={i} className="ask" role="group" aria-label={windowText("moss.bots.named.questionFrom", { name, question: q.question })} data-over={over || sent || undefined} data-ended={ended[i] || undefined} data-turn={mineTurn || undefined}>
            <p className="ask__question" dir="auto"><bdi>{q.question}</bdi></p>
            {q.options.map((o, n) => {
              const on = mine.includes(o.label);
              return (
                <button type="button" key={o.label} className="ask__option" disabled={over || sent} onMouseDown={stay} {...(q.multiSelect ? { role: "checkbox", "aria-checked": on } : { "aria-pressed": on })} onClick={() => press(i, o.label)}>
                  <span>
                    <bdi>{o.label}</bdi>
                    {o.preview !== undefined && <code dir="auto">{o.preview}</code>}
                  </span>
                  {on ? <MossIcon name="check" size={18} /> : keys && mineTurn && n < 9 ? <KeyCap>{`${MAC ? "⌥" : "Alt "}${n + 1}`}</KeyCap> : null}
                </button>
              );
            })}
            {q.multiSelect && !over && !sent && !ended[i] ? <button type="button" className="ask__send" disabled={mine.length === 0} onMouseDown={stay} onClick={() => end(i, [...mine])}>{windowText("moss.bots.done")}{keys && mineTurn ? <KeyCap /> : null}</button> : null}
          </section>
        );
      })}
      {!over && !sent && <button type="button" className="ask__skip" onMouseDown={stay} onClick={() => {
        setSent(true);
        skip().then(() => void picked.delete(key), () => setSent(false));
      }}>{windowText("moss.bots.skip")}</button>}
    </div>
  );
}
