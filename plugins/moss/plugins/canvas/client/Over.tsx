// A window of this part over the whole MOSS Code window, the sidebar too, on the ground every such window has (`.cl-over-ground`). The focus stays inside
// and goes back to what had it.
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

const FIELDS = 'input:not([hidden], [disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled], [tabindex="-1"]), [tabindex="0"]';

export function Over({ onAside, children }: { /** A press on the ground. */ onAside(): void; children: ReactNode }) {
  // The window this part stands in: the gallery has many on one page.
  const [host, setHost] = useState<Element | null>(null);
  const here = useRef<HTMLSpanElement>(null), ground = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setHost(here.current?.closest(".cl-window") ?? document.body);
    return () => { if (before?.isConnected === true) before.focus(); };
  }, []);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Tab" || e.defaultPrevented) return;
    const all = [...(ground.current?.querySelectorAll<HTMLElement>(FIELDS) ?? [])], at = all.indexOf(document.activeElement as HTMLElement);
    if (all.length === 0 || (e.shiftKey ? at > 0 : at >= 0 && at < all.length - 1)) return;
    e.preventDefault();
    (e.shiftKey ? all[all.length - 1] : all[0])!.focus();
  };
  return (
    <>
      <span ref={here} hidden />
      {host !== null && createPortal(
        <div ref={ground} className="cl-over-ground" onKeyDown={onKeyDown} onMouseDown={(e) => { if (e.target === e.currentTarget) onAside(); }}>{children}</div>, host)}
    </>
  );
}
