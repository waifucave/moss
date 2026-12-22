import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { useContext, useId, useState } from "react";
import { Formula } from "../../math";
import { BlockContext } from "../block-context";
import { words, type RenderProps } from "../components";
import { button, entries, group, row, texts } from "./common";
import { Breakdown, Grapher, Plot, Trajectory } from "./plots";

function Quiz({ props }: RenderProps) {
  const { live } = useContext(BlockContext);
  const id = useId();
  const questions = entries(props.questions);
  const [picked, choose] = useState("");
  const [results, set] = useState<boolean[]>([]);
  const [index, go] = useState(0);
  const q = questions[index];
  if (!q) return <output>{results.filter(Boolean).length} of {questions.length} correct</output>;
  const graded = index < results.length;
  const choices = texts(q.choices);
  if (!choices.includes(words(q.answer))) return <>Answer unavailable</>;
  return <div key={index} className={group}>
    <strong>{index + 1}. {words(q.prompt)}</strong>
    {choices.map((choice, i) => <label key={i} className={row}>
      <input type="radio" name={id} disabled={live || graded} checked={choice === picked} onChange={() => choose(choice)} />{choice}
    </label>)}
    {!!q.hint && <details><summary>Hint</summary>{words(q.hint)}</details>}
    {graded && <output>{results[index] ? "Correct" : "Answer · " + words(q.answer)} {words(q.explanation)}</output>}
    <div className={row}>{graded ?
      <button type="button" className={button} disabled={live} onClick={() => { go(index+1); choose(""); }}>{index+1 === questions.length ? "Finish" : "Next question"}</button> :
      <button type="button" className={button} disabled={live || !picked} onClick={() => set([...results, picked === q.answer])}>Check answer</button>}
    </div>
  </div>;
}

function Deck({ props }: RenderProps) {
  const cards = entries(props.cards);
  const [queue, set] = useState(() => cards.map((_, i) => i));
  const [flipped, flip] = useState(false);
  const { live } = useContext(BlockContext);
  const card = cards[queue[0] ?? -1];
  return <div className={group}>
    <strong>{card ? words(card.front) : "Review complete"}</strong>
    {card && <small>{queue.length} remaining</small>}
    {flipped && card && <output>{words(card.back)}</output>}
    <div className={row}>
      {!card ? <button type="button" disabled={live} className={button} onClick={() => set(cards.map((_, i) => i))}>Restart</button> :
        !flipped ? <button type="button" disabled={live} className={button} onClick={() => flip(true)}>Show answer</button> :
          ["Review again", "Got it"].map((label, i) => <button key={i} type="button" disabled={live} className={button}
            onClick={() => { set(i ? queue.slice(1) : [...queue.slice(1), queue[0]!]); flip(false); }}>{label}</button>)}
    </div>
  </div>;
}

function Flow({ props }: RenderProps) {
  const { live } = useContext(BlockContext);
  const steps = entries(props.steps);
  const [selected, select] = useState(0);
  const titles = steps.map(s => words(s.title));
  return <div className="cl-code-list">
    {steps.map((s, i) => {
      const next = s.next == null ? titles.slice(i+1, i+2) : texts(s.next);
      return <div key={i} className={group}>
        <div className={row}>
          <button type="button" className={button} disabled={live} aria-pressed={selected === i} onClick={() => select(i)}>{titles[i]}</button>
          {next.map((title, j) => <button type="button" key={j} className={button} disabled={live || !titles.includes(title)}
            aria-label={`Go to ${title}`} onClick={() => select(titles.indexOf(title))}>
            <MossIcon className="cl-code-direction" name="arrow-right" size={14} /> {title}
          </button>)}
          {!next.length && <small>End</small>}
        </div>
        {selected === i && <output>{words(s.detail)}</output>}
      </div>;
    })}
  </div>;
}

export const learningTools = {
  Quiz, Deck, Flow, Breakdown, Grapher, Plot, Trajectory,
  Equation: ({ props }: RenderProps) => <Formula source={"$$" + words(props.tex) + "$$"} />,
  Step: () => null, Flashcard: () => null, Question: () => null, Point: () => null, Slice: () => null,
};
