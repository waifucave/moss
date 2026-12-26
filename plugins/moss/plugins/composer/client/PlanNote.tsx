import { windowLanguage } from "@waifucave/moss-plugin-sdk/ui";
// The card over the box when the plan of the session's agent runs out early (plan-note.ts): what it is, when the plan begins anew, a button to Usage,
// and the cross that puts it away. In one row, or, beside a wide panel, in three lines with the button under the words.
import { IconCross, IconGauge } from "./icons";
import { S } from "./strings";
import type { ComposerPlanNote } from "./types";

/** "at 11:00 PM" on the same day; the day with it otherwise. */
export function resetsWhen(at: number, now: number): string {
  const d = new Date(at), hour = d.toLocaleString(windowLanguage(), { hour: "numeric", minute: "2-digit" });
  return d.toDateString() === new Date(now).toDateString() ? `at ${hour}` : `${d.toLocaleString(windowLanguage(), { weekday: "short", month: "short", day: "numeric" })}, ${hour}`;
}

export function PlanNote({ note, onOpen, onAway }: ComposerPlanNote) {
  return (
    <div className="cl-composer__plan-room">
      <div className="cl-composer__plan" role="status" title={S.planUsed(note.used)}>
        <IconGauge />
        <span className="cl-composer__plan-words"><span>{S.plan[note.state](S.planWindow[note.window])}</span> <span className="cl-composer__plan-more">{S.planResets(resetsWhen(note.resetsAt, Date.now()))}</span></span>
        {onOpen !== undefined && <button type="button" className="cl-composer__plan-open" onClick={onOpen}>{S.planOpen}</button>}
        <button type="button" className="cl-composer__plan-away" aria-label={S.dismiss} title={S.dismiss} onClick={onAway}><IconCross /></button>
      </div>
    </div>
  );
}
