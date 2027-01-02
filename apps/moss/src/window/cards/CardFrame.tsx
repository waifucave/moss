import { windowText } from "../window-text";
// A card the router placed in MOSS's window (spec §3.5, §5.5, §6.10): drawn by the core's own sealed frame, one
// single-use `moss-sealed://` page per card that MOSS's main process mints, serves and answers. The window knows the
// card's id, its bot and its kind; never its words, which live in the frame alone. A press on its buttons is judged
// by MOSS's main process (press.ts), not here. No filter, opacity or transform touches the frame (they read as hidden).
import { useEffect, useRef, useState } from "react";
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { bridge } from "../bridge";
import type { CardRow } from "../../shared/view";

/** A card's frame before it reports anything: the height it is drawn at (the engine reports only a growth past it, so a card that never grows never reports). */
export const CARD_DEFAULT_HEIGHT = 220;
/** The same for a card that is a title and one sentence (`CardRow.short`): under what it needs, so its page grows it to its own height. */
export const CARD_SHORT_HEIGHT = 120;
/** The same for the small card about an app: under its shortest page, so it is never taller than what it says. */
export const CARD_SMALL_HEIGHT = 96;
export const startHeight = (card: { small?: true; short?: true }): number => (card.small === true ? CARD_SMALL_HEIGHT : card.short === true ? CARD_SHORT_HEIGHT : CARD_DEFAULT_HEIGHT);

export function CardFrame(props: { card: CardRow; bare?: boolean; /** It stands in the message box, which has become it. */ boxed?: boolean; room?: number; /** The frame's last known height: a card opened again draws at it (the engine reports a height only when it grows). */ height?: number }) {
  const [src, setSrc] = useState<string | undefined>(undefined);
  const [painted, setPainted] = useState(false);
  const [measured, setMeasured] = useState(false);
  const [height, setHeight] = useState(props.height ?? startHeight(props.card));
  const [said, setSaid] = useState<string | undefined>(undefined);
  const place = props.boxed === true ? "box" as const : props.bare === true ? "bell" as const : undefined;
  useEffect(() => {
    let live = true;
    void bridge().cardFrame(props.card.id, place).then((url) => { if (live) setSrc(url); });
    const offPaint = bridge().onCardPaint?.(id => { if (id === props.card.id) setPainted(true); });
    const off = bridge().onCardHeight((id, h, at) => {
      if (id === props.card.id && at === place) { setHeight(h); setMeasured(true); }
    });
    // Why a press on it was refused (MOSS's main process says; the words are MOSS's or the engine's, shown as text).
    const offSaid = bridge().onCardSaid((id, words) => { if (id === props.card.id) setSaid(words); });
    return () => { live = false; off(); offPaint?.(); offSaid(); };
  }, [props.card.id]);
  // Reserve the entire device footer inside this window even when the strip
  // is short. The sealed page itself scrolls its comparison, never the actions.
  // A tall strip card needs its own scrollport too. Otherwise the strip
  // clips the top of the iframe to expose the footer, so the frame cannot
  // establish that its controls are unobstructed. Keep the header outside
  // the frame and let the sealed page scroll under its sticky actions.
  const fit = place !== undefined && !props.card.own ? Math.min(height, Math.max(120, Math.floor((props.room ?? 540) - 32))) : props.card.own ? Math.max(180, Math.min(456, Math.floor(props.room ?? 456)))
    : props.room === undefined ? height : Math.min(height, Math.max(CARD_DEFAULT_HEIGHT, Math.floor(props.room - extraOf(props.card))));
  // Behind the bell it stands in the line it was opened from; the conversation under it stays as it is.
  return (
    <div className={props.boxed === true ? "box-card" : props.bare === true ? "bell-card" : "card"} data-device-confirmation={props.card.own || undefined} data-card-painted={painted && measured || undefined} data-card={props.card.id} data-card-place={props.card.place}>
      {src !== undefined
        ? <iframe data-card-frame={props.card.id} src={src} aria-label={windowText("moss.bots.aCardThatNeedsYou")} style={{ height: fit }} />
        : <p className="card__wait">{windowText("moss.bots.openingTheCard")}</p>}
      {props.card.away !== undefined && said === undefined ? <p className="card__said" role="status" data-card-away>{windowText("moss.bots.named.cardOffline", { away: props.card.away })}</p> : null}
      {said !== undefined ? <p className="card__said" role="status" data-card-said>{said}</p> : null}
      {props.card.session !== undefined ? <CardSession session={props.card.session} /> : null}
    </div>
  );
}

