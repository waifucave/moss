import { windowLanguage } from "@waifucave/moss-plugin-sdk/ui";
// How full the model's context is: a small meter at the end of the row under the box, and the card its press opens. It says what the engine
// knows: the size against the point where the conversation is made short, what fills it as the agent last said it, and nothing in place of what
// it doesn't know.
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { IconCheck, IconChevronDown, IconChevronRight } from "./icons";
import { S } from "./strings";
import type { ComposerContext, ContextFill } from "./types";

export const percent = (used: number): number => Math.round(Math.min(1, Math.max(0, used)) * 100);

/** From here on the meter says it is nearly full. */
export const FULL = 90;
/** Nearer than this part of the size to where it is made short, the card says "soon". */
const SOON = 0.05;
/** A menu's distance from its button, and its least one to the window's end. */
const GAP = 6;
const EDGE = 7;
const AGO_MS = 30_000;

/** `450.1K`, `28K`, `1M`. */
export function amount(n: number): string {
  const [v, unit] = n >= 999_950 ? [n / 1_000_000, "M"] : n >= 1_000 ? [n / 1_000, "K"] : [n, ""];
  return `${Number(v.toFixed(1)).toLocaleString(windowLanguage())}${unit}`;
}

export function Meter({ used }: { used: number }) {
  const pct = percent(used);
  return <span className="cl-composer__gauge" data-full={pct >= FULL || undefined} aria-hidden="true"><span style={{ width: `${pct}%` }} /></span>;
}

/** `21.8%`. */
const share = (n: number, of: number): string => `${((n / of) * 100).toFixed(1)}%`;

type Part = keyof ContextFill["parts"];
type Item = keyof ContextFill["items"];
/** The lists that open, in their order. */
const LISTS: readonly Item[] = ["mcpTools", "memoryFiles", "agents", "skills", "deferredMcpTools"];

/** The sizes to choose from, over the card: the arrows move, Enter and Space choose, Escape leaves the card open. */
function Sizes({ at, under, onClose }: { at: NonNullable<ComposerContext["compactAt"]>; under: RefObject<HTMLButtonElement | null>; onClose: (back: boolean) => void }) {
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = menu.current, card = el?.parentElement?.getBoundingClientRect(), button = under.current?.getBoundingClientRect();
    if (!el || !card || !button) return;
    const seen = document.documentElement.clientHeight;
    const room = button.bottom <= seen ? seen - EDGE - el.offsetHeight : Infinity;
    el.style.top = `${Math.min(button.bottom + GAP, room) - card.top - 1}px`;
    (el.querySelector<HTMLElement>('[aria-checked="true"]') ?? el.querySelector<HTMLElement>("button"))?.focus();
  }, [under]);
  const choose = (size: number | null) => { onClose(true); if (size !== at.size) at.onChange(size); };
  const onKeyDown = (e: KeyboardEvent) => {
    const all = [...menu.current!.querySelectorAll<HTMLElement>("button")];
    const now = all.indexOf(document.activeElement as HTMLElement);
    const to = e.key === "ArrowDown" ? now + 1 : e.key === "ArrowUp" ? now - 1 : e.key === "Home" ? 0 : e.key === "End" ? all.length - 1 : undefined;
    if (to !== undefined) { e.preventDefault(); all.at(to % all.length)?.focus(); }
    else if (e.key === "Tab" || e.key === "Escape") { e.preventDefault(); onClose(true); }
    e.stopPropagation();
  };
  const row = (key: string, words: string, size: number | null) => (
    <button key={key} type="button" role="menuitemradio" tabIndex={-1} className="cl-menu__item" aria-checked={size === at.size} onClick={() => choose(size)}>
      <span className="cl-menu__words">{words}</span><span className="cl-menu__end">{size === at.size && <IconCheck />}</span>
    </button>
  );
  return (
    <div ref={menu} className="cl-composer__context-sizes cl-menu cl-menu-shadow" role="menu" aria-label={S.compactAt} onKeyDown={onKeyDown}>
      {row("auto", S.compactAuto, null)}
      {at.sizes.map((p) => row(String(p.limit), amount(p.limit), p.limit))}
    </div>
  );
}

