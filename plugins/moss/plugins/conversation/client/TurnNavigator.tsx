import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { S } from "./strings";
import type { Unit } from "./timeline";

type Turn = { key: string; prompt: string; answer: string; /** Its answers' numbers, the last one its answer. */ said: number[] };

export function collectTurns(units: readonly Unit[]): Turn[] {
  const turns: Turn[] = [];
  for (const unit of units) {
    if (unit.type !== "message") continue;
    const item = unit.item;
    if (item.kind === "user") {
      turns.push({ key: unit.key, prompt: item.text.trim().split("\n", 1)[0] || item.attachments?.[0]?.name || S.attachmentTurn, answer: "", said: [] });
    } else if (item.kind === "bot") {
      const turn = turns.at(-1);
      if (turn && !turn.answer) turn.answer = item.text.slice(0, 512).trim();
      if (turn && item.seq !== undefined && !item.streaming) turn.said.push(item.seq);
    }
  }
  return turns;
}

/** How near to the left edge the pointer wakes the marks, how long they stay after the person last scrolled, and how long a scroll counts as theirs after
 *  their hand was on it (an answer that grows scrolls too). */
const NEAR_EDGE = 48, STAYS_MS = 1_200, THEIRS_MS = 400;

/** Whether the marks show: the pointer is near the edge they stand at, or the person scrolls. */
function useAwake(viewport: RefObject<HTMLDivElement | null>): boolean {
  const [near, setNear] = useState(false);
  const [scrolls, setScrolls] = useState(false);
  useLayoutEffect(() => {
    const el = viewport.current;
    const box = el?.closest<HTMLElement>(".cl-conv");
    if (!el || !box) return;
    let hand = -Infinity, held = false;
    let rest: ReturnType<typeof setTimeout> | undefined;
    const touched = () => { hand = performance.now(); };
    const down = () => { held = true; touched(); }, up = () => { held = false; touched(); };
    const move = (e: PointerEvent) => setNear(e.clientX - box.getBoundingClientRect().left < NEAR_EDGE);
    const leave = () => setNear(false);
    const scroll = () => {
      if (!held && performance.now() - hand > THEIRS_MS) return;
      if (!held) touched();
      setScrolls(true);
      clearTimeout(rest);
      rest = setTimeout(() => setScrolls(false), STAYS_MS);
    };
    const hands = ["wheel", "touchmove", "keydown"] as const;
    for (const name of hands) el.addEventListener(name, touched, { passive: true });
    el.addEventListener("pointerdown", down);
    window.addEventListener("pointerup", up);
    el.addEventListener("scroll", scroll);
    box.addEventListener("pointermove", move);
    box.addEventListener("pointerleave", leave);
    return () => {
      clearTimeout(rest);
      for (const name of hands) el.removeEventListener(name, touched);
      el.removeEventListener("pointerdown", down);
      window.removeEventListener("pointerup", up);
      el.removeEventListener("scroll", scroll);
      box.removeEventListener("pointermove", move);
      box.removeEventListener("pointerleave", leave);
    };
  }, [viewport]);
  return near || scrolls;
}

