// A card the router placed in MOSS's window (spec §3.5, §5.5, §6.10): drawn by the core's own sealed frame, one
// single-use `moss-sealed://` page per card that MOSS's main process mints, serves and answers. The window knows the
// card's id, its bot and its kind; never its words, which live in the frame alone. A press on its buttons is judged
// by MOSS's main process (press.ts), not here. No filter, opacity or transform touches the frame (they read as hidden).
import { useEffect, useState } from "react";
import { bridge } from "../bridge";
import type { CardRow } from "../../shared/view";

export function CardFrame(props: { card: CardRow; /** The frame's last known height: a card opened again draws at it (the engine reports a height only when it grows). */ height?: number }) {
  const [src, setSrc] = useState<string | undefined>(undefined);
  const [height, setHeight] = useState(props.height ?? 220);
  const [said, setSaid] = useState<string | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void bridge().cardFrame(props.card.id).then((url) => { if (live) setSrc(url); });
    const off = bridge().onCardHeight((id, h) => { if (id === props.card.id) setHeight(h); });
    // Why a press on it was refused (MOSS's main process says; the words are MOSS's or the engine's, shown as text).
    const offSaid = bridge().onCardSaid((id, words) => { if (id === props.card.id) setSaid(words.slice(0, 300)); });
    return () => { live = false; off(); offSaid(); };
  }, [props.card.id]);
  return (
    <div className="card" data-card={props.card.id} data-card-place={props.card.place}>
      {src !== undefined
        ? <iframe data-card-frame={props.card.id} src={src} title="A card that needs you" style={{ height }} />
        : <p className="card__wait">Opening the card…</p>}
      {said !== undefined ? <p className="card__said" role="status" data-card-said>{said}</p> : null}
    </div>
  );
}

/** The strip's room: the window's height less what stays beside it (the bar 64 px, the composer 88 px, the strip's own 22 px of padding and 120 px of the
 *  conversation kept in view), and what one card takes beside its frame: the "needs you" line (33 px) and the gap (8 px). */
const STRIP_ABOVE = 64 + 88 + 22 + 120;
const ITEM_EXTRA = 41;

/** Which cards are whole: the keeper first, then the others in order, each while its real frame height (reported by the frame itself) still fits what is left
 *  of the strip's room. A card whose frame has not reported a height yet is drawn (that is how it reports one). The keeper is always whole. */
export function wholeCards(cards: readonly { id: string }[], keeper: string, heights: Readonly<Record<string, number>>, windowHeight: number): Set<string> {
  const room = windowHeight - STRIP_ABOVE;
  const whole = new Set<string>();
  let used = 0;
  const order = [...cards.filter((c) => c.id === keeper), ...cards.filter((c) => c.id !== keeper)];
  for (const c of order) {
    const h = heights[c.id];
    if (h === undefined || c.id === keeper || used + h + ITEM_EXTRA <= room) {
      whole.add(c.id);
      used += (h ?? 0) + ITEM_EXTRA;
    }
  }
  return whole;
}

/** The window's own strip (§3.5 ruling A): cards for another bot, or with no bot, while this window is in front.
 *  When the strip cannot show every card whole with its buttons (read from the frames' own heights against the strip's room, the column above the composer), only the keeper (the
 *  oldest, or the one the person opened) and the cards that still fit draw their frames; each other card is a line (who needs you, Open, and
 *  "Show what it asks"), its frame not in the page at all. */
export function Strip(props: { cards: CardRow[]; botName: (id: string) => string | undefined; onOpen: (bot: string) => void }) {
  const [opened, setOpened] = useState<string | undefined>(undefined);
  const [heights, setHeights] = useState<Record<string, number>>({});
  const [windowHeight, setWindowHeight] = useState(() => (typeof window !== "undefined" ? window.innerHeight : 0));
  useEffect(() => {
    // Re-decided only when a frame reports a height, or the window is resized.
    const off = bridge().onCardHeight((id, h) => setHeights((prev) => (prev[id] === h ? prev : { ...prev, [id]: h })));
    const resize = () => setWindowHeight(window.innerHeight);
    window.addEventListener("resize", resize);
    return () => { off(); window.removeEventListener("resize", resize); };
  }, []);
  if (props.cards.length === 0) return null;
  const keeper = props.cards.some((c) => c.id === opened) ? opened! : props.cards[0]!.id;
  const whole = props.cards.length > 1 && windowHeight > 0 ? wholeCards(props.cards, keeper, heights, windowHeight) : new Set(props.cards.map((c) => c.id));
  return (
    <section className="strip" aria-label="Needs you" data-folded={whole.size < props.cards.length ? "" : undefined}>
      {props.cards.map((c) => {
        const name = c.bot !== undefined ? props.botName(c.bot) : undefined;
        const folded = !whole.has(c.id);
        return (
          <div key={c.id} className="strip__item" data-folded={folded ? "" : undefined} data-size={heights[c.id] ?? undefined}>
            <p className="strip__who">
              {name !== undefined ? <><strong>{name}</strong> needs you</> : "MOSS needs you"}
              {c.bot !== undefined ? <button type="button" className="text-button" onClick={() => props.onOpen(c.bot!)}>Open</button> : null}
              {folded ? <button type="button" className="text-button strip__open" data-open-card onClick={() => setOpened(c.id)}>Show what it asks</button> : null}
            </p>
            {folded ? null : <CardFrame card={c} {...(heights[c.id] !== undefined ? { height: heights[c.id]! } : {})} />}
          </div>
        );
      })}
    </section>
  );
}
