// The buttons of a question (index.ts says where they are used).
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { MossIcon } from "../icons";
import { onMac, useAnswerKey } from "./key";

/** The row: `lead` stands at its start (a way to see more), the answers at its end, the main one last. */
export function Answers({ lead, children, className }: { lead?: ReactNode; children: ReactNode; className?: string }) {
  return <div className={`cl-answers${className === undefined ? "" : ` ${className}`}`}>{lead}<span className="cl-answers__row">{children}</span></div>;
}

/** The Return key's sign: on the caps, and where Return takes a row. */
export function ReturnMark({ size = 10 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth={size > 12 ? 0.8 : 1.1} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8.6 1.8v2.4a1.6 1.6 0 0 1-1.6 1.6H1.6M3.7 3.6 1.5 5.8l2.2 2.2" /></svg>;
}

/** The key's caps, as marks: a reader hears the shortcut from the button itself. */
export function AnswerCaps() {
  return (
    <span className="cl-answer__caps" aria-hidden="true">
      <kbd>{onMac() ? "⌘" : "Ctrl"}</kbd>
      <kbd><ReturnMark /></kbd>
    </span>
  );
}

export interface AnswerProps {
  children: ReactNode;
  onPress(): void;
  /** The one that stands out: black on light, white on dark. */
  main?: boolean;
  /** Words alone, without a ground. */
  plain?: boolean;
  /** Command or Ctrl with Return presses it (key.ts), and its caps stand in it. Never on an answer that can't be undone: that press stays a deliberate one. */
  keyed?: boolean;
  disabled?: boolean;
  title?: string;
  ref?: Ref<HTMLButtonElement>;
}

export function Answer({ children, onPress, main = false, plain = false, keyed = false, disabled = false, title, ref }: AnswerProps) {
  const live = keyed && !disabled;
  const at = useRef<HTMLButtonElement | null>(null);
  useAnswerKey(at, live, onPress);
  return (
    <button ref={(el) => { at.current = el; if (typeof ref === "function") ref(el); else if (ref) ref.current = el; }} type="button" className="cl-answer" data-main={main || undefined} data-plain={plain || undefined}
      data-answer-key={live || undefined} disabled={disabled} title={title} {...(live ? { "aria-keyshortcuts": onMac() ? "Meta+Enter" : "Control+Enter" } : {})} onClick={onPress}>
      {children}
      {live && <AnswerCaps />}
    </button>
  );
}

/** A row of an answer's menu: what it does, and a quiet line of what that means. */
export function AnswerChoice({ children, says, onPress }: { children: ReactNode; says?: ReactNode; onPress(): void }) {
  return <button type="button" className="cl-answers__choice" onClick={onPress}>{children}{says !== undefined && <span className="cl-answers__says">{says}</span>}</button>;
}

/** Between the button and its menu, and the menu and the window's edge. */
const GAP = 6;

export interface AnswerSplitProps {
  /** The main answer: an `Answer`, or a sealed button of the app's in its `split` or `key` look. */
  children: ReactNode;
  /** What the arrow and its menu are called to a reader. */
  label: string;
  /** The menu's rows, drawn while it is open. */
  menu: (close: () => void) => ReactNode;
  /** Whether the menu may lie over what is under the row; where it may not, or the window ends, it opens in the question itself. */
  clear?: () => boolean;
}

/** The main answer with an arrow at its end, and the other ways to say it under it. */
export function AnswerSplit({ children, label, menu, clear }: AnswerSplitProps) {
  const [open, setOpen] = useState<"over" | "in" | undefined>(undefined);
  const [at, setAt] = useState<{ top: number; right: number } | undefined>(undefined);
  const split = useRef<HTMLSpanElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  const close = useCallback(() => setOpen(undefined), []);
  const place = () => {
    const r = split.current?.getBoundingClientRect();
    return r === undefined ? undefined : { top: r.bottom + GAP, right: Math.max(GAP, document.documentElement.clientWidth - r.right) };
  };
  useLayoutEffect(() => {
    if (open !== "over") return;
    // The top layer: over the window, whatever box the question scrolls in.
    box.current?.showPopover?.();
    const fits = () => {
      const m = box.current?.getBoundingClientRect(), p = place();
      if (m === undefined || p === undefined) return;
      if (p.top + m.height > document.documentElement.clientHeight - GAP) return setOpen("in");
      setAt((was) => (was !== undefined && Math.abs(was.top - p.top) < 0.5 && Math.abs(was.right - p.right) < 0.5 ? was : p));
    };
    fits();
    const watch = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(fits);
    for (const el of [box.current, split.current]) if (el) watch?.observe(el);
    window.addEventListener("resize", fits);
    window.addEventListener("scroll", fits, true);
    return () => { watch?.disconnect(); window.removeEventListener("resize", fits); window.removeEventListener("scroll", fits, true); };
  }, [open]);
  useEffect(() => {
    if (open === undefined) return;
    const away = (e: Event) => { const t = e.target as Node; if (box.current?.contains(t) !== true && split.current?.contains(t) !== true) close(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("keydown", key, true);
    return () => { window.removeEventListener("pointerdown", away, true); window.removeEventListener("keydown", key, true); };
  }, [open, close]);
  const toggle = () => {
    if (open !== undefined) return close();
    setAt(place());
    setOpen(clear?.() === false ? "in" : "over");
  };
  return (
    <>
      <span ref={split} className="cl-answer-split" data-open={open !== undefined || undefined}>
        {children}
        <button type="button" className="cl-answer-split__arrow" aria-expanded={open !== undefined} aria-controls={open !== undefined ? id : undefined} aria-label={label} title={label} onClick={toggle}>
          <MossIcon name="chevron-down" size={16} />
        </button>
      </span>
      {open !== undefined && (
        <div ref={box} key={open} id={id} className="cl-answers__menu" data-place={open} popover={open === "over" ? "manual" : undefined} role="group" aria-label={label} style={open === "over" && at !== undefined ? { top: at.top, right: at.right } : undefined}>
          {menu(close)}
        </div>
      )}
    </>
  );
}
