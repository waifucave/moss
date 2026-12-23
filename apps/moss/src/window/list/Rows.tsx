// The bots of the strip, one face under the other, and the short bar at the window's edge that marks the chosen one and glides to the
// next. The arrow keys go from face to face (Home and End to the ends), Return opens the one the keyboard stands on.
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { BotItem } from "./BotItem";
import { barColour } from "./RailFace";
import type { BotRow } from "../../shared/view";

/** From one face to the next, and the first one's place: HostRail's 56 point rows, 10 apart, under 8 points. */
export const PITCH = 66;
export const FIRST = 8;

export function Rows(props: {
  bots: BotRow[]; selected: string | undefined; waiting: ReadonlySet<string>;
  /** Others are still being read. */ more?: boolean;
  /** The card beside a face, when it is open: its id, and whose it is. */ tip?: { id: string; bot: string };
  onOpen: (id: string) => void; onMenu: (id: string, x: number, y: number) => void;
  /** The pointer rests on a face or the keyboard stands on it (`by`), and leaves it. */
  onLook: (id: string, by: "pointer" | "keyboard", y: number) => void; onLeave: (by: "pointer" | "keyboard") => void;
}) {
  const list = useRef<HTMLUListElement>(null);
  /** The face the keyboard was last on. */
  const [stood, setStood] = useState<string | undefined>(undefined);
  const ids = props.bots.map((b) => b.id);
  const stop = stood !== undefined && ids.includes(stood) ? stood : props.selected !== undefined && ids.includes(props.selected) ? props.selected : ids[0];
  const row = (id: string): HTMLElement | null => list.current?.querySelector(`[data-bot-row="${CSS.escape(id)}"]`) ?? null;
  // The chosen bot is in view, wherever it was chosen.
  useEffect(() => {
    if (props.selected === undefined) return;
    setStood(undefined);
    row(props.selected)?.scrollIntoView?.({ block: "nearest" });
  }, [props.selected]);
  const onKey = (e: KeyboardEvent<HTMLUListElement>): void => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const at = ids.indexOf((e.target as HTMLElement).getAttribute("data-bot-row") ?? "");
    if (at < 0) return;
    const to = e.key === "ArrowDown" ? Math.min(ids.length - 1, at + 1) : e.key === "ArrowUp" ? Math.max(0, at - 1) : e.key === "Home" ? 0 : e.key === "End" ? ids.length - 1 : undefined;
    if (to === undefined) return;
    e.preventDefault();
    row(ids[to]!)?.focus();
  };
  const middle = (el: Element): number => { const r = el.getBoundingClientRect(); return r.top + r.height / 2; };
  const chosen = props.bots.findIndex((b) => b.id === props.selected);
  return (
    <ul className="rows" ref={list} onKeyDown={onKey} onScroll={() => props.onLeave("pointer")}>
      {chosen >= 0 ? (
        <li role="presentation" className="rows__pick" data-pick={props.selected} style={{ transform: `translateY(${FIRST + chosen * PITCH}px)`, "--bar": barColour(props.bots[chosen]!) } as CSSProperties} />
      ) : null}
      {props.bots.map((b) => (
        <li key={b.id} data-bot-place={b.id}
          onPointerEnter={(e) => { if (e.pointerType !== "touch") props.onLook(b.id, "pointer", middle(e.currentTarget)); }}
          onPointerLeave={() => props.onLeave("pointer")}
          onFocus={(e) => { setStood(b.id); if (e.target.matches(":focus-visible")) props.onLook(b.id, "keyboard", middle(e.currentTarget)); }}
          onBlur={() => props.onLeave("keyboard")}>
          <BotItem bot={b} selected={b.id === props.selected} waiting={props.waiting.has(b.id)} stop={b.id === stop} {...(props.tip?.bot === b.id ? { describedBy: props.tip.id } : {})}
            onOpen={() => props.onOpen(b.id)} onMenu={(x, y) => props.onMenu(b.id, x, y)} />
        </li>
      ))}
      {props.more === true ? <li role="presentation" className="rows__more" title="Loading your other bots…" /> : null}
    </ul>
  );
}
