// How full the model's context is: a small meter at the end of the row under the box, and the card its press opens. It says what the engine
// measures (the last turn's prompt against the model's window) and nothing it doesn't know.
import { useEffect, useRef, type RefObject } from "react";
import { S } from "./strings";
import type { ComposerContext } from "./types";

export const percent = (used: number): number => Math.round(Math.min(1, Math.max(0, used)) * 100);

/** From here on the meter says it is nearly full. */
export const FULL = 90;

/** `450.1K`, `28K`, `1M`. */
export function amount(n: number): string {
  const [v, unit] = n >= 1_000_000 ? [n / 1_000_000, "M"] : n >= 1_000 ? [n / 1_000, "K"] : [n, ""];
  return `${Number(v.toFixed(1)).toLocaleString("en-US")}${unit}`;
}

export function Meter({ used }: { used: number }) {
  const pct = percent(used);
  return <span className="cl-composer__gauge" data-full={pct >= FULL || undefined} aria-hidden="true"><span style={{ width: `${pct}%` }} /></span>;
}

export function ContextCard({ context, opener, onClose }: { context: ComposerContext; opener: RefObject<HTMLButtonElement | null>; onClose: () => void }) {
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    card.current?.focus();
    const outside = (e: MouseEvent) => { if (e.target instanceof Node && !card.current?.contains(e.target) && !opener.current?.contains(e.target)) onClose(); };
    document.addEventListener("mousedown", outside);
    return () => document.removeEventListener("mousedown", outside);
  }, [onClose, opener]);
  const pct = percent(context.used);
  return (
    <div ref={card} className="cl-composer__context cl-menu-shadow" role="dialog" aria-label={S.context} tabIndex={-1} onKeyDown={(e) => {
      if (e.key === "Tab") onClose();
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
      opener.current?.focus();
    }}>
      <span>{S.context}</span>
      <span className="cl-composer__context-line"><span>{S.contextUsed(pct)}</span><span>{S.contextOf(amount(context.tokens), amount(context.window))}</span></span>
      <span className="cl-composer__context-bar" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={S.contextLabel(pct)}><span style={{ width: `${pct}%` }} /></span>
      {context.kinds && (
        <ul className="cl-composer__context-kinds" aria-label={S.contextKinds}>
          {(["messages", "answers", "tools", "rest"] as const).map((k) => (
            <li key={k} className="cl-composer__context-kind"><span>{k === "rest" && context.kinds!.summarized ? S.contextKind.restSummed : S.contextKind[k]}</span><span>{S.contextAbout(amount(context.kinds![k]))}</span></li>
          ))}
        </ul>
      )}
      <span className="cl-composer__context-note">{S.contextLeft(amount(Math.max(0, context.window - context.tokens)))}</span>
    </div>
  );
}
