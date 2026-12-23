// How full the model's context is: a small meter at the end of the row under the box, and the card its press opens. It says what the engine
// measures (the last turn's prompt against the model's window) and nothing it doesn't know.
import { useEffect, useRef, useState, type RefObject } from "react";
import { IconCheck, IconChevronDown } from "./icons";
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

const KINDS = ["messages", "answers", "tools", "rest"] as const;
/** Where in the window a person can have it summarized, beside the agent's own place. */
const PLACES: readonly number[] = [0.5, 0.6, 0.7, 0.8];
/** `21.8%`. */
const share = (n: number, of: number): string => `${((n / of) * 100).toFixed(1)}%`;

export function ContextCard({ context, opener, onClose }: { context: ComposerContext; opener: RefObject<HTMLButtonElement | null>; onClose: () => void }) {
  const card = useRef<HTMLDivElement>(null);
  const [choosing, setChoosing] = useState(false);
  useEffect(() => {
    card.current?.focus();
    const outside = (e: MouseEvent) => { if (e.target instanceof Node && !card.current?.contains(e.target) && !opener.current?.contains(e.target)) onClose(); };
    document.addEventListener("mousedown", outside);
    return () => document.removeEventListener("mousedown", outside);
  }, [onClose, opener]);
  const pct = percent(context.used);
  const { kinds, window: whole, tokens, compactAt, onCompact } = context;
  const name = (k: (typeof KINDS)[number]) => (k === "rest" && kinds!.summarized ? S.contextKind.restSummed : S.contextKind[k]);
  const free = Math.max(0, whole - tokens);
  const row = (key: string, label: string, n: number) => (
    <li key={key} className="cl-composer__context-kind"><span className="cl-composer__context-square" data-kind={key} aria-hidden="true" /><span>{label}</span><span>{amount(n)}</span><span>{share(n, whole)}</span></li>
  );
  return (
    <div ref={card} className="cl-composer__context cl-menu-shadow" role="dialog" aria-label={S.context} tabIndex={-1} onKeyDown={(e) => {
      if (e.key === "Tab") {
        // Past its last button, or before its first, the card goes; a focus the page moves by itself leaves it.
        const all = [...(card.current?.querySelectorAll<HTMLElement>("button") ?? [])];
        const at = all.indexOf(document.activeElement as HTMLElement);
        if (e.shiftKey ? at <= 0 : at === all.length - 1) onClose();
      }
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (choosing) return setChoosing(false);
      onClose();
      opener.current?.focus();
    }}>
      <span>{S.context}</span>
      <span className="cl-composer__context-line"><span>{S.contextUsed(pct)}</span><span>{S.contextOf(amount(tokens), amount(whole))}</span></span>
      <span className="cl-composer__context-bar" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={S.contextLabel(pct)}>
        {kinds ? KINDS.map((k) => <span key={k} data-kind={k} style={{ width: `${(kinds[k] / whole) * 100}%` }} />) : <span style={{ width: `${pct}%` }} />}
      </span>
      {compactAt && (
        <>
          <button type="button" className="cl-composer__context-at" aria-expanded={choosing} aria-label={S.compactAtLabel(amount(whole * compactAt.now))} onClick={() => setChoosing((c) => !c)}>
            <span>{S.compactAt}</span><span>{amount(whole * compactAt.now)}</span><IconChevronDown />
          </button>
          {choosing && (
            <div className="cl-composer__context-places" role="radiogroup" aria-label={S.compactAt}>
              {[...PLACES.filter((p) => p !== compactAt.usual), compactAt.usual].map((p) => (
                <button key={p} type="button" role="radio" className="cl-menu__item" aria-checked={p === compactAt.now} onClick={() => { setChoosing(false); if (p !== compactAt.now) compactAt.onChange(p === compactAt.usual ? null : p); }}>
                  <span className="cl-menu__words">{amount(whole * p)}</span>{p === compactAt.usual && <span className="cl-menu__value">{S.compactAtUsual}</span>}<span className="cl-menu__end">{p === compactAt.now && <IconCheck />}</span>
                </button>
              ))}
            </div>
          )}
          <span className="cl-composer__context-note">{S.compactAtNote}</span>
        </>
      )}
      {kinds && (
        <>
          <span className="cl-composer__context-note">{S.contextKinds}</span>
          <ul className="cl-composer__context-kinds" aria-label={S.contextKinds}>
            {KINDS.map((k) => row(k, name(k), kinds[k]))}
            {row("free", S.contextFree, free)}
          </ul>
        </>
      )}
      <span className="cl-composer__context-foot">
        <span className="cl-composer__context-note">{compactAt ? S.contextUntil(amount(Math.max(0, whole * compactAt.now - tokens))) : S.contextLeft(amount(free))}</span>
        {onCompact && <button type="button" className="cl-composer__context-compact" onClick={() => { onClose(); onCompact(); }}>{S.compactNow}</button>}
      </span>
    </div>
  );
}
