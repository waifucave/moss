// The line over the box when the plan of the session's agent runs out early (plan-note.ts): a press opens Usage, the cross puts it away.
import { IconCross, IconGauge } from "./icons";
import { S } from "./strings";
import type { ComposerPlanNote } from "./types";

const when = (at: number): string => new Date(at).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export function PlanNote({ note, onOpen, onAway }: ComposerPlanNote) {
  return (
    <div className="cl-composer__plan" role="status">
      <button type="button" className="cl-composer__plan-open" disabled={onOpen === undefined} onClick={onOpen}>
        <IconGauge />
        <span className="cl-composer__plan-words"><span>{S.plan[note.state](S.planWindow[note.window])}</span> <span className="cl-composer__plan-more">{S.planMore(note.used, when(note.resetsAt))}</span></span>
      </button>
      <button type="button" className="cl-composer__plan-away" aria-label={S.dismiss} title={S.dismiss} onClick={onAway}><IconCross /></button>
    </div>
  );
}
