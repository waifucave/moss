// One account design, with movement and attention local to the session.
import { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { ActivityState } from "@waifucave/moss-protocol";
import { endOfSession } from "../../session-words";
import type { SessionView } from "../../views";
import { onOneClock, paceOf } from "./one-clock";
import { botLiveSVG, botSVG, makeBot, SHAPES, type MakeOptions, type Mood } from "./shard-bots";

export * from "./shard-bots";

export type ShardMood = Mood;

/** Attention states that keep a lower-right badge on the shard so they stay as visible as the dot at 16 px. */
export type ShardAttention = "needs-you" | "stalled" | "failed" | "crashed" | "sign-in";

/** Whether shards hold still (for deterministic renders/tests; system reduced-motion applies otherwise). */
export const shardMotion = { calm: undefined as boolean | undefined };

export type ShardDesign = MakeOptions & { seed: string };
export const DEFAULT_SHARD: ShardDesign = { seed: "session-5" };
export const SHARD_KEY = "appearance.shard";
export const SHARD_ID = `plugin:moss/shell.${SHARD_KEY}`;

// The list carries text. A seed alone is convenient at the terminal. Only pass known
// options to the generator, especially the seam interpolated into SVG styles.
export function readShard(value: unknown): ShardDesign {
  if (typeof value !== "string" || !value.trim() || value.length > 8192) return DEFAULT_SHARD;
  if (!value.trimStart().startsWith("{")) return { seed: value };
  try {
    const { seed, shape, pieces, seam } = JSON.parse(value);
    if (typeof seed !== "string" || !seed.trim()) return DEFAULT_SHARD;
    return {
      seed,
      ...(SHAPES.includes(shape) ? { shape } : {}),
      ...([3, 4, 5].includes(pieces) ? { pieces } : {}),
      ...(typeof seam === "string" && /^#[0-9a-f]{6}$/i.test(seam) ? { seam } : {}),
    };
  } catch {
    return DEFAULT_SHARD;
  }
}

const bots = new WeakMap<ShardDesign, ReturnType<typeof makeBot>>();
export function shardBot(design: ShardDesign) {
  let bot = bots.get(design);
  if (!bot) {
    bot = makeBot(design.seed, design);
    bots.set(design, bot);
  }
  return bot;
}

const Design = createContext(DEFAULT_SHARD);
const Paused = createContext(false);
export function ShardProvider({ value, paused = false, children }: { value: ShardDesign; paused?: boolean; children: ReactNode }) {
  return <Design.Provider value={value}><Paused.Provider value={paused}>{children}</Paused.Provider></Design.Provider>;
}
export function useShard() {
  return useContext(Design);
}

export interface SessionShardStateInput {
  status?: SessionView["status"] | "running" | "needs-you" | "completed" | "stalled" | "sign-in" | "crashed";
  failure?: SessionView["failure"];
  needsYou?: { cards: number; questions: number };
  /** Live state from the engine's activity feed (`activity.read.sessions`). */
  activity?: ActivityState;
  /** True when the session's computer / environment is offline or unreachable. */
  environmentOff?: boolean;
  /** True when a pending approval card is known for this session. */
  hasCard?: boolean;
}

/** Maps real session state, activity feed state, and environment availability to a shard's mood and optional attention badge. */
export function sessionShardState(input: SessionShardStateInput): { mood: ShardMood; attention?: ShardAttention } {
  const needs = (input.needsYou?.cards ?? 0) + (input.needsYou?.questions ?? 0) > 0;
  let attention: ShardAttention | undefined;
  if (needs || input.status === "needs-you") {
    attention = "needs-you";
  } else if (input.status === "stalled" || input.status === "sign-in" || input.status === "crashed") {
    attention = input.status;
  } else if (input.status === "failed") {
    const named = endOfSession({ status: "failed", failure: input.failure });
    attention = named === "stalled" || named === "sign-in" || named === "crashed" ? named : "failed";
  } else if (input.status !== undefined && input.status !== "running" && input.status !== "completed") {
    const end = endOfSession({ status: input.status, failure: input.failure });
    if (end === "stalled" || end === "sign-in" || end === "crashed") attention = end;
    else if (end === "failed" || end === "declined" || end === "ended") attention = "failed";
  }
  if (attention === undefined && input.hasCard === true) attention = "needs-you";

  let mood: ShardMood;
  if (input.status === "stopped" || input.status === "failed" || input.environmentOff === true || input.activity === "asleep") {
    mood = "asleep";
  } else if (input.activity === "working") {
    mood = "working";
  } else if (input.activity === "asking" || attention === "needs-you") {
    mood = "idle";
  } else if (
    input.activity === "thinking" ||
    input.status === "running" ||
    input.status === "prompting" ||
    input.status === "cancelling" ||
    input.status === "starting"
  ) {
    mood = "thinking";
  } else if (input.activity === "done") {
    mood = "done";
  } else {
    mood = "idle";
  }

  return attention !== undefined ? { mood, attention } : { mood };
}

// One shared IntersectionObserver for every SessionShard on the page so off-screen rows run no CSS animations.
let sharedObserver: IntersectionObserver | null = null;
const visibilityCallbacks = new WeakMap<Element, (seen: boolean) => void>();

function observeElement(el: Element, cb: (seen: boolean) => void): () => void {
  if (typeof IntersectionObserver !== "function") return () => {};
  if (sharedObserver === null) {
    sharedObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) visibilityCallbacks.get(entry.target)?.(entry.isIntersecting);
      },
      { rootMargin: "0px" },
    );
  }
  visibilityCallbacks.set(el, cb);
  sharedObserver.observe(el);
  return () => {
    visibilityCallbacks.delete(el);
    sharedObserver?.unobserve(el);
  };
}

