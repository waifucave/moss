// A session the agent proposes: a card with its name, the whole task and where it would work. Start begins it as the person's own, Not now sets it aside;
// the agent goes on meanwhile either way. Decided, here or on another device, the same place says what became of it: the session, which a press opens, or
// one quiet line.
import { errorWords } from "@waifucave/moss-plugin-sdk/ui";
import { Answer, Answers } from "@waifucave/moss-plugin-sdk/answers";
import { useId, useState } from "react";
import type { MessageContext } from "../context";
import { S } from "../strings";
import type { ProposalItem } from "../types";
import { Cut } from "./Cut";
import { StartedSession } from "./StartedSession";

/** The folder as the person calls it, and the environment it is on (`home/Studio/work/shop`). */
export function placeOf(root: string): { folder: string; environment?: string } {
  const [home, environment, ...rest] = root.split("/");
  return home === "home" && environment ? { folder: rest.at(-1) ?? environment, environment } : { folder: root };
}

export function ProposedSession({ item, ctx }: { item: ProposalItem; ctx: MessageContext }) {
  const [going, setGoing] = useState<"start" | "aside" | undefined>();
  const [failed, setFailed] = useState<string | undefined>();
  const name = useId();
  if (item.state === "started") return <StartedSession unit={{ title: item.title, ...(item.session === undefined ? {} : { session: item.session }), ...(item.knows === true ? { knows: true as const } : {}) }} ctx={ctx} was />;
  if (item.state === "dismissed") return <p className="cl-conv-proposal__aside">{S.proposalAside(item.title)}</p>;
  const answer = ctx.actions.onAnswerProposal;
  const press = (start: boolean) => {
    setGoing(start ? "start" : "aside");
    setFailed(undefined);
    // (The card changes when the record comes; until then it waits.)
    answer?.(item.proposal, start).catch((err: unknown) => { setGoing(undefined); setFailed(err instanceof Error && err.message !== "" ? errorWords(err) : S.proposalFailed); });
  };
  const at = item.root === undefined ? undefined : placeOf(item.root);
  return (
    <section className="cl-conv-ask cl-conv-proposal" data-kind="proposal" aria-labelledby={name}>
      <p className="cl-conv-proposal__title" id={name} dir="auto"><bdi>{item.title}</bdi></p>
      <div className="cl-conv-proposal__task"><Cut height={120}><p dir="auto">{item.task}</p></Cut></div>
      <div className="cl-conv-ask__foot">
        <span className="cl-conv-proposal__where" title={item.root}>
          {at !== undefined && <span>{S.proposalWhere(at.folder, at.environment, item.worktree === true)}</span>}
          <span className="cl-conv-proposal__knows">{item.knows === true ? S.proposalKnows : S.proposalFresh}</span>
        </span>
        {answer !== undefined && (
          <Answers className="cl-conv-ask__answers">
            <Answer plain disabled={going !== undefined} onPress={() => press(false)}>{S.proposalNotNow}</Answer>
            <Answer main disabled={going !== undefined} onPress={() => press(true)}>{going === "start" ? S.proposalStarting : S.proposalStart}</Answer>
          </Answers>
        )}
      </div>
      {failed !== undefined && <div className="cl-conv-question__failed" role="alert">{failed}</div>}
    </section>
  );
}
