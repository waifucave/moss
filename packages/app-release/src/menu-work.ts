// The sign in the menu bar while a bot or a session uses this computer: a small pointer in front of the app's own mark, which
// it cuts free, so it reads on a light and a dark bar. One drawing over both marks, MOSS's bot and MOSS Code's shard, inside
// their 18 points: nothing beside it moves when it comes or goes. Pure but for `WorkSign`'s one clock.

const SIDE = 18;
/** The pointer at rest: its tip, then round. Points of the 18 pt item. It stays under the bot's eyes. */
const POINTER = [[10.3, 10.6], [17.3, 13.1], [14.3, 14.4], [13, 17.4]] as const;
/** What it opens in the mark: itself and all behind it to the corner, so no crumbs are left beside it. */
const OPENING = [[10.3, 10.6], [17.3, 13.1], [27.3, 23.1], [23, 27.4], [13, 17.4]] as const;
/** How far its corners are rounded, and the clear line between it and the mark. */
const ROUND = 0.5, GAP = 1.2;

export interface WorkStep { press: number; ms: number }
const at = (press: number, ms = 100): WorkStep => ({ press, ms });
/** One round: two light taps, then a rest. Ten pictures a second while it taps, none while it rests. It never leaves its place:
 *  every person's shard is cut differently, and a pointer that travels would leave slivers of some. */
export const WORK_STEPS: readonly WorkStep[] = [at(0, 1500), at(0.5), at(1), at(0.5), at(0, 200), at(0.5), at(1), at(0.5)];

type Shape = readonly (readonly [number, number])[];
/** How far a point lies outside a shape; negative inside. */
function away(points: Shape, x: number, y: number): number {
  let near = Infinity, inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [ax, ay] = points[j]!, [bx, by] = points[i]!;
    const dx = bx - ax, dy = by - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
    near = Math.min(near, Math.hypot(x - ax - t * dx, y - ay - t * dy));
    if ((ay > y) !== (by > y) && x < ax + (bx - ax) * (y - ay) / (by - ay)) inside = !inside;
  }
  return inside ? -near : near;
}

/** `mark`: the app's own mark, premultiplied and one ink (`botPixels`, `shardPixels`); a new picture comes back. */
export function workPixels(mark: Uint8Array, white: boolean, scale: 1 | 2, press = 0): Uint8Array {
  const size = SIDE * scale, out = new Uint8Array(mark);
  const [tx, ty] = POINTER[0], small = 1 - 0.26 * press;
  const pointer = POINTER.map(([x, y]) => [tx + (x - tx) * small, ty + (y - ty) * small] as const);
  const N = 6;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let ink = 0, clear = 0;
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const u = (x + (i + 0.5) / N) / scale, v = (y + (j + 0.5) / N) / scale;
      if (away(pointer, u, v) <= ROUND) ink++;
      if (away(OPENING, u, v) <= ROUND + GAP) clear++;
    }
    const n = (y * size + x) * 4;
    const alpha = Math.round(mark[n + 3]! * (1 - clear / (N * N)) + 255 * ink / (N * N));
    out.fill(white ? alpha : 0, n, n + 3);
    out[n + 3] = alpha;
  }
  return out;
}

/** The sign's one clock: a picture at each step while somebody is at work, and no timer at all otherwise. With reduced motion, and
 *  while nobody can see the bar (`rest`), it stands still. */
export class WorkSign {
  on = false;
  press = 0;
  private resting = false;
  private step = 0;
  private cancel: (() => void) | undefined;

  constructor(private readonly paint: () => void, private readonly still: () => boolean, private readonly schedule = (tick: () => void, ms: number) => {
    const timer = setTimeout(tick, ms);
    return () => clearTimeout(timer);
  }) {}

  /** Paints on a change alone. */
  show(on: boolean): void {
    if (on === this.on) return;
    this.on = on;
    this.restart();
  }

  rest(resting: boolean): void {
    if (resting === this.resting) return;
    this.resting = resting;
    if (this.on) this.restart();
  }

  private restart(): void {
    this.cancel?.();
    this.cancel = undefined;
    this.step = this.press = 0;
    this.paint();
    this.wait();
  }

  private wait(): void {
    if (!this.on || this.resting) return;
    // Asked once a round, so a change of the system's setting counts from the next one.
    if (this.step === 0 && this.still()) return;
    this.cancel = this.schedule(() => {
      this.step = (this.step + 1) % WORK_STEPS.length;
      this.press = WORK_STEPS[this.step]!.press;
      this.paint();
      this.wait();
    }, WORK_STEPS[this.step]!.ms);
  }
}

/** One who uses this computer now, as the engine lists it (`computers.atWork`). */
export interface AtWorkRow { session: string; name: string; on?: string; app?: string; looks: boolean; unreached?: true }

/** The words of its line, by key: MOSS Code's menu has them among its own strings. */
export const WORK_WORDS = {
  using: "{who} is using {app}",
  "using-mouse": "{who} is using your mouse and keyboard",
  looking: "{who} is looking at {app}",
  "looking-screen": "{who} is looking at your screen",
  there: "{name} on {computer}",
  unreached: "{computer} can’t be reached. {name} can’t go on here.",
  stop: "Stop",
} as const;
export type WorkWord = keyof typeof WORK_WORDS;
export type SayWork = (key: WorkWord, vars: Record<string, string>) => string;
const english: SayWork = (key, vars) => WORK_WORDS[key].replace(/\{(\w+)\}/g, (_, v: string) => vars[v] ?? "");

const whoOf = (row: AtWorkRow, say: SayWork): string => row.on === undefined ? row.name : say("there", { name: row.name, computer: row.on });

/** The one line about it: who, and in which app. */
export function workLine(row: AtWorkRow, say: SayWork = english): string {
  if (row.unreached === true && row.on !== undefined) return say("unreached", { computer: row.on, name: row.name });
  const who = whoOf(row, say);
  return row.app === undefined ? say(row.looks ? "looking-screen" : "using-mouse", { who }) : say(row.looks ? "looking" : "using", { who, app: row.app });
}

/** The same line for a narrow panel, in two parts: a long name gives way before what is done and where. */
export function workParts(row: AtWorkRow, say: SayWork = english): { who: string; does: string } {
  const line = workLine(row, say), who = row.unreached === true ? "" : whoOf(row, say);
  return { who, does: line.slice(who.length).trimStart() };
}
