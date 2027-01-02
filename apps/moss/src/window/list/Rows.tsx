import { windowText } from "../window-text";
// The bots of the strip in the person's order, one face under the other, and the short bar at the window's edge that marks the chosen
// one and glides to the next. The arrow keys go from face to face (Home and End to the ends), Return opens the one the keyboard stands
// on. A face is dragged to its place with the mouse, or moved with Alt and the arrow keys. The pinned ones stand on top, a short line
// under them; over the line a bot is pinned or let go. While one is held nothing else changes places, and Escape puts it back.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { edgeScroll, landing, room, type Slot } from "./reorder";
import { BotItem } from "./BotItem";
import { barColour } from "./RailFace";
import type { BotRow } from "../../shared/view";

/** From one face to the next, the first one's place, and what the line under the pinned ones takes: HostRail's 56 point rows, 10
 *  apart, under 8 points, and a line of 1 with its own 10. */
export const PITCH = 66;
export const FIRST = 8;
export const LINE = 11;

interface Held { id: string; from: number; rows: Slot[]; line?: number; start: number; dy: number; at: number; to: { pinned: boolean; index: number }; dropped?: true }

const SETTLE_MS = 180;
const still = (): boolean => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

export function Rows(props: {
  onPlace: (id: string, to: { pinned: boolean; index: number }) => void;
  bots: BotRow[]; selected: string | undefined; waiting: ReadonlySet<string>;
  /** Others are still being read. */ more?: boolean;
  /** The card beside a face, when it is open: its id, and whose it is. */ tip?: { id: string; bot: string };
  onOpen: (id: string) => void; onMenu: (id: string, x: number, y: number) => void;
  /** The pointer rests on a face or the keyboard stands on it (`by`), and leaves it. */
  onLook: (id: string, by: "pointer" | "keyboard", y: number) => void; onLeave: (by: "pointer" | "keyboard") => void;
}) {
  const list = useRef<HTMLUListElement>(null);
  const [held, setHeld] = useState<Held | undefined>(undefined);
  /** The order while one is held, and after the drop until the engine's own word arrives. */
  const [kept, setKept] = useState<{ id: string; pinned: boolean }[] | undefined>(undefined);
  /** The face the keyboard was last on, and one the keyboard has just moved: it keeps the focus in its new place. */
  const [stood, setStood] = useState<string | undefined>(undefined);
  const stepped = useRef<string | undefined>(undefined);
  const now = useRef<Held | undefined>(undefined);
  now.current = held;
  const click = useRef(false);
  const pointer = useRef<{ id: string; from: number; y: number; at: number } | undefined>(undefined);
  const row = (id: string): HTMLElement | null => list.current?.querySelector(`[data-bot-row="${CSS.escape(id)}"]`) ?? null;
  useLayoutEffect(() => {
    if (now.current === undefined) setKept(undefined);
    const id = stepped.current;
    stepped.current = undefined;
    if (id !== undefined && document.activeElement !== row(id)) row(id)?.focus();
  }, [props.bots]);
  // The chosen bot is in view, wherever it was chosen.
  useEffect(() => {
    if (props.selected === undefined) return;
    setStood(undefined);
    row(props.selected)?.scrollIntoView?.({ block: "nearest" });
  }, [props.selected]);

  const by = new Map(props.bots.map((b) => [b.id, b] as const));
  const shown = kept === undefined ? props.bots : [
    ...kept.flatMap((k) => { const b = by.get(k.id); return b === undefined ? [] : [{ ...b, pinned: k.pinned }]; }),
    ...props.bots.filter((b) => !kept.some((k) => k.id === b.id)),
  ];
  const pinned = shown.filter((b) => b.pinned === true).length;
  const ids = shown.map((b) => b.id);
  const stop = stood !== undefined && ids.includes(stood) ? stood : props.selected !== undefined && ids.includes(props.selected) ? props.selected : ids[0];

  const follow = (y: number): void => {
    const h = now.current, ul = list.current;
    if (h === undefined || h.dropped || ul === null) return;
    const dy = y - ul.getBoundingClientRect().top + ul.scrollTop - h.start, own = h.rows[h.from]!;
    const land = landing(h.rows, h.from, own.top + own.height / 2 + dy, pinned, h.line);
    setHeld({ ...h, dy, ...land });
  };
  const letGo = (keep: boolean): void => {
    pointer.current = undefined;
    // The press that ended a drag opens nothing; the next one does.
    setTimeout(() => { click.current = false; }, 0);
    const h = now.current;
    if (h === undefined || h.dropped) return;
    const moved = keep && (h.at !== h.from || h.to.pinned !== (h.from < pinned));
    const rest = shown.filter((b) => b.id !== h.id).map((b) => ({ id: b.id, pinned: b.pinned === true }));
    const at = moved ? h.at : h.from, to = moved ? h.to : { pinned: h.from < pinned, index: 0 };
    // It slides into its place, then the list is as he left it. Right at the border the same place is above or below the line.
    const line = pinned > 0 && pinned < shown.length ? LINE : 0;
    const over = h.from >= pinned && to.pinned && at === pinned ? -line : h.from < pinned && !to.pinned && at === pinned - 1 ? line : 0;
    setHeld({ ...h, at, to, dy: h.rows[at]!.top - h.rows[h.from]!.top + over, dropped: true });
    setTimeout(() => {
      now.current = undefined;
      setHeld(undefined);
      if (!moved) { setKept(undefined); return; }
      rest.splice(at, 0, { id: h.id, pinned: to.pinned });
      setKept(rest);
      props.onPlace(h.id, to);
    }, still() ? 0 : SETTLE_MS);
  };

  useEffect(() => {
    if (held === undefined || held.dropped) return;
    const key = (e: globalThis.KeyboardEvent): void => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); letGo(false); } };
    const blur = (): void => letGo(false);
    let last = performance.now();
    let frame = requestAnimationFrame(function step() {
      const time = performance.now(), seconds = Math.min(0.1, (time - last) / 1000);
      last = time;
      const ul = list.current, p = pointer.current;
      if (ul !== null && p !== undefined) {
        const box = ul.getBoundingClientRect(), by = edgeScroll(p.at, box.top, box.bottom) * seconds, before = ul.scrollTop;
        if (by !== 0) { ul.scrollTop += by; if (ul.scrollTop !== before) follow(p.at); }
      }
      frame = requestAnimationFrame(step);
    });
    window.addEventListener("keydown", key, true);
    window.addEventListener("blur", blur);
    return () => { cancelAnimationFrame(frame); window.removeEventListener("keydown", key, true); window.removeEventListener("blur", blur); };
  }, [held?.id, held?.dropped]);

  const down = (e: PointerEvent<HTMLLIElement>, id: string, from: number): void => {
    click.current = false;
    if (e.button !== 0 || e.pointerType === "touch" || now.current !== undefined) return;
    props.onLeave("pointer");
    pointer.current = { id, from, y: e.clientY, at: e.clientY };
  };
  const move = (e: PointerEvent<HTMLLIElement>): void => {
    const p = pointer.current, ul = list.current;
    if (p === undefined || ul === null) return;
    p.at = e.clientY;
    if (now.current === undefined) {
      if (Math.abs(e.clientY - p.y) < 6 || shown.length < 2) return;
      const box = ul.getBoundingClientRect();
      const slot = (el: Element): Slot => { const r = el.getBoundingClientRect(); return { top: r.top - box.top + ul.scrollTop, height: r.height }; };
      const rows = [...ul.querySelectorAll("[data-bot-place]")].map(slot), line = ul.querySelector("[data-bot-line]");
      const under = line === null ? undefined : slot(line);
      const h: Held = { id: p.id, from: p.from, rows, ...(under === undefined ? {} : { line: under.top + under.height / 2 }), start: p.y - box.top + ul.scrollTop, dy: 0, at: p.from, to: { pinned: p.from < pinned, index: 0 } };
      e.currentTarget.setPointerCapture?.(e.pointerId);
      click.current = true;
      now.current = h;
      setKept(shown.map((b) => ({ id: b.id, pinned: b.pinned === true })));
    }
    follow(e.clientY);
  };
  /** Alt and an arrow: one place up or down; over the line it is pinned, or let go. */
  const step = (id: string, by: -1 | 1): void => {
    const from = shown.findIndex((b) => b.id === id), isPinned = from < pinned;
    if (from < 0 || now.current !== undefined) return;
    const index = isPinned ? from : from - pinned;
    const to = isPinned && by === 1 && index === pinned - 1 ? { pinned: false, index: 0 }
      : !isPinned && by === -1 && index === 0 ? (pinned > 0 ? { pinned: true, index: pinned } : undefined)
      : index + by >= (isPinned ? pinned : shown.length - pinned) || index + by < 0 ? undefined : { pinned: isPinned, index: index + by };
    if (to === undefined) return;
    stepped.current = id;
    props.onPlace(id, to);
  };
  const onKey = (e: KeyboardEvent<HTMLUListElement>): void => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const at = ids.indexOf((e.target as HTMLElement).getAttribute("data-bot-row") ?? "");
    if (at < 0) return;
    const to = e.key === "ArrowDown" ? Math.min(ids.length - 1, at + 1) : e.key === "ArrowUp" ? Math.max(0, at - 1) : e.key === "Home" ? 0 : e.key === "End" ? ids.length - 1 : undefined;
    if (to === undefined) return;
    e.preventDefault();
    row(ids[to]!)?.focus();
  };

  /** How far the row at `i` is from its place while one is held. */
  const shift = (i: number): number => (held === undefined ? 0 : shown[i]!.id === held.id ? held.dy : room(i, held.from, held.at, PITCH));
  const lineShift = held === undefined || held.to.pinned === held.from < pinned ? 0 : held.to.pinned ? PITCH : -PITCH;
  const lined = pinned > 0 && pinned < shown.length;
  const chosen = ids.indexOf(props.selected ?? "");
  const middle = (el: Element): number => { const r = el.getBoundingClientRect(); return r.top + r.height / 2; };
  return (
    <ul className={`rows${held !== undefined ? " is-moving" : ""}`} ref={list} onKeyDown={onKey} onScroll={() => props.onLeave("pointer")}>
      {chosen >= 0 ? (
        <li role="presentation" className={`rows__pick${held?.id === props.selected && held?.dropped !== true ? " is-held" : ""}`} data-pick={props.selected}
          style={{ transform: `translateY(${FIRST + chosen * PITCH + (lined && chosen >= pinned ? LINE : 0) + shift(chosen)}px)`, "--bar": barColour(shown[chosen]!) } as CSSProperties} />
      ) : null}
      {shown.flatMap((b, i) => {
        const y = shift(i);
        const face = (
          <li key={b.id} data-bot-place={b.id} data-pinned={b.pinned === true ? "" : undefined} className={held?.id === b.id ? `is-held${held.dropped ? " is-dropped" : ""}` : undefined}
            style={y === 0 ? undefined : { transform: `translateY(${y}px)` }}
            onPointerDown={(e) => down(e, b.id, i)} onPointerMove={move} onPointerUp={() => letGo(true)} onPointerCancel={() => letGo(false)}
            onClickCapture={(e) => { if (click.current) { click.current = false; e.preventDefault(); e.stopPropagation(); } }}
            onPointerEnter={(e) => { if (e.pointerType !== "touch" && pointer.current === undefined && now.current === undefined) props.onLook(b.id, "pointer", middle(e.currentTarget)); }}
            onPointerLeave={() => props.onLeave("pointer")}
            onFocus={(e) => { setStood(b.id); if (e.target.matches(":focus-visible")) props.onLook(b.id, "keyboard", middle(e.currentTarget)); }}
            onBlur={() => props.onLeave("keyboard")}>
            <BotItem bot={b} selected={b.id === props.selected} waiting={props.waiting.has(b.id)} stop={b.id === stop} {...(props.tip?.bot === b.id ? { describedBy: props.tip.id } : {})}
              onOpen={() => props.onOpen(b.id)} onMenu={(x, at) => props.onMenu(b.id, x, at)} onMove={(by) => step(b.id, by)} />
          </li>
        );
        return i === pinned && lined
          ? [<li key=" line" role="presentation" className="rows__line" data-bot-line style={lineShift === 0 ? undefined : { transform: `translateY(${lineShift}px)` }} />, face] : [face];
      })}
      {props.more === true ? <li role="presentation" className="rows__more" title={windowText("moss.bots.loadingYourOtherBots")} /> : null}
    </ul>
  );
}
