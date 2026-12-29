// What opens beside the strip (a new bot, the search, the person's menu): one plain card at its button's height, that takes the
// keyboard while it is open. Escape or a press outside it closes it; Escape gives the button its focus back. Going to another app and back
// leaves it as it is.
import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";

export function Beside(props: { label: string; from: "top" | "bottom"; opener: () => HTMLElement | null; className?: string; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(props.onClose);
  close.current = props.onClose;
  useEffect(() => {
    const el = box.current;
    if (el !== null && !el.contains(document.activeElement)) el.querySelector<HTMLElement>("input, button")?.focus();
    const away = (e: Event): void => {
      const at = e.target as Node;
      if (box.current?.contains(at) || props.opener()?.contains(at)) return;
      close.current();
    };
    // A sealed card is its own page: a press there reaches this one only as the focus going into its frame.
    const left = (): void => { if (document.activeElement?.tagName === "IFRAME") close.current(); };
    document.addEventListener("mousedown", away, true);
    window.addEventListener("blur", left);
    return () => { document.removeEventListener("mousedown", away, true); window.removeEventListener("blur", left); };
  }, []);
  const onKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    // (An Escape that only cancels a word's conversion closes nothing.)
    if (e.key !== "Escape" || e.defaultPrevented || e.nativeEvent.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    e.stopPropagation();
    props.onClose();
    props.opener()?.focus();
  };
  return (
    <div className={`beside beside--${props.from}${props.className !== undefined ? ` ${props.className}` : ""}`} role="dialog" aria-label={props.label} ref={box} onKeyDown={onKey}>
      {props.children}
    </div>
  );
}
