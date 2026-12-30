// The island as one surface (the Swift reference's `IslandStore` + `IslandController`, without the AppKit): every
// pending card goes through the queue — one on top, born from the housing; a newcomer replacing it unless
// it is hovered or typed into, when it waits in a small pill below; cards compacting by themselves into
// the strip's count after a while — and a click on the strip opens the island on Needs you, the tabs
// beside it. In M2 this mounts in its own `app.surface` window; here it draws into any container whose
// top edge stands for the screen's.
//
// A card that leaves the top — answered anywhere, compacted into the count, or replaced — goes back up into
// the housing as its birth played backwards, faster (the Swift island's return), drawn as the bare shape beneath
// whatever is on top now; with Reduce Motion it just goes. A choice in a question never sends by itself:
// ✓ does, as in the pill.
//
// Idle cost: nothing. No frame runs while nothing moves; the only timer is ONE wake-up at the queue's next
// self-compaction, armed only while a card is on top and not held.

import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactElement, type ReactNode } from "react";
import type { Mood } from "@waifucave/moss-plugin-sdk/ui";
import {
  chooseOption,
  draftComplete,
  emptyDraft,
  isSealed,
  questionAnswers,
  selfCompacts,
  readSeconds,
  typeOther,
  type CardFacePins,
  type IslandCard,
  type QuestionCard,
  type QuestionDraft,
} from "../model/cards";
import { cardGeometry, ISLAND, islandRect, showsWings, stripAction, stripLineRect, stripRect, tabForPart, waitingRect, type StripPart } from "../model/geometry";
import { FLUID, fluidSeconds } from "../model/fluid";
import { beginClosing, beginOpening, MORPH, morphSeconds, type MorphClock } from "../model/morph";
import { IslandQueue } from "../model/queue";
import { useKept } from "@waifucave/moss-plugin-sdk/ui";
import { NEEDS_YOU, guestTabs, select, selectedTab, tabState, type GuestTab, type IslandTab } from "../model/tabs";
import { t } from "../strings";
import { QuestionCardContent, SealedCardContent } from "./CardContent";
import { LiquidCard } from "./Liquid";
import { StripLine, useLines, type LineSource } from "./Lines";
import { NeedsYou, OpenIsland } from "./OpenIsland";
import { Strip } from "./Strip";
import { useSealedKit } from "./sealed";
import { useIslandStyles } from "./styles";
import { WaitingPill } from "./WaitingPill";
import type { Rect, ScreenShape } from "../model/geometry";

/** A tab beside Needs you: an `island.tab` entry (`guestTabs` decides how it shows). */
export interface IslandTabEntry extends GuestTab {
  render: () => ReactNode;
}

export interface IslandTimers {
  /** Milliseconds, monotonic. */
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  requestFrame(fn: () => void): unknown;
  cancelFrame(handle: unknown): void;
}

export const BROWSER_TIMERS: IslandTimers = {
  now: () => performance.now(),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
  requestFrame: (fn) => globalThis.requestAnimationFrame(fn),
  cancelFrame: (handle) => globalThis.cancelAnimationFrame(handle as number),
};

export interface IslandProps {
  shape: ScreenShape;
  /** Every pending card, oldest first. A card answered anywhere leaves this list. */
  cards: readonly IslandCard[];
  /** How many bots are working: the strip's right wing. */
  working?: number;
  /** Tabs after Needs you. */
  tabs?: readonly IslandTabEntry[];
  /** The bots' names and ids: another plugin named as one gets no tab. */
  botNames?: readonly string[];
  /** The plugins' lines (`island.line`): asked for only while the open island's Needs you tab is up. */
  lines?: LineSource;
  /** MOSS's main window is the one in front: no line is asked for or drawn, on the strip or in the open island. */
  mainFront?: boolean;
  /** A bot's name for its id, for a line that names a bot. */
  botName?: (id: string) => string | undefined;
  botFace?: (id: string) => CardFacePins | undefined;
  botMood?: (id: string) => Mood | undefined;
  /** The tab the working wing opens on; the island's current one when absent. */
  workingTab?: string;
  /** A question answered here. Resolve false (or throw) when the answer did not go through. */
  onAnswerQuestion?: (card: QuestionCard, answers: Record<string, string>) => Promise<boolean> | boolean | void;
  onOpenChange?: (open: boolean) => void;
  /** The parts that take clicks, x from the island's centre: the strip, the open island, the card on top and the
   *  newcomer under it; and what is drawn, which adds a card on its way back into the strip. An overlay passes every
   *  other click through to what lies below, and its window covers no more than what is drawn (the surface host). */
  onRegions?: (regions: readonly Rect[], drawn: readonly Rect[]) => void;
  /** Open for good, with no strip and no floating cards: the island as a normal window (Wayland), where every card
   *  waits in Needs you. */
  alwaysOpen?: boolean;
  reducedMotion?: boolean;
  /** Changes when cards waiting in the strip should come up at once (the pill stepped aside for the main window). */
  bringBackSignal?: number;
  timers?: IslandTimers;
}

