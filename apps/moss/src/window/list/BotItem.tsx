// One bot in the strip: its living face with its dots. Its name, what it is doing, and whether it is unread are the button's own
// words, for a screen reader; the eye finds them in the card beside a face (BotTip.tsx).
import type { MouseEvent } from "react";
import { MoodWords } from "../faces/Face";
import { RailFace } from "./RailFace";
import type { BotRow } from "../../shared/view";

export function BotItem(props: { bot: BotRow; /** Its number among the first nine: Cmd with it opens the bot. */ digit?: number; selected: boolean; waiting: boolean; /** The one bot the Tab key stops at. */ stop: boolean; describedBy?: string; onOpen: () => void; onMenu: (x: number, y: number) => void; /** Alt and an arrow key: a place up or down. */ onMove: (by: -1 | 1) => void }) {
  const b = props.bot;
  return (
    <button type="button" className={`row${props.selected ? " is-on" : ""}${b.unread ? " is-unread" : ""}`} data-bot-row={b.id} onClick={props.onOpen}
      tabIndex={props.stop ? 0 : -1} aria-current={props.selected ? "true" : undefined} aria-haspopup="menu" aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" aria-describedby={props.describedBy}
      onContextMenu={(e: MouseEvent<HTMLButtonElement>) => { e.preventDefault(); props.onMenu(e.clientX, e.clientY); }}
      onKeyDown={(e) => {
        if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
          e.preventDefault();
          const r = e.currentTarget.getBoundingClientRect();
          props.onMenu(r.right - 8, r.top + 12);
        }
        if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) { e.preventDefault(); props.onMove(e.key === "ArrowUp" ? -1 : 1); }
      }}>
      <RailFace bot={b} waiting={props.waiting} />
      {props.digit !== undefined ? <kbd className="key-hint" aria-hidden="true">{props.digit}</kbd> : null}
      <span className="visually-hidden">
        <span className="row__name">{b.name}</span>{", "}
        <Doing bot={b} waiting={props.waiting} />
        {b.unread ? ", unread" : null}
        {b.pinned === true ? ", pinned" : null}
      </span>
    </button>
  );
}

/** What a bot is doing, in words; one that waits for the person says so first. */
export function Doing(props: { bot: BotRow; waiting: boolean }) {
  const b = props.bot;
  return <MoodWords mood={props.waiting ? "asking" : b.mood} {...(b.tool !== undefined && !props.waiting ? { tool: b.tool } : {})} />;
}
