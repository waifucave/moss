// A terminal the agent opened beside the conversation: one quiet line where it opened it, as its other steps look. A press brings the tab to
// the front, while it is there.
import { ToolIcon } from "@waifucave/moss-plugin-sdk/ui";
import type { MessageContext } from "../context";
import { S } from "../strings";

export function OpenedTerminal({ unit, ctx }: { unit: { title: string; tab: string }; ctx: MessageContext }) {
  const open = ctx.terminals?.includes(unit.tab) === true ? ctx.actions.onOpenTerminal : undefined;
  return (
    <div className="cl-conv-tools" data-kind="terminal" data-status="succeeded">
      <button type="button" className="cl-conv-tools__summary" disabled={open === undefined} onClick={() => open?.(unit.tab)}>
        <span className="cl-conv-tools__icon" data-icon="terminal" aria-hidden="true"><ToolIcon name="terminal" size={16} className="cl-conv-icon" running={false} /></span>
        <span className="cl-conv-tools__sentence" title={S.openedTerminal(unit.title)}>{S.openedTerminal(unit.title)}</span>
      </button>
    </div>
  );
}
