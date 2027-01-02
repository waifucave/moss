// Shared demand-driven animation ticker for living bot faces (FaceCanvas).
//
// Keeps `living-bots.js` unmodified (preserving iOS/Android/golden byte parity) while replacing its unconditional
// 60 fps requestAnimationFrame loop with one shared scheduler per window:
//   1. Zero frames when the document is hidden/occluded (`document.visibilityState === "hidden"`) or paused by the
//      Electron main process (`data-moss-paused` via hide/minimize/lock-screen/suspend/user-inactive).
//   2. Zero frames for faces scrolled out of view (`IntersectionObserver`), stopping the loop completely when none
//      are visible.
//   3. Full `requestAnimationFrame` rate only for active moods (`working`, `thinking`, `listening`, `asking`, `stuck`,
//      `done`) and short transitions/interactions (`setMood`, `poke`, `lookAt`, initial settle).
//   4. Low shared timer rate with rests for settled `idle` (~2 fps, preserving visible blinks) and `asleep` (~1 fps),
//      and 0 idle redraws once settled under reduced motion (`calm`), while active faces in the same window still
//      animate smoothly without dragging idle siblings up to 60 fps.
import {
  lookAt,
  makeBot,
  poke,
  setMood,
  step,
  wake,
  type Bot,
  type BotOptions,
  type Handle,
  type Life,
  type Mood,
  type MountOptions,
} from "./living-bots";

import { renderFace } from "./materials";
import type { BotFace } from "@waifucave/moss-protocol";

type FaceOptions = MountOptions & Pick<BotFace, "material">;

const WINDOW_PAUSED_ATTR = "data-moss-paused";
const WINDOW_VISIBILITY_EVENT = "moss:visibilitychange";

/** Full-rate settling window after mount, `setBot`, or `setMood` (ms). */
export const TRANSITION_MS = 750;
/** Full-rate window after an explicit `poke()` (ms). */
export const POKE_ACTIVE_MS = 1_600;
/** Shared rest interval for settled `idle` faces (ms -> ~2 fps). */
export const IDLE_INTERVAL_MS = 500;
/** Shared rest interval for settled `asleep` faces (ms -> 1 fps). */
export const ASLEEP_INTERVAL_MS = 1_000;
/** Short hold when an idle sub-step catches a closed-eye blink peak before reopening (ms). */
export const BLINK_HOLD_MS = 200;
/** Physics sub-step ceiling matching `living-bots.js` `step()`. */
const STEP_MAX_SEC = 0.05;
/** Cap wall-clock catch-up after a long stall or resume so timers never spin. */
const MAX_ELAPSED_SEC = 1.5;

export interface TickerClock {
  now(): number;
  requestFrame(cb: (now: number) => void): number;
  cancelFrame(id: number): void;
  setTimer(cb: () => void, ms: number): ReturnType<typeof setTimeout>;
  clearTimer(id: ReturnType<typeof setTimeout>): void;
}

const defaultClock: TickerClock = {
  now: () => (typeof performance !== "undefined" ? performance.now() : Date.now()),
  requestFrame: (cb) => requestAnimationFrame(cb),
  cancelFrame: (id) => cancelAnimationFrame(id),
  setTimer: (cb, ms) => setTimeout(cb, ms),
  clearTimer: (id) => clearTimeout(id),
};

interface FaceEntry extends Handle {
  bot: Bot;
  life: Life;
  ctx: CanvasRenderingContext2D | null;
  seen: boolean;
  scale: number;
  /** The size its eyes are drawn for; its drawn square's by default. */
  eyesAt: number | undefined;
  dark: boolean;
  surface: string | undefined;
  eye: string | undefined;
  follow: boolean;
  calm: boolean | null | undefined;
  isCalm(): boolean;
  dirty: boolean;
  lastStepAt: number;
  nextDrawAt: number;
  transitionUntil: number;
  pokedUntil: number;
  lastW: number;
  lastH: number;
  draw(now: number, fullRate: boolean): boolean;
}

