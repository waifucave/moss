// How large a session's context may get before its agent makes the conversation short, where the person chose it (`session.setCompactAt`): a size in
// tokens, so that it means the same with every model. The room the summary needs under it is the runtime's to say (`compactionRoom`).
import { compactionRoom } from "@waifucave/clover-agent-sdk";

/** What counts as full, and the room kept free under it: the conversation is made short at `limit - room`. */
export interface CompactPlace { limit: number; room: number }

const STEPS = [1_500_000, 1_000_000, 700_000, 500_000, 400_000, 300_000, 250_000, 200_000, 150_000, 120_000, 100_000, 80_000, 60_000, 50_000, 40_000, 30_000, 25_000, 20_000, 15_000, 10_000];
const SHOWN = 4;

/** The runtime's own place: the whole window, and what its default leaves of it. */
export const usualPlace = (window: number, usual: number): CompactPlace => ({ limit: window, room: window - Math.floor(window * usual) });

/** The place a chosen size has in this window: a size larger than it is the whole window. */
export function chosenPlace(window: number, size: number): CompactPlace {
  const limit = Math.min(window, size);
  return { limit, room: compactionRoom(limit) };
}

/** The sizes to choose from, the whole window first; one chosen before stays among them. */
export function compactPlaces(window: number, chosen: number | undefined): CompactPlace[] {
  const steps = STEPS.filter((n) => n <= window * 0.9 && n >= window * 0.3).slice(0, SHOWN);
  const sizes = new Set([window, ...steps, ...(chosen === undefined ? [] : [Math.min(window, chosen)])]);
  return [...sizes].sort((a, b) => b - a).map((size) => chosenPlace(window, size));
}

/** The share of the window the runtime is told. */
export function thresholdOf(window: number, size: number): number {
  const { limit, room } = chosenPlace(window, size);
  return (limit - room) / window;
}

/** The size a share of the window meant for that window: what was kept before sizes were (2026-12-23). */
export const sizeOfShare = (window: number, share: number): number => Math.round(window * share);
