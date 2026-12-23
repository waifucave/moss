// What is new to the person in a session: the line "New" before the first of it, and the answers below what they have read, counted on
// the way down. How far they have seen the session is the session's own (`SessionView.seen`), so every device agrees; what they have read
// past that since they came is this view's.
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { S } from "./strings";
import type { Unit } from "./timeline";

/** What a host that keeps it says. Left out, nothing is marked as new. */
export interface Fresh {
  /** The event (`seq`) each item came with, by the item's id; a step's by its call's too. */
  came: ReadonlyMap<string, number>;
  /** The last event the person has seen, on any device; undefined: they never opened it. */
  seen: number | undefined;
  /** The person has seen the session up to here. */
  onSeen: (upTo: number) => void;
}

/** The event a row came with: an answer's is the one that finished it, a run of steps' its latest step's (one that holds a new step is new). */
export function cameOf(unit: Unit, came: ReadonlyMap<string, number>): number | undefined {
  if (unit.type === "day") return undefined;
  if (unit.type === "message" && unit.item.kind === "bot" && unit.item.seq !== undefined) return unit.item.seq;
  if (unit.type === "tools" || unit.type === "work") return unit.calls.reduce<number | undefined>((n, c) => { const at = came.get(c.callId); return at === undefined || (n !== undefined && n > at) ? n : at; }, undefined);
  return came.get(unit.key.replace(/^edits:tools:/, ""));
}

const mine = (u: Unit): boolean => u.type === "message" && u.item.kind === "user";
/** The first row that came after `seq`; never what the person wrote. */
export const firstAfter = (units: readonly Unit[], came: ReadonlyMap<string, number>, seq: number): Unit | undefined =>
  units.find((u) => !mine(u) && (cameOf(u, came) ?? -1) > seq);
/** The finished answers that came after `seq`. */
export const repliesAfter = (units: readonly Unit[], came: ReadonlyMap<string, number>, seq: number): number =>
  units.filter((u) => u.type === "message" && u.item.kind === "bot" && u.item.streaming !== true && (u.item.text.trim() !== "" || u.item.files !== undefined) && (cameOf(u, came) ?? -1) > seq).length;

interface Kept {
  session: string | undefined;
  /** Seen to here: the end as it was when they last looked at it. */
  end: number;
  /** Read to here since: the last row whose beginning was in view. */
  read: number;
  /** The person's own last message. */
  wrote: number;
  /** What `end` was as something new came: the line stands after it. */
  line: number | undefined;
  /** What they looked at the end of here, and what of it was told. */
  looked: number;
  told: number;
}
interface Shown { session: string | undefined; read: number; line: number | undefined }

