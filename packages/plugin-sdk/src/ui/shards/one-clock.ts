// The marks of sessions at rest breathe on one clock. A mark's breath is slower than anything else in the window: in MOSS's own design a piece goes 0.4 of
// a screen's pixel in 2.7 seconds. Left to the browser it is drawn anew at the screen's pace all the same, sixty times a second or more, and with it the bar it
// stands on, whose blur is made again each time. So its animations are held here, and put on by one timer for all marks of the page, as often as it takes for
// no step to be seen (`paceOf`): the same places at the same times, with fewer pictures between them. A mark that works, thinks or is done keeps its own pace.
import type { Mood } from "./shard-bots";

/** The longest step between two pictures, in pixels of the screen: a point at an edge changes by some 6 of its 255 levels at the most. */
const STEP = 0.025;
/** The fewest pictures a second. */
export const PACE_MIN = 12;
/** A quick design (it rocks, or breathes in two seconds) has this many, as long as no step is longer than a tenth of a pixel; past that, the screen's own pace. */
const PACE_MAX = 30, QUICK_STEP = 0.1;
/** The steepest of "ease-in-out", in ways an even pace would go. */
const STEEPEST = 1.72;
/** Of the drawing's 880 across: how far from the middle of a piece its edge lies at the most, and from the point a whole mark turns about, its far edge. */
const PIECE = 220, WHOLE = { rock: 770, sway: 440 } as const;

interface Breathing { pieces: readonly { out: readonly number[] }[]; reach: number; turnDegrees: number; breathSeconds: number; whole: string | null }

/** How many pictures a second a mark at rest needs at this size, on a screen of two pixels a point or finer; undefined: the screen's own pace. */
export function paceOf(bot: Breathing, mood: Mood, size: number, ratio = 2): number | undefined {
  if (mood !== "idle" && mood !== "asleep") return undefined;
  const turned = (degrees: number, radius: number) => (degrees * Math.PI / 180) * radius;
  // (As `botLiveSVG` moves them: from here to there in half a turn.)
  const ways = mood === "asleep" ? [{ far: 4, seconds: 3.75 }] : [
    { far: Math.max(...bot.pieces.map((p) => Math.hypot(...p.out))) * bot.reach + turned(bot.turnDegrees, PIECE), seconds: bot.breathSeconds / 2 },
    ...(bot.whole === "rock" ? [{ far: turned(8, WHOLE.rock), seconds: 1.3 }] : bot.whole === "sway" ? [{ far: turned(14, WHOLE.sway), seconds: 3.2 }] : []),
  ];
  const fastest = ways.reduce((sum, w) => sum + (w.far * STEEPEST) / w.seconds, 0) * (size / 880) * Math.max(2, ratio);
  return fastest / PACE_MAX > QUICK_STEP ? undefined : Math.min(PACE_MAX, Math.max(PACE_MIN, Math.ceil(fastest / STEP)));
}

interface Held { pace: number | undefined; since: number; animations: { animation: Animation; at: number }[] }
const held = new Set<Held>();
let timer: ReturnType<typeof setInterval> | undefined, every = 0;

/** The window rests (the app says it, `WindowPauseTracker`): it isn't in front, and nobody has touched the computer for some minutes. */
const rests = () => typeof document !== "undefined" && document.documentElement?.hasAttribute("data-moss-resting") === true;
let resting = false, listens = false;

function tick(): void {
  const now = performance.now();
  for (const h of held) if (h.pace !== undefined) for (const a of h.animations) a.animation.currentTime = a.at + now - h.since;
}

function set(): void {
  const pace = resting ? 0 : Math.max(0, ...[...held].map((h) => h.pace ?? 0));
  if (pace === every) return;
  every = pace;
  clearInterval(timer);
  timer = pace === 0 ? undefined : setInterval(tick, 1000 / pace);
}

/** Every mark stops where it stands, or goes on from there. */
function settle(): void {
  if (rests() === resting) return;
  resting = !resting;
  for (const h of held) {
    if (h.pace === undefined) for (const { animation } of h.animations) { if (resting) animation.pause(); else animation.play(); }
    else if (!resting) { h.since = performance.now(); for (const a of h.animations) a.at = Number(a.animation.currentTime ?? 0); }
  }
  set();
}

/** Keeps the movements of what `host` holds: on the clock at `pace` pictures a second, from where they are, or with none at the screen's own pace; and all of
 *  them held where they stand while the window rests. The returned function lets them go. */
export function keepMoving(host: Element, pace: number | undefined): () => void {
  if (!listens && typeof document !== "undefined") {
    listens = true;
    resting = rests();
    document.addEventListener("moss:visibilitychange", settle);
  }
  const animations = (host.getAnimations?.({ subtree: true }) ?? []).map((animation) => {
    const at = Number(animation.currentTime ?? 0);
    if (pace !== undefined || resting) animation.pause();
    return { animation, at };
  });
  if (animations.length === 0) return () => undefined;
  const mine: Held = { pace, since: performance.now(), animations };
  held.add(mine);
  set();
  return () => { held.delete(mine); set(); };
}