export function TurnNavigator({ units, viewport, onJump, pinned, onPin }: {
  /** The session's pinned answers, and pinning one: a turn's mark is its answer's pin. */
  pinned?: ReadonlySet<number>;
  onPin?: (seq: number | readonly number[], on: boolean) => Promise<unknown>;
  units: readonly Unit[];
  viewport: RefObject<HTMLDivElement | null>;
  onJump: () => void;
}) {
  const turns = useMemo(() => collectTurns(units), [units]);
  const pinsOf = (t: Turn) => t.said.filter((seq) => pinned?.has(seq));
  const [current, setCurrent] = useState(-1);
  const [preview, setPreview] = useState<{ key: string; y: number }>();
  const awake = useAwake(viewport);
  const nav = useRef<HTMLElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const rows = useRef<HTMLElement[]>([]);
  // Streaming changes the answer, but not the anchors. Search row boxes without entering
  // their content-visibility subtrees or measuring every message on each scroll.
  const anchors = JSON.stringify(turns.map(t => t.key));
  useLayoutEffect(() => {
    const el = viewport.current;
    const column = el?.querySelector(".cl-conv__column");
    if (!el || !column) return;
    const list = [...column.querySelectorAll<HTMLElement>(':scope > [data-unit="user"]')];
    rows.current = list;
    const read = () => {
      if (list.length < 2 || el.clientWidth < 400 || el.clientHeight < 200 || el.scrollHeight <= el.clientHeight + 1) {
        setCurrent(-1);
        setPreview(undefined);
        return;
      }
      if (el.scrollTop + el.clientHeight >= el.scrollHeight - 1) return setCurrent(list.length - 1);
      const inset = parseFloat(getComputedStyle(el).scrollPaddingTop) || 0;
      const line = el.getBoundingClientRect().top + inset + (el.clientHeight - inset) * 0.25;
      let lo = 0, hi = list.length;
      while (lo + 1 < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (list[mid]!.getBoundingClientRect().top <= line) lo = mid;
        else hi = mid;
      }
      setCurrent(lo);
    };
    read();
    el.addEventListener("scroll", read);
    const resize = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(read);
    resize?.observe(el);
    resize?.observe(column);
    return () => {
      resize?.disconnect();
      el.removeEventListener("scroll", read);
    };
  }, [anchors, viewport]);

  const index = preview ? turns.findIndex(t => t.key === preview.key) : -1;
  const turn = turns[index];
  useLayoutEffect(() => {
    const box = strip.current;
    const tick = box?.children[current] as HTMLElement | undefined;
    if (box && tick && !turn) box.scrollTop = tick.offsetTop - (box.clientHeight - tick.offsetHeight) / 2;
  }, [current, !!turn, turns.length]);

  if (current < 0) return null;
  function show(button: HTMLElement, key: string) {
    const rect = button.getBoundingClientRect();
    setPreview({ key, y: rect.top + rect.height / 2 - nav.current!.getBoundingClientRect().top });
  }
  function jump(i: number) {
    onJump();
    rows.current[i]?.scrollIntoView({ block: "start" });
    setPreview(undefined);
    viewport.current?.focus({ preventScroll: true });
  }
  return (
    <nav ref={nav} className="cl-turns" aria-label={S.turns} data-awake={awake || turn !== undefined || undefined}
      onMouseLeave={() => setPreview(undefined)}
      onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setPreview(undefined); }}
      onKeyDown={e => {
        if (e.key === "Escape") {
          e.stopPropagation();
          setPreview(undefined);
          viewport.current?.focus({ preventScroll: true });
        }
      }}>
      <div className="cl-turns__strip" ref={strip}
        onWheel={e => {
          const box = e.currentTarget;
          if (box.scrollHeight <= box.clientHeight && viewport.current) {
            viewport.current.scrollTop += e.deltaY * (e.deltaMode === 1 ? 16 : 1);
          }
        }}>
        {turns.map((t, i) => {
          const distance = turn ? Math.abs(i - index) : Infinity;
          return <button key={t.key} type="button" className="cl-turns__tick"
            aria-label={S.turn(i + 1, t.prompt, pinsOf(t).length > 0)}
            aria-current={i === current ? "location" : undefined}
            tabIndex={i === (turn ? index : current) ? 0 : -1}
            data-preview={i === index || undefined}
            onMouseEnter={e => show(e.currentTarget, t.key)}
            onFocus={e => show(e.currentTarget, t.key)}
            onKeyDown={e => {
              const next = { ArrowUp: i - 1, ArrowDown: i + 1, Home: 0, End: turns.length - 1 }[e.key];
              if (next === undefined) return;
              e.preventDefault();
              const target = strip.current?.children[next] as HTMLElement | undefined;
              target?.scrollIntoView({ block: "nearest" });
              target?.focus({ preventScroll: true });
            }}
            onClick={() => jump(i)}>
            <span style={{ width: Math.max(pinsOf(t).length > 0 ? 14 : 6, 26 - distance * 5) }} />
          </button>;
        })}
      </div>
      {turn && preview && <div className="cl-turns__preview" style={{ top: `clamp(0px, ${preview.y - 50}px, 100% - 100px)` }}>
        <div className="cl-turns__card">
          <button type="button" className="cl-turns__jump" tabIndex={-1} onClick={() => jump(index)}>
            <strong className="cl-turns__prompt">{turn.prompt}</strong>
            <span className="cl-turns__answer">{turn.answer}</span>
          </button>
{onPin !== undefined && turn.said.length > 0 && <button type="button" className="cl-turns__mark" aria-label={pinsOf(turn).length > 0 ? S.unpin : S.pin} aria-pressed={pinsOf(turn).length > 0}
            onClick={() => {
              // All of the turn's pins go by the one press.
              const on = pinsOf(turn);
              void onPin(on.length > 1 ? on : on[0] ?? turn.said.at(-1)!, on.length === 0).catch(() => undefined);
            }}>
            <MossIcon name="pin" size={15} selected={pinsOf(turn).length > 0} />
          </button>}
        </div>
      </div>}
    </nav>
  );
}
