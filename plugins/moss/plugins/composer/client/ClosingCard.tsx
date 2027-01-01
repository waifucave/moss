// The card a session's agent left as it ended its turn (`SessionView.closing`), over the box: where things stand and, where the person has something to
// decide, its question with the answers it offers. A press sends that answer as their message. It is read in that order; the cross comes last.
import { Answer, Answers } from "@waifucave/moss-plugin-sdk/answers";
import { IconCross } from "./icons";
import { S } from "./strings";
import type { ComposerClosing } from "./types";

/** `keyed`: nothing waits in the message box, so its key presses the first answer. */
export function ClosingCard({ card, busy, onAnswer, onAway, keyed }: ComposerClosing & { keyed: boolean }) {
  return (
    <section className="cl-closing" aria-label={S.closing}>
      <p className="cl-closing__recap" dir="auto">{card.recap}</p>
      {card.ask !== undefined && <p className="cl-closing__ask" dir="auto">{card.ask}</p>}
      {card.actions !== undefined && (
        <Answers>
          {card.actions.map((words, i) => <Answer key={words} main={i === 0} keyed={i === 0 && keyed} disabled={busy} onPress={() => onAnswer(words)}><span className="cl-closing__words" dir="auto">{words}</span></Answer>)}
        </Answers>
      )}
      <button type="button" className="cl-composer__plan-away cl-closing__away" aria-label={S.dismiss} title={S.dismiss} onClick={onAway}><IconCross /></button>
    </section>
  );
}