function reducedMotionMatches(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function documentVisible(): boolean {
  if (typeof document === "undefined") return true;
  if (document.visibilityState === "hidden") return false;
  if (document.documentElement?.hasAttribute("data-moss-paused") === true) return false;
  return true;
}

// One shared document visibility and reduced-motion subscription for all shards on the page.
const visibilityListeners = new Set<(visible: boolean) => void>();
let visibilityHooked = false;
function subscribeVisibility(cb: (visible: boolean) => void): () => void {
  if (typeof document === "undefined") return () => {};
  visibilityListeners.add(cb);
  if (!visibilityHooked) {
    visibilityHooked = true;
    const notify = () => {
      const visible = documentVisible();
      for (const listener of visibilityListeners) listener(visible);
    };
    document.addEventListener("visibilitychange", notify);
    document.addEventListener("moss:visibilitychange", notify);
  }
  return () => {
    visibilityListeners.delete(cb);
  };
}

const reducedListeners = new Set<(reduced: boolean) => void>();
let reducedQuery: MediaQueryList | null = null;
function subscribeReducedMotion(cb: (reduced: boolean) => void): () => void {
  if (typeof matchMedia !== "function") return () => {};
  reducedListeners.add(cb);
  if (reducedQuery === null) {
    reducedQuery = matchMedia("(prefers-reduced-motion: reduce)");
    reducedQuery.addEventListener?.("change", () => {
      const reduced = reducedMotionMatches();
      for (const listener of reducedListeners) listener(reduced);
    });
  }
  return () => {
    reducedListeners.delete(cb);
  };
}

export function badgeStyle(attention: ShardAttention, ring?: string): CSSProperties {
  const ringColor = ring ?? "var(--moss-shard-ring, var(--moss-color-surface))";
  const base: CSSProperties = {
    position: "absolute",
    right: -2,
    bottom: -2,
    boxSizing: "border-box",
    width: 6,
    height: 6,
    borderRadius: "999px",
    pointerEvents: "none",
    boxShadow: `0 0 0 1.5px ${ringColor}`,
  };
  if (attention === "needs-you") return { ...base, background: "var(--moss-color-attention)" };
  if (attention === "stalled") {
    return { ...base, borderWidth: 1.5, borderStyle: "solid", borderColor: "var(--moss-color-danger)", background: ringColor };
  }
  return { ...base, background: "var(--moss-color-danger)" };
}

export interface SessionShardProps {
  /** Session mood from real state; defaults to `idle`. */
  mood?: ShardMood;
  /** Attention state drawn at the lower right with a ring of the row's background. */
  attention?: ShardAttention;
  /** Width and height in CSS pixels (default 16). */
  size?: number;
  /** Accessible name; when absent, the shard is decorative (`aria-hidden="true"`). */
  label?: string;
  /** Tooltip title. */
  title?: string;
  /** Background colour for the badge's cutout ring (defaults to `--moss-shard-ring` / `--moss-color-surface`). */
  ring?: string;
  /** Override reduced-motion stillness. */
  calm?: boolean;
  className?: string;
}

/** The person's shard with the current session's mood. Off-screen rows, hidden
 *  documents, and reduced motion render the still cut with zero running CSS animations. */
export function SessionShard({ mood = "idle", attention, size = 16, label, title, ring, calm, className }: SessionShardProps) {
  // A draft with the same seed but different facets must not overwrite live session keyframes.
  const animationId = useId();
  const hostRef = useRef<HTMLSpanElement>(null);
  // Start still when IntersectionObserver is present so off-screen shards never inject `<style>` keyframes on mount;
  // visible shards transition to animated on the observer's initial delivery.
  const paused = useContext(Paused);
  const observe = calm !== true && !paused;
  const [seen, setSeen] = useState(() => typeof IntersectionObserver !== "function");
  const [docVisible, setDocVisible] = useState(documentVisible);
  const [reduced, setReduced] = useState(reducedMotionMatches);

  useEffect(() => {
    const el = hostRef.current;
    if (el === null || !observe) return;
    return observeElement(el, setSeen);
  }, [observe]);

  useEffect(() => {
    if (!observe) return;
    setDocVisible(documentVisible());
    return subscribeVisibility(setDocVisible);
  }, [observe]);

  useEffect(() => {
    if (!observe) return;
    setReduced(reducedMotionMatches());
    return subscribeReducedMotion(setReduced);
  }, [observe]);

  const isCalm = calm ?? shardMotion.calm ?? reduced;
  const still = paused || isCalm || !seen || !docVisible;
  const design = useShard();
  const bot = useMemo(() => shardBot(design), [design]);
  const svgTitle = title ?? label;
  const svg = useMemo(
    () =>
      still
        ? botSVG(bot, { size, piece: "currentColor", ...(svgTitle !== undefined ? { title: svgTitle } : {}) })
        : botLiveSVG(bot, { id: `shard${animationId}`, size, mood, piece: "currentColor", ...(svgTitle !== undefined ? { title: svgTitle } : {}) }),
    [animationId, bot, size, mood, still, svgTitle],
  );

  // At rest it breathes with all the others of the page, in as few pictures as it takes.
  const pace = still ? undefined : paceOf(bot, mood, size, globalThis.devicePixelRatio);
  useLayoutEffect(() => (pace === undefined || hostRef.current === null ? undefined : onOneClock(hostRef.current, pace)), [svg, pace]);

  // A mark's gap is cut out of the shard (4.5 px round the mark's middle), so on a ground one sees through nothing is painted round it.
  const cut = attention === undefined ? undefined : "radial-gradient(circle at calc(100% - 5px) calc(100% - 5px), transparent 4px, #000 5px)";
  const svgWrapStyle: CSSProperties = {
    display: "inline-flex",
    boxSizing: "content-box",
    flex: "none",
    width: size,
    height: size,
    lineHeight: 0,
    // A moving shard leans past its box: the cut's own box has room for it.
    ...(cut !== undefined ? { padding: 4, margin: -4, maskImage: cut, WebkitMaskImage: cut } : {}),
    ...(still && mood === "asleep" ? { transform: "rotate(-13deg)", opacity: 0.65 } : {}),
  };

  return (
    <span
      ref={hostRef}
      className={className ? `moss-shard ${className}` : "moss-shard"}
      data-shard={design.seed}
      data-mood={mood}
      data-attention={attention}
      data-still={still ? "" : undefined}
      role={label !== undefined ? "img" : undefined}
      aria-label={label}
      aria-hidden={label === undefined ? "true" : undefined}
      title={title}
      style={{ position: "relative", display: "inline-flex", alignItems: "center", justifyContent: "center", width: size, height: size, flex: "none", lineHeight: 0 }}
    >
      <span className="moss-shard__svg" style={svgWrapStyle} aria-hidden="true" dangerouslySetInnerHTML={{ __html: svg }} />
      {attention !== undefined ? <span className="moss-shard__badge" data-shard-badge="" data-status={attention} aria-hidden="true" style={badgeStyle(attention, ring)} /> : null}
    </span>
  );
}