/** Under a coding agent's card: what opens the agent's session, in MOSS Code. The card itself stays as it is. */
function CardSession({ session }: { session: string }) {
  const [now, setNow] = useState<"opening" | "failed">();
  return <button type="button" className="card__session" disabled={now === "opening"} onClick={() => {
    setNow("opening");
    void (bridge().openCodingSession?.(session) ?? Promise.resolve(false)).then((ok) => setNow(ok ? undefined : "failed"), () => setNow("failed"));
  }}>{now === "opening" ? windowText("moss.bots.openingMOSSCode") : now === "failed" ? windowText("moss.bots.couldnTOpenMOSSCode") : windowText("moss.bots.openItsSession")}<MossIcon name="open" size={14} /></button>;
}

/** The conversation kept in view above the strip until a card is opened (the css says the same on `.messages`: `min-height: 120px`). */
export const CONVERSATION_FLOOR = 120;
/** What one card takes beside its frame: the "needs you" line (33 px) and the gap (8 px). */
const ITEM_EXTRA = 41;
/** What a card in the message box may take of a window that high: most of it, and in a low one (large letters) no more than the bar, the bot's name and the
 *  box's own edges leave, so its answers stay in the window. */
export const roomForCard = (high: number): number => Math.round(Math.min(high * 0.62, high - 214));
/** The same with the line that opens a coding agent's session (its 25 px and the 8 px over it). */
const extraOf = (card: { session?: string }): number => ITEM_EXTRA + (card.session !== undefined ? 33 : 0);
/** The room when the column cannot be measured (no layout): the window's height less a bar, a one-line composer, the strip's own padding and the floor. */
const UNMEASURED_ABOVE = 64 + 88 + 22 + CONVERSATION_FLOOR;

/** The strip's room, measured on the real layout: its column's height, less what sits beside it in the column and does not grow (the bar, the composer however
 *  tall it is, a banner), less the strip's own padding and rule, less the conversation's floor. Undefined when the column has no layout yet. */
export function measureRoom(strip: HTMLElement): number | undefined {
  const column = strip.parentElement;
  if (column === null || column.clientHeight === 0) return undefined;
  let beside = 0;
  for (const sibling of Array.from(column.children)) {
    if (sibling === strip) continue;
    const css = getComputedStyle(sibling);
    // The transcript edge is display:none while a card is open. Its
    // negative margins would otherwise add a whole dock to the available
    // room, pushing the top of a tall frame behind the portrait.
    if (css.display === "none" || css.position === "absolute" || css.position === "fixed" || parseFloat(css.flexGrow) > 0) continue;
    beside += sibling.getBoundingClientRect().height + (parseFloat(css.marginTop) || 0) + (parseFloat(css.marginBottom) || 0);
  }
  const own = getComputedStyle(strip);
  const padding = (parseFloat(own.paddingTop) || 0) + (parseFloat(own.paddingBottom) || 0) + (parseFloat(own.borderBottomWidth) || 0);
  return Math.max(0, column.clientHeight - beside - padding - CONVERSATION_FLOOR);
}

/** Which cards are whole: the keeper first, then the others in order, each while its real frame height (reported by the frame itself) still fits what is left
 *  of the strip's room. A card whose frame has not reported is counted at the height it is drawn at (CARD_DEFAULT_HEIGHT). The keeper is always whole. */
export function wholeCards(cards: readonly { id: string; small?: true; session?: string }[], keeper: string, heights: Readonly<Record<string, number>>, room: number): Set<string> {
  const whole = new Set<string>();
  let used = 0;
  let full = false;
  const order = [...cards.filter((c) => c.id === keeper), ...cards.filter((c) => c.id !== keeper)];
  for (const c of order) {
    const h = heights[c.id] ?? startHeight(c);
    // The cards after the keeper are taken in order and stop at the first that does not fit: a later card never stays whole beside a folded earlier one.
    if (c.id === keeper || (!full && used + h + extraOf(c) <= room)) {
      whole.add(c.id);
      used += h + extraOf(c);
    } else full = true;
  }
  return whole;
}