/** Whether the face stands in the window as it is laid out now. */
function standsInWindow(canvas: HTMLCanvasElement): boolean {
  if (typeof window === "undefined" || !surfaceVisible()) return false;
  const r = canvas.getBoundingClientRect?.();
  return r !== undefined && r.width > 0 && r.bottom > 0 && r.right > 0 && r.top < window.innerHeight && r.left < window.innerWidth;
}

function isActiveMood(mood: Mood): boolean {
  return mood !== "idle" && mood !== "asleep";
}

function surfaceVisible(): boolean {
  if (typeof document === "undefined") return true;
  if (document.visibilityState === "hidden") return false;
  if (document.documentElement?.hasAttribute(WINDOW_PAUSED_ATTR) === true) return false;
  return true;
}

/** Advance `life` by `elapsedSec` in stable `<= 0.05 s` sub-steps. When `stopAtBlink` is true (settled idle),
 *  pauses sub-stepping if a blink hits its closed peak so the closed-eye frame is actually painted. */
function stepElapsed(bot: Bot, life: Life, elapsedSec: number, calm: boolean, stopAtBlink: boolean): boolean {
  const total = Math.min(MAX_ELAPSED_SEC, Math.max(0, elapsedSec));
  if (total === 0) {
    step(bot, life, 0, calm);
    return false;
  }
  let rem = total;
  let caughtBlink = false;
  const wasClosed = life.blink >= 0.36 && life.blink <= 0.55;
  while (rem > 0) {
    const dt = Math.min(STEP_MAX_SEC, rem);
    step(bot, life, dt, calm);
    rem -= dt;
    if (stopAtBlink && !wasClosed && life.blink >= 0.36 && life.blink <= 0.55) {
      caughtBlink = true;
      break;
    }
  }
  return caughtBlink;
}

function needsFullRate(h: FaceEntry, now: number): boolean {
  return isActiveMood(h.life.mood) || movesNow(h, now);
}

/** Whether it is on its way to something: a new mood, a poke, a look at a place. */
function movesNow(h: FaceEntry, now: number): boolean {
  const S = h.life;
  if (now < h.transitionUntil) return true;
  if (now < h.pokedUntil) return true;
  if (S.look && S.t < S.lookUntil && S.mood !== "asleep") return true;
  return false;
}

function restIntervalOf(h: FaceEntry): number {
  if (h.isCalm()) return Number.POSITIVE_INFINITY;
  return h.life.mood === "asleep" ? ASLEEP_INTERVAL_MS : IDLE_INTERVAL_MS;
}

export interface FaceTicker {
  mount(canvas: HTMLCanvasElement, who: string | Bot, options?: FaceOptions): Handle;
  /** Inspect scheduler state (used by unit tests). */
  stats(): { mounted: number; visible: number; mode: "stopped" | "raf" | "timer" };
  /** Tear down observers and timers (used by unit tests). */
  dispose(): void;
}

/** The most pictures that wait to be drawn: after a longer standstill nothing hurries to make it up. */
const MOST_OWED = 3;
/** How much of a picture's time passes at the least before one that is owed follows the one before: a third. A slow display gives a frame every 33 ms for
 *  long stretches, which is just under half of a steady picture's 83: held to half, every second of those frames was let go by, so what one standstill had
 *  cost was seldom made up before the next, and of twelve pictures a second ten or eleven were drawn. */
const LEAST_BETWEEN = 1 / 3;

/** Small faces can share a capped cadence. Dirty faces always draw on the next frame. `steadyFps`: the cadence of a mood that just goes on (a bot
 *  thinking for minutes: slow movements); a change of mood, a poke and a look keep `activeFps`. Each picture of a face that lies over blurred glass has
 *  that glass drawn again, which costs far more than the face. */
