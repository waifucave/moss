// A session a project's main agent started, where it started it: its name as a row of its own, with what it does now. A press opens it.
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import type { MessageContext } from "../context";
import { RunningDots } from "../Running";
import { S } from "../strings";

export function StartedSession({ unit, ctx }: { unit: { title: string; session?: string }; ctx: MessageContext }) {
  const live = unit.session === undefined ? undefined : ctx.members?.[unit.session];
  const title = live?.title ?? unit.title, open = ctx.actions.onOpenAgent;
  const body = (
    <>
      <MossIcon name="chat" size={14} className="cl-conv-icon" />
      <span className="cl-conv-started__title">{title}</span>
      {(unit.session === undefined || live?.state === "working") && <RunningDots />}
      {live?.state === "needs" && <span className="cl-conv-started__needs">{S.needsYou}</span>}
    </>
  );
  return (
    <div className="cl-conv-started">
      <p>{unit.session === undefined ? S.startingSession : S.startedSession}</p>
      {unit.session !== undefined && open !== undefined
        ? <button type="button" className="cl-conv-started__row" onClick={() => open(unit.session!)}>{body}</button>
        : <span className="cl-conv-started__row">{body}</span>}
    </div>
  );
}
