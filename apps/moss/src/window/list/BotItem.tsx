// One bot in the left column: its living face, its name, the last line of its activity, the time and an unread dot.
import type { MouseEvent } from "react";
import { Face, MoodWords } from "../faces/Face";
import { shortTime } from "../bridge";
import type { BotRow } from "../../shared/view";

export function BotItem(props: { bot: BotRow; selected: boolean; onOpen: () => void; onMenu: (x: number, y: number) => void; /** Alt and an arrow key: a place up or down. */ onMove: (by: -1 | 1) => void }) {
  const b = props.bot;
  const line = b.last === undefined ? undefined : `${b.last.from === "user" ? "You: " : ""}${b.last.text}`;
  return (
    <button type="button" className={`row${props.selected ? " is-on" : ""}${b.unread ? " is-unread" : ""}`} data-bot-row={b.id} onClick={props.onOpen} aria-current={props.selected ? "true" : undefined} aria-haspopup="menu" aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
      onContextMenu={(e: MouseEvent<HTMLButtonElement>) => { e.preventDefault(); props.onMenu(e.clientX, e.clientY); }}
      onKeyDown={(e) => {
        if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
          e.preventDefault();
          const r = e.currentTarget.getBoundingClientRect();
          props.onMenu(r.left + 24, r.bottom - 8);
        }
        if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) { e.preventDefault(); props.onMove(e.key === "ArrowUp" ? -1 : 1); }
      }}>
      <Face name={b.name} {...(b.face !== undefined ? { face: b.face } : {})} mood={b.mood} size={44} />
      <span className="row__text">
        <span className="row__head">
          <span className="row__name">{b.name}</span>
          {b.last !== undefined ? <span className="row__time">{shortTime(b.last.at)}</span> : null}
        </span>
        <span className="row__line">
          <MoodWords mood={b.mood} {...(b.tool !== undefined ? { tool: b.tool } : {})} />
          {line !== undefined ? <span className="row__last">{line}</span> : null}
        </span>
      </span>
      {b.unread ? <span className="row__unread" aria-label="Unread" /> : null}
    </button>
  );
}
