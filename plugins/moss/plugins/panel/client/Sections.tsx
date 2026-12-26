// The overview's sections, each folding, in the person's own order. A section is moved by the grip at its heading's end: dragged, or with
// the arrow keys once the keyboard is on it (Alt and an arrow on the title does the same). The others make room as it passes them;
// Escape puts it back. The parts stand in the document in that order, so the keyboard and a screen reader go through them as they are seen.
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { IconChevronDown, IconChevronRight, IconGrip } from "./icons";
import { edgeScroll, landing, moved, room, settled, type SectionId, type Slot } from "./order";
import { S } from "./strings";

const SETTLE_MS = 180;
/** How far the pointer goes before a press is a drag. */
const DRAG_FROM = 4;
const still = (): boolean => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

interface Held { id: string; from: number; at: number; dy: number; slots: Slot[]; dropped?: true }
interface Moves {
  shift: (id: string) => number;
  held?: { id: string; dropped: boolean } | undefined;
  /** Absent where there is nothing to move, or nobody keeps the order. */
  grip?: { down: (e: PointerEvent, id: string) => void; move: (e: PointerEvent) => void; up: () => void; cancel: () => void; key: (e: KeyboardEvent, id: string, title: string) => void };
}
const Moving = createContext<Moves>({ shift: () => 0 });

