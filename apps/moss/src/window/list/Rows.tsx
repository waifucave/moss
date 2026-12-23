// The bots of the left column in the person's order: a row is dragged to its place with the mouse, or moved with Alt and the arrow
// keys. The pinned ones stand on top, a line under them; over the line a bot is pinned or let go. While one is held nothing else
// changes places, and Escape puts it back.
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { edgeScroll, landing, room, type Slot } from "./reorder";
import { bridge } from "../bridge";
import { BotItem } from "./BotItem";
import type { BotRow } from "../../shared/view";

interface Held { id: string; from: number; rows: Slot[]; line?: number; start: number; dy: number; at: number; to: { pinned: boolean; index: number }; dropped?: true }

const SETTLE_MS = 150;
const still = (): boolean => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

export function Rows(props: { bots: BotRow[]; selected: string | undefined; /** A search is on: its hits can't be moved. */ fixed: boolean; onOpen: (id: string) => void; onMenu: (id: string, x: number, y: number) => void }) {
  const list = useRef<HTMLUListElement>(null);
  const [held, setHeld] = useState<Held | undefined>(undefined);
  /** The order while one is held, and after the drop until the engine's own word arrives. */
  const [kept, setKept] = useState<{ id: string; pinned: boolean }[] | undefined>(undefined);
  const now = useRef<Held | undefined>(undefined);
  now.current = held;
  const click = useRef(false);
  const pointer = useRef<{ id: string; from: number; x: number; y: number; at: number } | undefined>(undefined);
  useLayoutEffect(() => { if (now.current === undefined) setKept(undefined); }, [props.bots]);

  const by = new Map(props.bots.map((b) => [b.id, b] as const));
  const shown = kept === undefined ? props.bots : [
    ...kept.flatMap((k) => { const b = by.get(k.id); return b === undefined ? [] : [{ ...b, pinned: k.pinned }]; }),
    ...props.bots.filter((b) => !kept.some((k) => k.id === b.id)),
  ];
  const pinned = shown.filter((b) => b.pinned === true).length;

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
    const own = h.rows[h.from]!, next = h.rows[at]!, last = h.rows[pinned - 1], first = h.rows[pinned];
    const line = last === undefined || first === undefined ? 0 : first.top - last.top - last.height;
    const over = h.from >= pinned && to.pinned && at === pinned ? -line : h.from < pinned && !to.pinned && at === pinned - 1 ? line : 0;
    setHeld({ ...h, at, to, dy: next.top - own.top + over, dropped: true });
    setTimeout(() => {
      now.current = undefined;
      setHeld(undefined);
      if (!moved) { setKept(undefined); return; }
      rest.splice(at, 0, { id: h.id, pinned: to.pinned });
      setKept(rest);
      bridge().placeBot(h.id, to);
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
    if (props.fixed || e.button !== 0 || e.pointerType === "touch" || now.current !== undefined) return;
    pointer.current = { id, from, x: e.clientX, y: e.clientY, at: e.clientY };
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
    if (props.fixed || from < 0 || now.current !== undefined) return;
    const index = isPinned ? from : from - pinned;
    const to = isPinned && by === 1 && index === pinned - 1 ? { pinned: false, index: 0 }
      : !isPinned && by === -1 && index === 0 ? (pinned > 0 ? { pinned: true, index: pinned } : undefined)
      : index + by >= (isPinned ? pinned : shown.length - pinned) ? undefined : { pinned: isPinned, index: index + by };
    if (to !== undefined) bridge().placeBot(id, to);
  };

  const height = held?.rows[held.from]?.height ?? 0;
  const lineShift = held === undefined || held.to.pinned === held.from < pinned ? 0 : held.to.pinned ? height : -height;
  return (
    <ul className={`rows${held !== undefined ? " is-moving" : ""}`} ref={list}>
      {shown.flatMap((b, i) => {
        const own = held?.id === b.id;
        const y = held === undefined ? 0 : own ? held.dy : room(i, held.from, held.at, height);
        const row = (
          <li key={b.id} data-bot-place={b.id} data-pinned={b.pinned === true ? "" : undefined} className={own ? `is-held${held!.dropped ? " is-dropped" : ""}` : undefined}
            style={y === 0 ? undefined : { transform: `translateY(${y}px)` }}
            onPointerDown={(e) => down(e, b.id, i)} onPointerMove={move} onPointerUp={() => letGo(true)} onPointerCancel={() => letGo(false)}
            onClickCapture={(e) => { if (click.current) { click.current = false; e.preventDefault(); e.stopPropagation(); } }}>
            <BotItem bot={b} selected={b.id === props.selected} onOpen={() => props.onOpen(b.id)} onMenu={(x, at) => props.onMenu(b.id, x, at)} onMove={(by) => step(b.id, by)} />
          </li>
        );
        const line = i === pinned && pinned > 0 && !props.fixed
          ? [<li key=" line" role="presentation" className="rows__line" data-bot-line style={lineShift === 0 ? undefined : { transform: `translateY(${lineShift}px)` }} />] : [];
        return [...line, row];
      })}
    </ul>
  );
}
