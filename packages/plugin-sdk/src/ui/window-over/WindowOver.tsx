// A window over MOSS Code's window (the look reference of 2026-12-22, 115 and 147): its title large and in medium, a cross, no line under them, and
// what it asks. Whoever opens it draws the dimmed ground (`.cl-over-ground`) and keeps the focus inside.
import { useId, type CSSProperties, type FormEvent, type ReactNode, type Ref } from "react";
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";

export interface WindowOverProps {
  title: string;
  /** What the cross says ("Close"). */
  closeLabel: string;
  onClose(): void;
  /** What Escape does, where that is not what the cross does (a window that stays for something typed in it). */
  onEscape?(): void;
  /** Its size, held to the window's: 520 wide and as high as what it holds, unless said otherwise. */
  width?: number;
  height?: number;
  className?: string;
  /** With it the window is a form: its one main button, or Return in a field, sends it. */
  onSubmit?(): void;
  children: ReactNode;
  /** The buttons at the end, the main one last. */
  foot?: ReactNode;
  ref?: Ref<HTMLDivElement>;
}

export function WindowOver({ title, closeLabel, onClose, onEscape, width, height, className, onSubmit, children, foot, ref }: WindowOverProps) {
  const id = useId();
  const size = { ...(width !== undefined ? { "--cl-over-width": `${width}px` } : {}), ...(height !== undefined ? { "--cl-over-height": `min(100%, ${height}px)` } : {}) } as CSSProperties;
  const inside = (
    <>
      <div className="cl-over__body">{children}</div>
      {foot !== undefined && <footer className="cl-over__foot">{foot}</footer>}
    </>
  );
  return (
    <div ref={ref} className={className === undefined ? "cl-over" : `cl-over ${className}`} style={size} role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1}
      onKeyDown={(e) => {
        // A menu open in it takes the key for itself, and so does a word still being converted.
        if (e.key !== "Escape" || e.defaultPrevented || e.nativeEvent.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        e.stopPropagation();
        (onEscape ?? onClose)();
      }}>
      <header className="cl-over__head">
        <h2 className="cl-over__title" id={id}>{title}</h2>
        <button type="button" className="cl-over__close" aria-label={closeLabel} title={closeLabel} onClick={onClose}><MossIcon name="close" size={18} /></button>
      </header>
      {onSubmit === undefined ? inside : <form className="cl-over__form" onSubmit={(e: FormEvent) => { e.preventDefault(); onSubmit(); }}>{inside}</form>}
    </div>
  );
}
