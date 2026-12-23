// Whether the plan of the agent a session runs on runs out before it resets, from what the person's own app told MOSS (`usage.plans`): one line
// over the box. Only the plan's own whole windows: one for a single model family says nothing of this session. No figures, no line.

/** One window of a plan, as `usage.plans` gives it. */
export interface PlanReading { source: string; computer: string; plan: string; window: string; usedPercent: number; resetsAt?: number; readAt: number }

export type PlanState = "pace" | "near" | "out";
export interface PlanNote { state: PlanState; window: "five_hour" | "weekly"; used: number; resetsAt: number }

const MINUTES = { five_hour: 300, weekly: 10_080 } as const;
/** From here on the plan is nearly used up. */
const NEAR = 90;
/** On pace to run out: at the same rate this much over the whole by its reset, */
const OVER = 1.2;
/** once enough of the window has passed, and enough was used, for a rate to mean something. */
const PASSED = { five_hour: 0.2, weekly: 0.1 } as const;
const USED = 15;
const RANK: Readonly<Record<PlanState, number>> = { pace: 1, near: 2, out: 3 };

export function planNote(readings: readonly PlanReading[], o: { source: string; computer: string; now: number }): PlanNote | undefined {
  const notes = readings.flatMap((r): PlanNote[] => {
    if (r.source !== o.source || r.computer !== o.computer || (r.window !== "five_hour" && r.window !== "weekly") || r.resetsAt === undefined || r.resetsAt <= o.now) return [];
    const length = MINUTES[r.window] * 60_000;
    // What was read then was used by then.
    const passed = 1 - (r.resetsAt - r.readAt) / length;
    const of: Omit<PlanNote, "state"> = { window: r.window, used: Math.round(r.usedPercent), resetsAt: r.resetsAt };
    if (r.usedPercent >= 100) return [{ state: "out", ...of }];
    if (r.usedPercent >= NEAR) return [{ state: "near", ...of }];
    return r.usedPercent >= USED && passed >= PASSED[r.window] && passed < 1 && r.usedPercent / passed >= 100 * OVER ? [{ state: "pace", ...of }] : [];
  });
  // The worst; of two as bad, the one that lasts longer.
  return notes.sort((a, b) => RANK[b.state] - RANK[a.state] || b.resetsAt - a.resetsAt)[0];
}

/** What the person put away: that window's period, at that state. */
export interface PutAway { source: string; window: string; resetsAt: number; state: PlanState }
/** It stays away until the window's next period, or a clearly worse state. A reset is told a little differently each time it is read. */
export const isAway = (n: PlanNote, source: string, away: readonly PutAway[]): boolean =>
  away.some((a) => a.source === source && a.window === n.window && Math.abs(a.resetsAt - n.resetsAt) < MINUTES[n.window] * 6_000 && RANK[a.state] >= RANK[n.state]);

const KEY = "moss.composer.planAway";
export function readAway(): PutAway[] {
  try { const v = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? "[]") as unknown; return Array.isArray(v) ? (v as PutAway[]) : []; } catch { return []; }
}
export function putAway(n: PlanNote, source: string): PutAway[] {
  const all = [...readAway().filter((a) => !(a.source === source && a.window === n.window)), { source, window: n.window, resetsAt: n.resetsAt, state: n.state }].slice(-20);
  try { globalThis.localStorage?.setItem(KEY, JSON.stringify(all)); } catch { /* for this window then */ }
  return all;
}
