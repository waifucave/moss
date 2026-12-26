// A coding agent's question that no longer waits, where it was asked: the question in grey and what the person gave in a filled row of its own
// under it, with a tick. No heading, no buttons, none of the choices left aside. Several questions stand under each other, each with its row;
// several choices and the person's own words are one text in it, as many lines as they need, the tick in the middle. A question without an answer
// says why in grey, with no tick.
import type { ReactNode } from "react";
import type { MessageContext } from "../context";
import { IconCheck } from "../icons";
import { S } from "../strings";
import type { Question, QuestionItem } from "../types";
import { Cut } from "./Cut";

/** An agent marks the option it would take by ending its name with "(Recommended)": shown as a tag while it asks, and left out once answered. */
export const RECOMMENDED = /\s*\(recommended\)\s*$/i;
/** How much of a long answer shows before "Show more": eight lines. */
const ANSWER_HEIGHT = 160;

/** What was given, as it reads: the wire has one text for a question, its choices joined with ", " in the order they were picked and the own words
 *  last (`answerOf`); here the choices stand in the order they were offered. */
export function givenTo(question: Question, answer: string): string {
  const shown = (label: string) => label.replace(RECOMMENDED, "");
  const labels = question.options.map((o) => o.label).sort((a, b) => b.length - a.length);
  if (!question.multiSelect) return labels.includes(answer) ? shown(answer) : answer;
  const picked = new Set<string>();
  let rest = answer, own: string[] = [];
  for (let left = [...labels]; rest !== "";) {
    const label = left.find((l) => l !== "" && (rest === l || rest.startsWith(`${l}, `)));
    if (label === undefined) { own = [rest]; break; }
    picked.add(label);
    left = left.filter((l) => l !== label);
    rest = rest.slice(label.length + 2);
  }
  return [...question.options.filter((o) => picked.has(o.label)).map((o) => shown(o.label)), ...own].join(", ");
}

const Given = ({ children }: { children: string }) => (
  <dd className="cl-conv-answered__row">
    <div className="cl-conv-answered__words"><Cut height={ANSWER_HEIGHT}><p dir="auto"><bdi>{children}</bdi></p></Cut></div>
    <IconCheck />
  </dd>
);
const None = ({ children }: { children: ReactNode }) => <dd className="cl-conv-answered__row" data-none="">{children}</dd>;

export function CodeAnswered({ item, ctx }: { item: QuestionItem; ctx: MessageContext }) {
  const answered = item.state === "answered";
  const over = answered ? `${S.questionAnswered}${item.answeredOn === undefined ? "" : ` ${S.answeredOn(item.answeredOn)}`}`
    : item.state === "skipped" ? S.questionSkipped
    : item.state === "expired" ? S.questionExpired(ctx.botName)
    : item.withdrawnBy === "interrupt" ? S.questionWithdrawnInterrupt : S.questionWithdrawn;
  return (
    <section className="cl-conv-answered" data-kind="question" data-state={item.state} aria-label={over} title={answered && item.answeredOn !== undefined ? over : undefined}>
      {item.questions.map((q, i) => {
        const answer = answered ? item.answers?.[q.question] ?? "" : "";
        // Why there is none stands once, under the last of them.
        const none = answered ? S.questionSkippedOne : i === item.questions.length - 1 ? item.state === "skipped" ? S.questionSkippedOne : over : undefined;
        return (
          <dl key={i} className="cl-conv-answered__one">
            <dt dir="auto"><bdi>{q.question}</bdi></dt>
            {answer !== "" ? <Given>{givenTo(q, answer)}</Given> : none !== undefined && <None>{none}</None>}
          </dl>
        );
      })}
    </section>
  );
}