export function Section({ id, title, summary, children }: {
  id: SectionId;
  title: string;
  /** Shown at the end of the heading, open or folded. */
  summary?: ReactNode;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(true);
  const { shift, held, grip } = useContext(Moving);
  const canOpen = children !== undefined && children !== null && children !== false;
  const y = shift(id);
  return (
    <section className="cl-session__section" data-section={id} data-open={(open && canOpen) || undefined} data-held={held?.id === id ? (held.dropped ? "dropped" : "") : undefined} {...(y === 0 ? {} : { style: { transform: `translateY(${y}px)` } })}>
      <h3 className="cl-session__heading" {...(grip ? { onKeyDown: (e: KeyboardEvent) => grip.key(e, id, title) } : {})}>
        <button
          type="button"
          className="cl-session__toggle"
          aria-expanded={canOpen ? open : undefined}
          disabled={!canOpen}
          aria-label={canOpen ? (open ? S.fold(title) : S.unfold(title)) : title}
          onClick={() => setOpen((o) => !o)}
        >
          <span>{title}</span>
          {canOpen && (open ? <IconChevronDown /> : <IconChevronRight />)}
        </button>
        {grip && (
          <button
            type="button" className="cl-session__grip" aria-label={S.moveSection(title)} title={S.moveHow}
            onPointerDown={(e) => grip.down(e, id)} onPointerMove={grip.move} onPointerUp={grip.up} onPointerCancel={grip.cancel}
          >
            <IconGrip />
          </button>
        )}
        {summary !== undefined && <span className="cl-session__summary">{summary}</span>}
      </h3>
      {open && canOpen && <div className="cl-session__content">{children}</div>}
    </section>
  );
}

/** What scrolls the sections: the nearest box around them that does. */
function scrollerOf(el: HTMLElement | null): HTMLElement | undefined {
  for (let at = el; at !== null; at = at.parentElement) if (/auto|scroll/.test(getComputedStyle(at).overflowY) && at.scrollHeight > at.clientHeight) return at;
  return undefined;
}

export function Sections({ kind, parts, order, onOrder }: {
  kind: string;
  /** Those in sight; the others are absent or false. */
  parts: Record<SectionId, ReactNode>;
  order: readonly string[];
  onOrder?: ((order: string[]) => void) | undefined;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [held, setHeld] = useState<Held | undefined>(undefined);
  const now = useRef<Held | undefined>(undefined);
  now.current = held;
  const pointer = useRef<{ id: string; start: number; y: number } | undefined>(undefined);
  /** The grip or title the keyboard was on as it moved its section: it keeps the focus in the new place. */
  const refocus = useRef<{ id: string; on: string } | undefined>(undefined);
  const [said, setSaid] = useState("");
  const shown = order.filter((id) => { const p = (parts as Record<string, ReactNode>)[id]; return p !== undefined && p !== null && p !== false; });
  const list = shown.join();

  // A section came or went under the pointer: what was measured doesn't hold any more.
  useEffect(() => { pointer.current = undefined; setHeld((h) => (h?.dropped ? h : undefined)); }, [list]);
  useLayoutEffect(() => {
    const at = refocus.current;
    refocus.current = undefined;
    if (at !== undefined) root.current?.querySelector<HTMLElement>(`[data-section="${at.id}"] ${at.on}`)?.focus();
  }, [list]);

  const follow = (y: number): void => {
    const h = now.current, p = pointer.current, box = root.current?.getBoundingClientRect();
    if (h === undefined || h.dropped || p === undefined || box === undefined) return;
    const own = h.slots[h.from]!, last = h.slots.at(-1)!;
    const dy = Math.max(h.slots[0]!.top - own.top, Math.min(last.top + last.height - own.top - own.height, y - box.top - p.start));
    setHeld((now.current = { ...h, dy, at: landing(h.slots, h.from, dy) }));
  };
  const letGo = (keep: boolean): void => {
    const h = now.current;
    pointer.current = undefined;
    if (h === undefined || h.dropped) return;
    const at = keep ? h.at : h.from;
    // It slides into its place, then the document is in that order.
    setHeld((now.current = { ...h, at, dy: settled(h.slots, h.from, at), dropped: true }));
    setTimeout(() => {
      setHeld(undefined);
      if (at !== h.from) onOrder?.(moved(order, shown, h.id, at));
    }, still() ? 0 : SETTLE_MS);
  };

  const dragging = held !== undefined && !held.dropped;
  useEffect(() => {
    if (!dragging) return;
    const key = (e: globalThis.KeyboardEvent): void => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); letGo(false); } };
    const blur = (): void => letGo(false);
    const box = scrollerOf(root.current);
    let last = performance.now();
    let frame = requestAnimationFrame(function step() {
      const time = performance.now(), seconds = Math.min(0.1, (time - last) / 1000), p = pointer.current;
      last = time;
      if (box !== undefined && p !== undefined) {
        const r = box.getBoundingClientRect(), before = box.scrollTop;
        box.scrollTop += edgeScroll(p.y, r.top, r.bottom) * seconds;
        if (box.scrollTop !== before) follow(p.y);
      }
      frame = requestAnimationFrame(step);
    });
    window.addEventListener("keydown", key, true);
    window.addEventListener("blur", blur);
    return () => { cancelAnimationFrame(frame); window.removeEventListener("keydown", key, true); window.removeEventListener("blur", blur); };
  }, [dragging]); // eslint-disable-line react-hooks/exhaustive-deps

  const moves: Moves = {
    held: held && { id: held.id, dropped: held.dropped === true },
    shift: (id) => { const i = shown.indexOf(id); return held === undefined || i < 0 ? 0 : id === held.id ? held.dy : room(i, held.from, held.at, held.slots[held.from]!.height); },
    ...(onOrder === undefined || shown.length < 2 ? {} : { grip: {
      down: (e, id) => {
        const box = root.current?.getBoundingClientRect();
        if (e.button !== 0 || box === undefined || now.current !== undefined) return;
        e.currentTarget.setPointerCapture?.(e.pointerId);
        pointer.current = { id, start: e.clientY - box.top, y: e.clientY };
      },
      move: (e) => {
        const p = pointer.current, box = root.current?.getBoundingClientRect();
        if (p === undefined || box === undefined) return;
        p.y = e.clientY;
        if (now.current === undefined) {
          if (Math.abs(e.clientY - box.top - p.start) < DRAG_FROM) return;
          const from = shown.indexOf(p.id);
          if (from < 0) return;
          const slots = shown.map((id): Slot => { const r = root.current!.querySelector(`[data-section="${id}"]`)!.getBoundingClientRect(); return { top: r.top - box.top, height: r.height }; });
          now.current = { id: p.id, from, at: from, dy: 0, slots };
        }
        follow(e.clientY);
      },
      up: () => letGo(true),
      cancel: () => letGo(false),
      key: (e, id, title) => {
        if (e.ctrlKey || e.metaKey || e.shiftKey || now.current !== undefined) return;
        const grip = (e.target as HTMLElement).closest(".cl-session__grip") !== null;
        if (!grip && !e.altKey) return;
        const from = shown.indexOf(id);
        const to = e.key === "ArrowUp" ? from - 1 : e.key === "ArrowDown" ? from + 1 : grip && e.key === "Home" ? 0 : grip && e.key === "End" ? shown.length - 1 : undefined;
        if (to === undefined) return;
        e.preventDefault();
        if (to < 0 || to >= shown.length || to === from) return;
        refocus.current = { id, on: grip ? ".cl-session__grip" : ".cl-session__toggle" };
        setSaid(S.movedSection(title, to + 1, shown.length));
        onOrder(moved(order, shown, id, to));
      },
    } }),
  };
  return (
    <>
      <div className="cl-session" data-kind={kind} data-moving={held !== undefined || undefined} ref={root}>
        <Moving value={moves}>{shown.map((id) => (parts as Record<string, ReactNode>)[id])}</Moving>
      </div>
      {onOrder !== undefined && <p className="cl-session__said" role="status">{said}</p>}
    </>
  );
}
