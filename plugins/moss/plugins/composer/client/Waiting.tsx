// The messages that wait for the running turn's end, over the box: each a line with what can be done with it.
import { iconComponent } from "@waifucave/moss-plugin-sdk/ui";
import { IconArrowUp, IconCross } from "./icons";
import { S } from "./strings";
import type { ComposerWaiting } from "./types";

const IconEdit = iconComponent("edit", 16, "cl-composer-icon");

export function Waiting({ messages, joins }: { messages: readonly ComposerWaiting[]; joins: boolean }) {
  const now = joins ? S.waitingSendJoins : S.waitingSendStops;
  return (
    <ul className="cl-composer__waiting" aria-label={S.waiting}>
      {messages.map((m) => (
        <li key={m.id} className="cl-composer__waits">
          <span className="cl-composer__waits-text" title={m.text}>{m.text}</span>
          {m.attachments > 0 && <span className="cl-composer__waits-files">{S.waitingFiles(m.attachments)}</span>}
          <button type="button" className="cl-composer__waits-do" aria-label={now} title={now} onClick={m.onSendNow}><IconArrowUp /></button>
          {m.onEdit && <button type="button" className="cl-composer__waits-do" aria-label={S.waitingEdit} title={S.waitingEdit} onClick={m.onEdit}><IconEdit /></button>}
          <button type="button" className="cl-composer__waits-do" aria-label={S.waitingBack} title={S.waitingBack} onClick={m.onTakeBack}><IconCross /></button>
        </li>
      ))}
    </ul>
  );
}