export function ContextCard({ context, opener, onClose }: { context: ComposerContext; opener: RefObject<HTMLButtonElement | null>; onClose: () => void }) {
  const card = useRef<HTMLDivElement>(null);
  const at = useRef<HTMLButtonElement>(null);
  const [choosing, setChoosing] = useState(false);
  const [open, setOpen] = useState<ReadonlySet<Item>>(new Set());
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    card.current?.focus();
    const outside = (e: MouseEvent) => { if (e.target instanceof Node && !card.current?.contains(e.target) && !opener.current?.contains(e.target)) onClose(); };
    document.addEventListener("mousedown", outside);
    return () => document.removeEventListener("mousedown", outside);
  }, [onClose, opener]);
  // "Just now" goes on being true.
  useEffect(() => { setNow(Date.now()); const t = setInterval(() => setNow(Date.now()), AGO_MS); return () => clearInterval(t); }, [context]);

  const { limit, room, fill, compactAt, onCompact, compacting, compactedAt, running } = context;
  const said = context.tokens !== undefined;
  const tokens = context.tokens ?? 0;
  const pct = percent(context.used);
  const parts = fill === undefined ? [] : (Object.keys(fill.parts) as Part[]).map((id) => ({ id, n: fill.parts[id] })).filter((p) => p.n > 0).sort((a, b) => b.n - a.n);
  const free = Math.max(0, limit - tokens - (room ?? 0));
  const until = limit - (room ?? 0) - tokens;
  const wide = (n: number) => ({ width: `${Math.min(100, (n / limit) * 100)}%` });
  const row = (id: string, words: ReactNode, n: number, last: ReactNode) => (
    <li key={id} className="cl-composer__context-part"><span className="cl-composer__context-square" data-part={id} aria-hidden="true" /><span>{words}</span><span>{amount(n)}</span><span>{last}</span></li>
  );
  const leads = (id: Part): ReactNode => {
    const go = context.leads?.[id];
    return go === undefined ? S.contextPart[id] : <button type="button" className="cl-composer__context-leads" onClick={() => { onClose(); go(); }}>{S.contextPart[id]}</button>;
  };
  const state = !said ? S.contextUnsaid : compacting === "waits" ? S.compactWaits : compacting === "now" ? S.compactRuns : compactedAt !== undefined ? S.compactedAgo(S.ago(now - compactedAt))
    : room === undefined ? S.contextLeft(amount(free)) : until <= limit * SOON ? S.compactSoon : S.contextUntil(amount(until));
  return (
    <div ref={card} className="cl-composer__context cl-menu-shadow" role="dialog" aria-label={S.context} tabIndex={-1} onMouseDown={(e) => { if (choosing && e.target instanceof Element && e.target.closest(".cl-composer__context-sizes, .cl-composer__context-value") === null) setChoosing(false); }} onKeyDown={(e) => {
      if (e.key === "Tab") {
        // Past its last button, or before its first, the card goes; a focus the page moves by itself leaves it.
        const all = [...(card.current?.querySelectorAll<HTMLElement>("button") ?? [])];
        const i = all.indexOf(document.activeElement as HTMLElement);
        if (e.shiftKey ? i <= 0 : i === all.length - 1) onClose();
      }
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
      opener.current?.focus();
    }}>
      <div className="cl-composer__context-scroll" onScroll={() => { if (choosing) setChoosing(false); }}>
        <span className="cl-composer__context-title">{S.context}</span>
        {said && <span className="cl-composer__context-line"><span data-full={pct >= FULL || undefined}>{S.contextUsed(pct)}</span><span>{S.contextOf(context.measured === false ? S.about(amount(tokens)) : amount(tokens), amount(limit))}</span></span>}
        {said && <span className="cl-composer__context-bar" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={S.contextLabel(pct)}>
          {parts.length > 0 ? parts.map((p) => <span key={p.id} data-part={p.id} style={wide(p.n)} />) : <span data-part="used" style={wide(tokens)} />}
          {room !== undefined && <span data-part="room" style={wide(Math.min(room, Math.max(0, limit - tokens)))} />}
        </span>}
        {compactAt && (
          <>
            <span className="cl-composer__context-at">
              <span>{S.compactAt}</span>
              <button ref={at} type="button" className="cl-composer__context-value" aria-haspopup="menu" aria-expanded={choosing} aria-label={S.compactAtLabel(compactAt.size === null ? S.compactAuto : amount(compactAt.size))} onClick={() => setChoosing((c) => !c)}>
                <span>{compactAt.size === null ? S.compactAuto : amount(compactAt.size)}</span><IconChevronDown />
              </button>
            </span>
            <span className="cl-composer__context-note">{S.compactAtNote}</span>
            {compactAt.later && <span className="cl-composer__context-note" role="status">{S.compactAtLater}</span>}
          </>
        )}
        {parts.length > 0 && <ul className="cl-composer__context-parts" aria-label={S.contextParts}>{parts.map((p) => row(p.id, leads(p.id), p.n, share(p.n, limit)))}</ul>}
        {said && (parts.length > 0 || room !== undefined) && (
          <ul className="cl-composer__context-parts" data-apart={parts.length > 0 || undefined} aria-label={S.contextRest}>
            {room !== undefined && row("room", S.contextRoom, room, share(room, limit))}
            {row("free", S.contextFree, free, share(free, limit))}
          </ul>
        )}
        {fill && fill.deferred.mcpTools + fill.deferred.systemTools > 0 && (
          <ul className="cl-composer__context-parts" aria-label={S.contextDeferred}>
            {fill.deferred.mcpTools > 0 && row("deferredMcpTools", S.deferredMcpTools, fill.deferred.mcpTools, "\u2014")}
            {fill.deferred.systemTools > 0 && row("deferredSystemTools", S.deferredSystemTools, fill.deferred.systemTools, "\u2014")}
          </ul>
        )}
        {fill && LISTS.some((l) => fill.items[l].length > 0) && (
          <div className="cl-composer__context-lists">
            {LISTS.filter((l) => fill.items[l].length > 0).map((l) => (
              <div key={l}>
                <button type="button" className="cl-composer__context-list" aria-expanded={open.has(l)} onClick={() => setOpen((o) => { const next = new Set(o); if (!next.delete(l)) next.add(l); return next; })}>
                  {open.has(l) ? <IconChevronDown /> : <IconChevronRight />}<span>{l === "deferredMcpTools" ? S.deferredMcpTools : S.contextPart[l]}</span><span>{fill.items[l].length}</span>
                </button>
                {open.has(l) && (
                  <ul className="cl-composer__context-names">
                    {fill.items[l].map((i, n) => <li key={n} title={i.name}><span className="cl-composer__context-name">{i.server === undefined ? i.name : `${i.server === "moss" ? "MOSS" : i.server} \u00b7 ${i.name}`}</span><span>{amount(i.tokens)}</span></li>)}
                  </ul>
                )}
              </div>
            ))}
          </div>
        )}
        {running && context.at !== undefined && <span className="cl-composer__context-note">{S.contextUpdated(S.ago(now - context.at))}</span>}
      </div>
      <span className="cl-composer__context-foot">
        <span className="cl-composer__context-note" role="status">{state}</span>
        {onCompact && <button type="button" className="cl-composer__context-compact" aria-disabled={compacting !== undefined || undefined} data-busy={compacting === "now" || undefined} onClick={() => { if (compacting === undefined) onCompact(); }}>{S.compactNow}</button>}
      </span>
      {choosing && compactAt && <Sizes at={compactAt} under={at} onClose={(back) => { setChoosing(false); if (back) at.current?.focus(); }} />}
    </div>
  );
}
