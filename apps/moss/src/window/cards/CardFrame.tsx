// A card the router placed in MOSS's window (spec §3.5, §5.5, §6.10): drawn by the core's own sealed frame, one
// single-use `moss-sealed://` page per card that MOSS's main process mints, serves and answers. The window knows the
// card's id, its bot and its kind; never its words, which live in the frame alone. A press on its buttons is judged
// by MOSS's main process (press.ts), not here. No filter, opacity or transform touches the frame (they read as hidden).
import { useEffect, useState } from "react";
import { bridge } from "../bridge";
import type { CardRow } from "../../shared/view";

export function CardFrame(props: { card: CardRow }) {
  const [src, setSrc] = useState<string | undefined>(undefined);
  const [height, setHeight] = useState(220);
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

/** The room the strip needs to show `n` cards whole (a card is about 262 px with its "needs you" line, 22 px of padding, and the strip is 60% of the
 *  column, the window's height): whether the window is tall enough. Without `matchMedia` (a test page) there is always room. */
export function stripRoom(n: number): number {
  return Math.ceil((262 * n + 22) / 0.6);
}
function useRoomFor(n: number): boolean {
  const query = `(min-height: ${stripRoom(n)}px)`;
  const mq = (): MediaQueryList | undefined => (typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(query) : undefined);
  const [fits, setFits] = useState(() => mq()?.matches ?? true);
  useEffect(() => {
    const m = mq();
    if (m === undefined) return;
    const set = () => setFits(m.matches);
    set();
    m.addEventListener("change", set);
    return () => m.removeEventListener("change", set);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);
  return fits;
}

/** The window's own strip (§3.5 ruling A): cards for another bot, or with no bot, while this window is in front.
 *  When the window is too short to show every card whole with its buttons, only the keeper (the oldest, or the one the person opened) draws its
 *  frame; each other card is a line (who needs you, Open, and "Show what it asks"), its frame not in the page at all. */
export function Strip(props: { cards: CardRow[]; botName: (id: string) => string | undefined; onOpen: (bot: string) => void }) {
  const [opened, setOpened] = useState<string | undefined>(undefined);
  const roomy = useRoomFor(props.cards.length);
  if (props.cards.length === 0) return null;
  const keeper = props.cards.some((c) => c.id === opened) ? opened : props.cards[0]!.id;
  const fold = props.cards.length > 1 && !roomy;
  return (
    <section className="strip" aria-label="Needs you" data-folded={fold ? "" : undefined}>
      {props.cards.map((c) => {
        const name = c.bot !== undefined ? props.botName(c.bot) : undefined;
        const folded = fold && c.id !== keeper;
        return (
          <div key={c.id} className="strip__item" data-folded={folded ? "" : undefined}>
            <p className="strip__who">
              {name !== undefined ? <><strong>{name}</strong> needs you</> : "MOSS needs you"}
              {c.bot !== undefined ? <button type="button" className="text-button" onClick={() => props.onOpen(c.bot!)}>Open</button> : null}
              {folded ? <button type="button" className="text-button strip__open" data-open-card onClick={() => setOpened(c.id)}>Show what it asks</button> : null}
            </p>
            {folded ? null : <CardFrame card={c} />}
          </div>
        );
      })}
    </section>
  );
}
