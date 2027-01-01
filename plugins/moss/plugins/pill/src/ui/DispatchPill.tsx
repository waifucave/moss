// The Dispatch pill as one component (the Swift reference's `DispatchPillController` and `DispatchPillView`, as React
// state): the compact pill grows into the typing pill on the first keystroke, compresses into the working
// pill (the plume) when a message goes, morphs into the card on top while an ask waits, and shows a pinned
// turn alone. One spring drives the shape; a content swap fades the old content out before the shape moves
// and reveals the new one near the end of its travel. Frames run only while something moves.
//
// The host feeds it: who it messages (`pill.target`), the turn's state and the tools it used, the agents
// working for it, the asks waiting and the recent turns. It reports back what the user does.

import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState, type ReactElement } from "react";
import { errorWords } from "@waifucave/moss-plugin-sdk/ui";
import { assignPaletteSlots, type ChildItem } from "../model/children";
import { questionAdvance, questionAnswers, chooseOption, emptyDraft, typeOther, type PillCard, type QuestionCard, type QuestionDraft } from "../model/cards";
import type { PillPieces } from "../model/placement";
import { PILL, barLook, canvasSize, cardSize, contentReveal, estimatedMenuHeight, mainSize, previewCeiling, previewHeight, type Presentation, type Size } from "../model/metrics";
import { CHILD_PALETTES, type PlumeThrow } from "../model/plume";
import { turnPreview, type Exchange } from "../model/preview";
import { restingSpring, retarget, settled, stepSpring, type SizeSpring } from "../model/spring";
import { t } from "../strings";
import { Bar, BarMenus, targetLabel, type BarMenu, type PillTarget } from "./Bar";
import { CardBody } from "./Card";
import { Children } from "./Children";
import { BROWSER_FRAMES, Plume, type FrameTimers } from "./Plume";
import { Preview } from "./Preview";
import { useLeaves } from "./rest";
import { Shell } from "./Shell";
import { usePillStyles } from "./styles";

export interface DispatchPillProps {
  target: PillTarget;
  targets?: readonly PillTarget[];
  onTarget?: (id: string) => void;
  /** The target's turn runs (or a sent message's turn is on its way). */
  running?: boolean;
  /** Stop was pressed and the turn has not ended yet. */
  stopping?: boolean;
  /** The placeholder while the turn runs, when the typing pill is open over it. */
  verb?: string;
  /** The tools and sites this turn used, in order: each new one leaves the nozzle once. */
  thrown?: readonly PlumeThrow[];
  /** The running round's: thrown again in turn while it runs. */
  repeating?: readonly PlumeThrow[];
  /** The agents working for the target. */
  agents?: readonly ChildItem[];
  /** The asks waiting, the one shown first. */
  cards?: readonly PillCard[];
  /** Recent turns, oldest first, for a pinned turn. */
  exchanges?: readonly Exchange[];
  /** The turn shown alone (a reply that just came, or one the user moved to); null: none. */
  pinned?: number | null;
  onPinned?: (index: number | null) => void;
  /** The draft, when the host keeps it; otherwise the pill keeps its own. */
  draft?: string;
  onDraft?: (text: string) => void;
  /** Sends the words; a rejection (the runtime refused the send) puts them back in the pill's own field while it is
   *  still empty. */
  onSend?: (text: string) => void | Promise<void>;
  onStop?: () => void;
  /** A question card's answers; false (or a rejection) shows an error and keeps the card. */
  onAnswerQuestion?: (card: QuestionCard, answers: Record<string, string>) => boolean | Promise<boolean>;
  onOpenAgent?: (id: string) => void;
  onStopAgent?: (id: string) => void;
  onOpenInApp?: () => void;
  onFullScreen?: () => void;
  /** The window's size for everything drawn (the shape, the row above it, the shadow margin). */
  onCanvas?: (size: Size) => void;
  /** What it draws, for the regions that take clicks (`PillPieces`). */
  onPieces?: (pieces: PillPieces) => void;
  /** The screen's visible height, for the card and preview ceilings. */
  visibleHeight?: number;
  initialPresentation?: Presentation;
  /** A menu open from the start (the gallery's). */
  initialMenu?: BarMenu;
  reducedMotion?: boolean;
  timers?: FrameTimers;
  /** The person called it and it is on the screen: Escape and being left for a while end that (`rest.ts`). Absent, it stays. */
  onLeave?: () => void;
}

