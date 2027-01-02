// A coding agent's finished plan (`Question.plan`): what it wrote, whole, and under it the person's two answers. Start gives the session the level it had
// before it planned, which the card names and a press on it changes; Keep planning leaves everything as it is, and takes the person's words along when
// they write some. Once answered it is quiet, as a question that is over is: the plan's first part in grey, and what came of it.
import { ChoiceMenu, LEVEL_WORDS } from "@waifucave/moss-plugin-sdk/choice-menu";
import { Answer, Answers } from "@waifucave/moss-plugin-sdk/answers";
import { errorWords } from "@waifucave/moss-plugin-sdk/ui";
import { useRef, useState } from "react";
import type { MessageContext } from "../context";
import { IconArrowUp, IconCheck, IconChevronDown } from "../icons";
import { MarkdownText } from "../Markdown";
import { S } from "../strings";
import type { QuestionItem } from "../types";
import { CodeQuestion, OwnAnswer } from "./CodeQuestion";
import { useKeptAnswer } from "./kept-answer";
import { Cut } from "./Cut";

/** How much of a plan shows before "Show more": while it waits, and once it is over. */
const WAITING_HEIGHT = 560;
const OVER_HEIGHT = 120;
const LEVELS = ["read-only", "ask", "ask-risky", "accept-edits", "automatic"];
const START = "Start", KEEP = "Keep planning";

/** A coding agent's question, or its plan. */
export function CodeAsk(props: { item: QuestionItem; ctx: MessageContext }) {
  const plan = props.item.questions[0]?.plan;
  return plan === undefined ? <CodeQuestion {...props} /> : <PlanCard {...props} plan={plan} />;
}

export function PlanCard({ item, ctx, plan, initialWords = "", initialMenu = false }: { item: QuestionItem; ctx: MessageContext; plan: string; initialWords?: string; initialMenu?: boolean }) {
  const [words, setWords, done] = useKeptAnswer(ctx.session, item, () => initialWords);
  const [sent, setSent] = useState(false);
  const [failed, setFailed] = useState(false);
  const [menu, setMenu] = useState(initialMenu);
  const opener = useRef<HTMLButtonElement>(null);
  const text = <div className="cl-conv-md"><MarkdownText text={plan} onOpenLink={ctx.actions.onOpenLink} onOpenFile={ctx.actions.onOpenFile} onCopy={ctx.actions.onCopy} /></div>;
  if (item.state !== "pending") {
    const said = item.state === "answered" ? item.answers?.[item.questions[0]!.question] ?? "" : "";
    const started = said === START, none = said === "" || said === KEEP;
    return (
      <section className="cl-conv-answered cl-conv-plan" data-kind="question" data-state={item.state} aria-label={S.plan}>
        <div className="cl-conv-plan__text" data-over=""><Cut height={OVER_HEIGHT}>{text}</Cut></div>
        <div className="cl-conv-answered__row" data-none={none || undefined}>
          <div className="cl-conv-answered__words"><p dir="auto"><bdi>{started ? S.planStarted : said === KEEP || item.state === "skipped" ? S.planKept : none ? S.planOver : said}</bdi></p></div>
          {!none && <IconCheck />}
        </div>
      </section>
    );
  }
  const answer = ctx.actions.onAnswerPlan;
  const can = !sent && answer !== undefined;
  const own = words.trim() !== "";
  const say = (start: boolean) => {
    if (!can) return;
    setSent(true);
    setFailed(false);
    answer!(item.callId, start, own && !start ? words.trim() : undefined).then(done, () => { setSent(false); setFailed(true); });
  };
  const change = ctx.actions.onPlanLevel;
  /** Why the level it goes on with stayed as it was. */
  const [kept, setKept] = useState<string | undefined>(undefined);
  const level = ctx.planThen === undefined ? undefined : LEVEL_WORDS[ctx.planThen]?.short ?? ctx.planThen;
  return (
    <section className="cl-conv-question cl-conv-ask cl-conv-plan" data-kind="question" data-state="pending" aria-label={S.plan}>
      <p className="cl-conv-plan__head">{S.plan}</p>
      <div className="cl-conv-plan__text"><Cut height={WAITING_HEIGHT}>{text}</Cut></div>
      <div className="cl-conv-ask__option cl-conv-ask__own cl-conv-plan__own" data-selected={own || undefined}>
        <OwnAnswer value={words} disabled={!can} placeholder={S.planWords} {...(ctx.mic === undefined ? {} : { mic: ctx.mic })} onChange={setWords} onEnter={() => { if (own) say(false); }}
          go={own ? <button type="button" className="cl-conv-ask__go" aria-label={S.planSend} disabled={!can} onClick={() => say(false)}><IconArrowUp /></button> : null} />
      </div>
      <div className="cl-conv-ask__foot">
        {level !== undefined && (
          <span className="cl-conv-plan__level">
            <button ref={opener} type="button" className="cl-conv-plan__then" aria-haspopup="menu" aria-expanded={menu} aria-label={S.planThenIs(level)} title={S.planThenIs(level)} disabled={!can || change === undefined} onClick={() => setMenu((m) => !m)}>
              {level}<IconChevronDown />
            </button>
            {menu && change !== undefined && (
              <ChoiceMenu label={S.planThen} side="start" opener={opener} onClose={() => setMenu(false)} sections={[{ title: S.planThen, items: LEVELS.map((id) => ({
                id, label: LEVEL_WORDS[id]!.label, checked: id === ctx.planThen, onPick: () => { if (id !== ctx.planThen) { setKept(undefined); void change(id).catch((err: unknown) => { if (!/wasn't confirmed: nothing changed/.test(String(err))) setKept(errorWords(err)); }); } },
              })) }]} />
            )}
          </span>
        )}
        <Answers className="cl-conv-ask__answers">
          <Answer plain disabled={!can} onPress={() => say(false)}>{S.planKeep}</Answer>
          {/* Words that are written are for the agent: they go with the other answer, and are never lost to a press on this one. */}
          <Answer main keyed={ctx.keyCard === undefined} disabled={!can || own} onPress={() => say(true)}>{S.planStart}</Answer>
        </Answers>
      </div>
      {kept !== undefined && <div className="cl-conv-question__failed" role="alert">{kept}</div>}
      {failed && <div className="cl-conv-question__failed" role="alert">{S.questionSendFailed}</div>}
    </section>
  );
}