export function createFaceTicker(clock: TickerClock = defaultClock, activeFps?: number, steadyFps?: number): FaceTicker {
  const activeInterval = activeFps !== undefined && activeFps > 0 ? 1000 / activeFps : 0;
  // Whole slots of the faster cadence, so both fall on the same display frames.
  const steadySlots = activeInterval > 0 && steadyFps !== undefined && steadyFps > 0 ? Math.max(1, Math.round(1000 / steadyFps / activeInterval)) : 1;
  let lastActiveSlot = -1;
  /** Pictures whose time has come and which are not drawn yet, and when the last one was drawn. */
  let owed = 0;
  let lastActiveAt = Number.NEGATIVE_INFINITY;
  const mounted = new Set<FaceEntry>();
  const handleOf = new WeakMap<Element, FaceEntry>();
  let rafId = 0;
  let timerId: ReturnType<typeof setTimeout> | 0 = 0;
  let watcher: IntersectionObserver | null = null;
  let resizer: ResizeObserver | null = null;
  let pointing = false;
  let visibilityHooked = false;
  let reducedQuery: MediaQueryList | null = null;
  let sharedIdleDue = 0;

  function stopLoop(): void {
    forgetPace();
    if (rafId !== 0) {
      clock.cancelFrame(rafId);
      rafId = 0;
    }
    if (timerId !== 0) {
      clock.clearTimer(timerId);
      timerId = 0;
    }
  }

  /** Nothing moves any more: what comes next starts a pace of its own and owes nothing. */
  function forgetPace(): void {
    owed = 0;
    lastActiveAt = Number.NEGATIVE_INFINITY;
  }

  function schedule(now: number): void {
    if (mounted.size === 0 || !surfaceVisible()) {
      stopLoop();
      return;
    }
    let anySeen = false;
    let wantRaf = false;
    let soonest = Number.POSITIVE_INFINITY;
    for (const h of mounted) {
      if (!h.seen) continue;
      anySeen = true;
      if (h.dirty || needsFullRate(h, now)) {
        wantRaf = true;
        break;
      }
      if (!Number.isFinite(restIntervalOf(h))) continue;
      const due = h.nextDrawAt;
      if (due < soonest) soonest = due;
    }
    if (!anySeen) {
      stopLoop();
      return;
    }
    if (wantRaf) {
      if (timerId !== 0) {
        clock.clearTimer(timerId);
        timerId = 0;
      }
      if (rafId === 0) rafId = clock.requestFrame(onFrame);
      return;
    }
    forgetPace();
    if (rafId !== 0) {
      clock.cancelFrame(rafId);
      rafId = 0;
    }
    if (!Number.isFinite(soonest)) {
      if (timerId !== 0) {
        clock.clearTimer(timerId);
        timerId = 0;
      }
      return;
    }
    const wait = Math.max(16, Math.ceil(soonest - now));
    if (timerId !== 0) {
      clock.clearTimer(timerId);
      timerId = 0;
    }
    timerId = clock.setTimer(onTimer, wait);
  }

  function runTick(now: number, fromRaf: boolean): void {
    if (mounted.size === 0 || !surfaceVisible()) {
      stopLoop();
      return;
    }
    // Active paints follow the display clock. Chaining short timers can halve
    // the rate on macOS. Skip early frames before measuring or drawing anything.
    if (fromRaf && activeInterval) {
      let changed = false;
      for (const h of mounted) if (h.seen && h.dirty) { changed = true; break; }
      const slots = steadySlots > 1 && ![...mounted].some((h) => h.seen && movesNow(h, now)) ? steadySlots : 1;
      // Use display time slots so other small indicators can paint in the same frame.
      const slot = Math.ceil(now / activeInterval / slots) * slots;
      // A display that is slow, or stands still for a moment, can pass over a whole slot. Its picture isn't lost: it is drawn in a later frame, a third of
      // a slot after the one before at the least. So the pace holds, and it is never above what was asked for.
      const since = now - lastActiveAt;
      if (slot !== lastActiveSlot) {
        owed = Math.min(MOST_OWED, owed + (Number.isFinite(since) ? Math.max(1, Math.round((slot - lastActiveSlot) / slots)) : 1));
        lastActiveSlot = slot;
      }
      if (!changed && (owed === 0 || since < slots * activeInterval * LEAST_BETWEEN)) {
        schedule(now);
        return;
      }
      owed = Math.max(0, owed - 1);
      lastActiveAt = now;
    }
    let anyBlinkHold = false;
    let sharedIdleTicked = false;
    // Align all settled idle faces to one shared window slot so N idle bots share 1 compositor frame.
    const idleSlotDue = now >= sharedIdleDue - 8;
    for (const h of mounted) {
      if (!h.seen) continue;
      const full = needsFullRate(h, now);
      const interval = restIntervalOf(h);
      const due =
        h.dirty ||
        full ||
        (Number.isFinite(interval) &&
          (h.life.mood === "idle" ? idleSlotDue && now >= h.nextDrawAt - 8 : now >= h.nextDrawAt - 8));
      if (!due) continue;
      const caughtBlink = h.draw(now, full);
      h.dirty = false;
      if (caughtBlink) {
        anyBlinkHold = true;
        sharedIdleTicked = true;
        h.nextDrawAt = now + BLINK_HOLD_MS;
      } else if (full) {
        h.nextDrawAt = now;
      } else if (Number.isFinite(interval)) {
        if (h.life.mood === "idle") {
          sharedIdleTicked = true;
          h.nextDrawAt = now + IDLE_INTERVAL_MS;
        } else {
          h.nextDrawAt = now + interval;
        }
      } else {
        h.nextDrawAt = Number.POSITIVE_INFINITY;
      }
    }
    if (sharedIdleTicked) {
      const nextSlot = now + (anyBlinkHold ? BLINK_HOLD_MS : IDLE_INTERVAL_MS);
      sharedIdleDue = nextSlot;
      // Keep every settled idle face aligned on the exact same next window tick.
      for (const h of mounted) {
        if (h.seen && !h.dirty && !needsFullRate(h, now) && !h.isCalm() && h.life.mood === "idle") {
          h.nextDrawAt = nextSlot;
        }
      }
    }
    schedule(now);
  }

  function onFrame(ts: number): void {
    rafId = 0;
    runTick(Number.isFinite(ts) ? ts : clock.now(), true);
  }

  function onTimer(): void {
    timerId = 0;
    runTick(clock.now(), false);
  }

  function onSurfaceVisibility(): void {
    const now = clock.now();
    if (!surfaceVisible()) {
      stopLoop();
      return;
    }
    sharedIdleDue = now;
    for (const h of mounted) {
      h.lastStepAt = now;
      h.nextDrawAt = now;
      if (h.seen) h.dirty = true;
    }
    schedule(now);
  }

  // A window resize can replace the composited surface under a dialog without
  // changing the canvas dimensions. Settled faces have no next paint under
  // reduced motion. Wait for the new layout to settle before refreshing once:
  // a paint during the resize can itself be lost when the layers are replaced.
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  function queueRestingPaint(): void {
    if (settleTimer !== undefined) clock.clearTimer(settleTimer);
    settleTimer = clock.setTimer(refreshResting, TRANSITION_MS + 100);
  }
  function refreshResting(): void {
    settleTimer = undefined;
    const now = clock.now();
    for (const h of mounted) {
      if (!h.seen || !h.isCalm() || needsFullRate(h, now)) continue;
      h.lastStepAt = now;
      h.dirty = true;
    }
    schedule(now);
  }

  function onReducedMotion(): void {
    const now = clock.now();
    for (const h of mounted) {
      if (h.calm == null) {
        h.dirty = true;
        h.nextDrawAt = now;
      }
    }
    schedule(now);
  }

  function onPointer(e: PointerEvent): void {
    if (!surfaceVisible()) return;
    for (const h of mounted) {
      if (h.follow && h.seen) h.lookAtPoint(e.clientX, e.clientY);
    }
  }

  function ensureDocumentHooks(): void {
    if (!visibilityHooked && typeof document !== "undefined") {
      visibilityHooked = true;
      if (typeof window !== "undefined") window.addEventListener("resize", queueRestingPaint);
      document.addEventListener("visibilitychange", onSurfaceVisibility);
      document.addEventListener(WINDOW_VISIBILITY_EVENT, onSurfaceVisibility);
    }
    if (reducedQuery === null && typeof matchMedia === "function") {
      reducedQuery = matchMedia("(prefers-reduced-motion: reduce)");
      reducedQuery.addEventListener?.("change", onReducedMotion);
    }
  }

  function ensurePointerHooks(): void {
    if (pointing || typeof window === "undefined") return;
    pointing = true;
    window.addEventListener("pointermove", onPointer, { passive: true });
    window.addEventListener("pointerdown", onPointer, { passive: true });
  }

  function mount(canvas: HTMLCanvasElement, who: string | Bot, options: FaceOptions = {}): Handle {
    ensureDocumentHooks();
    const ctx = canvas.getContext("2d");
    const botFor = (w: string | Bot, o?: BotOptions): Bot =>
      typeof w === "object" && w !== null && "outline" in w ? w : makeBot(w, o ?? {});
    const now = clock.now();
    const initialMood: Mood = options.mood ?? "idle";
    const initialBot = botFor(who, options);
    const labelled = canvas.hasAttribute("aria-label") || canvas.hasAttribute("aria-hidden");
    if (!canvas.hasAttribute("role") && !canvas.hasAttribute("aria-hidden")) canvas.setAttribute("role", "img");

    const h: FaceEntry = {
      canvas,
      bot: initialBot,
      life: wake(initialBot, initialMood),
      ctx,
      // When IntersectionObserver exists, wait for its initial delivery so off-screen faces never paint on mount.
      seen: typeof IntersectionObserver !== "function",
      scale: options.scale !== undefined && options.scale > 0 ? options.scale : 1,
      eyesAt: options.eyesAt,
      dark: Boolean(options.dark),
      surface: options.surface,
      eye: options.eye,
      follow: Boolean(options.follow),
      calm: options.calm,
      dirty: true,
      lastStepAt: now,
      nextDrawAt: now,
      transitionUntil: now + TRANSITION_MS,
      pokedUntil: 0,
      lastW: 0,
      lastH: 0,
      isCalm: () => (h.calm == null ? Boolean(reducedQuery?.matches) : Boolean(h.calm)),
      setMood(mood: Mood) {
        if (h.life.mood === mood) return h;
        const t = clock.now();
        setMood(h.life, mood);
        h.lastStepAt = t;
        h.transitionUntil = t + TRANSITION_MS;
        h.dirty = true;
        h.nextDrawAt = t;
        schedule(t);
        return h;
      },
      poke() {
        const t = clock.now();
        poke(h.life, h.isCalm());
        h.lastStepAt = t;
        h.pokedUntil = t + POKE_ACTIVE_MS;
        h.dirty = true;
        h.nextDrawAt = t;
        schedule(t);
        return h;
      },
      lookAt(x: number, y: number, seconds?: number) {
        const t = clock.now();
        lookAt(h.life, x, y, seconds);
        h.lastStepAt = t;
        h.dirty = true;
        h.nextDrawAt = t;
        schedule(t);
        return h;
      },
      lookAtPoint(clientX: number, clientY: number, seconds?: number) {
        const r = canvas.getBoundingClientRect();
        const dx = clientX - (r.left + r.width / 2);
        const dy = clientY - (r.top + r.height / 2);
        const d = Math.hypot(dx, dy);
        const far = d ? ((d / (d + Math.max(r.width, r.height, 60) * 1.1)) * 0.95) / d : 0;
        return h.lookAt(dx * far, dy * far * 0.8, seconds);
      },
      setBot(w: string | Bot, o?: BotOptions) {
        const t = clock.now();
        const mood = h.life ? h.life.mood : initialMood;
        h.bot = botFor(w, o);
        h.life = wake(h.bot, mood);
        if (!labelled) canvas.setAttribute("aria-label", h.bot.seed);
        h.lastStepAt = t;
        h.transitionUntil = t + TRANSITION_MS;
        h.dirty = true;
        h.nextDrawAt = t;
        schedule(t);
        return h;
      },
      set(o) {
        let changed = false;
        if ("dark" in o && Boolean(o.dark) !== h.dark) { h.dark = Boolean(o.dark); changed = true; }
        if ("surface" in o && o.surface !== h.surface) { h.surface = o.surface; changed = true; }
        if ("eye" in o && o.eye !== h.eye) { h.eye = o.eye; changed = true; }
        if ("follow" in o && Boolean(o.follow) !== h.follow) { h.follow = Boolean(o.follow); changed = true; }
        if ("calm" in o && o.calm !== h.calm) { h.calm = o.calm; changed = true; }
        if (o.scale !== undefined && o.scale > 0 && o.scale !== h.scale) { h.scale = o.scale; changed = true; }
        if (h.follow) ensurePointerHooks();
        if (changed) {
          const t = clock.now();
          h.dirty = true;
          h.nextDrawAt = t;
          schedule(t);
        }
        return h;
      },
      draw(t: number, fullRate: boolean): boolean {
        // In the capped ticker, read size only on mount and resize.
        const w = activeInterval && resizer && h.lastW ? h.lastW : canvas.clientWidth;
        const th = activeInterval && resizer && h.lastH ? h.lastH : canvas.clientHeight;
        if (!h.seen || !w || !th || h.ctx === null) return false;
        const ratio = Math.min((typeof window !== "undefined" ? window.devicePixelRatio : 1) || 1, 3);
        const W = Math.round(w * ratio);
        const H = Math.round(th * ratio);
        if (canvas.width !== W || canvas.height !== H) {
          canvas.width = W;
          canvas.height = H;
        }
        h.lastW = w;
        h.lastH = th;
        const elapsed = Math.max(0, (t - h.lastStepAt) / 1000);
        h.lastStepAt = t;
        const stopAtBlink = !fullRate && !h.isCalm() && h.life.mood === "idle";
        const caughtBlink = stepElapsed(h.bot, h.life, elapsed, h.isCalm(), stopAtBlink);
        const s = Math.min(W, H) * h.scale;
        h.ctx.clearRect(0, 0, W, H);
        renderFace(h.ctx, h.bot, h.life, {
          x: (W - s) / 2,
          y: (H - s) / 2,
          size: s,
          px: h.eyesAt ?? Math.min(w, th) * h.scale,
          dark: h.dark,
          ...(h.surface !== undefined ? { surface: h.surface } : {}),
          ...(h.eye !== undefined ? { eye: h.eye } : {}),
        }, options.material);
        return caughtBlink;
      },
      destroy() {
        mounted.delete(h);
        handleOf.delete(canvas);
        watcher?.unobserve(canvas);
        resizer?.unobserve(canvas);
        canvas.removeEventListener("click", onTap);
        if (mounted.size === 0) stopLoop();
      },
    };

    const onTap = () => h.poke();
    if (!labelled) canvas.setAttribute("aria-label", h.bot.seed);
    if (options.tap) canvas.addEventListener("click", onTap);
    if (h.follow) ensurePointerHooks();

    mounted.add(h);
    // A dialog can mount a whole palette of previews during the resize.
    // Include their final frames in the same paint as the faces underneath.
    if (h.isCalm() && !isActiveMood(initialMood)) queueRestingPaint();
    handleOf.set(canvas, h);

    if (typeof IntersectionObserver === "function") {
      if (watcher === null) {
        watcher = new IntersectionObserver(
          (entries) => {
            const t = clock.now();
            let changed = false;
            for (const e of entries) {
              const m = handleOf.get(e.target);
              if (m === undefined || m.seen === e.isIntersecting) continue;
              m.seen = e.isIntersecting;
              changed = true;
              if (m.seen) {
                m.lastStepAt = t;
                m.dirty = true;
                m.nextDrawAt = t;
              }
            }
            if (changed) schedule(t);
          },
          { rootMargin: activeInterval ? "0px" : "64px" },
        );
      }
      watcher.observe(canvas);
      // The observer's first word comes after the frame that shows the face is painted: a list that opens would stand a moment with
      // empty places. What stands in the window is drawn now; the observer then says what a scroller hides.
      if (standsInWindow(canvas)) {
        h.seen = true;
        h.draw(now, true);
        schedule(now);
      }
    }

    if (typeof ResizeObserver === "function") {
      if (resizer === null) {
        resizer = new ResizeObserver((entries) => {
          const t = clock.now();
          let shouldWake = false;
          for (const e of entries) {
            const m = handleOf.get(e.target);
            if (m === undefined) continue;
            const width = m.canvas.clientWidth;
            const height = m.canvas.clientHeight;
            if (width !== m.lastW || height !== m.lastH) {
              m.lastW = width;
              m.lastH = height;
              if (!m.seen) continue;
              m.dirty = true;
              m.nextDrawAt = t;
              shouldWake = true;
            }
          }
          if (shouldWake) schedule(t);
        });
      }
      resizer.observe(canvas);
    }

    schedule(now);
    return h;
  }

  function stats(): { mounted: number; visible: number; mode: "stopped" | "raf" | "timer" } {
    let visible = 0;
    for (const h of mounted) if (h.seen) visible++;
    return {
      mounted: mounted.size,
      visible,
      mode: rafId !== 0 ? "raf" : timerId !== 0 ? "timer" : "stopped",
    };
  }

  function dispose(): void {
    if (settleTimer !== undefined) clock.clearTimer(settleTimer);
    stopLoop();
    for (const h of [...mounted]) h.destroy();
    watcher?.disconnect();
    watcher = null;
    resizer?.disconnect();
    resizer = null;
    if (visibilityHooked && typeof document !== "undefined") {
      if (typeof window !== "undefined") window.removeEventListener("resize", queueRestingPaint);
      document.removeEventListener("visibilitychange", onSurfaceVisibility);
      document.removeEventListener(WINDOW_VISIBILITY_EVENT, onSurfaceVisibility);
      visibilityHooked = false;
    }
    if (reducedQuery !== null) {
      reducedQuery.removeEventListener?.("change", onReducedMotion);
      reducedQuery = null;
    }
    if (pointing && typeof window !== "undefined") {
      window.removeEventListener("pointermove", onPointer);
      window.removeEventListener("pointerdown", onPointer);
      pointing = false;
    }
  }

  return { mount, stats, dispose };
}

/** The window chooses its active cadence before the first mount. Calm follows
 *  reduced motion unless explicitly set, as in the picture renderer. */
export const faceMotion: { calm: boolean | undefined; activeFps?: number; steadyFps?: number } = { calm: undefined };
let sharedTicker: FaceTicker | undefined;

/** Mount a living bot face onto the window's single shared demand-driven ticker. */
export function mount(canvas: HTMLCanvasElement, who: string | Bot, options: FaceOptions = {}): Handle {
  sharedTicker ??= createFaceTicker(defaultClock, faceMotion.activeFps, faceMotion.steadyFps);
  return sharedTicker.mount(canvas, who, options);
}