/** How long the old content takes to fade before a swap moves the shape. */
const FADE_OUT = PILL.contentFadeOut;
/** How long a new agent's pill takes to rise out of the main one. */
const ENTRANCE = 0.38;
const LINE_HEIGHT = 20;
/** The longest a pointer is taken to be down with no release heard (a context menu or the system can swallow it). */
const PRESS_HOLD_MAX_MS = 1_000;
const NO_AGENTS: readonly ChildItem[] = [];
const NO_CARDS: readonly PillCard[] = [];
const NO_THROWS: readonly PlumeThrow[] = [];
const NO_EXCHANGES: readonly Exchange[] = [];

type ContentKey = "bar" | `card:${string}` | `preview:${number}`;

interface Swap {
  /** The content drawn now (during a fade, the old one). */
  shown: ContentKey;
  /** The content that takes over once the fade ends, or null. */
  next: ContentKey | null;
  /** When the old content began fading (ms), or null outside a fade. */
  fadeStart: number | null;
  /** The size the shape had when the new content took over: the reveal measures from it. */
  origin: Size;
  /** A swap's new content is still being carried to its size, revealed near the end of the travel. False once the
   *  shape rests, and for a shape that only resizes around the same content (the bar as the user types). */
  changed: boolean;
}

/** Tells the host what was drawn, once for each change. It compares with what was last told, never through an effect's dependencies: the shape is in
 *  refs, and a render that sets a state to what it already is reads the new shape, is dropped by React, and leaves its dependencies behind as if
 *  the effect had run. The host then never heard of the new size, and the window stayed small around a pill that had grown. */
function useTold<T>(tell: ((value: T) => void) | undefined, value: T): void {
  const told = useRef<{ tell: typeof tell; key: string } | null>(null);
  useEffect(() => {
    const key = JSON.stringify(value);
    if (told.current?.tell === tell && told.current?.key === key) return;
    told.current = { tell, key };
    tell?.(value);
  });
}