/** The window's own strip (§3.5 ruling A): cards for another bot, or with no bot, while this window is in front.
 *  When the strip cannot show every card whole with its buttons (read from the frames' own heights against the strip's room, the column above the composer), only the keeper (the
 *  oldest, or the one the person opened) and the cards that still fit draw their frames; each other card is a line (who needs you, Open, and
 *  "Show what it asks"), its frame not in the page at all. */
/** The heights the frames have reported, kept past the strip's own mounting: the engine forwards a frame's height only when it grows, so a strip drawn again
 *  (another page, then back) must start from what it was told before. */
const knownHeights: Record<string, number> = {};

/** `newest`: over a dialog or the window, where the newest question stands first and whole, until the person opens another. */
export function Strip(props: { cards: CardRow[]; newest?: true; botName: (id: string) => string | undefined; onOpen: (bot: string) => void }) {
  const [pressed, setPressed] = useState<{ card: string; over: string | undefined } | undefined>(undefined);
  const last = props.cards.at(-1)?.id;
  const opened = pressed !== undefined && (props.newest !== true || pressed.over === last) ? pressed.card : undefined;
  const setOpened = (card: string) => setPressed({ card, over: last });
  const [heights, setHeights] = useState<Record<string, number>>(() => ({ ...knownHeights }));
  const [windowHeight, setWindowHeight] = useState(() => (typeof window !== "undefined" ? window.innerHeight : 0));
  const [measured, setMeasured] = useState<number | undefined>(undefined);
  const box = useRef<HTMLElement | null>(null);
  useEffect(() => {
    // Re-decided only when a frame reports a height, the window is resized, or what sits beside the strip (a composer that grew) changes size.
    const off = bridge().onCardHeight((id, h) => { knownHeights[id] = h; setHeights((prev) => (prev[id] === h ? prev : { ...prev, [id]: h })); });
    const measure = () => { if (box.current !== null) setMeasured(measureRoom(box.current)); };
    const resize = () => { setWindowHeight(window.innerHeight); measure(); };
    window.addEventListener("resize", resize);
    const watch = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : undefined;
    const column = box.current?.parentElement;
    if (watch !== undefined && column !== null && column !== undefined) {
      watch.observe(column);
      for (const sibling of Array.from(column.children)) if (sibling !== box.current) watch.observe(sibling);
    }
    measure();
    return () => { off(); window.removeEventListener("resize", resize); watch?.disconnect(); };
  }, [props.cards.length]);
  if (props.cards.length === 0) return null;
  const keeper = props.cards.some((c) => c.id === opened) ? opened! : props.newest === true ? last! : props.cards[0]!.id;
  const room = measured ?? windowHeight - UNMEASURED_ABOVE;
  const whole = props.cards.length > 1 && windowHeight > 0 ? wholeCards(props.cards, keeper, heights, room) : new Set(props.cards.map((c) => c.id));
  return (
    <section ref={box} className="strip" aria-label={windowText("moss.bots.needsYou")} data-room={Math.round(room)} data-opened={opened !== undefined && keeper === opened ? "" : undefined} data-folded={whole.size < props.cards.length ? "" : undefined}>
      {props.cards.map((c) => {
        const name = c.bot !== undefined ? props.botName(c.bot) : undefined;
        const folded = !whole.has(c.id);
        return (
          <div key={c.id} className="strip__item" style={props.newest === true && c.id === keeper ? { order: -1 } : undefined} data-folded={folded ? "" : undefined} data-size={heights[c.id] ?? startHeight(c)}>
            {c.own === true && !folded ? null : (
              <p className="strip__who">
                {c.own === true ? null : folded && props.newest === true && c.title !== undefined ? <span dir="auto" title={c.title}>{c.title}</span> : name !== undefined ? <><strong dir="auto" title={name}>{name}</strong> {windowText("moss.bots.needsYouOther")}</> : windowText("moss.bots.mOSSNeedsYou")}
                {c.bot !== undefined && c.own !== true ? <button type="button" className="text-button" onClick={() => props.onOpen(c.bot!)}>{windowText("moss.bots.open")}</button> : null}
                {folded ? <button type="button" className="text-button strip__open" data-open-card onClick={() => setOpened(c.id)}>{windowText("moss.bots.showWhatItAsks")}</button> : null}
              </p>
            )}
            {folded ? null : <CardFrame card={c} room={room} {...(heights[c.id] !== undefined ? { height: heights[c.id]! } : {})} />}
          </div>
        );
      })}
    </section>
  );
}
