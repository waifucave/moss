// The small question mark beside a title: what is useful but not needed to choose is behind it, in both apps (MOSS Code's
// shell and MOSS's window). It shows its text on hover, on keyboard focus and on a press (a press again, or Escape, closes
// it). It is a button with an accessible name; the text is a tooltip tied to it by aria-describedby. Drawn from the
// `--moss-*` tokens only, so it is one look in both.
import { useId, useState, type CSSProperties } from "react";

export interface HelpMarkProps {
  /** What the mark opens: a sentence or two. */
  text: string;
  /** The button's accessible name; default "More about this". */
  label?: string;
}

const wrap: CSSProperties = { position: "relative", display: "inline-flex", verticalAlign: "middle", marginInlineStart: "var(--moss-space-s)" };
const button: CSSProperties = {
  display: "inline-flex", alignItems: "center", justifyContent: "center", boxSizing: "border-box", width: 16, height: 16, padding: 0,
  border: "1px solid var(--moss-color-hairline-raised)", borderRadius: "var(--moss-radius-round)", background: "transparent",
  color: "var(--moss-color-text-muted)", fontFamily: "var(--moss-font-sans)", fontSize: "var(--moss-font-size-caption)", lineHeight: "var(--moss-font-line-tight)", cursor: "help",
};
const tip: CSSProperties = {
  position: "absolute", insetBlockStart: "calc(100% + 6px)", insetInlineStart: 0, zIndex: 20, width: "max-content", maxWidth: 280,
  padding: "var(--moss-space-s) var(--moss-space-m)", border: "1px solid var(--moss-color-hairline-raised)", borderRadius: "var(--moss-radius-medium)",
  background: "var(--moss-color-surface)", color: "var(--moss-color-text)", boxShadow: "var(--moss-shadow-float)",
  fontFamily: "var(--moss-font-sans)", fontSize: "var(--moss-font-size-control)", fontWeight: "var(--moss-font-weight-regular)", lineHeight: "var(--moss-font-line-body)", textAlign: "start",
};

export function HelpMark({ text, label = "More about this" }: HelpMarkProps) {
  const id = useId();
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [pressed, setPressed] = useState(false);
  const open = hover || focus || pressed;
  return (
    <span style={wrap} data-help-mark onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <button
        type="button"
        style={button}
        aria-label={label}
        aria-describedby={open ? id : undefined}
        aria-expanded={open}
        onFocus={() => setFocus(true)}
        onBlur={() => { setFocus(false); setPressed(false); }}
        onClick={() => setPressed((p) => !p)}
        onKeyDown={(e) => { if (e.key === "Escape" && open) { e.stopPropagation(); setPressed(false); setHover(false); setFocus(false); } }}
      >
        <svg viewBox="0 0 16 16" width="10" height="10" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5.6 6.1a2.4 2.4 0 1 1 3.4 2.2c-.7.4-1 .8-1 1.5" />
          <path d="M8 12.2v.1" />
        </svg>
      </button>
      {open ? <span role="tooltip" id={id} style={tip} data-help-text>{text}</span> : null}
    </span>
  );
}