export function DispatchPill(props: DispatchPillProps): ReactElement {
  usePillStyles();
  const {
    target,
    targets = [],
    running = false,
    stopping = false,
    verb,
    thrown = NO_THROWS,
    repeating = NO_THROWS,
    agents = NO_AGENTS,
    cards = NO_CARDS,
    exchanges = NO_EXCHANGES,
    pinned = null,
    visibleHeight = 900,
    reducedMotion = false,
    timers = BROWSER_FRAMES,
  } = props;

  const [, bump] = useReducer((n: number) => n + 1, 0);
  const [presentation, setPresentation] = useState<Presentation>(props.initialPresentation ?? "compact");
  const [sendFailure, setSendFailure] = useState<string>();
  const edits = useRef(0);
  const [ownDraft, setOwnDraft] = useState("");
  const draft = props.draft ?? ownDraft;
  const [menu, setMenu] = useState<BarMenu>(props.initialMenu ?? null);
  /** The open menu's height as drawn (`getBoundingClientRect`), once the page has measured it. */
  const menuBox = useRef<HTMLDivElement | null>(null);
  const [menuMeasured, setMenuMeasured] = useState({ width: 0, height: 0 });
  const [composerHeight, setComposerHeight] = useState(LINE_HEIGHT + 6);
  const [questionDrafts, setQuestionDrafts] = useState<Record<string, QuestionDraft>>({});
  const [inFlight, setInFlight] = useState<ReadonlySet<string>>(new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [hovered, setHovered] = useState(false);
  /** The caret is in it. (A window that lost the keyboard keeps its active element, so the window's own focus counts.) */
  const [held, setHeld] = useState(false);
  // The pill's shape never changes between a press and its release: a press on the Send circle also moves the focus (into or out of the
  // field), and the focus handlers widen or fold the pill, which moves the circle from under the pointer before the click it was
  // aimed at (the click lands on nothing and the words stay). A change the focus asks for while a pointer is down waits for the release
  // and the click that comes with it, then goes ahead.
  const stageRef = useRef<HTMLDivElement | null>(null);
  const pointerHeld = useRef(false);
  /** A widening or folding the focus asked for while the pointer was down: it is decided again, on what is true then, when the pointer is up. */
  const reconcileLater = useRef(false);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const live = useRef({ draft: "", menu: null as BarMenu, working: false });
  const whenReleased = (change: () => void) => {
    if (pointerHeld.current) reconcileLater.current = true;
    else change();
  };
  /** What the field's focus says the shape should be, read now: focused and compact widens; blurred with no draft and no menu folds. */
  const reconcile = () => {
    const field = inputRef.current;
    const focused = field !== null && field.ownerDocument.activeElement === field;
    const { draft: d, menu: m, working } = live.current;
    if (focused && !working) setPresentation((p) => (p === "compact" ? "expanded" : p));
    else if (!focused && d.length === 0 && m === null) setPresentation((p) => (p === "expanded" ? "compact" : p));
  };
  useEffect(() => {
    const doc = stageRef.current?.ownerDocument;
    const win = doc?.defaultView;
    if (!doc || !win) return;
    // The pointer is up (or can no longer be said to be down): after the click that follows a release, a timer decides what focus asked.
    const up = () => {
      if (holdTimer.current !== undefined) { clearTimeout(holdTimer.current); holdTimer.current = undefined; }
      if (!pointerHeld.current && !reconcileLater.current) return;
      pointerHeld.current = false;
      setTimeout(() => {
        if (pointerHeld.current || !reconcileLater.current) return;
        reconcileLater.current = false;
        reconcile();
      }, 0);
    };
    const down = () => {
      pointerHeld.current = true;
      // A release a context menu or the system swallowed never comes: the hold is bounded. The bound ends only the "held" state, and
      // leaves what is owed undecided: a person still holding the button gets no widening under the pointer; it is decided at the real
      // release or at the next event that says the pointer is up (a key, a move with no button, a cancel, a blur, the next press).
      if (holdTimer.current !== undefined) clearTimeout(holdTimer.current);
      holdTimer.current = setTimeout(() => { holdTimer.current = undefined; pointerHeld.current = false; }, PRESS_HOLD_MAX_MS);
    };
    const move = (e: Event) => { if ((e as PointerEvent).buttons === 0) up(); };
    doc.addEventListener("pointerdown", down, true);
    doc.addEventListener("pointerup", up, true);
    doc.addEventListener("pointercancel", up, true);
    doc.addEventListener("pointermove", move, true);
    doc.addEventListener("keydown", up, true);
    win.addEventListener("blur", up);
    return () => {
      if (holdTimer.current !== undefined) clearTimeout(holdTimer.current);
      doc.removeEventListener("pointerdown", down, true);
      doc.removeEventListener("pointerup", up, true);
      doc.removeEventListener("pointercancel", up, true);
      doc.removeEventListener("pointermove", move, true);
      doc.removeEventListener("keydown", up, true);
      win.removeEventListener("blur", up);
    };
  }, []);
  const cardHeights = useRef(new Map<string, number>());
  const [replyHeight, setReplyHeight] = useState<number | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);

  // What the main pill shows: the card on top, else a pinned turn, else the bar.
  const card = cards[0] ?? null;
  const preview = pinned !== null ? turnPreview(exchanges, pinned) : null;
  const wanted: ContentKey = card ? `card:${card.id}` : preview ? `preview:${pinned!}` : "bar";

  const targetFor = useCallback(
    (key: ContentKey): Size => {
      if (key.startsWith("card:")) {
        const id = key.slice(5);
        return cardSize(presentation, cardHeights.current.get(id) ?? 0, visibleHeight);
      }
      if (key.startsWith("preview:")) {
        const height = previewHeight(replyHeight ?? LINE_HEIGHT, LINE_HEIGHT, previewCeiling(visibleHeight));
        return mainSize("expanded", 0, height, visibleHeight);
      }
      return mainSize(presentation, composerHeight + (sendFailure ? LINE_HEIGHT : 0), undefined, visibleHeight);
    },
    [presentation, composerHeight, sendFailure, replyHeight, visibleHeight],
  );

  // The shape's spring and the swap, mutable between frames.
  const spring = useRef<SizeSpring | null>(null);
  spring.current ??= restingSpring(targetFor(wanted));
  const swap = useRef<Swap>({ shown: wanted, next: null, fadeStart: null, origin: spring.current.size, changed: false });
  // Cards seen, so one answered mid-fade keeps drawing while it fades out.
  const seenCards = useRef(new Map<string, PillCard>());
  for (const c of cards) seenCards.current.set(c.id, c);
  const lastFrame = useRef<number | null>(null);
  const frame = useRef<number | null>(null);

  // Agents: a colour each, kept for as long as it stays on the row; a rise for each new one (noted while
  // rendering, so its first frame is already the rise's).
  const slots = useRef<{ assigned: Record<string, number>; cursor: number }>({ assigned: {}, cursor: 0 });
  const roster = agents.map((a) => a.id);
  {
    const kept: Record<string, number> = {};
    for (const id of roster) if (slots.current.assigned[id] !== undefined) kept[id] = slots.current.assigned[id]!;
    slots.current = assignPaletteSlots(roster, kept, slots.current.cursor, CHILD_PALETTES.length);
  }
  const arrivals = useRef(new Map<string, number>());
  const known = useRef<Set<string> | null>(null);
  if (known.current === null) known.current = new Set(roster);
  for (const id of roster) {
    if (!known.current.has(id)) {
      known.current.add(id);
      if (!reducedMotion) arrivals.current.set(id, timers.now());
    }
  }
  for (const id of [...known.current]) {
    if (!roster.includes(id)) {
      known.current.delete(id);
      arrivals.current.delete(id);
    }
  }

  const moving = (): boolean => {
    const s = spring.current!;
    return swap.current.fadeStart !== null || !settled(s) || s.size.width !== s.target.width || s.size.height !== s.target.height || arrivals.current.size > 0;
  };

  const step = useCallback(() => {
    frame.current = null;
    const now = timers.now();
    const dt = lastFrame.current === null ? 1 / 60 : (now - lastFrame.current) / 1000;
    lastFrame.current = now;
    const sw = swap.current;
    if (sw.fadeStart !== null && now - sw.fadeStart >= FADE_OUT * 1000) {
      sw.shown = sw.next ?? sw.shown;
      sw.next = null;
      sw.fadeStart = null;
      sw.origin = spring.current!.size;
      sw.changed = true;
      spring.current = retarget(spring.current!, targetFor(sw.shown));
    }
    if (sw.fadeStart === null) spring.current = stepSpring(spring.current!, dt);
    const s = spring.current!;
    if (settled(s) && s.size.width === s.target.width && s.size.height === s.target.height) sw.changed = false;
    for (const [id, start] of arrivals.current) if (now - start >= ENTRANCE * 1000) arrivals.current.delete(id);
    bump();
  }, [timers, targetFor]);

  const schedule = useCallback(() => {
    if (frame.current !== null) return;
    if (lastFrame.current === null) lastFrame.current = timers.now();
    frame.current = timers.requestFrame(step);
  }, [timers, step]);

  // A new content: fade the old out first (unless motion is reduced), then move; a content that comes back
  // before its fade ends cancels it.
  useLayoutEffect(() => {
    const sw = swap.current;
    const before = spring.current;
    if (reducedMotion) {
      if (wanted !== sw.shown || sw.fadeStart !== null) {
        sw.shown = wanted;
        sw.next = null;
        sw.fadeStart = null;
        spring.current = restingSpring(targetFor(wanted));
        sw.origin = spring.current.size;
        sw.changed = false;
      }
    } else if (sw.fadeStart !== null) {
      if (wanted === sw.shown) {
        sw.next = null;
        sw.fadeStart = null;
      } else sw.next = wanted;
    } else if (wanted !== sw.shown) {
      sw.next = wanted;
      sw.fadeStart = timers.now();
    }
    if (sw.fadeStart === null) {
      const next = targetFor(sw.shown);
      const current = spring.current!;
      if (next.width !== current.target.width || next.height !== current.target.height) {
        spring.current = reducedMotion ? restingSpring(next) : retarget(current, next);
      }
    }
    for (const id of [...seenCards.current.keys()]) {
      if (`card:${id}` !== sw.shown && `card:${id}` !== sw.next && !cards.some((c) => c.id === id)) seenCards.current.delete(id);
    }
    if (!reducedMotion && moving()) schedule();
    else lastFrame.current = null;
    // Without motion a change lands at once: draw it now, there is no frame coming.
    if (reducedMotion && spring.current !== before) bump();
  });

  useEffect(
    () => () => {
      if (frame.current !== null) timers.cancelFrame(frame.current);
    },
    [timers],
  );

  // Measure what decides the shape: the card's height, the pinned reply's (the bar reports its own lines).
  useLayoutEffect(() => {
    const el = contentRef.current?.firstElementChild as HTMLElement | null | undefined;
    if (!el) return;
    const shown = swap.current.shown;
    if (shown.startsWith("card:")) {
      const h = Math.ceil(el.getBoundingClientRect().height);
      const id = shown.slice(5);
      if (h > 0 && cardHeights.current.get(id) !== h) {
        cardHeights.current.set(id, h);
        bump();
      }
    } else if (shown.startsWith("preview:")) {
      const reply = el.querySelector(".clp-preview-reply") as HTMLElement | null;
      const h = reply ? Math.ceil(reply.scrollHeight) : 0;
      if (h > 0 && h !== replyHeight) setReplyHeight(h);
    }
  });

  // The window's size, for the host.
  const s = spring.current;
  // What floats above the pill: the agents' row, and an open menu, as drawn once measured (its rows, hairlines and
  // padding until then), never taller than `menuMaxHeight`, past which its rows scroll.
  const dividers = targets.some((x, i) => i > 0 && x.detail !== undefined && targets[i - 1]!.detail === undefined) ? 1 : 0;
  const estimate = menu === "targets" && targets.length > 1 ? estimatedMenuHeight(targets.length, dividers) : menu === "more" ? estimatedMenuHeight(2, 0) : 0;
  const menuHeight = estimate > 0 ? (menuMeasured.height > 0 ? Math.min(menuMeasured.height, PILL.menuMaxHeight) : estimate) : 0;
  useLayoutEffect(() => {
    const rect = menuBox.current?.querySelector(".clp-menu")?.getBoundingClientRect();
    const next = { width: rect?.width ?? 0, height: rect?.height ?? 0 };
    setMenuMeasured((m) => (Math.abs(m.width - next.width) < 0.5 && Math.abs(m.height - next.height) < 0.5 ? m : next));
  });
  const floating = (agents.length > 0 ? PILL.pillHeight : 0) + (menuHeight > 0 ? menuHeight + (agents.length > 0 ? PILL.stackGap : 0) : 0);
  const accessory = floating > 0 ? { width: s.target.width, height: floating } : null;
  const canvas = canvasSize(s.target, accessory);
  useTold(props.onCanvas, canvas);
  const openMenu = menuHeight > 0 && swap.current.shown === "bar" ? menu : null;
  useTold(props.onPieces, {
    main: { width: s.target.width, height: s.target.height },
    menu: openMenu ? { width: menuMeasured.width, height: menuHeight, side: openMenu === "more" ? "trailing" : "leading" } : null,
    agents: agents.length > 0,
  });

  // Called up and left again: it goes by itself. (The pointer that was on it when it went is no sign of the next time.)
  const onLeave = props.onLeave;
  useEffect(() => { if (onLeave === undefined) setHovered(false); }, [onLeave]);
  useEffect(() => {
    const win = stageRef.current?.ownerDocument.defaultView;
    if (!win) return;
    const gone = () => setHeld(false);
    const back = () => setHeld(stageRef.current?.contains(stageRef.current.ownerDocument.activeElement) === true);
    win.addEventListener("blur", gone);
    win.addEventListener("focus", back);
    return () => { win.removeEventListener("blur", gone); win.removeEventListener("focus", back); };
  }, []);
  useLeaves(onLeave, !hovered && !held && draft.length === 0 && menu === null && card === null);

  const setDraft = (text: string) => {
    edits.current++;
    if (props.draft === undefined) setOwnDraft(text);
    props.onDraft?.(text);
    // The first keystroke opens the typing pill, and leaves a pinned turn.
    if (text.length > 0 && presentation === "compact") setPresentation("expanded");
    if (pinned !== null) props.onPinned?.(null);
  };

  const send = () => {
    reconcileLater.current = false;
    const text = draft.trim();
    if (text.length === 0) return;
    setSendFailure(undefined);
    // Clear the field at once, but only fold the window once the engine accepts
    // the send. A refusal should never move Send outside the native window.
    setDraft("");
    const mine = edits.current;
    const accepted = () => {
      if (mine !== edits.current) return;
      setPresentation("compact");
      setMenu(null);
      inputRef.current?.blur();
    };
    const refused = (e: unknown) => {
      if (mine !== edits.current) return;
      const why = errorWords(e);
      setSendFailure(/^\p{Lu}.*\.$/u.test(why) ? why : t("moss.pill.sendFailed"));
      if (props.draft === undefined) setOwnDraft(now => now || text);
      setPresentation("expanded");
    };
    if (!props.onSend) return refused(undefined);
    try {
      const result = props.onSend(text);
      if (result) void result.then(accepted, refused);
      else accepted();
    } catch (e) { refused(e); }
  };

  const collapse = () => {
    reconcileLater.current = false;
    if (menu) {
      setMenu(null);
      return;
    }
    setPresentation("compact");
    inputRef.current?.blur();
    onLeave?.();
  };

  const questionDraft = (c: QuestionCard) => questionDrafts[c.id] ?? emptyDraft();
  const setQuestionDraft = (c: QuestionCard, next: QuestionDraft) => setQuestionDrafts((d) => ({ ...d, [c.id]: next }));

  const advance = async (c: QuestionCard) => {
    const d = questionDraft(c);
    const result = questionAdvance(c.questions, d, inFlight.has(c.id));
    if (!result.enabled) return;
    if (result.action === "next") {
      setQuestionDraft(c, { ...d, visible: d.visible + 1 });
      return;
    }
    setInFlight((f) => new Set(f).add(c.id));
    setErrors((e) => {
      const { [c.id]: _, ...rest } = e;
      return rest;
    });
    let ok = false;
    try {
      ok = (await props.onAnswerQuestion?.(c, questionAnswers(c.questions, d))) ?? false;
    } catch {
      ok = false;
    }
    setInFlight((f) => {
      const next = new Set(f);
      next.delete(c.id);
      return next;
    });
    if (!ok) setErrors((e) => ({ ...e, [c.id]: t("moss.pill.notSent") }));
  };

  // What the bar shows, and what the shape holds now.
  const drawn = swap.current.shown;
  const look = barLook(presentation === "expanded", running, draft, card !== null, t("moss.pill.placeholder", { name: targetLabel(target) }), verb ?? t("moss.pill.working", { name: targetLabel(target) }));
  live.current = { draft, menu, working: look.working };
  const now = timers.now();
  const fade = swap.current.fadeStart === null ? 1 : Math.max(0, 1 - (now - swap.current.fadeStart) / (FADE_OUT * 1000));
  // Only a swap's new content is revealed as the shape arrives; the same content resizing stays as it is.
  const reveal = swap.current.fadeStart === null && swap.current.changed ? contentReveal(swap.current.origin, s.size, s.target) : 1;
  const visibility = reducedMotion ? 1 : fade * reveal;
  const entering: Record<string, number> = {};
  for (const [id, start] of arrivals.current) entering[id] = Math.min(1, (now - start) / (ENTRANCE * 1000));
  const shownCard = drawn.startsWith("card:") ? (seenCards.current.get(drawn.slice(5)) ?? null) : null;
  const shownPreview = drawn.startsWith("preview:") ? turnPreview(exchanges, Number(drawn.slice(8))) : null;

  return (
    <div ref={stageRef} className="clp-stage" data-hovered={hovered && !reducedMotion ? "true" : undefined} data-presentation={presentation} data-running={running || undefined} onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)} onFocus={() => setHeld(true)} onBlur={() => setHeld(false)} onKeyDown={(e) => { if (e.key === "Escape" && !e.defaultPrevented && !e.nativeEvent.isComposing && e.keyCode !== 229) collapse(); }}>
      <div className="clp-stack">
        <Children
          items={agents}
          width={s.size.width}
          slots={slots.current.assigned}
          entering={entering}
          animates={!reducedMotion}
          timers={timers}
          onOpen={props.onOpenAgent}
          onStop={props.onStopAgent}
        />
        <div ref={menuBox} className="clp-menu-box">
        <BarMenus
          menu={drawn === "bar" ? menu : null}
          target={target}
          targets={targets}
          width={s.size.width}
          onMenu={setMenu}
          onTarget={props.onTarget}
          onOpenInApp={props.onOpenInApp}
          onClearDraft={() => setDraft("")}
        />
        </div>
        <Shell
          size={s.size}
          target={s.target}
          visibility={visibility}
          label={t("moss.pill.name")}
          // The plume stays mounted while the turn runs, and runs frames only while it shows.
          underlay={running ? <Plume width={PILL.compactWidth} height={PILL.pillHeight} thrown={thrown} repeating={repeating} animates={!reducedMotion && look.working && drawn === "bar"} timers={timers} /> : undefined}
          underlayShown={look.working && drawn === "bar"}
          // The bar widening as the user types stays sharp: the letter just typed never blurs away.
          steady={swap.current.fadeStart === null && swap.current.next === null && !swap.current.changed}
        >
          <Bar
            presentation={presentation}
            target={target}
            targets={targets}
            draft={draft}
            {...(sendFailure ? { sendFailure } : {})}
            working={look.working}
            circle={look.circle}
            placeholder={look.placeholder}
            stopping={stopping}
            covered={drawn !== "bar"}
            accessories={presentation === "expanded" && drawn === "bar"}
            menu={menu}
            inputRef={inputRef}
            onDraft={setDraft}
            onContentHeight={setComposerHeight}
            onSend={send}
            onStop={props.onStop}
            onFocus={() => {
              if (presentation === "compact" && !look.working) whenReleased(() => setPresentation((p) => (p === "compact" ? "expanded" : p)));
            }}
            onBlur={() => {
              if (draft.length === 0 && menu === null) whenReleased(() => setPresentation((p) => (p === "expanded" ? "compact" : p)));
            }}
            onEscape={collapse}
            onOpen={() => {
              setPresentation("expanded");
              inputRef.current?.focus();
            }}
            onMenu={setMenu}
            onFullScreen={props.onFullScreen}
          />
          {/* A card or a pinned turn, laid out at the TARGET width and centred, so it never re-wraps while the shape springs. */}
          <div ref={contentRef} style={{ position: "absolute", left: "50%", top: 0, width: drawn === "bar" ? 0 : s.target.width, marginLeft: drawn === "bar" ? 0 : -s.target.width / 2 }}>
            {shownCard ? (
              <CardBody
                card={shownCard}
                waiting={Math.max(0, cards.length - 1)}
                draft={shownCard.kind === "question" ? questionDraft(shownCard) : emptyDraft()}
                inFlight={inFlight.has(shownCard.id)}
                error={errors[shownCard.id] ?? null}
                onChoose={(q, o) => shownCard.kind === "question" && setQuestionDraft(shownCard, chooseOption(questionDraft(shownCard), shownCard.questions[q]!, q, o))}
                onType={(q, text) => shownCard.kind === "question" && setQuestionDraft(shownCard, typeOther(questionDraft(shownCard), shownCard.questions[q]!, q, text))}
                onBack={() => shownCard.kind === "question" && setQuestionDraft(shownCard, { ...questionDraft(shownCard), visible: Math.max(0, questionDraft(shownCard).visible - 1) })}
                onAdvance={() => shownCard.kind === "question" && void advance(shownCard)}
              />
            ) : shownPreview ? (
              <div style={{ position: "relative", height: s.target.height }}>
                <Preview preview={shownPreview} onLeave={() => props.onPinned?.(null)} />
              </div>
            ) : null}
          </div>
        </Shell>
      </div>
    </div>
  );
}

