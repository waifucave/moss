// The slash menu over the message box: the short first menu or the list of what matches, a second menu beside it, and the marked row's one
// sentence beside that. The box keeps the focus and its keys come here (`keys`), so one types, moves and picks without leaving it.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { iconComponent } from "@waifucave/moss-plugin-sdk/ui";
import type { SlashGroup, SlashRow } from "./slash-rows";
import { S } from "./strings";

const IconCheck = iconComponent("check", 14, "cl-menu__mark");
const IconChevronRight = iconComponent("chevron-right", 14, "cl-menu__mark");

export interface SlashMenuProps {
  /** What is typed: another line starts the menu at its top. */
  line: string;
  groups: SlashGroup[];
  /** The plugin's command Enter may run without a pick by the arrows. */
  armed?: string;
  /** Said when nothing matches. */
  empty: string;
  open: boolean;
  field: RefObject<HTMLTextAreaElement | null>;
  onLine: (line: string) => void;
  onDismiss: () => void;
}

const flat = (groups: readonly SlashGroup[]): SlashRow[] => groups.flatMap((g) => g.rows);

/** The menu, what its keys do, and what the box says of it to a screen reader. */
export function useSlashMenu({ line, groups, armed, empty, open, field, onLine, onDismiss }: SlashMenuProps): { node: ReactNode; keys: (e: KeyboardEvent<HTMLTextAreaElement>) => boolean; pick: () => void; aria: Record<string, unknown> } {
  const id = useId();
  const [first, setFirst] = useState(-1);
  const [second, setSecond] = useState(-1);
  const [openKey, setOpenKey] = useState<string | undefined>(undefined);
  const [byArrows, setByArrows] = useState(false);
  useEffect(() => { setFirst(line === "/" ? -1 : 0); setSecond(-1); setOpenKey(undefined); setByArrows(false); }, [line, open]);

  const rows = flat(groups);
  const at = first < 0 ? -1 : Math.min(first, rows.length - 1);
  const opened = open ? rows.find((r) => r.key === openKey && r.choices !== undefined) : undefined;
  const inner = opened?.choices!() ?? [];
  const innerRows = flat(inner);
  const inside = opened !== undefined && second >= 0 ? Math.min(second, innerRows.length - 1) : -1;
  const marked = inside >= 0 ? innerRows[inside] : at >= 0 ? rows[at] : undefined;

  const enter = (row: SlashRow) => {
    // A choice under All commands needs the first menu for its own list.
    if (innerRows.includes(row) && row.line !== undefined) return onLine(row.line);
    const list = flat(row.choices!());
    setOpenKey(row.key);
    setSecond(Math.max(0, list.findIndex((r) => r.checked)));
    setByArrows(true);
  };
  const run = (row: SlashRow | undefined, sure: boolean) => {
    if (row === undefined) return;
    if (row.choices !== undefined) return enter(row);
    if (row.off || row.pick === undefined) return;
    // A plugin's command that could be another one: its name is written out instead, and the next Enter runs it.
    if (row.careful && !sure && !byArrows && row.key !== armed) return;
    row.pick();
  };
  const pick = () => run(marked, false);

  const keys = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    const el = e.currentTarget;
    const plain = !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey;
    const atEnd = el.selectionStart === el.value.length && el.selectionEnd === el.value.length;
    const take = () => { e.preventDefault(); return true; };
    if (e.key === "Escape") {
      e.stopPropagation();
      if (inside >= 0) { setSecond(-1); setOpenKey(undefined); } else onDismiss();
      return take();
    }
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && plain) {
      const down = e.key === "ArrowDown";
      const move = (now: number, n: number) => (n === 0 ? -1 : now < 0 ? (down ? 0 : n - 1) : (now + (down ? 1 : n - 1)) % n);
      if (inside >= 0) setSecond(move(inside, innerRows.length));
      else { setFirst(move(at, rows.length)); setOpenKey(undefined); }
      setByArrows(true);
      return take();
    }
    if (e.key === "ArrowRight" && plain && atEnd && marked?.choices !== undefined) { enter(marked); return take(); }
    if (e.key === "ArrowLeft" && plain && inside >= 0) { setSecond(-1); setOpenKey(undefined); return take(); }
    if (e.key === "Tab" && !e.shiftKey && marked?.line !== undefined) { onLine(marked.line); return take(); }
    if (e.key === "Enter" && !e.shiftKey && !e.altKey) {
      if (!e.repeat) pick();
      return take();
    }
    return false;
  };

  // The second menu and the note stand where there is room: beside, else over the first and as the menu's last line.
  const place = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(Infinity);
  useLayoutEffect(() => {
    const el = place.current;
    if (!open || !el) return;
    const measure = () => {
      standAtWords(el, field.current);
      let edge = document.documentElement.clientWidth;
      for (let p = el.parentElement; p !== null; p = p.parentElement) if (getComputedStyle(p).overflowX !== "visible") { edge = Math.min(edge, p.getBoundingClientRect().right); break; }
      setRoom(edge > 0 ? edge - el.getBoundingClientRect().left : Infinity);
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [open, field]);

  const markedEl = useRef<HTMLDivElement>(null);
  const note = useRef<HTMLDivElement>(null);
  const beside = room - (opened === undefined ? FIRST : FIRST + SECOND) >= NOTE_MIN;
  useLayoutEffect(() => {
    const row = markedEl.current;
    row?.scrollIntoView?.({ block: "nearest" });
    const n = note.current;
    const box = place.current;
    if (box) { standAtWords(box, field.current); standBeside(box); }
    if (!row || !n || !box) return;
    const [r, b] = [row.getBoundingClientRect(), box.getBoundingClientRect()];
    // Level with its row, never past the menu's own end. The menus stand over the box, so this is mostly above it.
    n.style.top = `${Math.min(r.top, (row.closest(".cl-slash__menu") ?? box).getBoundingClientRect().bottom - n.offsetHeight) - b.top}px`;
    n.style.left = `${r.right - b.left + 9}px`;
    n.style.maxWidth = `${Math.min(260, room - (r.right - b.left) - 20)}px`;
  });

  const draw = (row: SlashRow, i: number, deep: boolean) => {
    const on = row === marked;
    return (
      <div
        key={row.key} id={`${id}-${deep ? "b" : "a"}-${i}`} ref={on ? markedEl : undefined}
        role="option" aria-selected={on} aria-disabled={row.off || undefined} aria-expanded={row.choices !== undefined ? row === opened : undefined}
        aria-label={[row.label, row.value ?? row.whose].filter(Boolean).join(", ")}
        className="cl-menu__item cl-slash__row" data-on={on || row === opened || undefined} data-quiet={row.quiet || undefined}
        // The box keeps the focus: the click runs inside its own gesture.
        onMouseDown={(e) => e.preventDefault()}
        onMouseMove={() => {
          if (on) return;
          setByArrows(false);
          if (deep) return setSecond(i);
          setFirst(i); setSecond(-1); setOpenKey(row.choices !== undefined ? row.key : undefined);
        }}
        onClick={() => run(row, true)}
      >
        <span className="cl-menu__words"><span className="cl-menu__line"><span className="cl-menu__label">{row.label}</span></span></span>
        {(row.value ?? row.whose) !== undefined && <span className="cl-menu__value cl-slash__value">{row.value ?? row.whose}</span>}
        {(row.choices !== undefined || row.checked) && <span className="cl-menu__end" aria-hidden="true">{row.choices !== undefined ? <IconChevronRight /> : <IconCheck />}</span>}
      </div>
    );
  };
  const list = (of: SlashGroup[], deep: boolean) => {
    let i = -1;
    return of.map((g, k) => (
      <div key={g.title ?? k} className="cl-menu__section" role="group" aria-label={g.title}>
        {g.title !== undefined && <div className="cl-menu__title">{g.title}</div>}
        {g.rows.map((row) => { i++; return draw(row, i, deep); })}
      </div>
    ));
  };
  const about = marked?.about;
  const foot = (deep: boolean) => (about !== undefined && !beside && (inside >= 0) === deep ? <p className="cl-menu__note cl-slash__foot">{about}</p> : null);

  const node = open ? (
    <div ref={place} className="cl-slash" style={room < Infinity ? { ["--cl-slash-room" as string]: `${room}px` } : undefined}>
      <Scrolling className="cl-slash__first" id={`${id}-list`} label={S.slashMenu} foot={foot(false)}>
        {rows.length === 0 ? <div className="cl-menu__intro" role="presentation">{empty}</div> : list(groups, false)}
      </Scrolling>
      {opened !== undefined && <Scrolling className="cl-slash__second" id={`${id}-more`} label={opened.label} foot={foot(true)}>{list(inner, true)}</Scrolling>}
      {about !== undefined && beside && <div ref={note} className="cl-slash__note" role="note">{about}</div>}
    </div>
  ) : null;

  return {
    node, keys, pick,
    aria: open ? {
      role: "combobox", "aria-expanded": true, "aria-controls": `${id}-list`, "aria-autocomplete": "list" as const,
      ...(marked !== undefined ? { "aria-activedescendant": inside >= 0 ? `${id}-b-${inside}` : `${id}-a-${at}` } : {}),
    } : {},
  };
}

/** From the first menu's own edge to its rows' words, and from its foot to the line under it (4 of the 8 are the sheet's). */
const TO_WORDS = 16;
const OVER_LINE = 4;

/** The first menu stands over what is typed: its rows' words begin where the typed ones do, its foot just over their first line, so it lies partly over the box
 *  (measured beside the look reference, 2026-12-26). Never further left than the box itself. */
export function slashSpot({ words, box, composer }: { words: { left: number; top: number }; box: { left: number }; composer: { left: number; top: number } }): { left: number; top: number } {
  return { left: Math.max(box.left, words.left - TO_WORDS) - composer.left, top: words.top - OVER_LINE - composer.top };
}

function standAtWords(place: HTMLElement, field: HTMLElement | null): void {
  const composer = place.offsetParent?.getBoundingClientRect(), box = field?.closest(".cl-composer__box")?.getBoundingClientRect();
  if (field === null || composer === undefined || box === undefined) return;
  const at = field.getBoundingClientRect(), look = getComputedStyle(field);
  const spot = slashSpot({ words: { left: at.left + (parseFloat(look.paddingLeft) || 0), top: at.top + (parseFloat(look.paddingTop) || 0) }, box, composer });
  place.style.left = `${spot.left}px`;
  place.style.top = `${spot.top}px`;
}

/** A menu's least distance to the window's end, as in the owner's pictures (2026-12-23). */
const EDGE = 7;

/** The second menu stands beside the row that opened it: its first row level with that one, moved up only until it fits in the window (or in what
 *  clips it there). A long one may cover the box. */
function standBeside(box: HTMLElement): void {
  const second = box.querySelector<HTMLElement>(".cl-slash__second");
  const from = box.querySelector('.cl-slash__first [aria-expanded="true"]')?.getBoundingClientRect();
  const row = second?.querySelector('[role="option"]')?.getBoundingClientRect();
  if (!second || !from || !row) return;
  const s = second.getBoundingClientRect();
  // How far its first row stands under its top, wherever its list is scrolled to.
  const inset = row.top - s.top + (second.querySelector(".cl-slash__list")?.scrollTop ?? 0);
  // Out of the window's sight (scrolled away) the window clips nothing.
  const seen = document.documentElement.clientHeight;
  let end = from.bottom <= seen ? seen : Infinity;
  for (let p = box.parentElement; p !== null; p = p.parentElement) if (/auto|scroll|hidden|clip/.test(getComputedStyle(p).overflowY)) { end = Math.min(end, p.getBoundingClientRect().bottom); break; }
  const foot = Math.min(from.top - inset + s.height, end - EDGE);
  second.style.bottom = `${box.getBoundingClientRect().bottom - foot}px`;
}

/** The two menus' widths with the gap after each, and the least a note needs beside them. */
const FIRST = 262;
const SECOND = 242;
const NOTE_MIN = 180;

/** A menu whose list scrolls under soft edges, drawn only on a side that has more. */
function Scrolling({ className, id, label, foot, children }: { className: string; id: string; label: string; foot: ReactNode; children: ReactNode }) {
  const list = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ up: false, down: false });
  const look = useCallback(() => {
    const el = list.current;
    if (!el) return;
    const up = el.scrollTop > 1;
    const down = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
    setMore((m) => (m.up === up && m.down === down ? m : { up, down }));
  }, []);
  useLayoutEffect(look);
  return (
    <div className={`cl-menu cl-slash__menu ${className}`}>
      <div className="cl-slash__scroll" data-up={more.up || undefined} data-down={more.down || undefined}>
        <div ref={list} id={id} className="cl-slash__list" role="listbox" aria-label={label} onScroll={look}>{children}</div>
      </div>
      {foot}
    </div>
  );
}
