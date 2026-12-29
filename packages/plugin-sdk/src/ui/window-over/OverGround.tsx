// The dimmed ground a window over MOSS Code's window stands on (window-over.css): the Tab key stays inside, and the focus goes back to what had it.
// Whoever opens it puts it in the window's own box (`.cl-window`).
import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { useDims, useOverWaits } from "@waifucave/moss-plugin-sdk/ui";

const FIELDS = 'input:not([hidden], [disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled], [tabindex="-1"]), [tabindex="0"]';

export function OverGround({ before, onAside, children }: { /** What had the focus. */ before?: HTMLElement | null; /** A press beside the window. */ onAside(): void; children: ReactNode }) {
  const ground = useRef<HTMLDivElement>(null);
  const { line, aside } = useOverWaits(ground);
  useDims(!aside);
  useLayoutEffect(() => () => { if (before?.isConnected === true) before.focus(); }, [before]);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Tab" || e.defaultPrevented) return;
    const all = [...(ground.current?.querySelectorAll<HTMLElement>(FIELDS) ?? [])], at = all.indexOf(document.activeElement as HTMLElement);
    if (all.length === 0 || (e.shiftKey ? at > 0 : at >= 0 && at < all.length - 1)) return;
    e.preventDefault();
    (e.shiftKey ? all[all.length - 1] : all[0])!.focus();
  };
  return <div ref={ground} className="cl-over-ground" hidden={aside} onKeyDown={onKeyDown} onMouseDown={(e) => { if (e.target !== e.currentTarget) return; e.preventDefault(); onAside(); }}>{children}{line}</div>;
}