const ESTIMATED_CARD_HEIGHT = 132;
/** How long an open island stays up with the pointer away from it. Its window never takes the keyboard (an overlay is
 *  unfocusable, so Esc never arrives) and a click outside passes through to what is under it, so leaving is the one way a
 *  person puts it away; it must not stand open on the screen once they have. */
export const OPEN_IDLE_MS = 1500;
const ESTIMATED_CARD_HEIGHT_NOTE = 0;
const NO_TABS: readonly IslandTabEntry[] = [];
/** A card still arriving: laid out (so its height is known) but not drawn and not clickable. */
const HELD_BACK = { visibility: "hidden", pointerEvents: "none" } as const;

export function Island(props: IslandProps): ReactElement {
  useIslandStyles();
  const { shape, cards, working = 0, workingTab, onAnswerQuestion, onOpenChange, alwaysOpen = false } = props;
  const reducedMotion = props.reducedMotion === true || alwaysOpen;
  const timers = props.timers ?? BROWSER_TIMERS;
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const queue = useRef(new IslandQueue()).current;
  const known = useRef(new Set<string>());
  const births = useRef(new Map<string, number>());
  const heights = useRef(new Map<string, number>());
  const rootRef = useRef<HTMLDivElement | null>(null);
  /** What the open island needs to show its first card with its buttons (measured while Needs you is up). */
  const [fit, setFit] = useState(0);
  const [drafts, setDrafts] = useState<Record<string, QuestionDraft>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [sending, setSending] = useState<Set<string>>(new Set());
  // The open island and its chosen tab are the user's place: kept across a reload of this document (a plugin with its own
  // layer installed, turned on or updated loads it again), so an open island stays open on the same tab (`useKept`). A
  // reload that finds it open opens it again at once, with no animation, and tells the host (the window is sized by it).
  const [keptOpen, setKeptOpen] = useKept<boolean>("island.open", false);
  const [keptTab, setKeptTab] = useKept<string | null>("island.tab", null);
  const restoredOpen = useRef(keptOpen && !alwaysOpen);
  const [morph, setMorph] = useState<MorphClock>(() => (restoredOpen.current ? beginOpening({ openedAt: null, closing: null }, timers.now(), true) : { openedAt: null, closing: null }));
  useEffect(() => {
    if (restoredOpen.current) onOpenChange?.(true);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // A kit whose frames arrive after the card (the app's real one) holds a sealed card back until every frame is in place:
  // an empty or half-drawn card is never shown, and the window is not sized for one.
  const gated = useSealedKit().holdsUntilWhole === true;
  const [whole, setWhole] = useState<Record<string, boolean>>({});
  const clockStarted = useRef(new Set<string>());
  const [stripHovered, setStripHovered] = useState(false);
  const [waitingHovered, setWaitingHovered] = useState(false);
  const [openHovered, setOpenHovered] = useState(false);

  const given = props.tabs ?? NO_TABS;
  const botNames = props.botNames;
  const extraTabs = useMemo(() => guestTabs(given, botNames), [given, botNames]);
  // Keyed by what the tabs are, not by the array: a parent passing a fresh array each render changes nothing.
  const tabKey = extraTabs.map(({ id, title }) => `${id}\u0000${title}`).join("\u0001");
  const tabList = useMemo(() => [NEEDS_YOU, ...extraTabs.map(({ id, title }) => ({ id, title }))], [tabKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // The tab the user chose is kept by its id (the list's order changes as tabs come and go): a reload starts on it, and a
  // tab that arrives after the first render (a guest's, announced later) takes the choice when it shows up.
  const wanted = useRef(keptTab);
  const indexOf = (list: readonly IslandTab[], id: string | null) => (id === null ? -1 : list.findIndex((t) => t.id === id));
  const [tabs, setTabs] = useState(() => tabState(tabList, Math.max(0, indexOf(tabList, wanted.current))));
  useEffect(
    () =>
      setTabs((s) => {
        if (s.tabs === tabList) return s;
        const at = indexOf(tabList, wanted.current);
        return tabState(tabList, at >= 0 ? at : Math.min(s.selected, tabList.length - 1));
      }),
    [tabList],
  );
  const choose = useCallback(
    (id: string) => {
      wanted.current = id;
      setKeptTab(id);
      setTabs((s) => select(s, id));
    },
    [setKeptTab],
  );

  const nowS = () => timers.now() / 1000;
  const byId = useMemo(() => new Map(cards.map((c) => [c.id, c])), [cards]);

  // The card going back up into the housing, if one is: its birth clock and the height it had.
  const leaving = useRef<{ id: string; bornAt: number; returningAt: number; height: number } | null>(null);

  const syncBirths = useCallback(() => {
    const current = queue.current?.id;
    for (const [id, bornAt] of [...births.current]) {
      if (id === current) continue;
      births.current.delete(id);
      if (!reducedMotion) leaving.current = { id, bornAt, returningAt: timers.now(), height: heights.current.get(id) ?? ESTIMATED_CARD_HEIGHT };
    }
    if (current && !births.current.has(current)) births.current.set(current, timers.now());
  }, [queue, timers, reducedMotion]);

  // Cards in and out of the queue, as the pending list changes.
  useLayoutEffect(() => {
    const now = nowS();
    const ids = new Set(cards.map((c) => c.id));
    for (const id of known.current) if (!ids.has(id)) queue.resolve(id, now);
    for (const card of cards) if (!known.current.has(card.id)) queue.arrive(card.id, selfCompacts(card), now, readSeconds(card));
    known.current = ids;
    syncBirths();
    bump();
  }, [cards]); // eslint-disable-line react-hooks/exhaustive-deps

  // The pill stepped aside for the main window: a card (or question) waiting in the strip comes up at once, not after a fold.
  const signalSeen = useRef(props.bringBackSignal ?? 0);
  useEffect(() => {
    const signal = props.bringBackSignal ?? 0;
    if (signal === signalSeen.current) return;
    signalSeen.current = signal;
    if (queue.bringBack(nowS(), (id) => { const c = byId.get(id); return c === undefined ? undefined : readSeconds(c); })) {
      syncBirths();
      bump();
    }
  }, [props.bringBackSignal]); // eslint-disable-line react-hooks/exhaustive-deps

  // Any touch of the card on top starts its wait again (at most a few a second: the timer is moved, nothing re-renders).
  const lastTouch = useRef(0);
  const touch = useCallback(() => {
    const t = timers.now();
    if (t - lastTouch.current < 250) return;
    lastTouch.current = t;
    queue.touchCurrent(nowS());
    bump();
  }, [queue, timers]); // eslint-disable-line react-hooks/exhaustive-deps

  const isOpen = alwaysOpen || morph.openedAt !== null;
  const openNow = isOpen && !morph.closing;
  useEffect(() => {
    if (!alwaysOpen && openNow !== keptOpen) setKeptOpen(openNow);
  }, [alwaysOpen, openNow, keptOpen, setKeptOpen]);
  // The plugins' lines are asked for only while they can be seen: the island open, on Needs you, and not on its way out.
  // Also on the closed strip (the owner's ruling: "when MOSS isn't in front"): the first line shows under it while nothing
  // waits and MOSS's window is not the one in front. While the window is in front nothing is asked at all.
  const front = props.mainFront === true;
  const needsYouUp = isOpen && !morph.closing && (selectedTab(tabs)?.id ?? NEEDS_YOU.id) === NEEDS_YOU.id;
  const stripLineUp = !alwaysOpen && !isOpen && cards.length === 0 && !front;
  const lines = useLines(props.lines, front ? "off" : needsYouUp ? "open" : stripLineUp ? "closed" : "off");
  const now = timers.now();
  const current = queue.current ? byId.get(queue.current.id) : undefined;
  const showCurrent = current !== undefined && (!gated || !isSealed(current) || whole[current.id] === true);
  const waiting = queue.waiting ? byId.get(queue.waiting.id) : undefined;
  const bornAt = current && showCurrent ? births.current.get(current.id) : undefined;
  const birthSeconds = bornAt === undefined ? FLUID.settle : (now - bornAt) / 1000;
  const morphMoving = !alwaysOpen && isOpen && (morph.closing !== null || morphSeconds(morph, now) < MORPH.settle);
  const back = leaving.current;
  const backSeconds = back ? fluidSeconds(now, back.bornAt, back.returningAt) : 0;
  const returning = back !== null && backSeconds > 0 && !isOpen && !reducedMotion;
  const moving = (!isOpen && showCurrent && birthSeconds < FLUID.settle && !reducedMotion) || (morphMoving && !reducedMotion) || returning;

  // A card held back is born when it is shown, not when it arrived.
  useEffect(() => {
    if (!gated || !current || !showCurrent) return;
    births.current.set(current.id, timers.now());
    // Its untouched time starts when it is first shown, not when it arrived (a card held back for late frames must not fold unseen).
    if (!clockStarted.current.has(current.id)) {
      clockStarted.current.add(current.id);
      queue.startClock(current.id, nowS());
    }
    bump();
  }, [gated, showCurrent, current?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // The one wake-up: the current card's self-compaction. A card held back (its frames are not whole) has not begun its wait: nobody can see it yet (`startClock`, above). It is not held for ever
  // either: one that has not been shown 60 s after it came to the top folds into the strip, still pending, so the strip's cards can come back up (`bringBack`).
  const held = current !== undefined && !showCurrent;
  const deadline = held ? (births.current.get(current.id) ?? timers.now()) / 1000 + IslandQueue.heldFoldAfter : queue.nextDeadline;
  const heldId = held ? current.id : undefined;
  useEffect(() => {
    if (deadline === null) return;
    const handle = timers.setTimeout(() => {
      if (heldId !== undefined) queue.foldUnseen(heldId, nowS());
      else queue.tick(nowS());
      syncBirths();
      bump();
    }, Math.max(0, deadline * 1000 - timers.now()));
    return () => timers.clearTimeout(handle);
  }); // re-armed after every render, for whatever the queue now says

  // A return that has played out (or that the island opened over) is done; one that began after this render
  // is the next render's to judge.
  useEffect(() => {
    if (back !== null && leaving.current === back && !returning) leaving.current = null;
  });

  // Frames only while a shape moves.
  useEffect(() => {
    if (!moving) return;
    const handle = timers.requestFrame(() => bump());
    return () => timers.cancelFrame(handle);
  });

  const open = useCallback(
    (tab: string | null) => {
      setMorph((m) => beginOpening(m, timers.now(), reducedMotion));
      if (tab) choose(tab);
      setOpenHovered(true); // opened by a press on the strip: the pointer is on it
      onOpenChange?.(true);
    },
    [onOpenChange, reducedMotion, timers, choose],
  );

  const close = useCallback(() => {
    if (alwaysOpen) return;
    setMorph((m) => {
      if (m.openedAt === null || m.closing) return m;
      const { clock, durationMs } = beginClosing(m, timers.now());
      timers.setTimeout(() => setMorph({ openedAt: null, closing: null }), reducedMotion ? 0 : durationMs);
      return clock;
    });
    onOpenChange?.(false);
  }, [onOpenChange, reducedMotion, timers, alwaysOpen]);

  // The pointer away from the open island puts it away after a moment (a window with no keyboard has no Esc, and a click
  // outside goes to what is under it). The pointer coming back stops it.
  useEffect(() => {
    if (alwaysOpen || !isOpen || morph.closing || openHovered) return;
    const handle = timers.setTimeout(close, OPEN_IDLE_MS);
    return () => timers.clearTimeout(handle);
  }, [alwaysOpen, isOpen, morph.closing, openHovered, close, timers]);

  // Esc closes the open island.
  useEffect(() => {
    if (!isOpen || morph.closing) return;
    const onKey = (event: KeyboardEvent) => {
      // (An Escape that only cancels a word's conversion closes nothing.)
      if (event.key === "Escape" && !event.isComposing && event.keyCode !== 229) close();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [isOpen, morph.closing, close]);

  const counts = { waiting: cards.length, working };
  const partTabs = { needsYou: NEEDS_YOU.id, working: workingTab ?? "" };
  const onStripPart = (part: StripPart) => {
    const tab = tabForPart(part, partTabs) || null;
    const action = stripAction(tab, isOpen && !morph.closing, selectedTab(tabs)?.id ?? null);
    if (action.kind === "open") open(action.tab);
    else if (action.kind === "select") choose(action.tab);
    else close();
  };

  // Answers to questions, here or in Needs you.
  const draftOf = (card: IslandCard) => drafts[card.id] ?? emptyDraft();
  const setDraft = (card: IslandCard, draft: QuestionDraft) => setDrafts((d) => ({ ...d, [card.id]: draft }));
  const submit = async (card: QuestionCard, draft: QuestionDraft) => {
    if (sending.has(card.id)) return;
    setSending((s) => new Set(s).add(card.id));
    let ok = false;
    try {
      ok = (await onAnswerQuestion?.(card, questionAnswers(card.questions, draft))) !== false;
    } catch {
      ok = false;
    }
    setSending((s) => {
      const next = new Set(s);
      next.delete(card.id);
      return next;
    });
    setErrors((e) => {
      const next = { ...e };
      if (ok) delete next[card.id];
      else next[card.id] = t("moss.island.notSent");
      return next;
    });
  };
  /** The next question, or — after the last, once every question has an answer — the answers. */
  const advance = (card: IslandCard, draft: QuestionDraft = draftOf(card)) => {
    if (card.kind !== "question") return;
    if (draft.visible < card.questions.length - 1) {
      setDraft(card, { ...draft, visible: draft.visible + 1 });
      return;
    }
    if (draftComplete(card.questions, draft)) void submit(card, draft);
  };
  const questionHandlers = (card: IslandCard) => ({
    onChoose: (q: number, o: number) => {
      if (card.kind !== "question") return;
      // Choosing only chooses: ✓ (or › before the last question) moves on, as in the pill.
      setDraft(card, chooseOption(draftOf(card), card.questions[q]!, q, o));
    },
    onType: (q: number, text: string) => {
      if (card.kind === "question") setDraft(card, typeOther(draftOf(card), card.questions[q]!, q, text));
    },
    onBack: () => setDraft(card, { ...draftOf(card), visible: Math.max(0, draftOf(card).visible - 1) }),
    onAdvance: () => advance(card),
  });

  // The card on top: its geometry from its measured height.
  const contentRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!current || !contentRef.current) return;
    const h = layoutHeight(contentRef.current);
    if (h > 0 && heights.current.get(current.id) !== h + 2 * ISLAND.cardPadding) {
      heights.current.set(current.id, h + 2 * ISLAND.cardPadding);
      bump();
    }
  });

  // The frames inside a card say their size after it is laid out: measure again when it changes.
  useEffect(() => {
    const el = contentRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => bump());
    observer.observe(el);
    return () => observer.disconnect();
  }, [current?.id]);

  // The open island grows to show one card with its buttons: its first row's height plus what lies above it, read from
  // the page itself (the frames inside a card say their size after layout, so it is read again when they do).
  useEffect(() => {
    const root = rootRef.current;
    if (!isOpen || !root) return;
    const measure = () => {
      const row = root.querySelector<HTMLElement>(".clv-needs-row");
      const body = root.querySelector<HTMLElement>(".clv-tab-body");
      const content = root.querySelector<HTMLElement>(".clv-open-content");
      if (!row || !body || !content) return;
      const total = Math.ceil(body.getBoundingClientRect().top - content.getBoundingClientRect().top + 1 + row.getBoundingClientRect().height + 14);
      setFit((old) => (old === total ? old : total));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    for (const el of root.querySelectorAll(".clv-needs-row")) observer.observe(el);
    return () => observer.disconnect();
  });
  useEffect(() => {
    if (cards.length === 0 && fit !== 0) setFit(0);
  }, [cards.length, fit]);

  const tabBody = (() => {
    const tab = selectedTab(tabs);
    if (!tab || tab.id === NEEDS_YOU.id) {
      return (
        <NeedsYou
          cards={cards}
          drafts={drafts}
          errors={errors}
          lines={lines}
          botName={props.botName}
          botFace={props.botFace}
          botMood={props.botMood}
          onChoose={(card, q, o) => questionHandlers(card).onChoose(q, o)}
          onType={(card, q, text) => questionHandlers(card).onType(q, text)}
          onBack={(card) => questionHandlers(card).onBack()}
          onAdvance={(card) => questionHandlers(card).onAdvance()}
        />
      );
    }
    return extraTabs.find((entry) => entry.id === tab.id)?.render() ?? null;
  })();

  const strip = alwaysOpen ? null : stripRect(shape, showsWings(counts));
  const from = strip ?? { x: -60, y: 0, width: 120, height: 0 };
  const geometry = current
    ? cardGeometry(shape, { width: ISLAND.cardWidth, height: heights.current.get(current.id) ?? ESTIMATED_CARD_HEIGHT }, { rounded: true })
    : null;

  // What takes clicks now. Reported when it changes, so the surface host can pass every other click through.
  const regions: Rect[] = [];
  if (strip) regions.push(grow(strip, ISLAND.stripGlowMargin));
  const openRect = islandRect(shape, undefined, fit);
  if (isOpen) regions.push(openRect);
  else if (current && geometry && showCurrent) {
    const left = -geometry.panelSize.width / 2;
    regions.push({ ...geometry.card, x: left + geometry.card.x });
    if (waiting) {
      const pill = waitingRect(geometry);
      regions.push({ ...pill, x: left + pill.x });
    }
  }
  // The first line, under the closed strip (never while a card waits, the island is open or the window is in front).
  const stripLine = stripLineUp && lines.lines.length > 0 ? lines.lines[0]! : undefined;
  const stripLineAt = stripLine !== undefined ? stripLineRect(shape) : undefined;
  if (stripLineAt !== undefined) regions.push(stripLineAt);
  const drawn: Rect[] = [...regions];
  if (returning && back) {
    const g = cardGeometry(shape, { width: ISLAND.cardWidth, height: back.height }, { rounded: true });
    drawn.push({ ...g.card, x: -g.panelSize.width / 2 + g.card.x });
  }
  const keyOf = (list: readonly Rect[]) => list.map((r) => `${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.width)},${Math.round(r.height)}`).join(";");
  const regionKey = `${keyOf(regions)}|${keyOf(drawn)}`;
  const onRegions = props.onRegions;
  useLayoutEffect(() => {
    onRegions?.(regions, drawn);
  }, [regionKey, onRegions]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="clv-island" data-open={isOpen || undefined} ref={rootRef}>
      {alwaysOpen ? null : (
        <span onMouseEnter={() => setStripHovered(true)} onMouseLeave={() => setStripHovered(false)}>
          <Strip shape={shape} counts={counts} hovered={stripHovered && !isOpen} onPart={onStripPart} />
        </span>
      )}
      {stripLine !== undefined && stripLineAt !== undefined ? (
        <StripLine line={stripLine} left={stripLineAt.x} top={stripLineAt.y} width={stripLineAt.width} height={stripLineAt.height} botName={props.botName} botFace={props.botFace} botMood={props.botMood} onOpen={() => open(NEEDS_YOU.id)} />
      ) : null}
      {returning && back ? (
        <div className="clv-returning" aria-hidden="true">
          <LiquidCard geometry={cardGeometry(shape, { width: ISLAND.cardWidth, height: back.height }, { rounded: true })} seconds={backSeconds}>
            <div />
          </LiquidCard>
        </div>
      ) : null}
      {isOpen ? (
        <span style={{ display: "contents" }} onMouseEnter={() => setOpenHovered(true)} onMouseLeave={() => setOpenHovered(false)}>
        <OpenIsland
          shape={shape}
          size={openRect}
          seconds={morphMoving ? morphSeconds(morph, now) : undefined}
          from={from}
          reducedMotion={reducedMotion}
          tabs={tabs}
          count={selectedTab(tabs)?.id === NEEDS_YOU.id ? cards.length : undefined}
          onSelectTab={choose}
          onTopBand={(x) => onStripPart(x < -(shape.housing?.width ?? 0) / 2 ? "waitingWing" : x > (shape.housing?.width ?? 0) / 2 ? "workingWing" : "housing")}
        >
          {tabBody}
        </OpenIsland>
        </span>
      ) : current && geometry ? (
        <div
          style={showCurrent ? undefined : HELD_BACK}
          onMouseEnter={() => {
            queue.hoverCurrent(true, nowS());
            bump();
          }}
          onMouseLeave={() => {
            queue.hoverCurrent(false, nowS());
            bump();
          }}
          onMouseMove={() => touch()}
          onWheel={() => touch()}
          onKeyDown={() => touch()}
          onPointerDown={() => touch()}
          onFocus={(event) => {
            if (event.target instanceof HTMLInputElement) {
              queue.typingCurrent(true, nowS());
              bump();
            }
          }}
          onBlur={(event) => {
            if (event.target instanceof HTMLInputElement) {
              queue.typingCurrent(false, nowS());
              bump();
            }
          }}
        >
          {/* Before the card in the tree, so the card paints over it: nothing is ever drawn over a sealed part. */}
          {waiting ? (
            <div className="clv-card-panel" style={{ width: geometry.panelSize.width, height: geometry.panelSize.height + ISLAND.waitingGap + ISLAND.waitingHeight, left: `calc(50% - ${geometry.panelSize.width / 2}px)` }}>
              <span onMouseEnter={() => setWaitingHovered(true)} onMouseLeave={() => setWaitingHovered(false)}>
                <WaitingPill
                  card={waiting}
                  rect={waitingRect(geometry)}
                  hovered={waitingHovered}
                  onClick={() => {
                    queue.clickWaiting(nowS());
                    syncBirths();
                    setWaitingHovered(false);
                    bump();
                  }}
                />
              </span>
            </div>
          ) : null}
          <LiquidCard
            geometry={geometry}
            seconds={birthSeconds < FLUID.settle ? birthSeconds : undefined}
            hovered={queue.currentHovered}
            reducedMotion={reducedMotion}
            label={t(current.kind === "question" ? "moss.island.question" : current.kind === "link" ? "moss.island.linkRequest" : "moss.island.approval")}
          >
            <div ref={contentRef}>
              {/* A card starts as itself: what was opened in the one before it (its other answers, everything it says) stays with that one. */}
              {isSealed(current) ? (
                <SealedCardContent key={current.id} card={current} onReady={(ready) => setWhole((w) => (w[current.id] === ready ? w : { ...w, [current.id]: ready }))} />
              ) : (
                <QuestionCardContent key={current.id} card={current} draft={draftOf(current)} error={errors[current.id]} sending={sending.has(current.id)} {...questionHandlers(current)} />
              )}
            </div>
          </LiquidCard>
        </div>
      ) : null}
    </div>
  );
}

/** A card's room is its layout height. A hovered card is drawn grown (a transform on its shell), and `getBoundingClientRect`
 *  reports the drawn size: read that, the window grows with the hover, the pointer at the card's edge leaves, the card
 *  shrinks, the window follows, and the pointer is back over it (the card flipped 247/251 on the owner's screen, its buttons
 *  not showing at each turn). The drawn height is divided by the drawn scale (its width over its layout width) to get the
 *  layout height back, fractions kept. */
export function layoutHeight(el: HTMLElement): number {
  const rect = el.getBoundingClientRect();
  const scale = el.offsetWidth > 0 && rect.width > 0 ? rect.width / el.offsetWidth : 1;
  // Clamped to a sane range (a frame's own cap is 4000): a transient zero or runaway reading is never a room.
  return Math.min(4000, Math.max(0, Math.ceil(rect.height / scale - 0.01)));
}

function grow(rect: Rect, by: number): Rect {
  return { x: rect.x - by, y: rect.y, width: rect.width + 2 * by, height: rect.height + by };
}