export function useFresh(o: {
  session: string | undefined;
  units: readonly Unit[];
  /** Undefined while nothing is known yet, too. */
  fresh: Fresh | undefined;
  running: boolean;
  /** Older pages are not here: a line may belong before them. */
  hasEarlier: boolean;
  viewport: RefObject<HTMLDivElement | null>;
  following: RefObject<boolean>;
}): { line: string | undefined; count: number; next: string | undefined; look: () => void } {
  const latest = useRef(o);
  latest.current = o;
  const came = o.fresh?.came;
  const last = useMemo(() => {
    let newest = -1, wrote = -1;
    for (const n of came?.values() ?? []) newest = Math.max(newest, n);
    for (const u of came === undefined ? [] : o.units) {
      const at = cameOf(u, came!) ?? -1;
      newest = Math.max(newest, at);
      if (mine(u)) wrote = Math.max(wrote, at);
    }
    return { newest, wrote };
  }, [came, o.units]);
  const lastNow = useRef(last);
  lastNow.current = last;
  const kept = useRef<Kept | undefined>(undefined);
  const [shown, setShown] = useState<Shown>({ session: undefined, read: 0, line: undefined });

  const tell = useRef((k: Kept, f: Fresh | undefined) => {
    if (f === undefined || k.looked <= Math.max(k.told, f.seen ?? -1)) return;
    k.told = k.looked;
    f.onSeen(k.looked);
  }).current;

  const settle = useRef(() => {
    const { session, units, fresh: f, running, viewport, following } = latest.current;
    const { newest, wrote } = lastNow.current;
    const el = viewport.current;
    if (f === undefined || el === null || newest < 0) return;
    const after = (n: number) => firstAfter(units, f.came, n) !== undefined;
    let k = kept.current;
    if (k === undefined || k.session !== session) {
      // Opened for the first time, everything is new: nothing is marked.
      const end = f.seen ?? newest;
      k = kept.current = { session, end, read: end, wrote, line: after(end) ? end : undefined, looked: -1, told: -1 };
    }
    // They wrote, or saw more of it on another device: what was marked is behind them.
    const beyond = Math.max(f.seen ?? -1, wrote > k.wrote ? wrote : -1);
    k.wrote = Math.max(k.wrote, wrote);
    if (beyond > k.end) {
      k.end = beyond;
      k.read = Math.max(k.read, beyond);
      k.line = undefined;
    }
    // Looked at: the window is the one in use, and this view is drawn in it (a hidden one has no box).
    const here = document.hasFocus() && document.visibilityState !== "hidden" && el.getClientRects().length > 0;
    if (here && following.current) k.end = k.read = k.looked = newest;
    else if (after(k.end)) k.line = k.end;
    if (here && !following.current) k.read = Math.max(k.read, readTo(el, units, f.came, k.read));
    const { line } = k;
    // At the end everything is read, whatever comes: no drawing for each of it.
    const read = here && following.current ? Infinity : k.read;
    setShown((was) => (was.session === session && was.read === read && was.line === line ? was : { session, read, line }));
    if (!running) tell(k, f);
  }).current;

  useLayoutEffect(settle, [o.units, o.fresh, o.running, o.session, settle]);
  const frame = useRef<number | undefined>(undefined);
  const look = useRef(() => {
    frame.current ??= requestAnimationFrame(() => { frame.current = undefined; settle(); });
  }).current;
  useEffect(() => {
    // Away: what they saw is said now, not only once the work is done.
    const leave = () => { if (kept.current !== undefined) tell(kept.current, latest.current.fresh); };
    const seen = () => (document.visibilityState === "hidden" ? leave() : settle());
    window.addEventListener("focus", settle);
    window.addEventListener("blur", leave);
    document.addEventListener("visibilitychange", seen);
    return () => {
      window.removeEventListener("focus", settle);
      window.removeEventListener("blur", leave);
      document.removeEventListener("visibilitychange", seen);
      if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    };
  }, [settle, tell]);
  const known = o.fresh !== undefined;
  // Another session in this view, or the view gone: the same.
  const told = useRef(o.fresh);
  if (o.fresh !== undefined) told.current = o.fresh;
  useLayoutEffect(() => {
    const f = told.current;
    return () => { const k = kept.current; if (k !== undefined && k.session === o.session) tell(k, f); };
  }, [o.session, known, tell]);

  if (came === undefined || shown.session !== o.session) return { line: undefined, count: 0, next: undefined, look };
  // With the pages before it not read yet, the line's place isn't known.
  const placed = shown.line !== undefined && (!o.hasEarlier || o.units.some((u) => (cameOf(u, came) ?? Infinity) <= shown.line!));
  return {
    line: placed ? firstAfter(o.units, came, shown.line!)?.key : undefined,
    count: repliesAfter(o.units, came, shown.read),
    next: firstAfter(o.units, came, shown.read)?.key,
    look,
  };
}

/** The last event whose row's beginning is in view, or `from` when none after it is. */
function readTo(el: HTMLElement, units: readonly Unit[], came: ReadonlyMap<string, number>, from: number): number {
  const at = new Map(units.flatMap((u) => { const n = cameOf(u, came); return n !== undefined && n > from ? [[u.key, n] as const] : []; }));
  if (at.size === 0) return from;
  const bottom = el.getBoundingClientRect().bottom - (Number.parseFloat(getComputedStyle(el).scrollPaddingBottom) || 0) - LINE;
  let read = from;
  for (const row of el.querySelectorAll<HTMLElement>(".cl-conv__column > .cl-conv__unit")) {
    const n = at.get(row.dataset.key ?? "");
    if (n === undefined) continue;
    if (row.getBoundingClientRect().top > bottom) break;
    read = Math.max(read, n);
  }
  return read;
}
/** A row is in view once a line of it is. */
const LINE = 20;

/** Goes to a row smoothly, or at once where motion is reduced. Rows on the way get their real heights as they are drawn, so where it ends is set right after. */
export function goSmoothly(el: HTMLElement, to: HTMLElement): void {
  const still = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!still) {
    // Unless they took over on the way.
    const over = new AbortController();
    for (const own of ["wheel", "touchstart", "pointerdown", "keydown"]) el.addEventListener(own, () => over.abort(), { signal: over.signal, passive: true });
    el.addEventListener("scrollend", () => { over.abort(); if (to.isConnected) to.scrollIntoView({ block: "start" }); }, { signal: over.signal });
  }
  to.scrollIntoView({ block: "start", behavior: still ? "auto" : "smooth" });
}

/** A thin wave the width of its place. */
function Wave() {
  const id = `wave${useId().replace(/\W/g, "")}`;
  return (
    <span className="cl-conv-new__wave" aria-hidden="true">
      <svg width="100%" height="4">
        <defs>
          <pattern id={id} width="12" height="4" patternUnits="userSpaceOnUse">
            <path d="M-3 2 Q0 -0.4 3 2 T9 2 T15 2" fill="none" stroke="currentColor" />
          </pattern>
        </defs>
        <rect width="100%" height="4" fill={`url(#${id})`} />
      </svg>
    </span>
  );
}

/** Before the first thing that came since the person last saw the end. */
export function NewLine() {
  return (
    <div className="cl-conv-new" role="separator" aria-label={S.newLine}>
      <Wave />
      <span className="cl-conv-new__word">{S.newLine}</span>
      <Wave />
    </div>
  );
}
